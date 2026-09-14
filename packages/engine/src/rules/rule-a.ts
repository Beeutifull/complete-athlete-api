import type { Decision } from '../decision.js';
import {
  incrementFor,
  type RoundingOptions,
  roundDirectional,
  type Step,
  stepSizeFor,
} from '../rounding.js';
import { type ActualSet, fmt, summarize } from '../session.js';

export interface RuleAParams {
  targetRpe: readonly [number, number];
  /** Programmed step in kg for barbell work; for pin/pair the equipment step is used instead. */
  stepKg: number;
  decreasePct?: number | undefined;
  maxIncreasePct?: number | undefined;
  programmedStep?: boolean | undefined;
}

export interface RuleASession {
  currentKg: number;
  /** Fixed rep count (rule A never runs on a range; the validator enforces that). */
  plannedReps: number;
  sets: readonly ActualSet[];
  step: Step;
  rounding?: RoundingOptions | undefined;
}

/**
 * Rule A, RPE-based progression for main strength lifts (document 06 §4).
 * Decrease needs hard evidence (missed reps or RPE 10); one RPE above target is a HOLD.
 * Below target: +2% per 0.5 RPE on top of the step, capped at maxIncreasePct.
 */
export function ruleA(params: RuleAParams, session: RuleASession): Decision {
  const decision = ruleACore(params, session);
  const { avgRpe } = summarize(session.sets, session.plannedReps);
  if (avgRpe === undefined) return decision;
  // Rule F (document 06 §9) stops after three weeks whose average landed above the target range.
  return { ...decision, avgRpe, aboveTarget: avgRpe > params.targetRpe[1] };
}

function ruleACore(params: RuleAParams, session: RuleASession): Decision {
  const [min, max] = params.targetRpe;
  const decreasePct = params.decreasePct ?? 4;
  const maxIncreasePct = params.maxIncreasePct ?? 6;
  const cur = session.currentKg;
  const increment = incrementFor(session.step, session.rounding);
  const stepSize =
    session.step.mode === 'kg' ? params.stepKg : stepSizeFor(session.step, session.rounding);
  const s = summarize(session.sets, session.plannedReps);
  const down = (kg: number) =>
    increment === null ? undefined : roundDirectional(kg, cur, increment, 'down');
  const up = (kg: number) =>
    increment === null ? undefined : roundDirectional(kg, cur, increment, 'up');

  if (s.avgRpe === undefined) {
    return {
      action: 'HOLD',
      nextKg: cur,
      reason: `Serije bez RPE ocene. Ostajemo na ${fmt(cur)} kg; oceni serije da bi progresija radila.`,
    };
  }
  const avg = s.avgRpe;
  const maxRpe = s.maxRpe ?? avg;

  if (s.anyFail || avg >= max + 2 || maxRpe === 10) {
    if (s.failedSets >= 2 || maxRpe === 10) {
      const next = down(cur * 0.95);
      const why = maxRpe === 10 ? 'RPE 10' : `${s.failedSets} serije ispod cilja`;
      return {
        action: 'DECREASE',
        nextKg: next,
        freezeProgrammedStepWeeks: 1,
        reason: `${why}. Spuštamo na ${fmt(next ?? cur)} kg i dajemo nedelju da se stabilizuje.`,
      };
    }
    const next = down(cur * (1 - decreasePct / 100));
    const why = s.anyFail
      ? 'Jedna serija kratka'
      : `Prosek RPE ${fmt(avg)} daleko iznad cilja ${fmt(max)}`;
    return {
      action: 'DECREASE',
      nextKg: next,
      reason: `${why}. Mali korak nazad: ${fmt(next ?? cur)} kg.`,
    };
  }

  if (avg > max) {
    return {
      action: 'HOLD',
      nextKg: cur,
      reason: `Prosek RPE ${fmt(avg)} iznad cilja ${fmt(max)}, ali sva ponavljanja. Ostajemo na ${fmt(cur)} kg dok RPE ne padne.`,
    };
  }

  if (avg >= min) {
    if (params.programmedStep && stepSize !== null) {
      const next = up(cur + stepSize);
      return {
        action: 'INCREASE',
        nextKg: next,
        reason: `Sve serije na RPE ${fmt(avg)}, cilj ${fmt(min)}–${fmt(max)}. Plan nosi +${fmt(stepSize)} kg: ${fmt(next ?? cur)} kg.`,
      };
    }
    if (params.programmedStep && stepSize === null) {
      return {
        action: 'INCREASE',
        reason: `RPE ${fmt(avg)} u cilju ${fmt(min)}–${fmt(max)}. Bez tega: pređi na težu varijantu ili dodaj opterećenje.`,
      };
    }
    return {
      action: 'HOLD',
      nextKg: cur,
      reason: `RPE ${fmt(avg)} u cilju ${fmt(min)}–${fmt(max)}. Bez programiranog skoka ostajemo na ${fmt(cur)} kg.`,
    };
  }

  const belowBy = Math.round((min - avg) * 2) / 2;
  if (stepSize === null) {
    return {
      action: 'INCREASE',
      reason: `Lakše od plana za ${fmt(belowBy)} RPE. Bez tega: pređi na težu varijantu ili dodaj opterećenje.`,
    };
  }
  const raw = stepSize + cur * 0.02 * (belowBy / 0.5);
  const capped = Math.min(raw, cur * (maxIncreasePct / 100));
  const next = up(cur + capped);
  return {
    action: 'INCREASE',
    nextKg: next,
    reason: `Lakše od plana za ${fmt(belowBy)} RPE (prosek ${fmt(avg)}, cilj ${fmt(min)}–${fmt(max)}). Veći skok: ${fmt(next ?? cur)} kg.`,
  };
}
