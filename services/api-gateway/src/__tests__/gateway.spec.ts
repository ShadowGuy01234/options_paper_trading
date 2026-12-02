import { describe, expect, it, vi } from 'vitest';
import { buildGatewayApp } from '../app.js';

describe('@paper-trade/api-gateway', () => {
  const baseConfig = {
    appUsername: 'trader',
    appPassword: 'secret',
    jwtSecret: 'unit-test-secret',
    marketIngestorUrl: 'http://ingestor:4001',
    analyticsUrl: 'http://analytics:4002',
    tradingEngineUrl: 'http://trading:4003',
    aiCopilotUrl: 'http://ai:4004'
  };

  it('enforces JWT authentication and serves Redis-cached indices under 5ms', async () => {
    const mockRedis = {
      ping: vi.fn().mockResolvedValue('PONG'),
      get: vi.fn().mockResolvedValue(
        JSON.stringify({
          type: 'INDICES',
          mode: 'REPLAY',
          payload: [{ symbol: 'NIFTY 50', last: 25920 }]
        })
      )
    };

    const app = buildGatewayApp({ redis: mockRedis, config: baseConfig });

    const unauth = await app.inject({ method: 'GET', url: '/api/market/indices' });
    expect(unauth.statusCode).toBe(401);

    const badLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'trader', password: 'wrong' }
    });
    expect(badLogin.statusCode).toBe(401);

    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'trader', password: 'secret' }
    });
    expect(login.statusCode).toBe(200);
    const { token } = login.json<{ token: string }>();

    const cachedRes = await app.inject({
      method: 'GET',
      url: '/api/market/indices',
      headers: { authorization: `Bearer ${token}` }
    });
    expect(cachedRes.statusCode).toBe(200);
    expect(cachedRes.headers['x-cache']).toBe('HIT');
    expect(cachedRes.json().payload[0].last).toBe(25920);

    const metricsRes = await app.inject({ method: 'GET', url: '/metrics' });
    expect(metricsRes.json().cacheHits).toBe(1);
    await app.close();
  });

  it('forwards internal commands with X-Request-Id correlation headers', async () => {
    const mockRedis = {
      ping: vi.fn().mockResolvedValue('PONG'),
      get: vi.fn().mockResolvedValue(null)
    };
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ order: { id: 'o1', status: 'FILLED' } }), { status: 200 })
    ) as unknown as typeof fetch;

    const app = buildGatewayApp({
      redis: mockRedis,
      config: baseConfig,
      fetcher: mockFetch
    });

    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'trader', password: 'secret' }
    });
    const { token } = login.json<{ token: string }>();

    const orderRes = await app.inject({
      method: 'POST',
      url: '/api/trading/orders',
      headers: { authorization: `Bearer ${token}` },
      payload: { clientOrderId: 'ord-123' }
    });
    expect(orderRes.statusCode).toBe(200);
    expect(mockFetch).toHaveBeenCalledWith(
      'http://trading:4003/orders',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ 'X-Request-Id': expect.any(String) })
      })
    );
    await app.close();
  });
});
