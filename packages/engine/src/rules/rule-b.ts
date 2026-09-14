import type { Decision } from '../decision.js';
import {
  incrementFor,
  type RoundingOptions,
  roundDirectional,
  type Step,
  stepSizeFor,
} from '../rounding.js';
import { type ActualSet, fmt, summarize } from '../session.js';

export interface RuleBParams {
  repRange: readonly [number, number];
  sets: number;
  maxRpe?: number | undefined;
  decreasePct?: number | undefined;
}

export interface RuleBSession {
  currentKg: number;
  sets: readonly ActualSet[];
  step: Step;
  rounding?: RoundingOptions | undefined;
}

/**
 * Rule B, double progression for accessory/hypertrophy work (document 06 §5).
 * Reps climb inside the range at a fixed load; the load moves only when every set hits the
 * top of the range at or under maxRpe (+0.5 tolerance); any set under the minimum drops 4%.
 */
export function ruleB(params: RuleBParams, session: RuleBSession): Decision {
  const [min, max] = params.repRange;
  const maxRpe = params.maxRpe ?? 8;
  const decreasePct = params.decreasePct ?? 4;
  const cur = session.currentKg;
  const increment = incrementFor(session.step, session.rounding);
  const stepSize = stepSizeFor(session.step, session.rounding);
  const s = summarize(session.sets, min);
  const reps = padReps(s.reps, params.sets, min);

  if (s.anyFail) {
    const next =
      increment === null
        ? undefined
        : roundDirectional(cur * (1 - decreasePct / 100), cur, increment, 'down');
    return {
      action: 'DECREASE',
      nextKg: next,
      targetReps: Array(params.sets).fill(min),
      reason: `${s.failedSets} serije ispod ${min} ponavljanja (${reps.join(' / ')}). Spuštamo na ${fmt(next ?? cur)} kg, cilj ${min} po seriji.`,
    };
  }

  const allAtMax = reps.every((r) => r >= max);
  if (allAtMax) {
    if (s.avgRpe === undefined || s.avgRpe <= maxRpe + 0.5) {
      if (stepSize === null) {
        return {
          action: 'INCREASE',
          targetReps: Array(params.sets).fill(min),
          reason: `Ceo opseg ${min}–${max} popunjen (${reps.join(' / ')}). Bez tega: pređi na težu varijantu, ponavljanja od ${min}.`,
        };
      }
      const next =
        increment === null ? undefined : roundDirectional(cur + stepSize, cur, increment, 'up');
      return {
        action: 'INCREASE',
        nextKg: next,
        targetReps: Array(params.sets).fill(min),
        reason: `Ceo opseg ${min}–${max} popunjen na RPE ${fmt(s.avgRpe ?? maxRpe)}. Težina ${fmt(next ?? cur)} kg, ponavljanja kreću od ${min}.`,
      };
    }
    return {
      action: 'HOLD',
      nextKg: cur,
      targetReps: reps,
      reason: `Sve serije na ${max}, ali prosek RPE ${fmt(s.avgRpe)} iznad ${fmt(maxRpe)}. Ostajemo na ${fmt(cur)} kg dok ne bude lakše.`,
    };
  }

  const target = [...reps];
  const first = target.findIndex((r) => r < max);
  if (first >= 0) target[first] = Math.min((target[first] as number) + 1, max);
  return {
    action: 'HOLD',
    nextKg: cur,
    targetReps: target,
    reason: `Prošli put ${reps.join(' / ')} na ${fmt(cur)} kg. Cilj: ${target.join(' / ')} ili više, serija staje na RPE ${fmt(maxRpe)}.`,
  };
}

function padReps(actual: readonly number[], sets: number, min: number): number[] {
  const out = actual.slice(0, sets);
  while (out.length < sets) out.push(min);
  return out;
}
