/**
 * The graded deload response and the way back (document 13 §4, §5). The signals live in
 * `fatigue.ts`; this turns a level into numbers the session can show.
 */
import type { Rule } from './decide.js';
import type { Decision } from './decision.js';
import { incrementFor, type RoundingOptions, roundDirectional, type Step } from './rounding.js';
import { fmt } from './session.js';

/** Load in a deload week, for rules that carry load (document 13 §4). */
export const DELOAD_LOAD_FACTOR = 0.9;
/** Sets in a deload week: 4 → 3, 3 → 2, 2 → 1 (document 13 §4). */
export const DELOAD_SET_FACTOR = 0.65;
/** Nothing in a deload week goes above this RPE. */
export const DELOAD_MAX_RPE = 7;
/** A carry loses one set rather than being scaled (document 13 §4). */
export const DELOAD_CARRY_SET_DELTA = -1;
/** Zone 2 keeps its minutes but sits at the bottom of the window (document 13 §4). */
export const DELOAD_ZONE2_CEILING_OVER_FLOOR = 8;
/** The first week back: 95% of what was lifted before, never more than the plan had pending. */
export const DELOAD_RETURN_FACTOR = 0.95;
/** Days a level-2 deload runs before its exit is evaluated. */
export const DELOAD_DAYS = 7;

/** Working sets in a deload week; a carry drops one instead (document 13 §4). */
export function deloadSets(sets: number, pattern?: string | undefined): number {
  if (pattern === 'CARRY') return Math.max(1, sets + DELOAD_CARRY_SET_DELTA);
  return Math.max(1, Math.round(sets * DELOAD_SET_FACTOR));
}

/** Zone 2 in a deload week sits between the floor and eight beats above it (document 13 §4). */
export function deloadZone2Band(floor: number): [number, number] {
  return [floor, floor + DELOAD_ZONE2_CEILING_OVER_FLOOR];
}

export interface DeloadDecisionInput {
  rule: Rule;
  currentKg: number;
  step: Step;
  rounding?: RoundingOptions | undefined;
}

/**
 * What a deload week does to the next prescription of one exercise (document 13 §4). Only load
 * lives here; sets and the RPE cap belong to the session the app draws, not to the decision.
 *
 * The rules differ on purpose: a barbell lift drops 10% because that is where fatigue sits, a
 * double-progression accessory keeps its weight and loses volume, and a skill keeps its level
 * but stops being tested, because a level is not something to lose over one tired week.
 */
export function deloadDecision(input: DeloadDecisionInput): Decision {
  const cur = input.currentKg;
  const increment = incrementFor(input.step, input.rounding);

  if (input.rule.type === 'rpe_based') {
    const next =
      increment === null || cur <= 0
        ? undefined
        : roundDirectional(cur * DELOAD_LOAD_FACTOR, cur, increment, 'down');
    return {
      action: 'DELOAD',
      ...(next !== undefined ? { nextKg: next } : {}),
      reason: `Laka nedelja: ${fmt(next ?? cur)} kg (−10%), manje serija, RPE do ${DELOAD_MAX_RPE}. Snaga se ne gubi za 7 dana.`,
    };
  }

  if (input.rule.type === 'double_progression') {
    return {
      action: 'DELOAD',
      nextKg: cur,
      reason: `Laka nedelja: težina ostaje ${fmt(cur)} kg, serija manje, RPE do ${DELOAD_MAX_RPE}.`,
    };
  }

  if (input.rule.type === 'skill_level') {
    return {
      action: 'DELOAD',
      reason: 'Laka nedelja: skill rad na RIR 3, nivo se ne testira i ne može da padne.',
    };
  }

  if (input.rule.type === 'duration_progression') {
    return {
      action: 'DELOAD',
      reason: 'Laka nedelja: isto trajanje, jedna serija manje, bez produžavanja cilja.',
    };
  }

  return {
    action: 'DELOAD',
    reason: 'Laka nedelja: doza ostaje, intenzitet ne raste.',
  };
}

export interface DeloadReturnInput {
  /** The weight actually lifted in the last session before the deload. */
  lastLiftedKg: number;
  /** What Rule A had prescribed for the next session before the deload, when it had. */
  pendingKg?: number | undefined;
  step: Step;
  rounding?: RoundingOptions | undefined;
}

/**
 * The first week after a deload (document 13 §5): 95% of the last weight lifted, and never above
 * what the plan already had pending, so a week off cannot become a jump. `programmedStep` stays
 * off for that week; Rule A decides from the RPE that comes back.
 */
export function deloadReturnLoad(input: DeloadReturnInput): number {
  const target = Math.min(
    input.lastLiftedKg * DELOAD_RETURN_FACTOR,
    input.pendingKg ?? Number.POSITIVE_INFINITY,
  );
  const increment = incrementFor(input.step, input.rounding);
  if (increment === null) return target;
  return Number((Math.floor(target / increment) * increment).toFixed(2));
}

export interface DeloadExitInput {
  /** Check-in scores since the deload started, newest last. */
  checkInScores: readonly number[];
  /** Days the deload has run. */
  days: number;
  /**
   * Main lifts of the first session back: true when the average RPE landed inside the target
   * range. The deload ends when at least two of three did (document 13 §4).
   */
  liftsInRange?: readonly boolean[] | undefined;
}

export interface DeloadExit {
  /** The deload may end. */
  done: boolean;
  /** Ten days without an exit escalates to level 3 (document 13 §4). */
  escalate: boolean;
  reason: string;
}

/** Score a check-in has to reach, three times in a row, for the deload to end (document 13 §4). */
export const DELOAD_EXIT_SCORE = 18;

/** The two exit criteria of a level-2 deload (document 13 §4). */
export function deloadExit(input: DeloadExitInput): DeloadExit {
  const recovered =
    input.checkInScores.length >= 3 &&
    input.checkInScores.slice(-3).every((score) => score >= DELOAD_EXIT_SCORE);
  const back = input.liftsInRange ?? [];
  const performanceFailed = back.length > 0 && back.filter(Boolean).length < 2;

  if (performanceFailed) {
    return {
      done: false,
      escalate: true,
      reason:
        'Prva sesija po povratku je bila teža od cilja na dve vežbe. Umor nije prošao: idemo na dodatni odmor.',
    };
  }
  if (input.days >= 10 && !recovered) {
    return {
      done: false,
      escalate: true,
      reason:
        'Deset dana lake nedelje nije vratilo spremnost. Prelazimo na dva do tri dana bez tegova.',
    };
  }
  if (input.days >= DELOAD_DAYS && recovered) {
    return {
      done: true,
      escalate: false,
      reason:
        'Tri check-ina zaredom iznad 18 i sedam dana iza nas. Vraćamo plan na 95% prethodne težine.',
    };
  }
  return {
    done: false,
    escalate: false,
    reason: `Laka nedelja traje; do sada ${input.days} od ${DELOAD_DAYS} dana.`,
  };
}
