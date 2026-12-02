import { Redis } from 'ioredis';
import { buildGatewayApp } from './app.js';

const PORT = Number(process.env.PORT ?? 4000);
const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';

async function main(): Promise<void> {
  const redis = new Redis(REDIS_URL);
  const subRedis = new Redis(REDIS_URL);

  const app = buildGatewayApp({
    redis,
    subRedis,
    config: {
      appUsername: process.env.APP_USERNAME ?? 'trader',
      appPassword: process.env.APP_PASSWORD ?? 'papertrade-dev',
      jwtSecret:
        process.env.JWT_SECRET ?? 'dev-only-jwt-secret-change-for-production-oracle-vps',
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
