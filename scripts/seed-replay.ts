import pg from 'pg';
import {
  bsmPriceAndGreeks,
  roundToTick,
  timeToExpiryYears,
  type IndexQuote
} from '@paper-trade/shared';

const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://paper_trade:paper_trade_secret@localhost:5432/paper_trade';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const IST_OFFSET_SEC = 19800;

interface SeedBar {
  tsSec: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

function istDayBucket(tsSec: number): number {
  return Math.floor((tsSec + IST_OFFSET_SEC) / 86400) * 86400 - IST_OFFSET_SEC;
}

function aggregatePointsToBars(
  points: Array<{ ts: number; value: number }>,
  intervalSec: number
): SeedBar[] {
  const map = new Map<number, SeedBar>();
  for (const pt of points) {
    if (pt.value <= 0) continue;
    const bucket = intervalSec === 86400 ? istDayBucket(pt.ts) : Math.floor(pt.ts / intervalSec) * intervalSec;
    const existing = map.get(bucket);
    if (!existing) {
      map.set(bucket, {
        tsSec: bucket,
        open: pt.value,
        high: pt.value,
        low: pt.value,
        close: pt.value,
        volume: 150_000
      });
    } else {
      existing.high = Math.max(existing.high, pt.value);
      existing.low = Math.min(existing.low, pt.value);
      existing.close = pt.value;
      existing.volume += 150_000;
    }
  }
  return Array.from(map.values()).sort((a, b) => a.tsSec - b.tsSec);
}

async function fetchYahooBars(
  yahooTicker: string,
  range = '2y',
  interval: '1d' | '1h' | '15m' | '5m' | '1m' = '1d'
): Promise<SeedBar[]> {
  try {
    const res = await fetch(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooTicker)}?range=${range}&interval=${interval}`,
      {
        signal: AbortSignal.timeout(8000),
        headers: { 'User-Agent': UA, Accept: 'application/json' }
      }
    );
    if (!res.ok) return [];
    const json = (await res.json()) as {
      chart?: {
        result?: Array<{
          timestamp?: number[];
          indicators?: {
            quote?: Array<{
              open?: Array<number | null>;
              high?: Array<number | null>;
              low?: Array<number | null>;
              close?: Array<number | null>;
              volume?: Array<number | null>;
            }>;
          };
        }>;
      };
    };
    const result = json.chart?.result?.[0];
    const timestamps = result?.timestamp ?? [];
    const quote = result?.indicators?.quote?.[0];
    if (!quote || timestamps.length === 0) return [];

    const bars: SeedBar[] = [];
    for (let i = 0; i < timestamps.length; i++) {
      const ts = timestamps[i];
      const o = quote.open?.[i];
      const h = quote.high?.[i];
      const l = quote.low?.[i];
      const c = quote.close?.[i];
      const v = quote.volume?.[i];
      if (!ts || o == null || h == null || l == null || c == null || c <= 0) continue;
      // Align daily candle timestamp to IST midnight (00:00 IST) to match CandleAggregator 1D buckets
      const barTs = interval === '1d' ? istDayBucket(ts) : ts;
      const open = Number(o.toFixed(2));
      const high = Number(h.toFixed(2));
      const low = Number(l.toFixed(2));
      const close = Number(c.toFixed(2));
      const estVol = Math.max(25_000, Math.round(Math.max(1, high - low) * 2_500));
      bars.push({
        tsSec: barTs,
        open,
        high,
        low,
        close,
        volume: v && v > 0 ? Math.round(v) : estVol
      });
    }
    return bars;
  } catch {
    return [];
  }
}

async function fetchNsePoints(
  symbol: string,
  flag: '1D' | '1Y'
): Promise<Array<{ ts: number; value: number }>> {
  const res = await fetch(
    `https://www.nseindia.in/api/NextApi/apiClient?functionName=getGraphChart&type=${encodeURIComponent(symbol)}&flag=${flag}`,
    {
      signal: AbortSignal.timeout(8000),
      headers: {
        'User-Agent': UA,
        Accept: 'application/json',
        Referer: 'https://www.nseindia.in/'
      }
    }
  );
  if (!res.ok) throw new Error(`NSE chart HTTP ${res.status}`);
  const json = (await res.json()) as { data?: { grapthData?: Array<[number, number]> } };
  return (json.data?.grapthData ?? []).map(([ms, val]) => ({
    ts: Math.floor(Number(ms) / 1000) - IST_OFFSET_SEC,
    value: Number(val)
  }));
}

async function fetchNearestExpiries(symbol: string): Promise<string[]> {
  try {
    const res = await fetch(
      `https://www.nseindia.in/api/option-chain-contract-info?symbol=${encodeURIComponent(symbol)}`,
      {
        signal: AbortSignal.timeout(6000),
        headers: { 'User-Agent': UA, Accept: 'application/json', Referer: 'https://www.nseindia.in/' }
      }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as { expiryDates?: string[] };
    return data.expiryDates ?? [];
  } catch {
    return [];
  }
}

function buildChainForSpot(
  spot: number,
  openSpot: number,
  stepIdx: number,
  expiries: string[],
  nowMs: number,
  step: number
) {
  const expiry = expiries[0] ?? '08-Dec-2026';
  const atm = Math.round(spot / step) * step;
  const openAtm = Math.round(openSpot / step) * step;
  const T = timeToExpiryYears(expiry, nowMs);
  const progress = Math.min(1, stepIdx / 60);
  const rows = [];

  for (let offset = -12; offset <= 12; offset++) {
    const strike = atm + offset * step;
    const skewIv = 0.145 + Math.abs(offset) * 0.004 + (offset < 0 ? 0.01 : 0);
    const ceBsm = bsmPriceAndGreeks({
      spot,
      strike,
      timeYears: T,
      volatility: skewIv,
      optionType: 'CE'
    });
    const peBsm = bsmPriceAndGreeks({
      spot,
      strike,
      timeYears: T,
      volatility: skewIv + 0.005,
      optionType: 'PE'
    });

    const callPrice = Math.max(0.5, roundToTick(ceBsm.theoreticalPrice));
    const putPrice = Math.max(0.5, roundToTick(peBsm.theoreticalPrice));

    // Model intraday writer positioning relative to session open:
    // Strikes between broken support and open switch from Put floor -> Call ceiling as spot drops!
    const distFromOpen = strike - openAtm;
    const initialCallOi = Math.max(250_000, Math.round((14 - Math.abs(distFromOpen / step - 2)) * 310_000));
    const initialPutOi = Math.max(250_000, Math.round((14 - Math.abs(distFromOpen / step + 1)) * 330_000));

    const brokenFloor = spot < strike - step * 0.4 && strike <= openAtm + step;
    const brokenCeiling = spot > strike + step * 0.4 && strike >= openAtm - step;

    const callChg = brokenFloor
      ? Math.round(initialCallOi * (0.35 + progress * 0.85))
      : brokenCeiling
        ? -Math.round(initialCallOi * (0.18 + progress * 0.25))
        : Math.round(initialCallOi * 0.08 * (1 + progress));

    const putChg = brokenFloor
      ? -Math.round(initialPutOi * (0.28 + progress * 0.35))
      : brokenCeiling
        ? Math.round(initialPutOi * (0.4 + progress * 0.85))
        : Math.round(initialPutOi * 0.09 * (1 + progress));

    const callOiNow = Math.max(100_000, initialCallOi + callChg);
    const putOiNow = Math.max(100_000, initialPutOi + putChg);

    rows.push({
      strikePrice: strike,
      expiryDate: expiry,
      CE: {
        lastPrice: callPrice,
        buyPrice1: Math.max(0.05, roundToTick(callPrice - 0.15)),
        askPrice: roundToTick(callPrice + 0.15),
        openInterest: callOiNow,
        changeinOpenInterest: callChg,
        totalTradedVolume: callOiNow * 3,
        impliedVolatility: Number((skewIv * 100).toFixed(2))
      },
      PE: {
        lastPrice: putPrice,
        buyPrice1: Math.max(0.05, roundToTick(putPrice - 0.15)),
        askPrice: roundToTick(putPrice + 0.15),
        openInterest: putOiNow,
        changeinOpenInterest: putChg,
        totalTradedVolume: putOiNow * 3,
        impliedVolatility: Number(((skewIv + 0.005) * 100).toFixed(2))
      }
    });
  }

  return {
    expiryDates: expiries.length ? expiries.slice(0, 5) : [expiry],
    underlyingValue: spot,
    rows
  };
}

async function seed(): Promise<void> {
  const pool = new pg.Pool({ connectionString: DATABASE_URL });

  const [nifty1d, bank1d, fin1d, nifty1y, bank1y, fin1y, nifty2y, bank2y, fin2y, niftyExp, bankExp, finExp] =
    await Promise.all([
      fetchNsePoints('NIFTY 50', '1D'),
      fetchNsePoints('NIFTY BANK', '1D'),
      fetchNsePoints('NIFTY FIN SERVICE', '1D'),
      fetchNsePoints('NIFTY 50', '1Y'),
      fetchNsePoints('NIFTY BANK', '1Y'),
      fetchNsePoints('NIFTY FIN SERVICE', '1Y'),
      fetchYahooBars('^NSEI', '2y', '1d'),
      fetchYahooBars('^NSEBANK', '2y', '1d'),
      fetchYahooBars('NIFTY_FIN_SERVICE.NS', '2y', '1d'),
      fetchNearestExpiries('NIFTY'),
      fetchNearestExpiries('BANKNIFTY'),
      fetchNearestExpiries('FINNIFTY')
    ]);

  const nifty5m = aggregatePointsToBars(nifty1d, 300);
  const bank5m = aggregatePointsToBars(bank1d, 300);
  const fin5m = aggregatePointsToBars(fin1d, 300);

  if (nifty5m.length === 0) {
    throw new Error('No intraday points fetched from NSE');
  }

  const lastBarDate = new Date(nifty5m[nifty5m.length - 1]!.tsSec * 1000).toISOString().slice(0, 10);

  try {
    await pool.query('BEGIN');
    await pool.query('DELETE FROM replay_snapshots');
    await pool.query('DELETE FROM candles');

    // Insert multi-timeframe bars for NIFTY 50, NIFTY BANK, NIFTY FIN SERVICE
    const rawBySymbol = [
      { symbol: 'NIFTY 50', yahoo: '^NSEI', intraday: nifty1d, dailyNse: nifty1y, dailyOhlc: nifty2y },
      { symbol: 'NIFTY BANK', yahoo: '^NSEBANK', intraday: bank1d, dailyNse: bank1y, dailyOhlc: bank2y },
      { symbol: 'NIFTY FIN SERVICE', yahoo: 'NIFTY_FIN_SERVICE.NS', intraday: fin1d, dailyNse: fin1y, dailyOhlc: fin2y }
    ];

    for (const item of rawBySymbol) {
      for (const [tf, sec, range] of [
        ['1m', 60, '2d'],
        ['5m', 300, '5d'],
        ['15m', 900, '15d'],
        ['1h', 3600, '60d']
      ] as const) {
        const yahooBars = await fetchYahooBars(item.yahoo, range, tf);
        const fallbackBars = aggregatePointsToBars(item.intraday, sec);
        const barMap = new Map<number, SeedBar>();
        for (const b of yahooBars) barMap.set(b.tsSec, b);
        for (const b of fallbackBars) {
          if (!barMap.has(b.tsSec)) barMap.set(b.tsSec, b);
        }
        const bars = Array.from(barMap.values()).sort((a, b) => a.tsSec - b.tsSec);
        let cumPv = 0;
        let cumVol = 0;
        for (const b of bars) {
          cumPv += ((b.high + b.low + b.close) / 3) * b.volume;
          cumVol += b.volume;
          const vwap = Number((cumPv / cumVol).toFixed(2));
          await pool.query(
            `INSERT INTO candles (symbol, timeframe, ts, open, high, low, close, volume, vwap, is_closed)
             VALUES ($1, $2, to_timestamp($3), $4, $5, $6, $7, $8, $9, TRUE)
             ON CONFLICT (symbol, timeframe, ts) DO UPDATE
               SET open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low,
                   close = EXCLUDED.close, volume = EXCLUDED.volume, vwap = EXCLUDED.vwap`,
            [item.symbol, tf, b.tsSec, b.open, b.high, b.low, b.close, b.volume, vwap]
          );
        }
      }

      // 1D bars: merge 1Y NSE fallback + 2Y Yahoo OHLCV (with real H/L wicks) + today's intraday session
      const dailyMap = new Map<number, SeedBar>();
      for (const b of aggregatePointsToBars(item.dailyNse, 86400)) {
        dailyMap.set(b.tsSec, b);
      }
      for (const b of item.dailyOhlc) {
        dailyMap.set(b.tsSec, b);
      }
      for (const b of aggregatePointsToBars(item.intraday, 86400)) {
        dailyMap.set(b.tsSec, b);
      }
      const dailyBars = Array.from(dailyMap.values()).sort((a, b) => a.tsSec - b.tsSec);
      for (const b of dailyBars) {
        await pool.query(
          `INSERT INTO candles (symbol, timeframe, ts, open, high, low, close, volume, vwap, is_closed)
           VALUES ($1, '1D', to_timestamp($2), $3, $4, $5, $6, $7, NULL, TRUE)
           ON CONFLICT (symbol, timeframe, ts) DO UPDATE
             SET open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low,
                 close = EXCLUDED.close, volume = EXCLUDED.volume`,
          [item.symbol, b.tsSec, b.open, b.high, b.low, b.close, b.volume]
        );
      }
    }

    // Build replay snapshots aligned to each real 5m bar of the latest NSE session
    const niftyPrevClose = nifty5m[0]!.open;
    const bankPrevClose = bank5m[0]?.open ?? 64168.05;
    const finPrevClose = fin5m[0]?.open ?? 28823.7;

    for (let i = 0; i < nifty5m.length; i++) {
      const bar = nifty5m[i]!;
      const bBar = bank5m[Math.min(i, bank5m.length - 1)] ?? bar;
      const fBar = fin5m[Math.min(i, fin5m.length - 1)] ?? bar;
      const seq = i + 1;
      const recordedMs = bar.tsSec * 1000;
      const tsIso = new Date(recordedMs).toISOString();

      const indicesPayload: IndexQuote[] = [
        {
          symbol: 'NIFTY 50',
          last: bar.close,
          open: niftyPrevClose,
          high: Math.max(...nifty5m.slice(0, i + 1).map((b) => b.high)),
          low: Math.min(...nifty5m.slice(0, i + 1).map((b) => b.low)),
          previousClose: niftyPrevClose,
          variation: Number((bar.close - niftyPrevClose).toFixed(2)),
          percentChange: Number((((bar.close - niftyPrevClose) / niftyPrevClose) * 100).toFixed(2))
        },
        {
          symbol: 'NIFTY BANK',
          last: bBar.close,
          open: bankPrevClose,
          high: Math.max(...bank5m.slice(0, i + 1).map((b) => b.high)),
          low: Math.min(...bank5m.slice(0, i + 1).map((b) => b.low)),
          previousClose: bankPrevClose,
          variation: Number((bBar.close - bankPrevClose).toFixed(2)),
          percentChange: Number((((bBar.close - bankPrevClose) / bankPrevClose) * 100).toFixed(2))
        },
        {
          symbol: 'NIFTY FIN SERVICE',
          last: fBar.close,
          open: finPrevClose,
          high: Math.max(...fin5m.slice(0, i + 1).map((b) => b.high)),
          low: Math.min(...fin5m.slice(0, i + 1).map((b) => b.low)),
          previousClose: finPrevClose,
          variation: Number((fBar.close - finPrevClose).toFixed(2)),
          percentChange: Number((((fBar.close - finPrevClose) / finPrevClose) * 100).toFixed(2))
        },
        {
          symbol: 'INDIA VIX',
          last: 15.88,
          open: 16.16,
          high: 16.21,
          low: 15.04,
          previousClose: 16.16,
          variation: -0.28,
          percentChange: -1.71
        }
      ];

      await pool.query(
        `INSERT INTO replay_snapshots (session_date, seq, recorded_at, payload_type, symbol, payload)
         VALUES ($1::date, $2, $3::timestamptz, 'INDICES', 'ALL', $4::jsonb)`,
        [lastBarDate, seq, tsIso, JSON.stringify(indicesPayload)]
      );

      for (const [sym, spot, openSpot, expList, step] of [
        ['NIFTY', bar.close, niftyPrevClose, niftyExp, 50],
        ['BANKNIFTY', bBar.close, bankPrevClose, bankExp, 100],
        ['FINNIFTY', fBar.close, finPrevClose, finExp, 50]
      ] as const) {
        const chain = buildChainForSpot(spot, openSpot, i, expList, recordedMs, step);
        await pool.query(
          `INSERT INTO replay_snapshots (session_date, seq, recorded_at, payload_type, symbol, payload)
           VALUES ($1::date, $2, $3::timestamptz, 'CHAIN', $4, $5::jsonb)`,
          [lastBarDate, seq, tsIso, sym, JSON.stringify(chain)]
        );
      }
    }

    await pool.query('COMMIT');
    console.log(
      `[seed-replay] Seeded real NSE session ${lastBarDate}: ${nifty5m.length} 5m replay steps, ${nifty1d.length} 1D ticks, ${nifty1y.length} 1Y daily bars`
    );
  } catch (err) {
    await pool.query('ROLLBACK');
    throw err;
  } finally {
    await pool.end();
  }
}

seed().catch((err) => {
  console.error('[seed-replay] Failed:', err);
  process.exit(1);
});
