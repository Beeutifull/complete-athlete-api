import type { Readiness } from './decide.js';
export interface CheckInInput {
  sleep: number;
  energy: number;
  /** 1 = severe soreness, 5 = none (scale is inverted on purpose, document 05 §6). */
  soreness: number;
  /** 1 = very high stress, 5 = low. */
  stress: number;
  motivation: number;
  pain: boolean;
}

export interface ReadinessResult {
  score: number;
  signal: Readiness;
  /** Pain goes to the pain flow first (document 09); the session is not changed until classified. */
  pain: boolean;
  /** Multiply today's working sets by this (REDUCED: drop the last set of every exercise). */
  volumeFactor: 1 | 0.7;
  /** Add to today's target RPE (REDUCED: −1). */
  rpeDelta: 0 | -1;
  /** Two REDUCED days in a row: suggest Zone 2 + mobility instead of strength (strength is moved, not deleted). */
  swapSuggested: boolean;
  reason: string;
}

/**
 * Pre-workout check-in → readiness (document 05 §6). Five 1–5 answers, score 5–25.
 * The signal only ever lowers today's load or volume; a 25 adds no kilograms.
 */
export function readinessSignal(
  checkIn: CheckInInput,
  options: { previousReduced?: boolean | undefined } = {},
): ReadinessResult {
  for (const [key, value] of Object.entries(checkIn)) {
    if (key === 'pain') continue;
    if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > 5) {
      throw new RangeError(`check-in ${key} must be an integer 1–5, got ${value}`);
    }
  }
  const score =
    checkIn.sleep + checkIn.energy + checkIn.soreness + checkIn.stress + checkIn.motivation;
  const reduced = score <= 12 || checkIn.sleep <= 2 || checkIn.soreness <= 2;
  const signal: Readiness = reduced ? 'REDUCED' : score >= 18 ? 'NORMAL' : 'NO_INCREASE';
  const swapSuggested = reduced && options.previousReduced === true;
  const why = reduced
    ? checkIn.sleep <= 2
      ? 'san ≤ 2'
      : checkIn.soreness <= 2
        ? 'upala ≤ 2'
        : `zbir ${score} ≤ 12`
    : `zbir ${score}`;
  const reason =
    signal === 'NORMAL'
      ? `Check-in ${score}/25: normalno, progresija dozvoljena.`
      : signal === 'NO_INCREASE'
        ? `Check-in ${score}/25: danas bez povećanja težine, volumen isti.`
        : swapSuggested
          ? `Check-in slab drugi dan zaredom (${why}): predlog Zone 2 + mobilnost umesto snage; snaga se pomera.`
          : `Check-in slab (${why}): danas −30% serija i cilj RPE −1, bez povećanja.`;
  return {
    score,
    signal,
    pain: checkIn.pain,
    volumeFactor: reduced ? 0.7 : 1,
    rpeDelta: reduced ? -1 : 0,
    swapSuggested,
    reason: checkIn.pain
      ? `Prijavljen bol: prvo pain flow, sesija se ne menja dok se bol ne klasifikuje. ${reason}`
      : reason,
  };
}
