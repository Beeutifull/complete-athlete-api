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
  weightKg?: number | undefined;
  waistCm?: number | undefined;
  note?: string | undefined;
}

export interface BodyRepo {
  /** One row per athlete per day: a second entry for the same morning replaces the first. */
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
      const values = {
        athleteId: input.athleteId,
        measuredOn: input.measuredOn,
        weightKg: input.weightKg ?? null,
        waistCm: input.waistCm ?? null,
        note: input.note ?? null,
      };
      const [row] = await db
        .insert(bodyLogs)
        .values(values)
        .onConflictDoUpdate({
          target: [bodyLogs.athleteId, bodyLogs.measuredOn],
          // Document 14 §2.4: two entries on one day keep the last one.
          set: { weightKg: values.weightKg, waistCm: values.waistCm, note: values.note },
        })
        .returning(columns);
      if (!row) throw new Error('upsert body_logs returned nothing');
      return row;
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
