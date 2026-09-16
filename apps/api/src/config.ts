import { z } from 'zod';

/**
 * Environment, parsed once at startup. A missing or malformed variable fails the process
 * with a readable message instead of surfacing as `undefined` somewhere in a request.
 * COM-32 extends this (log level, JWT secrets, CORS).
 */
export const Config = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    HOST: z.string().default('0.0.0.0'),
    /** Optional in development so the server can run without a database; required in production. */
    DATABASE_URL: z.url().optional(),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    /** HS256 key for access tokens; ≥ 32 characters. Required in production, dev default otherwise. */
    JWT_SECRET: z.string().min(32).optional(),
    JWT_ISSUER: z.string().default('complete-athlete-api'),
    ACCESS_TOKEN_TTL_SEC: z.coerce.number().int().min(60).max(3600).default(900),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    /** Behind Traefik/Coolify the client IP is in X-Forwarded-For; needed for correct rate limiting. */
    TRUST_PROXY: z.stringbool().default(false),
    /** Where the password reset link points: the app's deep link, or a web page that opens it (COM-62). */
    PASSWORD_RESET_URL: z.string().min(1).default('completeathlete://reset-password'),
  })
  .refine((c) => c.NODE_ENV !== 'production' || c.DATABASE_URL !== undefined, {
    message: 'DATABASE_URL is required when NODE_ENV=production',
    path: ['DATABASE_URL'],
  })
  .refine((c) => c.NODE_ENV !== 'production' || c.JWT_SECRET !== undefined, {
    message: 'JWT_SECRET is required when NODE_ENV=production (openssl rand -base64 48)',
    path: ['JWT_SECRET'],
  });

/** Only for development and tests; production refuses to start without JWT_SECRET. */
export const DEV_JWT_SECRET = 'dev-only-secret-not-for-production-0123456789abcdef';
export type Config = z.infer<typeof Config>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = Config.safeParse(env);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  ${i.path.join('.') || '(env)'}: ${i.message}`);
    throw new Error(`invalid environment:\n${lines.join('\n')}`);
  }
  return result.data;
}
