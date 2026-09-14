import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema.js';

export interface DbHandle {
  db: Db;
  /** Closes the pool; call on shutdown. */
  close: () => Promise<void>;
}

export type Db = ReturnType<typeof drizzle<typeof schema>>;

/**
 * One pool per process. `casing: 'snake_case'` maps camelCase properties in schema.ts to
 * snake_case columns, so the schema reads like TypeScript and the database like SQL.
 */
export function createDb(
  url: string,
  options: { max?: number; onQuery?: (sql: string) => void } = {},
): DbHandle {
  const client = postgres(url, {
    max: options.max ?? 10,
    onnotice: () => undefined,
    connect_timeout: 10,
  });
  const onQuery = options.onQuery;
  const db = drizzle(client, {
    schema,
    casing: 'snake_case',
    // used by tests to count queries per request (COM-34 performance budget)
    ...(onQuery ? { logger: { logQuery: (query: string) => onQuery(query) } } : {}),
  });
  return { db, close: () => client.end({ timeout: 5 }) };
}
