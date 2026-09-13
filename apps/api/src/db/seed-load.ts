import { createHash } from 'node:crypto';
import type { Seed } from '@complete-athlete/seed';
import { eq, inArray, notInArray, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { exercises, programTemplates, skillLadders } from './schema.js';

export interface LoadReport {
  exercises: { inserted: number; updated: number; unchanged: number; deleted: number };
  skillLadders: { inserted: number; updated: number; unchanged: number };
  programTemplates: { inserted: number; unchanged: number };
}

const hashOf = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/**
 * Writes validated seed content into the database in one transaction (ADR 0010, ADR 0011).
 * - exercises and skill ladders: upsert by id, skipped when the hash is unchanged
 * - program templates: (id, version) is immutable once published; same version with different
 *   content is refused (document 15 §7: bump the version instead)
 * - exercises removed from the seed are deleted only when nothing references them
 */
export async function loadSeed(db: Db, seed: Seed): Promise<LoadReport> {
  return db.transaction(async (tx) => {
    const report: LoadReport = {
      exercises: { inserted: 0, updated: 0, unchanged: 0, deleted: 0 },
      skillLadders: { inserted: 0, updated: 0, unchanged: 0 },
      programTemplates: { inserted: 0, unchanged: 0 },
    };

    // ---- exercises
    const existing = new Map(
      (await tx.select({ id: exercises.id, seedHash: exercises.seedHash }).from(exercises)).map(
        (r) => [r.id, r.seedHash],
      ),
    );
    for (const exercise of seed.exercises) {
      const seedHash = hashOf(exercise);
      const current = existing.get(exercise.id);
      if (current === seedHash) {
        report.exercises.unchanged += 1;
        continue;
      }
      const row = {
        id: exercise.id,
        pattern: exercise.pattern,
        aclClassification: exercise.aclClassification,
        available: exercise.available,
        drill: exercise.drill,
        isolation: exercise.isolation,
        body: exercise,
        seedHash,
        updatedAt: new Date(),
      };
      await tx.insert(exercises).values(row).onConflictDoUpdate({ target: exercises.id, set: row });
      if (current === undefined) report.exercises.inserted += 1;
      else report.exercises.updated += 1;
    }
    const seedIds = seed.exercises.map((e) => e.id);
    const orphans = (
      await tx.select({ id: exercises.id }).from(exercises).where(notInArray(exercises.id, seedIds))
    ).map((r) => r.id);
    if (orphans.length > 0) {
      const referenced = await tx.execute<{ id: string }>(sql`
        select distinct e.id from ${exercises} e
        where e.id in ${orphans}
          and (exists (select 1 from exercise_sets s where s.exercise_id = e.id or s.planned_exercise_id = e.id)
            or exists (select 1 from cardio_logs c where c.exercise_id = e.id)
            or exists (select 1 from pain_reports p where p.exercise_id = e.id))
      `);
      if (referenced.length > 0) {
        throw new Error(
          `seed removes exercises that training history references: ${referenced.map((r) => r.id).join(', ')}`,
        );
      }
      await tx.delete(exercises).where(inArray(exercises.id, orphans));
      report.exercises.deleted = orphans.length;
    }

    // ---- skill ladders
    const ladders = new Map(
      (
        await tx
          .select({ skillId: skillLadders.skillId, seedHash: skillLadders.seedHash })
          .from(skillLadders)
      ).map((r) => [r.skillId, r.seedHash]),
    );
    for (const ladder of seed.skills) {
      const seedHash = hashOf(ladder);
      const current = ladders.get(ladder.skillId);
      if (current === seedHash) {
        report.skillLadders.unchanged += 1;
        continue;
      }
      const row = { skillId: ladder.skillId, body: ladder, seedHash, updatedAt: new Date() };
      await tx
        .insert(skillLadders)
        .values(row)
        .onConflictDoUpdate({ target: skillLadders.skillId, set: row });
      if (current === undefined) report.skillLadders.inserted += 1;
      else report.skillLadders.updated += 1;
    }

    // ---- program templates: immutable per (id, version)
    for (const template of seed.programs) {
      const seedHash = hashOf(template);
      const [current] = await tx
        .select({ seedHash: programTemplates.seedHash })
        .from(programTemplates)
        .where(
          sql`${programTemplates.id} = ${template.meta.id} and ${programTemplates.version} = ${template.meta.version}`,
        );
      if (current === undefined) {
        await tx.insert(programTemplates).values({
          id: template.meta.id,
          version: template.meta.version,
          formatVersion: template.meta.formatVersion,
          body: template,
          seedHash,
        });
        report.programTemplates.inserted += 1;
      } else if (current.seedHash === seedHash) {
        report.programTemplates.unchanged += 1;
      } else {
        throw new Error(
          `program template ${template.meta.id}@${template.meta.version} is already published with different content; bump meta.version (document 15 §7)`,
        );
      }
    }

    return report;
  });
}

/** Convenience for tests and CLIs: how many rows of content the database holds. */
export async function contentCounts(
  db: Db,
): Promise<{ exercises: number; skillLadders: number; programTemplates: number }> {
  const [e] = await db.select({ n: sql<number>`count(*)::int` }).from(exercises);
  const [s] = await db.select({ n: sql<number>`count(*)::int` }).from(skillLadders);
  const [p] = await db.select({ n: sql<number>`count(*)::int` }).from(programTemplates);
  return { exercises: e?.n ?? 0, skillLadders: s?.n ?? 0, programTemplates: p?.n ?? 0 };
}

export { eq };
