/** Auth end to end on a real Postgres: register, login, guard, refresh rotation, reuse, logout, ownership. */
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../app.js';
import * as s from '../../db/schema.js';
import { startTestDb, type TestDb } from '../../test/db.js';
import { drizzleAuthRepo } from './repo.js';
import { authService } from './service.js';
import { tokenService } from './tokens.js';

let db: TestDb;
let app: FastifyInstance;

beforeAll(async () => {
  db = await startTestDb();
  app = await buildApp({ logger: false, db: db.handle.db, openapi: false, rateLimitMax: 1000 });
});
afterAll(async () => {
  await app.close();
  await db.stop();
});

const creds = { email: 'Nemanja@Example.com', password: 'a-long-enough-password' };
let refreshToken = '';
let accessToken = '';

describe('register and login', () => {
  it('registers, normalizes the email and returns a token pair', async () => {
    const res = await app.inject({ method: 'POST', url: '/auth/register', payload: creds });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body).toMatchObject({ tokenType: 'Bearer', expiresIn: 900 });
    expect(body.accessToken.split('.')).toHaveLength(3);
    refreshToken = body.refreshToken;
    accessToken = body.accessToken;
    const [user] = await db.handle.db.select().from(s.users);
    expect(user?.email).toBe('nemanja@example.com');
    expect(user?.passwordHash?.startsWith('$argon2id$')).toBe(true);
  });

  it('refuses a second registration with the same email in another case → 409', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/register',
      payload: { ...creds, email: 'NEMANJA@example.com' },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('CONFLICT');
  });

  it('rejects a short password with 400 and the field path', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/register',
      payload: { email: 'short@example.com', password: 'short' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().issues[0].path).toBe('body.password');
  });

  it('login: same 401 for unknown email and wrong password', async () => {
    const a = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'nobody@example.com', password: creds.password },
    });
    const b = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: creds.email, password: 'wrong-password-here' },
    });
    expect(a.statusCode).toBe(401);
    expect(b.statusCode).toBe(401);
    expect(a.json().message).toBe(b.json().message);
  });

  it('login with the right password returns a fresh pair', async () => {
    const res = await app.inject({ method: 'POST', url: '/auth/login', payload: creds });
    expect(res.statusCode).toBe(200);
    expect(res.json().refreshToken).not.toBe(refreshToken);
  });
});

describe('guard', () => {
  it('protected routes need a bearer token; public ones do not', async () => {
    expect((await app.inject({ method: 'GET', url: '/exercises' })).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/exercises',
          headers: { authorization: 'Bearer nope' },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/exercises',
          headers: { authorization: `Bearer ${accessToken}` },
        })
      ).statusCode,
    ).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200);
  });

  it('GET /auth/me returns the account with its sign-in methods', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/auth/me',
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      email: 'nemanja@example.com',
      identities: [{ provider: 'password', emailVerified: false }],
      athleteIds: [],
    });
  });
});

describe('refresh rotation and reuse detection', () => {
  let second = '';
  it('exchanges a refresh token for a new pair and burns the old one', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/refresh',
      payload: { refreshToken },
    });
    expect(res.statusCode).toBe(200);
    second = res.json().refreshToken;
    expect(second).not.toBe(refreshToken);
  });

  it('replaying the burnt token revokes the whole family, including the newest token', async () => {
    const replay = await app.inject({
      method: 'POST',
      url: '/auth/refresh',
      payload: { refreshToken },
    });
    expect(replay.statusCode).toBe(401);
    expect(replay.json().message).toMatch(/reuse/);
    const newest = await app.inject({
      method: 'POST',
      url: '/auth/refresh',
      payload: { refreshToken: second },
    });
    expect(newest.statusCode).toBe(401);
  });

  it('logout revokes a token; logging out twice is fine', async () => {
    const login = await app.inject({ method: 'POST', url: '/auth/login', payload: creds });
    const token = login.json().refreshToken;
    expect(
      (await app.inject({ method: 'POST', url: '/auth/logout', payload: { refreshToken: token } }))
        .statusCode,
    ).toBe(204);
    expect(
      (await app.inject({ method: 'POST', url: '/auth/logout', payload: { refreshToken: token } }))
        .statusCode,
    ).toBe(204);
    expect(
      (await app.inject({ method: 'POST', url: '/auth/refresh', payload: { refreshToken: token } }))
        .statusCode,
    ).toBe(401);
  });

  it('logout-all revokes every live session of the user', async () => {
    const l1 = await app.inject({ method: 'POST', url: '/auth/login', payload: creds });
    const l2 = await app.inject({ method: 'POST', url: '/auth/login', payload: creds });
    const res = await app.inject({
      method: 'POST',
      url: '/auth/logout-all',
      headers: { authorization: `Bearer ${l1.json().accessToken}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().revoked).toBeGreaterThanOrEqual(2);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/auth/refresh',
          payload: { refreshToken: l2.json().refreshToken },
        })
      ).statusCode,
    ).toBe(401);
  });
});

describe('athlete ownership', () => {
  it('own athlete → 200, another user’s athlete → 403, unknown → 404', async () => {
    const dbx = db.handle.db;
    const [me] = await dbx.select({ id: s.users.id }).from(s.users);
    const [other] = await dbx
      .insert(s.users)
      .values({ email: 'other@example.com', passwordHash: null })
      .returning({ id: s.users.id });
    if (!me || !other) throw new Error('fixture');
    const [mine] = await dbx
      .insert(s.athletes)
      .values({ userId: me.id, displayName: 'Ja', timezone: 'Europe/Belgrade' })
      .returning({ id: s.athletes.id });
    const [theirs] = await dbx
      .insert(s.athletes)
      .values({ userId: other.id, displayName: 'Neko', timezone: 'Europe/Belgrade' })
      .returning({ id: s.athletes.id });
    if (!mine || !theirs) throw new Error('fixture');
    const h = { authorization: `Bearer ${accessToken}` };
    const ok = await app.inject({ method: 'GET', url: `/athletes/${mine.id}`, headers: h });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ id: mine.id, displayName: 'Ja' });
    expect(ok.json().userId).toBeUndefined();
    const forbidden = await app.inject({
      method: 'GET',
      url: `/athletes/${theirs.id}`,
      headers: h,
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().code).toBe('FORBIDDEN');
    const missing = await app.inject({
      method: 'GET',
      url: '/athletes/019a0000-0000-7000-8000-000000000000',
      headers: h,
    });
    expect(missing.statusCode).toBe(404);
    const me2 = await app.inject({ method: 'GET', url: '/auth/me', headers: h });
    expect(me2.json().athleteIds).toEqual([mine.id]);
  });
});

describe('identity linking (Google/Apple ready)', () => {
  const service = () =>
    authService(
      drizzleAuthRepo(db.handle.db),
      tokenService({ secret: 'z'.repeat(32), issuer: 't', accessTtlSec: 60, refreshTtlDays: 1 }),
    );

  it('a Google identity with the same verified email joins the existing account', async () => {
    const svc = service();
    const [me] = await db.handle.db
      .select({ id: s.users.id })
      .from(s.users)
      .where(s.users.email ? undefined : undefined)
      .limit(1);
    if (!me) throw new Error('fixture');
    const result = await svc.signInWithIdentity({
      provider: 'google',
      providerUserId: 'g-123',
      email: 'NEMANJA@example.com',
      emailVerified: true,
    });
    expect(result.created).toBe(false);
    expect(result.user.id).toBe(me.id);
    const again = await svc.signInWithIdentity({
      provider: 'google',
      providerUserId: 'g-123',
      email: 'nemanja@example.com',
      emailVerified: true,
    });
    expect(again.user.id).toBe(me.id);
    const me3 = await svc.me(me.id);
    expect(me3.identities.map((i) => i.provider).sort()).toEqual(['google', 'password']);
  });

  it('an unverified email never merges: colliding email → 409, fresh email → new account without password', async () => {
    const svc = service();
    await expect(
      svc.signInWithIdentity({
        provider: 'apple',
        providerUserId: 'a-1',
        email: 'nemanja@example.com',
        emailVerified: false,
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
    const fresh = await svc.signInWithIdentity({
      provider: 'apple',
      providerUserId: 'a-2',
      email: 'new@example.com',
      emailVerified: false,
    });
    expect(fresh.created).toBe(true);
    const [row] = await db.handle.db
      .select()
      .from(s.users)
      .where(s.users.email ? undefined : undefined);
    expect(row).toBeDefined();
    const created = await svc.me(fresh.user.id);
    expect(created.identities).toEqual([{ provider: 'apple', emailVerified: false }]);
    await expect(
      app
        .inject({
          method: 'POST',
          url: '/auth/login',
          payload: { email: 'new@example.com', password: 'whatever-password' },
        })
        .then((r) => r.statusCode),
    ).resolves.toBe(401);
  });
});

describe('rate limit on credential routes', () => {
  it('the 11th login attempt within a minute is rejected with 429 in the common shape', async () => {
    const limited = await buildApp({ logger: false, db: db.handle.db, openapi: false });
    try {
      let last = 0;
      for (let i = 0; i < 11; i += 1) {
        const res = await limited.inject({
          method: 'POST',
          url: '/auth/login',
          payload: { email: 'rl@example.com', password: 'wrong-password-here' },
          remoteAddress: '10.0.0.9',
        });
        last = res.statusCode;
        if (last === 429) {
          expect(res.json()).toMatchObject({ statusCode: 429, code: 'RATE_LIMITED' });
          expect(typeof res.json().requestId).toBe('string');
          break;
        }
      }
      expect(last).toBe(429);
    } finally {
      await limited.close();
    }
  });
});
