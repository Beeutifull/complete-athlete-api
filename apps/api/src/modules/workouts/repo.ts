import type { ResolvedSession } from '@complete-athlete/domain';
import { and, eq, gte, lte } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { exerciseSets, workouts } from '../../db/schema.js';

export interface WorkoutRow {
  id: string;
  athleteId: string;
  assignmentId: string;
  sessionId: string;
  blockId: string;
  weekIndex: number;
  phase: string;
  plannedOn: string;
  status: string;
  startedAt: Date | null;
  finishedAt: Date | null;
}

export interface WorkoutRepo {
  /** Workouts of an assignment planned inside [from, to] (calendar dates). */
  inRange(assignmentId: string, from: string, to: string): Promise<WorkoutRow[]>;
  /** Creates the workout and one exercise_sets row per planned set, in one transaction. */
  createPlanned(input: {
    athleteId: string;
    assignmentId: string;
    session: ResolvedSession;
  }): Promise<{ workout: WorkoutRow; plannedSets: number }>;
  countSets(workoutId: string): Promise<number>;
}

const columns = {
  id: workouts.id,
  athleteId: workouts.athleteId,
  assignmentId: workouts.assignmentId,
  sessionId: workouts.sessionId,
  blockId: workouts.blockId,
  weekIndex: workouts.weekIndex,
  phase: workouts.phase,
  plannedOn: workouts.plannedOn,
  status: workouts.status,
  startedAt: workouts.startedAt,
  finishedAt: workouts.finishedAt,
};

export function drizzleWorkoutRepo(db: Db): WorkoutRepo {
  return {
    async inRange(assignmentId, from, to) {
      return db
        .select(columns)
        .from(workouts)
        .where(
          and(
            eq(workouts.assignmentId, assignmentId),
            gte(workouts.plannedOn, from),
            lte(workouts.plannedOn, to),
          ),
        )
        .orderBy(workouts.plannedOn);
    },
    async createPlanned({ athleteId, assignmentId, session }) {
      return db.transaction(async (tx) => {
        const [workout] = await tx
          .insert(workouts)
          .values({
            athleteId,
            assignmentId,
            sessionId: session.template.session,
            blockId: session.template.block,
            weekIndex: session.template.week,
            phase: session.phase,
            plannedOn: session.date,
            status: 'PLANNED',
          })
          .returning(columns);
        if (!workout) throw new Error('insert workouts returned nothing');
        const rows = plannedSetRows(workout.id, session);
        if (rows.length > 0) await tx.insert(exerciseSets).values(rows);
        return { workout, plannedSets: rows.length };
      });
    },
    async countSets(workoutId) {
      const rows = await db
        .select({ id: exerciseSets.id })
        .from(exerciseSets)
        .where(eq(exerciseSets.workoutId, workoutId));
      return rows.length;
    },
  };
}

/**
 * One exercise_sets row per planned set for every non-aerobic slot (warmup and cooldown
 * included: they are logged, document 10 §1). Zone 2 slots become cardio_logs when performed.
 */
export function plannedSetRows(workoutId: string, session: ResolvedSession) {
  const rows: (typeof exerciseSets.$inferInsert)[] = [];
  session.sections.forEach((section, sectionIndex) => {
    if (section.type === 'ZONE_2' || section.type === 'CONDITIONING') return;
    section.slots.forEach((slot, slotIndex) => {
      for (let setIndex = 1; setIndex <= (slot.sets ?? 1); setIndex += 1) {
        const reps = Array.isArray(slot.reps) ? slot.reps[0] : slot.reps;
        rows.push({
          workoutId,
          sectionIndex,
          slotIndex,
          setIndex,
          sectionType: section.type,
          exerciseId: slot.exerciseId,
          variant: slot.variant ?? null,
          plannedReps: reps ?? null,
          plannedKg: slot.loadKg ?? null,
          plannedSeconds: slot.seconds ?? null,
          plannedMeters: slot.meters ?? null,
          plannedRpeMax: slot.rpeTarget?.max ?? null,
        });
      }
    });
  });
  return rows;
}
