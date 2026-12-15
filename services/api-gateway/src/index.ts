import { Redis } from 'ioredis';
import pg from 'pg';
import { buildGatewayApp } from './app.js';

const PORT = Number(process.env.PORT ?? 4000);
const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://paper_trade:paper_trade_secret@localhost:5432/paper_trade';
const IS_PROD = process.env.NODE_ENV === 'production';

const DEFAULT_PASSWORDS = new Set(['papertrade-dev', 'change-me-strong-password', '']);
const DEFAULT_JWT_SECRETS = new Set([
  'dev-only-jwt-secret-change-for-production-oracle-vps',
  'replace-with-64-char-random-secret-before-vps-deploy',
  ''
]);

async function main(): Promise<void> {
  const appPassword = process.env.APP_PASSWORD ?? 'papertrade-dev';
  const jwtSecret =
    process.env.JWT_SECRET ?? 'dev-only-jwt-secret-change-for-production-oracle-vps';

  if (IS_PROD) {
    if (DEFAULT_PASSWORDS.has(appPassword)) {
      throw new Error('APP_PASSWORD must be set to a strong non-default value in production');
    }
    if (DEFAULT_JWT_SECRETS.has(jwtSecret) || jwtSecret.length < 32) {
      throw new Error('JWT_SECRET must be at least 32 chars and non-default in production');
    }
  }

  const redis = new Redis(REDIS_URL);
  const subRedis = new Redis(REDIS_URL);
  redis.on('error', (err) => console.error('[api-gateway] Redis error:', err.message));
  subRedis.on('error', (err) => console.error('[api-gateway] SubRedis error:', err.message));
  const pool = new pg.Pool({
    connectionString: DATABASE_URL,
    max: 10,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30_000
  });

  const app = buildGatewayApp({
    redis,
    subRedis,
    pool,
    config: {
      appUsername: process.env.APP_USERNAME ?? 'trader',
      appPassword,
      jwtSecret,
      internalServiceToken: process.env.INTERNAL_SERVICE_TOKEN,
      initialVirtualCapital: Number(process.env.INITIAL_VIRTUAL_CAPITAL ?? 1_000_000),
      marketIngestorUrl: process.env.MARKET_INGESTOR_URL ?? 'http://localhost:4001',
      analyticsUrl: process.env.ANALYTICS_URL ?? 'http://localhost:4002',
      tradingEngineUrl: process.env.TRADING_ENGINE_URL ?? 'http://localhost:4003',
      aiCopilotUrl: process.env.AI_COPILOT_URL ?? 'http://localhost:4004'
    }
  });

  const shutdown = async () => {
    await app.close();
    redis.disconnect();
    subRedis.disconnect();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ port: PORT, host: '0.0.0.0' });
}

main().catch((err) => {
  console.error('[api-gateway] Fatal:', err);
  process.exit(1);
});
