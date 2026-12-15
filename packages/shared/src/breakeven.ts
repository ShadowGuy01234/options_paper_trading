import { DEFAULT_RISK_FREE_RATE } from './constants.js';
import { bsmPriceAndGreeks, timeToExpiryYears } from './bsm.js';
import { calculateExecutionCharges } from './feesAndMargin.js';
import type { BreakevenLeg, BreakevenRequest, BreakevenResult, OrderSide } from './types.js';

function oppositeSide(side: OrderSide): OrderSide {
  return side === 'BUY' ? 'SELL' : 'BUY';
}

function legSign(side: OrderSide): number {
  return side === 'BUY' ? 1 : -1;
}

function findRootsInRange(
  fn: (s: number) => number,
  minS: number,
  maxS: number,
  steps = 300,
  dedupTolerance = 1
): number[] {
  const roots: number[] = [];
  const step = (maxS - minS) / steps;
  let prevX = minS;
  let prevY = fn(prevX);

  for (let i = 1; i <= steps; i++) {
    const x = minS + i * step;
    const y = fn(x);
    if ((prevY < 0 && y > 0) || (prevY > 0 && y < 0)) {
      let lo = prevX;
      let hi = x;
      let yLo = prevY;
      for (let iter = 0; iter < 30; iter++) {
        const mid = 0.5 * (lo + hi);
        const yMid = fn(mid);
        if ((yLo < 0 && yMid < 0) || (yLo > 0 && yMid > 0)) {
          lo = mid;
          yLo = yMid;
        } else {
          hi = mid;
        }
      }
      roots.push(Number((0.5 * (lo + hi)).toFixed(2)));
    } else if (Math.abs(y) < 1e-3 && Math.abs(prevY) >= 1e-3) {
      roots.push(Number(x.toFixed(2)));
    }
    prevX = x;
    prevY = y;
  }

  return roots.filter((val, idx, arr) => idx === 0 || Math.abs(val - arr[idx - 1]!) > dedupTolerance);
}

function pickNearest(values: number[], spot: number): number | null {
  if (values.length === 0) return null;
  return values.reduce((best, cur) =>
    Math.abs(cur - spot) < Math.abs(best - spot) ? cur : best
  );
}

/**
 * Computes multi-leg option breakevens at expiry and after a specified holding horizon + IV shift,
 * including simulated round-trip statutory charges, Theta burn per hour, and ATR feasibility ratio.
 */
export function calculateBreakeven(req: BreakevenRequest, nowMs = Date.now()): BreakevenResult {
  const rate = req.rate ?? DEFAULT_RISK_FREE_RATE;
  const spot = req.spot;

  let netEntryCost = 0;
  let estimatedRoundTripFees = 0;
  let totalThetaPerHour = 0;

  const legMeta = req.legs.map((leg: BreakevenLeg) => {
    const sign = legSign(leg.side);
    netEntryCost += sign * leg.entryPrice * leg.qty;

    const entryCharges = calculateExecutionCharges({
      instrumentType: 'OPTIDX',
      side: leg.side,
      qty: leg.qty,
      price: leg.entryPrice
    });
    const exitCharges = calculateExecutionCharges({
      instrumentType: 'OPTIDX',
      side: oppositeSide(leg.side),
      qty: leg.qty,
      price: leg.entryPrice
    });
    estimatedRoundTripFees += entryCharges.totalCharges + exitCharges.totalCharges;

    const tNow = timeToExpiryYears(leg.expiry, nowMs);
    const greeksNow = bsmPriceAndGreeks({
      spot,
      strike: leg.strike,
      timeYears: tNow,
      rate,
      volatility: leg.iv,
      optionType: leg.optionType
    });
    totalThetaPerHour += sign * greeksNow.thetaPerHour * leg.qty;

    return { leg, sign, tNow };
  });

  const expiryPnlAt = (s: number): number => {
    let grossValue = 0;
    for (const { leg, sign } of legMeta) {
      const intrinsic =
        leg.optionType === 'CE' ? Math.max(0, s - leg.strike) : Math.max(0, leg.strike - s);
      grossValue += sign * intrinsic * leg.qty;
    }
    return grossValue - netEntryCost - estimatedRoundTripFees;
  };

  const horizonPnlAt = (s: number, ivShiftPct: number): number => {
    let modelValue = 0;
    const horizonYears = req.horizonHours / (365 * 24);
    for (const { leg, sign, tNow } of legMeta) {
      const nextT = Math.max(1 / (365 * 24 * 60), tNow - horizonYears);
      const nextVol = Math.max(0.01, leg.iv + ivShiftPct / 100);
      const bsm = bsmPriceAndGreeks({
        spot: s,
        strike: leg.strike,
        timeYears: nextT,
        rate,
        volatility: nextVol,
        optionType: leg.optionType
      });
      modelValue += sign * bsm.theoreticalPrice * leg.qty;
    }
    return modelValue - netEntryCost - estimatedRoundTripFees;
  };

  let minStrike = spot;
  let maxStrike = spot;
  for (const { leg } of legMeta) {
    if (leg.strike < minStrike) minStrike = leg.strike;
    if (leg.strike > maxStrike) maxStrike = leg.strike;
  }
  const minS = Math.max(10, minStrike * 0.7);
  const maxS = maxStrike * 1.3;
  const dedupTol = Math.max(0.05, spot * 1e-4);

  const expiryBreakevens = findRootsInRange(expiryPnlAt, minS, maxS, 400, dedupTol);
  const horizonBreakevens = findRootsInRange(
    (s) => horizonPnlAt(s, req.ivShiftPct),
    minS,
    maxS,
    400,
    dedupTol
  );

  const nearestExpiryBreakeven = pickNearest(expiryBreakevens, spot);
  const nearestHorizonBreakeven = pickNearest(horizonBreakevens, spot);

  const expiryJumpPoints =
    nearestExpiryBreakeven !== null ? Number((nearestExpiryBreakeven - spot).toFixed(2)) : null;
  const expiryJumpPct =
    expiryJumpPoints !== null ? Number(((expiryJumpPoints / spot) * 100).toFixed(3)) : null;

  const horizonJumpPoints =
    nearestHorizonBreakeven !== null ? Number((nearestHorizonBreakeven - spot).toFixed(2)) : null;
  const horizonJumpPct =
    horizonJumpPoints !== null ? Number(((horizonJumpPoints / spot) * 100).toFixed(3)) : null;

  // Measure IV crush/expansion impact at current spot at target horizon
  const baseHorizonPnl = horizonPnlAt(spot, 0);
  const shiftedHorizonPnl = horizonPnlAt(spot, req.ivShiftPct);
  const ivCrushImpactRupees = Number((shiftedHorizonPnl - baseHorizonPnl).toFixed(2));

  const feasibilityRatio =
    req.atr5m && req.atr5m > 0 && horizonJumpPoints !== null
      ? Number((Math.abs(horizonJumpPoints) / req.atr5m).toFixed(2))
      : null;

  const curvePoints = 25;
  const curveMin = spot * 0.94;
  const curveMax = spot * 1.06;
  const payoffCurve: BreakevenResult['payoffCurve'] = [];
  for (let i = 0; i <= curvePoints; i++) {
    const s = Number((curveMin + ((curveMax - curveMin) * i) / curvePoints).toFixed(2));
    payoffCurve.push({
      spot: s,
      expiryPnl: Number(expiryPnlAt(s).toFixed(2)),
      horizonPnl: Number(horizonPnlAt(s, req.ivShiftPct).toFixed(2))
    });
  }

  return {
    netEntryCost: Number(netEntryCost.toFixed(2)),
    estimatedRoundTripFees: Number(estimatedRoundTripFees.toFixed(2)),
    expiryBreakevens,
    nearestExpiryBreakeven,
    expiryJumpPoints,
    expiryJumpPct,
    horizonBreakevens,
    nearestHorizonBreakeven,
    horizonJumpPoints,
    horizonJumpPct,
    totalThetaPerHour: Number(totalThetaPerHour.toFixed(2)),
    ivCrushImpactRupees,
    feasibilityRatio,
    payoffCurve
  };
}
