/**
 * COM-62: promena lozinke, zaboravljena lozinka, brisanje naloga. Na pravom Postgresu; mejl ide u
 * memorijski transport da bi test mogao da pročita token koji je link nosio.
 */
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../app.js';
import * as s from '../../db/schema.js';
import { memoryMailer } from '../../lib/mailer.js';
import { startTestDb, type TestDb } from '../../test/db.js';

let db: TestDb;
let app: FastifyInstance;
const mailer = memoryMailer();

beforeAll(async () => {
  db = await startTestDb();
  app = await buildApp({
    logger: false,
    db: db.handle.db,
    openapi: false,
    rateLimitMax: 1000,
    mailer,
    resetUrl: 'completeathlete://reset-password',
  });
});
afterAll(async () => {
  await app.close();
  await db.stop();
});

const register = async (email: string, password: string) => {
  const res = await app.inject({
    method: 'POST',
    url: '/auth/register',
    payload: { email, password },
  });
  expect(res.statusCode).toBe(201);
  return res.json() as { accessToken: string; refreshToken: string };
};
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const tokenFromLastMail = () => {
  const last = mailer.sent.at(-1);
  if (!last) throw new Error('nijedan mejl nije poslat');
  const match = last.text.match(/token=([A-Za-z0-9_-]+)/);
  if (!match?.[1]) throw new Error('mejl ne nosi token');
  return match[1];
};

describe('promena lozinke (COM-62)', () => {
  it('nova lozinka odjavljuje ostale sesije i vraća nov par za ovaj uređaj', async () => {
    const first = await register('change@example.com', 'stara-lozinka-1234');
    // druga sesija, kao drugi telefon
    const second = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'change@example.com', password: 'stara-lozinka-1234' },
    });
    const secondRefresh = second.json().refreshToken as string;

    const changed = await app.inject({
      method: 'POST',
      url: '/auth/password',
      headers: bearer(first.accessToken),
      payload: { currentPassword: 'stara-lozinka-1234', newPassword: 'nova-lozinka-5678' },
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.json().tokenType).toBe('Bearer');

    // drugi telefon više ne može da obnovi sesiju
    const refreshOld = await app.inject({
      method: 'POST',
      url: '/auth/refresh',
      payload: { refreshToken: secondRefresh },
    });
    expect(refreshOld.statusCode).toBe(401);
    // a ovaj uređaj može, sa novim parom
    const refreshNew = await app.inject({
      method: 'POST',
      url: '/auth/refresh',
      payload: { refreshToken: changed.json().refreshToken },
    });
    expect(refreshNew.statusCode).toBe(200);

    // stara lozinka ne prolazi, nova prolazi
    const oldLogin = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'change@example.com', password: 'stara-lozinka-1234' },
    });
    expect(oldLogin.statusCode).toBe(401);
    const newLogin = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'change@example.com', password: 'nova-lozinka-5678' },
    });
    expect(newLogin.statusCode).toBe(200);
  });

  it('pogrešna trenutna lozinka je 401 i ništa se ne menja', async () => {
    const me = await register('wrong-current@example.com', 'prava-lozinka-1234');
    const res = await app.inject({
      method: 'POST',
      url: '/auth/password',
      headers: bearer(me.accessToken),
      payload: { currentPassword: 'nije-ova-lozinka', newPassword: 'nova-lozinka-5678' },
    });
    expect(res.statusCode).toBe(401);
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'wrong-current@example.com', password: 'prava-lozinka-1234' },
    });
    expect(login.statusCode).toBe(200);
  });
});

describe('zaboravljena lozinka (COM-62)', () => {
  it('isti odgovor za nepostojeći email, i bez mejla', async () => {
    const before = mailer.sent.length;
    const res = await app.inject({
      method: 'POST',
      url: '/auth/forgot',
      payload: { email: 'niko@example.com' },
    });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ accepted: true });
    expect(mailer.sent.length).toBe(before);
  });

  it('link iz mejla postavlja novu lozinku i odjavljuje sve sesije', async () => {
    const me = await register('forgot@example.com', 'zaboravljena-1234');
    const res = await app.inject({
      method: 'POST',
      url: '/auth/forgot',
      payload: { email: 'Forgot@Example.com' },
    });
    expect(res.statusCode).toBe(202);
    const token = tokenFromLastMail();
    expect(mailer.sent.at(-1)?.to).toBe('forgot@example.com');
    // u bazi stoji samo hash, ne token
    const [row] = await db.handle.db.select().from(s.passwordResets);
    expect(row?.tokenHash).not.toBe(token);
    expect(row?.tokenHash).toHaveLength(64);

    const reset = await app.inject({
      method: 'POST',
      url: '/auth/reset',
      payload: { token, newPassword: 'posle-reseta-5678' },
    });
    expect(reset.statusCode).toBe(204);

    // stara sesija je ugašena
    const refresh = await app.inject({
      method: 'POST',
      url: '/auth/refresh',
      payload: { refreshToken: me.refreshToken },
    });
    expect(refresh.statusCode).toBe(401);
    // nova lozinka radi
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'forgot@example.com', password: 'posle-reseta-5678' },
    });
    expect(login.statusCode).toBe(200);
  });

  it('isti link drugi put ne prolazi, ni izmišljen token', async () => {
    const token = tokenFromLastMail();
    const again = await app.inject({
      method: 'POST',
      url: '/auth/reset',
      payload: { token, newPassword: 'jos-jedna-lozinka-1' },
    });
    expect(again.statusCode).toBe(401);
    const fake = await app.inject({
      method: 'POST',
      url: '/auth/reset',
      payload: { token: 'x'.repeat(43), newPassword: 'jos-jedna-lozinka-1' },
    });
    expect(fake.statusCode).toBe(401);
    // ista poruka u oba slučaja: ni replay ne sme da sazna da je token nekad postojao
    expect(again.json().message).toBe(fake.json().message);
  });

  it('istekao link ne prolazi', async () => {
    await register('expired@example.com', 'istekla-lozinka-12');
    await app.inject({
      method: 'POST',
      url: '/auth/forgot',
      payload: { email: 'expired@example.com' },
    });
    const token = tokenFromLastMail();
    // pomeri rok u prošlost direktno u bazi
    await db.handle.db.update(s.passwordResets).set({ expiresAt: new Date(Date.now() - 1000) });
    const res = await app.inject({
      method: 'POST',
      url: '/auth/reset',
      payload: { token, newPassword: 'nova-posle-isteka-1' },
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('brisanje naloga (COM-62)', () => {
  it('traži lozinku ponovo, pa briše nalog i sve što mu pripada', async () => {
    const me = await register('delete@example.com', 'brisanje-lozinka-1');
    const athlete = await app.inject({
      method: 'POST',
      url: '/athletes',
      headers: bearer(me.accessToken),
      payload: { displayName: 'Za brisanje', timezone: 'Europe/Belgrade' },
    });
    expect(athlete.statusCode).toBe(201);

    const wrong = await app.inject({
      method: 'DELETE',
      url: '/auth/me',
      headers: bearer(me.accessToken),
      payload: { password: 'nije-ta-lozinka' },
    });
    expect(wrong.statusCode).toBe(401);

    const gone = await app.inject({
      method: 'DELETE',
      url: '/auth/me',
      headers: bearer(me.accessToken),
      payload: { password: 'brisanje-lozinka-1' },
    });
    expect(gone.statusCode).toBe(204);

    // korisnik, atleta i sesije su nestali kroz strane ključeve
    const users = await db.handle.db.select().from(s.users);
    expect(users.some((u) => u.email === 'delete@example.com')).toBe(false);
    const athletes = await db.handle.db.select().from(s.athletes);
    expect(athletes.some((a) => a.id === athlete.json().id)).toBe(false);
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'delete@example.com', password: 'brisanje-lozinka-1' },
    });
    expect(login.statusCode).toBe(401);
  });
});
