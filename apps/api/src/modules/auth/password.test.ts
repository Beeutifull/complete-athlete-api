import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from './password.js';

describe('argon2id passwords', () => {
  it('hashes and verifies; rejects a wrong password and a malformed hash', async () => {
    const h = await hashPassword('correct horse battery staple');
    expect(h.startsWith('$argon2id$')).toBe(true);
    expect(h).toContain('m=19456,t=2,p=1');
    expect(await verifyPassword(h, 'correct horse battery staple')).toBe(true);
    expect(await verifyPassword(h, 'correct horse battery stapl')).toBe(false);
    expect(await verifyPassword('not-a-hash', 'x')).toBe(false);
  });

  it('never produces the same hash twice (random salt)', async () => {
    expect(await hashPassword('same')).not.toBe(await hashPassword('same'));
  });
});
