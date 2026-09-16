import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { athletes, authIdentities, passwordResets, refreshTokens, users } from '../../db/schema.js';

export type AuthProvider = 'password' | 'google' | 'apple';

export interface UserRow {
  id: string;
  email: string;
  passwordHash: string | null;
  createdAt: Date;
}

export interface IdentityRow {
  id: string;
  userId: string;
  provider: AuthProvider;
  providerUserId: string;
  email: string | null;
  emailVerified: boolean;
}

export interface RefreshRow {
  id: string;
  userId: string;
  familyId: string;
  expiresAt: Date;
  usedAt: Date | null;
  revokedAt: Date | null;
}

export interface PasswordResetRow {
  id: string;
  userId: string;
  expiresAt: Date;
  usedAt: Date | null;
}

export interface AuthRepo {
  /** New password hash; the caller revokes sessions, this only writes (COM-62). */
  setPassword(userId: string, passwordHash: string): Promise<void>;
  /** Removes the user; athletes, plans and history follow through the foreign keys. */
  deleteUser(userId: string): Promise<boolean>;
  insertPasswordReset(row: { userId: string; tokenHash: string; expiresAt: Date }): Promise<void>;
  findPasswordResetByHash(tokenHash: string): Promise<PasswordResetRow | undefined>;
  /** Spends a reset token; returns false when it was already spent (a replay). */
  markPasswordResetUsed(id: string): Promise<boolean>;
  findUserByEmail(email: string): Promise<UserRow | undefined>;
  findUserById(id: string): Promise<UserRow | undefined>;
  /** Creates the user and its first identity in one transaction. */
  createUser(input: {
    email: string;
    passwordHash: string | null;
    identity: {
      provider: AuthProvider;
      providerUserId: string;
      email: string | null;
      emailVerified: boolean;
    };
  }): Promise<UserRow>;
  findIdentity(provider: AuthProvider, providerUserId: string): Promise<IdentityRow | undefined>;
  addIdentity(
    userId: string,
    identity: {
      provider: AuthProvider;
      providerUserId: string;
      email: string | null;
      emailVerified: boolean;
    },
  ): Promise<IdentityRow>;
  listIdentities(userId: string): Promise<IdentityRow[]>;
  touchIdentityLogin(id: string): Promise<void>;
  listAthleteIds(userId: string): Promise<string[]>;

  insertRefresh(row: {
    userId: string;
    tokenHash: string;
    familyId: string;
    expiresAt: Date;
    userAgent?: string;
  }): Promise<RefreshRow>;
  findRefreshByHash(tokenHash: string): Promise<RefreshRow | undefined>;
  markRefreshUsed(id: string, replacedBy: string): Promise<void>;
  revokeRefresh(id: string): Promise<void>;
  revokeFamily(familyId: string): Promise<number>;
  revokeAllForUser(userId: string): Promise<number>;
}

const userColumns = {
  id: users.id,
  email: users.email,
  passwordHash: users.passwordHash,
  createdAt: users.createdAt,
};
const identityColumns = {
  id: authIdentities.id,
  userId: authIdentities.userId,
  provider: sql<AuthProvider>`${authIdentities.provider}`,
  providerUserId: authIdentities.providerUserId,
  email: authIdentities.email,
  emailVerified: authIdentities.emailVerified,
};
const refreshColumns = {
  id: refreshTokens.id,
  userId: refreshTokens.userId,
  familyId: refreshTokens.familyId,
  expiresAt: refreshTokens.expiresAt,
  usedAt: refreshTokens.usedAt,
  revokedAt: refreshTokens.revokedAt,
};

export function drizzleAuthRepo(db: Db): AuthRepo {
  return {
    async findUserByEmail(email) {
      const [row] = await db
        .select(userColumns)
        .from(users)
        .where(sql`lower(${users.email}) = lower(${email})`)
        .limit(1);
      return row;
    },
    async findUserById(id) {
      const [row] = await db.select(userColumns).from(users).where(eq(users.id, id)).limit(1);
      return row;
    },
    async createUser(input) {
      return db.transaction(async (tx) => {
        const [user] = await tx
          .insert(users)
          .values({ email: input.email, passwordHash: input.passwordHash })
          .returning(userColumns);
        if (!user) throw new Error('insert users returned nothing');
        await tx.insert(authIdentities).values({
          userId: user.id,
          provider: input.identity.provider,
          providerUserId:
            input.identity.provider === 'password' ? user.id : input.identity.providerUserId,
          email: input.identity.email,
          emailVerified: input.identity.emailVerified,
          lastLoginAt: new Date(),
        });
        return user;
      });
    },
    async findIdentity(provider, providerUserId) {
      const [row] = await db
        .select(identityColumns)
        .from(authIdentities)
        .where(
          and(
            eq(authIdentities.provider, provider),
            eq(authIdentities.providerUserId, providerUserId),
          ),
        )
        .limit(1);
      return row;
    },
    async addIdentity(userId, identity) {
      const [row] = await db
        .insert(authIdentities)
        .values({ userId, ...identity, lastLoginAt: new Date() })
        .returning(identityColumns);
      if (!row) throw new Error('insert auth_identities returned nothing');
      return row;
    },
    async listIdentities(userId) {
      return db
        .select(identityColumns)
        .from(authIdentities)
        .where(eq(authIdentities.userId, userId));
    },
    async touchIdentityLogin(id) {
      await db
        .update(authIdentities)
        .set({ lastLoginAt: new Date() })
        .where(eq(authIdentities.id, id));
    },
    async listAthleteIds(userId) {
      const rows = await db
        .select({ id: athletes.id })
        .from(athletes)
        .where(eq(athletes.userId, userId));
      return rows.map((r) => r.id);
    },

    async insertRefresh(row) {
      const [inserted] = await db
        .insert(refreshTokens)
        .values({
          userId: row.userId,
          tokenHash: row.tokenHash,
          familyId: row.familyId,
          expiresAt: row.expiresAt,
          userAgent: row.userAgent ?? null,
        })
        .returning(refreshColumns);
      if (!inserted) throw new Error('insert refresh_tokens returned nothing');
      return inserted;
    },
    async findRefreshByHash(tokenHash) {
      const [row] = await db
        .select(refreshColumns)
        .from(refreshTokens)
        .where(eq(refreshTokens.tokenHash, tokenHash))
        .limit(1);
      return row;
    },
    async markRefreshUsed(id, replacedBy) {
      await db
        .update(refreshTokens)
        .set({ usedAt: new Date(), replacedBy })
        .where(eq(refreshTokens.id, id));
    },
    async revokeRefresh(id) {
      await db.update(refreshTokens).set({ revokedAt: new Date() }).where(eq(refreshTokens.id, id));
    },
    async revokeFamily(familyId) {
      const rows = await db
        .update(refreshTokens)
        .set({ revokedAt: new Date() })
        .where(and(eq(refreshTokens.familyId, familyId), isNull(refreshTokens.revokedAt)))
        .returning({ id: refreshTokens.id });
      return rows.length;
    },
    async revokeAllForUser(userId) {
      const rows = await db
        .update(refreshTokens)
        .set({ revokedAt: new Date() })
        .where(and(eq(refreshTokens.userId, userId), isNull(refreshTokens.revokedAt)))
        .returning({ id: refreshTokens.id });
      return rows.length;
    },
    async setPassword(userId, passwordHash) {
      await db
        .update(users)
        .set({ passwordHash, updatedAt: new Date() })
        .where(eq(users.id, userId));
    },
    async deleteUser(userId) {
      const rows = await db.delete(users).where(eq(users.id, userId)).returning({ id: users.id });
      return rows.length > 0;
    },
    async insertPasswordReset(row) {
      await db.insert(passwordResets).values(row);
    },
    async findPasswordResetByHash(tokenHash) {
      const [row] = await db
        .select({
          id: passwordResets.id,
          userId: passwordResets.userId,
          expiresAt: passwordResets.expiresAt,
          usedAt: passwordResets.usedAt,
        })
        .from(passwordResets)
        .where(eq(passwordResets.tokenHash, tokenHash))
        .limit(1);
      return row;
    },
    async markPasswordResetUsed(id) {
      // Conditional on `used_at is null`, so two requests racing with the same link cannot both win.
      const rows = await db
        .update(passwordResets)
        .set({ usedAt: new Date() })
        .where(and(eq(passwordResets.id, id), isNull(passwordResets.usedAt)))
        .returning({ id: passwordResets.id });
      return rows.length > 0;
    },
  };
}
