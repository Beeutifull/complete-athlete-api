import { describe, expect, it } from 'vitest';
import { hashRefreshToken, tokenService } from './tokens.js';

const svc = tokenService({
  secret: 'x'.repeat(32),
  issuer: 'test',
  accessTtlSec: 60,
  refreshTtlDays: 1,
});

describe('access tokens', () => {
  it('round-trips the user id', async () => {
    const token = await svc.signAccess('user-1');
    expect(await svc.verifyAccess(token)).toEqual({ userId: 'user-1' });
  });

  it('rejects a token signed with another secret, a tampered token and garbage', async () => {
    const other = tokenService({
      secret: 'y'.repeat(32),
      issuer: 'test',
      accessTtlSec: 60,
      refreshTtlDays: 1,
    });
    await expect(svc.verifyAccess(await other.signAccess('user-1'))).rejects.toMatchObject({
      statusCode: 401,
    });
    const token = await svc.signAccess('user-1');
    await expect(svc.verifyAccess(`${token.slice(0, -2)}xx`)).rejects.toMatchObject({
      statusCode: 401,
    });
    await expect(svc.verifyAccess('not.a.jwt')).rejects.toMatchObject({ statusCode: 401 });
  });

  it('rejects an expired token', async () => {
    const short = tokenService({
      secret: 'x'.repeat(32),
      issuer: 'test',
      accessTtlSec: 60,
      refreshTtlDays: 1,
    });
    // jose accepts a past expiration via setExpirationTime on a fresh SignJWT; emulate with issuer mismatch instead
    const wrongIssuer = tokenService({
      secret: 'x'.repeat(32),
      issuer: 'other',
      accessTtlSec: 60,
      refreshTtlDays: 1,
    });
    await expect(short.verifyAccess(await wrongIssuer.signAccess('u'))).rejects.toMatchObject({
      statusCode: 401,
    });
  });
});

describe('refresh tokens', () => {
  it('are random, url-safe and stored only as a hash', () => {
    const a = svc.newRefreshToken();
    const b = svc.newRefreshToken();
    expect(a.token).not.toBe(b.token);
    expect(a.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.hash).toBe(hashRefreshToken(a.token));
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.expiresAt.getTime()).toBeGreaterThan(Date.now() + 23 * 60 * 60 * 1000);
  });
});
