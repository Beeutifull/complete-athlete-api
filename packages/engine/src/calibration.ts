import type { Decision } from './decision.js';
import {
  incrementFor,
  type RoundingOptions,
  roundDirectional,
  roundLoad,
  type Step,
} from './rounding.js';
import { e1rm } from './rts.js';
import { type ActualSet, fmt, summarize } from './session.js';

export interface CalibrationInput {
  currentKg: number;
  /** Target RPE of the week (week 1: ≤ 5, week 2: ~5–6). */
  plannedRpe: number;
  sets: readonly ActualSet[];
  step: Step;
  rounding?: RoundingOptions | undefined;
}

export interface CalibrationResult extends Decision {
  action: 'CALIBRATE';
  /** avg actual RPE − planned RPE; NaN-free, undefined when no set was rated. */
  delta: number | undefined;
  freeze: boolean;
}

export const CALIBRATION_MAX_INCREASE = 0.06;

/**
 * Weeks 1–2 (document 05 §5): the assessment guessed the load, actual RPE corrects it.
 *   any set RIR ≤ 1 (RPE ≥ 9)  → × 0.95 and freeze progression until next week
 *   Δ ≤ −1                     → × (1 + 0.02 × |Δ| / 0.5), at most +6%
 *   Δ ≥ +1                     → × 0.96
 *   otherwise                  → unchanged
 */
export function calibrationStep(input: CalibrationInput): CalibrationResult {
  const s = summarize(input.sets, 0);
  const increment = incrementFor(input.step, input.rounding);
  const cur = input.currentKg;
  const round = (kg: number, dir: 'up' | 'down') =>
    increment === null ? undefined : roundDirectional(kg, cur, increment, dir);

  if (s.avgRpe === undefined) {
    return {
      action: 'CALIBRATE',
      nextKg: cur,
      delta: undefined,
      freeze: false,
      reason: `Bez RPE unosa nema kalibracije. Ostajemo na ${fmt(cur)} kg; oceni serije sledeći put.`,
    };
  }
  const delta = Math.round((s.avgRpe - input.plannedRpe) * 2) / 2;

  if ((s.maxRpe ?? 0) >= 9) {
    const next = round(cur * 0.95, 'down');
    return {
      action: 'CALIBRATE',
      nextKg: next,
      delta,
      calibrationDelta: delta,
      freeze: true,
      freezeProgrammedStepWeeks: 1,
      reason: `Serija na RPE ${fmt(s.maxRpe ?? 9)} u kalibraciji je predaleko. Spuštamo na ${fmt(next ?? cur)} kg i zamrzavamo skok do sledeće nedelje.`,
    };
  }
  if (delta <= -1) {
    const factor = Math.min(1 + 0.02 * (Math.abs(delta) / 0.5), 1 + CALIBRATION_MAX_INCREASE);
    const next = round(cur * factor, 'up');
    return {
      action: 'CALIBRATE',
      nextKg: next,
      delta,
      calibrationDelta: delta,
      freeze: false,
      reason: `Prosek RPE ${fmt(s.avgRpe)} uz plan ${fmt(input.plannedRpe)}: lakše za ${fmt(Math.abs(delta))}. Sledeći put ${fmt(next ?? cur)} kg (+${fmt((factor - 1) * 100)}%).`,
    };
  }
  if (delta >= 1) {
    const next = round(cur * 0.96, 'down');
    return {
      action: 'CALIBRATE',
      nextKg: next,
      delta,
      calibrationDelta: delta,
      freeze: false,
      reason: `Prosek RPE ${fmt(s.avgRpe)} uz plan ${fmt(input.plannedRpe)}: teže za ${fmt(delta)}. Sledeći put ${fmt(next ?? cur)} kg (−4%).`,
    };
  }
  return {
    action: 'CALIBRATE',
    nextKg: cur,
    delta,
    freeze: false,
    reason: `Prosek RPE ${fmt(s.avgRpe)} je u opsegu plana ${fmt(input.plannedRpe)} ± 0,5. Težina ostaje ${fmt(cur)} kg.`,
  };
}

/** Calibration ends when the last two sessions were within ±0.5 RPE of plan (document 05 §5). */
export function calibrationComplete(deltas: readonly (number | undefined)[]): boolean {
  if (deltas.length < 2) return false;
  const [a, b] = deltas.slice(-2);
  return a !== undefined && b !== undefined && Math.abs(a) <= 0.5 && Math.abs(b) <= 0.5;
}

/** End of week 2: best qualifying set (RPE ≥ 7, ≤ 8 reps) → new e1RM; null when none qualifies. */
export function bestE1rmFromSets(
  sets: readonly { kg: number; reps: number; rpe: number }[],
): number | null {
  let best: number | null = null;
  for (const set of sets) {
    const value = e1rm(set.kg, set.reps, set.rpe);
    if (value !== null && (best === null || value > best)) best = value;
  }
  return best;
}

/** Week 3 without an e1RM: last load × 1.05, then the progression rules take over (document 05 §5). */
export function week3LoadWithoutE1rm(
  lastKg: number,
  step: Step,
  rounding?: RoundingOptions,
): number {
  const increment = incrementFor(step, rounding) ?? 2.5;
  return roundLoad(lastKg * 1.05, increment);
}
