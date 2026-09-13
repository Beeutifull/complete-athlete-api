import { defineConfig } from 'drizzle-kit';

/** `drizzle-kit generate` diffs src/db/schema.ts against drizzle/meta and writes SQL into drizzle/. */
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
  casing: 'snake_case',
  strict: true,
  verbose: true,
});
