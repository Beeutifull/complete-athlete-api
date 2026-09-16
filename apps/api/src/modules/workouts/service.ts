import { randomUUID } from 'node:crypto';
import type {
  CheckIn,
  Exercise,
  ParameterValues,
  ProgramTemplate,
  ResolvedSession,
} from '@complete-athlete/domain';
import {
  type AerobicSession,
  ASSIGNMENT_STATE_VERSION,
  type AssignmentState,
  activeRedFlagJoints,
  aerobicWeek,
  answerFollowUp,
  answerReview,
  applyDrift,
  applyPainReport,
  assessFatigue,
  bestE1rmFromSets,
  carryOf,
  checkPhaseTransition,
  clearPain,
  type Decision,
  type DeloadState,
  decide,
  decideStage,
  deloadActive,
  deloadExit,
  deloadLevel3Exit,
  deloadResting,
  deloadReturnLoad,
  e1rm,
  evaluateGates,
  type FatigueAssessment,
  type GateReminder,
  type GateSpec,
  gateReminders,
  gateValues,
  INTERVAL_STAGE_WEEK,
  isRepeatedWeek,
  KNEE_RED_FLAG_QUESTIONS,
  type LiftSession,
  type LiveSafety,
  loadsJoint,
  type MetricInput,
  type PainClass,
  type PainFlag,
  type PainFollowUpAnswer,
  type PainLadderStep,
  type PainQuestion,
  type PainReturnPlan,
  painfulExerciseIds,
  painfulJoints,
  painLadderStep,
  painQuestions,
  planOf,
  planWeekAt,
  type ReadinessResult,
  type RedFlag,
  raiseRedFlag,
  readCarry,
  readinessSignal,
  readState,
  recordDecision,
  rememberWorkingLoad,
  repeatedWeeks,
  resolveDetailed,
  resolveSession,
  type SkillLadderSpec,
  type SlotRule,
  sameCarry,
  scheduleWeek,
  startPainReturn,
  stateDurations,
  stateLoads,
  stateReturnCaps,
  stateSkillLevels,
  stateZone2Minutes,
  transitionAt,
  type WeekSchedule,
  withCarry,
} from '@complete-athlete/engine';
import type { ContentCache } from '../../lib/content.js';
import { addDays, daysBetween, todayIn, weekdayOf } from '../../lib/dates.js';
import { AppError, ConflictError, NotFoundError } from '../../lib/errors.js';
import type { AssignmentRepo, AssignmentRow } from '../assignments/repo.js';
import type { AthleteRepo, AthleteRow } from '../athletes/repo.js';
import type { AthleteService } from '../athletes/service.js';
import type {
  FatigueRows,
  HistorySetRow,
  SetPatch,
  SetRow,
  WorkoutRepo,
  WorkoutRow,
  WorkoutSummaryRow,
} from './repo.js';

export interface TodayResult {
  date: string;
  /** Plan week (1-based from startDate) and its block/week mapping. */
  week: {
    index: number;
    blockId: string;
    weekInBlock: number;
    kind: 'TRAINING' | 'ASSESSMENT' | 'COMPLETED';
    /** Weeks since the program started; it and `index` part ways after an extension. */
    calendar: number;
    /** This week repeats the previous plan week because a phase check failed (document 08 §3). */
    repeated: boolean;
  };
  schedule: WeekSchedule | null;
  workout: WorkoutRow | null;
  session: ResolvedSession | null;
  plannedSets: number;
  /**
   * The weekly Zone 2 decision behind this week's minutes (document 06 §7), when the rule made
   * one. Without it the athlete would see fewer minutes than the plan and not know why, which
   * is exactly what document 06 §11 asks us to avoid.
   */
  aerobic: AerobicWeekView | null;
  /** Questions the athlete owes an answer to today (document 09 §3.1, §4.4). */
  painQuestions: PainQuestion[];
  /** Today's fatigue reading and any deload it proposed (document 13 §3, §4). */
  fatigue: FatigueView | null;
  /** Every gate with whether it stands open and what is still missing (document 08 §4). */
  gates: { id: string; open: boolean; reason: string }[];
  /** Things to do outside the gym, e.g. book the assessment a gate is waiting on (document 08 §4.3). */
  reminders: GateReminder[];
  /**
   * Why there is nothing to train today, when that is the case (COM-61). A finished plan is not
   * an empty screen: it is a result, and the next step is a re-assessment (document 05 §7).
   */
  notice: { code: 'PLAN_FINISHED'; message: string; weeksDone: number; startedOn: string } | null;
  /** The last phase decision, when the plan has reached a boundary (document 08 §3). */
  phase: {
    lastTransition: string | null;
    /** The transition being attempted right now, when the plan is at a boundary. */
    attempting: string | null;
    /** Weeks this boundary has already failed in; the third asks for a reassessment. */
    extensions: number;
    reason: string;
  } | null;
}

export interface FatigueView {
  score: number;
  level: number;
  signals: string[];
  message: string;
  /** The open deload, when the engine proposed one or the athlete accepted it. */
  deload: DeloadState | null;
}

export interface AerobicWeekView {
  /** Minutes per session id for the current week. */
  minutes: Record<string, number>;
  action: string;
  reason: string;
}

const STRENGTH_TYPES = new Set(['STRENGTH', 'HYPERTROPHY', 'CALISTHENICS']);
/** Sections whose sets the fatigue signals read; warmups and cooldowns say nothing about load. */
const STRENGTH_SECTIONS = new Set(['MAIN_STRENGTH', 'ACCESSORY', 'CALISTHENICS', 'SKILL']);
/** A deload proposal may be pushed back by this many days (document 13 §4). */
const DELOAD_DEFER_DAYS = 3;

/**
 * GET /athletes/:id/workouts/today (document 15 §5–§6, 07 §2). Reads: athlete (access), active
 * assignment, this week's workouts; content from the cache. Writes: the workout and its
 * planned sets once per date (idempotent). Everything between is pure engine code.
 */
export function workoutService(
  repo: WorkoutRepo,
  assignments: AssignmentRepo,
  content: ContentCache,
  access: AthleteService,
  athletes: AthleteRepo,
) {
  /**
   * Rule D (document 06 §7): at the first opening of a new plan week, the week that just ended
   * is scored and the coming week's Zone 2 dose is written into the state. Returns the new
   * state, or undefined when there is nothing to decide (week 1, or no Zone 2 in the plan).
   */
  async function decideAerobicWeek(
    state: AssignmentState,
    input: {
      template: ProgramTemplate;
      weekIndex: number;
      athleteId: string;
      startDate: string;
      parameterValues: ParameterValues;
    },
  ): Promise<AssignmentState | undefined> {
    const { template, weekIndex } = input;
    const nextMinutes = planZone2Minutes(template, weekIndex);
    if (Object.keys(nextMinutes).length === 0) return undefined;
    // Week 1 has nothing behind it: the plan stands as written and the state stays untouched,
    // which keeps the first session of a program down to the writes it actually needs.
    if (weekIndex <= 1) return undefined;
    const previous = weekIndex - 1;
    const previousMinutes =
      state.aerobic?.week === previous
        ? state.aerobic.minutes
        : planZone2Minutes(template, previous);
    if (Object.keys(previousMinutes).length === 0) {
      return { ...state, aerobic: { ...state.aerobic, week: weekIndex, minutes: nextMinutes } };
    }

    const from = addDays(input.startDate, (previous - 1) * 7);
    const rows = await repo.cardioBetween(input.athleteId, from, addDays(from, 6));
    const sessions: AerobicSession[] = rows.map((r) => ({
      minutes: r.minutes,
      ...(r.avgHr !== null ? { avgHr: r.avgHr } : {}),
      ...(r.minutesInZone !== null ? { minutesInZone: r.minutesInZone } : {}),
      ...(r.rpe !== null ? { rpe: r.rpe } : {}),
      ...(r.avgWatts !== null ? { avgWatts: r.avgWatts } : {}),
    }));
    const zone = input.parameterValues.zone2;
    const outcome = aerobicWeek(
      {
        ...planAerobicParams(template, previous),
        ...(zone ? { hrFloor: zone.hrFloor, hrCeiling: zone.hrCeiling } : {}),
      },
      {
        sessions,
        plannedSessions: Object.keys(previousMinutes).length,
        previousMinutes,
        nextMinutes,
      },
    );
    const minutes = outcome.nextZone2Minutes ?? nextMinutes;
    const history = [
      ...(state.aerobic?.history ?? []),
      {
        week: previous,
        total: Object.values(minutes).reduce((a, b) => a + b, 0),
        completed: outcome.completed,
        inZonePct: outcome.inZonePct,
        ef: outcome.ef,
        action: outcome.action,
        reason: outcome.reason,
      },
    ].slice(-12);
    return { ...state, aerobic: { week: weekIndex, minutes, history } };
  }

  /**
   * Gathers what the fatigue signals read and runs them (document 13 §2–§3). The queries are one
   * round trip over a 28-day window; the judgement itself is a pure function in the engine.
   */
  async function assessAthleteFatigue(
    athleteId: string,
    state: AssignmentState,
    today: string,
    strengthSessions: ReadonlySet<string>,
    context: {
      weekIndex: number;
      phaseStartFlags: readonly string[];
      currentFlags: readonly string[];
      clinical: Readonly<Record<string, number | string | boolean>>;
      clearances: readonly string[];
      clearanceTrail: Readonly<Record<string, { at: string; source: string }>>;
      zone2Window: { floor: number; ceiling: number } | undefined;
    },
  ): Promise<{
    assessment: FatigueAssessment;
    metrics: MetricInput;
    /** Flagged joints that have since been loaded without pain (document 09 §3.2). */
    quiet: string[];
    checkInScores: number[];
  }> {
    const { weekIndex, phaseStartFlags, currentFlags, clinical, clearances, zone2Window } = context;
    const rows = await repo.fatigueRows(athleteId, addDays(today, -28), today);

    // One entry per (day, exercise): the signals compare sessions, not sets.
    const bySession = new Map<string, LiftSession>();
    const rpesPerSession = new Map<string, number[]>();
    for (const row of rows.sets) {
      if (!STRENGTH_SECTIONS.has(row.sectionType)) continue;
      if (row.actualReps === null && !row.completed) continue;
      const key = `${row.date}:${row.exerciseId}`;
      const rpes = rpesPerSession.get(key) ?? [];
      if (row.rpe !== null) rpes.push(row.rpe);
      rpesPerSession.set(key, rpes);
      const previous = bySession.get(key);
      // `e1rm` throws below 1 kg, and a bodyweight set is legitimately logged at 0. Without this
      // guard one such set would 500 the athlete's main endpoint for the next 28 days.
      const best =
        row.actualKg !== null && row.actualKg > 0 && row.actualReps !== null && row.rpe !== null
          ? e1rm(row.actualKg, row.actualReps, row.rpe)
          : null;
      const last = state.exercises[row.exerciseId]?.last;
      bySession.set(key, {
        date: row.date,
        exerciseId: row.exerciseId,
        kg: row.actualKg ?? previous?.kg ?? 0,
        avgRpe: rpes.length > 0 ? rpes.reduce((a, b) => a + b, 0) / rpes.length : null,
        e1rm: best !== null ? Math.max(best, previous?.e1rm ?? 0) : (previous?.e1rm ?? null),
        phase: row.phase,
        ...(row.checkIn ? { readiness: readinessSignal(row.checkIn).signal } : {}),
        main: row.sectionType === 'MAIN_STRENGTH',
        // Matched by workout, not by date: a decision is stamped with the wall clock, while a
        // session is keyed by the day it was planned for, and the two part ways past midnight.
        ...(last?.workoutId === row.workoutId ? { decision: last.action } : {}),
      });
    }

    const checkIns = rows.sessions
      .filter((session) => session.checkIn !== null)
      .map((session) => {
        const c = session.checkIn as CheckIn;
        return {
          date: session.date,
          score: c.sleep + c.energy + c.soreness + c.stress + c.motivation,
          sleep: c.sleep,
          soreness: c.soreness,
          motivation: c.motivation,
          pain: c.pain,
        };
      });
    // Document 13 §2 counts missed **strength** sessions; a skipped Zone 2 day is not fatigue.
    // "Missed" is "not trained" (document 13 §2): a session the athlete had to leave after real
    // work is trained, if less than planned, and must not read as a compliance signal (COM-63).
    const missedStrength = rows.sessions
      .filter(
        (session) =>
          session.status === 'ABANDONED' &&
          strengthSessions.has(session.sessionId) &&
          session.loggedStrengthSets === 0,
      )
      .map((session) => session.date);
    const painDays = [
      ...new Set([
        ...rows.pain
          .filter((p) => p.class !== 'NORMALAN_NAPOR' && p.class !== 'DOMS')
          .map((p) => p.date),
        ...checkIns.filter((c) => c.pain).map((c) => c.date),
      ]),
    ];

    const cardioRows = await repo.cardioBetween(athleteId, addDays(today, -28), today);
    const cardio = cardioRows.map((row) => ({
      date: row.performedOn,
      ef: row.avgWatts !== null && row.avgHr ? row.avgWatts / row.avgHr : null,
      driftPct: row.driftPct,
      flagged: false,
      modality: 'bike',
      minutes: row.minutes,
    }));

    const assessment = assessFatigue({
      today,
      lifts: [...bySession.values()],
      checkIns,
      missedStrength,
      cardio,
      painDays,
      ...(state.deload?.status === 'ACTIVE' && state.deload.level === 2 && state.deload.startedOn
        ? { daysOnLevel2: daysBetween(state.deload.startedOn, today) }
        : {}),
      // Sessions the app itself took away do not count as skipped (document 13 §2, §4): while the
      // level-3 rest runs, missing strength is the plan, not a compliance signal.
      ...(deloadResting(state.deload, today) ? { excusedCompliance: true } : {}),
    });
    // Everything the gates of document 08 §4 read, from the rows already in hand.
    const holds = rows.sets
      .filter((row) => row.exerciseId === 'dead_hang' && row.actualSeconds !== null)
      .map((row) => ({
        exerciseId: row.exerciseId,
        date: row.date,
        seconds: row.actualSeconds as number,
      }));
    const metrics: MetricInput = {
      today,
      weekIndex,
      strengthSessions: rows.sessions
        .filter((session) => strengthSessions.has(session.sessionId))
        .map((session) => ({ date: session.date, status: session.status })),
      checkIns,
      flagsAtPhaseStart: phaseStartFlags,
      flagsNow: currentFlags,
      painFlags: Object.values(state.pain ?? {}).map((f) => ({
        joint: f.joint,
        status: f.status,
        exerciseIds: f.exerciseIds,
      })),
      redFlags: Object.values(state.redFlags ?? {}).map((f) => ({
        joint: f.joint,
        setAt: f.setAt,
        status: f.status,
      })),
      // Minutes that were actually inside the window, not every minute of cardio: the incline
      // walk and the interval session itself would otherwise inflate the aerobic base that lets
      // intervals in, which is the one number that gate rests on.
      zone2: cardioRows.map((row) => ({
        date: row.performedOn,
        minutes: zoneMinutes(row, zone2Window),
      })),
      // A drift test is a steady session inside the window. One that spent a fifth of its time
      // outside it is a workout with two heart rates written down, and the interval session is
      // the worst offender: it would post a huge drift and close the gate it just went through.
      driftTests: cardioRows
        .filter(
          (row) => row.driftPct !== null && zoneMinutes(row, zone2Window) >= row.minutes * 0.8,
        )
        .map((row) => ({
          date: row.performedOn,
          pct: row.driftPct as number,
          minutes: row.minutes,
        })),
      holds,
      clinical,
      clearances,
      clearanceTrail: context.clearanceTrail,
    };

    return {
      assessment,
      metrics,
      // Sessions that loaded a flagged joint since the last report, for document 09 §3.2.
      quiet: quietJoints(state, rows, await content.exercises()),
      checkInScores: checkIns
        .slice()
        .sort((a, b) => (a.date < b.date ? -1 : 1))
        .map((c) => c.score),
    };
  }

  /**
   * Joints whose flag is PENDING and which have since been loaded, in a finished session, without
   * a new report (document 09 §3.2: "a session that loads the joint and passes without pain resets
   * the counter"). Until now only an answer to the follow-up question could clear a flag, so an
   * unanswered one stood forever — and while it stands, no gate opens (document 08 §4).
   *
   * ACTIVE flags are left alone on purpose: those have their own review after seven days
   * (document 09 §4.4), and an active flag is the one the athlete is still working around.
   */
  function quietJoints(
    state: AssignmentState,
    rows: FatigueRows,
    exercises: ReadonlyMap<string, Exercise>,
  ): string[] {
    const quiet: string[] = [];
    for (const flag of Object.values(state.pain ?? {})) {
      if (flag.status !== 'PENDING') continue;
      const painfulDays = new Set(
        rows.pain.filter((p) => p.joint === flag.joint).map((p) => p.date),
      );
      const loaded = rows.sets.some((row) => {
        if (row.date <= flag.lastReportAt || painfulDays.has(row.date)) return false;
        if (row.actualReps === null && !row.completed) return false;
        const exercise = exercises.get(row.exerciseId);
        return exercise !== undefined && loadsJoint(exercise, flag.joint);
      });
      if (loaded) quiet.push(flag.joint);
    }
    return quiet;
  }

  /**
   * What the assessment session measured (document 05 §3.4, §4.3). The ramps give a new e1RM per
   * lift, the aerobic test a corrected Zone 2 ceiling; both go into state, where they win over the
   * assignment's frozen parameters. The pending load of every re-measured lift is cleared on
   * purpose: it holds the last ramp weight, and the plan's next block derives from the e1RM instead.
   */
  async function recordAssessment(
    state: AssignmentState,
    workout: WorkoutRow,
    sets: SetRow[],
    parameterValues: ParameterValues,
  ): Promise<AssignmentState> {
    const byExercise = new Map<string, { kg: number; reps: number; rpe: number }[]>();
    const topRamp = new Map<string, number>();
    for (const row of sets) {
      if (row.actualKg === null || row.actualKg <= 0 || row.actualReps === null) continue;
      if (!STRENGTH_SECTIONS.has(row.sectionType)) continue;
      topRamp.set(row.exerciseId, Math.max(topRamp.get(row.exerciseId) ?? 0, row.actualKg));
      if (row.rpe === null) continue;
      const list = byExercise.get(row.exerciseId) ?? [];
      list.push({ kg: row.actualKg, reps: row.actualReps, rpe: row.rpe });
      byExercise.set(row.exerciseId, list);
    }

    const measuredE1rm: Record<string, number> = { ...(state.measured?.e1rm ?? {}) };
    const exercises = { ...state.exercises };
    for (const [exerciseId, logged] of byExercise) {
      const best = bestE1rmFromSets(logged);
      if (best !== null) {
        // One decimal: it is an estimate, and it ends up in the source line the athlete reads.
        measuredE1rm[exerciseId] = Number(best.toFixed(1));
        // Document 05 §4.2: without this the DEFER of an assessment session would leave the last
        // ramp weight standing as the working weight of the next block.
        exercises[exerciseId] = { ...exercises[exerciseId], nextKg: undefined };
        continue;
      }
      // The ramp never reached RPE 7: the honest fallback is the top ramp weight minus a tenth.
      const top = topRamp.get(exerciseId);
      if (top !== undefined && top > 0) {
        exercises[exerciseId] = {
          ...exercises[exerciseId],
          nextKg: Number((top * 0.9).toFixed(2)),
        };
      }
    }

    // The aerobic test corrects the ceiling for the next block (document 05 §4.3).
    const cardio = await repo.cardioForWorkout(workout.id);
    const drift = cardio.find((c) => c.driftPct !== null)?.driftPct ?? null;
    const current = state.measured?.zone2 ?? {
      floor: parameterValues.zone2?.hrFloor,
      ceiling: parameterValues.zone2?.hrCeiling,
    };
    const zone2 =
      drift !== null && current.floor !== undefined && current.ceiling !== undefined
        ? applyDrift(
            {
              floor: current.floor,
              ceiling: current.ceiling,
              // The correction only moves the ceiling; the rest of the range is along for the ride.
              hrMax: parameterValues.zone2?.hrMax ?? current.ceiling,
              hrr: null,
              testTargetHr: current.ceiling - 5,
            },
            drift,
          )
        : undefined;

    return {
      ...state,
      exercises,
      measured: {
        on: workout.plannedOn,
        ...(Object.keys(measuredE1rm).length > 0 ? { e1rm: measuredE1rm } : {}),
        ...(zone2 ? { zone2: { floor: zone2.floor, ceiling: zone2.ceiling } } : {}),
        ...(state.measured?.zone2 && !zone2 ? { zone2: state.measured.zone2 } : {}),
      },
    };
  }

  /**
   * The engine's verdict on the logged sets of a session, slot by slot (document 06 §3). Shared
   * by `finish` and by a correction made after it (COM-63): a set corrected at home has to be
   * judged exactly the way the original was, or the two paths drift apart. `onlyExerciseId`
   * narrows a re-judgement to the one exercise the correction touched.
   */
  async function judgeSession(input: {
    userId: string;
    workout: WorkoutRow;
    assignment: AssignmentRow;
    state: AssignmentState;
    onlyExerciseId?: string | undefined;
  }): Promise<{
    state: AssignmentState;
    decisions: ExerciseDecision[];
    planned: ResolvedSession;
    sets: SetRow[];
  }> {
    const { userId, workout, assignment } = input;
    const workoutId = workout.id;
    let state = input.state;
    const [template, exercises, skills] = await Promise.all([
      content.template(assignment.templateId, assignment.templateVersion),
      content.exercises(),
      content.skills(),
    ]);
    const athlete = await access.assertAccess(userId, workout.athleteId);
    // The calendar week the session was planned in, so the gates that shaped it shape it again.
    const calendarWeek = Math.floor(daysBetween(assignment.startDate, workout.plannedOn) / 7) + 1;
    const { session: planned, slotRules } = resolveDetailed({
      template,
      blockId: workout.blockId,
      weekIndex: workout.weekIndex,
      calendarWeek,
      sessionId: workout.sessionId,
      date: workout.plannedOn,
      athlete: {
        parameterValues: assignment.parameterValues as ParameterValues,
        exercises,
        skills: skills as ReadonlyMap<string, SkillLadderSpec>,
        // The same inputs the session was planned with. `openGates` in particular decides the
        // **structure** (document 08 §4): a gate that added a slot when the athlete saw the
        // session must add it here too, or every rule after it would judge another exercise's
        // sets — the sets are stored by section and slot index.
        state: {
          loads: stateLoads(state),
          durations: stateDurations(state),
          skillLevels: stateSkillLevels(state),
          returnCaps: stateReturnCaps(state),
          deloadActive: workout.phase === 'DELOAD',
          ...(stateZone2Minutes(state, planWeekOf(template, workout.blockId, workout.weekIndex))
            ? {
                zone2Minutes: stateZone2Minutes(
                  state,
                  planWeekOf(template, workout.blockId, workout.weekIndex),
                ),
              }
            : {}),
          ...(state.intervals ? { intervalStage: state.intervals.stage } : {}),
          ...(state.measured ? { measured: state.measured } : {}),
          ...(state.openGates ? { openGates: state.openGates } : {}),
        },
        live: liveSafety(athlete, state, exercises, workout.checkIn ?? undefined),
      },
    });

    const sets = await repo.sets(workoutId);
    // pain reported during this session, plus flags still standing from earlier ones
    const painful = new Set([
      ...(await repo.painExerciseIds(workoutId)),
      ...painfulExerciseIds(state, exercises.values()),
    ]);
    const readiness = workout.checkIn ? readinessSignal(workout.checkIn) : undefined;
    const parameterValues = assignment.parameterValues as ParameterValues;
    const planWeek = planWeekOf(template, workout.blockId, workout.weekIndex);
    // Was this session planned in a week the plan is repeating (document 08 §3)? Derived from
    // the day it was planned for, so it stays true when the athlete finishes the session late.
    const repeatedWeek = isRepeatedWeek(state.phase?.checks, calendarWeek);
    const at = new Date();
    const decisions: ExerciseDecision[] = [];

    for (const rule of slotRules) {
      const slotSets = sets.filter(
        (s) => s.sectionIndex === rule.sectionIndex && s.slotIndex === rule.slotIndex,
      );
      if (slotSets.length === 0) continue;
      const logged = slotSets.filter((s) => s.completed || s.actualReps !== null);
      // a slot nobody touched is not evidence for or against the load
      if (logged.length === 0) continue;
      const exerciseId = logged[0]?.exerciseId ?? rule.exerciseId;
      if (input.onlyExerciseId !== undefined && exerciseId !== input.onlyExerciseId) continue;
      const exercise = exercises.get(exerciseId);
      if (!exercise) continue;
      const currentKg =
        logged.find((s) => s.actualKg !== null)?.actualKg ??
        rule.plannedKg ??
        slotSets[0]?.plannedKg ??
        0;
      const decision = decide({
        rule: engineRule(
          rule,
          state.exercises[exerciseId]?.freezeStepUntilWeek,
          workout.weekIndex,
          repeatedWeek,
        ),
        phase: workout.phase as Parameters<typeof decide>[0]['phase'],
        pain: painful.has(exerciseId),
        readiness: readiness?.signal ?? 'NORMAL',
        session: {
          currentKg,
          plannedReps: plannedRepsOf(rule),
          sets: logged.map((s) => ({
            reps: s.actualReps ?? 0,
            kg: s.actualKg ?? undefined,
            seconds: s.actualSeconds ?? undefined,
            meters: s.actualMeters ?? undefined,
            strict: s.strict ?? undefined,
            rpe: s.rpe ?? undefined,
            completed: s.completed,
          })),
          step: { mode: exercise.stepMode, kg: exercise.stepKg },
          // Rule C and Rule E measure against what the session actually prescribed.
          ...(targetDurationOf(state, exerciseId, slotSets[0]) !== undefined
            ? { targetDuration: targetDurationOf(state, exerciseId, slotSets[0]) }
            : {}),
        },
        ...(workout.phase === 'CALIBRATION'
          ? {
              calibration: {
                plannedRpe: slotSets[0]?.plannedRpeMax ?? rule.prescription.maxRpe ?? 5,
              },
            }
          : {}),
        ...(retrainingFor(parameterValues, state, exerciseId, planWeek) ?? {}),
        ...skillInput(rule, skills, state, parameterValues, {
          weekIndex: planWeek,
          // Document 11 §8: the test is the FIRST set of the SKILL section, and it does not
          // run under a REDUCED check-in, in a deload, or with a pain flag on the ladder.
          testable:
            logged[0]?.setIndex === 1 &&
            readiness?.signal !== 'REDUCED' &&
            workout.phase !== 'DELOAD' &&
            !painful.has(exerciseId),
        }),
      });
      state = recordDecision({
        state,
        exerciseId,
        decision,
        weekIndex: workout.weekIndex,
        workoutId,
        at: at.toISOString(),
        usedKg: currentKg,
        ...(decision.calibrationDelta !== undefined
          ? { calibrationDelta: decision.calibrationDelta }
          : {}),
      });
      decisions.push({ exerciseId, sectionType: rule.sectionType, ...decision });
    }

    return { state, decisions, planned, sets };
  }

  /**
   * Re-judges one exercise of a finished session after a correction (COM-63), through the same
   * path `finish` took. Nothing happens when a later session already decided on that exercise.
   */
  async function rejudge(userId: string, workout: WorkoutRow, exerciseId: string): Promise<void> {
    const assignment = await assignments.findById(workout.assignmentId);
    if (!assignment) return;
    const athlete = await access.assertAccess(userId, workout.athleteId);
    const state = engineState(assignment, athlete);
    const previous = state.exercises[exerciseId];
    if (previous?.last?.workoutId !== workout.id) return;
    // The original verdict left one calibration delta for this session; the redo adds its own,
    // and two entries for one session would let calibration look complete a session early.
    const base: AssignmentState = {
      ...state,
      exercises: {
        ...state.exercises,
        [exerciseId]: {
          ...previous,
          ...(workout.phase === 'CALIBRATION' && previous.calibrationDeltas
            ? { calibrationDeltas: previous.calibrationDeltas.slice(0, -1) }
            : {}),
        },
      },
    };
    const judged = await judgeSession({
      userId,
      workout,
      assignment,
      state: base,
      onlyExerciseId: exerciseId,
    });
    if (judged.decisions.length === 0) return;
    // A corrected skill test moves the ladder, and the ladder is the athlete's, not the plan's.
    await writeCarry(athlete, judged.state);
    await writeState(assignment.id, judged.state, assignment.stateRevision);
  }

  /**
   * The object the engine works on (COM-67): this plan's state, with the athlete's own facts —
   * pain, red flags, skill levels — written over it. They live in `athletes.state` because they
   * outlive the plan: a knee that hurts keeps hurting when the next program starts.
   */
  function engineState(assignment: { state: unknown }, athlete: AthleteRow): AssignmentState {
    return withCarry(readState(assignment.state), readCarry(athlete.state));
  }

  /**
   * Writes engine state and refuses to overwrite a change that landed since the read (COM-55).
   * A pain report and a `finish` in the same second used to overwrite each other silently, and
   * the write that lost could be the pain flag. Here the loser is told to try again instead.
   *
   * Only the plan's half goes in: `planOf` leaves pain, red flags and skill levels behind, so a
   * document written here can never contradict the athlete record (COM-67).
   */
  async function writeState(id: string, state: AssignmentState, revision: number): Promise<number> {
    const next = await assignments.saveState(id, planOf(state), ASSIGNMENT_STATE_VERSION, revision);
    if (!next) {
      throw new ConflictError(
        'the athlete’s state changed while this request was running; repeat the request',
      );
    }
    return next;
  }

  /**
   * Writes the athlete's own half (COM-67). Called **before** the plan's half on purpose: if the
   * plan write then loses its race and the request is repeated, the pain report is idempotent by
   * `reportId` and the skill result is recomputed from the same sets, so nothing about the body is
   * lost. The other order could drop a pain flag on the floor and never notice.
   *
   * A write that changes nothing is skipped, so the daily pass does not race a pain report over a
   * document neither of them is moving. `BEST_EFFORT` marks a recomputation — losing that race
   * costs nothing, because the next request runs the same pass again.
   */
  async function writeCarry(
    athlete: AthleteRow,
    state: AssignmentState,
    mode: 'STRICT' | 'BEST_EFFORT' = 'STRICT',
  ): Promise<void> {
    const next = carryOf(state);
    if (sameCarry(next, readCarry(athlete.state))) return;
    const revision = await athletes.saveState(athlete.id, next, athlete.stateRevision);
    if (revision === null && mode === 'STRICT') {
      throw new ConflictError(
        'the athlete’s state changed while this request was running; repeat the request',
      );
    }
    // One request writes this document at most once: the row in hand carries the revision it was
    // read at, and a second write would compare against a number that has already moved. A 409 is
    // the safe end of that mistake, which is what the caller gets.
  }

  return {
    async today(userId: string, athleteId: string, dateParam?: string): Promise<TodayResult> {
      const athlete = await access.assertAccess(userId, athleteId);
      const date = dateParam ?? todayIn(athlete.timezone);
      const assignment = await assignments.active(athleteId);
      if (!assignment) throw new NotFoundError('active assignment for athlete', athleteId);
      const [template, exercises, skills] = await Promise.all([
        content.template(assignment.templateId, assignment.templateVersion),
        content.exercises(),
        content.skills(),
      ]);

      const dayOffset = daysBetween(assignment.startDate, date);
      if (dayOffset < 0)
        throw new AppError(409, 'CONFLICT', `program starts on ${assignment.startDate}`);
      // Two different weeks (document 08 §3). The calendar week counts days since day one and
      // never moves; the plan week is what the athlete trains, and every failed phase check pushes
      // it one week back so the last week of the phase runs again. Gates read the calendar (eight
      // weeks of aerobic base stay eight weeks), the plan reads the plan week.
      const calendarWeek = Math.floor(dayOffset / 7) + 1;
      // Read once: `readState` rebuilds the whole object, and this endpoint is the one the app
      // opens on every screen.
      const saved = engineState(assignment, athlete);
      let weekIndex = planWeekAt(calendarWeek, repeatedWeeks(saved.phase?.checks));
      let located = locateWeek(template, weekIndex);
      const weekStart = addDays(assignment.startDate, (calendarWeek - 1) * 7);
      const weekEnd = addDays(weekStart, 6);
      const repeatedNow = (state: AssignmentState): boolean =>
        isRepeatedWeek(state.phase?.checks, calendarWeek);
      const weekView = (state: AssignmentState): TodayResult['week'] => ({
        index: weekIndex,
        ...located,
        calendar: calendarWeek,
        repeated: repeatedNow(state),
      });
      // Reminders are derived, not stored: the status and the numbers behind them are written by
      // the daily pass, and this only decides whether this week is one of the weeks that show them.
      const remindersFor = (state: AssignmentState): GateReminder[] =>
        gateReminders(
          template.gates ?? [],
          new Set(state.openGates ?? []),
          { plan: weekIndex, kind: located.kind },
          state.gateStatus ?? [],
        );

      // The assessment week is a week like any other: it has sessions, ramps and an aerobic test
      // (document 08 §6). Only a finished plan has nothing to serve.
      if (located.kind === 'COMPLETED') {
        const weeks = template.blocks.reduce((sum, b) => sum + b.meta.weeks, 0);
        return {
          notice: {
            code: 'PLAN_FINISHED' as const,
            weeksDone: weeks,
            startedOn: assignment.startDate,
            message:
              `Plan je odrađen: ${weeks} nedelja od ${assignment.startDate}. ` +
              'Sledeći korak je ponovna procena — isti protokol kao na početku, pa novi plan iz izmerenog.',
          },
          date,
          week: weekView(saved),
          schedule: null,
          workout: null,
          session: null,
          plannedSets: 0,
          aerobic: null,
          painQuestions: [],
          fatigue: null,
          gates: saved.gateStatus ?? [],
          reminders: remindersFor(saved),
          phase: phaseView(saved, weekIndex, repeatedNow(saved)),
        };
      }
      const block = template.blocks.find((b) => b.meta.id === located.blockId);
      if (!block) throw new NotFoundError('block', located.blockId);

      // A workout planned for an earlier day that was never started counts as missed (document 07 §2).
      await repo.abandonStale(assignment.id, date);
      const existing = await repo.inRange(assignment.id, weekStart, weekEnd);
      const todays = existing.find((w) => w.plannedOn === date);
      const done = existing
        .filter((w) => w.status === 'COMPLETED' && w.plannedOn !== date)
        .map((w) => w.sessionId);
      const strength = block.sessions
        .filter((s) => STRENGTH_TYPES.has(s.meta.primaryType))
        .map((s) => s.meta.id);
      const lastStrength = existing
        .filter(
          (w) => w.status === 'COMPLETED' && strength.includes(w.sessionId) && w.plannedOn < date,
        )
        .map((w) => weekdayOf(w.plannedOn))
        .at(-1);
      const order = template.scheduling.order.filter((id) =>
        block.sessions.some((s) => s.meta.id === id),
      );
      const schedule = scheduleWeek({
        order,
        dayMapping: assignment.dayMapping as Record<string, ReturnType<typeof weekdayOf>>,
        strengthSessions: strength,
        today: weekdayOf(date),
        done,
        lastStrengthDay: lastStrength,
        carryOverMax: template.scheduling.carryOverMax,
        dropPriority: template.scheduling.dropPriority,
      });

      // Level 3 is not a lighter week: it is two to three days with no weights at all
      // (document 13 §4). While it runs, the plan serves the mobility session instead of strength,
      // and a strength session already planned for today is dropped rather than quietly served.
      const resting = deloadResting(saved.deload, date);
      const restSession = block.sessions.find((x) => x.meta.primaryType === 'MOBILITY')?.meta.id;
      let planned = todays;
      if (resting && restSession && planned && planned.sessionId !== restSession) {
        if (planned.status === 'PLANNED') await repo.abandonPlanned(planned.id);
        planned = planned.status === 'PLANNED' ? undefined : planned;
      }
      const sessionId =
        resting && restSession && planned === undefined
          ? restSession
          : (planned?.sessionId ?? schedule.next);
      if (!sessionId) {
        return {
          date,
          week: weekView(saved),
          schedule,
          workout: null,
          session: null,
          plannedSets: 0,
          aerobic: null,
          painQuestions: painQuestions(saved.pain, date),
          fatigue: null,
          gates: saved.gateStatus ?? [],
          reminders: remindersFor(saved),
          notice: null,
          phase: phaseView(saved, weekIndex, repeatedNow(saved)),
        };
      }
      let stored = saved;
      let stateAt = assignment.stateRevision;
      // Judged and written only for the athlete's actual day. `?date=` is a window into another
      // day of the plan: replaying an old week must not open a deload proposal, and asking for a
      // date nine weeks ahead must not open a gate that is nine weeks away. The pass also re-runs
      // when the profile has moved since, so a clearance written at noon counts at noon.
      const realToday = todayIn(athlete.timezone);
      const profileAt = athlete.updatedAt.toISOString();
      const stale = stored.checkedOn !== date || stored.checkedProfileAt !== profileAt;
      if (date === realToday && stale) {
        const parameterValues = assignment.parameterValues as ParameterValues;
        const read = await assessAthleteFatigue(athleteId, stored, date, new Set(strength), {
          // Metrics count calendar weeks: an extension must not buy back a week of aerobic base,
          // and `notBeforeWeek` is a floor in real time (document 08 §3).
          weekIndex: calendarWeek,
          // The snapshot taken when the current phase began, so a restriction added in week 3
          // stops being "new" once the next phase starts. Before the first boundary, what the
          // assessment derived is the starting point.
          phaseStartFlags: stored.phase?.flagsAtStart ?? [
            ...parameterValues.flags.mobility,
            ...parameterValues.flags.restrictions,
          ],
          currentFlags: [...parameterValues.flags.mobility, ...athlete.profile.restrictions],
          clinical: athlete.profile.clinicalMeasures,
          clearances: athlete.profile.clinicianClearance,
          clearanceTrail: athlete.profile.clearanceTrail,
          zone2Window: parameterValues.zone2
            ? { floor: parameterValues.zone2.hrFloor, ceiling: parameterValues.zone2.hrCeiling }
            : undefined,
        });
        // Document 08 §3: at the end of a phase the four conditions decide whether the plan
        // moves on, or repeats the week it was judging.
        stored = checkPhase(stored, read.metrics, weekIndex, calendarWeek, date);
        // Document 08 §4: gates are decided from history, never from the calendar alone.
        const gates = evaluateGates(template.gates as GateSpec[], {
          ...read.metrics,
          ...(stored.phase?.lastTransition !== undefined
            ? { lastPhaseTransition: stored.phase.lastTransition }
            : {}),
        });
        stored = {
          ...stored,
          openGates: gates.filter((g) => g.open).map((g) => g.id),
          gateStatus: gates.map((g) => ({
            id: g.id,
            open: g.open,
            reason: g.reason,
            values: gateValues(g),
          })),
        };
        // Document 09 §3.2: a joint that has been loaded again, without pain, stops being flagged.
        for (const joint of read.quiet) {
          const flag = stored.pain?.[joint];
          if (flag)
            stored = { ...stored, pain: { ...stored.pain, [joint]: clearPain(flag, date) } };
        }
        // Document 08 §4.2: the SHORT block ends with week 10 and the next week decides what
        // follows. Re-decided once a week rather than once ever, because the gate that lets
        // intervals in at all may open late.
        stored = decideIntervals(stored, weekIndex, date);
        if (weekIndex > 1) {
          stored = withFatigue(stored, read.assessment, date);
          stored = await closeDeloadIfDone(stored, read.checkInScores, date, exercises);
        }
        stored = { ...stored, checkedOn: date, checkedProfileAt: profileAt };
        // The daily pass is a recomputation, not a decision: if somebody wrote first, their state
        // stands and the next request runs the pass again. That holds for the joint that went
        // quiet just as much as for the gates, so both halves are written best-effort (COM-67).
        await writeCarry(athlete, stored, 'BEST_EFFORT');
        stateAt =
          (await assignments.saveState(
            assignment.id,
            planOf(stored),
            ASSIGNMENT_STATE_VERSION,
            stateAt,
          )) ?? stateAt;
        // A check that failed just now repeats the week it was judging, from today (document 08
        // §3). The block is the same either way — every phase boundary sits inside one block — so
        // only the week the plan resolves moves.
        weekIndex = planWeekAt(calendarWeek, repeatedWeeks(stored.phase?.checks));
        located = locateWeek(template, weekIndex);
      }
      // Rule D decides on the week, so it runs once, when a new plan week first opens. It runs
      // after the phase check on purpose: a repeated week keeps the aerobic dose it already had.
      if (stored.aerobic?.week !== weekIndex) {
        const decided = await decideAerobicWeek(stored, {
          template,
          weekIndex,
          athleteId,
          startDate: assignment.startDate,
          parameterValues: assignment.parameterValues as ParameterValues,
        });
        if (decided) {
          stored = decided;
          stateAt =
            (await assignments.saveState(
              assignment.id,
              planOf(stored),
              ASSIGNMENT_STATE_VERSION,
              stateAt,
            )) ?? stateAt;
        }
      }
      // The check-in belongs to the session that is already running: intervals give way to Zone 2
      // below 18 (document 08 §4.2), and before the athlete starts there is nothing to read.
      const live = liveSafety(athlete, stored, exercises, planned?.checkIn ?? undefined);
      const zone2Minutes = stateZone2Minutes(stored, weekIndex);
      const state = {
        loads: stateLoads(stored),
        durations: stateDurations(stored),
        skillLevels: stateSkillLevels(stored),
        returnCaps: stateReturnCaps(stored),
        deloadActive: deloadActive(stored, date),
        ...(zone2Minutes ? { zone2Minutes } : {}),
        ...(stored.intervals ? { intervalStage: stored.intervals.stage } : {}),
        ...(stored.measured ? { measured: stored.measured } : {}),
        ...(stored.openGates ? { openGates: stored.openGates } : {}),
        ...(stored.missingEquipment ? { missingEquipment: stored.missingEquipment } : {}),
      };
      const session = resolveSession({
        template,
        blockId: located.blockId,
        weekIndex: located.weekInBlock,
        calendarWeek,
        sessionId,
        date,
        athlete: {
          parameterValues: assignment.parameterValues as ParameterValues,
          exercises,
          skills: skills as ReadonlyMap<string, SkillLadderSpec>,
          state,
          live,
        },
      });
      if (planned) {
        return {
          date,
          week: weekView(stored),
          schedule,
          workout: planned,
          session,
          plannedSets: await repo.countSets(planned.id),
          aerobic: aerobicView(stored, weekIndex),
          painQuestions: painQuestions(stored.pain, date),
          fatigue: fatigueView(stored),
          gates: stored.gateStatus ?? [],
          reminders: remindersFor(stored),
          notice: null,
          phase: phaseView(stored, weekIndex, repeatedNow(stored)),
        };
      }
      const created = await repo.createPlanned({ athleteId, assignmentId: assignment.id, session });
      if (assignment.currentWeekIndex !== weekIndex)
        await assignments.setCurrentWeek(assignment.id, weekIndex);
      return {
        date,
        week: weekView(stored),
        schedule,
        workout: created.workout,
        session,
        plannedSets: created.plannedSets,
        aerobic: aerobicView(stored, weekIndex),
        painQuestions: painQuestions(stored.pain, date),
        fatigue: fatigueView(stored),
        gates: stored.gateStatus ?? [],
        reminders: remindersFor(stored),
        notice: null,
        phase: phaseView(stored, weekIndex, repeatedNow(stored)),
      };
    },

    /**
     * GET /workouts/:id: one session as it was trained (COM-60). The sets and the aerobic block
     * come from the tables; the decisions come from the state, where `finish` wrote them under
     * this workout's id.
     */
    async workout(userId: string, workoutId: string): Promise<WorkoutDetail> {
      const workout = await load(userId, workoutId);
      const [sets, cardio, assignment] = await Promise.all([
        repo.sets(workoutId),
        repo.cardioForWorkout(workoutId),
        assignments.findById(workout.assignmentId),
      ]);
      return {
        workout,
        sets,
        cardio,
        decisions: assignment ? storedDecisions(readState(assignment.state), workoutId) : [],
      };
    },

    /**
     * GET /athletes/:id/workouts: the training log, newest first (COM-60). Keyset paging, because
     * history only grows and an offset would skip or repeat rows while it does.
     */
    async sessions(
      userId: string,
      athleteId: string,
      query: {
        from?: string | undefined;
        to?: string | undefined;
        limit?: number | undefined;
        cursor?: string | undefined;
      },
    ): Promise<{ items: WorkoutSummaryRow[]; nextCursor: string | null }> {
      await access.assertAccess(userId, athleteId);
      const limit = Math.min(Math.max(query.limit ?? 30, 1), 100);
      const cursor = decodeCursor(query.cursor);
      const items = await repo.sessions(athleteId, {
        ...(query.from ? { from: query.from } : {}),
        ...(query.to ? { to: query.to } : {}),
        ...(cursor ? { cursor } : {}),
        // One more than asked, to know whether another page exists without a second count query.
        limit: limit + 1,
      });
      const page = items.slice(0, limit);
      const last = page.at(-1);
      return {
        items: page,
        nextCursor: items.length > limit && last ? encodeCursor(last) : null,
      };
    },

    /** POST /workouts/:id/start: records the check-in and the readiness it implies (document 05 §6). */
    async start(userId: string, workoutId: string, checkIn?: CheckIn): Promise<StartResult> {
      const workout = await load(userId, workoutId);
      if (workout.status === 'COMPLETED') throw new ConflictError('workout is already finished');
      const readiness = checkIn ? readinessSignal(checkIn) : undefined;
      const started = workout.startedAt
        ? workout // idempotent: a second start keeps the original timestamp
        : await repo.start(workoutId, checkIn ?? null, new Date());
      if (workout.startedAt && checkIn) await repo.start(workoutId, checkIn, workout.startedAt);
      // A check-in is one of the two things that move the fatigue signals (document 13 §2), so
      // the reading taken earlier today no longer describes the athlete.
      if (checkIn) {
        const assignment = await assignments.findById(workout.assignmentId);
        if (assignment) {
          const state = readState(assignment.state);
          if (state.fatigue) {
            // Invalidation only: whoever wrote first has already moved the state on.
            await assignments.saveState(
              assignment.id,
              planOf({ ...state, fatigue: undefined, checkedOn: undefined }),
              ASSIGNMENT_STATE_VERSION,
              assignment.stateRevision,
            );
          }
        }
      }
      return { workout: started, readiness, sets: await repo.sets(workoutId) };
    },

    /** PUT /workouts/:id/sets/:setId: one logged set. Idempotent, so an offline retry is safe. */
    async logSet(
      userId: string,
      workoutId: string,
      setId: string,
      patch: SetPatch,
    ): Promise<SetRow> {
      const workout = await load(userId, workoutId);
      if (workout.status === 'ABANDONED') throw new ConflictError('workout was abandoned');
      const existing = await repo.findSet(workoutId, setId);
      if (!existing) throw new NotFoundError('set in workout', setId);
      if (patch.exerciseId && patch.exerciseId !== existing.exerciseId) {
        // substitution (document 09): keep the planned exercise so history stays attached to the slot
        patch.plannedExerciseId = existing.plannedExerciseId ?? existing.exerciseId;
      }
      const updated = await repo.updateSet(setId, patch);
      if (workout.status === 'COMPLETED') {
        // A correction made at home (COM-63). The record is fixed either way; the engine's verdict
        // is redone only while this session still holds the last word on that exercise — once a
        // later session has decided, the state has moved on and a fixed number cannot pull it back.
        await rejudge(userId, workout, updated.exerciseId);
        return updated;
      }
      if (!workout.startedAt) await repo.start(workoutId, workout.checkIn ?? null, new Date());
      return updated;
    },

    /**
     * POST /workouts/:id/abandon: "I had to leave" (COM-63). The sets already logged stay in the
     * record; the engine decides nothing, because half a session is evidence neither for nor
     * against a load. Whether it counts as a missed session is decided where fatigue is read.
     */
    async abandon(userId: string, workoutId: string): Promise<WorkoutRow> {
      const workout = await load(userId, workoutId);
      if (workout.status === 'COMPLETED') throw new ConflictError('workout is already finished');
      if (workout.status === 'ABANDONED') return workout;
      const abandoned = await repo.abandon(workoutId, new Date());
      // Today's fatigue reading may have counted on this session; it is read again tomorrow.
      const assignment = await assignments.findById(workout.assignmentId);
      if (assignment) {
        const state = readState(assignment.state);
        if (state.checkedOn !== undefined) {
          await assignments.saveState(
            assignment.id,
            planOf({ ...state, checkedOn: undefined }),
            ASSIGNMENT_STATE_VERSION,
            assignment.stateRevision,
          );
        }
      }
      return abandoned;
    },

    /** POST /workouts/:id/cardio: the aerobic block of a session (document 06 §7 reads these). */
    async logCardio(userId: string, workoutId: string, body: CardioInput): Promise<{ id: string }> {
      const workout = await load(userId, workoutId);
      return repo.insertCardio({
        athleteId: workout.athleteId,
        workoutId,
        performedOn: workout.plannedOn,
        ...body,
      });
    },

    /**
     * POST /workouts/:id/pain: records the report and folds it into the joint's flag, which
     * outlives this session (document 09 §3.2, §4). A knee report comes back with the five
     * red-flag questions the athlete must answer (document 09 §5).
     */
    async reportPain(userId: string, workoutId: string, body: PainInput): Promise<PainResult> {
      const workout = await load(userId, workoutId);
      const assignment = await assignments.findById(workout.assignmentId);
      if (!assignment) throw new NotFoundError('assignment', workout.assignmentId);
      // The id is the client's, when it sends one: a report that times out and is retried is the
      // same report, on the same rung of the ladder, folded into the flag once (COM-55).
      const reportId = body.reportId ?? randomUUID();
      // The ladder takes one step per set, so this report's step is decided by the ones before it.
      const stepsTaken = await repo.painReportCount(workoutId, body.joint, reportId);
      const inserted = await repo.insertPain({
        id: reportId,
        athleteId: workout.athleteId,
        workoutId,
        ...body,
      });

      const exercises = await content.exercises();
      const exercise = body.exerciseId ? exercises.get(body.exerciseId) : undefined;
      const currentKg = body.exerciseId
        ? await repo.lastLoggedKg(workoutId, body.exerciseId)
        : undefined;
      const ladder = painLadderStep({
        class: body.class as PainClass,
        severity: body.severity,
        joint: body.joint,
        stepsTaken,
        ...(currentKg !== undefined && currentKg !== null ? { currentKg } : {}),
        ...(exercise ? { step: { mode: exercise.stepMode, kg: exercise.stepKg } } : {}),
        ...(exercise ? { pattern: exercise.pattern } : {}),
      });

      const athlete = await access.assertAccess(userId, workout.athleteId);
      let state = engineState(assignment, athlete);
      const before = state;
      // The load that hurt is the last working weight the return of document 09 §10 comes back to.
      if (
        ladder.raisesFlag &&
        body.exerciseId &&
        currentKg !== undefined &&
        currentKg !== null &&
        currentKg > 0
      ) {
        state = rememberWorkingLoad(state, body.exerciseId, currentKg);
      }
      const flag = applyPainReport(state.pain?.[body.joint], {
        id: reportId,
        joint: body.joint,
        class: body.class as PainClass,
        severity: body.severity,
        ...(body.exerciseId ? { exerciseId: body.exerciseId } : {}),
        on: workout.plannedOn,
      });
      // Only write when something actually changed. `saveState` replaces the whole document, so
      // a report that changes nothing (effort, mild DOMS) must not race a `finish` that is
      // writing the session's decisions into the same row.
      const changed = flag !== undefined || state !== before;
      if (flag) state = { ...state, pain: { ...state.pain, [body.joint]: flag } };
      if (changed) {
        // The flag first, the plan second (COM-67): a repeat of a lost race re-applies the same
        // report — `reportId` makes it idempotent — while the reverse order could lose the flag.
        await writeCarry(athlete, state);
        // A gate decided this morning must not survive pain reported this afternoon.
        await writeState(
          assignment.id,
          { ...state, checkedOn: undefined },
          assignment.stateRevision,
        );
      }
      // Document 09 §9.6: the knee opens the five questions on **every** report, whatever the
      // class. Giving way, locking and swelling travel with mild discomfort just as readily as
      // with sharp pain, and screening them is the whole point of the list.
      const knee = body.joint.startsWith('knee');
      return {
        id: inserted.id,
        flag,
        ladder,
        // Step 2 says "we swap the exercise"; this says which one, by asking the resolver what it
        // would put there now that the flag stands (document 09 §7). Naming it is the difference
        // between an instruction and a riddle.
        substitute:
          ladder.action === 'SUBSTITUTE' && body.exerciseId
            ? await substituteOf({
                workout,
                assignment,
                athlete,
                state,
                exerciseId: body.exerciseId,
                content,
              })
            : null,
        redFlagQuestions: knee ? KNEE_RED_FLAG_QUESTIONS.map((q) => ({ ...q })) : undefined,
      };
    },

    /**
     * POST /athletes/:id/deload — the athlete answers the proposal (document 13 §4). Accepting
     * starts a seven-day window; deferring moves it up to three days, after which the proposal
     * comes back if the signals still stand; ending it closes the window early.
     */
    async answerDeload(
      userId: string,
      athleteId: string,
      action: 'ACCEPT' | 'DEFER' | 'END',
    ): Promise<{ deload: DeloadState | null; message: string }> {
      const athlete = await access.assertAccess(userId, athleteId);
      const assignment = await assignments.active(athleteId);
      if (!assignment) throw new NotFoundError('active assignment for athlete', athleteId);
      const state = engineState(assignment, athlete);
      const open = state.deload;
      if (!open || open.status === 'DONE')
        throw new NotFoundError('open deload for athlete', athleteId);
      const today = todayIn(athlete.timezone);

      const deload: DeloadState =
        action === 'ACCEPT'
          ? { ...open, status: 'ACTIVE', startedOn: today }
          : action === 'DEFER'
            ? { ...open, deferredTo: addDays(today, DELOAD_DEFER_DAYS) }
            : { ...open, status: 'DONE' };
      await writeState(assignment.id, { ...state, deload }, assignment.stateRevision);
      return {
        deload: deload.status === 'DONE' ? null : deload,
        message:
          action === 'ACCEPT'
            ? 'Laka nedelja kreće od sledeće sesije snage: −10% težine, manje serija, bicikl lagano.'
            : action === 'DEFER'
              ? `Odloženo do ${addDays(today, DELOAD_DEFER_DAYS)}. Ako signali ostanu, predlog se vraća.`
              : 'Laka nedelja je zatvorena. Plan se vraća na 95% prethodne težine.',
      };
    },

    /**
     * POST /athletes/:id/pain/:joint/answer — the 24–48 h question and the seven-day review
     * (document 09 §3.1, §4.4). A quiet joint clears the flag and starts the return of §10;
     * a joint that still hurts moves the escalation counter.
     */
    async answerPainQuestion(
      userId: string,
      athleteId: string,
      joint: string,
      answer: string,
      dateParam?: string,
    ): Promise<PainAnswerView> {
      const athlete = await access.assertAccess(userId, athleteId);
      const assignment = await assignments.active(athleteId);
      if (!assignment) throw new NotFoundError('active assignment for athlete', athleteId);
      let state = engineState(assignment, athlete);
      // `hasOwn` so a joint named `__proto__` cannot reach through to Object.prototype.
      const flag = Object.hasOwn(state.pain ?? {}, joint) ? state.pain?.[joint] : undefined;
      if (!flag) throw new NotFoundError('pain flag for joint', joint);
      // The plan's day, exactly as `GET /workouts/today` reads it; production never passes one.
      const today = dateParam ?? todayIn(athlete.timezone);

      // Only a question that actually stands can be answered, and the answer has to match the
      // question that was asked. Without both checks a client could clear a flag the same second
      // it was raised, or have "it passed" recorded as "it still hurts" (document 09 §3.1, §4.4).
      const pending = painQuestions({ [joint]: flag }, today)[0];
      if (!pending) {
        throw new AppError(
          409,
          'CONFLICT',
          `za ${joint} trenutno nema pitanja na koje se odgovara`,
        );
      }
      const expected =
        pending.kind === 'FOLLOW_UP' ? ['GONE', 'BETTER', 'SAME', 'WORSE'] : ['YES', 'NO'];
      if (!expected.includes(answer)) {
        throw new AppError(
          400,
          'VALIDATION',
          `pitanje za ${joint} očekuje ${expected.join(' | ')}, stiglo je ${answer}`,
        );
      }

      const result =
        pending.kind === 'FOLLOW_UP'
          ? answerFollowUp(flag, answer as PainFollowUpAnswer, today)
          : answerReview(flag, answer === 'YES', today);

      state = { ...state, pain: { ...state.pain, [joint]: result.flag } };
      let returning: string[] = [];
      let withoutCeiling: string[] = [];
      if (result.returnPlan) {
        // Only what the flag actually covered comes back under a ceiling. Taking 15% off every
        // exercise in the library that loads the joint would lower squat, deadlift, lunge and
        // press at once, including lifts that never hurt.
        const covered =
          flag.status === 'PENDING'
            ? flag.exerciseIds
            : [...(await content.exercises()).values()]
                .filter((e) => loadsJoint(e, joint))
                .map((e) => e.id)
                .filter((id) => state.exercises[id] !== undefined);
        const started = startPainReturn(state, covered, result.returnPlan);
        state = started.state;
        returning = started.capped;
        withoutCeiling = started.uncapped;
      }
      // The answer moves the flag, and the flag is the athlete's; the plan only carries the
      // ceilings the return brought with it (document 09 §10).
      await writeCarry(athlete, state);
      await writeState(assignment.id, state, assignment.stateRevision);
      return {
        flag: result.flag,
        returnPlan: result.returnPlan ?? null,
        /** Exercises that come back under a ceiling, and those the engine has no weight for. */
        returning,
        withoutCeiling,
        professional: result.professional,
        message: result.message,
      };
    },

    /**
     * POST /workouts/:id/red-flags: the answers to the knee questions. Any yes stops lower-body
     * work until a clinician clears it (document 09 §5); nothing here expires on its own.
     */
    async answerRedFlags(
      userId: string,
      workoutId: string,
      joint: string,
      answers: string[],
    ): Promise<RedFlagResult> {
      const workout = await load(userId, workoutId);
      const assignment = await assignments.findById(workout.assignmentId);
      if (!assignment) throw new NotFoundError('assignment', workout.assignmentId);
      const athlete = await access.assertAccess(userId, workout.athleteId);
      const state = engineState(assignment, athlete);
      const flag = raiseRedFlag(joint, answers, workout.plannedOn);
      if (!flag)
        return {
          raised: false,
          message: 'Nema crvenih zastavica. Nastavljamo po planu, uz oprez.',
        };
      const raised: AssignmentState = {
        ...state,
        redFlags: { ...state.redFlags, [joint]: flag },
        checkedOn: undefined,
      };
      // Nothing but a clinician clears this, and no new program either (COM-67).
      await writeCarry(athlete, raised);
      // The day's gates were decided before this answer; they have to be decided again.
      await writeState(assignment.id, raised, assignment.stateRevision);
      return {
        raised: true,
        flag,
        message:
          'Danas nema vežbi za noge. Gornji deo i bicikl mogu ako su bez bola. ' +
          'Preporučujemo pregled kod fizioterapeuta ili ortopeda. Aplikacija ne procenjuje uzrok bola.',
      };
    },

    /**
     * POST /workouts/:id/finish: the only place the engine writes. For every slot with a rule,
     * `decide()` runs against the sets as logged and its answer is folded into the assignment
     * state (next load, target reps, the reason the athlete sees). Idempotent: finishing twice
     * returns the decisions already stored for this workout.
     */
    async finish(userId: string, workoutId: string, note?: string): Promise<FinishResult> {
      const workout = await load(userId, workoutId);
      const assignment = await assignments.findById(workout.assignmentId);
      if (!assignment) throw new NotFoundError('assignment', workout.assignmentId);
      const athlete = await access.assertAccess(userId, workout.athleteId);
      let state = engineState(assignment, athlete);

      if (workout.status === 'COMPLETED') {
        return { workout, decisions: storedDecisions(state, workoutId), alreadyFinished: true };
      }
      // Abandoned means "I had to leave": nothing here is evidence, and finishing it later would
      // let half a session set next week's loads (COM-63).
      if (workout.status === 'ABANDONED') throw new ConflictError('workout was abandoned');

      const judged = await judgeSession({ userId, workout, assignment, state });
      state = judged.state;
      const { decisions, planned, sets } = judged;
      const parameterValues = assignment.parameterValues as ParameterValues;
      const at = new Date();

      // The re-assessment measures where the athlete is now, and that is newer than the numbers
      // the assignment froze on day one (document 05 §7, document 08 §6).
      if (workout.phase === 'ASSESSMENT') {
        state = await recordAssessment(state, workout, sets, parameterValues);
      }

      // An interval session only counts towards SHORT → LONG if it really ran intervals: the
      // same Saturday can be Zone 2 instead (document 08 §4.2), and that says nothing about how
      // the athlete handles the hard version.
      if (planned.sections.some((section) => section.slots.some((slot) => slot.intervals))) {
        const cardio = await repo.cardioForWorkout(workoutId);
        const logged = {
          on: workout.plannedOn,
          rpe: cardio.find((c) => c.rpe !== null)?.rpe ?? null,
        };
        state = {
          ...state,
          intervals: {
            stage: state.intervals?.stage ?? 'SHORT',
            ...state.intervals,
            sessions: [...(state.intervals?.sessions ?? []), logged].slice(-4),
          },
        };
      }

      // A session can move a skill ladder, and that outlives the plan (COM-67).
      await writeCarry(athlete, state);
      // The session that just ended moved the signals, so today's reading is stale (document 13 §2).
      await writeState(
        assignment.id,
        { ...state, fatigue: undefined, checkedOn: undefined },
        assignment.stateRevision,
      );
      const finished = await repo.finish(workoutId, at, note);
      return { workout: finished, decisions, alreadyFinished: false };
    },

    /** GET /athletes/:id/exercises/:exerciseId/history: what I did last time, and the e1RM trend. */
    async history(
      userId: string,
      athleteId: string,
      exerciseId: string,
      limit = 10,
    ): Promise<HistoryResult> {
      await access.assertAccess(userId, athleteId);
      const rows = await repo.history(athleteId, exerciseId, limit);
      const sessions = groupSessions(rows);
      const trend = sessions
        .map((s) => ({ date: s.date, e1rm: s.e1rm }))
        .filter((p): p is { date: string; e1rm: number } => p.e1rm !== null);
      const best = sessions.reduce<HistorySession['sets'][number] | null>((acc, session) => {
        for (const set of session.sets) {
          if (set.e1rm === null) continue;
          if (acc === null || (acc.e1rm ?? 0) < set.e1rm) acc = set;
        }
        return acc;
      }, null);
      return { exerciseId, sessions, e1rmTrend: trend, best };
    },
  };

  async function load(userId: string, workoutId: string): Promise<WorkoutRow> {
    const workout = await repo.findById(workoutId);
    if (!workout) throw new NotFoundError('workout', workoutId);
    await access.assertAccess(userId, workout.athleteId);
    return workout;
  }
}
export type WorkoutService = ReturnType<typeof workoutService>;

export interface WorkoutDetail {
  workout: WorkoutRow;
  sets: SetRow[];
  cardio: { minutes: number; rpe: number | null; driftPct: number | null }[];
  decisions: ExerciseDecision[];
}

/** Opaque to the client, and deliberately so: it is a position, not a page number. */
function encodeCursor(row: { plannedOn: string; id: string }): string {
  return Buffer.from(`${row.plannedOn}|${row.id}`).toString('base64url');
}

function decodeCursor(cursor: string | undefined): { plannedOn: string; id: string } | undefined {
  if (!cursor) return undefined;
  const [plannedOn, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  if (!plannedOn || !id)
    throw new AppError(400, 'VALIDATION', 'cursor is not a position this list handed out');
  return { plannedOn, id };
}

export interface StartResult {
  workout: WorkoutRow;
  readiness: ReadinessResult | undefined;
  sets: SetRow[];
}

export interface CardioInput {
  exerciseId: string;
  minutes: number;
  slotIndex?: number | undefined;
  avgHr?: number | undefined;
  maxHr?: number | undefined;
  minutesInZone?: number | undefined;
  hrFirstHalf?: number | undefined;
  hrSecondHalf?: number | undefined;
  distanceM?: number | undefined;
  avgWatts?: number | undefined;
  rpe?: number | undefined;
  note?: string | undefined;
}

export interface PainAnswerView {
  flag: PainFlag;
  returnPlan: PainReturnPlan | null;
  /** Exercises coming back with a load ceiling on the first session (document 09 §10). */
  returning: string[];
  /** Exercises the engine has no recorded weight for, so no ceiling could be set. */
  withoutCeiling: string[];
  professional: boolean;
  message: string;
}

export interface PainResult {
  id: string;
  /** The joint's flag after this report; absent when the class does not raise one. */
  flag: PainFlag | undefined;
  /** What to do with the rest of today for this joint (document 09 §3). */
  ladder: PainLadderStep;
  /** Step 2 of the ladder: the exercise that replaces the one that hurt (document 09 §7). */
  substitute?: { exerciseId: string; nameSr: string } | null | undefined;
  /** Present for knee reports: the five questions that decide a red flag (document 09 §5). */
  redFlagQuestions?: { id: string; text: string }[] | undefined;
}

export interface RedFlagResult {
  raised: boolean;
  flag?: RedFlag | undefined;
  message: string;
}

export interface PainInput {
  joint: string;
  class: string;
  severity: number;
  exerciseId?: string | undefined;
  exerciseSetId?: string | undefined;
  note?: string | undefined;
  /** The client's own id for this report; a retry with the same id changes nothing (COM-55). */
  reportId?: string | undefined;
}

export interface ExerciseDecision extends Decision {
  exerciseId: string;
  sectionType: string;
}

export interface FinishResult {
  workout: WorkoutRow;
  decisions: ExerciseDecision[];
  /** True when the workout was already COMPLETED and the stored decisions came back unchanged. */
  alreadyFinished: boolean;
}

export interface HistorySession {
  date: string;
  workoutId: string;
  /** Best estimated 1RM of the session, when any set qualifies (RPE ≥ 7, ≤ 8 reps). */
  e1rm: number | null;
  sets: {
    setIndex: number;
    reps: number | null;
    kg: number | null;
    rpe: number | null;
    completed: boolean;
    e1rm: number | null;
  }[];
}

export interface HistoryResult {
  exerciseId: string;
  sessions: HistorySession[];
  e1rmTrend: { date: string; e1rm: number }[];
  best: HistorySession['sets'][number] | null;
}

/** Rule C target: the running one from the state, else the seconds or metres the plan showed. */
function targetDurationOf(
  state: AssignmentState,
  exerciseId: string,
  first: SetRow | undefined,
): number | undefined {
  return (
    state.exercises[exerciseId]?.targetDuration ??
    first?.plannedSeconds ??
    first?.plannedMeters ??
    undefined
  );
}

/**
 * Rule E input (document 06 §8): the ladder from the content, and where the athlete stands on
 * it. The level comes from the engine state, then from the level the assessment derived, then
 * from the bottom of the ladder; the counters start empty for a ladder never trained before.
 */
function skillInput(
  rule: SlotRule,
  skills: ReadonlyMap<string, SkillLadderSpec>,
  state: AssignmentState,
  pv: ParameterValues,
  window: { weekIndex: number; testable: boolean },
): { skill: NonNullable<Parameters<typeof decide>[0]['skill']> } | undefined {
  const r = rule.progression;
  if (r.type !== 'skill_level') return undefined;
  const ladder = skills.get(r.skillId);
  if (!ladder) return undefined;
  const stored = state.skills?.[r.skillId];
  const level =
    stored?.level ?? rule.skillLevel ?? pv.skillLevels[r.skillId] ?? ladder.levels[0]?.levelId ?? 1;
  return {
    skill: {
      ladder: ladder.levels,
      state: { ...stored, level },
      weekIndex: window.weekIndex,
      testable: window.testable,
    },
  };
}

/**
 * Applies the freeze window a hard decrease set: no programmed step while it lasts (document 06
 * §4). A week that repeats because a phase did not close is frozen for the same reason
 * (document 08 §3): it runs "with the same parameters", and a programmed step would make the
 * repeat heavier than the week it is repeating.
 */
function engineRule(
  rule: SlotRule,
  freezeUntilWeek: number | undefined,
  weekIndex: number,
  repeatedWeek = false,
): Parameters<typeof decide>[0]['rule'] {
  const r = rule.progression;
  if (r.type !== 'rpe_based') return r as Parameters<typeof decide>[0]['rule'];
  if (repeatedWeek) return { ...r, programmedStep: false };
  if (freezeUntilWeek !== undefined && weekIndex < freezeUntilWeek) {
    return { ...r, programmedStep: false };
  }
  return r as Parameters<typeof decide>[0]['rule'];
}

function plannedRepsOf(rule: SlotRule): number | readonly [number, number] {
  const reps = rule.prescription.reps;
  if (typeof reps === 'number') return reps;
  if (Array.isArray(reps)) return reps as [number, number];
  return 1;
}

/**
 * Rule F (document 06 §9) needs the old working weight, the load at the end of week 2 and how
 * many weeks in a row landed above target. It only applies to RETURNING athletes from week 3.
 */
function retrainingFor(
  pv: ParameterValues,
  state: AssignmentState,
  exerciseId: string,
  planWeek: number,
): { retraining: NonNullable<Parameters<typeof decide>[0]['retraining']> } | undefined {
  if (pv.trainingStatus !== 'RETURNING_AFTER_BREAK' || planWeek < 3) return undefined;
  const old = pv.oldWorkingLoads?.[exerciseId];
  const week2Kg = state.exercises[exerciseId]?.week2Kg;
  if (!old || week2Kg === undefined || pv.retrainingWeeks === undefined) return undefined;
  return {
    retraining: {
      oldWorkingKg: old.kg,
      week2Kg,
      retrainingWeeks: pv.retrainingWeeks,
      consecutiveWeeksOverTarget: state.exercises[exerciseId]?.weeksAboveTarget ?? 0,
    },
  };
}

/** Week of the plan (across blocks) from a block-relative week, for rules that count from day 1. */
function planWeekOf(template: ProgramTemplate, blockId: string, weekInBlock: number): number {
  let offset = 0;
  for (const block of template.blocks) {
    if (block.meta.id === blockId) return offset + weekInBlock;
    offset += block.meta.weeks;
  }
  return weekInBlock;
}

function storedDecisions(state: AssignmentState, workoutId: string): ExerciseDecision[] {
  return Object.entries(state.exercises)
    .filter(([, e]) => e.last?.workoutId === workoutId)
    .map(([exerciseId, e]) => ({
      exerciseId,
      sectionType: '',
      action: e.last?.action ?? 'HOLD',
      reason: e.last?.reason ?? '',
      ...(e.nextKg !== undefined ? { nextKg: e.nextKg } : {}),
      ...(e.targetReps !== undefined ? { targetReps: e.targetReps } : {}),
    }));
}

function groupSessions(rows: HistorySetRow[]): HistorySession[] {
  const byWorkout = new Map<string, HistorySession>();
  for (const row of rows) {
    let session = byWorkout.get(row.workoutId);
    if (!session) {
      session = { date: row.plannedOn, workoutId: row.workoutId, e1rm: null, sets: [] };
      byWorkout.set(row.workoutId, session);
    }
    const estimate =
      row.actualKg !== null && row.actualReps !== null && row.rpe !== null
        ? e1rm(row.actualKg, row.actualReps, row.rpe)
        : null;
    session.sets.push({
      setIndex: row.setIndex,
      reps: row.actualReps,
      kg: row.actualKg,
      rpe: row.rpe,
      completed: row.completed,
      e1rm: estimate,
    });
    if (estimate !== null && (session.e1rm === null || session.e1rm < estimate))
      session.e1rm = estimate;
  }
  return [...byWorkout.values()];
}

/**
 * What the plan puts in place of an exercise now that its joint carries a flag (document 09 §7).
 * Asked of the resolver rather than computed again here: the substitute the athlete will see
 * tomorrow and the one named today must be the same exercise.
 */
async function substituteOf(input: {
  workout: WorkoutRow;
  assignment: AssignmentRow;
  athlete: AthleteRow;
  state: AssignmentState;
  exerciseId: string;
  content: ContentCache;
}): Promise<{ exerciseId: string; nameSr: string } | null> {
  const [template, exercises, skills] = await Promise.all([
    input.content.template(input.assignment.templateId, input.assignment.templateVersion),
    input.content.exercises(),
    input.content.skills(),
  ]);
  const { session } = resolveDetailed({
    template,
    blockId: input.workout.blockId,
    weekIndex: input.workout.weekIndex,
    sessionId: input.workout.sessionId,
    date: input.workout.plannedOn,
    athlete: {
      parameterValues: input.assignment.parameterValues as ParameterValues,
      exercises,
      skills: skills as ReadonlyMap<string, SkillLadderSpec>,
      state: {
        loads: stateLoads(input.state),
        durations: stateDurations(input.state),
        skillLevels: stateSkillLevels(input.state),
        returnCaps: stateReturnCaps(input.state),
        ...(input.state.openGates ? { openGates: input.state.openGates } : {}),
      },
      live: liveSafety(input.athlete, input.state, exercises),
    },
  });
  const slot = session.sections
    .flatMap((section) => section.slots)
    .find((s) => s.substitutedFor === input.exerciseId);
  if (!slot) return null;
  return {
    exerciseId: slot.exerciseId,
    nameSr: exercises.get(slot.exerciseId)?.nameSr ?? slot.exerciseId,
  };
}

/**
 * The four conditions at a phase boundary (document 08 §3), run once per boundary. A phase that
 * passes records the transition, which gates may name as a criterion; one that does not records
 * why and counts the extension, and the third failure asks for a reassessment.
 */
function checkPhase(
  state: AssignmentState,
  metrics: MetricInput,
  planWeek: number,
  calendarWeek: number,
  today: string,
): AssignmentState {
  const transition = transitionAt(planWeek);
  if (transition === undefined) return state;
  if (state.phase?.lastTransition === transition) return state;
  const checks = state.phase?.checks ?? {};
  const attempt = checks[transition];
  // Once a day, not once per request: re-running on every call counted a new extension each time
  // and reached "reassess" within minutes. Once a **day** still gives the athlete the rest of the
  // week to close the phase, instead of one shot on whichever morning they first opened the plan.
  if (attempt?.checkedOn === today) return state;

  const failedWeeks = attempt?.failedWeeks ?? [];
  const result = checkPhaseTransition(metrics, failedWeeks.length);
  if (result.ok) {
    return {
      ...state,
      phase: {
        lastTransition: transition,
        checks: { ...checks, [transition]: { checkedOn: today, failedWeeks } },
        // The new phase starts from today's flags; anything added after this is new.
        flagsAtStart: [...metrics.flagsNow],
        reason: result.reason,
      },
    };
  }
  return {
    ...state,
    phase: {
      ...(state.phase?.lastTransition !== undefined
        ? { lastTransition: state.phase.lastTransition }
        : {}),
      ...(state.phase?.flagsAtStart ? { flagsAtStart: state.phase.flagsAtStart } : {}),
      checks: {
        ...checks,
        [transition]: {
          checkedOn: today,
          // The calendar week the failure costs, which is the week that now repeats the plan.
          // A third failure records nothing: two extensions is the cap, and counting a third
          // would push the plan week backwards instead of asking for a reassessment.
          failedWeeks:
            result.action !== 'EXTEND' || failedWeeks.includes(calendarWeek)
              ? failedWeeks
              : [...failedWeeks, calendarWeek],
        },
      },
      reason: result.reason,
    },
  };
}

/** Interval sessions of the SHORT block that the promotion may read (document 08 §4.2). */
const INTERVAL_WINDOW_DAYS = 14;
/** One session a week over the two SHORT weeks. */
const INTERVAL_SHORT_SESSIONS = 2;

/**
 * SHORT → LONG (document 08 §4.2), run when a plan week opens. Only sessions that really ran
 * intervals count: a Saturday that fell back to Zone 2 because of a low check-in is not evidence
 * that the athlete handled the hard version.
 */
function decideIntervals(state: AssignmentState, planWeek: number, today: string): AssignmentState {
  if (planWeek <= INTERVAL_STAGE_WEEK) return state;
  const current = state.intervals;
  if (current?.stage === 'LONG' || current?.decidedWeek === planWeek) return state;

  const sessions = (current?.sessions ?? [])
    .filter((s) => daysBetween(s.on, today) <= INTERVAL_WINDOW_DAYS)
    .map((s) => ({ completed: true, rpe: s.rpe }));
  // Nothing to judge yet: the gate may have opened late, and locking the plan to SHORT because
  // the block never happened would keep it there for the rest of the macrocycle.
  if (sessions.length === 0) return state;

  const knee = [...painfulJoints(state), ...activeRedFlagJoints(state)].some((joint) =>
    joint.startsWith('knee'),
  );
  const result = decideStage({
    stage: current?.stage ?? 'SHORT',
    sessions,
    planned: INTERVAL_SHORT_SESSIONS,
    kneeFlag: knee,
  });
  return {
    ...state,
    intervals: {
      ...current,
      stage: result.stage,
      decidedOn: today,
      decidedWeek: planWeek,
      reason: result.reason,
    },
  };
}

/**
 * A deload has to end on its own (document 13 §4, §5). Seven days and three check-ins at 18 or
 * above close it, and every exercise comes back at 95% of the weight it had before — never above
 * what the plan already had pending, so a week of rest cannot turn into a jump. Ten days without
 * recovery escalates instead of quietly running forever.
 */
async function closeDeloadIfDone(
  state: AssignmentState,
  checkInScores: number[],
  today: string,
  exercises: ReadonlyMap<string, Exercise>,
): Promise<AssignmentState> {
  const deload = state.deload;
  if (deload?.status !== 'ACTIVE' || !deload.startedOn) return state;
  const days = daysBetween(deload.startedOn, today);
  const since = checkInScores.slice(-Math.max(days, 0) || undefined);

  // Level 3 leaves through level 2, never straight back to the plan (document 13 §4): the athlete
  // who needed three days without weights does not return to full training on day four.
  if (deload.level === 3) {
    const back = deloadLevel3Exit({
      days,
      checkInScores: since,
      newPainFlag: Object.values(state.pain ?? {}).some(
        (flag) => flag.status !== 'CLEARED' && flag.setAt >= (deload.startedOn as string),
      ),
    });
    if (!back.toLevel2) {
      return back.reason === deload.reason
        ? state
        : { ...state, deload: { ...deload, reason: back.reason } };
    }
    return {
      ...state,
      deload: { ...deload, level: 2, startedOn: today, reason: back.reason },
    };
  }

  const exit = deloadExit({ checkInScores: since, days });

  if (exit.escalate) {
    // The rest starts today, not when the light week did: `deloadResting` counts from `startedOn`.
    return {
      ...state,
      deload: { ...deload, level: 3, startedOn: today, reason: exit.reason },
    };
  }
  if (!exit.done) return state;

  const returned = { ...state.exercises };
  for (const [id, entry] of Object.entries(returned)) {
    if (entry.nextKg === undefined) continue;
    const exercise = exercises.get(id);
    if (!exercise) continue;
    returned[id] = {
      ...entry,
      nextKg: deloadReturnLoad({
        lastLiftedKg: entry.nextKg,
        pendingKg: entry.nextKg,
        step: {
          mode: exercise.stepMode,
          ...(exercise.stepKg !== undefined ? { kg: exercise.stepKg } : {}),
        },
      }),
      // Document 13 §5: the week back has no programmed step; Rule A decides from the RPE.
      freezeStepUntilWeek: undefined,
    };
  }
  return {
    ...state,
    exercises: returned,
    deload: { ...deload, status: 'DONE', reason: exit.reason },
  };
}

/**
 * Folds today's reading into the state and, at level 2 or 3, opens a deload proposal. The athlete
 * accepts or defers it (document 13 §4); the engine never starts one behind their back, because
 * a week of lighter work is a decision about their life, not only their training.
 */
function withFatigue(
  state: AssignmentState,
  assessment: FatigueAssessment,
  today: string,
): AssignmentState {
  const next: AssignmentState = {
    ...state,
    fatigue: {
      on: today,
      score: assessment.score,
      level: assessment.level,
      signals: assessment.signals,
      message: assessment.message,
    },
  };
  if (assessment.level < 2) return next;
  const open = state.deload;
  if (open && open.status !== 'DONE') {
    // A standing answer stays the athlete's, but not at a level the signals have outgrown
    // (document 13 §3, §4). A proposal is raised where it stands; a light week that is already
    // running turns into the rest, starting today — that is the "koleno se javilo dva puta" case.
    if (assessment.level === 3 && open.level === 2) {
      return {
        ...next,
        deload:
          open.status === 'PROPOSED'
            ? {
                ...open,
                level: 3,
                proposedOn: today,
                signals: assessment.signals,
                reason: assessment.message,
              }
            : {
                ...open,
                level: 3,
                status: 'ACTIVE',
                startedOn: today,
                signals: assessment.signals,
                reason: assessment.message,
              },
      };
    }
    return next;
  }
  return {
    ...next,
    deload: {
      level: assessment.level === 3 ? 3 : 2,
      status: 'PROPOSED',
      proposedOn: today,
      signals: assessment.signals,
      reason: assessment.message,
    },
  };
}

function phaseView(
  state: AssignmentState,
  weekIndex: number,
  repeated: boolean,
): TodayResult['phase'] {
  const phase = state.phase;
  if (!phase?.reason) return null;
  // A repeated week is still working towards the boundary it failed: week 8 run a second time is
  // attempting "8->9", not nothing. Without the shift the athlete would be told the plan is
  // mid-phase while the whole reason for the week is the transition it did not make.
  const attempting = transitionAt(weekIndex + (repeated ? 1 : 0)) ?? null;
  const failed = attempting ? (phase.checks?.[attempting]?.failedWeeks.length ?? 0) : 0;
  return {
    lastTransition: phase.lastTransition ?? null,
    attempting,
    extensions: failed,
    reason: phase.reason,
  };
}

function fatigueView(state: AssignmentState): FatigueView | null {
  if (!state.fatigue) return null;
  return {
    score: state.fatigue.score,
    level: state.fatigue.level,
    signals: state.fatigue.signals,
    message: state.fatigue.message,
    deload: state.deload && state.deload.status !== 'DONE' ? state.deload : null,
  };
}

/** The weekly Zone 2 decision for `week`, when the rule made one (document 06 §7, §11). */
function aerobicView(state: AssignmentState, week: number): AerobicWeekView | null {
  if (state.aerobic?.week !== week) return null;
  const last = state.aerobic.history?.at(-1);
  if (!last) return null;
  return { minutes: state.aerobic.minutes, action: last.action, reason: last.reason };
}

/**
 * Minutes of a cardio session that were inside the Zone 2 window. A wearable that reports them is
 * believed; otherwise the session counts whole or not at all by its average heart rate, which is
 * the most a single number supports. Without a window nothing can be judged, so nothing counts.
 */
export function zoneMinutes(
  row: { minutes: number; avgHr: number | null; minutesInZone: number | null },
  window: { floor: number; ceiling: number } | undefined,
): number {
  if (row.minutesInZone !== null) return Math.min(row.minutesInZone, row.minutes);
  if (window === undefined || row.avgHr === null) return 0;
  return row.avgHr >= window.floor && row.avgHr <= window.ceiling ? row.minutes : 0;
}

/** Zone 2 minutes the plan asks for in a plan week, per session id. */
export function planZone2Minutes(
  template: ProgramTemplate,
  weekIndex: number,
): Record<string, number> {
  const located = locateWeek(template, weekIndex);
  if (located.kind === 'COMPLETED') return {};
  const block = template.blocks.find((b) => b.meta.id === located.blockId);
  const week = block?.weeks.find((w) => w.index === located.weekInBlock);
  return { ...(week?.zone2Minutes ?? {}) };
}

/** The `aerobic_zone2` parameters the plan set, from the first Zone 2 slot that carries them. */
export function planAerobicParams(
  template: ProgramTemplate,
  weekIndex: number,
): { weeklyCapPct?: number; maxMinutesPerSession?: number; maxRpe?: number } {
  const located = locateWeek(template, weekIndex);
  const block = template.blocks.find((b) => b.meta.id === located.blockId);
  for (const session of block?.sessions ?? []) {
    for (const section of session.sections) {
      for (const slot of section.slots ?? []) {
        const rule = slot.progression;
        if (rule.type === 'aerobic_zone2') {
          return {
            weeklyCapPct: rule.weeklyCapPct,
            maxMinutesPerSession: rule.maxMinutesPerSession,
            maxRpe: rule.maxRpe,
          };
        }
      }
    }
  }
  return {};
}

/** Plan week (1-based) → block and week within it; blocks are consecutive (document 15 §2). */
export function locateWeek(
  template: ProgramTemplate,
  weekIndex: number,
): { blockId: string; weekInBlock: number; kind: 'TRAINING' | 'ASSESSMENT' | 'COMPLETED' } {
  let offset = 0;
  for (const block of template.blocks) {
    if (weekIndex <= offset + block.meta.weeks) {
      return {
        blockId: block.meta.id,
        weekInBlock: weekIndex - offset,
        kind: block.type === 'ASSESSMENT' ? 'ASSESSMENT' : 'TRAINING',
      };
    }
    offset += block.meta.weeks;
  }
  const last = template.blocks.at(-1);
  return { blockId: last?.meta.id ?? '', weekInBlock: 0, kind: 'COMPLETED' };
}

/**
 * Safety facts read fresh on every resolve (COM-47): restrictions and clearance come from the
 * athlete profile, pain and red flags from the assignment state. Progression parameters stay
 * frozen in the assignment; only these move.
 */
function liveSafety(
  athlete: AthleteRow,
  state: AssignmentState,
  exercises?: ReadonlyMap<string, Exercise>,
  checkIn?: CheckIn | undefined,
): LiveSafety {
  const score = checkIn ? readinessSignal(checkIn).score : undefined;
  return {
    restrictions: athlete.profile.restrictions,
    clinicianClearance: athlete.profile.clinicianClearance,
    // The library turns a flag on a joint into the list of exercises that load it (document 09 §3).
    painfulExerciseIds: [...painfulExerciseIds(state, exercises?.values())],
    painJoints: painfulJoints(state),
    redFlagJoints: activeRedFlagJoints(state),
    ...(score !== undefined ? { checkInScore: score } : {}),
  };
}
