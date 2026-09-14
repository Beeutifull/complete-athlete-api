/**
 * RTS table (Tuchscherer): % of 1RM for `reps` at a given RPE (document 05 §3.4, spike COM-6).
 * Two interleaved sequences; a whole RPE step shifts one repetition (5 @ 8 = 6 @ 9 = 7 @ 10).
 * Values past the table are extrapolated by −2.7 points per step and flagged: usable for
 * working loads, never for e1RM.
 */
const WHOLE = [100, 95.5, 92.2, 89.2, 86.3, 83.7, 81.1, 78.6, 76.2, 73.9, 70.7, 68.0, 65.3, 62.6];
const HALF = [97.8, 93.9, 90.7, 87.8, 85.0, 82.4, 79.9, 77.4, 75.1, 72.3, 69.4, 66.7, 64.0];
const EXTRAPOLATION_STEP = 2.7;

export interface PctInfo {
  /** Fraction of 1RM, e.g. 0.786 */
  pct: number;
  extrapolated: boolean;
}

function assertRpe(rpe: number): void {
  if (!(rpe >= 4 && rpe <= 10) || Math.round(rpe * 2) !== rpe * 2) {
    throw new RangeError(`RPE must be 4–10 in 0.5 steps, got ${rpe}`);
  }
}

function assertReps(reps: number): void {
  if (!Number.isInteger(reps) || reps < 1 || reps > 30) {
    throw new RangeError(`reps must be an integer 1–30, got ${reps}`);
  }
}

export function pctInfo(reps: number, rpe: number): PctInfo {
  assertReps(reps);
  assertRpe(rpe);
  const whole = Number.isInteger(rpe);
  const seq = whole ? WHOLE : HALF;
  const index = reps + (whole ? 10 : 9.5) - rpe - 1;
  const inTable = seq[index];
  if (inTable !== undefined) return { pct: inTable / 100, extrapolated: false };
  const last = seq[seq.length - 1] as number;
  const value = last - EXTRAPOLATION_STEP * (index - (seq.length - 1));
  if (value <= 0) throw new RangeError(`no percentage for ${reps} reps at RPE ${rpe}`);
  return { pct: Math.round(value * 10) / 1000, extrapolated: true };
}

/** Fraction of 1RM for `reps` at `rpe` (table or extrapolated). */
export function pct(reps: number, rpe: number): number {
  return pctInfo(reps, rpe).pct;
}

export const E1RM_MIN_RPE = 7;
export const E1RM_MAX_REPS = 8;

/**
 * Estimated 1RM in whole kilograms, or null when the set does not qualify:
 * RPE below 7 (rating too imprecise), more than 8 reps, or an extrapolated percentage.
 */
export function e1rm(kg: number, reps: number, rpe: number): number | null {
  if (!(kg > 0)) throw new RangeError(`kg must be positive, got ${kg}`);
  if (rpe < E1RM_MIN_RPE || reps > E1RM_MAX_REPS) return null;
  const info = pctInfo(reps, rpe);
  if (info.extrapolated) return null;
  return Math.round(kg / info.pct);
}
