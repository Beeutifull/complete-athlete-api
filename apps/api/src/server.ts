import { ENGINE_SUPPORTS_FORMAT } from '@complete-athlete/engine';
import Fastify, { type FastifyInstance } from 'fastify';
import { buildInfo } from './build-info.js';

export interface ServerOptions {
  /** Pino logger config; false in tests. */
  logger?: boolean;
  env?: NodeJS.ProcessEnv;
}

/**
 * Builds the HTTP server without listening, so tests can `inject` requests.
 * COM-32 adds config validation, error handler and OpenAPI; here only /health lives.
 */
export function buildServer(options: ServerOptions = {}): FastifyInstance {
  const app = Fastify({ logger: options.logger ?? true });
  const startedAt = Date.now();
  const info = buildInfo(options.env ?? process.env);

  app.get('/health', async () => ({
    status: 'ok',
    ...info,
    formatVersion: ENGINE_SUPPORTS_FORMAT,
    uptimeSec: Math.round((Date.now() - startedAt) / 1000),
    // Filled by COM-31 once the database exists; stays explicit so clients can rely on the key.
    database: 'not_configured',
  }));

  return app;
}
