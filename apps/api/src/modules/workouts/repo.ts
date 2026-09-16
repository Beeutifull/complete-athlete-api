import type { CheckIn, ResolvedSession } from '@complete-athlete/domain';
import { hrDriftPct } from '@complete-athlete/engine';
import { and, count, desc, eq, gte, inArray, lt, lte, ne, or, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { cardioLogs, exerciseSets, painReports, workouts } from '../../db/schema.js';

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
  checkIn: CheckIn | null;
}

/** Where a page of history starts and how long it is (COM-60). */
export interface HistoryQuery {
  from?: string | undefined;
  to?: string | undefined;
  limit: number;
  /** The last row of the previous page: keyset paging over (plannedOn, id). */
  cursor?: { plannedOn: string; id: string } | undefined;
}

/** Where a page of history starts and how long it is (COM-60). */
export interface HistoryQuery {
  from?: string | undefined;
  to?: string | undefined;
  limit: number;
  /** The last row of the previous page: keyset paging over (plannedOn, id). */
  cursor?: { plannedOn: string; id: string } | undefined;
}

/** One session as a list screen shows it (COM-60). */
export interface WorkoutSummaryRow extends WorkoutRow {
  /** Sets the athlete actually logged, not the ones the plan created. */
  loggedSets: number;
  /** Kilograms × reps over the logged sets; null when nothing carried a weight. */
  tonnageKg: number | null;
  /** Aerobic minutes logged against this session. */
  cardioMinutes: number;
}

export interface WorkoutRepo {
  /**
   * One page of an athlete's sessions, newest first, with the summary a list screen needs
   * (COM-60). Aggregated over the page's ids, never per session: a list that pulled every set of
   * every session would be the N+1 COM-51 already paid for once.
   */
  sessions(athleteId: string, query: HistoryQuery): Promise<WorkoutSummaryRow[]>;
  /** Workouts of an assignment planned inside [from, to] (calendar dates). */
  inRange(assignmentId: string, from: string, to: string): Promise<WorkoutRow[]>;
  /** Creates the workout and one exercise_sets row per planned set, in one transaction. */
  createPlanned(input: {
    athleteId: string;
    assignmentId: string;
    session: ResolvedSession;
  }): Promise<{ workout: WorkoutRow; plannedSets: number }>;
  countSets(workoutId: string): Promise<number>;

  findById(id: string): Promise<WorkoutRow | undefined>;
  sets(workoutId: string): Promise<SetRow[]>;
  findSet(workoutId: string, setId: string): Promise<SetRow | undefined>;
  updateSet(setId: string, patch: SetPatch): Promise<SetRow>;
  start(id: string, checkIn: CheckIn | null, at: Date): Promise<WorkoutRow>;
  finish(id: string, at: Date, note?: string | undefined): Promise<WorkoutRow>;
  /** Marks past workouts that were never started as ABANDONED (document 07 §2: missed, not deleted). */
  abandonStale(assignmentId: string, before: string): Promise<number>;
  /** Drops one session that was planned but is no longer the plan for its day (document 13 §4). */
  abandonPlanned(workoutId: string): Promise<void>;
  /** The athlete stops a started session; logged sets stay (COM-63). */
  abandon(workoutId: string, at: Date): Promise<WorkoutRow>;
  insertCardio(row: {
    athleteId: string;
    workoutId: string;
    slotIndex?: number | undefined;
    exerciseId: string;
    performedOn: string;
    minutes: number;
    avgHr?: number | undefined;
    maxHr?: number | undefined;
    minutesInZone?: number | undefined;
    hrFirstHalf?: number | undefined;
    hrSecondHalf?: number | undefined;
    distanceM?: number | undefined;
    avgWatts?: number | undefined;
    rpe?: number | undefined;
    note?: string | undefined;
  }): Promise<{ id: string }>;
  /** Zone 2 sessions logged in a date range, for the weekly aerobic decision (document 06 §7). */
  cardioBetween(athleteId: string, from: string, to: string): Promise<CardioRow[]>;
  /** The aerobic block of one session, for rules that judge the session and not the week. */
  cardioForWorkout(
    workoutId: string,
  ): Promise<{ minutes: number; rpe: number | null; driftPct: number | null }[]>;
  /** Everything the fatigue signals read, over one window (document 13 §2). */
  fatigueRows(athleteId: string, from: string, to: string): Promise<FatigueRows>;
  insertPain(row: {
    /** The client's id, so a retried report is the same report (COM-55). */
    id: string;
    athleteId: string;
    workoutId: string;
    exerciseSetId?: string | undefined;
    exerciseId?: string | undefined;
    joint: string;
    class: string;
    severity: number;
    note?: string | undefined;
  }): Promise<{ id: string }>;
  painExerciseIds(workoutId: string): Promise<string[]>;
  /**
   * Reports already made for this joint in this session: the ladder takes one step per set.
   * `exceptId` leaves out the report being handled, so a retry lands on the same step.
   */
  painReportCount(workoutId: string, joint: string, exceptId?: string): Promise<number>;
  /** Load of the last set logged for this exercise today; step 1 of the ladder takes 20% off it. */
  lastLoggedKg(workoutId: string, exerciseId: string): Promise<number | null>;
  /** Logged sets of one exercise across finished workouts, newest first. */
  history(athleteId: string, exerciseId: string, limit: number): Promise<HistorySetRow[]>;
  /**
   * Completed sets of several exercises since a date, oldest first, with the session's phase
   * (COM-64). One query for every main lift — the progress screen would otherwise fan out.
   */
  strengthSets(
    athleteId: string,
    exerciseIds: readonly string[],
    from: string,
  ): Promise<StrengthSetRow[]>;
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
  checkIn: workouts.checkIn,
};

/** Everything strictly before one page's last row, in (plannedOn desc, id desc) order. */
function olderThan(cursor: { plannedOn: string; id: string }) {
  return or(
    lt(workouts.plannedOn, cursor.plannedOn),
    and(eq(workouts.plannedOn, cursor.plannedOn), lt(workouts.id, cursor.id)),
  );
}

export function drizzleWorkoutRepo(db: Db): WorkoutRepo {
  return {
    async sessions(athleteId, query) {
      const page = await db
        .select(columns)
        .from(workouts)
        .where(
          and(
            eq(workouts.athleteId, athleteId),
            ...(query.from ? [gte(workouts.plannedOn, query.from)] : []),
            ...(query.to ? [lte(workouts.plannedOn, query.to)] : []),
            // Keyset paging: history only grows, and an offset would skip or repeat rows as it does.
            ...(query.cursor ? [olderThan(query.cursor)] : []),
          ),
        )
        .orderBy(desc(workouts.plannedOn), desc(workouts.id))
        .limit(query.limit);
      if (page.length === 0) return [];

      // Two aggregates over exactly the ids on this page: no query per session (COM-51 paid for
      // that lesson once already).
      const ids = page.map((w) => w.id);
      const [sets, cardio] = await Promise.all([
        db
          .select({
            workoutId: exerciseSets.workoutId,
            sets: count(exerciseSets.id),
            tonnage: sql<string | null>`sum(${exerciseSets.actualKg} * ${exerciseSets.actualReps})`,
          })
          .from(exerciseSets)
          .where(and(inArray(exerciseSets.workoutId, ids), eq(exerciseSets.completed, true)))
          .groupBy(exerciseSets.workoutId),
        db
          .select({
            workoutId: cardioLogs.workoutId,
            minutes: sql<string>`sum(${cardioLogs.minutes})`,
          })
          .from(cardioLogs)
          .where(inArray(cardioLogs.workoutId, ids))
          .groupBy(cardioLogs.workoutId),
      ]);
      const setsBy = new Map(sets.map((r) => [r.workoutId, r]));
      const cardioBy = new Map(cardio.map((r) => [r.workoutId, Number(r.minutes)]));
      return page.map((workout) => {
        const logged = setsBy.get(workout.id);
        return {
          ...workout,
          loggedSets: logged ? Number(logged.sets) : 0,
          tonnageKg:
            logged?.tonnage === null || logged?.tonnage === undefined
              ? null
              : Number(logged.tonnage),
          cardioMinutes: cardioBy.get(workout.id) ?? 0,
        };
      });
    },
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

    async findById(id) {
      const [row] = await db.select(columns).from(workouts).where(eq(workouts.id, id)).limit(1);
      return row;
    },
    async sets(workoutId) {
      return db
        .select(setColumns)
        .from(exerciseSets)
        .where(eq(exerciseSets.workoutId, workoutId))
        .orderBy(exerciseSets.sectionIndex, exerciseSets.slotIndex, exerciseSets.setIndex);
    },
    async findSet(workoutId, setId) {
      const [row] = await db
        .select(setColumns)
        .from(exerciseSets)
        .where(and(eq(exerciseSets.id, setId), eq(exerciseSets.workoutId, workoutId)))
        .limit(1);
      return row;
    },
    async updateSet(setId, patch) {
      const [row] = await db
        .update(exerciseSets)
        .set({ ...patch, loggedAt: new Date() })
        .where(eq(exerciseSets.id, setId))
        .returning(setColumns);
      if (!row) throw new Error('update exercise_sets returned nothing');
      return row;
    },
    async start(id, checkIn, at) {
      const [row] = await db
        .update(workouts)
        .set({ status: 'IN_PROGRESS', startedAt: at, checkIn, updatedAt: new Date() })
        .where(eq(workouts.id, id))
        .returning(columns);
      if (!row) throw new Error('update workouts returned nothing');
      return row;
    },
    async finish(id, at, note) {
      const [row] = await db
        .update(workouts)
        .set({
          status: 'COMPLETED',
          finishedAt: at,
          ...(note !== undefined ? { note } : {}),
          updatedAt: new Date(),
        })
        .where(eq(workouts.id, id))
        .returning(columns);
      if (!row) throw new Error('update workouts returned nothing');
      return row;
    },
    async abandon(workoutId, at) {
      const [row] = await db
        .update(workouts)
        .set({ status: 'ABANDONED', finishedAt: at, updatedAt: new Date() })
        .where(eq(workouts.id, workoutId))
        .returning(columns);
      if (!row) throw new Error('update workouts returned nothing');
      return row;
    },
    async abandonPlanned(workoutId) {
      await db
        .update(workouts)
        .set({ status: 'ABANDONED', updatedAt: new Date() })
        .where(and(eq(workouts.id, workoutId), eq(workouts.status, 'PLANNED')));
    },
    async abandonStale(assignmentId, before) {
      const rows = await db
        .update(workouts)
        .set({ status: 'ABANDONED', updatedAt: new Date() })
        .where(
          and(
            eq(workouts.assignmentId, assignmentId),
            eq(workouts.status, 'PLANNED'),
            lt(workouts.plannedOn, before),
          ),
        )
        .returning({ id: workouts.id });
      return rows.length;
    },
    async cardioForWorkout(workoutId) {
      const rows = await db
        .select({
          minutes: cardioLogs.minutes,
          rpe: cardioLogs.rpe,
          hrFirstHalf: cardioLogs.hrFirstHalf,
          hrSecondHalf: cardioLogs.hrSecondHalf,
        })
        .from(cardioLogs)
        .where(eq(cardioLogs.workoutId, workoutId))
        .orderBy(cardioLogs.slotIndex);
      return rows.map(({ hrFirstHalf, hrSecondHalf, ...rest }) => ({
        ...rest,
        driftPct: hrFirstHalf && hrSecondHalf ? hrDriftPct(hrFirstHalf, hrSecondHalf) : null,
      }));
    },
    async insertCardio(row) {
      const [inserted] = await db
        .insert(cardioLogs)
        .values({
          athleteId: row.athleteId,
          workoutId: row.workoutId,
          slotIndex: row.slotIndex ?? null,
          exerciseId: row.exerciseId,
          performedOn: row.performedOn,
          minutes: row.minutes,
          avgHr: row.avgHr ?? null,
          maxHr: row.maxHr ?? null,
          minutesInZone: row.minutesInZone ?? null,
          hrFirstHalf: row.hrFirstHalf ?? null,
          hrSecondHalf: row.hrSecondHalf ?? null,
          distanceM: row.distanceM ?? null,
          avgWatts: row.avgWatts ?? null,
          rpe: row.rpe ?? null,
          note: row.note ?? null,
        })
        .returning({ id: cardioLogs.id });
      if (!inserted) throw new Error('insert cardio_logs returned nothing');
      return inserted;
    },
    async fatigueRows(athleteId, from, to) {
      const [sets, sessions, pain] = await Promise.all([
        db
          .select({
            workoutId: workouts.id,
            date: workouts.plannedOn,
            phase: workouts.phase,
            checkIn: workouts.checkIn,
            sectionType: exerciseSets.sectionType,
            exerciseId: exerciseSets.exerciseId,
            actualKg: exerciseSets.actualKg,
            actualReps: exerciseSets.actualReps,
            actualSeconds: exerciseSets.actualSeconds,
            rpe: exerciseSets.rpe,
            completed: exerciseSets.completed,
          })
          .from(exerciseSets)
          .innerJoin(workouts, eq(exerciseSets.workoutId, workouts.id))
          .where(
            and(
              eq(workouts.athleteId, athleteId),
              eq(workouts.status, 'COMPLETED'),
              gte(workouts.plannedOn, from),
            ),
          )
          .orderBy(workouts.plannedOn, exerciseSets.setIndex),
        db
          .select({
            id: workouts.id,
            date: workouts.plannedOn,
            status: workouts.status,
            sessionId: workouts.sessionId,
            checkIn: workouts.checkIn,
          })
          .from(workouts)
          // Bounded on both sides: a workout materialised for a future date is not a session
          // the athlete failed to do.
          .where(
            and(
              eq(workouts.athleteId, athleteId),
              gte(workouts.plannedOn, from),
              lte(workouts.plannedOn, to),
            ),
          )
          .orderBy(workouts.plannedOn),
        db
          .select({ date: workouts.plannedOn, class: painReports.class, joint: painReports.joint })
          .from(painReports)
          .innerJoin(workouts, eq(painReports.workoutId, workouts.id))
          .where(and(eq(painReports.athleteId, athleteId), gte(workouts.plannedOn, from))),
      ]);
      // Working sets actually logged per session, so an abandoned session with real work in it
      // can be told from one the athlete never touched (COM-63). A second grouped query over the
      // sessions in hand, like `sessions()` does — not a correlated subquery in the select.
      const logged = sessions.length
        ? await db
            .select({ workoutId: exerciseSets.workoutId, n: count(exerciseSets.id) })
            .from(exerciseSets)
            .where(
              and(
                inArray(
                  exerciseSets.workoutId,
                  sessions.map((w) => w.id),
                ),
                eq(exerciseSets.completed, true),
                inArray(exerciseSets.sectionType, [
                  'MAIN_STRENGTH',
                  'ACCESSORY',
                  'CALISTHENICS',
                  'SKILL',
                ]),
              ),
            )
            .groupBy(exerciseSets.workoutId)
        : [];
      const loggedBy = new Map(logged.map((r) => [r.workoutId, Number(r.n)]));
      return {
        sets,
        sessions: sessions.map(({ id, ...rest }) => ({
          ...rest,
          loggedStrengthSets: loggedBy.get(id) ?? 0,
        })),
        pain,
      };
    },
    async cardioBetween(athleteId, from, to) {
      const rows = await db
        .select({
          minutes: cardioLogs.minutes,
          avgHr: cardioLogs.avgHr,
          minutesInZone: cardioLogs.minutesInZone,
          rpe: cardioLogs.rpe,
          avgWatts: cardioLogs.avgWatts,
          performedOn: cardioLogs.performedOn,
          hrFirstHalf: cardioLogs.hrFirstHalf,
          hrSecondHalf: cardioLogs.hrSecondHalf,
        })
        .from(cardioLogs)
        .where(
          and(
            eq(cardioLogs.athleteId, athleteId),
            gte(cardioLogs.performedOn, from),
            lte(cardioLogs.performedOn, to),
          ),
        )
        .orderBy(cardioLogs.performedOn);
      // Drift is derived here so the engine never has to know how the halves were stored.
      return rows.map(({ hrFirstHalf, hrSecondHalf, ...rest }) => ({
        ...rest,
        driftPct: hrFirstHalf && hrSecondHalf ? hrDriftPct(hrFirstHalf, hrSecondHalf) : null,
      }));
    },
    async insertPain(row) {
      const [inserted] = await db
        .insert(painReports)
        .values({
          athleteId: row.athleteId,
          id: row.id,
          workoutId: row.workoutId,
          exerciseSetId: row.exerciseSetId ?? null,
          exerciseId: row.exerciseId ?? null,
          joint: row.joint,
          class: row.class,
          severity: row.severity,
          note: row.note ?? null,
        })
        // A retry of the same report is the same report, not a second one.
        .onConflictDoNothing({ target: painReports.id })
        .returning({ id: painReports.id });
      return inserted ?? { id: row.id };
    },
    async painReportCount(workoutId, joint, exceptId) {
      const rows = await db
        .select({ id: painReports.id })
        .from(painReports)
        .where(
          and(
            eq(painReports.workoutId, workoutId),
            eq(painReports.joint, joint),
            ...(exceptId ? [ne(painReports.id, exceptId)] : []),
            // Every class that moves the ladder counts, sharp pain included: after a stop, the
            // next report on the same joint must not offer "shorten the range and carry on".
            inArray(painReports.class, ['BOL_U_ZGLOBU', 'NELAGODNOST', 'OSTAR_ILI_NEOBICAN']),
          ),
        );
      return rows.length;
    },
    async lastLoggedKg(workoutId, exerciseId) {
      const rows = await db
        .select({ actualKg: exerciseSets.actualKg, plannedKg: exerciseSets.plannedKg })
        .from(exerciseSets)
        .where(and(eq(exerciseSets.workoutId, workoutId), eq(exerciseSets.exerciseId, exerciseId)))
        .orderBy(desc(exerciseSets.setIndex));
      for (const row of rows) {
        if (row.actualKg !== null) return row.actualKg;
      }
      // Rows come back heaviest set first; the plan's own weight is the fallback, not the
      // warm-up at the bottom of the list.
      for (const row of rows) {
        if (row.plannedKg !== null) return row.plannedKg;
      }
      return null;
    },
    async painExerciseIds(workoutId) {
      const rows = await db
        .select({ exerciseId: painReports.exerciseId })
        .from(painReports)
        .where(eq(painReports.workoutId, workoutId));
      return rows.map((r) => r.exerciseId).filter((id): id is string => id !== null);
    },
    async strengthSets(athleteId, exerciseIds, from) {
      if (exerciseIds.length === 0) return [];
      return db
        .select({
          exerciseId: exerciseSets.exerciseId,
          plannedOn: workouts.plannedOn,
          phase: workouts.phase,
          actualKg: exerciseSets.actualKg,
          actualReps: exerciseSets.actualReps,
          rpe: exerciseSets.rpe,
        })
        .from(exerciseSets)
        .innerJoin(workouts, eq(exerciseSets.workoutId, workouts.id))
        .where(
          and(
            eq(workouts.athleteId, athleteId),
            eq(workouts.status, 'COMPLETED'),
            gte(workouts.plannedOn, from),
            eq(exerciseSets.completed, true),
            inArray(exerciseSets.exerciseId, [...exerciseIds]),
          ),
        )
        .orderBy(workouts.plannedOn, exerciseSets.setIndex);
    },
    async history(athleteId, exerciseId, limit) {
      const recent = await db
        .select({ id: workouts.id })
        .from(workouts)
        .where(and(eq(workouts.athleteId, athleteId), eq(workouts.status, 'COMPLETED')))
        .orderBy(desc(workouts.plannedOn))
        .limit(limit);
      if (recent.length === 0) return [];
      return db
        .select({
          ...setColumns,
          plannedOn: workouts.plannedOn,
          finishedAt: workouts.finishedAt,
          workoutStatus: workouts.status,
        })
        .from(exerciseSets)
        .innerJoin(workouts, eq(exerciseSets.workoutId, workouts.id))
        .where(
          and(
            inArray(
              exerciseSets.workoutId,
              recent.map((r) => r.id),
            ),
            eq(exerciseSets.exerciseId, exerciseId),
          ),
        )
        .orderBy(desc(workouts.plannedOn), exerciseSets.setIndex);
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
          // A substitution keeps the exercise the plan asked for, so history stays on the slot
          // and the engine knows what to go back to (document 09 §7).
          plannedExerciseId: slot.substitutedFor ?? null,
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

// ---------------------------------------------------------------- COM-35: the training loop

export interface FatigueRows {
  sets: {
    workoutId: string;
    date: string;
    phase: string;
    checkIn: CheckIn | null;
    sectionType: string;
    exerciseId: string;
    actualKg: number | null;
    actualReps: number | null;
    actualSeconds: number | null;
    rpe: number | null;
    completed: boolean;
  }[];
  sessions: {
    date: string;
    status: string;
    sessionId: string;
    checkIn: CheckIn | null;
    /** Completed sets in the sections that count as strength work (COM-63). */
    loggedStrengthSets: number;
  }[];
  pain: { date: string; class: string; joint: string }[];
}

export interface CardioRow {
  minutes: number;
  avgHr: number | null;
  minutesInZone: number | null;
  rpe: number | null;
  avgWatts: number | null;
  performedOn: string;
  /** Cardiac drift of the session, when both halves were recorded (document 05 §3.6). */
  driftPct: number | null;
}

export interface SetRow {
  id: string;
  workoutId: string;
  sectionIndex: number;
  slotIndex: number;
  setIndex: number;
  sectionType: string;
  exerciseId: string;
  plannedExerciseId: string | null;
  variant: string | null;
  plannedReps: number | null;
  plannedKg: number | null;
  plannedSeconds: number | null;
  plannedMeters: number | null;
  plannedRpeMax: number | null;
  actualReps: number | null;
  actualKg: number | null;
  actualSeconds: number | null;
  actualMeters: number | null;
  rpe: number | null;
  completed: boolean;
  /** Skill test set: false marks reps that broke the strict standard (document 11 §8.4). */
  strict: boolean | null;
  note: string | null;
  loggedAt: Date | null;
}

export interface SetPatch {
  actualReps?: number | null | undefined;
  actualKg?: number | null | undefined;
  actualSeconds?: number | null | undefined;
  actualMeters?: number | null | undefined;
  rpe?: number | null | undefined;
  completed?: boolean | undefined;
  strict?: boolean | null | undefined;
  note?: string | null | undefined;
  exerciseId?: string | undefined;
  plannedExerciseId?: string | null | undefined;
}

/** What the progress screen needs of a set: enough for an e1RM and the day it belongs to. */
export interface StrengthSetRow {
  exerciseId: string;
  plannedOn: string;
  phase: string;
  actualKg: number | null;
  actualReps: number | null;
  rpe: number | null;
}

export interface HistorySetRow extends SetRow {
  plannedOn: string;
  finishedAt: Date | null;
  workoutStatus: string;
}

export const setColumns = {
  id: exerciseSets.id,
  workoutId: exerciseSets.workoutId,
  sectionIndex: exerciseSets.sectionIndex,
  slotIndex: exerciseSets.slotIndex,
  setIndex: exerciseSets.setIndex,
  sectionType: exerciseSets.sectionType,
  exerciseId: exerciseSets.exerciseId,
  plannedExerciseId: exerciseSets.plannedExerciseId,
  variant: exerciseSets.variant,
  plannedReps: exerciseSets.plannedReps,
  plannedKg: exerciseSets.plannedKg,
  plannedSeconds: exerciseSets.plannedSeconds,
  plannedMeters: exerciseSets.plannedMeters,
  plannedRpeMax: exerciseSets.plannedRpeMax,
  actualReps: exerciseSets.actualReps,
  actualKg: exerciseSets.actualKg,
  actualSeconds: exerciseSets.actualSeconds,
  actualMeters: exerciseSets.actualMeters,
  rpe: exerciseSets.rpe,
  completed: exerciseSets.completed,
  strict: exerciseSets.strict,
  note: exerciseSets.note,
  loggedAt: exerciseSets.loggedAt,
};
