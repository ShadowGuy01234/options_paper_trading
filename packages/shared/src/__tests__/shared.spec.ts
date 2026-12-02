import { describe, expect, it } from 'vitest';
import {
  bsmPriceAndGreeks,
  calculateBreakeven,
  calculateExecutionCharges,
  calculateRequiredMargin,
  getLotSize,
  roundToTick,
  solveImpliedVolatility,
  timeToExpiryYears,
  whatIfOptionPrice
} from '../index.js';

describe('@paper-trade/shared BSM, breakeven, fees & margin', () => {
  it('computes accurate BSM price, Greeks and recovers IV via Newton-Raphson', () => {
    const T = 7 / 365;
    const ce = bsmPriceAndGreeks({
      spot: 25900,
      strike: 25900,
      timeYears: T,
      rate: 0.068,
      volatility: 0.14,
      optionType: 'CE'
    });

    expect(ce.theoreticalPrice).toBeGreaterThan(150);
    expect(ce.theoreticalPrice).toBeLessThan(300);
    expect(ce.delta).toBeGreaterThan(0.5);
    expect(ce.delta).toBeLessThan(0.6);
    expect(ce.thetaPerDay).toBeLessThan(0);
    expect(ce.thetaPerHour).toBeCloseTo(ce.thetaPerDay / 24, 3);
    expect(ce.vega).toBeGreaterThan(0);

    const solvedIv = solveImpliedVolatility({
      marketPrice: ce.theoreticalPrice,
      spot: 25900,
      strike: 25900,
      timeYears: T,
      rate: 0.068,
      optionType: 'CE'
    });
    expect(solvedIv).toBeCloseTo(0.14, 2);
  });

  it('models Theta decay and IV crush in What-If repricing', () => {
    const now = Date.UTC(2026, 11, 7, 4, 0, 0);
    const T = timeToExpiryYears('08-Dec-2026', now);
    const base = bsmPriceAndGreeks({
      spot: 25900,
      strike: 26000,
      timeYears: T,
      volatility: 0.16,
      optionType: 'CE'
    });
    const crushed = whatIfOptionPrice({
      spot: 25900,
      strike: 26000,
      timeYears: T,
      volatility: 0.16,
      optionType: 'CE',
      spotShift: 0,
      hoursElapsed: 6,
      ivShiftPct: -3
    });

    expect(crushed.theoreticalPrice).toBeLessThan(base.theoreticalPrice);
  });

  it('computes expiry and horizon breakeven jumps including statutory fees', () => {
    const now = Date.UTC(2026, 11, 3, 4, 0, 0);
    const result = calculateBreakeven(
      {
        spot: 25900,
        horizonHours: 4,
        ivShiftPct: -2,
        atr5m: 25,
        legs: [
          {
            side: 'BUY',
            optionType: 'CE',
            strike: 25900,
            expiry: '08-Dec-2026',
            qty: 75,
            entryPrice: 185,
            iv: 0.14
          }
        ]
      },
      now
    );

    // Expiry breakeven > 25900 + 185 due to round-trip fees
    expect(result.nearestExpiryBreakeven).toBeGreaterThan(26085);
    expect(result.expiryJumpPoints).toBeGreaterThan(185);
    // Horizon breakeven reflects 4h Theta + -2% IV crush even before expiry
    expect(result.nearestHorizonBreakeven).not.toBeNull();
    expect(result.totalThetaPerHour).toBeLessThan(0);
    expect(result.ivCrushImpactRupees).toBeLessThan(0);
    expect(result.feasibilityRatio).toBeGreaterThan(0);
    expect(result.payoffCurve.length).toBeGreaterThan(10);
  });

  it('calculates realistic Indian F&O charges and spread margin relief', () => {
    expect(getLotSize('NIFTY')).toBe(75);
    expect(roundToTick(123.43)).toBeCloseTo(123.45, 2);

    const sellFees = calculateExecutionCharges({
      instrumentType: 'OPTIDX',
      side: 'SELL',
      qty: 75,
      price: 150
    });
    expect(sellFees.brokerage).toBe(20);
    expect(sellFees.stt).toBeCloseTo(11.25, 2);
    expect(sellFees.totalCharges).toBeGreaterThan(35);

    const nakedMargin = calculateRequiredMargin({
      instrumentType: 'OPTIDX',
      underlying: 'NIFTY',
      side: 'SELL',
      qty: 75,
      price: 150,
      spot: 25900,
      strike: 26100,
      optionType: 'CE',
      expiry: '08-Dec-2026',
      existingPositions: []
    });

    const hedgedMargin = calculateRequiredMargin({
      instrumentType: 'OPTIDX',
      underlying: 'NIFTY',
      side: 'SELL',
      qty: 75,
      price: 150,
      spot: 25900,
      strike: 26100,
      optionType: 'CE',
      expiry: '08-Dec-2026',
      existingPositions: [
        {
          id: 'p1',
          accountId: 'a1',
          mode: 'REPLAY',
          instrumentKey: 'OPTIDX:NIFTY:08-Dec-2026:25900:CE',
          instrumentType: 'OPTIDX',
          underlying: 'NIFTY',
          strike: 25900,
          optionType: 'CE',
          expiry: '08-Dec-2026',
          netQty: 75,
          avgPrice: 220,
          blockedMargin: 16500,
          realizedPnl: 0,
          slPrice: null,
          targetPrice: null,
          updatedAt: new Date().toISOString()
        }
      ]
    });

    expect(nakedMargin).toBeGreaterThan(250000);
    expect(hedgedMargin).toBeLessThan(nakedMargin * 0.4);
  });
});
