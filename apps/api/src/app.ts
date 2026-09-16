import { randomUUID } from 'node:crypto';
import type { Exercise } from '@complete-athlete/domain';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { buildInfo } from './build-info.js';
import { DEV_JWT_SECRET } from './config.js';
import type { Db } from './db/client.js';
import { contentCache } from './lib/content.js';
import { consoleMailer, type Mailer } from './lib/mailer.js';
import { drizzleAssessmentRepo } from './modules/assessments/repo.js';
import { assessmentRoutes } from './modules/assessments/routes.js';
import { assessmentService } from './modules/assessments/service.js';
import { drizzleAssignmentRepo } from './modules/assignments/repo.js';
import { assignmentRoutes } from './modules/assignments/routes.js';
import { assignmentService } from './modules/assignments/service.js';
import { drizzleAthleteRepo } from './modules/athletes/repo.js';
import { athleteRoutes } from './modules/athletes/routes.js';
import { athleteService } from './modules/athletes/service.js';
import { drizzleAuthRepo } from './modules/auth/repo.js';
import { authRoutes } from './modules/auth/routes.js';
import { authService } from './modules/auth/service.js';
import { type TokenConfig, tokenService } from './modules/auth/tokens.js';
import { drizzleBodyRepo } from './modules/body/repo.js';
import { bodyRoutes } from './modules/body/routes.js';
import { bodyService } from './modules/body/service.js';
import {
  drizzleExerciseRepo,
  type ExerciseRepo,
  memoryExerciseRepo,
} from './modules/exercises/repo.js';
import { exerciseRoutes } from './modules/exercises/routes.js';
import { exerciseService } from './modules/exercises/service.js';
import { drizzleExportRepo } from './modules/export/repo.js';
import { exportRoutes } from './modules/export/routes.js';
import { exportService } from './modules/export/service.js';
import { healthRoutes } from './modules/health/routes.js';
import { drizzleProgramRepo } from './modules/programs/repo.js';
import { programRoutes } from './modules/programs/routes.js';
import { programService } from './modules/programs/service.js';
import { progressRoutes } from './modules/progress/routes.js';
import { progressService } from './modules/progress/service.js';
import { drizzleWorkoutRepo } from './modules/workouts/repo.js';
import { workoutRoutes } from './modules/workouts/routes.js';
import { workoutService } from './modules/workouts/service.js';
import { registerAuthGuard } from './plugins/auth-guard.js';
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
  /** Token settings; tests and dev fall back to a fixed secret, production must pass its own. */
  auth?: Partial<TokenConfig>;
  /** Trust X-Forwarded-* from the reverse proxy (Coolify/Traefik) for client IPs. */
  trustProxy?: boolean;
  /** Global rate limit per IP per minute; auth routes override with tighter limits. */
  rateLimitMax?: number;
  /** Outbound email; tests pass a memory transport, development gets the console (COM-62). */
  mailer?: Mailer;
  /** Where the password reset link points; the token is appended (COM-62). */
  resetUrl?: string;
}

/**
 * Builds the application without listening (COM-32): compilers, request ids, error handler,
 * rate limit, auth guard, OpenAPI, then every module in the same way. Tests call `app.inject`,
 * index.ts calls `listen`.
 */
/** The app's deep link for the reset screen; production overrides it through PASSWORD_RESET_URL. */
export const DEFAULT_RESET_URL = 'completeathlete://reset-password';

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
    trustProxy: options.trustProxy ?? false,
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.addHook('onSend', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });
  registerErrorHandler(app);

  await app.register(rateLimit, {
    global: true,
    max: options.rateLimitMax ?? 300,
    timeWindow: '1 minute',
    errorResponseBuilder: (request, context) => ({
      statusCode: 429,
      code: 'RATE_LIMITED',
      message: `too many requests, retry in ${Math.ceil(context.ttl / 1000)} s`,
      requestId: request.id,
    }),
  });

  const tokens = tokenService({
    secret: options.auth?.secret ?? DEV_JWT_SECRET,
    issuer: options.auth?.issuer ?? 'complete-athlete-api',
    accessTtlSec: options.auth?.accessTtlSec ?? 900,
    refreshTtlDays: options.auth?.refreshTtlDays ?? 30,
  });
  registerAuthGuard(app, tokens);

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
    if (options.db) {
      const db = options.db;
      const content = contentCache(db);
      const athleteRepo = drizzleAthleteRepo(db);
      const athletes = athleteService(athleteRepo);
      const assessmentRepo = drizzleAssessmentRepo(db);
      const assignmentRepo = drizzleAssignmentRepo(db);
      await authRoutes(
        instance,
        authService(drizzleAuthRepo(db), tokens, {
          mailer: options.mailer ?? consoleMailer((line) => instance.log.info(line)),
          resetUrl: options.resetUrl ?? DEFAULT_RESET_URL,
        }),
        // The credential limit follows the app's limit when one is set: a test file that registers
        // a dozen athletes is not a brute-force attempt, and a 429 there reads as a 401 later.
        options.rateLimitMax === undefined ? undefined : options.rateLimitMax,
      );
      await athleteRoutes(instance, athletes);
      await assessmentRoutes(
        instance,
        assessmentService(assessmentRepo, athleteRepo, athletes, assignmentRepo),
      );
      await assignmentRoutes(
        instance,
        assignmentService(assignmentRepo, assessmentRepo, content, athletes),
      );
      await workoutRoutes(
        instance,
        workoutService(drizzleWorkoutRepo(db), assignmentRepo, content, athletes, athleteRepo),
      );
      const bodyRepo = drizzleBodyRepo(db);
      const workoutRepo = drizzleWorkoutRepo(db);
      await bodyRoutes(instance, bodyService(bodyRepo, athletes));
      await progressRoutes(
        instance,
        progressService(workoutRepo, bodyRepo, assignmentRepo, content, athletes),
      );
      await exportRoutes(instance, exportService(drizzleExportRepo(db), athletes));
      await programRoutes(instance, programService(drizzleProgramRepo(db)));
    }
  });

  return app;
}
