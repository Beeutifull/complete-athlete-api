import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createDb, type DbHandle } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';

export interface TestDb {
  handle: DbHandle;
  container: StartedPostgreSqlContainer;
  stop: () => Promise<void>;
}

/** A throwaway Postgres 18 with migrations applied. One per test file (≈ 3–5 s after the first pull). */
export async function startTestDb(): Promise<TestDb> {
  const container = await new PostgreSqlContainer('postgres:18-alpine').start();
  const handle = createDb(container.getConnectionUri(), { max: 3 });
  await runMigrations(handle.db);
  return {
    handle,
    container,
    stop: async () => {
      await handle.close();
      await container.stop();
    },
  };
}
