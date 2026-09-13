/**
 * Process entrypoint. Reads PORT/HOST, listens, and shuts down cleanly on SIGTERM/SIGINT
 * so Coolify's rolling restarts finish in-flight requests instead of dropping them.
 */
import { buildServer } from './server.js';

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '0.0.0.0';

const app = buildServer({ logger: true });

const shutdown = (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  app
    .close()
    .then(() => process.exit(0))
    .catch((error: unknown) => {
      app.log.error(error, 'shutdown failed');
      process.exit(1);
    });
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

app.listen({ port, host }).catch((error: unknown) => {
  app.log.error(error, 'failed to start');
  process.exit(1);
});
