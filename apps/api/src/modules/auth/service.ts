import { randomUUID } from 'node:crypto';
import { ConflictError, UnauthorizedError } from '../../lib/errors.js';
import { DUMMY_HASH_PROMISE, hashPassword, verifyPassword } from './password.js';
import type { AuthProvider, AuthRepo, UserRow } from './repo.js';
import { hashRefreshToken, type TokenService } from './tokens.js';

export interface TokenPair {
  accessToken: string;
  /** Seconds until the access token expires; the client refreshes a little earlier. */
  expiresIn: number;
  refreshToken: string;
  tokenType: 'Bearer';
}

export interface Me {
  id: string;
  email: string;
  createdAt: Date;
  identities: { provider: AuthProvider; emailVerified: boolean }[];
  athleteIds: string[];
}

const normalizeEmail = (email: string) => email.trim().toLowerCase();

/**
 * Registration, login, refresh rotation, logout, identity linking (COM-33).
 * Throws AppError subclasses; the HTTP layer maps them. Never logs credentials.
 */
export function authService(repo: AuthRepo, tokens: TokenService) {
  async function issuePair(
    user: UserRow,
    familyId: string,
    userAgent?: string,
  ): Promise<TokenPair> {
    const refresh = tokens.newRefreshToken();
    await repo.insertRefresh({
      userId: user.id,
      tokenHash: refresh.hash,
      familyId,
      expiresAt: refresh.expiresAt,
      ...(userAgent ? { userAgent } : {}),
    });
    return {
      accessToken: await tokens.signAccess(user.id),
      expiresIn: tokens.accessTtlSec,
      refreshToken: refresh.token,
      tokenType: 'Bearer',
    };
  }

  return {
    async register(
      input: { email: string; password: string },
      userAgent?: string,
    ): Promise<{ user: UserRow; tokens: TokenPair }> {
      const email = normalizeEmail(input.email);
      if (await repo.findUserByEmail(email)) throw new ConflictError('email already registered');
      const user = await repo.createUser({
        email,
        passwordHash: await hashPassword(input.password),
        identity: { provider: 'password', providerUserId: '', email, emailVerified: false },
      });
      return { user, tokens: await issuePair(user, randomUUID(), userAgent) };
    },

    async login(
      input: { email: string; password: string },
      userAgent?: string,
    ): Promise<TokenPair> {
      const user = await repo.findUserByEmail(normalizeEmail(input.email));
      // Same work whether the user exists or not; same message either way.
      const ok = await verifyPassword(
        user?.passwordHash ?? (await DUMMY_HASH_PROMISE),
        input.password,
      );
      if (!user?.passwordHash || !ok) throw new UnauthorizedError('invalid email or password');
      const identity = await repo.findIdentity('password', user.id);
      if (identity) await repo.touchIdentityLogin(identity.id);
      return issuePair(user, randomUUID(), userAgent);
    },

    /**
     * Rotation with reuse detection: a valid, unused token is exchanged for a new pair in the same
     * family and marked used. A used or revoked token means someone replayed it → revoke the family.
     */
    async refresh(refreshToken: string, userAgent?: string): Promise<TokenPair> {
      const row = await repo.findRefreshByHash(hashRefreshToken(refreshToken));
      if (!row) throw new UnauthorizedError('invalid refresh token');
      if (row.revokedAt || row.usedAt) {
        await repo.revokeFamily(row.familyId);
        throw new UnauthorizedError('refresh token reuse detected; session revoked');
      }
      if (row.expiresAt.getTime() <= Date.now()) {
        await repo.revokeRefresh(row.id);
        throw new UnauthorizedError('refresh token expired');
      }
      const user = await repo.findUserById(row.userId);
      if (!user) throw new UnauthorizedError('account no longer exists');
      const next = tokens.newRefreshToken();
      const inserted = await repo.insertRefresh({
        userId: user.id,
        tokenHash: next.hash,
        familyId: row.familyId,
        expiresAt: next.expiresAt,
        ...(userAgent ? { userAgent } : {}),
      });
      await repo.markRefreshUsed(row.id, inserted.id);
      return {
        accessToken: await tokens.signAccess(user.id),
        expiresIn: tokens.accessTtlSec,
        refreshToken: next.token,
        tokenType: 'Bearer',
      };
    },

    /** Idempotent: unknown tokens are ignored so a client can always log out. */
    async logout(refreshToken: string): Promise<void> {
      const row = await repo.findRefreshByHash(hashRefreshToken(refreshToken));
      if (row && !row.revokedAt) await repo.revokeRefresh(row.id);
    },

    async logoutAll(userId: string): Promise<number> {
      return repo.revokeAllForUser(userId);
    },

    async me(userId: string): Promise<Me> {
      const user = await repo.findUserById(userId);
      if (!user) throw new UnauthorizedError('account no longer exists');
      const [identities, athleteIds] = await Promise.all([
        repo.listIdentities(userId),
        repo.listAthleteIds(userId),
      ]);
      return {
        id: user.id,
        email: user.email,
        createdAt: user.createdAt,
        identities: identities.map((i) => ({
          provider: i.provider,
          emailVerified: i.emailVerified,
        })),
        athleteIds,
      };
    },

    /**
     * Sign in with a provider identity already verified by its ID token (Google/Apple; the HTTP
     * route arrives with the mobile app). Existing identity → that user. Otherwise: merge into the
     * account with the same email ONLY when the provider verified the email; else a new account.
     */
    async signInWithIdentity(
      identity: {
        provider: Exclude<AuthProvider, 'password'>;
        providerUserId: string;
        email: string | null;
        emailVerified: boolean;
      },
      userAgent?: string,
    ): Promise<{ user: UserRow; tokens: TokenPair; created: boolean }> {
      const existing = await repo.findIdentity(identity.provider, identity.providerUserId);
      if (existing) {
        const user = await repo.findUserById(existing.userId);
        if (!user) throw new UnauthorizedError('account no longer exists');
        await repo.touchIdentityLogin(existing.id);
        return { user, tokens: await issuePair(user, randomUUID(), userAgent), created: false };
      }
      const email = identity.email ? normalizeEmail(identity.email) : null;
      const sameEmail =
        email && identity.emailVerified ? await repo.findUserByEmail(email) : undefined;
      if (sameEmail) {
        await repo.addIdentity(sameEmail.id, { ...identity, email });
        return {
          user: sameEmail,
          tokens: await issuePair(sameEmail, randomUUID(), userAgent),
          created: false,
        };
      }
      if (!email)
        throw new UnauthorizedError('provider did not supply an email; cannot create an account');
      if (await repo.findUserByEmail(email)) {
        // unverified email that collides with an existing account: refuse instead of taking it over
        throw new ConflictError(
          'an account with this email exists; sign in with your password to link',
        );
      }
      const user = await repo.createUser({
        email,
        passwordHash: null,
        identity: { ...identity, email },
      });
      return { user, tokens: await issuePair(user, randomUUID(), userAgent), created: true };
    },
  };
}
export type AuthService = ReturnType<typeof authService>;
