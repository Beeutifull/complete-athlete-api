import { createHash, randomBytes } from 'node:crypto';
import { jwtVerify, SignJWT } from 'jose';
import { UnauthorizedError } from '../../lib/errors.js';

export interface TokenConfig {
  secret: string;
  issuer: string;
  accessTtlSec: number;
  refreshTtlDays: number;
}

export interface AccessClaims {
  userId: string;
}

export const AUDIENCE = 'complete-athlete-app';

/**
 * Access tokens: short-lived JWT (HS256, one shared secret; a second verifying service would
 * be the moment to move to EdDSA keys). Refresh tokens: opaque random bytes, never JWT, only
 * their sha256 stored, so a database leak does not leak sessions.
 */
export function tokenService(config: TokenConfig) {
  const key = new TextEncoder().encode(config.secret);
  return {
    async signAccess(userId: string): Promise<string> {
      return new SignJWT({})
        .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
        .setSubject(userId)
        .setIssuer(config.issuer)
        .setAudience(AUDIENCE)
        .setIssuedAt()
        .setExpirationTime(`${config.accessTtlSec}s`)
        .sign(key);
    },
    async verifyAccess(token: string): Promise<AccessClaims> {
      try {
        const { payload } = await jwtVerify(token, key, {
          issuer: config.issuer,
          audience: AUDIENCE,
          algorithms: ['HS256'],
        });
        if (typeof payload.sub !== 'string' || payload.sub.length === 0)
          throw new Error('no subject');
        return { userId: payload.sub };
      } catch {
        throw new UnauthorizedError('invalid or expired access token');
      }
    },
    newRefreshToken(): { token: string; hash: string; expiresAt: Date } {
      const token = randomBytes(32).toString('base64url');
      return {
        token,
        hash: hashRefreshToken(token),
        expiresAt: new Date(Date.now() + config.refreshTtlDays * 24 * 60 * 60 * 1000),
      };
    },
    accessTtlSec: config.accessTtlSec,
  };
}
export type TokenService = ReturnType<typeof tokenService>;

export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
