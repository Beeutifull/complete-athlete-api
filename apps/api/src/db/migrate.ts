import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import type { Db } from './client.js';

/** `apps/api/drizzle` in the repo, `/app/drizzle` in the image (same relative position to dist/). */
export function migrationsFolder(): string {
  return join(import.meta.dirname, '..', '..', 'drizzle');
}

/**
 * Applies pending SQL migrations (ADR 0010). Runs before the server listens; a failure
 * must stop the process so Coolify keeps the previous container serving.
 */
export async function runMigrations(db: Db): Promise<void> {
  await migrate(db, { migrationsFolder: migrationsFolder() });
}

export interface DatabaseStatus {
  database: 'ok' | 'error';
  migrations?: { applied: number; lastAppliedAt: string | null };
  error?: string;
}

/** Cheap liveness probe for /health: one round trip plus the migration ledger. */
export async function databaseStatus(db: Db, timeoutMs = 2000): Promise<DatabaseStatus> {
  const timeout = new Promise<never>((_, reject) =>
    setTimeout(
      () => reject(new Error(`database did not answer within ${timeoutMs} ms`)),
      timeoutMs,
    ),
  );
  try {
    const rows = await Promise.race([
      db.execute<{ applied: number; last: string | null }>(sql`
        select count(*)::int as applied, max(created_at) as last
        from drizzle.__drizzle_migrations
      `),
      timeout,
    ]);
    const row = rows[0];
    const last =
      row?.last === null || row?.last === undefined
        ? null
        : new Date(Number(row.last)).toISOString();
    return { database: 'ok', migrations: { applied: row?.applied ?? 0, lastAppliedAt: last } };
  } catch (error) {
    return { database: 'error', error: (error as Error).message };
  }
}
