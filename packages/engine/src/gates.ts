/**
 * The metric registry and gate evaluation (document 08 §3, §4; document 15 §9.4).
 *
 * Document 01 §4.1 in one sentence: intensity enters on a condition, never on the calendar. Every
 * metric here is a pure read over history, and a metric that cannot be read yet returns `null`
 * rather than a guess — a closed gate is the safe answer, and the athlete is told what is missing
 * instead of being quietly held back.
 */

/** Names a plan may reference (structural mirror of domain `CriterionMetric`). */
export type MetricName =
  | 'completion'
  | 'checkin7dAvg'
  | 'newLimitedFlags'
  | 'painFlagsActive'
  | 'painFlag'
  | 'assessmentCompleted'
  | 'phaseTransition'
  | 'weekIndex'
  | 'deadHangSeconds'
  | 'zone2MinutesLast2Weeks'
  | 'hrDriftPct'
  | 'lsiQuad'
  | 'lsiHamstring'
  | 'bilateralLandingPainFree'
  | 'kosAdls'
  | 'grs'
  | 'clinicianClearance'
  | 'givingWayLast12mo'
  | 'singleLegSquatControl'
  | 'effusion';

export type CriterionOp = '>=' | '>' | '<=' | '<' | '==' | '!=';

export interface Criterion {
  metric: MetricName;
  op?: CriterionOp | undefined;
  value?: number | string | boolean | undefined;
  /** `clinicianClearance` names which clearance; `painFlag` may name a field too. */
  field?: string | undefined;
  /** `painFlag` restricts to these joints. */
  joint?: readonly string[] | undefined;
  /** `deadHangSeconds` asks for the value to hold in this many sessions. */
  sessions?: number | undefined;
  /** `hrDriftPct` only counts tests of at least this length. */
  minMinutes?: number | undefined;
}

export interface GateSpec {
  id: string;
  notBeforeWeek: number;
  criteria: readonly Criterion[];
}

/** Everything the registry reads. Assembled by the caller; nothing here touches a database. */
export interface MetricInput {
  today: string;
  /** Plan week, counted from day one and unaffected by phase extensions (document 08 §3). */
  weekIndex: number;
  /** Strength sessions of the window being judged. */
  strengthSessions: readonly { date: string; status: string }[];
  checkIns: readonly { date: string; score: number }[];
  /** Mobility and movement flags when the phase began, and now (document 05 §3.3). */
  flagsAtPhaseStart: readonly string[];
  flagsNow: readonly string[];
  painFlags: readonly { joint: string; status: string; exerciseIds?: readonly string[] }[];
  redFlags: readonly { joint: string; setAt: string; status: string }[];
  /** Zone 2 sessions, for the weekly totals a gate asks about. */
  zone2: readonly { date: string; minutes: number }[];
  /** Drift tests: percentage and how long the steady part ran. */
  driftTests: readonly { date: string; pct: number; minutes: number }[];
  /** Holds, for `deadHangSeconds`: one entry per session with the best set. */
  holds: readonly { exerciseId: string; date: string; seconds: number }[];
  /** Clinical values, written to the athlete profile by a clinician; absent until then. */
  clinical?: Readonly<Record<string, number | string | boolean>> | undefined;
  assessmentCompleted?: boolean | undefined;
  /** The transition the plan last made, as `"4->5"`. */
  lastPhaseTransition?: string | undefined;
}

/** What a metric answered: a value, or nothing because it has never been measured. */
export type MetricValue = number | string | boolean | null;

const dayMs = 86_400_000;
const parse = (iso: string) => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
const daysBetween = (from: string, to: string) => Math.round((parse(to) - parse(from)) / dayMs);
const within = (date: string, today: string, days: number) => {
  const diff = daysBetween(date, today);
  return diff >= 0 && diff < days;
};
const mean = (values: readonly number[]) =>
  values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length;

/**
 * One metric over the history. `null` means "not measured", which is different from zero: a knee
 * symmetry index nobody has taken is not a symmetry index of nought.
 */
export function readMetric(criterion: Criterion, input: MetricInput): MetricValue {
  const clinical = input.clinical ?? {};
  switch (criterion.metric) {
    case 'weekIndex':
      return input.weekIndex;

    case 'completion': {
      const planned = input.strengthSessions.length;
      if (planned === 0) return null;
      const done = input.strengthSessions.filter((s) => s.status === 'COMPLETED').length;
      return Math.round((done / planned) * 100) / 100;
    }

    case 'checkin7dAvg': {
      const week = input.checkIns.filter((c) => within(c.date, input.today, 7));
      return mean(week.map((c) => c.score));
    }

    case 'newLimitedFlags': {
      const before = new Set(input.flagsAtPhaseStart);
      return input.flagsNow.filter((f) => !before.has(f)).length;
    }

    case 'painFlagsActive':
      return input.painFlags.filter((f) => f.status === 'ACTIVE' || f.status === 'REVIEW').length;

    case 'painFlag': {
      // Restricted to the joints the criterion names, so a shoulder gate ignores a knee.
      const joints = criterion.joint;
      return input.painFlags.filter(
        (f) =>
          (f.status === 'ACTIVE' || f.status === 'REVIEW' || f.status === 'PENDING') &&
          (joints === undefined || joints.some((j) => f.joint.startsWith(j))),
      ).length;
    }

    case 'assessmentCompleted':
      return input.assessmentCompleted ?? false;

    case 'phaseTransition':
      return input.lastPhaseTransition ?? null;

    case 'deadHangSeconds': {
      // "≥ N seconds in `sessions` sessions": the Nth best session is what has to clear the bar.
      const needed = criterion.sessions ?? 1;
      const best = input.holds
        .filter((h) => h.exerciseId === 'dead_hang')
        .map((h) => h.seconds)
        .sort((a, b) => b - a);
      if (best.length < needed) return null;
      return best[needed - 1] as number;
    }

    case 'zone2MinutesLast2Weeks': {
      // The weaker of the two weeks: "≥ 150 min in each of the last two weeks", not on average,
      // so one big week cannot carry an empty one through the gate (document 08 §4).
      const week = (offset: number) =>
        input.zone2
          .filter((z) => {
            const age = daysBetween(z.date, input.today);
            return age >= offset * 7 && age < (offset + 1) * 7;
          })
          .reduce((sum, z) => sum + z.minutes, 0);
      const [thisWeek, lastWeek] = [week(0), week(1)];
      if (thisWeek === 0 && lastWeek === 0) return null;
      return Math.min(thisWeek, lastWeek);
    }

    case 'hrDriftPct': {
      const long = input.driftTests
        .filter((t) => t.minutes >= (criterion.minMinutes ?? 0))
        .sort((a, b) => parse(b.date) - parse(a.date));
      return long[0]?.pct ?? null;
    }

    case 'clinicianClearance': {
      const key = criterion.field;
      if (key === undefined) return null;
      return key in clinical ? (clinical[key] as boolean) : null;
    }

    default: {
      // The rest are clinical measurements written to the profile; until then they are unknown.
      const value = clinical[criterion.metric];
      return value === undefined ? null : value;
    }
  }
}

export interface CriterionResult {
  metric: MetricName;
  /** True, false, or null when the metric has never been measured. */
  ok: boolean | null;
  actual: MetricValue;
  expected: string;
}

/** Compares what the history says against what the plan asks. */
export function evaluateCriterion(criterion: Criterion, input: MetricInput): CriterionResult {
  const actual = readMetric(criterion, input);
  const op = criterion.op ?? '==';
  const expected = `${op} ${String(criterion.value)}`;
  if (actual === null) return { metric: criterion.metric, ok: null, actual, expected };
  const target = criterion.value;
  if (target === undefined) return { metric: criterion.metric, ok: true, actual, expected };

  if (typeof actual === 'number' && typeof target === 'number') {
    return { metric: criterion.metric, ok: compare(actual, op, target), actual, expected };
  }
  const equal = String(actual) === String(target);
  const ok = op === '!=' ? !equal : equal;
  return { metric: criterion.metric, ok, actual, expected };
}

function compare(actual: number, op: CriterionOp, target: number): boolean {
  switch (op) {
    case '>=':
      return actual >= target;
    case '>':
      return actual > target;
    case '<=':
      return actual <= target;
    case '<':
      return actual < target;
    case '!=':
      return actual !== target;
    default:
      return actual === target;
  }
}

export interface GateResult {
  id: string;
  open: boolean;
  /** Criteria the history answered with "no". */
  failed: CriterionResult[];
  /** Criteria nobody has measured yet; these need a clinician or a test, not more training. */
  unmeasured: CriterionResult[];
  /** One sentence for the athlete: what is missing, not that they failed. */
  reason: string;
}

/**
 * Which gates stand open (document 08 §4). A gate before its earliest week is closed whatever the
 * history says, because the calendar is a floor here even though it is never a trigger.
 */
export function evaluateGates(gates: readonly GateSpec[], input: MetricInput): GateResult[] {
  return gates.map((gate) => {
    const results = gate.criteria.map((c) => evaluateCriterion(c, input));
    const failed = results.filter((r) => r.ok === false);
    const unmeasured = results.filter((r) => r.ok === null);
    const tooEarly = input.weekIndex < gate.notBeforeWeek;
    const open = !tooEarly && failed.length === 0 && unmeasured.length === 0;
    return {
      id: gate.id,
      open,
      failed,
      unmeasured,
      reason: describeGate(gate, { tooEarly, failed, unmeasured, weekIndex: input.weekIndex }),
    };
  });
}

function describeGate(
  gate: GateSpec,
  state: {
    tooEarly: boolean;
    failed: CriterionResult[];
    unmeasured: CriterionResult[];
    weekIndex: number;
  },
): string {
  if (state.tooEarly) {
    return `Najranije u nedelji ${gate.notBeforeWeek}; sada je ${state.weekIndex}.`;
  }
  if (state.unmeasured.length > 0) {
    return `Nije izmereno: ${state.unmeasured.map((r) => r.metric).join(', ')}. Bez toga se ne otvara.`;
  }
  if (state.failed.length > 0) {
    return `Nedostaje: ${state.failed.map((r) => `${r.metric} ${r.expected}, sada ${String(r.actual)}`).join('; ')}.`;
  }
  return 'Svi uslovi ispunjeni.';
}

/**
 * Plan weeks that end a phase (document 08 §1, §3): the check runs at the end of weeks 2, 4 and 8,
 * so the label of the transition being attempted is `"2->3"`, `"4->5"` or `"8->9"`.
 */
export const PHASE_BOUNDARIES = [2, 4, 8] as const;

/** The transition a plan week is trying to make, or nothing when the week is mid-phase. */
export function transitionAt(weekIndex: number): string | undefined {
  const from = weekIndex - 1;
  return (PHASE_BOUNDARIES as readonly number[]).includes(from)
    ? `${from}->${weekIndex}`
    : undefined;
}

// ------------------------------------------------- phase transitions (document 08 §3)

export interface PhaseCheck {
  /** All four conditions hold and the phase may end. */
  ok: boolean;
  failed: string[];
  /** Extensions already used; the third failure asks for a reassessment instead. */
  extensions: number;
  action: 'ADVANCE' | 'EXTEND' | 'REASSESS';
  reason: string;
}

/** Sessions of the phase that must have been completed (document 08 §3). */
export const PHASE_MIN_COMPLETION = 0.8;
export const PHASE_MIN_CHECKIN_AVG = 15;
export const PHASE_MAX_LOW_CHECKIN_DAYS = 1;
export const PHASE_LOW_CHECKIN_SCORE = 12;
export const PHASE_MAX_EXTENSIONS = 2;
/** A knee red flag blocks a transition for this long after it was raised (spike COM-8). */
export const PHASE_RED_FLAG_DAYS = 14;

/**
 * The four conditions at the end of a phase (document 08 §3). A phase that does not pass is
 * repeated with the same parameters and no programmed step, at most twice; the third failure is
 * a reason to reassess, not to keep grinding the same week.
 */
export function checkPhaseTransition(input: MetricInput, extensions = 0): PhaseCheck {
  const failed: string[] = [];

  const planned = input.strengthSessions.length;
  const done = input.strengthSessions.filter((s) => s.status === 'COMPLETED').length;
  const completion = planned === 0 ? 0 : done / planned;
  if (completion < PHASE_MIN_COMPLETION) {
    failed.push(`completion ${Math.round(completion * 100)}% < ${PHASE_MIN_COMPLETION * 100}%`);
  }

  const week = input.checkIns.filter((c) => within(c.date, input.today, 7));
  const average = mean(week.map((c) => c.score));
  const low = week.filter((c) => c.score <= PHASE_LOW_CHECKIN_SCORE).length;
  if (average === null || average < PHASE_MIN_CHECKIN_AVG) {
    failed.push(
      `check-in prosek ${average === null ? 'nepoznat' : average.toFixed(1)} < ${PHASE_MIN_CHECKIN_AVG}`,
    );
  } else if (low > PHASE_MAX_LOW_CHECKIN_DAYS) {
    failed.push(`${low} dana sa check-inom ≤ ${PHASE_LOW_CHECKIN_SCORE}`);
  }

  const before = new Set(input.flagsAtPhaseStart);
  const added = input.flagsNow.filter((f) => !before.has(f));
  if (added.length > 0) failed.push(`novi flag: ${added.join(', ')}`);

  const activePain = input.painFlags.filter((f) => f.status === 'ACTIVE' || f.status === 'REVIEW');
  if (activePain.length > 0) {
    failed.push(`aktivan bol: ${activePain.map((f) => f.joint).join(', ')}`);
  }
  const recentRedFlag = input.redFlags.filter(
    (f) => f.status === 'ACTIVE' || within(f.setAt, input.today, PHASE_RED_FLAG_DAYS),
  );
  if (recentRedFlag.length > 0) {
    failed.push(`crvena zastavica: ${recentRedFlag.map((f) => f.joint).join(', ')}`);
  }

  if (failed.length === 0) {
    return {
      ok: true,
      failed,
      extensions,
      action: 'ADVANCE',
      reason: 'Sva četiri uslova ispunjena: faza se zatvara.',
    };
  }
  if (extensions >= PHASE_MAX_EXTENSIONS) {
    return {
      ok: false,
      failed,
      extensions,
      action: 'REASSESS',
      reason: `Treći put isti problem (${failed.join('; ')}). Predlažemo ponovnu procenu umesto još jedne iste nedelje.`,
    };
  }
  return {
    ok: false,
    failed,
    extensions,
    action: 'EXTEND',
    reason: `Ponavljamo poslednju nedelju faze, bez planiranog skoka: ${failed.join('; ')}.`,
  };
}
