import { eq, inArray } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import {
  assessments,
  athletes,
  bodyLogs,
  cardioLogs,
  exerciseSets,
  painReports,
  programAssignments,
  workouts,
} from '../../db/schema.js';

/** Everything the athlete owns, table by table, as the rows are stored (COM-65). */
export interface ExportRepo {
  everything(athleteId: string): Promise<{
    athlete: Record<string, unknown> | undefined;
    assessments: Record<string, unknown>[];
    assignments: Record<string, unknown>[];
    workouts: Record<string, unknown>[];
    sets: Record<string, unknown>[];
    cardio: Record<string, unknown>[];
    pain: Record<string, unknown>[];
    body: Record<string, unknown>[];
  }>;
}

export function drizzleExportRepo(db: Db): ExportRepo {
  return {
    async everything(athleteId) {
      const [athlete] = await db.select().from(athletes).where(eq(athletes.id, athleteId));
      const [assessmentRows, assignmentRows, workoutRows, cardioRows, painRows, bodyRows] =
        await Promise.all([
          db.select().from(assessments).where(eq(assessments.athleteId, athleteId)),
          db.select().from(programAssignments).where(eq(programAssignments.athleteId, athleteId)),
          db.select().from(workouts).where(eq(workouts.athleteId, athleteId)),
          db.select().from(cardioLogs).where(eq(cardioLogs.athleteId, athleteId)),
          db.select().from(painReports).where(eq(painReports.athleteId, athleteId)),
          db.select().from(bodyLogs).where(eq(bodyLogs.athleteId, athleteId)),
        ]);
      // Sets hang off workouts, not the athlete; one query over every workout id.
      const workoutIds = workoutRows.map((w) => w.id);
      const setRows =
        workoutIds.length > 0
          ? await db.select().from(exerciseSets).where(inArray(exerciseSets.workoutId, workoutIds))
          : [];
      return {
        athlete,
        assessments: assessmentRows,
        assignments: assignmentRows,
        workouts: workoutRows,
        sets: setRows,
        cardio: cardioRows,
        pain: painRows,
        body: bodyRows,
      };
    },
  };
}
