import type { Decision } from '../decision.js';
import {
  incrementFor,
  type RoundingOptions,
  roundDirectional,
  type Step,
  stepSizeFor,
} from '../rounding.js';
import { type ActualSet, fmt, summarize } from '../session.js';

export interface RuleCParams {
  /** Exactly one of the two is set (document 06 §6): holds count seconds, carries count metres. */
  targetSeconds?: number | undefined;
  targetMeters?: number | undefined;
  stepSeconds?: number | undefined;
  stepMeters?: number | undefined;
  sets: number;
  maxRpe?: number | undefined;
  /** Ceiling of the duration; reaching it means the next level or extra load, not more time. */
  maxSeconds?: number | undefined;
  maxMeters?: number | undefined;
  /** Carries: once the distance is reached, weight goes up instead (document 06 §6). */
  thenStep?: Step | undefined;
}

export interface RuleCSession {
  /** Current load, for carries; 0 for bodyweight holds. */
  currentKg: number;
  sets: readonly ActualSet[];
  step: Step;
  rounding?: RoundingOptions | undefined;
}

/** Fraction of the target below which a set counts as a real miss (document 06 §6). */
export const RULE_C_MISS_RATIO = 0.7;

/**
 * Rule C, duration progression for holds, hangs and carries (document 06 §6).
 * Time or distance climbs while every set reaches the target at or under maxRpe. At the
 * ceiling the athlete moves to the next variation (skill) or adds load (carry); a set under
 * 70% of the target pulls the target back by one step.
 */
export function ruleC(params: RuleCParams, session: RuleCSession): Decision {
  const isDistance = params.targetMeters !== undefined;
  const target = (isDistance ? params.targetMeters : params.targetSeconds) ?? 0;
  const step = (isDistance ? params.stepMeters : params.stepSeconds) ?? (isDistance ? 10 : 5);
  const ceiling = isDistance ? params.maxMeters : params.maxSeconds;
  const maxRpe = params.maxRpe ?? 8;
  const unit = isDistance ? 'm' : 's';
  const done = session.sets.map((s) => (isDistance ? (s.meters ?? 0) : (s.seconds ?? 0)));
  const { avgRpe } = summarize(session.sets, 0);

  if (done.length === 0 || done.every((d) => d === 0)) {
    return {
      action: 'HOLD',
      targetDuration: target,
      reason: `Nema unetih ${isDistance ? 'metara' : 'sekundi'}. Cilj ostaje ${fmt(target)} ${unit}.`,
    };
  }

  const reached = done.every((d) => d >= target);
  const easy = avgRpe === undefined || avgRpe <= maxRpe;

  if (reached && easy) {
    const next = target + step;
    if (ceiling === undefined || next <= ceiling) {
      return {
        action: 'INCREASE',
        targetDuration: next,
        ...(avgRpe !== undefined ? { avgRpe } : {}),
        reason: `Sve serije na ${fmt(target)} ${unit} uz RPE ≤ ${fmt(maxRpe)}. Sledeći put ${fmt(next)} ${unit}.`,
      };
    }
    // at the ceiling: carries add load, skills move to the next variation (document 06 §6)
    const loadStep = params.thenStep ? stepSizeFor(params.thenStep, session.rounding) : null;
    if (loadStep !== null && params.thenStep) {
      const increment = incrementFor(params.thenStep, session.rounding) ?? loadStep;
      const nextKg = roundDirectional(
        session.currentKg + loadStep,
        session.currentKg,
        increment,
        'up',
      );
      return {
        action: 'INCREASE',
        nextKg,
        targetDuration: target,
        ...(avgRpe !== undefined ? { avgRpe } : {}),
        reason: `Dostignuto ${fmt(target)} ${unit}, maksimum za ovu vežbu. Distanca ostaje, težina ide na ${fmt(nextKg)} kg.`,
      };
    }
    return {
      action: 'PROGRESS_LEVEL',
      targetDuration: target,
      ...(avgRpe !== undefined ? { avgRpe } : {}),
      reason: `Dostignuto ${fmt(target)} ${unit}, maksimum za ovaj nivo. Prelazimo na težu varijantu.`,
    };
  }

  const worst = Math.min(...done);
  if (worst < RULE_C_MISS_RATIO * target) {
    const next = Math.max(target - step, step);
    return {
      action: 'DECREASE',
      targetDuration: next,
      ...(avgRpe !== undefined ? { avgRpe } : {}),
      reason: `Najslabija serija ${fmt(worst)} ${unit} je ispod 70% cilja ${fmt(target)}. Spuštamo cilj na ${fmt(next)} ${unit}.`,
    };
  }

  return {
    action: 'HOLD',
    targetDuration: target,
    ...(avgRpe !== undefined ? { avgRpe } : {}),
    reason: reached
      ? `Cilj ${fmt(target)} ${unit} ispunjen, ali RPE ${fmt(avgRpe ?? maxRpe)} je iznad ${fmt(maxRpe)}. Ostajemo na istom.`
      : `Serije ${done.map((d) => fmt(d)).join(' / ')} ${unit} uz cilj ${fmt(target)}. Ostajemo na istom cilju.`,
  };
}
