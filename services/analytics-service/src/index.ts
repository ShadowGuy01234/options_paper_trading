import Fastify from 'fastify';
import { Redis } from 'ioredis';
import pg from 'pg';
import {
  BreakevenRequestSchema,
  calculateBreakeven,
  CreatePatternSchema,
  DEFAULT_RISK_FREE_RATE,
  REDIS_KEYS,
  SUPPORTED_TIMEFRAMES,
  timeToExpiryYears,
  whatIfOptionPrice,
  type Candle,
  type IndexQuote,
  type OptionChainAnalytics,
  type PatternConfig,
  type TickEnvelope,
  type Timeframe
} from '@paper-trade/shared';
import { z } from 'zod';
import { CandleAggregator } from './candleAggregator.js';
import { computeIndicators } from './indicators.js';
import { analyzeOptionChain, type RawOptionChainInput } from './optionAnalytics.js';
import { OiMovementTracker } from './oiTracker.js';
import { detectPatternsForCandle } from './patternEngine.js';

const PORT = Number(process.env.PORT ?? 4002);
const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://paper_trade:paper_trade_secret@localhost:5432/paper_trade';
const RISK_FREE_RATE = Number(process.env.RISK_FREE_RATE ?? DEFAULT_RISK_FREE_RATE);
const STREAM_GROUP = 'analytics_group';
const STREAM_CONSUMER = 'analytics-1';
const IST_OFFSET_SEC = 19800;

function normalizeCandleTs(tf: Timeframe, tsSec: number): number {
  return tf === '1D'
    ? Math.floor((tsSec + IST_OFFSET_SEC) / 86400) * 86400 - IST_OFFSET_SEC
    : tsSec;
}

function normalizeAndDedupeCandles(tf: Timeframe, rows: Candle[]): Candle[] {
  const map = new Map<number, Candle>();
  for (const c of rows) {
    const normTs = normalizeCandleTs(tf, c.ts);
    const prev = map.get(normTs);
    if (!prev || c.high - c.low >= prev.high - prev.low) {
      map.set(normTs, { ...c, ts: normTs });
    }
  }
  return Array.from(map.values()).sort((a, b) => a.ts - b.ts);
}
  const TRACKED_INDEX_SYMBOLS = new Set([
  'NIFTY 50',
  'NIFTY BANK',
  'NIFTY FIN SERVICE',
  'INDIA VIX'
]);
let lastReplayTsSec = 0;

const WhatIfSchema = z.object({
  spot: z.number().positive(),
  strike: z.number().positive(),
  expiry: z.string().min(6),
  volatility: z.number().positive().max(5),
  optionType: z.enum(['CE', 'PE']),
  spotShift: z.number().default(0),
  hoursElapsed: z.number().min(0).default(0),
  ivShiftPct: z.number().default(0)
});

async function loadPatternConfigs(pool: pg.Pool): Promise<PatternConfig[]> {
  const res = await pool.query<{
    id: string;
    name: string;
    base_pattern: PatternConfig['basePattern'];
    is_pinned: boolean;
    enabled: boolean;
    timeframes: Timeframe[];
    rules_json: PatternConfig['rules'];
  }>(
    `SELECT id, name, base_pattern, is_pinned, enabled, timeframes, rules_json
     FROM pattern_configs
     ORDER BY is_pinned DESC, created_at ASC`
  );
  return res.rows.map((r) => ({
    id: r.id,
    name: r.name,
    basePattern: r.base_pattern,
    isPinned: r.is_pinned,
    enabled: r.enabled,
    timeframes: r.timeframes,
    rules: r.rules_json ?? {}
  }));
}

async function main(): Promise<void> {
  const app = Fastify({ logger: true });
  const redis = new Redis(REDIS_URL);
  const streamRedis = new Redis(REDIS_URL);
  const pool = new pg.Pool({ connectionString: DATABASE_URL });

  const replayAggregator = new CandleAggregator();
  const liveAggregator = new CandleAggregator();
  const latestChains = new Map<string, OptionChainAnalytics>();
  const oiTracker = new OiMovementTracker();
  let activeMode: 'LIVE' | 'REPLAY' | 'CLOSED' = 'REPLAY';
  let patternConfigs = await loadPatternConfigs(pool).catch(() => [] as PatternConfig[]);
  let processedTicks = 0;

  const getAggregator = (mode: 'LIVE' | 'REPLAY' | 'CLOSED'): CandleAggregator =>
    mode === 'REPLAY' ? replayAggregator : liveAggregator;

  // Bootstrap seeded Replay candles from Postgres on startup (excluding flat zero-range ticks)
  const seedCandlesRes = await pool
    .query<{
      symbol: string;
      timeframe: Timeframe;
      ts: Date;
      open: string;
      high: string;
      low: string;
      close: string;
      volume: string;
      vwap: string | null;
      is_closed: boolean;
    }>(
      `SELECT symbol, timeframe, ts, open, high, low, close, volume, vwap, is_closed
       FROM (
         SELECT symbol, timeframe, ts, open, high, low, close, volume, vwap, is_closed,
                ROW_NUMBER() OVER (PARTITION BY symbol, timeframe ORDER BY ts DESC) AS rn
         FROM candles
         WHERE timeframe = '1D' OR high > low
       ) ranked
       WHERE rn <= 600
       ORDER BY ts DESC`
    )
    .catch(() => ({ rows: [] }));

  const grouped = new Map<string, Candle[]>();
  for (const row of seedCandlesRes.rows) {
    const key = `${row.symbol}::${row.timeframe}`;
    const arr = grouped.get(key) ?? [];
    arr.push({
      symbol: row.symbol,
      timeframe: row.timeframe,
      ts: Math.floor(new Date(row.ts).getTime() / 1000),
      open: Number(row.open),
      high: Number(row.high),
      low: Number(row.low),
      close: Number(row.close),
      volume: Number(row.volume),
      vwap: row.vwap !== null ? Number(row.vwap) : undefined,
      isClosed: row.is_closed
    });
    grouped.set(key, arr);
  }

  for (const [k, bars] of grouped.entries()) {
    const [symbol, tf] = k.split('::') as [string, Timeframe];
    replayAggregator.seedSeries(symbol, tf, normalizeAndDedupeCandles(tf, bars));
    const series = replayAggregator.getSeries(symbol, tf);
    const indicators = computeIndicators(series);
    const payload = JSON.stringify({
      symbol,
      timeframe: tf,
      candles: series,
      indicators,
      mode: 'REPLAY',
      isStale: false
    });
    await redis.set(REDIS_KEYS.cacheCandles(symbol, tf, 'REPLAY'), payload, 'EX', 300);
    await redis.set(REDIS_KEYS.cacheCandles(symbol, tf), payload, 'EX', 300);
  }

  // Ensure Redis consumer group exists
  try {
    await streamRedis.xgroup('CREATE', REDIS_KEYS.STREAM_TICKS, STREAM_GROUP, '0', 'MKSTREAM');
  } catch (err) {
    if (!(err as Error).message.includes('BUSYGROUP')) {
      app.log.warn({ err }, 'xgroup init note');
    }
  }

  const persistCandle = async (c: Candle): Promise<void> => {
    await pool.query(
      `INSERT INTO candles (symbol, timeframe, ts, open, high, low, close, volume, vwap, is_closed)
       VALUES ($1, $2, to_timestamp($3), $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (symbol, timeframe, ts) DO UPDATE
         SET open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low,
             close = EXCLUDED.close, volume = EXCLUDED.volume, vwap = EXCLUDED.vwap,
             is_closed = EXCLUDED.is_closed`,
      [c.symbol, c.timeframe, c.ts, c.open, c.high, c.low, c.close, Math.round(c.volume), c.vwap ?? null, c.isClosed]
    );
  };

  const handleEnvelope = async (envelope: TickEnvelope): Promise<void> => {
    processedTicks++;

    if (envelope.type === 'BACKFILL') {
      const sym = envelope.symbol.toUpperCase();
      const body = envelope.payload as {
        candlesByTf?: Partial<Record<Timeframe, Candle[]>>;
        intraday?: Array<{ ts: number; value: number }>;
        daily?: Array<{ ts: number; value: number }>;
      };
      for (const tf of SUPPORTED_TIMEFRAMES) {
        liveAggregator.resetSeriesForReplay(sym, tf);
        const ohlcBars = body.candlesByTf?.[tf];
        if (ohlcBars && ohlcBars.length > 0) {
          liveAggregator.seedSeries(sym, tf, normalizeAndDedupeCandles(tf, ohlcBars));
        }
      }

      // Only fall back to NSE line points when real OHLC bars are absent for a timeframe,
      // or append strictly newer intraday points onto today's session.
      if (liveAggregator.getSeries(sym, '1D').length === 0) {
        for (const pt of body.daily ?? []) {
          if (pt.value > 0) {
            liveAggregator.ingestDailyTick(sym, pt.value, pt.ts, 100_000);
          }
        }
      }
      const latest1mTs = liveAggregator.getSeries(sym, '1m').slice(-1)[0]?.ts ?? 0;
      const hasAnyIntraday = liveAggregator.getSeries(sym, '5m').length > 0;
      for (const pt of body.intraday ?? []) {
        if (pt.value <= 0) continue;
        if (!hasAnyIntraday || pt.ts > latest1mTs) {
          liveAggregator.ingestTick(sym, pt.value, pt.ts, 25_000);
        }
      }

      for (const tf of SUPPORTED_TIMEFRAMES) {
        const series = liveAggregator.getSeries(sym, tf);
        const indicators = computeIndicators(series);
        const payload = JSON.stringify({
          symbol: sym,
          timeframe: tf,
          candles: series,
          indicators,
          mode: 'LIVE',
          isStale: false
        });
        await redis.set(REDIS_KEYS.cacheCandles(sym, tf, 'LIVE'), payload, 'EX', 600);
        if (activeMode !== 'REPLAY') {
          await redis.set(REDIS_KEYS.cacheCandles(sym, tf), payload, 'EX', 600);
        }
      }
      return;
    }

    activeMode = envelope.mode;
    const agg = getAggregator(envelope.mode);
    const cacheMode: 'LIVE' | 'REPLAY' = envelope.mode === 'REPLAY' ? 'REPLAY' : 'LIVE';

    if (envelope.type === 'INDICES') {
      // Do not synthesize post-close / pre-market candles when the cash market is CLOSED
      if (envelope.mode === 'CLOSED') {
        return;
      }
      const indices = envelope.payload as IndexQuote[];
      const tsSec = Math.floor((Date.parse(envelope.sourceTimestamp) || Date.now()) / 1000);

      if (envelope.mode === 'REPLAY') {
        if (lastReplayTsSec > 0 && tsSec < lastReplayTsSec - 60) {
          replayAggregator.resetAll();
          oiTracker.reset();
        }
        lastReplayTsSec = tsSec;
      }

      const pipe = redis.pipeline();
      for (const idx of indices) {
        if (!idx.symbol || idx.last <= 0) continue;
        const rawUpper = idx.symbol.toUpperCase();
        const symUpper =
          rawUpper === 'NIFTY FINANCIAL SERVICES' ? 'NIFTY FIN SERVICE' : rawUpper;
        if (!TRACKED_INDEX_SYMBOLS.has(symUpper)) continue;

        const aggMap = agg.ingestTick(symUpper, idx.last, tsSec, 10000);
        const chainKey = symUpper.startsWith('NIFTY 50')
          ? 'NIFTY'
          : symUpper.startsWith('NIFTY BANK')
            ? 'BANKNIFTY'
            : symUpper.startsWith('NIFTY FIN')
              ? 'FINNIFTY'
              : symUpper;
        const activeChain = latestChains.get(chainKey);

        for (const tf of SUPPORTED_TIMEFRAMES) {
          const { updated, closedBar } = aggMap[tf];
          const series = agg.getSeries(symUpper, tf);
          const indicators = computeIndicators(series);
          const lastInd = indicators[indicators.length - 1];
          if (lastInd?.vwap) updated.vwap = lastInd.vwap;

          const cachedPayload = JSON.stringify({
            symbol: symUpper,
            timeframe: tf,
            candles: series,
            indicators,
            mode: envelope.mode,
            isStale: envelope.isStale
          });
          pipe.set(REDIS_KEYS.cacheCandles(symUpper, tf, cacheMode), cachedPayload, 'EX', 300);
          pipe.set(REDIS_KEYS.cacheCandles(symUpper, tf), cachedPayload, 'EX', 300);

          pipe.publish(
            REDIS_KEYS.PUBSUB_CANDLES,
            JSON.stringify({ symbol: symUpper, timeframe: tf, candle: updated, indicator: lastInd })
          );

          if (closedBar) {
            if (envelope.mode === 'LIVE') {
              await persistCandle(closedBar);
            }
            const hits = detectPatternsForCandle({
              configs: patternConfigs,
              candles: series.slice(0, -1),
              indicators: indicators.slice(0, -1),
              chain: activeChain
            });

            if (hits.length > 0) {
              for (const hit of hits) {
                await pool.query(
                  `INSERT INTO pattern_hits (pattern_config_id, symbol, timeframe, candle_ts, direction, confidence, confluence_tags)
                   VALUES ($1, $2, $3, to_timestamp($4), $5, $6, $7)
                   ON CONFLICT DO NOTHING`,
                  [
                    hit.patternConfigId,
                    hit.symbol,
                    hit.timeframe,
                    hit.candleTs,
                    hit.direction,
                    hit.confidence,
                    hit.confluenceTags
                  ]
                );
                pipe.publish(REDIS_KEYS.PUBSUB_PATTERNS, JSON.stringify(hit));
              }
              pipe.set(REDIS_KEYS.cachePatterns(symUpper, tf), JSON.stringify(hits), 'EX', 600);
            }
          }
        }
      }
      await pipe.exec();
    } else if (envelope.type === 'CHAIN') {
      const raw = envelope.payload as RawOptionChainInput;
      const tsSec = Math.floor(Date.parse(envelope.sourceTimestamp) / 1000) || Math.floor(Date.now() / 1000);
      const analytics = analyzeOptionChain({
        symbol: envelope.symbol,
        raw,
        mode: envelope.mode,
        sourceTimestamp: envelope.sourceTimestamp,
        rate: RISK_FREE_RATE,
        isStale: envelope.isStale
      });
      const newShifts = oiTracker.evaluate(analytics, tsSec);
      const allShifts = oiTracker.getSignals(analytics.symbol);
      analytics.recentOiShifts = allShifts.slice(-15);

      latestChains.set(analytics.symbol, analytics);
      const serialized = JSON.stringify(analytics);
      const pipe = redis.pipeline();
      if (analytics.expiry) {
        pipe.set(REDIS_KEYS.cacheChain(analytics.symbol, analytics.expiry), serialized, 'EX', 120);
      }
      pipe.set(REDIS_KEYS.cacheChain(analytics.symbol, 'latest'), serialized, 'EX', 120);
      pipe.set(REDIS_KEYS.cacheOiShifts(analytics.symbol), JSON.stringify(allShifts), 'EX', 600);
      pipe.publish(REDIS_KEYS.PUBSUB_CHAIN, serialized);
      for (const sig of newShifts) {
        pipe.publish(REDIS_KEYS.PUBSUB_OI_SHIFTS, JSON.stringify(sig));
      }
      await pipe.exec();
    }
  };

  let running = true;
  const consumeLoop = async () => {
    while (running) {
      try {
        const entries = (await streamRedis.xreadgroup(
          'GROUP',
          STREAM_GROUP,
          STREAM_CONSUMER,
          'COUNT',
          '25',
          'BLOCK',
          '2000',
          'STREAMS',
          REDIS_KEYS.STREAM_TICKS,
          '>'
        )) as Array<[string, Array<[string, string[]]>]> | null;

        if (!entries) continue;
        const ackIds: string[] = [];
        for (const [, messages] of entries) {
          for (const [msgId, fields] of messages) {
            const rawData = fields[1];
            if (rawData) {
              try {
                const envelope = JSON.parse(rawData) as TickEnvelope;
                await handleEnvelope(envelope);
              } catch (err) {
                app.log.warn({ msgId, err: (err as Error).message }, 'Skipping malformed/failed stream entry');
              }
            }
            ackIds.push(msgId);
          }
        }
        if (ackIds.length > 0) {
          await streamRedis.xack(REDIS_KEYS.STREAM_TICKS, STREAM_GROUP, ...ackIds);
        }
      } catch (err) {
        const msg = (err as Error).message;
        if (msg.includes('NOGROUP')) {
          await streamRedis
            .xgroup('CREATE', REDIS_KEYS.STREAM_TICKS, STREAM_GROUP, '0', 'MKSTREAM')
            .catch(() => undefined);
          continue;
        }
        app.log.warn({ err: msg }, 'Stream consumer retry');
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  };
  void consumeLoop();

  // HTTP Routes
  app.get('/healthz', async () => ({ ok: true, service: 'analytics-service' }));
  app.get('/readyz', async (_req, reply) => {
    try {
      await redis.ping();
      await pool.query('SELECT 1');
      return { ok: true };
    } catch (err) {
      return reply.status(503).send({ ok: false, error: (err as Error).message });
    }
  });
  app.get('/metrics', async () => ({
    service: 'analytics-service',
    processedTicks,
    activeChains: Array.from(latestChains.keys()),
    patternConfigsCount: patternConfigs.length
  }));

  app.get<{ Querystring: { symbol?: string; tf?: Timeframe; limit?: string; mode?: string } }>(
    '/candles',
    async (req) => {
      const symbol = (req.query.symbol ?? 'NIFTY 50').toUpperCase();
      const tf: Timeframe = SUPPORTED_TIMEFRAMES.includes(req.query.tf as Timeframe)
        ? (req.query.tf as Timeframe)
        : '5m';
      const rawLimit = Number(req.query.limit ?? 200);
      const limit = Number.isFinite(rawLimit)
        ? Math.min(600, Math.max(10, Math.trunc(rawLimit)))
        : 200;
      const reqMode = req.query.mode === 'LIVE' ? 'LIVE' : req.query.mode === 'REPLAY' ? 'REPLAY' : activeMode;

      let series = getAggregator(reqMode).getSeries(symbol, tf);
      if (series.length === 0 && reqMode === 'REPLAY') {
        const dbRes = await pool.query<{
          symbol: string;
          timeframe: Timeframe;
          ts: Date;
          open: string;
          high: string;
          low: string;
          close: string;
          volume: string;
          vwap: string | null;
          is_closed: boolean;
        }>(
          `SELECT symbol, timeframe, ts, open, high, low, close, volume, vwap, is_closed
           FROM candles WHERE symbol = $1 AND timeframe = $2 AND ($2 = '1D' OR high > low)
           ORDER BY ts DESC LIMIT $3`,
          [symbol, tf, limit]
        );
        series = normalizeAndDedupeCandles(
          tf,
          dbRes.rows.map((r) => ({
            symbol: r.symbol,
            timeframe: r.timeframe,
            ts: Math.floor(new Date(r.ts).getTime() / 1000),
            open: Number(r.open),
            high: Number(r.high),
            low: Number(r.low),
            close: Number(r.close),
            volume: Number(r.volume),
            vwap: r.vwap !== null ? Number(r.vwap) : undefined,
            isClosed: r.is_closed
          }))
        );
      }
      const sliced = series.slice(-limit);
      return {
        symbol,
        timeframe: tf,
        candles: sliced,
        indicators: computeIndicators(sliced),
        mode: reqMode,
        isStale: false
      };
    }
  );

  app.get<{ Params: { symbol: string }; Querystring: { expiry?: string } }>(
    '/option-chain/:symbol',
    async (req, reply) => {
      const upper = req.params.symbol.toUpperCase();
      const expiry = req.query.expiry ?? 'latest';
      const cached = await redis.get(REDIS_KEYS.cacheChain(upper, expiry));
      if (cached) return JSON.parse(cached);
      const mem = latestChains.get(upper);
      if (mem) return mem;
      return reply.status(404).send({ error: `No option chain data yet for ${upper}` });
    }
  );

  app.get<{ Params: { symbol: string } }>('/oi-shifts/:symbol', async (req) => {
    const upper = req.params.symbol.toUpperCase();
    const cached = await redis.get(REDIS_KEYS.cacheOiShifts(upper));
    if (cached) return JSON.parse(cached);
    return oiTracker.getSignals(upper);
  });

  app.post('/analytics/breakeven', async (req, reply) => {
    const parsed = BreakevenRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }
    const body = parsed.data;
    if (!body.atr5m) {
      const nifty5m = getAggregator(activeMode).getSeries('NIFTY 50', '5m');
      const inds = computeIndicators(nifty5m);
      const latestAtr = inds[inds.length - 1]?.atr14;
      if (latestAtr) body.atr5m = latestAtr;
    }
    return calculateBreakeven(body);
  });

  app.post('/analytics/what-if', async (req, reply) => {
    const parsed = WhatIfSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }
    const { spot, strike, expiry, volatility, optionType, spotShift, hoursElapsed, ivShiftPct } =
      parsed.data;
    return whatIfOptionPrice({
      spot,
      strike,
      timeYears: timeToExpiryYears(expiry),
      rate: RISK_FREE_RATE,
      volatility,
      optionType,
      spotShift,
      hoursElapsed,
      ivShiftPct
    });
  });

  const parseUserId = (req: { headers: Record<string, unknown> }): string | null => {
    const raw = req.headers['x-user-id'];
    if (typeof raw === 'string' && z.string().uuid().safeParse(raw).success) return raw;
    return null;
  };

  app.get('/patterns', async (req) => {
    const userId = parseUserId(req);
    const res = await pool.query(
      `SELECT id, name, base_pattern, is_pinned, enabled, timeframes, rules_json
       FROM pattern_configs
       WHERE user_id IS NULL OR user_id = $1
       ORDER BY created_at ASC`,
      [userId]
    );
    return res.rows.map((r) => ({
      id: r.id,
      name: r.name,
      basePattern: r.base_pattern,
      isPinned: r.is_pinned,
      enabled: r.enabled,
      timeframes: r.timeframes,
      rules: r.rules_json ?? {}
    }));
  });

  app.post('/patterns', async (req, reply) => {
    const parsed = CreatePatternSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.flatten() });
    }
    const d = parsed.data;
    const userId = parseUserId(req);
    const res = await pool.query(
      `INSERT INTO pattern_configs (user_id, name, base_pattern, is_pinned, enabled, timeframes, rules_json)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
       ON CONFLICT (COALESCE(user_id, '00000000-0000-0000-0000-000000000000'::uuid), name) DO UPDATE
         SET base_pattern = EXCLUDED.base_pattern,
             is_pinned = EXCLUDED.is_pinned,
             enabled = EXCLUDED.enabled,
             timeframes = EXCLUDED.timeframes,
             rules_json = EXCLUDED.rules_json
       RETURNING id, name, base_pattern, is_pinned, enabled, timeframes, rules_json`,
      [userId, d.name, d.basePattern, d.isPinned, d.enabled, d.timeframes, JSON.stringify(d.rules)]
    );
    patternConfigs = await loadPatternConfigs(pool);
    return res.rows[0];
  });

  app.delete<{ Params: { id: string } }>('/patterns/:id', async (req, reply) => {
    const parsedId = z.string().uuid().safeParse(req.params.id);
    if (!parsedId.success) return reply.status(400).send({ error: 'Invalid pattern id' });
    const userId = parseUserId(req);
    await pool.query('DELETE FROM pattern_configs WHERE id = $1 AND user_id = $2', [
      parsedId.data,
      userId
    ]);
    patternConfigs = await loadPatternConfigs(pool);
    return { deleted: true };
  });

  app.get<{ Querystring: { symbol?: string; tf?: string } }>('/pattern-hits', async (req) => {
    const symbol = (req.query.symbol ?? 'NIFTY 50').toUpperCase();
    const rawTf = req.query.tf as Timeframe;
    const tf: Timeframe = SUPPORTED_TIMEFRAMES.includes(rawTf) ? rawTf : '5m';
    const res = await pool.query(
      `SELECT h.id, h.pattern_config_id, c.name AS pattern_name, h.symbol, h.timeframe,
              EXTRACT(EPOCH FROM h.candle_ts)::bigint AS candle_ts,
              h.direction, h.confidence::float, h.confluence_tags, h.ai_summary
       FROM pattern_hits h
       JOIN pattern_configs c ON c.id = h.pattern_config_id
       WHERE h.symbol = $1 AND h.timeframe = $2
       ORDER BY h.candle_ts DESC
       LIMIT 50`,
      [symbol, tf]
    );
    return res.rows.map((r) => ({
      ...r,
      candle_ts: Number(r.candle_ts),
      confidence: Number(r.confidence)
    }));
  });

  const shutdown = async () => {
    running = false;
    await app.close();
    redis.disconnect();
    streamRedis.disconnect();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ port: PORT, host: '0.0.0.0' });
}

main().catch((err) => {
  console.error('[analytics-service] Fatal:', err);
  process.exit(1);
});
