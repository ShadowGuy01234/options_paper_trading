import {
  bsmPriceAndGreeks,
  DEFAULT_RISK_FREE_RATE,
  solveImpliedVolatility,
  timeToExpiryYears,
  type MarketMode,
  type OptionChainAnalytics,
  type OptionSideQuote,
  type OptionStrikeRow
} from '@paper-trade/shared';

export interface RawOptionChainInput {
  expiryDates: string[];
  underlyingValue: number;
  rows: Array<{
    strikePrice: number;
    expiryDate: string;
    CE?: {
      lastPrice?: number;
      buyPrice1?: number;
      askPrice?: number;
      sellPrice1?: number;
      openInterest?: number;
      changeinOpenInterest?: number;
      totalTradedVolume?: number;
      impliedVolatility?: number;
    };
    PE?: {
      lastPrice?: number;
      buyPrice1?: number;
      askPrice?: number;
      sellPrice1?: number;
      openInterest?: number;
      changeinOpenInterest?: number;
      totalTradedVolume?: number;
      impliedVolatility?: number;
    };
  }>;
}

export function analyzeOptionChain(params: {
  symbol: string;
  raw: RawOptionChainInput;
  mode: MarketMode;
  sourceTimestamp: string;
  rate?: number;
  isStale?: boolean;
}): OptionChainAnalytics {
  const upper = params.symbol.toUpperCase();
  const spot = params.raw.underlyingValue;
  const rate = params.rate ?? DEFAULT_RISK_FREE_RATE;
  const nowMs = Date.parse(params.sourceTimestamp) || Date.now();
  const expiry = params.raw.rows[0]?.expiryDate ?? params.raw.expiryDates[0] ?? '';
  const timeYears = timeToExpiryYears(expiry, nowMs);

  let totalCeOi = 0;
  let totalPeOi = 0;
  let netCeChgOi = 0;
  let netPeChgOi = 0;
  let totalCeVol = 0;
  let totalPeVol = 0;

  const callWalls: Array<{ strike: number; oi: number }> = [];
  const putWalls: Array<{ strike: number; oi: number }> = [];

  const rows: OptionStrikeRow[] = params.raw.rows
    .slice()
    .sort((a, b) => a.strikePrice - b.strikePrice)
    .map((r) => {
      const strike = Number(r.strikePrice);
      const rowExpiry = r.expiryDate || expiry;

      const buildLeg = (
        legRaw: NonNullable<typeof r.CE> | undefined,
        optionType: 'CE' | 'PE'
      ): OptionSideQuote | undefined => {
        if (!legRaw) return undefined;
        const ltp = Number(legRaw.lastPrice ?? 0);
        const rawIvPct = Number(legRaw.impliedVolatility ?? 0);
        const ivDecimal =
          rawIvPct > 0.5
            ? rawIvPct / 100
            : ltp > 0 && spot > 0
              ? solveImpliedVolatility({
                  marketPrice: ltp,
                  spot,
                  strike,
                  timeYears,
                  rate,
                  optionType
                })
              : 0.15;

        const greeks = bsmPriceAndGreeks({
          spot: spot || strike,
          strike,
          timeYears,
          rate,
          volatility: ivDecimal,
          optionType
        });

        const oi = Number(legRaw.openInterest ?? 0);
        const chgOi = Number(legRaw.changeinOpenInterest ?? 0);
        const vol = Number(legRaw.totalTradedVolume ?? 0);
        if (optionType === 'CE') {
          totalCeOi += oi;
          netCeChgOi += chgOi;
          totalCeVol += vol;
          callWalls.push({ strike, oi });
        } else {
          totalPeOi += oi;
          netPeChgOi += chgOi;
          totalPeVol += vol;
          putWalls.push({ strike, oi });
        }

        return {
          instrumentKey: `OPTIDX:${upper}:${rowExpiry}:${strike}:${optionType}`,
          lastPrice: ltp,
          bidPrice: Number(legRaw.buyPrice1 ?? ltp),
          askPrice: Number(legRaw.askPrice ?? legRaw.sellPrice1 ?? ltp),
          openInterest: oi,
          changeInOpenInterest: Number(legRaw.changeinOpenInterest ?? 0),
          totalTradedVolume: vol,
          impliedVolatility: Number((ivDecimal * 100).toFixed(2)),
          greeks
        };
      };

      return {
        strike,
        expiry: rowExpiry,
        ce: buildLeg(r.CE, 'CE'),
        pe: buildLeg(r.PE, 'PE')
      };
    });

  // ATM strike
  let atmStrike = spot;
  let minDist = Infinity;
  let atmStraddlePrice = 0;
  let ivSkew = 0;

  for (const row of rows) {
    const dist = Math.abs(row.strike - spot);
    if (dist < minDist) {
      minDist = dist;
      atmStrike = row.strike;
      atmStraddlePrice = Number(
        ((row.ce?.lastPrice ?? 0) + (row.pe?.lastPrice ?? 0)).toFixed(2)
      );
      ivSkew = Number(
        ((row.pe?.impliedVolatility ?? 0) - (row.ce?.impliedVolatility ?? 0)).toFixed(2)
      );
    }
  }

  // Max Pain strike calculation
  let maxPain = atmStrike;
  let lowestPayout = Infinity;
  for (const candidate of rows) {
    let payout = 0;
    for (const row of rows) {
      const ceOi = row.ce?.openInterest ?? 0;
      const peOi = row.pe?.openInterest ?? 0;
      if (candidate.strike > row.strike) {
        payout += (candidate.strike - row.strike) * ceOi;
      } else if (candidate.strike < row.strike) {
        payout += (row.strike - candidate.strike) * peOi;
      }
    }
    if (payout < lowestPayout) {
      lowestPayout = payout;
      maxPain = candidate.strike;
    }
  }

  callWalls.sort((a, b) => b.oi - a.oi);
  putWalls.sort((a, b) => b.oi - a.oi);

  return {
    symbol: upper,
    expiry,
    availableExpiries: params.raw.expiryDates,
    spotPrice: spot,
    pcrOi: totalCeOi > 0 ? Number((totalPeOi / totalCeOi).toFixed(3)) : 0,
    pcrVolume: totalCeVol > 0 ? Number((totalPeVol / totalCeVol).toFixed(3)) : 0,
    maxPain,
    atmStrike,
    atmStraddlePrice,
    ivSkew,
    totalCeOi,
    totalPeOi,
    netCeChgOi,
    netPeChgOi,
    topCallWalls: callWalls.slice(0, 3),
    topPutWalls: putWalls.slice(0, 3),
    rows,
    sourceTimestamp: params.sourceTimestamp,
    mode: params.mode,
    isStale: params.isStale ?? false
  };
}
