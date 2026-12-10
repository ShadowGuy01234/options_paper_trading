import crypto from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import type { Redis } from 'ioredis';
import {
  LoginSchema,
  REDIS_KEYS,
  type CandleSeriesResponse,
  type Timeframe
} from '@paper-trade/shared';
import { constantTimeEquals, signJwt, verifyJwt } from './auth.js';

export interface GatewayConfig {
  appUsername: string;
  appPassword: string;
  jwtSecret: string;
  marketIngestorUrl: string;
  analyticsUrl: string;
  tradingEngineUrl: string;
  aiCopilotUrl: string;
}

export interface GatewayDeps {
  redis: Pick<Redis, 'get' | 'ping'>;
  subRedis?: Pick<Redis, 'subscribe' | 'on'>;
  config: GatewayConfig;
  fetcher?: typeof fetch;
}

interface WsClient {
  send: (msg: string) => void;
  readyState: number;
  subscriptions: Set<string>;
}

export function buildGatewayApp(deps: GatewayDeps): FastifyInstance {
  const app = Fastify({ logger: false });
  const doFetch = deps.fetcher ?? fetch;

  const metrics = {
    requestsTotal: 0,
    cacheHits: 0,
    cacheMisses: 0,
    latenciesMs: [] as number[]
  };
  const wsClients = new Set<WsClient>();

  app.register(websocket);

  // Latency + Request-Id tracking
  app.addHook('onRequest', async (req) => {
    (req as { startHr?: bigint }).startHr = process.hrtime.bigint();
    if (!req.headers['x-request-id']) {
      req.headers['x-request-id'] = crypto.randomUUID();
    }
  });

  app.addHook('onResponse', async (req, reply) => {
    const start = (req as { startHr?: bigint }).startHr;
    if (start) {
      const ms = Number(process.hrtime.bigint() - start) / 1_000_000;
      metrics.requestsTotal++;
      metrics.latenciesMs.push(ms);
      if (metrics.latenciesMs.length > 500) metrics.latenciesMs.shift();
      reply.header('x-response-time-ms', ms.toFixed(2));
    }
  });

  // Auth enforcement on /api/* (except /api/auth/login)
  app.addHook('preHandler', async (req, reply) => {
    const url = req.url.split('?')[0] ?? '';
    if (!url.startsWith('/api/') || url === '/api/auth/login') return;

    const auth = req.headers.authorization;
    const token = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (!token || !verifyJwt(token, deps.config.jwtSecret)) {
      return reply.status(401).send({ error: 'Unauthorized: valid Bearer token required' });
    }
  });

  async function forwardJson(
    baseUrl: string,
    path: string,
    opts: { method?: string; body?: unknown; timeoutMs: number; requestId?: string }
  ): Promise<{ status: number; data: unknown }> {
    const res = await doFetch(`${baseUrl}${path}`, {
      method: opts.method ?? 'GET',
      signal: AbortSignal.timeout(opts.timeoutMs),
      headers: {
        ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(opts.requestId ? { 'X-Request-Id': opts.requestId } : {})
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    });
    const text = await res.text();
    let data: unknown = text;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }
    return { status: res.status, data };
  }

  // Health, Ready & Metrics
  app.get('/healthz', async () => ({ ok: true, service: 'api-gateway' }));
  app.get('/readyz', async (_req, reply) => {
    try {
      await deps.redis.ping();
      return { ok: true };
    } catch (err) {
      return reply.status(503).send({ ok: false, error: (err as Error).message });
    }
  });

  app.get('/metrics', async () => {
    const sorted = [...metrics.latenciesMs].sort((a, b) => a - b);
    const p50 = sorted.length ? sorted[Math.floor(sorted.length * 0.5)]! : 0;
    const p95 = sorted.length ? sorted[Math.floor(sorted.length * 0.95)]! : 0;
    return {
      service: 'api-gateway',
      requestsTotal: metrics.requestsTotal,
      cacheHits: metrics.cacheHits,
      cacheMisses: metrics.cacheMisses,
      wsClients: wsClients.size,
      latencyMs: { p50: Number(p50.toFixed(2)), p95: Number(p95.toFixed(2)) }
    };
  });

  // Auth
  app.post('/api/auth/login', async (req, reply) => {
    const parsed = LoginSchema.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    const okUser = constantTimeEquals(parsed.data.username, deps.config.appUsername);
    const okPass = constantTimeEquals(parsed.data.password, deps.config.appPassword);
    if (!okUser || !okPass) {
      return reply.status(401).send({ error: 'Invalid credentials' });
    }
    const token = signJwt(parsed.data.username, deps.config.jwtSecret);
    return { token, username: parsed.data.username };
  });

  // Market & Replay Hot Reads (<5ms Redis path)
  app.get('/api/market/indices', async (_req, reply) => {
    const cached = await deps.redis.get(REDIS_KEYS.CACHE_INDICES);
    if (cached) {
      metrics.cacheHits++;
      reply.header('x-cache', 'HIT');
      return JSON.parse(cached);
    }
    metrics.cacheMisses++;
    return reply.status(503).send({ error: 'Indices warming up' });
  });

  app.get('/api/market/macro', async (_req, reply) => {
    const cached = await deps.redis.get(REDIS_KEYS.CACHE_MACRO);
    if (cached) {
      metrics.cacheHits++;
      reply.header('x-cache', 'HIT');
      return JSON.parse(cached);
    }
    metrics.cacheMisses++;
    return reply.status(503).send({ error: 'Macro feed warming up' });
  });

  app.get('/api/market/replay/status', async (req, reply) => {
    const cached = await deps.redis.get(REDIS_KEYS.CACHE_REPLAY_STATUS);
    if (cached) {
      metrics.cacheHits++;
      reply.header('x-cache', 'HIT');
      return JSON.parse(cached);
    }
    metrics.cacheMisses++;
    const res = await forwardJson(deps.config.marketIngestorUrl, '/replay/status', {
      timeoutMs: 2000,
      requestId: String(req.headers['x-request-id'])
    });
    return reply.status(res.status).send(res.data);
  });

  app.post('/api/market/replay/control', async (req, reply) => {
    const res = await forwardJson(deps.config.marketIngestorUrl, '/replay/control', {
      method: 'POST',
      body: req.body,
      timeoutMs: 2000,
      requestId: String(req.headers['x-request-id'])
    });
    return reply.status(res.status).send(res.data);
  });

  // Analytics & Patterns (Redis hot path + proxy fallback)
  app.get<{ Querystring: { symbol?: string; tf?: Timeframe; limit?: string; mode?: string } }>(
    '/api/analytics/candles',
    async (req, reply) => {
      const symbol = (req.query.symbol ?? 'NIFTY 50').toUpperCase();
      const tf = (req.query.tf ?? '5m') as Timeframe;
      const limit = Math.min(600, Math.max(10, Number(req.query.limit ?? 200)));
      const mode = req.query.mode === 'LIVE' ? 'LIVE' : req.query.mode === 'REPLAY' ? 'REPLAY' : undefined;

      const cached = await deps.redis.get(REDIS_KEYS.cacheCandles(symbol, tf, mode));
      if (cached) {
        metrics.cacheHits++;
        reply.header('x-cache', 'HIT');
        const parsed = JSON.parse(cached) as CandleSeriesResponse;
        return {
          ...parsed,
          candles: parsed.candles.slice(-limit),
          indicators: parsed.indicators.slice(-limit)
        };
      }
      metrics.cacheMisses++;
      const res = await forwardJson(
        deps.config.analyticsUrl,
        `/candles?symbol=${encodeURIComponent(symbol)}&tf=${encodeURIComponent(tf)}&limit=${limit}${mode ? `&mode=${mode}` : ''}`,
        { timeoutMs: 2000, requestId: String(req.headers['x-request-id']) }
      );
      return reply.status(res.status).send(res.data);
    }
  );

  app.get<{ Params: { symbol: string }; Querystring: { expiry?: string } }>(
    '/api/analytics/option-chain/:symbol',
    async (req, reply) => {
      const symbol = req.params.symbol.toUpperCase();
      const expiry = req.query.expiry ?? 'latest';
      const cached = await deps.redis.get(REDIS_KEYS.cacheChain(symbol, expiry));
      if (cached) {
        metrics.cacheHits++;
        reply.header('x-cache', 'HIT');
        return JSON.parse(cached);
      }
      metrics.cacheMisses++;
      const res = await forwardJson(
        deps.config.analyticsUrl,
        `/option-chain/${encodeURIComponent(symbol)}?expiry=${encodeURIComponent(expiry)}`,
        { timeoutMs: 2000, requestId: String(req.headers['x-request-id']) }
      );
      return reply.status(res.status).send(res.data);
    }
  );

  app.get<{ Params: { symbol: string } }>(
    '/api/analytics/oi-shifts/:symbol',
    async (req, reply) => {
      const symbol = req.params.symbol.toUpperCase();
      const cached = await deps.redis.get(REDIS_KEYS.cacheOiShifts(symbol));
      if (cached) {
        metrics.cacheHits++;
        reply.header('x-cache', 'HIT');
        return JSON.parse(cached);
      }
      metrics.cacheMisses++;
      const res = await forwardJson(
        deps.config.analyticsUrl,
        `/oi-shifts/${encodeURIComponent(symbol)}`,
        { timeoutMs: 2000, requestId: String(req.headers['x-request-id']) }
      );
      return reply.status(res.status).send(res.data);
    }
  );

  app.post('/api/analytics/breakeven', async (req, reply) => {
    const res = await forwardJson(deps.config.analyticsUrl, '/analytics/breakeven', {
      method: 'POST',
      body: req.body,
      timeoutMs: 2000,
      requestId: String(req.headers['x-request-id'])
    });
    return reply.status(res.status).send(res.data);
  });

  app.post('/api/analytics/what-if', async (req, reply) => {
    const res = await forwardJson(deps.config.analyticsUrl, '/analytics/what-if', {
      method: 'POST',
      body: req.body,
      timeoutMs: 2000,
      requestId: String(req.headers['x-request-id'])
    });
    return reply.status(res.status).send(res.data);
  });

  app.get('/api/analytics/patterns', async (req, reply) => {
    const res = await forwardJson(deps.config.analyticsUrl, '/patterns', {
      timeoutMs: 2000,
      requestId: String(req.headers['x-request-id'])
    });
    return reply.status(res.status).send(res.data);
  });

  app.post('/api/analytics/patterns', async (req, reply) => {
    const res = await forwardJson(deps.config.analyticsUrl, '/patterns', {
      method: 'POST',
      body: req.body,
      timeoutMs: 2000,
      requestId: String(req.headers['x-request-id'])
    });
    return reply.status(res.status).send(res.data);
  });

  app.delete<{ Params: { id: string } }>('/api/analytics/patterns/:id', async (req, reply) => {
    const res = await forwardJson(
      deps.config.analyticsUrl,
      `/patterns/${encodeURIComponent(req.params.id)}`,
      { method: 'DELETE', timeoutMs: 2000, requestId: String(req.headers['x-request-id']) }
    );
    return reply.status(res.status).send(res.data);
  });

  app.get<{ Querystring: { symbol?: string; tf?: string } }>(
    '/api/analytics/pattern-hits',
    async (req, reply) => {
      const symbol = encodeURIComponent(req.query.symbol ?? 'NIFTY 50');
      const tf = encodeURIComponent(req.query.tf ?? '5m');
      const res = await forwardJson(
        deps.config.analyticsUrl,
        `/pattern-hits?symbol=${symbol}&tf=${tf}`,
        { timeoutMs: 2000, requestId: String(req.headers['x-request-id']) }
      );
      return reply.status(res.status).send(res.data);
    }
  );

  // Paper Trading Engine Proxy
  const tradingGet = (gatewayPath: string, targetPath: string) => {
    app.get<{ Querystring: { mode?: string } }>(gatewayPath, async (req, reply) => {
      const mode = req.query.mode === 'LIVE' ? 'LIVE' : 'REPLAY';
      const res = await forwardJson(deps.config.tradingEngineUrl, `${targetPath}?mode=${mode}`, {
        timeoutMs: 1500,
        requestId: String(req.headers['x-request-id'])
      });
      return reply.status(res.status).send(res.data);
    });
  };
  tradingGet('/api/trading/account', '/account');
  tradingGet('/api/trading/orders', '/orders');
  tradingGet('/api/trading/positions', '/positions');
  tradingGet('/api/trading/executions', '/executions');

  app.post('/api/trading/account/reset', async (req, reply) => {
    const res = await forwardJson(deps.config.tradingEngineUrl, '/account/reset', {
      method: 'POST',
      body: req.body,
      timeoutMs: 1500,
      requestId: String(req.headers['x-request-id'])
    });
    return reply.status(res.status).send(res.data);
  });

  app.post('/api/trading/orders', async (req, reply) => {
    const res = await forwardJson(deps.config.tradingEngineUrl, '/orders', {
      method: 'POST',
      body: req.body,
      timeoutMs: 1500,
      requestId: String(req.headers['x-request-id'])
    });
    return reply.status(res.status).send(res.data);
  });

  app.delete<{ Params: { id: string } }>('/api/trading/orders/:id', async (req, reply) => {
    const res = await forwardJson(
      deps.config.tradingEngineUrl,
      `/orders/${encodeURIComponent(req.params.id)}`,
      { method: 'DELETE', timeoutMs: 1500, requestId: String(req.headers['x-request-id']) }
    );
    return reply.status(res.status).send(res.data);
  });

  app.post<{ Params: { key: string }; Querystring: { mode?: string } }>(
    '/api/trading/positions/:key/square-off',
    async (req, reply) => {
      const mode = req.query.mode === 'LIVE' ? 'LIVE' : 'REPLAY';
      const res = await forwardJson(
        deps.config.tradingEngineUrl,
        `/positions/${encodeURIComponent(req.params.key)}/square-off?mode=${mode}`,
        { method: 'POST', timeoutMs: 1500, requestId: String(req.headers['x-request-id']) }
      );
      return reply.status(res.status).send(res.data);
    }
  );

  app.post('/api/trading/positions/flatten', async (req, reply) => {
    const res = await forwardJson(deps.config.tradingEngineUrl, '/positions/flatten', {
      method: 'POST',
      body: req.body,
      timeoutMs: 1500,
      requestId: String(req.headers['x-request-id'])
    });
    return reply.status(res.status).send(res.data);
  });

  // AI Co-Pilot Proxy
  const aiPost = (gatewayPath: string, targetPath: string) => {
    app.post(gatewayPath, async (req, reply) => {
      const res = await forwardJson(deps.config.aiCopilotUrl, targetPath, {
        method: 'POST',
        body: req.body,
        timeoutMs: 30000,
        requestId: String(req.headers['x-request-id'])
      });
      return reply.status(res.status).send(res.data);
    });
  };
  aiPost('/api/ai/briefing', '/ai/briefing');
  aiPost('/api/ai/chat', '/ai/chat');
  aiPost('/api/ai/analyze-range', '/ai/analyze-range');
  aiPost('/api/ai/risk-check', '/ai/risk-check');

  app.get('/api/ai/alerts', async (req, reply) => {
    const res = await forwardJson(deps.config.aiCopilotUrl, '/ai/alerts', {
      timeoutMs: 5000,
      requestId: String(req.headers['x-request-id'])
    });
    return reply.status(res.status).send(res.data);
  });

  app.get<{ Querystring: { mode?: string } }>('/api/ai/journal', async (req, reply) => {
    const mode = req.query.mode === 'LIVE' ? 'LIVE' : 'REPLAY';
    const res = await forwardJson(deps.config.aiCopilotUrl, `/ai/journal?mode=${mode}`, {
      timeoutMs: 5000,
      requestId: String(req.headers['x-request-id'])
    });
    return reply.status(res.status).send(res.data);
  });

  // WebSocket Fan-Out Hub
  app.register(async (wsApp) => {
    wsApp.get('/ws', { websocket: true }, (socket, req) => {
      const urlObj = new URL(req.url, 'http://localhost');
      const token = urlObj.searchParams.get('token') ?? '';
      if (!verifyJwt(token, deps.config.jwtSecret)) {
        socket.close(4001, 'Unauthorized');
        return;
      }

      const client: WsClient = {
        send: (msg: string) => socket.send(msg),
        readyState: socket.readyState,
        subscriptions: new Set([
          'indices',
          'macro',
          'patterns',
          'orders',
          'ai_alerts',
          'chain',
          'candles',
          'oi_shifts'
        ])
      };
      wsClients.add(client);

      socket.on('message', (raw: Buffer | string) => {
        try {
          const msg = JSON.parse(raw.toString()) as {
            action?: string;
            channels?: string[];
            pingTs?: number;
          };
          if (msg.pingTs) {
            socket.send(JSON.stringify({ type: 'pong', pingTs: msg.pingTs, serverTs: Date.now() }));
          }
          if (msg.action === 'subscribe' && Array.isArray(msg.channels)) {
            client.subscriptions = new Set(msg.channels);
          }
        } catch {
          // Ignore malformed client frames
        }
      });

      socket.on('close', () => {
        wsClients.delete(client);
      });
    });
  });

  // Wire Redis Pub/Sub broadcast
  if (deps.subRedis) {
    const channels = [
      REDIS_KEYS.PUBSUB_INDICES,
      REDIS_KEYS.PUBSUB_CHAIN,
      REDIS_KEYS.PUBSUB_CANDLES,
      REDIS_KEYS.PUBSUB_PATTERNS,
      REDIS_KEYS.PUBSUB_ORDERS,
      REDIS_KEYS.PUBSUB_AI_ALERTS,
      REDIS_KEYS.PUBSUB_MACRO,
      REDIS_KEYS.PUBSUB_OI_SHIFTS
    ];
    void deps.subRedis.subscribe(...channels);
    deps.subRedis.on('message', (channel: string, raw: string) => {
      const eventType = channel.replace('pubsub:', '');
      const frame = JSON.stringify({ type: eventType, data: JSON.parse(raw) });
      for (const client of wsClients) {
        if (
          client.subscriptions.has(eventType) ||
          client.subscriptions.has('*')
        ) {
          try {
            client.send(frame);
          } catch {
            wsClients.delete(client);
          }
        }
      }
    });
  }

  return app;
}
