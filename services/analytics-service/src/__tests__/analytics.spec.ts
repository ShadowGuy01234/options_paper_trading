import { describe, expect, it } from 'vitest';
import type { Candle, PatternConfig } from '@paper-trade/shared';
import { CandleAggregator } from '../candleAggregator.js';
import { computeIndicators } from '../indicators.js';
import { analyzeOptionChain } from '../optionAnalytics.js';
import { OiMovementTracker } from '../oiTracker.js';
import { detectPatternsForCandle } from '../patternEngine.js';

function makeSeries(count: number, startTs = 1796100000): Candle[] {
  const out: Candle[] = [];
  let price = 25850;
  for (let i = 0; i < count; i++) {
    const open = price;
    const close = open + (i % 3 === 0 ? -3 : 6);
    out.push({
      symbol: 'NIFTY 50',
      timeframe: '5m',
      ts: startTs + i * 300,
      open,
      high: Math.max(open, close) + 8,
      low: Math.min(open, close) - 6,
      close,
      volume: 1_000_000 + i * 10_000,
      isClosed: true
    });
    price = close;
  }
  return out;
}

describe('@paper-trade/analytics-service', () => {
  it('aggregates ticks across multiple timeframes and closes rolled buckets', () => {
    const agg = new CandleAggregator();
    const r1 = agg.ingestTick('NIFTY 50', 25900, 1796100010, 100);
    expect(r1['1m'].closedBar).toBeNull();
    expect(r1['5m'].updated.open).toBe(25900);

    const r2 = agg.ingestTick('NIFTY 50', 25925, 1796100075, 200); // next 1m bucket, same 5m bucket
    expect(r2['1m'].closedBar?.close).toBe(25900);
    expect(r2['5m'].closedBar).toBeNull();
    expect(r2['5m'].updated.high).toBe(25925);
  });

  it('computes EMA, RSI, MACD, Bollinger Bands, ATR, and VWAP', () => {
    const series = makeSeries(60);
    const inds = computeIndicators(series);
    const last = inds[inds.length - 1]!;
    expect(last.ema9).toBeDefined();
    expect(last.ema21).toBeDefined();
    expect(last.ema50).toBeDefined();
    expect(last.rsi14).toBeGreaterThan(0);
    expect(last.rsi14).toBeLessThan(100);
    expect(last.macd).toBeDefined();
    expect(last.bb?.upper).toBeGreaterThan(last.bb!.lower);
    expect(last.atr14).toBeGreaterThan(0);
    expect(last.vwap).toBeGreaterThan(25000);
  });

  it('computes Option Chain PCR, Max Pain, OI walls, and BSM Greeks', () => {
    const chain = analyzeOptionChain({
      symbol: 'NIFTY',
      mode: 'REPLAY',
      sourceTimestamp: '2026-12-03T05:00:00.000Z',
      raw: {
        expiryDates: ['08-Dec-2026'],
        underlyingValue: 25910,
        rows: [
          {
            strikePrice: 25800,
            expiryDate: '08-Dec-2026',
            CE: { lastPrice: 230, openInterest: 900_000, impliedVolatility: 14.5 },
            PE: { lastPrice: 95, openInterest: 3_200_000, impliedVolatility: 15.2 }
          },
          {
            strikePrice: 25900,
            expiryDate: '08-Dec-2026',
            CE: { lastPrice: 165, openInterest: 2_100_000, impliedVolatility: 14.2 },
            PE: { lastPrice: 135, openInterest: 2_400_000, impliedVolatility: 14.9 }
          },
          {
            strikePrice: 26000,
            expiryDate: '08-Dec-2026',
            CE: { lastPrice: 105, openInterest: 4_000_000, impliedVolatility: 13.8 },
            PE: { lastPrice: 195, openInterest: 800_000, impliedVolatility: 15.0 }
          }
        ]
      }
    });

    expect(chain.atmStrike).toBe(25900);
    expect(chain.atmStraddlePrice).toBe(300);
    expect(chain.topCallWalls[0]?.strike).toBe(26000);
    expect(chain.topPutWalls[0]?.strike).toBe(25800);
    expect(chain.maxPain).toBe(25900);
    expect(chain.pcrOi).toBeCloseTo(6_400_000 / 7_000_000, 2);
    expect(chain.rows[1]?.ce?.greeks.delta).toBeGreaterThan(0.4);
  });

  it('detects pinned/custom 5m candlestick patterns with confluence tags', () => {
    const candles = makeSeries(25);
    const lastTs = candles[candles.length - 1]!.ts;
    const pinbar: Candle = {
      symbol: 'NIFTY 50',
      timeframe: '5m',
      ts: lastTs + 300,
      open: 25905,
      high: 25912,
      low: 25860,
      close: 25910,
      volume: 3_200_000,
      isClosed: true
    };
    const fullSeries = [...candles, pinbar];
    const indicators = computeIndicators(fullSeries);

    const configs: PatternConfig[] = [
      {
        id: 'pat-1',
        name: 'My Favorite Pinbar',
        basePattern: 'BULLISH_PINBAR_HAMMER',
        isPinned: true,
        enabled: true,
        timeframes: ['5m'],
        rules: { minWickToBody: 2.0, minVolumeRatioVs20SMA: 1.2 }
      }
    ];

    const hits = detectPatternsForCandle({
      configs,
      candles: fullSeries,
      indicators
    });

    expect(hits).toHaveLength(1);
    expect(hits[0]?.patternName).toBe('My Favorite Pinbar');
    expect(hits[0]?.direction).toBe('BULLISH');
    expect(hits[0]?.confluenceTags).toContain('HIGH_VOLUME');

    // Flat zero-range bar (O=H=L=C) must never trigger Doji spam
    const flatSeries: Candle[] = [
      ...candles,
      {
        symbol: 'NIFTY 50',
        timeframe: '5m',
        ts: lastTs + 600,
        open: 25670,
        high: 25670,
        low: 25670,
        close: 25670,
        volume: 10_000,
        isClosed: true
      }
    ];
    const dojiCfg: PatternConfig[] = [
      {
        id: 'doji-1',
        name: 'Doji Indecision',
        basePattern: 'DOJI',
        isPinned: false,
        enabled: true,
        timeframes: ['5m'],
        rules: { maxBodyToRange: 0.12 }
      }
    ];
    expect(
      detectPatternsForCandle({
        configs: dojiCfg,
        candles: flatSeries,
        indicators: computeIndicators(flatSeries)
      })
    ).toHaveLength(0);
  });

  it('triggers Floor->Ceiling reversal signal only on meaningful OI shift and stays silent when flat', () => {
    const tracker = new OiMovementTracker();
    const makeChain = (tsIso: string, spot: number, strikes: Array<{ k: number; ce: number; pe: number; ceChg?: number; peChg?: number }>) =>
      analyzeOptionChain({
        symbol: 'NIFTY',
        mode: 'REPLAY',
        sourceTimestamp: tsIso,
        raw: {
          expiryDates: ['08-Dec-2026'],
          underlyingValue: spot,
          rows: strikes.map((s) => ({
            strikePrice: s.k,
            expiryDate: '08-Dec-2026',
            CE: { lastPrice: 120, openInterest: s.ce, changeinOpenInterest: s.ceChg ?? 0, impliedVolatility: 14 },
            PE: { lastPrice: 110, openInterest: s.pe, changeinOpenInterest: s.peChg ?? 0, impliedVolatility: 14.5 }
          }))
        }
      });

    // Baseline: 25800 has strong Put floor (3.2M PE vs 1.4M CE)
    const c1 = makeChain('2026-12-02T04:00:00.000Z', 25820, [
      { k: 25750, ce: 900_000, pe: 2_600_000 },
      { k: 25800, ce: 1_400_000, pe: 3_200_000 },
      { k: 25850, ce: 2_500_000, pe: 1_200_000 }
    ]);
    expect(tracker.evaluate(c1)).toHaveLength(0);

    // Quiet snapshot (no material movement) -> indicator must remain silent
    const cQuiet = makeChain('2026-12-02T04:03:00.000Z', 25818, [
      { k: 25750, ce: 905_000, pe: 2_605_000 },
      { k: 25800, ce: 1_410_000, pe: 3_190_000 },
      { k: 25850, ce: 2_510_000, pe: 1_195_000 }
    ]);
    expect(tracker.evaluate(cQuiet)).toHaveLength(0);

    // Sharp breakdown: 25800 Put writers unwind heavily while Call writers flood in -> Floor->Ceiling!
    const cFlip = makeChain('2026-12-02T04:05:00.000Z', 25775, [
      { k: 25750, ce: 1_100_000, pe: 2_550_000 },
      { k: 25800, ce: 3_100_000, pe: 2_100_000, ceChg: 1_700_000, peChg: -1_100_000 },
      { k: 25850, ce: 2_600_000, pe: 1_150_000 }
    ]);
    const signals = tracker.evaluate(cFlip);
    expect(signals.some((s) => s.strike === 25800 && s.kind === 'FLOOR_TO_CEILING' && s.direction === 'BEARISH')).toBe(true);
  });

  it('buckets 1D candles strictly by IST calendar day (00:00 IST)', () => {
    const agg = new CandleAggregator();
    const openIst = Math.floor(Date.parse('2026-12-15T09:15:00+05:30') / 1000);
    const closeIst = Math.floor(Date.parse('2026-12-15T15:30:00+05:30') / 1000);
    const nextDayIst = Math.floor(Date.parse('2026-12-16T09:15:00+05:30') / 1000);

    agg.ingestDailyTick('NIFTY 50', 25800, openIst, 1000);
    agg.ingestDailyTick('NIFTY 50', 25920, closeIst, 2000);
    agg.ingestDailyTick('NIFTY 50', 25950, nextDayIst, 1500);

    const series = agg.getSeries('NIFTY 50', '1D');
    expect(series).toHaveLength(2);
    expect(series[0]?.ts).toBe(Math.floor(Date.parse('2026-12-15T00:00:00+05:30') / 1000));
    expect(series[0]?.open).toBe(25800);
    expect(series[0]?.close).toBe(25920);
    expect(series[1]?.ts).toBe(Math.floor(Date.parse('2026-12-16T00:00:00+05:30') / 1000));
  });
});
