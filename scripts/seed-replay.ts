import pg from 'pg';
import {
  bsmPriceAndGreeks,
  roundToTick,
  timeToExpiryYears,
  type IndexQuote
} from '@paper-trade/shared';

const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://paper_trade:paper_trade_secret@localhost:5432/paper_trade';

interface SeedBar {
  tsIso: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/**
 * Generates 75 realistic 5-minute bars (09:15 to 15:25 IST) with engineered technical structures:
 * - Morning dip -> Bullish Pinbar at bar 12 -> trend rally
 * - Midday consolidation + Inside Bar at bar 38 -> breakout
 * - Afternoon surge -> Bearish Shooting Star near resistance at bar 64
 */
function buildNiftySessionBars(sessionDate: string): SeedBar[] {
  const startMs = Date.parse(`${sessionDate}T03:45:00.000Z`); // 09:15 IST
  const bars: SeedBar[] = [];

  let price = 25880;
  for (let i = 0; i < 75; i++) {
    const tsIso = new Date(startMs + i * 5 * 60_000).toISOString();
    let open = price;
    let high = open + 12;
    let low = open - 10;
    let close = open + 4;
    let volume = 1_200_000 + (i % 7) * 140_000;

    if (i < 12) {
      // Morning pullback toward 25820 support
      close = open - 5;
      high = open + 6;
      low = close - 7;
    } else if (i === 12) {
      // Bullish Pinbar / Hammer reversal at support
      open = 25825;
      close = 25832;
      high = 25834;
      low = 25792;
      volume = 2_650_000;
    } else if (i > 12 && i <= 36) {
      // Steady bullish trend leg
      close = open + 8.5;
      high = close + 7;
      low = open - 5;
    } else if (i === 37) {
      // Mother bar before Inside Bar
      open = 26020;
      high = 26052;
      low = 26002;
      close = 26040;
      volume = 2_100_000;
    } else if (i === 38) {
      // Tight Inside Bar
      open = 26032;
      high = 26044;
      low = 26018;
      close = 26038;
      volume = 1_100_000;
    } else if (i > 38 && i <= 63) {
      close = open + 3.2;
      high = close + 8;
      low = open - 6;
    } else if (i === 64) {
      // Bearish Shooting Star at 26140 resistance
      open = 26118;
      close = 26110;
      low = 26106;
      high = 26158;
      volume = 2_800_000;
    } else {
      close = open - 7.5;
      high = open + 4;
      low = close - 8;
    }

    bars.push({
      tsIso,
      open: Number(open.toFixed(2)),
      high: Number(high.toFixed(2)),
      low: Number(low.toFixed(2)),
      close: Number(close.toFixed(2)),
      volume
    });
    price = close;
  }

  return bars;
}

function buildChainForSpot(symbol: string, spot: number, expiry: string, nowMs: number, step: number) {
  const atm = Math.round(spot / step) * step;
  const T = timeToExpiryYears(expiry, nowMs);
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
    const callOiBase = Math.max(200_000, Math.round((14 - Math.abs(offset - 2)) * 350_000));
    const putOiBase = Math.max(200_000, Math.round((14 - Math.abs(offset + 2)) * 360_000));

    rows.push({
      strikePrice: strike,
      expiryDate: expiry,
      CE: {
        lastPrice: callPrice,
        buyPrice1: Math.max(0.05, roundToTick(callPrice - 0.15)),
        askPrice: roundToTick(callPrice + 0.15),
        openInterest: callOiBase,
        changeinOpenInterest: Math.round(callOiBase * 0.08),
        totalTradedVolume: callOiBase * 3,
        impliedVolatility: Number((skewIv * 100).toFixed(2))
      },
      PE: {
        lastPrice: putPrice,
        buyPrice1: Math.max(0.05, roundToTick(putPrice - 0.15)),
        askPrice: roundToTick(putPrice + 0.15),
        openInterest: putOiBase,
        changeinOpenInterest: Math.round(putOiBase * 0.09),
        totalTradedVolume: putOiBase * 3,
        impliedVolatility: Number(((skewIv + 0.005) * 100).toFixed(2))
      }
    });
  }

  return {
    expiryDates: [expiry, '15-Dec-2026', '29-Dec-2026'],
    underlyingValue: spot,
    rows
  };
}

async function seed(): Promise<void> {
  const pool = new pg.Pool({ connectionString: DATABASE_URL });
  const sessionDate = '2026-12-01';
  const expiry = '08-Dec-2026';
  const niftyBars = buildNiftySessionBars(sessionDate);

  try {
    await pool.query('BEGIN');
    await pool.query('DELETE FROM replay_snapshots WHERE session_date = $1::date', [sessionDate]);

    let cumulativePv = 0;
    let cumulativeVol = 0;

    for (let i = 0; i < niftyBars.length; i++) {
      const bar = niftyBars[i]!;
      const seq = i + 1;
      const recordedMs = Date.parse(bar.tsIso);

      const typical = (bar.high + bar.low + bar.close) / 3;
      cumulativePv += typical * bar.volume;
      cumulativeVol += bar.volume;
      const vwap = Number((cumulativePv / cumulativeVol).toFixed(2));

      await pool.query(
        `INSERT INTO candles (symbol, timeframe, ts, open, high, low, close, volume, vwap, is_closed)
         VALUES ('NIFTY 50', '5m', $1::timestamptz, $2, $3, $4, $5, $6, $7, TRUE)
         ON CONFLICT (symbol, timeframe, ts) DO UPDATE
           SET open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low,
               close = EXCLUDED.close, volume = EXCLUDED.volume, vwap = EXCLUDED.vwap`,
        [bar.tsIso, bar.open, bar.high, bar.low, bar.close, bar.volume, vwap]
      );

      const bankSpot = Number((64150 + (bar.close - 25880) * 2.15).toFixed(2));
      const finSpot = Number((26900 + (bar.close - 25880) * 1.05).toFixed(2));

      const indicesPayload: IndexQuote[] = [
        {
          symbol: 'NIFTY 50',
          last: bar.close,
          open: niftyBars[0]!.open,
          high: Math.max(...niftyBars.slice(0, i + 1).map((b) => b.high)),
          low: Math.min(...niftyBars.slice(0, i + 1).map((b) => b.low)),
          previousClose: 25893.25,
          variation: Number((bar.close - 25893.25).toFixed(2)),
          percentChange: Number((((bar.close - 25893.25) / 25893.25) * 100).toFixed(2))
        },
        {
          symbol: 'NIFTY BANK',
          last: bankSpot,
          open: 64150,
          high: bankSpot + 65,
          low: 64010,
          previousClose: 64168.05,
          variation: Number((bankSpot - 64168.05).toFixed(2)),
          percentChange: Number((((bankSpot - 64168.05) / 64168.05) * 100).toFixed(2))
        },
        {
          symbol: 'NIFTY FIN SERVICE',
          last: finSpot,
          open: 26900,
          high: finSpot + 35,
          low: 26840,
          previousClose: 26910,
          variation: Number((finSpot - 26910).toFixed(2)),
          percentChange: Number((((finSpot - 26910) / 26910) * 100).toFixed(2))
        },
        {
          symbol: 'INDIA VIX',
          last: 14.85,
          open: 15.1,
          high: 15.3,
          low: 14.6,
          previousClose: 15.2,
          variation: -0.35,
          percentChange: -2.3
        }
      ];

      await pool.query(
        `INSERT INTO replay_snapshots (session_date, seq, recorded_at, payload_type, symbol, payload)
         VALUES ($1::date, $2, $3::timestamptz, 'INDICES', 'ALL', $4::jsonb)`,
        [sessionDate, seq, bar.tsIso, JSON.stringify(indicesPayload)]
      );

      for (const [sym, spot, step] of [
        ['NIFTY', bar.close, 50],
        ['BANKNIFTY', bankSpot, 100],
        ['FINNIFTY', finSpot, 50]
      ] as const) {
        const chain = buildChainForSpot(sym, spot, expiry, recordedMs, step);
        await pool.query(
          `INSERT INTO replay_snapshots (session_date, seq, recorded_at, payload_type, symbol, payload)
           VALUES ($1::date, $2, $3::timestamptz, 'CHAIN', $4, $5::jsonb)`,
          [sessionDate, seq, bar.tsIso, sym, JSON.stringify(chain)]
        );
      }
    }

    await pool.query('COMMIT');
    console.log(`[seed-replay] Seeded ${niftyBars.length} replay steps & 5m candles for ${sessionDate}`);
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
