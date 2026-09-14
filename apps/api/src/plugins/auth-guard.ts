import type { FastifyInstance, FastifyRequest } from 'fastify';
import { UnauthorizedError } from '../lib/errors.js';
import type { TokenService } from '../modules/auth/tokens.js';

export interface AuthUser {
  id: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the auth guard for every non-public route. */
    user: AuthUser;
  }
  interface FastifyContextConfig {
    /** Route reachable without a token (health, docs, auth entry points). */
    public?: boolean;
  }
}

const PUBLIC_PREFIXES = ['/docs'];

/**
 * Deny by default (COM-33): every route needs `Authorization: Bearer <access token>` unless it
 * declares `config: { public: true }` or lives under /docs. Runs before body parsing.
 */
export function registerAuthGuard(app: FastifyInstance, tokens: TokenService): void {
  // Fastify wants the property to exist on the prototype; the guard assigns it per request.
  app.decorateRequest('user', null as unknown as AuthUser);
  app.addHook('onRequest', async (request: FastifyRequest) => {
    if (request.routeOptions.config.public === true) return;
    const path = request.url.split('?')[0] ?? request.url;
    if (PUBLIC_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`))) return;

    const header = request.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw new UnauthorizedError();
    const claims = await tokens.verifyAccess(header.slice('Bearer '.length).trim());
    request.user = { id: claims.userId };
  });
}
