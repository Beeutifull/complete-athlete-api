/**
 * `pnpm seed:load [dir]` — validate the seed files, run pending migrations, write content.
 * Explicit command, never implicit on start (ADR 0010). In the image: `node dist/cli/seed-load.js`.
 * The seed directory defaults to ./seed relative to the working directory (repo root or /app).
 */
import { join } from 'node:path';
import { checkSeed } from '@complete-athlete/seed';
import { readSeedDir } from '@complete-athlete/seed/fs';
import { loadConfig } from '../config.js';
import { createDb } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { loadSeed } from '../db/seed-load.js';

const dir = process.argv[2] ?? process.env.SEED_DIR ?? join(process.cwd(), 'seed');
const { seed, issues } = checkSeed(readSeedDir(dir));
if (issues.length > 0 || !seed) {
  console.error('seed:load refused: run `pnpm seed:validate` and fix the reported issues first');
  for (const issue of issues) console.error(`  ${issue.file}:${issue.path}  ${issue.message}`);
  process.exit(1);
}

const config = loadConfig();
if (!config.DATABASE_URL) {
  console.error('seed:load needs DATABASE_URL');
  process.exit(1);
}

const handle = createDb(config.DATABASE_URL, { max: 2 });
try {
  await runMigrations(handle.db);
  const report = await loadSeed(handle.db, seed);
  console.log(JSON.stringify({ seedDir: dir, ...report }));
} catch (error) {
  console.error(`seed:load failed: ${(error as Error).message}`);
  process.exitCode = 1;
} finally {
  await handle.close();
}
