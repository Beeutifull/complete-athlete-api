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
  saveState(id: string, state: unknown, stateVersion: number): Promise<void>;
  setParameterValues(id: string, values: ParameterValues): Promise<void>;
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
    async saveState(id, state, stateVersion) {
      await db
        .update(programAssignments)
        .set({ state: state as Record<string, unknown>, stateVersion, updatedAt: new Date() })
        .where(eq(programAssignments.id, id));
    },
    async setParameterValues(id, values) {
      await db
        .update(programAssignments)
        .set({ parameterValues: values, updatedAt: new Date() })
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
