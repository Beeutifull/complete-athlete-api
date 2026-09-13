import { hash, verify } from '@node-rs/argon2';

/**
 * argon2id with the OWASP (2024) minimum: 19 MiB memory, 2 iterations, 1 lane.
 * @node-rs/argon2 ships prebuilt binaries for linux-musl, so it runs in the alpine image.
 */
// algorithm defaults to argon2id in @node-rs/argon2 (its enum is a const enum, not importable under verbatimModuleSyntax)
const PARAMS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };

export function hashPassword(password: string): Promise<string> {
  return hash(password, PARAMS);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password, PARAMS);
  } catch {
    return false;
  }
}

/**
 * Verified against when the email is unknown, so a login attempt costs the same time whether
 * the account exists or not (no user enumeration by timing).
 */
export const DUMMY_HASH_PROMISE: Promise<string> = hashPassword('dummy-password-for-constant-time');
