import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { checkDatabaseHealth, createPool } from './infrastructure/db/pool.js';
import { loadJwtKeyRing } from './infrastructure/jwt/keys.js';
import { logger } from './infrastructure/logging/logger.js';
import { startExpiryWorker } from './workers/expiry.js';

async function main() {
  const env = loadEnv();
  const pool = createPool(env.DATABASE_URL, (err) => logger.error({ err }, 'Idle database connection lost'));
  const keyRing = await loadJwtKeyRing(env);

  const app = createApp({
    checkDb: () => checkDatabaseHealth(pool),
    pool,
    env,
    jwtConfig: {
      issuer: env.JWT_ISSUER,
      apiAudience: env.JWT_API_AUDIENCE,
      accessTtlSeconds: env.JWT_ACCESS_TTL_SECONDS,
      keyRing,
    },
  });

  const stopExpiryWorker = startExpiryWorker(pool);

  const server = app.listen(env.API_PORT, () => {
    logger.info({ port: env.API_PORT }, 'FreshBridge API listening');
  });

  const shutdown = async () => {
    logger.info('Shutting down FreshBridge API');
    stopExpiryWorker();
    server.close(async () => {
      await pool.end();
      process.exit(0);
    });
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  logger.error({ err }, 'Failed to start FreshBridge API');
  process.exit(1);
});
