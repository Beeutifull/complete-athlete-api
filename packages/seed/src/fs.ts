/** Node-only: reads the seed directory. Kept apart from index.ts so the pure part stays portable. */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { SeedTexts } from './index.js';

export function readSeedDir(dir: string): SeedTexts {
  const read = (path: string) => ({ file: relative(dir, path), text: readFileSync(path, 'utf8') });
  const programsDir = join(dir, 'programs');
  const programs = readdirSync(programsDir)
    .filter((name) => name.endsWith('.yaml') || name.endsWith('.yml'))
    .sort()
    .map((name) => read(join(programsDir, name)));
  return {
    exercises: read(join(dir, 'exercises.yaml')),
    skills: read(join(dir, 'skills.yaml')),
    programs,
  };
}

/** `seed/` at the repository root, resolved from this file's location. */
export function defaultSeedDir(): string {
  return join(import.meta.dirname, '..', '..', '..', 'seed');
}
