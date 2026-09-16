import type { Decision } from './decision.js';
import type { PainFlag, RedFlag } from './pain.js';
import type { SkillState } from './rules/rule-e.js';
import { loadsJoint } from './substitutes.js';

/**
 * Engine state carried on `program_assignments.state` (docs/design/database.md §2.3).
 * The engine owns the shape and migrates it on read, so the database never rewrites data.
 */
export const ASSIGNMENT_STATE_VERSION = 2;

export interface ExerciseState {
  /** Load for the next session of this exercise; absent for bodyweight work. */
  nextKg?: number | undefined;
  /** Target reps per set for the next session (double progression). */
  targetReps?: number[] | undefined;
  /** Last decision, kept so the app can show "why" next to the prescription. */
  last?: { action: Decision['action']; reason: string; at: string; workoutId: string } | undefined;
  /** Weeks during which Rule A must skip the programmed step (set by a hard decrease). */
  freezeStepUntilWeek?: number | undefined;
  /** Calibration deltas (actual − planned RPE), newest last; two within ±0.5 end calibration. */
  calibrationDeltas?: number[] | undefined;
  /** Working load at the end of week 2; Rule F needs it to size the weekly step. */
  week2Kg?: number | undefined;
  /** Consecutive weeks whose average RPE landed above target; at 3 Rule F switches off. */
  weeksAboveTarget?: number | undefined;
  /** Rule C: seconds or metres to aim for in the next session of this exercise. */
  targetDuration?: number | undefined;
  /**
   * The load this exercise was running at when pain was first reported on it. `nextKg` covers
   * this once the engine has decided at least once, but a flag can land in week one, before any
   * decision exists, and the return still needs a number to come back to (document 09 §10).
   */
  lastWorkingKg?: number | undefined;
  /**
   * Coming back from a pain substitution (document 09 §10): the ceiling for the first session
   * back and how many sessions still run under it.
   */
  painReturn?: { capKg: number; rpeDelta: number; ramp: boolean; sessionsLeft: number } | undefined;
  /** The stored e1RM no longer describes this exercise; a reassessment must recompute it. */
  e1rmStale?: boolean | undefined;
  /** Weight actually lifted in the last session; the return after a deload measures from it. */
  lastLiftedKg?: number | undefined;
}

export interface PhaseState {
  /** The transition last made, as `"4->5"`; gates may name it as a criterion. */
  lastTransition?: string | undefined;
  /**
   * One entry per boundary, keyed by its label. Kept per boundary and re-judged once a day, so a
   * phase that failed on Monday can still close on Friday, and revisiting an earlier week cannot
   * reset a later one's counter.
   */
  checks?: Record<string, { checkedOn: string; failedWeeks: number[] }> | undefined;
  /** Mobility and movement flags when the current phase began; new ones block the transition. */
  flagsAtStart?: string[] | undefined;
  /** Why the phase did not close, for the athlete. */
  reason?: string | undefined;
}

export interface DeloadState {
  level: 2 | 3;
  /** Proposed by the engine, not yet answered by the athlete (document 13 §4). */
  status: 'PROPOSED' | 'ACTIVE' | 'DONE';
  proposedOn: string;
  /** Set when the athlete accepted; the window runs from here. */
  startedOn?: string | undefined;
  /** Deferring is allowed up to three days (document 13 §4). */
  deferredTo?: string | undefined;
  /** Signals that fired, so the athlete sees why. */
  signals: string[];
  reason: string;
}

export interface AerobicState {
  /** Plan week the dose below applies to; the rule runs once per week. */
  week: number;
  /** Minutes per session id for that week. */
  minutes: Record<string, number>;
  /** What the rule saw in the week it decided on, for the athlete's trend. */
  history?: {
    week: number;
    total: number;
    completed: number;
    inZonePct: number | null;
    ef: number | null;
    action: string;
    reason: string;
  }[];
}

/**
 * The VO2max interval block (document 08 §4.2): which protocol the plan is on, and the sessions
 * the SHORT block actually produced, because the promotion reads them.
 */
export interface IntervalState {
  stage: 'SHORT' | 'LONG';
  /** The day the last SHORT → LONG decision was made, for the athlete. */
  decidedOn?: string | undefined;
  /** The plan week it was made in; the decision runs once a week, not once a request. */
  decidedWeek?: number | undefined;
  reason?: string | undefined;
  /** One entry per finished session that really ran intervals, newest last. */
  sessions?: { on: string; rpe: number | null }[] | undefined;
}

export interface AssignmentState {
  version: number;
  exercises: Record<string, ExerciseState>;
  /** Pain flags per joint that outlive a session (document 09 §3.2). */
  pain?: Record<string, PainFlag> | undefined;
  /** Red flags per joint; only a clinician clears them (document 09 §5). */
  redFlags?: Record<string, RedFlag> | undefined;
  /** Level and test counters per skill ladder (document 06 §8, document 11 §8). */
  skills?: Record<string, SkillState> | undefined;
  /** Zone 2 dose the weekly rule allowed, and what it saw (document 06 §7). */
  aerobic?: AerobicState | undefined;
  /** VO2max intervals: protocol and the sessions behind the SHORT → LONG decision (document 08 §4.2). */
  intervals?: IntervalState | undefined;
  /**
   * What a re-assessment measured mid-plan (document 05 §7): a new e1RM per lift and a corrected
   * Zone 2 band. The assignment's `parameterValues` stay frozen by design (COM-47); this is the
   * newer number, and the resolver prefers it.
   */
  measured?:
    | {
        on: string;
        e1rm?: Record<string, number> | undefined;
        zone2?: { floor: number; ceiling: number } | undefined;
      }
    | undefined;
  /**
   * The day the daily pass (gates, phase, fatigue) last ran. Its own field, not a flag borrowed
   * from another domain: week one has no fatigue reading, and inventing an empty one to make a
   * cache work would hand the client a reading that was never taken.
   */
  checkedOn?: string | undefined;
  /**
   * The athlete profile as it stood when that pass ran. A clearance written at noon has to open
   * its gate at noon, not tomorrow; the same goes for a restriction added mid-block.
   */
  checkedProfileAt?: string | undefined;
  /** An open deload: proposed, accepted or running (document 13 §4). */
  deload?: DeloadState | undefined;
  /**
   * The fatigue reading of the day it was taken. The signals move when a session finishes or a
   * check-in lands, not on every request, so this is computed once a day and read from here.
   */
  fatigue?:
    | { on: string; score: number; level: number; signals: string[]; message: string }
    | undefined;
  /** Gates that stand open right now (document 08 §4), re-decided once a day. */
  openGates?: string[] | undefined;
  /** Every gate with why it is where it is, so the athlete sees what is missing, not only that. */
  gateStatus?:
    | {
        id: string;
        open: boolean;
        reason: string;
        /**
         * What the gate's criteria read, kept so a reminder can quote the numbers on any day of
         * the week: the metrics themselves are a database pass that runs once a day.
         */
        values?: { metric: string; actual: string | number | boolean }[] | undefined;
      }[]
    | undefined;
  /** Phase transitions the plan has made, and how many weeks a phase was extended (document 08 §3). */
  phase?: PhaseState | undefined;
  /** Equipment the gym is missing right now, from the athlete's answer. */
  missingEquipment?: string[] | undefined;
}

export function emptyState(): AssignmentState {
  return { version: ASSIGNMENT_STATE_VERSION, exercises: {} };
}

/** Reads a stored state of any past version into the current shape. */
export function readState(raw: unknown): AssignmentState {
  if (!raw || typeof raw !== 'object') return emptyState();
  const s = raw as Partial<AssignmentState> & { loads?: Record<string, number> };
  const exercises: Record<string, ExerciseState> = { ...(s.exercises ?? {}) };
  // v0 (COM-34 placeholder) kept a flat `loads` map
  for (const [id, kg] of Object.entries(s.loads ?? {})) {
    exercises[id] = { ...exercises[id], nextKg: kg };
  }
  return {
    version: ASSIGNMENT_STATE_VERSION,
    exercises,
    ...(s.skills ? { skills: s.skills } : {}),
    ...(s.aerobic ? { aerobic: s.aerobic } : {}),
    ...(s.intervals ? { intervals: s.intervals } : {}),
    ...(s.measured ? { measured: s.measured } : {}),
    ...(s.checkedOn ? { checkedOn: s.checkedOn } : {}),
    ...(s.checkedProfileAt ? { checkedProfileAt: s.checkedProfileAt } : {}),
    ...(s.deload ? { deload: s.deload } : {}),
    ...(s.fatigue ? { fatigue: s.fatigue } : {}),
    ...(s.pain ? { pain: s.pain } : {}),
    ...(s.redFlags ? { redFlags: s.redFlags } : {}),
    ...(s.openGates ? { openGates: s.openGates } : {}),
    ...(s.gateStatus ? { gateStatus: s.gateStatus } : {}),
    ...(s.phase ? { phase: s.phase } : {}),
    ...(s.missingEquipment ? { missingEquipment: s.missingEquipment } : {}),
  };
}

/**
 * Starts the return from a substitution (document 09 §10) for every exercise the flag covered.
 * The ceiling is a fraction of the load the exercise last ran at, which is still `nextKg`
 * because a flagged exercise does not progress.
 */
export function startPainReturn(
  state: AssignmentState,
  exerciseIds: readonly string[],
  plan: { loadFactor: number; rpeDelta: number; ramp: boolean },
): { state: AssignmentState; capped: string[]; uncapped: string[] } {
  const exercises = { ...state.exercises };
  const capped: string[] = [];
  const uncapped: string[] = [];
  for (const id of exerciseIds) {
    const previous = exercises[id];
    const base = previous?.nextKg ?? previous?.lastWorkingKg;
    if (previous === undefined || base === undefined) {
      // No load was ever recorded for this exercise, so there is nothing to take a fraction of.
      // The caller has to say so rather than promise a ceiling that does not exist.
      uncapped.push(id);
      continue;
    }
    exercises[id] = {
      ...previous,
      painReturn: {
        // Kept exact: the ceiling is rounded down to a loadable weight where the equipment is known.
        capKg: Number((base * plan.loadFactor).toFixed(2)),
        rpeDelta: plan.rpeDelta,
        ramp: plan.ramp,
        // One session under the ceiling; from the second, the progression rules take over from
        // the weight that session produced (document 09 §10).
        sessionsLeft: 1,
      },
      e1rmStale: true,
    };
    capped.push(id);
  }
  return { state: { ...state, exercises }, capped, uncapped };
}

/** True while a level-2 or level-3 deload the athlete accepted is running (document 13 §4). */
export function deloadActive(state: AssignmentState, today: string): boolean {
  const deload = state.deload;
  if (deload?.status !== 'ACTIVE' || !deload.startedOn) return false;
  return today >= deload.startedOn;
}

/** Remembers the load an exercise was running at when pain landed on it (document 09 §10). */
export function rememberWorkingLoad(
  state: AssignmentState,
  exerciseId: string,
  kg: number,
): AssignmentState {
  const previous = state.exercises[exerciseId] ?? {};
  if (previous.lastWorkingKg !== undefined) return state;
  return {
    ...state,
    exercises: { ...state.exercises, [exerciseId]: { ...previous, lastWorkingKg: kg } },
  };
}

/** Load ceilings for `resolveSession` while the athlete comes back from a substitution. */
export function stateReturnCaps(state: AssignmentState): Record<string, number> {
  const caps: Record<string, number> = {};
  for (const [id, e] of Object.entries(state.exercises)) {
    if (e.painReturn && e.painReturn.sessionsLeft > 0) caps[id] = e.painReturn.capKg;
  }
  return caps;
}

/** Zone 2 minutes the weekly rule allowed for `week`, or none when it has not decided on it. */
export function stateZone2Minutes(
  state: AssignmentState,
  week: number,
): Record<string, number> | undefined {
  return state.aerobic?.week === week ? state.aerobic.minutes : undefined;
}

/** Duration targets for `resolveSession`: `{ exerciseId: seconds | metres }`. */
export function stateDurations(state: AssignmentState): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [id, e] of Object.entries(state.exercises)) {
    if (e.targetDuration !== undefined) out[id] = e.targetDuration;
  }
  return out;
}

/** Current level per ladder, for `resolveSession`. */
export function stateSkillLevels(state: AssignmentState): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [id, skill] of Object.entries(state.skills ?? {})) out[id] = skill.level;
  return out;
}

/** Loads for `resolveSession`: `{ exerciseId: kg }` from the per-exercise state. */
export function stateLoads(state: AssignmentState): Record<string, number> {
  const loads: Record<string, number> = {};
  for (const [id, e] of Object.entries(state.exercises)) {
    if (e.nextKg !== undefined) loads[id] = e.nextKg;
  }
  return loads;
}

export interface RecordDecisionInput {
  state: AssignmentState;
  exerciseId: string;
  decision: Decision;
  /** Week of the plan the finished session belonged to. */
  weekIndex: number;
  workoutId: string;
  at: string;
  /** Load actually used in the finished session; stored as `week2Kg` at the end of week 2. */
  usedKg?: number | undefined;
  /** Calibration delta of the finished session, when it ran under CALIBRATION. */
  calibrationDelta?: number | undefined;
}

/**
 * Folds one decision into the state: next load and reps, the reason for the UI, the freeze
 * window after a hard decrease, calibration deltas, and the two counters Rule F needs.
 */
export function recordDecision(input: RecordDecisionInput): AssignmentState {
  const { state, exerciseId, decision, weekIndex } = input;
  const prev = state.exercises[exerciseId] ?? {};
  const next: ExerciseState = {
    ...prev,
    ...(decision.nextKg !== undefined ? { nextKg: decision.nextKg } : {}),
    ...(decision.targetReps !== undefined ? { targetReps: decision.targetReps } : {}),
    last: {
      action: decision.action,
      reason: decision.reason,
      at: input.at,
      workoutId: input.workoutId,
    },
  };
  if (decision.targetDuration !== undefined) next.targetDuration = decision.targetDuration;
  // One session of the return is behind us; after the last one the normal rules take over again.
  if (prev.painReturn && prev.painReturn.sessionsLeft > 0 && decision.action !== 'PAIN_FLOW') {
    const sessionsLeft = prev.painReturn.sessionsLeft - 1;
    next.painReturn = sessionsLeft > 0 ? { ...prev.painReturn, sessionsLeft } : undefined;
    if (sessionsLeft > 0 && decision.nextKg !== undefined) {
      next.nextKg = Math.min(decision.nextKg, prev.painReturn.capKg);
    }
  }
  if (decision.freezeProgrammedStepWeeks !== undefined) {
    next.freezeStepUntilWeek = weekIndex + decision.freezeProgrammedStepWeeks;
  }
  if (input.calibrationDelta !== undefined) {
    next.calibrationDeltas = [...(prev.calibrationDeltas ?? []), input.calibrationDelta].slice(-4);
  }
  if (input.usedKg !== undefined) next.lastLiftedKg = input.usedKg;
  if (weekIndex === 2 && input.usedKg !== undefined) next.week2Kg = input.usedKg;
  if (decision.aboveTarget !== undefined) {
    next.weeksAboveTarget = decision.aboveTarget ? (prev.weeksAboveTarget ?? 0) + 1 : 0;
  }
  const folded: AssignmentState = {
    ...state,
    exercises: { ...state.exercises, [exerciseId]: next },
  };
  return decision.skillId ? foldSkill(folded, decision, weekIndex) : folded;
}

/**
 * Rule E bookkeeping (document 06 §8): the exit hits inside the two-week window, the run of
 * missed entries, and the settling counter that keeps the first two sessions of a new level
 * free of tests (document 11 §8.7).
 */
function foldSkill(state: AssignmentState, decision: Decision, weekIndex: number): AssignmentState {
  const skillId = decision.skillId as string;
  const prev: SkillState = state.skills?.[skillId] ?? { level: decision.nextSkillLevel ?? 1 };
  const levelChanged =
    decision.nextSkillLevel !== undefined && decision.nextSkillLevel !== prev.level;
  const test = decision.skillTest;
  const exitWeeks = levelChanged
    ? []
    : test?.exitMet
      ? [...(prev.exitWeeks ?? []), weekIndex].filter((w) => w > weekIndex - 2)
      : (prev.exitWeeks ?? []).filter((w) => w > weekIndex - 2);
  const entryMisses = levelChanged
    ? 0
    : test === undefined
      ? (prev.entryMisses ?? 0)
      : test.entryMet
        ? 0
        : (prev.entryMisses ?? 0) + 1;
  const skill: SkillState = {
    level: decision.nextSkillLevel ?? prev.level,
    exitWeeks,
    entryMisses,
    sessionsOnLevel: levelChanged ? 0 : (prev.sessionsOnLevel ?? 0) + 1,
    ...(decision.targetDuration !== undefined ? { targetSeconds: decision.targetDuration } : {}),
    ...(decision.targetReps !== undefined ? { targetReps: decision.targetReps } : {}),
  };
  return { ...state, skills: { ...state.skills, [skillId]: skill } };
}

/**
 * Exercises a pain flag covers right now (document 09 §3, §4). A PENDING flag reaches only the
 * exercise the pain was reported on, because one report is not yet a pattern. An ACTIVE flag
 * reaches **every exercise that loads the joint**: pain on the squat in session A and on the
 * step-down in C is one knee, not two exercises (document 09 §9.5).
 */
export function painfulExerciseIds(
  state: AssignmentState,
  exercises?: Iterable<{ id: string; loadedJoints: readonly string[] }>,
): Set<string> {
  const ids = new Set<string>();
  const joints = painfulJoints(state);
  for (const flag of Object.values(state.pain ?? {})) {
    if (flag.status === 'ACTIVE' || flag.status === 'REVIEW' || flag.status === 'PENDING')
      for (const id of flag.exerciseIds) ids.add(id);
  }
  if (joints.length > 0) {
    for (const exercise of exercises ?? []) {
      if (joints.some((joint) => loadsJoint(exercise, joint))) ids.add(exercise.id);
    }
  }
  return ids;
}

/** Joints whose flag is ACTIVE or in review: their reach is the whole joint (document 09 §4). */
export function painfulJoints(state: AssignmentState): string[] {
  return Object.values(state.pain ?? {})
    .filter((flag) => flag.status === 'ACTIVE' || flag.status === 'REVIEW')
    .map((flag) => flag.joint);
}

/** Joints whose red flag still stands. */
export function activeRedFlagJoints(state: AssignmentState): string[] {
  return Object.values(state.redFlags ?? {})
    .filter((f) => f.status === 'ACTIVE')
    .map((f) => f.joint);
}
