import Fastify from 'fastify';
import { Redis } from 'ioredis';
import pg from 'pg';
import {
  REDIS_KEYS,
  ReplayControlSchema,
  type Candle,
  type TickEnvelope,
  type Timeframe
} from '@paper-trade/shared';
import { NseAdapter } from './nseAdapter.js';
import { MacroPoller } from './macroPoller.js';
import { ReplayDriver } from './replayDriver.js';

const PORT = Number(process.env.PORT ?? 4001);
const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://paper_trade:paper_trade_secret@localhost:5432/paper_trade';
const NSE_POLL_INTERVAL_MS = Number(process.env.NSE_POLL_INTERVAL_MS ?? 3500);
const MACRO_POLL_INTERVAL_MS = Number(process.env.MACRO_POLL_INTERVAL_MS ?? 45000);

const SUBSCRIBED_CHAINS = ['NIFTY', 'BANKNIFTY', 'FINNIFTY'];
const BACKFILL_SYMBOLS: Array<{ sym: string; yahoo: string }> = [
  { sym: 'NIFTY 50', yahoo: '^NSEI' },
  { sym: 'NIFTY BANK', yahoo: '^NSEBANK' },
  { sym: 'NIFTY FIN SERVICE', yahoo: 'NIFTY_FIN_SERVICE.NS' }
];
const IST_OFFSET_SEC = 19800;

async function fetchYahooOhlcBars(
  symbol: string,
  yahooTicker: string,
  tf: Timeframe,
  range: string,
  interval: string
): Promise<Candle[]> {
  try {
    const res = await fetch(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooTicker)}?range=${range}&interval=${interval}`,
      {
        signal: AbortSignal.timeout(8000),
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; PaperTradeIngestor/1.0)',
          Accept: 'application/json'
        }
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

    const bars: Candle[] = [];
    for (let i = 0; i < timestamps.length; i++) {
      const ts = timestamps[i];
      const o = quote.open?.[i];
      const h = quote.high?.[i];
      const l = quote.low?.[i];
      const c = quote.close?.[i];
      const v = quote.volume?.[i];
      if (!ts || o == null || h == null || l == null || c == null || c <= 0) continue;
      const barTs =
        tf === '1D'
          ? Math.floor((ts + IST_OFFSET_SEC) / 86400) * 86400 - IST_OFFSET_SEC
          : ts;
      const open = Number(o.toFixed(2));
      const high = Number(h.toFixed(2));
      const low = Number(l.toFixed(2));
      const close = Number(c.toFixed(2));
      const estVol = Math.max(25_000, Math.round(Math.max(1, high - low) * 2_500));
      bars.push({
        symbol,
        timeframe: tf,
        ts: barTs,
        open,
        high,
        low,
        close,
        volume: v && v > 0 ? Math.round(v) : estVol,
        isClosed: true
      });
    }
    return bars;
  } catch {
    return [];
  }
}

function parseNseIstTimestampIso(raw: string | undefined): string {
  // NSE /api/marketStatus often returns date-only tradeDate (e.g. "16-Dec-2026") without a clock time.
  // Only trust raw if it actually includes HH:MM; otherwise use current live UTC time so ticks bucket to the live minute.
  if (!raw || !/\d{1,2}:\d{2}/.test(raw)) {
    return new Date().toISOString();
  }
  const parsed = Date.parse(`${raw.trim()} GMT+0530`);
  if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
  const fallback = Date.parse(raw);
  return Number.isNaN(fallback) ? new Date().toISOString() : new Date(fallback).toISOString();
}

async function publishEnvelope(redis: Redis, envelope: TickEnvelope): Promise<void> {
  const serialized = JSON.stringify(envelope);
  await redis.xadd(
    REDIS_KEYS.STREAM_TICKS,
    'MAXLEN',
    '~',
    String(REDIS_KEYS.STREAM_MAX_LEN),
    '*',
    'data',
    serialized
  );

  if (envelope.type === 'INDICES') {
    await redis.set(REDIS_KEYS.CACHE_INDICES, serialized, 'EX', 60);
    await redis.publish(REDIS_KEYS.PUBSUB_INDICES, serialized);
  } else if (envelope.type === 'MACRO') {
    await redis.set(REDIS_KEYS.CACHE_MACRO, serialized, 'EX', 180);
    await redis.publish(REDIS_KEYS.PUBSUB_MACRO, serialized);
  }
}

async function main(): Promise<void> {
  const app = Fastify({ logger: true });
  const redis = new Redis(REDIS_URL);
  const pool = new pg.Pool({ connectionString: DATABASE_URL });
  const nse = new NseAdapter();
  const macroPoller = new MacroPoller();
  const replay = new ReplayDriver();

  let liveSeq = 1;
  let lastLiveRecordMs = 0;
  let metricsCount = 0;

  const seqRes = await pool
    .query<{ next_seq: number }>(
      `SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq FROM replay_snapshots WHERE session_date = CURRENT_DATE`
    )
    .catch(() => ({ rows: [{ next_seq: 1 }] }));
  liveSeq = Number(seqRes.rows[0]?.next_seq ?? 1);

  await replay.loadFromDb(pool).catch((err) => {
    app.log.warn({ err }, 'No initial replay snapshots loaded yet');
  });
  await redis.set(REDIS_KEYS.CACHE_REPLAY_STATUS, JSON.stringify(replay.getStatus()));

  const syncReplayStatus = async () => {
    await redis.set(REDIS_KEYS.CACHE_REPLAY_STATUS, JSON.stringify(replay.getStatus()));
  };

  app.get('/healthz', async () => ({ ok: true, service: 'market-ingestor' }));

  app.get('/readyz', async (_req, reply) => {
    try {
      await redis.ping();
      await pool.query('SELECT 1');
      return { ok: true, nseBreaker: nse.breaker.getState(), macroBreaker: macroPoller.breaker.getState() };
    } catch (err) {
      return reply.status(503).send({ ok: false, error: (err as Error).message });
    }
  });

  app.get('/metrics', async () => ({
    service: 'market-ingestor',
    ticksPublished: metricsCount,
    replayStatus: replay.getStatus(),
    nseBreaker: nse.breaker.getState(),
    macroBreaker: macroPoller.breaker.getState()
  }));

  app.get('/replay/status', async () => replay.getStatus());

  app.post('/replay/control', async (req, reply) => {
    const parsed = ReplayControlSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }
    const { mode, action, speed, sessionDate } = parsed.data;
    if (sessionDate) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(sessionDate)) {
        return reply.status(400).send({ error: 'sessionDate must be YYYY-MM-DD' });
      }
      await replay.loadFromDb(pool, sessionDate);
    }
    if (mode) {
      replay.setMode(mode);
      if (mode === 'LIVE') {
        void backfillLatestNse();
      }
    }
    if (speed) replay.setSpeed(speed);
    if (action === 'PLAY') replay.setPlaying(true);
    if (action === 'PAUSE') replay.setPlaying(false);
    if (action === 'RESTART') replay.restart();
    if (action === 'STEP' || action === 'RESTART' || mode === 'REPLAY') {
      const batch = await replay.nextStep();
      for (const env of batch) {
        await publishEnvelope(redis, env);
        metricsCount++;
      }
    }
    await syncReplayStatus();
    return replay.getStatus();
  });

  // Backfill real multi-timeframe OHLCV (Yahoo) + latest NSE 1D intraday points
  const backfillLatestNse = async (): Promise<void> => {
    for (const { sym, yahoo } of BACKFILL_SYMBOLS) {
      try {
        const [bars1d, bars1h, bars15m, bars5m, bars1m, intraday, daily] = await Promise.all([
          fetchYahooOhlcBars(sym, yahoo, '1D', '2y', '1d'),
          fetchYahooOhlcBars(sym, yahoo, '1h', '60d', '1h'),
          fetchYahooOhlcBars(sym, yahoo, '15m', '15d', '15m'),
          fetchYahooOhlcBars(sym, yahoo, '5m', '5d', '5m'),
          fetchYahooOhlcBars(sym, yahoo, '1m', '2d', '1m'),
          nse.fetchIndexIntraday(sym, '1D').catch(() => []),
          nse.fetchIndexIntraday(sym, '1Y').catch(() => [])
        ]);
        const candlesByTf: Partial<Record<Timeframe, Candle[]>> = {
          '1D': bars1d,
          '1h': bars1h,
          '15m': bars15m,
          '5m': bars5m,
          '1m': bars1m
        };
        const hasAny =
          bars1d.length > 0 ||
          bars1h.length > 0 ||
          bars15m.length > 0 ||
          bars5m.length > 0 ||
          bars1m.length > 0 ||
          intraday.length > 0 ||
          daily.length > 0;
        if (hasAny) {
          const lastTs =
            bars1m[bars1m.length - 1]?.ts ??
            intraday[intraday.length - 1]?.ts ??
            bars1d[bars1d.length - 1]?.ts ??
            Math.floor(Date.now() / 1000);
          await publishEnvelope(redis, {
            type: 'BACKFILL',
            symbol: sym,
            mode: 'LIVE',
            sourceTimestamp: new Date(lastTs * 1000).toISOString(),
            ingestedAt: new Date().toISOString(),
            isStale: false,
            payload: { candlesByTf, intraday, daily }
          });
          metricsCount++;
        }
      } catch (err) {
        app.log.warn({ sym, err: (err as Error).message }, 'Backfill skipped');
      }
    }
  };

  // Live vs Replay Tick Loop
  let tickTimer: NodeJS.Timeout | null = null;
  const runTickLoop = async (): Promise<void> => {
    const status = replay.getStatus();
    try {
      if (status.mode === 'REPLAY') {
        if (status.isPlaying) {
          if (status.totalSeq === 0) {
            await replay.loadFromDb(pool).catch(() => undefined);
          }
          const batch = await replay.nextStep();
          for (const env of batch) {
            await publishEnvelope(redis, env);
            metricsCount++;
          }
          await syncReplayStatus();
        }
      } else {
        const marketStatus = await nse.fetchMarketStatus().catch(() => ({
          isCashMarketOpen: false,
          tradeDate: ''
        }));
        const mode = marketStatus.isCashMarketOpen ? 'LIVE' : 'CLOSED';
        const nowIso = new Date().toISOString();
        const sourceIso = parseNseIstTimestampIso(marketStatus.tradeDate);

        const indices = await nse.fetchAllIndices();
        const idxEnvelope: TickEnvelope = {
          type: 'INDICES',
          symbol: 'ALL',
          mode,
          sourceTimestamp: sourceIso,
          ingestedAt: nowIso,
          isStale: false,
          payload: indices
        };
        await publishEnvelope(redis, idxEnvelope);
        metricsCount++;

        const chainPayloads: Array<{ sym: string; data: unknown }> = [];
        const chainResults = await Promise.allSettled(
          SUBSCRIBED_CHAINS.map(async (sym) => ({ sym, chain: await nse.fetchOptionChain(sym) }))
        );
        for (const r of chainResults) {
          if (r.status === 'fulfilled') {
            const { sym, chain } = r.value;
            const env: TickEnvelope = {
              type: 'CHAIN',
              symbol: sym,
              mode,
              sourceTimestamp: nowIso,
              ingestedAt: nowIso,
              isStale: false,
              payload: chain
            };
            await publishEnvelope(redis, env);
            chainPayloads.push({ sym, data: chain });
            metricsCount++;
          } else {
            app.log.warn({ err: (r.reason as Error)?.message ?? String(r.reason) }, 'Chain fetch failed');
          }
        }

        // Persist live market session snapshots for future Replay every 15s (trimmed strikes)
        if (marketStatus.isCashMarketOpen && Date.now() - lastLiveRecordMs >= 15000) {
          lastLiveRecordMs = Date.now();
          const today = nowIso.slice(0, 10);
          const seq = liveSeq++;
          await pool.query(
            `INSERT INTO replay_snapshots (session_date, seq, recorded_at, payload_type, symbol, payload)
             VALUES ($1::date, $2, $3::timestamptz, 'INDICES', 'ALL', $4::jsonb)
             ON CONFLICT DO NOTHING`,
            [today, seq, nowIso, JSON.stringify(indices)]
          );
          for (const c of chainPayloads) {
            const raw = c.data as {
              expiryDates?: string[];
              underlyingValue?: number;
              rows?: Array<{ strikePrice: number }>;
            };
            const spotVal = raw.underlyingValue ?? 0;
            const span = c.sym === 'BANKNIFTY' ? 2000 : 1000;
            const trimmed = {
              expiryDates: raw.expiryDates ?? [],
              underlyingValue: spotVal,
              rows: (raw.rows ?? []).filter((r) => spotVal <= 0 || Math.abs(r.strikePrice - spotVal) <= span)
            };
            await pool.query(
              `INSERT INTO replay_snapshots (session_date, seq, recorded_at, payload_type, symbol, payload)
               VALUES ($1::date, $2, $3::timestamptz, 'CHAIN', $4, $5::jsonb)
               ON CONFLICT DO NOTHING`,
              [today, seq, nowIso, c.sym, JSON.stringify(trimmed)]
            );
          }
        }
      }
    } catch (err) {
      app.log.error({ err: (err as Error).message }, 'Tick loop iteration error');
    } finally {
      const cur = replay.getStatus();
      const delayMs =
        cur.mode === 'REPLAY' ? Math.max(250, Math.floor(2000 / cur.speed)) : NSE_POLL_INTERVAL_MS;
      tickTimer = setTimeout(runTickLoop, delayMs);
    }
  };

  // 24/7 Macro & Gift Nifty Loop (non-overlapping)
  let macroTimer: NodeJS.Timeout | null = null;
  const runMacroLoop = async (): Promise<void> => {
    try {
      const macro = await macroPoller.fetchMacroSnapshot(nse);
      const env: TickEnvelope = {
        type: 'MACRO',
        symbol: 'GLOBAL',
        mode: replay.getStatus().mode,
        sourceTimestamp: macro.sourceTimestamp,
        ingestedAt: macro.ingestedAt,
        isStale: macro.isStale,
        payload: macro
      };
      await publishEnvelope(redis, env);
    } catch (err) {
      app.log.warn({ err: (err as Error).message }, 'Macro poll failed');
    } finally {
      macroTimer = setTimeout(runMacroLoop, MACRO_POLL_INTERVAL_MS);
    }
  };

  await app.listen({ port: PORT, host: '0.0.0.0' });
  void backfillLatestNse();
  void runMacroLoop();
  tickTimer = setTimeout(runTickLoop, 200);

  const shutdown = async () => {
    if (tickTimer) clearTimeout(tickTimer);
    if (macroTimer) clearTimeout(macroTimer);
    await app.close();
    redis.disconnect();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[market-ingestor] Fatal:', err);
  process.exit(1);
});
