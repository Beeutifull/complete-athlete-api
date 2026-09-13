import type { AclClass, Exercise, Pattern } from '@complete-athlete/domain';
import { and, asc, eq } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { exercises } from '../../db/schema.js';

/** `| undefined` on purpose: zod's optional output is explicit under exactOptionalPropertyTypes. */
export interface ExerciseFilter {
  pattern?: Pattern | undefined;
  aclClassification?: AclClass | undefined;
  available?: boolean | undefined;
  drill?: boolean | undefined;
  isolation?: boolean | undefined;
}

/**
 * Data access for the exercise library. The interface exists so the service and routes can
 * be tested with an in-memory implementation; the Drizzle one is covered by db.test.ts.
 */
export interface ExerciseRepo {
  list(filter: ExerciseFilter): Promise<Exercise[]>;
  findById(id: string): Promise<Exercise | undefined>;
}

export function drizzleExerciseRepo(db: Db): ExerciseRepo {
  return {
    async list(filter) {
      const where = [
        filter.pattern !== undefined ? eq(exercises.pattern, filter.pattern) : undefined,
        filter.aclClassification !== undefined
          ? eq(exercises.aclClassification, filter.aclClassification)
          : undefined,
        filter.available !== undefined ? eq(exercises.available, filter.available) : undefined,
        filter.drill !== undefined ? eq(exercises.drill, filter.drill) : undefined,
        filter.isolation !== undefined ? eq(exercises.isolation, filter.isolation) : undefined,
      ].filter((c) => c !== undefined);
      const rows = await db
        .select({ body: exercises.body })
        .from(exercises)
        .where(where.length > 0 ? and(...where) : undefined)
        .orderBy(asc(exercises.pattern), asc(exercises.id));
      return rows.map((r) => r.body);
    },
    async findById(id) {
      const [row] = await db
        .select({ body: exercises.body })
        .from(exercises)
        .where(eq(exercises.id, id))
        .limit(1);
      return row?.body;
    },
  };
}

/** In-memory repo for unit tests and for running without a database. */
export function memoryExerciseRepo(all: readonly Exercise[]): ExerciseRepo {
  return {
    async list(filter) {
      return all
        .filter(
          (e) =>
            (filter.pattern === undefined || e.pattern === filter.pattern) &&
            (filter.aclClassification === undefined ||
              e.aclClassification === filter.aclClassification) &&
            (filter.available === undefined || e.available === filter.available) &&
            (filter.drill === undefined || e.drill === filter.drill) &&
            (filter.isolation === undefined || e.isolation === filter.isolation),
        )
        .sort((a, b) => a.pattern.localeCompare(b.pattern) || a.id.localeCompare(b.id));
    },
    async findById(id) {
      return all.find((e) => e.id === id);
    },
  };
}
