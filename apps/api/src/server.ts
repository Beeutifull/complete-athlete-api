import { ENGINE_SUPPORTS_FORMAT } from '@complete-athlete/engine';
import Fastify, { type FastifyInstance } from 'fastify';
import { buildInfo } from './build-info.js';
import type { Db } from './db/client.js';
import { databaseStatus } from './db/migrate.js';

export interface ServerOptions {
  /** Pino logger config; false in tests. */
  logger?: boolean | { level: string };
  env?: NodeJS.ProcessEnv;
  /** Absent when the process runs without DATABASE_URL (local development only). */
  db?: Db;
}

/**
 * Builds the HTTP server without listening, so tests can `inject` requests.
 * COM-32 adds config validation, error handler and OpenAPI; here only /health lives.
 */
export function buildServer(options: ServerOptions = {}): FastifyInstance {
  const app = Fastify({ logger: options.logger ?? true });
  const startedAt = Date.now();
  const info = buildInfo(options.env ?? process.env);

  app.get('/health', async (_request, reply) => {
    const dbStatus = options.db
      ? await databaseStatus(options.db)
      : { database: 'not_configured' as const };
    if (dbStatus.database === 'error') reply.code(503);
    return {
      status: dbStatus.database === 'error' ? 'degraded' : 'ok',
      ...info,
      formatVersion: ENGINE_SUPPORTS_FORMAT,
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      ...dbStatus,
    };
  });

  return app;
}
