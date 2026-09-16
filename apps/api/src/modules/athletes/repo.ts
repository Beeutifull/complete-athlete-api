import type { AthleteProfile } from '@complete-athlete/domain';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { athletes } from '../../db/schema.js';

export interface AthleteRow {
  id: string;
  userId: string;
  displayName: string;
  sex: string | null;
  birthDate: string | null;
  heightCm: number | null;
  timezone: string;
  trainingStatus: string | null;
  profile: AthleteProfile;
  /** Pain, red flags and skill levels — what outlives the plan (COM-67). Shape: `CarryState`. */
  state: Record<string, unknown>;
  /** Bumped by every state write; what a compare-and-set compares against (COM-67). */
  stateRevision: number;
  createdAt: Date;
  /** Bumped on every profile change; the gate pass re-runs when it moves (document 08 §4). */
  updatedAt: Date;
}

export interface NewAthlete {
  userId: string;
  displayName: string;
  sex?: string | undefined;
  birthDate?: string | undefined;
  heightCm?: number | undefined;
  timezone: string;
  profile: AthleteProfile;
}

export interface AthletePatch {
  displayName?: string | undefined;
  sex?: string | null | undefined;
  birthDate?: string | null | undefined;
  heightCm?: number | null | undefined;
  timezone?: string | undefined;
  profile?: AthleteProfile | undefined;
}

export interface AthleteRepo {
  findById(id: string): Promise<AthleteRow | undefined>;
  listByUser(userId: string): Promise<AthleteRow[]>;
  insert(row: NewAthlete): Promise<AthleteRow>;
  setTrainingStatus(id: string, status: string): Promise<void>;
  update(id: string, patch: AthletePatch): Promise<AthleteRow>;
  /**
   * Compare-and-set on `state_revision` (COM-67), the same contract `program_assignments` has:
   * returns the new revision, or null when somebody else wrote first. A pain report and the daily
   * pass can reach for the same joint in the same second, and the report is the one that matters.
   */
  saveState(
    id: string,
    state: Record<string, unknown>,
    expectedRevision: number,
  ): Promise<number | null>;
}

const columns = {
  id: athletes.id,
  userId: athletes.userId,
  displayName: athletes.displayName,
  sex: athletes.sex,
  birthDate: athletes.birthDate,
  heightCm: athletes.heightCm,
  timezone: athletes.timezone,
  trainingStatus: athletes.trainingStatus,
  profile: athletes.profile,
  state: athletes.state,
  stateRevision: athletes.stateRevision,
  createdAt: athletes.createdAt,
  updatedAt: athletes.updatedAt,
};

export function drizzleAthleteRepo(db: Db): AthleteRepo {
  return {
    async findById(id) {
      const [row] = await db.select(columns).from(athletes).where(eq(athletes.id, id)).limit(1);
      return row as AthleteRow | undefined;
    },
    async listByUser(userId) {
      return (await db
        .select(columns)
        .from(athletes)
        .where(eq(athletes.userId, userId))
        .orderBy(athletes.createdAt)) as AthleteRow[];
    },
    async insert(row) {
      const [inserted] = await db
        .insert(athletes)
        .values({
          userId: row.userId,
          displayName: row.displayName,
          sex: row.sex ?? null,
          birthDate: row.birthDate ?? null,
          heightCm: row.heightCm ?? null,
          timezone: row.timezone,
          profile: row.profile,
        })
        .returning(columns);
      if (!inserted) throw new Error('insert athletes returned nothing');
      return inserted as AthleteRow;
    },
    async update(id, patch) {
      const [row] = await db
        .update(athletes)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(athletes.id, id))
        .returning(columns);
      if (!row) throw new Error('update athletes returned nothing');
      return row as AthleteRow;
    },
    async saveState(id, state, expectedRevision) {
      const written = await db
        .update(athletes)
        .set({ state, stateRevision: expectedRevision + 1 })
        .where(and(eq(athletes.id, id), eq(athletes.stateRevision, expectedRevision)))
        .returning({ stateRevision: athletes.stateRevision });
      return written[0]?.stateRevision ?? null;
    },
    async setTrainingStatus(id, status) {
      await db
        .update(athletes)
        .set({ trainingStatus: status, updatedAt: new Date() })
        .where(eq(athletes.id, id));
    },
  };
}
