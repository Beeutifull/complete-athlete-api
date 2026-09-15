import {
  type Exercise,
  indexExercises,
  type ProgramTemplate,
  type SkillLadder,
} from '@complete-athlete/domain';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { exercises, programTemplates, skillLadders } from '../db/schema.js';
import { NotFoundError } from './errors.js';

/**
 * Seed content changes only through `seed:load`, so the exercise index and program templates are
 * cached in the process for a few minutes instead of being read on every request.
 */
export function contentCache(db: Db, ttlMs = 5 * 60 * 1000) {
  let exerciseIndex: { at: number; value: ReadonlyMap<string, Exercise> } | undefined;
  let skillIndex: { at: number; value: ReadonlyMap<string, SkillLadder> } | undefined;
  const templates = new Map<string, { at: number; value: ProgramTemplate }>();
  const fresh = (at: number) => Date.now() - at < ttlMs;

  return {
    async exercises(): Promise<ReadonlyMap<string, Exercise>> {
      if (exerciseIndex && fresh(exerciseIndex.at)) return exerciseIndex.value;
      const rows = await db.select({ body: exercises.body }).from(exercises);
      exerciseIndex = { at: Date.now(), value: indexExercises(rows.map((r) => r.body)) };
      return exerciseIndex.value;
    },
    /** Skill ladders by `skillId` (document 11); Rule E reads the levels from here. */
    async skills(): Promise<ReadonlyMap<string, SkillLadder>> {
      if (skillIndex && fresh(skillIndex.at)) return skillIndex.value;
      const rows = await db.select({ body: skillLadders.body }).from(skillLadders);
      const map = new Map<string, SkillLadder>();
      for (const row of rows) map.set(row.body.skillId, row.body);
      skillIndex = { at: Date.now(), value: map };
      return skillIndex.value;
    },
    async template(id: string, version: string): Promise<ProgramTemplate> {
      const key = `${id}@${version}`;
      const hit = templates.get(key);
      if (hit && fresh(hit.at)) return hit.value;
      const [row] = await db
        .select({ body: programTemplates.body })
        .from(programTemplates)
        .where(and(eq(programTemplates.id, id), eq(programTemplates.version, version)))
        .limit(1);
      if (!row) throw new NotFoundError('program template', key);
      templates.set(key, { at: Date.now(), value: row.body });
      return row.body;
    },
    /** Latest published version of a template id (semver order), for assignments without an explicit version. */
    async latestVersion(id: string): Promise<string> {
      const rows = await db
        .select({ version: programTemplates.version })
        .from(programTemplates)
        .where(eq(programTemplates.id, id));
      if (rows.length === 0) throw new NotFoundError('program template', id);
      return rows
        .map((r) => r.version)
        .sort(compareSemver)
        .at(-1) as string;
    },
    invalidate() {
      exerciseIndex = undefined;
      skillIndex = undefined;
      templates.clear();
    },
  };
}
export type ContentCache = ReturnType<typeof contentCache>;

function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
