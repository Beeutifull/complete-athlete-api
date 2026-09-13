import { ENGINE_SUPPORTS_FORMAT } from '@complete-athlete/engine';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { BuildInfo } from '../../build-info.js';
import type { Db } from '../../db/client.js';
import { databaseStatus } from '../../db/migrate.js';

export const HealthResponse = z.object({
  status: z.enum(['ok', 'degraded']),
  name: z.string(),
  version: z.string(),
  gitSha: z.string(),
  formatVersion: z.string(),
  uptimeSec: z.number().int(),
  database: z.enum(['ok', 'error', 'not_configured']),
  migrations: z
    .object({ applied: z.number().int(), lastAppliedAt: z.string().nullable() })
    .optional(),
  error: z.string().optional(),
});
export type HealthResponse = z.infer<typeof HealthResponse>;

export interface HealthDeps {
  info: BuildInfo;
  db?: Db;
  startedAt: number;
}

export async function healthRoutes(app: FastifyInstance, deps: HealthDeps): Promise<void> {
  app.withTypeProvider<ZodTypeProvider>().get(
    '/health',
    {
      config: { public: true },
      schema: {
        security: [],
        tags: ['health'],
        summary: 'Liveness: build, format version, database and migration ledger',
        response: { 200: HealthResponse, 503: HealthResponse },
      },
    },
    async (_request, reply) => {
      const dbStatus = deps.db
        ? await databaseStatus(deps.db)
        : { database: 'not_configured' as const };
      const body: HealthResponse = {
        status: dbStatus.database === 'error' ? 'degraded' : 'ok',
        ...deps.info,
        formatVersion: ENGINE_SUPPORTS_FORMAT,
        uptimeSec: Math.round((Date.now() - deps.startedAt) / 1000),
        ...dbStatus,
      };
      return reply.code(dbStatus.database === 'error' ? 503 : 200).send(body);
    },
  );
}
