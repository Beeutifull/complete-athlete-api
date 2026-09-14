/** How load moves for an exercise (mirrors domain LoadStep; kept structural so the engine has no zod dependency). */
export interface Step {
  mode: 'kg' | 'pin' | 'pair' | 'none';
  /** Increase per step when mode is kg. */
  kg?: number | undefined;
}

export interface RoundingOptions {
  /** Weight difference between adjacent machine pins (document 06 §2: "2.5–5"; document 05 §8 example uses 5). */
  pinKg?: number | undefined;
  /** Weight difference between adjacent dumbbell pairs, per hand (document 06 §2: "obično +2 kg"). */
  pairKg?: number | undefined;
}

export const BARBELL_INCREMENT_KG = 2.5;
export const DEFAULT_PIN_KG = 5;
export const DEFAULT_PAIR_KG = 2;

/** Smallest load change the equipment allows; null for bodyweight (no load to change). */
export function incrementFor(step: Step, options: RoundingOptions = {}): number | null {
  switch (step.mode) {
    case 'kg':
      return BARBELL_INCREMENT_KG;
    case 'pin':
      return options.pinKg ?? DEFAULT_PIN_KG;
    case 'pair':
      return options.pairKg ?? DEFAULT_PAIR_KG;
    default:
      return null;
  }
}

/** Size of one programmed increase (document 06 §2 table); null for bodyweight. */
export function stepSizeFor(step: Step, options: RoundingOptions = {}): number | null {
  if (step.mode === 'kg') return step.kg ?? BARBELL_INCREMENT_KG;
  return incrementFor(step, options);
}

/** Nearest multiple of `increment` (document 05 §8: 68.5 → 67.5, 72.3 → 72.5, 66.6 → 67.5). */
export function roundLoad(kg: number, increment: number): number {
  if (!(increment > 0)) throw new RangeError(`increment must be positive, got ${increment}`);
  return Number((Math.round(kg / increment) * increment).toFixed(2));
}

/** Round, then make sure a decrease really decreases and an increase really increases. */
export function roundDirectional(
  kg: number,
  current: number,
  increment: number,
  direction: 'up' | 'down',
): number {
  let rounded = roundLoad(kg, increment);
  if (direction === 'down' && rounded >= current)
    rounded = Number((current - increment).toFixed(2));
  if (direction === 'up' && rounded <= current) rounded = Number((current + increment).toFixed(2));
  return Math.max(rounded, 0);
}
