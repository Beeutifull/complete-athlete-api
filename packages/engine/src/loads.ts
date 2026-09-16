import { incrementFor, type RoundingOptions, roundLoad, type Step } from './rounding.js';
import { pct } from './rts.js';

export type TrainingStatus =
  | 'BEGINNER'
  | 'RETURNING_AFTER_BREAK'
  | 'CONSISTENT'
  | 'ADVANCED'
  | 'REHAB_TRANSITION';

const PROTECTED: ReadonlySet<TrainingStatus> = new Set([
  'BEGINNER',
  'RETURNING_AFTER_BREAK',
  'REHAB_TRANSITION',
]);

export interface InitialLoadInput {
  /** From the calibration ramp; null when the ramp never reached RPE 7. */
  e1rm: number | null;
  /** Planned reps: fixed count, or the range maximum (document 05 §8: "računa se za 10 @ 7"). */
  reps: number;
  /** Plan target: rpe range minimum for rpe_based, maxRpe for double progression. */
  targetRpe: number;
  status: TrainingStatus;
  /** Week within the block, 1-based. */
  week: number;
  step: Step;
  /** Last ramp weight, used only when e1rm is null (week 1 = × 0.90). */
  lastRampKg?: number | undefined;
  /** Plan's `weeks[].loadFactor` for protected statuses in weeks 1–2; defaults to 0.90 / 0.95 (document 05 §4.2). */
  loadFactor?: number | undefined;
  /**
   * The e1RM came from a re-assessment mid-plan, not from the first one (document 08 §6). The
   * protective week is not repeated: the block's own weekly targets already carry the ramp back
   * ([6.5, 7.5] then [7, 8] in block 2), so every week uses the full `pct(r, target)`.
   */
  afterReassessment?: boolean | undefined;
  rounding?: RoundingOptions | undefined;
}

export interface InitialLoad {
  kg: number | null;
  rawKg: number | null;
  basis: 'e1rm' | 'ramp' | 'none';
  /** Fraction of e1RM used, for the "source" line the app shows (document 15 §6). */
  factor: number | null;
  /** Week multiplier applied on top of pct (0.90 / 0.95 / plan value), null when none. */
  weekFactor: number | null;
}

/**
 * Starting load for a week (document 05 §4.2). Protected statuses (BEGINNER, RETURNING, REHAB)
 * get week 1 at pct(r, target) × 0.90 and week 2 at × 0.95; CONSISTENT/ADVANCED start one RPE
 * below target and close the gap over two weeks. From week 3 everyone is at pct(r, target).
 */
export function initialLoad(input: InitialLoadInput): InitialLoad {
  const increment = incrementFor(input.step, input.rounding) ?? 2.5;
  if (input.e1rm === null) {
    if (input.week === 1 && input.lastRampKg !== undefined) {
      const raw = input.lastRampKg * 0.9;
      return {
        kg: roundLoad(raw, increment),
        rawKg: raw,
        basis: 'ramp',
        factor: null,
        weekFactor: 0.9,
      };
    }
    return { kg: null, rawKg: null, basis: 'none', factor: null, weekFactor: null };
  }
  let factor: number;
  if (input.afterReassessment) {
    factor = pct(input.reps, input.targetRpe);
  } else if (PROTECTED.has(input.status)) {
    // Document 05 §4.2 writes pct(r, 6) because Block 1 main lifts target RPE 6; the pulldown
    // example in §8 (target 7 → pct(10, 7) × 0.90 = 43.5) shows the intent is pct(r, target).
    if (input.week === 1) factor = pct(input.reps, input.targetRpe) * (input.loadFactor ?? 0.9);
    else if (input.week === 2)
      factor = pct(input.reps, input.targetRpe) * (input.loadFactor ?? 0.95);
    else factor = pct(input.reps, input.targetRpe);
  } else if (input.week === 1) factor = pct(input.reps, input.targetRpe - 1);
  else if (input.week === 2) factor = pct(input.reps, input.targetRpe - 0.5);
  else factor = pct(input.reps, input.targetRpe);
  const weekFactor =
    !input.afterReassessment && PROTECTED.has(input.status) && input.week <= 2
      ? (input.loadFactor ?? (input.week === 1 ? 0.9 : 0.95))
      : null;
  const raw = input.e1rm * factor;
  return { kg: roundLoad(raw, increment), rawKg: raw, basis: 'e1rm', factor, weekFactor };
}

/** Reps and target RPE to use for the load formula, from a slot's prescription and rule. */
export function loadTargets(
  prescription: {
    reps?: number | readonly [number, number] | undefined;
    rpe?: readonly [number, number] | undefined;
    maxRpe?: number | undefined;
  },
  rule: {
    type: string;
    targetRpe?: readonly [number, number] | undefined;
    maxRpe?: number | undefined;
  },
): { reps: number; targetRpe: number } | null {
  const reps = Array.isArray(prescription.reps) ? prescription.reps[1] : prescription.reps;
  if (typeof reps !== 'number') return null;
  const targetRpe =
    rule.type === 'rpe_based' && rule.targetRpe
      ? rule.targetRpe[0]
      : (rule.maxRpe ?? prescription.maxRpe ?? prescription.rpe?.[0]);
  if (typeof targetRpe !== 'number') return null;
  return { reps, targetRpe };
}
