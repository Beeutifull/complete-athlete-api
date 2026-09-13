/**
 * Process entrypoint: parse env → connect → migrate → listen. Shuts down cleanly on
 * SIGTERM/SIGINT so Coolify's rolling restarts finish in-flight requests.
 * A failed migration exits with code 1 before the port opens (ADR 0010).
 */
import { loadConfig } from './config.js';
import { createDb, type DbHandle } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { buildServer } from './server.js';

const config = loadConfig();

let handle: DbHandle | undefined;
if (config.DATABASE_URL) {
  handle = createDb(config.DATABASE_URL);
  try {
    await runMigrations(handle.db);
  } catch (error) {
    console.error(
      JSON.stringify({ level: 'fatal', msg: 'migration failed', error: String(error) }),
    );
    await handle.close();
    process.exit(1);
  }
}

const app = buildServer({
  logger: { level: config.LOG_LEVEL },
  ...(handle ? { db: handle.db } : {}),
});
if (!handle) app.log.warn('DATABASE_URL not set: running without a database');

const shutdown = (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  app
    .close()
    .then(() => handle?.close())
    .then(() => process.exit(0))
    .catch((error: unknown) => {
      app.log.error(error, 'shutdown failed');
      process.exit(1);
    });
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

app.listen({ port: config.PORT, host: config.HOST }).catch((error: unknown) => {
  app.log.error(error, 'failed to start');
  process.exit(1);
});
