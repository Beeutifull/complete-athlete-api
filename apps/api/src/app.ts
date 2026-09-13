import { randomUUID } from 'node:crypto';
import type { Exercise } from '@complete-athlete/domain';
import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { buildInfo } from './build-info.js';
import type { Db } from './db/client.js';
import {
  drizzleExerciseRepo,
  type ExerciseRepo,
  memoryExerciseRepo,
} from './modules/exercises/repo.js';
import { exerciseRoutes } from './modules/exercises/routes.js';
import { exerciseService } from './modules/exercises/service.js';
import { healthRoutes } from './modules/health/routes.js';
import { registerErrorHandler } from './plugins/error-handler.js';
import { registerOpenApi } from './plugins/openapi.js';

export interface AppOptions {
  /** Pino config; `false` in tests. */
  logger?: boolean | { level: string };
  env?: NodeJS.ProcessEnv;
  /** Absent when the process runs without DATABASE_URL (local development only). */
  db?: Db;
  /** Content to serve without a database (tests, offline dev). Ignored when `db` is given. */
  exercises?: readonly Exercise[];
  /** Skip /docs (saves ~100 ms in unit tests). */
  openapi?: boolean;
}

/**
 * Builds the application without listening (COM-32): compilers, request ids, error handler,
 * OpenAPI, then every module in the same way. Tests call `app.inject`, index.ts calls `listen`.
 */
export async function buildApp(options: AppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger:
      options.logger === false
        ? false
        : {
            level: typeof options.logger === 'object' ? options.logger.level : 'info',
            redact: [
              'req.headers.authorization',
              'req.headers.cookie',
              '*.password',
              '*.passwordHash',
            ],
          },
    // honour an upstream id (Traefik/Coolify) so one request is one id across logs; else v7 uuid
    genReqId: (request) => {
      const upstream = request.headers['x-request-id'];
      return typeof upstream === 'string' && upstream.length > 0 && upstream.length <= 128
        ? upstream
        : randomUUID();
    },
    requestIdHeader: false,
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.addHook('onSend', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });
  registerErrorHandler(app);

  const info = buildInfo(options.env ?? process.env);
  if (options.openapi ?? true) await registerOpenApi(app, info);

  const exerciseRepo: ExerciseRepo = options.db
    ? drizzleExerciseRepo(options.db)
    : memoryExerciseRepo(options.exercises ?? []);

  await app.register(async (instance) => {
    await healthRoutes(instance, {
      info,
      startedAt: Date.now(),
      ...(options.db ? { db: options.db } : {}),
    });
    await exerciseRoutes(instance, exerciseService(exerciseRepo));
  });

  return app;
}
