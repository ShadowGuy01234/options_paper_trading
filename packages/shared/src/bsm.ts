import { DEFAULT_RISK_FREE_RATE } from './constants.js';
import type { OptionGreeks, OptionType } from './types.js';

const MONTHS: Record<string, number> = {
  Jan: 0,
  Feb: 1,
  Mar: 2,
  Apr: 3,
  May: 4,
  Jun: 5,
  Jul: 6,
  Aug: 7,
  Sep: 8,
  Oct: 9,
  Nov: 10,
  Dec: 11
};

const SQRT_2PI = Math.sqrt(2 * Math.PI);
const MIN_TIME_YEARS = 1 / (365 * 24 * 60); // 1 minute floor
const SECONDS_PER_YEAR = 365 * 24 * 3600;

/** Standard normal probability density function. */
export function normPdf(x: number): number {
  return Math.exp(-0.5 * x * x) / SQRT_2PI;
}

/** Standard normal cumulative distribution function (Abramowitz & Stegun approximation). */
export function normCdf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * absX);
  const poly =
    t *
    (0.254829592 +
      t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erf = 1 - poly * Math.exp(-absX * absX);
  return 0.5 * (1 + sign * erf);
}

/**
 * Parses NSE expiry dates ("08-Dec-2026" or "2026-12-08") at 15:30 IST (10:00 UTC)
 * and returns fractional years remaining from `nowMs`.
 */
export function parseExpiryTimestampMs(expiry: string): number {
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(expiry.trim());
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    return Date.UTC(Number(y), Number(m) - 1, Number(d), 10, 0, 0, 0);
  }

  const nseMatch = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(expiry.trim());
  if (nseMatch) {
    const [, dayStr, monStr, yearStr] = nseMatch;
    const normalizedMon = monStr
      ? monStr.charAt(0).toUpperCase() + monStr.slice(1).toLowerCase()
      : '';
    const month = MONTHS[normalizedMon];
    if (month !== undefined) {
      return Date.UTC(Number(yearStr), month, Number(dayStr), 10, 0, 0, 0);
    }
  }

  const parsed = Date.parse(expiry);
  if (!Number.isNaN(parsed)) {
    return parsed;
  }
  return Date.now() + 7 * 24 * 3600 * 1000;
}

export function timeToExpiryYears(expiry: string, nowMs = Date.now()): number {
  const expiryMs = parseExpiryTimestampMs(expiry);
  const diffSec = Math.max(0, (expiryMs - nowMs) / 1000);
  return Math.max(MIN_TIME_YEARS, diffSec / SECONDS_PER_YEAR);
}

export interface BsmInput {
  spot: number;
  strike: number;
  timeYears: number;
  rate?: number;
  volatility: number; // annualized decimal (e.g. 0.14 = 14%)
  optionType: OptionType;
}

/** Computes Black-Scholes-Merton theoretical option price and Greeks. */
export function bsmPriceAndGreeks(input: BsmInput): OptionGreeks {
  const S = Math.max(1e-4, input.spot);
  const K = Math.max(1e-4, input.strike);
  const T = Math.max(MIN_TIME_YEARS, input.timeYears);
  const r = input.rate ?? DEFAULT_RISK_FREE_RATE;
  const sigma = Math.max(0.01, Math.min(5.0, input.volatility));

  const sqrtT = Math.sqrt(T);
  const volSqrtT = sigma * sqrtT;
  const d1 = (Math.log(S / K) + (r + 0.5 * sigma * sigma) * T) / volSqrtT;
  const d2 = d1 - volSqrtT;
  const discount = Math.exp(-r * T);

  const pdfD1 = normPdf(d1);
  const cdfD1 = normCdf(d1);
  const cdfD2 = normCdf(d2);

  let theoreticalPrice: number;
  let delta: number;
  let thetaAnnual: number;

  if (input.optionType === 'CE') {
    theoreticalPrice = S * cdfD1 - K * discount * cdfD2;
    delta = cdfD1;
    thetaAnnual = -(S * pdfD1 * sigma) / (2 * sqrtT) - r * K * discount * cdfD2;
  } else {
    theoreticalPrice = K * discount * (1 - cdfD2) - S * (1 - cdfD1);
    delta = cdfD1 - 1;
    thetaAnnual = -(S * pdfD1 * sigma) / (2 * sqrtT) + r * K * discount * (1 - cdfD2);
  }

  const gamma = pdfD1 / (S * volSqrtT);
  const vegaPer1Pct = (S * pdfD1 * sqrtT) / 100;
  const thetaPerDay = thetaAnnual / 365;
  const thetaPerHour = thetaPerDay / 24;

  return {
    theoreticalPrice: Math.max(0, Number(theoreticalPrice.toFixed(4))),
    delta: Number(delta.toFixed(4)),
    gamma: Number(gamma.toFixed(6)),
    thetaPerDay: Number(thetaPerDay.toFixed(4)),
    thetaPerHour: Number(thetaPerHour.toFixed(4)),
    vega: Number(vegaPer1Pct.toFixed(4)),
    iv: Number(sigma.toFixed(4))
  };
}

export interface SolveIvInput {
  marketPrice: number;
  spot: number;
  strike: number;
  timeYears: number;
  rate?: number;
  optionType: OptionType;
}

/**
 * Solves implied volatility from market option price via Newton-Raphson with
 * bisection fallback on [0.01, 5.0].
 */
export function solveImpliedVolatility(input: SolveIvInput): number {
  const S = Math.max(1e-4, input.spot);
  const K = Math.max(1e-4, input.strike);
  const T = Math.max(MIN_TIME_YEARS, input.timeYears);
  const r = input.rate ?? DEFAULT_RISK_FREE_RATE;
  const discount = Math.exp(-r * T);

  const intrinsic =
    input.optionType === 'CE' ? Math.max(0, S - K * discount) : Math.max(0, K * discount - S);

  if (input.marketPrice <= intrinsic + 1e-4) {
    return 0.05;
  }

  let low = 0.01;
  let high = 5.0;
  let sigma = 0.2;
  const sqrtT = Math.sqrt(T);

  for (let i = 0; i < 40; i++) {
    const volSqrtT = sigma * sqrtT;
    const d1 = (Math.log(S / K) + (r + 0.5 * sigma * sigma) * T) / volSqrtT;
    const d2 = d1 - volSqrtT;
    const theo =
      input.optionType === 'CE'
        ? S * normCdf(d1) - K * discount * normCdf(d2)
        : K * discount * (1 - normCdf(d2)) - S * (1 - normCdf(d1));

    const diff = theo - input.marketPrice;
    if (Math.abs(diff) < 1e-4) {
      return Number(sigma.toFixed(4));
    }

    if (diff > 0) {
      high = sigma;
    } else {
      low = sigma;
    }

    const vegaRaw = S * normPdf(d1) * sqrtT;
    if (vegaRaw > 1e-5) {
      const candidate = sigma - diff / vegaRaw;
      sigma = candidate > low && candidate < high ? candidate : 0.5 * (low + high);
    } else {
      sigma = 0.5 * (low + high);
    }
  }

  return Number((0.5 * (low + high)).toFixed(4));
}

export interface WhatIfInput extends BsmInput {
  spotShift: number;
  hoursElapsed: number;
  ivShiftPct: number;
}

export function whatIfOptionPrice(input: WhatIfInput): OptionGreeks {
  const nextSpot = Math.max(1, input.spot + input.spotShift);
  const nextTime = Math.max(MIN_TIME_YEARS, input.timeYears - input.hoursElapsed / (365 * 24));
  const nextVol = Math.max(0.01, input.volatility + input.ivShiftPct / 100);
  return bsmPriceAndGreeks({
    spot: nextSpot,
    strike: input.strike,
    timeYears: nextTime,
    rate: input.rate,
    volatility: nextVol,
    optionType: input.optionType
  });
}
