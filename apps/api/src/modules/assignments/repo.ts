import type { ParameterValues } from '@complete-athlete/domain';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { programAssignments } from '../../db/schema.js';

export interface AssignmentRow {
  id: string;
  athleteId: string;
  templateId: string;
  templateVersion: string;
  startDate: string;
  currentWeekIndex: number;
  status: string;
  parameterValues: ParameterValues;
  dayMapping: Record<string, string>;
  state: Record<string, unknown>;
  stateVersion: number;
  createdAt: Date;
  /** Bumped by every state write; `saveState` compares against it (COM-55). */
  stateRevision: number;
}

export interface AssignmentRepo {
  insert(row: {
    athleteId: string;
    templateId: string;
    templateVersion: string;
    startDate: string;
    parameterValues: ParameterValues;
    dayMapping: Record<string, string>;
  }): Promise<AssignmentRow>;
  active(athleteId: string): Promise<AssignmentRow | undefined>;
  findById(id: string): Promise<AssignmentRow | undefined>;
  setCurrentWeek(id: string, week: number): Promise<void>;
  /**
   * Compare-and-set on `stateRevision` (COM-55). Two requests that read the same state and both
   * write it — a pain report and a finish landing in the same second — used to silently overwrite
   * each other, and the one that lost could be the pain flag. Returns the new revision, or null
   * when somebody else wrote first; the caller decides whether that is a retry or a 409.
   */
  saveState(
    id: string,
    state: unknown,
    stateVersion: number,
    expectedRevision: number,
  ): Promise<number | null>;
  setParameterValues(id: string, values: ParameterValues): Promise<void>;
  /** Closes a plan whose last week has passed, so the next one can be assigned (COM-61). */
  complete(id: string): Promise<void>;
}

const columns = {
  id: programAssignments.id,
  athleteId: programAssignments.athleteId,
  templateId: programAssignments.templateId,
  templateVersion: programAssignments.templateVersion,
  startDate: programAssignments.startDate,
  currentWeekIndex: programAssignments.currentWeekIndex,
  status: programAssignments.status,
  parameterValues: programAssignments.parameterValues,
  dayMapping: programAssignments.dayMapping,
  state: programAssignments.state,
  stateVersion: programAssignments.stateVersion,
  createdAt: programAssignments.createdAt,
  /** The compare-and-set key for `saveState`. */
  stateRevision: programAssignments.stateRevision,
};

export function drizzleAssignmentRepo(db: Db): AssignmentRepo {
  return {
    async insert(row) {
      const [inserted] = await db
        .insert(programAssignments)
        .values({ ...row, status: 'ACTIVE' })
        .returning(columns);
      if (!inserted) throw new Error('insert program_assignments returned nothing');
      return inserted;
    },
    async active(athleteId) {
      const [row] = await db
        .select(columns)
        .from(programAssignments)
        .where(
          and(eq(programAssignments.athleteId, athleteId), eq(programAssignments.status, 'ACTIVE')),
        )
        .limit(1);
      return row;
    },
    async findById(id) {
      const [row] = await db
        .select(columns)
        .from(programAssignments)
        .where(eq(programAssignments.id, id))
        .limit(1);
      return row;
    },
    async saveState(id, state, stateVersion, expectedRevision) {
      const written = await db
        .update(programAssignments)
        .set({
          state: state as Record<string, unknown>,
          stateVersion,
          stateRevision: expectedRevision + 1,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(programAssignments.id, id),
            eq(programAssignments.stateRevision, expectedRevision),
          ),
        )
        .returning({ stateRevision: programAssignments.stateRevision });
      return written[0]?.stateRevision ?? null;
    },
    async setParameterValues(id, values) {
      await db
        .update(programAssignments)
        .set({ parameterValues: values, updatedAt: new Date() })
        .where(eq(programAssignments.id, id));
    },
    async complete(id) {
      await db
        .update(programAssignments)
        .set({ status: 'COMPLETED', updatedAt: new Date() })
        .where(eq(programAssignments.id, id));
    },
    async setCurrentWeek(id, week) {
      await db
        .update(programAssignments)
        .set({ currentWeekIndex: week, updatedAt: new Date() })
        .where(eq(programAssignments.id, id));
    },
  };
}
