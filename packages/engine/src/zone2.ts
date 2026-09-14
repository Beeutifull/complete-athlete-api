export interface Zone2Input {
  age: number;
  /** Resting heart rate; without it the ceiling is 70% of HRmax alone. */
  restingHr?: number | undefined;
  /** Highest heart rate a wearable has recorded; raises HRmax when above the Tanaka estimate. */
  observedMaxHr?: number | undefined;
}

export interface Zone2Range {
  hrMax: number;
  /** Heart rate reserve (HRmax − resting), when resting is known. */
  hrr: number | null;
  floor: number;
  ceiling: number;
  /** Target for the 20-minute submaximal test: ceiling − 5 (document 05 §3.6). */
  testTargetHr: number;
}

/**
 * Zone 2 heart-rate window (document 05 §4.3, spike COM-7):
 *   HRmax   = max(208 − 0.7 × age, observed max)          (Tanaka)
 *   ceiling = min(0.70 × HRmax, resting + 0.65 × HRR)
 *   floor   = 0.60 × HRmax
 * Reference athlete (34 y, resting 60): HRmax 184, ceiling 129, floor 110, test target 124.
 */
export function zone2Range(input: Zone2Input): Zone2Range {
  if (!(input.age > 0 && input.age < 120)) throw new RangeError(`age out of range: ${input.age}`);
  const tanaka = 208 - 0.7 * input.age;
  const hrMax = Math.round(Math.max(tanaka, input.observedMaxHr ?? 0));
  const hrr = input.restingHr !== undefined ? hrMax - input.restingHr : null;
  const byPct = 0.7 * hrMax;
  const byKarvonen =
    hrr !== null && input.restingHr !== undefined
      ? input.restingHr + 0.65 * hrr
      : Number.POSITIVE_INFINITY;
  const ceiling = Math.round(Math.min(byPct, byKarvonen));
  const floor = Math.round(0.6 * hrMax);
  return { hrMax, hrr, floor, ceiling, testTargetHr: ceiling - 5 };
}

/** Cardiac drift of a steady test: second half vs first half, in percent (document 05 §3.6). */
export function hrDriftPct(hrFirstHalf: number, hrSecondHalf: number): number {
  if (!(hrFirstHalf > 0)) throw new RangeError('hrFirstHalf must be positive');
  return Math.round((hrSecondHalf / hrFirstHalf - 1) * 1000) / 10;
}

/**
 * Ceiling correction after a drift test (document 05 §4.3): < 3.5% → +5 next time, 3.5–5% → keep,
 * > 5% → −5. The ceiling never rises without a passed talk test.
 */
export function driftAdjustment(driftPct: number, talkTestPassed = true): -5 | 0 | 5 {
  if (driftPct > 5) return -5;
  if (driftPct < 3.5) return talkTestPassed ? 5 : 0;
  return 0;
}

export function applyDrift(range: Zone2Range, driftPct: number, talkTestPassed = true): Zone2Range {
  const ceiling = range.ceiling + driftAdjustment(driftPct, talkTestPassed);
  return { ...range, ceiling, testTargetHr: ceiling - 5 };
}
