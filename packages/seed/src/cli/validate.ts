/**
 * `pnpm seed:validate [dir]` — parse and validate every seed file; exit 1 on any issue.
 * Runs in CI so a broken plan never reaches a database (ADR 0010).
 */
import { defaultSeedDir, readSeedDir } from '../fs.js';
import { checkSeed } from '../index.js';

const dir = process.argv[2] ?? defaultSeedDir();
const texts = readSeedDir(dir);
const { seed, issues } = checkSeed(texts);

if (issues.length > 0) {
  console.error(`seed: ${issues.length} issue(s) in ${dir}`);
  for (const issue of issues) {
    console.error(`  ${issue.file}${issue.path ? `:${issue.path}` : ''}  ${issue.message}`);
  }
  process.exit(1);
}

if (seed) {
  const programs = seed.programs.map((p) => `${p.meta.id}@${p.meta.version}`).join(', ');
  console.log(
    `seed OK: ${seed.exercises.length} exercises, ${seed.skills.length} skill ladders, programs: ${programs}`,
  );
}
