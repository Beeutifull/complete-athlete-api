import { and, desc, eq, gte, lte } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { bodyLogs } from '../../db/schema.js';

export interface BodyLogRow {
  id: string;
  measuredOn: string;
  weightKg: number | null;
  waistCm: number | null;
  note: string | null;
}

export interface BodyLogInput {
  athleteId: string;
  measuredOn: string;
  /** Absent leaves the stored value alone; explicit null clears it. */
  weightKg?: number | null | undefined;
  waistCm?: number | null | undefined;
  note?: string | null | undefined;
}

export interface BodyRepo {
  /**
   * One row per athlete per day (document 14 §2.4: the last entry of a day wins). A field the
   * caller did not send is left alone: weighing yourself in the evening must not erase the waist
   * you measured that morning. Sending an explicit `null` is how a value is cleared.
   */
  upsert(input: BodyLogInput): Promise<BodyLogRow>;
  between(athleteId: string, from: string, to: string): Promise<BodyLogRow[]>;
}

const columns = {
  id: bodyLogs.id,
  measuredOn: bodyLogs.measuredOn,
  weightKg: bodyLogs.weightKg,
  waistCm: bodyLogs.waistCm,
  note: bodyLogs.note,
};

export function drizzleBodyRepo(db: Db): BodyRepo {
  return {
    async upsert(input) {
      const patch = {
        ...(input.weightKg !== undefined ? { weightKg: input.weightKg } : {}),
        ...(input.waistCm !== undefined ? { waistCm: input.waistCm } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
      };
      // Update first. An upsert cannot express "leave the other field alone": Postgres checks the
      // constraints of the proposed row before it notices the conflict, so an insert that carries
      // only the field being cleared fails on `one_measurement` even though the day is fine.
      const [updated] = await db
        .update(bodyLogs)
        .set(patch)
        .where(
          and(eq(bodyLogs.athleteId, input.athleteId), eq(bodyLogs.measuredOn, input.measuredOn)),
        )
        .returning(columns);
      if (updated) return updated;

      const [inserted] = await db
        .insert(bodyLogs)
        .values({
          athleteId: input.athleteId,
          measuredOn: input.measuredOn,
          weightKg: input.weightKg ?? null,
          waistCm: input.waistCm ?? null,
          note: input.note ?? null,
        })
        // Two devices logging the same morning at once: the later one updates what the first wrote.
        .onConflictDoUpdate({
          target: [bodyLogs.athleteId, bodyLogs.measuredOn],
          set: patch,
        })
        .returning(columns);
      if (!inserted) throw new Error('upsert body_logs returned nothing');
      return inserted;
    },
    async between(athleteId, from, to) {
      return db
        .select(columns)
        .from(bodyLogs)
        .where(
          and(
            eq(bodyLogs.athleteId, athleteId),
            gte(bodyLogs.measuredOn, from),
            lte(bodyLogs.measuredOn, to),
          ),
        )
        .orderBy(desc(bodyLogs.measuredOn));
    },
  };
}
