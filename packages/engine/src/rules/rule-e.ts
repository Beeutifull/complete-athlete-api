import type { Decision } from '../decision.js';
import type { RoundingOptions, Step } from '../rounding.js';
import { type ActualSet, fmt, summarize } from '../session.js';
import { ruleA } from './rule-a.js';
import { ruleB } from './rule-b.js';
import { ruleC } from './rule-c.js';

/** Structural mirror of domain `LevelCriterion` (document 11 §1); the engine carries no zod. */
export type LevelCriterion =
  | { kind: 'none' }
  | { kind: 'reps'; value: number; strict?: boolean | undefined }
  | { kind: 'seconds'; value: number }
  | { kind: 'load'; exerciseId: string; kg: number; reps: number };

export interface SkillLevelSpec {
  levelId: number;
  name: string;
  exerciseId: string;
  entry: LevelCriterion;
  exit: LevelCriterion;
  work: {
    sets: number;
    reps?: number | readonly [number, number] | 'to_rir_2' | undefined;
    seconds?: number | undefined;
    stepSeconds?: number | undefined;
    maxRpe?: number | undefined;
  };
  workRule: 'rpe_based' | 'double_progression' | 'duration_progression' | string;
  /** Position check, not training: one passed test promotes (document 11 §3). */
  screening?: boolean | undefined;
}

/** Per-ladder state on the assignment (document 06 §8, document 11 §8). */
export interface SkillState {
  level: number;
  /** Plan week of every session whose test met the exit criterion, newest last. */
  exitWeeks?: readonly number[] | undefined;
  /** Consecutive tests that missed the entry criterion; two in a row drop a level. */
  entryMisses?: number | undefined;
  /** Sessions performed since the level last changed; the first two carry no test. */
  sessionsOnLevel?: number | undefined;
  /** Work target at this level: seconds for holds. */
  targetSeconds?: number | undefined;
  /** Work target at this level: reps per set. */
  targetReps?: readonly number[] | undefined;
}

export interface RuleEParams {
  skillId: string;
  ladder: readonly SkillLevelSpec[];
  state: SkillState;
  /** Plan week of the finished session; the promotion window is two of them. */
  weekIndex: number;
  /**
   * False under a REDUCED check-in, in a deload, or with a pain flag on a joint the ladder
   * loads (document 11 §8.6): no test runs and the week does not enter the two-week window.
   */
  testable: boolean;
  maxRpe?: number | undefined;
}

export interface RuleESession {
  currentKg: number;
  sets: readonly ActualSet[];
  step: Step;
  rounding?: RoundingOptions | undefined;
}

/** Sessions on a new level before testing resumes (document 11 §8.7). */
export const SKILL_SETTLE_SESSIONS = 2;
/** Exit hits needed, and the width in plan weeks of the window they must fall in (document 06 §8). */
export const SKILL_PROMOTE_HITS = 2;
export const SKILL_PROMOTE_WEEKS = 2;
/** Consecutive missed entry tests that drop a level (document 06 §8). */
export const SKILL_REGRESS_MISSES = 2;

export function levelOf(
  ladder: readonly SkillLevelSpec[],
  levelId: number,
): SkillLevelSpec | undefined {
  return ladder.find((l) => l.levelId === levelId);
}

/** What the test set showed: strict reps, or seconds held. `null` when the criterion is not testable. */
function testValue(criterion: LevelCriterion, set: ActualSet | undefined): number | null {
  if (!set) return null;
  if (criterion.kind === 'reps') return set.strict === false ? 0 : set.reps;
  if (criterion.kind === 'seconds') return set.seconds ?? null;
  return null;
}

function met(criterion: LevelCriterion, value: number | null): boolean {
  if (criterion.kind === 'none') return true;
  if (value === null) return true; // nothing measured cannot fail a criterion
  if (criterion.kind === 'reps' || criterion.kind === 'seconds') return value >= criterion.value;
  return true;
}

function startWork(level: SkillLevelSpec): { targetReps?: number[]; targetDuration?: number } {
  const reps = level.work.reps;
  if (level.work.seconds !== undefined) return { targetDuration: level.work.seconds };
  if (Array.isArray(reps)) return { targetReps: Array(level.work.sets).fill(reps[0] as number) };
  if (typeof reps === 'number') return { targetReps: Array(level.work.sets).fill(reps) };
  return {};
}

/**
 * Rule E, skill ladders (document 06 §8 with the content of document 11).
 *
 * Two questions per session, in this order. First the level: the first set of the SKILL section
 * is the test (document 11 §8), and two exit hits inside two plan weeks move the athlete up,
 * while two consecutive missed entries move them down. Then the work at the level, which the
 * level's own `workRule` decides. The level never moves on one good day.
 */
export function ruleE(params: RuleEParams, session: RuleESession): Decision {
  const { ladder, state, skillId } = params;
  const level = levelOf(ladder, state.level) ?? ladder[0];
  if (!level) {
    return { action: 'DEFER', reason: `Lestvica ${skillId} nema nijedan nivo u sadržaju.` };
  }
  const screening = level.screening === true;
  const settled = screening || (state.sessionsOnLevel ?? 0) >= SKILL_SETTLE_SESSIONS;
  const first = session.sets[0];
  const value = testValue(level.exit, first);
  const tested = params.testable && settled && value !== null;
  // A screening level also asks for the RPE the document names; a pass at RPE 9 is not a pass.
  const cleanEnough =
    !screening ||
    first?.rpe === undefined ||
    first.rpe <= (params.maxRpe ?? level.work.maxRpe ?? 8);
  const exitMet = tested && cleanEnough && met(level.exit, value);
  const entryMet = !tested || met(level.entry, testValue(level.entry, first));

  const base = {
    skillId,
    ...(tested ? { skillTest: { tested, value: value as number, exitMet, entryMet } } : {}),
  };

  if (exitMet) {
    const hits = [...(state.exitWeeks ?? []), params.weekIndex].filter(
      (w) => w > params.weekIndex - SKILL_PROMOTE_WEEKS,
    );
    if (screening || hits.length >= SKILL_PROMOTE_HITS) {
      const next = levelOf(ladder, level.levelId + 1);
      if (!next) {
        return {
          ...base,
          action: 'HOLD',
          nextSkillLevel: level.levelId,
          ...(state.targetSeconds !== undefined ? { targetDuration: state.targetSeconds } : {}),
          reason: `${fmt(value as number)} je vrh lestvice ${skillId}. Ostajemo na nivou ${level.levelId} i držimo kvalitet.`,
        };
      }
      return {
        ...base,
        action: 'PROGRESS_LEVEL',
        nextSkillLevel: next.levelId,
        ...startWork(next),
        reason: `Drugi put ispunjen uslov (${fmt(value as number)}) u dve nedelje. Nivo ${next.levelId}: ${next.name}, rad kreće od donje granice.`,
      };
    }
  }

  if (tested && !entryMet && (state.entryMisses ?? 0) + 1 >= SKILL_REGRESS_MISSES) {
    const previous = levelOf(ladder, level.levelId - 1);
    if (previous) {
      return {
        ...base,
        action: 'REGRESS_LEVEL',
        nextSkillLevel: previous.levelId,
        ...startWork(previous),
        reason: `Dva testa zaredom ispod ulaza u nivo ${level.levelId}. Vraćamo se na nivo ${previous.levelId}: ${previous.name}.`,
      };
    }
  }

  const work = workDecision(level, params, session);
  return {
    ...base,
    ...work,
    nextSkillLevel: level.levelId,
    reason: exitMet
      ? `${work.reason} Uslov za nivo ${level.levelId + 1} ispunjen prvi put; treba još jednom u dve nedelje.`
      : work.reason,
  };
}

/** The work at the level runs on the rule the ladder names (document 11, column `workRule`). */
function workDecision(level: SkillLevelSpec, params: RuleEParams, session: RuleESession): Decision {
  const maxRpe = params.maxRpe ?? level.work.maxRpe ?? 8;
  const state = params.state;

  if (level.workRule === 'duration_progression') {
    const target = state.targetSeconds ?? level.work.seconds ?? 10;
    const ceiling = level.exit.kind === 'seconds' ? level.exit.value : undefined;
    const decision = ruleC(
      {
        targetSeconds: target,
        stepSeconds: level.work.stepSeconds ?? 5,
        sets: level.work.sets,
        maxRpe,
        ...(ceiling !== undefined ? { maxSeconds: ceiling } : {}),
      },
      session,
    );
    // At the ceiling the test set is what promotes, not the work rule: one session is one hit.
    if (decision.action === 'PROGRESS_LEVEL') {
      return {
        ...decision,
        action: 'HOLD',
        targetDuration: ceiling ?? target,
        reason: `Sve serije na ${fmt(target)} s, što je i uslov nivoa. Držimo ${fmt(ceiling ?? target)} s dok se ne potvrdi drugi put.`,
      };
    }
    return decision;
  }

  if (level.workRule === 'rpe_based') {
    return ruleA(
      { targetRpe: [maxRpe - 1, maxRpe] as const, stepKg: 2.5, programmedStep: false },
      {
        currentKg: session.currentKg,
        plannedReps: repMin(level) ?? 5,
        sets: session.sets,
        step: session.step,
        rounding: session.rounding,
      },
    );
  }

  const reps = level.work.reps;
  if (Array.isArray(reps)) {
    return ruleB(
      { repRange: reps as readonly [number, number], sets: level.work.sets, maxRpe },
      {
        currentKg: session.currentKg,
        sets: session.sets,
        step: session.step,
        rounding: session.rounding,
      },
    );
  }
  return openEndedReps(level, session, maxRpe);
}

function repMin(level: SkillLevelSpec): number | undefined {
  const reps = level.work.reps;
  if (Array.isArray(reps)) return reps[0] as number;
  if (typeof reps === 'number') return reps;
  return undefined;
}

/**
 * `to_rir_2` levels (document 11 §2, level 5): there is no rep range and no load to add, so the
 * only progression is one more rep on the first set that is not already the session's best.
 */
function openEndedReps(level: SkillLevelSpec, session: RuleESession, maxRpe: number): Decision {
  const performed = session.sets
    .slice(0, level.work.sets)
    .map((s) => (s.completed === false ? 0 : s.reps));
  while (performed.length < level.work.sets) performed.push(performed.at(-1) ?? 1);
  const { avgRpe } = summarize(session.sets, 0);
  if (avgRpe !== undefined && avgRpe > maxRpe) {
    const target = performed.map((r) => Math.max(r - 1, 1));
    return {
      action: 'DECREASE',
      targetReps: target,
      avgRpe,
      reason: `Prosek RPE ${fmt(avgRpe)} iznad ${fmt(maxRpe)}: skill rad nikad ne ide do otkaza. Cilj ${target.join(' / ')}.`,
    };
  }
  const best = Math.max(...performed);
  const target = [...performed];
  // one more rep on the first set that fell behind the session's best; if none did, on the first set
  const behind = target.findIndex((r) => r < best);
  const at = behind >= 0 ? behind : 0;
  target[at] = (target[at] as number) + 1;
  return {
    action: 'HOLD',
    targetReps: target,
    ...(avgRpe !== undefined ? { avgRpe } : {}),
    reason: `Prošli put ${performed.join(' / ')}. Cilj ${target.join(' / ')}, svaka serija staje na RPE ${fmt(maxRpe)}.`,
  };
}
