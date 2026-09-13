/**
 * `pnpm seed:load [dir]` — validate, then write the seed into the database.
 * The database arrives with COM-31; until then this command validates and stops,
 * so the entry point, flags and exit codes are already fixed for CI and Coolify.
 */
import { defaultSeedDir, readSeedDir } from '../fs.js';
import { checkSeed } from '../index.js';

const dir = process.argv[2] ?? defaultSeedDir();
const { seed, issues } = checkSeed(readSeedDir(dir));

if (issues.length > 0 || !seed) {
  console.error('seed:load refused: run `pnpm seed:validate` and fix the reported issues first');
  process.exit(1);
}

console.error(
  `seed:load: ${seed.exercises.length} exercises, ${seed.skills.length} ladders, ${seed.programs.length} program(s) validated; ` +
    'database writer is not implemented yet (COM-31: Postgres + Drizzle). Nothing was written.',
);
process.exit(2);
