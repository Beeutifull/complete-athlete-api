/** One performed set as the engine sees it (subset of domain SetLog). */
export interface ActualSet {
  reps: number;
  kg?: number | undefined;
  /** Holds and hangs: seconds actually held. */
  seconds?: number | undefined;
  /** Carries: metres actually covered. */
  meters?: number | undefined;
  /** Skill test: false when the reps broke the strict standard and do not count (document 11 §8.4). */
  strict?: boolean | undefined;
  /** 1–10 in 0.5 steps; undefined when the athlete skipped the rating. */
  rpe?: number | undefined;
  completed?: boolean | undefined;
}

export interface SessionSummary {
  /** Average RPE over sets that carry one; undefined when none does. */
  avgRpe: number | undefined;
  maxRpe: number | undefined;
  /** Every set reached the planned reps (fixed count or range minimum). */
  allReps: boolean;
  anyFail: boolean;
  failedSets: number;
  reps: number[];
}

/** Derived quantities from document 06 §2. `minReps` is the fixed count or the range minimum. */
export function summarize(sets: readonly ActualSet[], minReps: number): SessionSummary {
  const rated = sets.map((s) => s.rpe).filter((r): r is number => typeof r === 'number');
  const avgRpe =
    rated.length > 0
      ? Math.round((rated.reduce((a, b) => a + b, 0) / rated.length) * 2) / 2
      : undefined;
  const maxRpe = rated.length > 0 ? Math.max(...rated) : undefined;
  const reps = sets.map((s) => (s.completed === false ? 0 : s.reps));
  const failedSets = reps.filter((r) => r < minReps).length;
  return { avgRpe, maxRpe, allReps: failedSets === 0, anyFail: failedSets > 0, failedSets, reps };
}

/** Serbian decimal comma for reason texts. */
export function fmt(n: number): string {
  return String(Number(n.toFixed(2))).replace('.', ',');
}
