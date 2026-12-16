import crypto from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import type { Redis } from 'ioredis';
import type pg from 'pg';
import {
  DEFAULT_LEGACY_USER_ID,
  LoginSchema,
  REDIS_KEYS,
  SignupSchema,
  SUPPORTED_TIMEFRAMES,
  type CandleSeriesResponse,
  type Timeframe
} from '@paper-trade/shared';
import {
  constantTimeEquals,
  hashPassword,
  signJwt,
  verifyJwt,
  verifyPassword,
  type TokenPayload
} from './auth.js';

export interface GatewayConfig {
  appUsername: string;
  appPassword: string;
  jwtSecret: string;
  internalServiceToken?: string;
  initialVirtualCapital?: number;
  marketIngestorUrl: string;
  analyticsUrl: string;
  tradingEngineUrl: string;
  aiCopilotUrl: string;
}

export interface GatewayDeps {
  redis: Pick<Redis, 'get' | 'ping'>;
  subRedis?: Pick<Redis, 'subscribe' | 'on'>;
  pool?: pg.Pool;
  config: GatewayConfig;
  fetcher?: typeof fetch;
}

interface WsClient {
  userId: string;
  send: (msg: string) => void;
  isOpen: () => boolean;
  subscriptions: Set<string>;
}

const ALLOWED_WS_CHANNELS = new Set([
  'indices',
  'macro',
  'patterns',
  'orders',
  'ai_alerts',
  'chain',
  'candles',
  'oi_shifts',
  '*'
]);

const MAX_WS_CLIENTS = 100;
const LOGIN_RATE_WINDOW_MS = 60_000;
const LOGIN_RATE_MAX = 15;

function safeJsonParse<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function buildGatewayApp(deps: GatewayDeps): FastifyInstance {
  const app = Fastify({ logger: false });
  const doFetch = deps.fetcher ?? fetch;

  const LATENCY_CAP = 500;
  const metrics = {
    requestsTotal: 0,
    cacheHits: 0,
    cacheMisses: 0,
    latenciesMs: new Array<number>(LATENCY_CAP).fill(0),
    latencyCount: 0,
    latencyCursor: 0
  };
  const wsClients = new Set<WsClient>();
  const loginAttempts = new Map<string, { count: number; resetAt: number }>();

  app.register(websocket);

  // Latency + Request-Id tracking
  app.addHook('onRequest', async (req, reply) => {
    (req as { startHr?: bigint }).startHr = process.hrtime.bigint();
    if (!req.headers['x-request-id']) {
      req.headers['x-request-id'] = crypto.randomUUID();
    }
    if (req.method === 'OPTIONS') {
      reply
        .header('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS')
        .header('Access-Control-Allow-Headers', 'Authorization,Content-Type,X-Request-Id');
      return reply.status(204).send();
    }
  });

  app.addHook('onSend', async (req, reply, payload) => {
    const start = (req as { startHr?: bigint }).startHr;
    if (start && !req.url.startsWith('/ws')) {
      const ms = Number(process.hrtime.bigint() - start) / 1_000_000;
      reply.header('x-response-time-ms', ms.toFixed(2));
    }
    return payload;
  });

  app.addHook('onResponse', async (req) => {
    const start = (req as { startHr?: bigint }).startHr;
    if (start) {
      const ms = Number(process.hrtime.bigint() - start) / 1_000_000;
      metrics.requestsTotal++;
      metrics.latenciesMs[metrics.latencyCursor] = ms;
      metrics.latencyCursor = (metrics.latencyCursor + 1) % LATENCY_CAP;
      if (metrics.latencyCount < LATENCY_CAP) metrics.latencyCount++;
    }
  });

  // Auth enforcement on /api/* (except /api/auth/login, /api/auth/signup, and OPTIONS)
  app.addHook('preHandler', async (req, reply) => {
    if (req.method === 'OPTIONS') return;
    const url = req.url.split('?')[0] ?? '';
    if (!url.startsWith('/api/') || url === '/api/auth/login' || url === '/api/auth/signup') return;

    const auth = req.headers.authorization;
    const token = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const payload = token ? verifyJwt(token, deps.config.jwtSecret) : null;
    if (!payload) {
      return reply.status(401).send({ error: 'Unauthorized: valid Bearer token required' });
    }
    (req as { authUser?: TokenPayload }).authUser = payload;
  });

  const getUserId = (req: unknown): string => {
    const u = (req as { authUser?: TokenPayload }).authUser;
    return u?.uid ?? DEFAULT_LEGACY_USER_ID;
  };

  async function forwardJson(
    baseUrl: string,
    path: string,
    opts: {
      method?: string;
      body?: unknown;
      timeoutMs: number;
      requestId?: string;
      userId?: string;
    }
  ): Promise<{ status: number; data: unknown }> {
    try {
      const res = await doFetch(`${baseUrl}${path}`, {
        method: opts.method ?? 'GET',
        signal: AbortSignal.timeout(opts.timeoutMs),
        headers: {
          ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(opts.requestId ? { 'X-Request-Id': opts.requestId } : {}),
          ...(opts.userId ? { 'X-User-Id': opts.userId } : {}),
          ...(deps.config.internalServiceToken
            ? { 'X-Internal-Token': deps.config.internalServiceToken }
            : {})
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
    } catch {
      return { status: 502, data: { error: 'Upstream service unavailable' } };
    }
  }

  // Health, Ready & Metrics
  app.get('/healthz', async () => ({ ok: true, service: 'api-gateway' }));
  app.get('/readyz', async (_req, reply) => {
    try {
      await deps.redis.ping();
      return { ok: true };
    } catch {
      return reply.status(503).send({ ok: false, error: 'Redis unavailable' });
    }
  });

  app.get('/metrics', async () => {
    const slice = metrics.latenciesMs.slice(0, metrics.latencyCount).sort((a, b) => a - b);
    const p50 = slice.length ? slice[Math.floor(slice.length * 0.5)]! : 0;
    const p95 = slice.length ? slice[Math.floor(slice.length * 0.95)]! : 0;
    return {
      service: 'api-gateway',
      requestsTotal: metrics.requestsTotal,
      cacheHits: metrics.cacheHits,
      cacheMisses: metrics.cacheMisses,
      wsClients: wsClients.size,
      latencyMs: { p50: Number(p50.toFixed(2)), p95: Number(p95.toFixed(2)) }
    };
  });

  // Auth (rate-limited per IP)
  app.post('/api/auth/signup', async (req, reply) => {
    if (!deps.pool) {
      return reply.status(503).send({ error: 'Account registration unavailable' });
    }
    const now = Date.now();
    const ip = req.ip || 'unknown';
    const rec = loginAttempts.get(ip);
    if (rec && rec.resetAt > now) {
      if (rec.count >= LOGIN_RATE_MAX) {
        return reply.status(429).send({ error: 'Too many attempts. Try again shortly.' });
      }
      rec.count++;
    } else {
      if (loginAttempts.size > 1000) loginAttempts.clear();
      loginAttempts.set(ip, { count: 1, resetAt: now + LOGIN_RATE_WINDOW_MS });
    }

    const parsed = SignupSchema.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });

    const username = parsed.data.username.toLowerCase();
    const email = parsed.data.email.toLowerCase();
    const passwordHash = await hashPassword(parsed.data.password);
    const initialCap = deps.config.initialVirtualCapital ?? 1_000_000;

    const client = await deps.pool.connect();
    try {
      await client.query('BEGIN');
      const dup = await client.query<{ id: string }>(
        'SELECT id FROM users WHERE username = $1 OR email = $2 LIMIT 1',
        [username, email]
      );
      if (dup.rows[0]) {
        await client.query('ROLLBACK');
        return reply.status(409).send({ error: 'Username or email is already registered' });
      }

      const userRes = await client.query<{ id: string; username: string; email: string }>(
        `INSERT INTO users (username, email, password_hash)
         VALUES ($1, $2, $3)
         RETURNING id, username, email`,
        [username, email, passwordHash]
      );
      const user = userRes.rows[0]!;

      await client.query(
        `INSERT INTO accounts (user_id, mode, initial_capital, cash_balance, blocked_margin, realized_pnl)
         VALUES ($1, 'LIVE', $2, $2, 0, 0), ($1, 'REPLAY', $2, $2, 0, 0)`,
        [user.id, initialCap]
      );
      await client.query('COMMIT');

      loginAttempts.delete(ip);
      const token = signJwt(user.username, deps.config.jwtSecret, 86400 * 7, user.id);
      return { token, username: user.username, user };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      const msg = (err as { code?: string }).code === '23505'
        ? 'Username or email is already registered'
        : 'Failed to create account';
      const status = (err as { code?: string }).code === '23505' ? 409 : 500;
      return reply.status(status).send({ error: msg });
    } finally {
      client.release();
    }
  });

  app.post('/api/auth/login', async (req, reply) => {
    const now = Date.now();
    const ip = req.ip || 'unknown';
    const rec = loginAttempts.get(ip);
    if (rec && rec.resetAt > now) {
      if (rec.count >= LOGIN_RATE_MAX) {
        return reply.status(429).send({ error: 'Too many login attempts. Try again shortly.' });
      }
      rec.count++;
    } else {
      if (loginAttempts.size > 1000) loginAttempts.clear();
      loginAttempts.set(ip, { count: 1, resetAt: now + LOGIN_RATE_WINDOW_MS });
    }

    const parsed = LoginSchema.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });

    const identifier = parsed.data.username.toLowerCase();

    if (deps.pool) {
      const res = await deps.pool.query<{
        id: string;
        username: string;
        email: string;
        password_hash: string;
      }>(
        'SELECT id, username, email, password_hash FROM users WHERE username = $1 OR email = $1 LIMIT 1',
        [identifier]
      );
      const user = res.rows[0];
      if (user) {
        const isValid =
          user.password_hash === '__legacy_env_auth__'
            ? constantTimeEquals(parsed.data.password, deps.config.appPassword)
            : await verifyPassword(parsed.data.password, user.password_hash);
        if (!isValid) {
          return reply.status(401).send({ error: 'Invalid credentials' });
        }
        loginAttempts.delete(ip);
        const token = signJwt(user.username, deps.config.jwtSecret, 86400 * 7, user.id);
        return {
          token,
          username: user.username,
          user: { id: user.id, username: user.username, email: user.email }
        };
      }
      return reply.status(401).send({ error: 'Invalid credentials' });
    }

    const okUser = constantTimeEquals(parsed.data.username, deps.config.appUsername);
    const okPass = constantTimeEquals(parsed.data.password, deps.config.appPassword);
    if (!okUser || !okPass) {
      return reply.status(401).send({ error: 'Invalid credentials' });
    }
    loginAttempts.delete(ip);
    const token = signJwt(
      parsed.data.username,
      deps.config.jwtSecret,
      86400 * 7,
      DEFAULT_LEGACY_USER_ID
    );
    return {
      token,
      username: parsed.data.username,
      user: {
        id: DEFAULT_LEGACY_USER_ID,
        username: parsed.data.username,
        email: `${parsed.data.username}@strikelab.local`
      }
    };
  });

  app.get('/api/auth/me', async (req) => {
    const authUser = (req as { authUser?: TokenPayload }).authUser;
    const userId = authUser?.uid ?? DEFAULT_LEGACY_USER_ID;
    if (deps.pool) {
      const res = await deps.pool.query<{ id: string; username: string; email: string }>(
        'SELECT id, username, email FROM users WHERE id = $1',
        [userId]
      );
      if (res.rows[0]) return { user: res.rows[0] };
    }
    return {
      user: {
        id: userId,
        username: authUser?.sub ?? deps.config.appUsername,
        email: `${authUser?.sub ?? deps.config.appUsername}@strikelab.local`
      }
    };
  });

  // Market & Replay Hot Reads (<5ms Redis path)
  app.get('/api/market/indices', async (_req, reply) => {
    const cached = await deps.redis.get(REDIS_KEYS.CACHE_INDICES);
    const parsed = cached ? safeJsonParse(cached) : null;
    if (parsed) {
      metrics.cacheHits++;
      reply.header('x-cache', 'HIT');
      return parsed;
    }
    metrics.cacheMisses++;
    return reply.status(503).send({ error: 'Indices warming up' });
  });

  app.get('/api/market/macro', async (_req, reply) => {
    const cached = await deps.redis.get(REDIS_KEYS.CACHE_MACRO);
    const parsed = cached ? safeJsonParse(cached) : null;
    if (parsed) {
      metrics.cacheHits++;
      reply.header('x-cache', 'HIT');
      return parsed;
    }
    metrics.cacheMisses++;
    return reply.status(503).send({ error: 'Macro feed warming up' });
  });

  app.get('/api/market/replay/status', async (req, reply) => {
    const cached = await deps.redis.get(REDIS_KEYS.CACHE_REPLAY_STATUS);
    const parsed = cached ? safeJsonParse(cached) : null;
    if (parsed) {
      metrics.cacheHits++;
      reply.header('x-cache', 'HIT');
      return parsed;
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
      const rawTf = (req.query.tf ?? '5m') as Timeframe;
      const tf: Timeframe = SUPPORTED_TIMEFRAMES.includes(rawTf) ? rawTf : '5m';
      const rawLimit = Number(req.query.limit ?? 200);
      const limit = Number.isFinite(rawLimit) ? Math.min(600, Math.max(10, Math.trunc(rawLimit))) : 200;
      const mode = req.query.mode === 'LIVE' ? 'LIVE' : req.query.mode === 'REPLAY' ? 'REPLAY' : undefined;

      const cached = await deps.redis.get(REDIS_KEYS.cacheCandles(symbol, tf, mode));
      const parsed = cached ? safeJsonParse<CandleSeriesResponse>(cached) : null;
      if (parsed) {
        metrics.cacheHits++;
        reply.header('x-cache', 'HIT');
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
      const parsed = cached ? safeJsonParse(cached) : null;
      if (parsed) {
        metrics.cacheHits++;
        reply.header('x-cache', 'HIT');
        return parsed;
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
      const parsed = cached ? safeJsonParse(cached) : null;
      if (parsed) {
        metrics.cacheHits++;
        reply.header('x-cache', 'HIT');
        return parsed;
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
      requestId: String(req.headers['x-request-id']),
      userId: getUserId(req)
    });
    return reply.status(res.status).send(res.data);
  });

  app.post('/api/analytics/patterns', async (req, reply) => {
    const res = await forwardJson(deps.config.analyticsUrl, '/patterns', {
      method: 'POST',
      body: req.body,
      timeoutMs: 2000,
      requestId: String(req.headers['x-request-id']),
      userId: getUserId(req)
    });
    return reply.status(res.status).send(res.data);
  });

  app.delete<{ Params: { id: string } }>('/api/analytics/patterns/:id', async (req, reply) => {
    const res = await forwardJson(
      deps.config.analyticsUrl,
      `/patterns/${encodeURIComponent(req.params.id)}`,
      {
        method: 'DELETE',
        timeoutMs: 2000,
        requestId: String(req.headers['x-request-id']),
        userId: getUserId(req)
      }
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
        requestId: String(req.headers['x-request-id']),
        userId: getUserId(req)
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
      requestId: String(req.headers['x-request-id']),
      userId: getUserId(req)
    });
    return reply.status(res.status).send(res.data);
  });

  app.post('/api/trading/orders', async (req, reply) => {
    const res = await forwardJson(deps.config.tradingEngineUrl, '/orders', {
      method: 'POST',
      body: req.body,
      timeoutMs: 1500,
      requestId: String(req.headers['x-request-id']),
      userId: getUserId(req)
    });
    return reply.status(res.status).send(res.data);
  });

  app.delete<{ Params: { id: string } }>('/api/trading/orders/:id', async (req, reply) => {
    const res = await forwardJson(
      deps.config.tradingEngineUrl,
      `/orders/${encodeURIComponent(req.params.id)}`,
      {
        method: 'DELETE',
        timeoutMs: 1500,
        requestId: String(req.headers['x-request-id']),
        userId: getUserId(req)
      }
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
        {
          method: 'POST',
          timeoutMs: 1500,
          requestId: String(req.headers['x-request-id']),
          userId: getUserId(req)
        }
      );
      return reply.status(res.status).send(res.data);
    }
  );

  app.post('/api/trading/positions/flatten', async (req, reply) => {
    const res = await forwardJson(deps.config.tradingEngineUrl, '/positions/flatten', {
      method: 'POST',
      body: req.body,
      timeoutMs: 1500,
      requestId: String(req.headers['x-request-id']),
      userId: getUserId(req)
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
        requestId: String(req.headers['x-request-id']),
        userId: getUserId(req)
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
      requestId: String(req.headers['x-request-id']),
      userId: getUserId(req)
    });
    return reply.status(res.status).send(res.data);
  });

  app.get<{ Querystring: { mode?: string } }>('/api/ai/journal', async (req, reply) => {
    const mode = req.query.mode === 'LIVE' ? 'LIVE' : 'REPLAY';
    const res = await forwardJson(deps.config.aiCopilotUrl, `/ai/journal?mode=${mode}`, {
      timeoutMs: 5000,
      requestId: String(req.headers['x-request-id']),
      userId: getUserId(req)
    });
    return reply.status(res.status).send(res.data);
  });

  // WebSocket Fan-Out Hub
  app.register(async (wsApp) => {
    wsApp.get('/ws', { websocket: true }, (socket, req) => {
      if (wsClients.size >= MAX_WS_CLIENTS) {
        socket.close(4008, 'Too many connections');
        return;
      }
      const urlObj = new URL(req.url, 'http://localhost');
      const token = urlObj.searchParams.get('token') ?? '';
      const payload = verifyJwt(token, deps.config.jwtSecret);
      if (!payload) {
        socket.close(4001, 'Unauthorized');
        return;
      }

      const client: WsClient = {
        userId: payload.uid ?? DEFAULT_LEGACY_USER_ID,
        send: (msg: string) => socket.send(msg),
        isOpen: () => socket.readyState === 1,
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
            channels?: unknown;
            pingTs?: number;
          };
          if (typeof msg.pingTs === 'number' && Number.isFinite(msg.pingTs)) {
            socket.send(JSON.stringify({ type: 'pong', pingTs: msg.pingTs, serverTs: Date.now() }));
          }
          if (msg.action === 'subscribe' && Array.isArray(msg.channels)) {
            const valid = msg.channels
              .filter((c): c is string => typeof c === 'string' && ALLOWED_WS_CHANNELS.has(c))
              .slice(0, 16);
            client.subscriptions = new Set(valid);
          }
        } catch {
          // Ignore malformed client frames
        }
      });

      socket.on('error', () => {
        wsClients.delete(client);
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
      if (wsClients.size === 0) return;
      const parsed = safeJsonParse<Record<string, unknown>>(raw);
      if (parsed === null) return;
      const eventType = channel.replace('pubsub:', '');
      const targetUserId =
        eventType === 'orders' && typeof parsed.userId === 'string' ? parsed.userId : null;
      const frame = JSON.stringify({ type: eventType, data: parsed });
      for (const client of wsClients) {
        if (!client.isOpen()) {
          wsClients.delete(client);
          continue;
        }
        if (targetUserId && client.userId !== targetUserId) continue;
        if (client.subscriptions.has(eventType) || client.subscriptions.has('*')) {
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
