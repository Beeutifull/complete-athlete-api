import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { ErrorResponse } from '../../lib/errors.js';
import type { AuthService } from './service.js';

const Email = z.email().max(254);
/** Length only (NIST 800-63B): no composition rules, no truncation surprises. */
const Password = z.string().min(10).max(128);

const Credentials = z.object({ email: Email, password: Password });
const RefreshBody = z.object({ refreshToken: z.string().min(20).max(200) });

export const TokenPairResponse = z.object({
  accessToken: z.string(),
  expiresIn: z.number().int(),
  refreshToken: z.string(),
  tokenType: z.literal('Bearer'),
});

export const MeResponse = z.object({
  id: z.uuid(),
  email: z.string(),
  createdAt: z.iso.datetime(),
  identities: z.array(
    z.object({ provider: z.enum(['password', 'google', 'apple']), emailVerified: z.boolean() }),
  ),
  athleteIds: z.array(z.uuid()),
});

/** Tight limits on credential endpoints; everything else uses the global default. */
export const AUTH_RATE_LIMIT_MAX = 10;

export async function authRoutes(
  app: FastifyInstance,
  service: AuthService,
  /** Raised in tests, where one file legitimately registers more accounts than a human would. */
  credentialMax: number = AUTH_RATE_LIMIT_MAX,
): Promise<void> {
  const authRateLimit = { max: credentialMax, timeWindow: '1 minute' } as const;
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const userAgent = (h: Record<string, unknown>) =>
    typeof h['user-agent'] === 'string' ? h['user-agent'].slice(0, 200) : undefined;

  typed.post(
    '/auth/register',
    {
      config: { public: true, rateLimit: authRateLimit },
      schema: {
        tags: ['auth'],
        summary: 'Create an account with email + password; returns tokens',
        security: [],
        body: Credentials,
        response: {
          201: TokenPairResponse,
          400: ErrorResponse,
          409: ErrorResponse,
          429: ErrorResponse,
        },
      },
    },
    async (request, reply) => {
      const { tokens } = await service.register(request.body, userAgent(request.headers));
      return reply.code(201).send(tokens);
    },
  );

  typed.post(
    '/auth/login',
    {
      config: { public: true, rateLimit: authRateLimit },
      schema: {
        tags: ['auth'],
        summary: 'Exchange email + password for tokens',
        security: [],
        body: Credentials,
        response: {
          200: TokenPairResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          429: ErrorResponse,
        },
      },
    },
    async (request) => service.login(request.body, userAgent(request.headers)),
  );

  typed.post(
    '/auth/refresh',
    {
      config: {
        public: true,
        rateLimit: { max: Math.max(credentialMax, 30), timeWindow: '1 minute' },
      },
      schema: {
        tags: ['auth'],
        summary: 'Rotate a refresh token for a new pair; reuse revokes the whole session family',
        security: [],
        body: RefreshBody,
        response: {
          200: TokenPairResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          429: ErrorResponse,
        },
      },
    },
    async (request) => service.refresh(request.body.refreshToken, userAgent(request.headers)),
  );

  typed.post(
    '/auth/logout',
    {
      config: { public: true },
      schema: {
        tags: ['auth'],
        summary: 'Revoke one refresh token (idempotent)',
        security: [],
        body: RefreshBody,
        response: { 204: z.null(), 400: ErrorResponse },
      },
    },
    async (request, reply) => {
      await service.logout(request.body.refreshToken);
      return reply.code(204).send(null);
    },
  );

  typed.post(
    '/auth/logout-all',
    {
      schema: {
        tags: ['auth'],
        summary: 'Revoke every refresh token of the signed-in user',
        response: { 200: z.object({ revoked: z.number().int() }), 401: ErrorResponse },
      },
    },
    async (request) => ({ revoked: await service.logoutAll(request.user.id) }),
  );

  typed.post(
    '/auth/password',
    {
      config: { rateLimit: authRateLimit },
      schema: {
        tags: ['auth'],
        summary: 'Change the password; every other session is signed out and a new pair is issued',
        body: z.object({ currentPassword: z.string().min(1).max(128), newPassword: Password }),
        response: { 200: TokenPairResponse, 401: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (request) =>
      service.changePassword(request.user.id, request.body, userAgent(request.headers)),
  );

  typed.post(
    '/auth/forgot',
    {
      config: { public: true, rateLimit: authRateLimit },
      schema: {
        tags: ['auth'],
        summary:
          'Send a password reset link; the answer is the same whether the email exists or not',
        security: [],
        body: z.object({ email: Email }),
        response: { 202: z.object({ accepted: z.literal(true) }) },
      },
    },
    async (request, reply) => {
      await service.forgotPassword(request.body.email);
      return reply.code(202).send({ accepted: true });
    },
  );

  typed.post(
    '/auth/reset',
    {
      config: { public: true, rateLimit: authRateLimit },
      schema: {
        tags: ['auth'],
        summary: 'Set a new password with the token from the reset link; signs every session out',
        security: [],
        body: z.object({ token: z.string().min(20).max(200), newPassword: Password }),
        response: { 204: z.null(), 401: ErrorResponse },
      },
    },
    async (request, reply) => {
      await service.resetPassword(request.body);
      return reply.code(204).send(null);
    },
  );

  typed.delete(
    '/auth/me',
    {
      config: { rateLimit: authRateLimit },
      schema: {
        tags: ['auth'],
        summary: 'Delete the account and everything it owns; asks for the password again',
        body: z.object({ password: z.string().min(1).max(128) }),
        response: { 204: z.null(), 401: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (request, reply) => {
      await service.deleteAccount(request.user.id, request.body.password);
      return reply.code(204).send(null);
    },
  );

  typed.get(
    '/auth/me',
    {
      schema: {
        tags: ['auth'],
        summary: 'The signed-in user, its sign-in methods and athlete ids',
        response: { 200: MeResponse, 401: ErrorResponse },
      },
    },
    async (request) => {
      const me = await service.me(request.user.id);
      return { ...me, createdAt: me.createdAt.toISOString() };
    },
  );
}
