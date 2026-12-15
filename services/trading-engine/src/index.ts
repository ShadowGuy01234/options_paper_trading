import crypto from 'node:crypto';
import Fastify from 'fastify';
import { Redis } from 'ioredis';
import pg from 'pg';
import { z } from 'zod';
import {
  CreateOrderSchema,
  REDIS_KEYS,
  type TickEnvelope,
  type TradingMode
} from '@paper-trade/shared';
import { PriceCache } from './priceCache.js';
import { TriggerIndex } from './triggerIndex.js';
import { LedgerService, TradingError } from './ledgerService.js';

const PORT = Number(process.env.PORT ?? 4003);
const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
const INTERNAL_SERVICE_TOKEN = process.env.INTERNAL_SERVICE_TOKEN ?? '';
const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://paper_trade:paper_trade_secret@localhost:5432/paper_trade';
const STREAM_GROUP = 'trading_group';
const STREAM_CONSUMER = 'trading-1';

const UuidSchema = z.string().uuid();

const ResetSchema = z.object({
  mode: z.enum(['LIVE', 'REPLAY']),
  initialCapital: z.number().positive().max(1_000_000_000).optional()
});

async function main(): Promise<void> {
  const app = Fastify({ logger: true });
  const redis = new Redis(REDIS_URL);
  const streamRedis = new Redis(REDIS_URL);
  redis.on('error', (err) => app.log.error({ err: err.message }, 'Redis error'));
  streamRedis.on('error', (err) => app.log.error({ err: err.message }, 'Stream Redis error'));
  const pool = new pg.Pool({
    connectionString: DATABASE_URL,
    max: 15,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30_000
  });

  const priceCache = new PriceCache();
  const triggerIndex = new TriggerIndex();
  const ledger = new LedgerService(pool, redis, priceCache, triggerIndex);
  let ticksProcessed = 0;

  await ledger.hydrateTriggers().catch((err) => {
    app.log.warn({ err }, 'Trigger hydration skipped on initial boot');
  });

  try {
    await streamRedis.xgroup('CREATE', REDIS_KEYS.STREAM_TICKS, STREAM_GROUP, '$', 'MKSTREAM');
  } catch (err) {
    if (!(err as Error).message.includes('BUSYGROUP')) {
      app.log.warn({ err }, 'xgroup init note');
    }
  }

  let running = true;
  const consumeLoop = async () => {
    while (running) {
      try {
        const entries = (await streamRedis.xreadgroup(
          'GROUP',
          STREAM_GROUP,
          STREAM_CONSUMER,
          'COUNT',
          '50',
          'BLOCK',
          '1500',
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
              let envelope: TickEnvelope | null = null;
              try {
                envelope = JSON.parse(rawData) as TickEnvelope;
              } catch (parseErr) {
                app.log.warn({ msgId, err: (parseErr as Error).message }, 'Dropping malformed tick envelope');
              }
              if (envelope) {
                const updatedKeys = priceCache.ingestEnvelope(envelope);
                ticksProcessed++;
                const evalMode: TradingMode = envelope.mode === 'REPLAY' ? 'REPLAY' : 'LIVE';
                for (const k of updatedKeys) {
                  const quote = priceCache.getQuote(k, evalMode);
                  if (!quote) continue;
                  const matches = triggerIndex.evaluate(k, quote.price, evalMode);
                  for (const m of matches) {
                    await ledger.executeTriggerWatch(m.watch, m.fillPrice).catch((err) => {
                      app.log.error({ err: (err as Error).message, watchId: m.watch.watchId }, 'Trigger fill failed');
                    });
                  }
                }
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
        app.log.warn({ err: msg }, 'Trading stream consumer retry');
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  };
  void consumeLoop();

  let sweeping = false;
  const expirySweepTimer = setInterval(() => {
    if (sweeping) return;
    sweeping = true;
    priceCache.pruneStale();
    void ledger
      .settleExpiredPositions()
      .catch((err) => app.log.warn({ err: (err as Error).message }, 'Expiry sweep error'))
      .finally(() => {
        sweeping = false;
      });
  }, 60_000);

  app.setErrorHandler((error, _req, reply) => {
    if (error instanceof TradingError) {
      return reply.status(error.statusCode).send({ error: error.message });
    }
    app.log.error({ err: error }, 'Unhandled trading-engine error');
    return reply.status(500).send({ error: 'Internal server error' });
  });

  app.addHook('preHandler', async (req, reply) => {
    if (!INTERNAL_SERVICE_TOKEN) return;
    const url = req.url.split('?')[0] ?? '';
    if (url === '/healthz' || url === '/readyz' || url === '/metrics') return;
    const provided = String(req.headers['x-internal-token'] ?? '');
    const a = crypto.createHash('sha256').update(provided).digest();
    const b = crypto.createHash('sha256').update(INTERNAL_SERVICE_TOKEN).digest();
    if (!crypto.timingSafeEqual(a, b)) {
      return reply.status(401).send({ error: 'Unauthorized internal request' });
    }
  });

  app.get('/healthz', async () => ({ ok: true, service: 'trading-engine' }));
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
    service: 'trading-engine',
    ticksProcessed,
    activeWatches: triggerIndex.size()
  }));

  const parseMode = (m?: string): TradingMode => (m === 'LIVE' ? 'LIVE' : 'REPLAY');
  const parseUserId = (req: { headers: Record<string, unknown> }): string | undefined => {
    const raw = req.headers['x-user-id'];
    if (typeof raw === 'string' && UuidSchema.safeParse(raw).success) return raw;
    return undefined;
  };

  app.get<{ Querystring: { mode?: string } }>('/account', async (req) =>
    ledger.getAccount(parseMode(req.query.mode), parseUserId(req))
  );

  app.post('/account/reset', async (req, reply) => {
    const parsed = ResetSchema.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    return ledger.resetAccount(parsed.data.mode, parsed.data.initialCapital, parseUserId(req));
  });

  app.get<{ Querystring: { mode?: string } }>('/orders', async (req) =>
    ledger.listOrders(parseMode(req.query.mode), parseUserId(req))
  );

  app.post('/orders', async (req, reply) => {
    const parsed = CreateOrderSchema.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    return ledger.placeOrder(parsed.data, parseUserId(req));
  });

  app.delete<{ Params: { id: string } }>('/orders/:id', async (req, reply) => {
    const parsedId = UuidSchema.safeParse(req.params.id);
    if (!parsedId.success) return reply.status(400).send({ error: 'Invalid order id' });
    return ledger.cancelOrder(parsedId.data, parseUserId(req));
  });

  app.get<{ Querystring: { mode?: string } }>('/positions', async (req) =>
    ledger.listPositions(parseMode(req.query.mode), parseUserId(req))
  );

  app.post<{ Params: { key: string }; Querystring: { mode?: string } }>(
    '/positions/:key/square-off',
    async (req, reply) => {
      let decodedKey: string;
      try {
        decodedKey = decodeURIComponent(req.params.key);
      } catch {
        return reply.status(400).send({ error: 'Invalid instrument key encoding' });
      }
      return ledger.squareOffPosition(
        parseMode(req.query.mode),
        decodedKey,
        undefined,
        parseUserId(req)
      );
    }
  );

  app.post<{ Body: { mode?: string } }>('/positions/flatten', async (req) => {
    const mode = parseMode(req.body?.mode);
    return ledger.flattenPositions(mode, parseUserId(req));
  });

  app.get<{ Querystring: { mode?: string } }>('/executions', async (req) =>
    ledger.listExecutions(parseMode(req.query.mode), parseUserId(req))
  );

  const shutdown = async () => {
    running = false;
    clearInterval(expirySweepTimer);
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
  console.error('[trading-engine] Fatal:', err);
  process.exit(1);
});
