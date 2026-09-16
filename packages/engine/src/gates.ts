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
  /** Clinical measurements from the athlete profile; absent until someone writes them. */
  clinical?: Readonly<Record<string, number | string | boolean>> | undefined;
  /**
   * Names a clinician has cleared. Kept apart from `clinical` on purpose: if the two shared one
   * namespace, writing a measurement called `jumping` would satisfy the clearance criterion and
   * the gate that exists to require a professional would open without one.
   */
  clearances?: readonly string[] | undefined;
  /**
   * Who attested each clearance and when (COM-55). The API has no clinician role, so a gate that
   * opens on a self-attested clearance says so: the number that opened it is the athlete's own
   * word, and hiding that would make the gate look stricter than it is.
   */
  clearanceTrail?: Readonly<Record<string, { at: string; source: string }>> | undefined;
  assessmentCompleted?: boolean | undefined;
  /** The transition the plan last made, as `"4->5"`. */
  lastPhaseTransition?: string | undefined;
}

/** What a metric answered: a value, or nothing because it has never been measured. */
export type MetricValue = number | string | boolean | null;

/** A drift test older than this no longer describes the athlete (document 06 §7 retests every 3–4 weeks). */
export const DRIFT_MAX_AGE_DAYS = 28;

const dayMs = 86_400_000;
const parse = (iso: string) => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
const daysBetween = (from: string, to: string) => Math.round((parse(to) - parse(from)) / dayMs);
const within = (date: string, today: string, days: number) => {
  const diff = daysBetween(date, today);
  return diff >= 0 && diff < days;
};
/** Inclusive window: "within 14 days" still blocks on the fourteenth day. */
const withinInclusive = (date: string, today: string, days: number) => {
  const diff = daysBetween(date, today);
  return diff >= 0 && diff <= days;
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
      // Not rounded: 39/49 rounds to 0.80 and would pass a 0.80 threshold that the phase check,
      // which compares the raw ratio, fails on the same history.
      return done / planned;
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
      // PENDING counts too: the first report of joint pain is exactly the moment not to add
      // intensity, and waiting for it to become ACTIVE means waiting for a second session of it.
      return input.painFlags.filter((f) => f.status !== 'CLEARED').length;

    case 'painFlag': {
      // Restricted to the joints the criterion names, so a shoulder gate ignores a knee.
      const joints = criterion.joint;
      return input.painFlags.filter(
        (f) =>
          f.status !== 'CLEARED' &&
          (joints === undefined || joints.some((j) => f.joint.startsWith(j))),
      ).length;
    }

    case 'assessmentCompleted':
      return input.assessmentCompleted ?? false;

    case 'phaseTransition':
      // Not a measurement: the plan either made this transition or it did not.
      return input.lastPhaseTransition ?? '';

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
      // A week with no Zone 2 is zero minutes, not an unknown: "you have not built the base" is
      // a different sentence from "we cannot tell", and only one of them is true here.
      return Math.min(week(0), week(1));
    }

    case 'hrDriftPct': {
      // Freshness belongs to the metric, not to whatever window the caller happened to query:
      // a drift test from six months ago says nothing about today's aerobic base.
      const long = input.driftTests
        .filter(
          (t) =>
            t.minutes >= (criterion.minMinutes ?? 0) &&
            within(t.date, input.today, DRIFT_MAX_AGE_DAYS),
        )
        .sort((a, b) => parse(b.date) - parse(a.date));
      return long[0]?.pct ?? null;
    }

    case 'clinicianClearance': {
      const key = criterion.field;
      if (key === undefined) return null;
      // Absent is unknown, not "no": the athlete is told to get an assessment, not that they failed.
      return (input.clearances ?? []).includes(key) ? true : null;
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
  // A criterion with nothing to compare against is a broken criterion, not a satisfied one:
  // a typo in the seed must never quietly open a gate.
  if (target === undefined)
    return { metric: criterion.metric, ok: null, actual, expected: 'bez vrednosti' };

  if (typeof actual === 'number' && typeof target === 'number') {
    return { metric: criterion.metric, ok: compare(actual, op, target), actual, expected };
  }
  // Types have to match. A clinician's "true" typed into a text field is not a passed landing
  // test, and an ordering operator on a word is a broken criterion, not a failed one.
  if (typeof actual !== typeof target) {
    return { metric: criterion.metric, ok: null, actual, expected };
  }
  if (op !== '==' && op !== '!=') {
    return { metric: criterion.metric, ok: null, actual, expected };
  }
  const equal = actual === target;
  return { metric: criterion.metric, ok: op === '!=' ? !equal : equal, actual, expected };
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
  /** Every criterion in the order the plan wrote it, measured or not. */
  criteria: CriterionResult[];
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
  // A gate only ever adds intensity, and nothing that adds intensity belongs in a week where
  // something hurts. This is deliberately blunt and applies to every gate: the criteria a plan
  // writes are about readiness over weeks, while a red flag or a standing pain flag is about
  // today, and a measurement taken in March must not outvote a knee that gave way last night.
  const painful = input.painFlags.filter((f) => f.status !== 'CLEARED').map((f) => f.joint);
  const flagged = input.redFlags.filter((f) => f.status === 'ACTIVE').map((f) => f.joint);
  const blocked = [...new Set([...flagged, ...painful])];

  return gates.map((gate) => {
    const results = gate.criteria.map((c) => evaluateCriterion(c, input));
    const failed = results.filter((r) => r.ok === false);
    const unmeasured = results.filter((r) => r.ok === null);
    const tooEarly = input.weekIndex < gate.notBeforeWeek;
    const open =
      !tooEarly && blocked.length === 0 && failed.length === 0 && unmeasured.length === 0;
    return {
      id: gate.id,
      open,
      criteria: results,
      failed,
      unmeasured,
      reason: describeGate(gate, {
        tooEarly,
        blocked,
        failed,
        unmeasured,
        weekIndex: input.weekIndex,
        ...(open ? { attested: attestation(gate, input) } : {}),
      }),
    };
  });
}

function describeGate(
  gate: GateSpec,
  state: {
    tooEarly: boolean;
    blocked: string[];
    failed: CriterionResult[];
    unmeasured: CriterionResult[];
    weekIndex: number;
    /** For an open gate: how its clinical clearances were attested (COM-55). */
    attested?: string | undefined;
  },
): string {
  if (state.tooEarly) {
    return `Najranije u nedelji ${gate.notBeforeWeek}; sada je ${state.weekIndex}.`;
  }
  if (state.blocked.length > 0) {
    return `Aktivan bol ili crvena zastavica: ${state.blocked.join(', ')}. Dok to stoji, ništa se ne otvara.`;
  }
  const parts: string[] = [];
  if (state.unmeasured.length > 0) {
    parts.push(`nije izmereno: ${state.unmeasured.map((r) => r.metric).join(', ')}`);
  }
  if (state.failed.length > 0) {
    parts.push(
      `nedostaje: ${state.failed.map((r) => `${r.metric} ${r.expected}, sada ${String(r.actual)}`).join('; ')}`,
    );
  }
  // Both lists, always: showing one at a time turns a single gate into a queue of surprises.
  if (parts.length > 0) return `${parts.join('; ')}.`;
  return state.attested ? `Svi uslovi ispunjeni. ${state.attested}` : 'Svi uslovi ispunjeni.';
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

/** What a boundary has been through: the day it was last judged and the weeks it failed in. */
export interface PhaseAttempt {
  checkedOn: string;
  failedWeeks: number[];
}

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

  // Same rule as `painFlagsActive`: a first report is exactly the moment not to add a phase.
  const activePain = input.painFlags.filter((f) => f.status !== 'CLEARED');
  if (activePain.length > 0) {
    failed.push(`aktivan bol: ${activePain.map((f) => f.joint).join(', ')}`);
  }
  const recentRedFlag = input.redFlags.filter(
    (f) => f.status === 'ACTIVE' || withinInclusive(f.setAt, input.today, PHASE_RED_FLAG_DAYS),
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

// ------------------------------------------------- repeated weeks (document 08 §3)

/**
 * Calendar weeks that repeated a plan week. A failed check at the start of calendar week 3 means
 * week 3 runs plan week 2 again, so the failure is recorded under the calendar week it cost.
 */
export function repeatedWeeks(
  checks: Readonly<Record<string, PhaseAttempt>> | undefined,
): Set<number> {
  const weeks = new Set<number>();
  for (const attempt of Object.values(checks ?? {})) {
    for (const week of attempt.failedWeeks) weeks.add(week);
  }
  return weeks;
}

/**
 * The plan week a calendar week runs (document 08 §3). Every extension shifts the plan one week
 * later; the calendar keeps counting, which is why the VO2 gate's `weekIndex ≥ 8` still means
 * eight weeks of training and why the reassessment in week 13 slides by the same amount.
 */
export function planWeekAt(calendarWeek: number, repeated: ReadonlySet<number>): number {
  let shift = 0;
  for (const week of repeated) if (week <= calendarWeek) shift += 1;
  return Math.max(1, calendarWeek - shift);
}

/** True when this calendar week is repeating the previous plan week: no programmed step in it. */
export function isRepeatedWeek(
  checks: Readonly<Record<string, PhaseAttempt>> | undefined,
  calendarWeek: number,
): boolean {
  return repeatedWeeks(checks).has(calendarWeek);
}

// ------------------------------------------------- gate reminders (document 08 §4.3)

/** The part of a gate this file needs for reminders; the rest of the shape lives in the plan. */
export interface GateReminderSpec {
  id: string;
  unlocks?: { remind?: { week: number; message: string } | undefined } | undefined;
  ifClosed?: { remind?: { week: number; message: string } | undefined } | undefined;
}

export interface GateReminder {
  gateId: string;
  /** The id the plan named, so the app can key on it instead of matching text. */
  messageId: string;
  text: string;
}

/**
 * What a reminder says. A plan names the message, not the sentence: the text belongs with the
 * language the rest of the engine speaks, and an id the catalogue does not know is a seed bug, not
 * a reason to show the athlete a raw identifier.
 */
export const GATE_REMINDER_TEXT: Readonly<Record<string, string>> = {
  gate_jump_physio:
    'Gate za skok traži procenu fizioterapeuta. Ovo su tvoji rezultati iz sale koje možeš da poneseš.',
};

/**
 * Reminders for the week (document 08 §4.3, point 4). One is shown in the week the plan names and
 * again at the next reassessment, never more often: a message that repeats every week stops being
 * read, and this one asks the athlete to book an appointment, not to train differently.
 *
 * The branch decides ownership: a gate that stands open no longer reminds the athlete about what
 * its closed branch was waiting for.
 */
export function gateReminders(
  gates: readonly GateReminderSpec[],
  openGates: ReadonlySet<string>,
  week: { plan: number; kind: string },
  numbers: readonly GateNumbers[] = [],
): GateReminder[] {
  const reminders: GateReminder[] = [];
  for (const gate of gates) {
    const open = openGates.has(gate.id);
    const remind = (open ? gate.unlocks : gate.ifClosed)?.remind;
    if (!remind) continue;
    const due =
      week.plan === remind.week || (week.plan > remind.week && week.kind === 'ASSESSMENT');
    if (!due) continue;
    const text = GATE_REMINDER_TEXT[remind.message];
    if (text === undefined) continue;
    const line = measuredLine(numbers.find((n) => n.id === gate.id));
    reminders.push({
      gateId: gate.id,
      messageId: remind.message,
      text: line === undefined ? text : `${text} ${line}`,
    });
  }
  return reminders;
}

/** What a gate measured, kept alongside its status so a reminder can quote it any day of the week. */
export interface GateNumbers {
  id: string;
  values?: readonly { metric: string; actual: string | number | boolean }[] | undefined;
}

/** The numbers the gate read, in the plan's order, so the athlete can read them out at the clinic. */
export function gateValues(
  result: GateResult,
): { metric: string; actual: string | number | boolean }[] {
  const values: { metric: string; actual: string | number | boolean }[] = [];
  for (const criterion of result.criteria) {
    if (criterion.actual !== null)
      values.push({ metric: criterion.metric, actual: criterion.actual });
  }
  return values;
}

function measuredLine(numbers: GateNumbers | undefined): string | undefined {
  const values = numbers?.values ?? [];
  if (values.length === 0) return undefined;
  return `${values.map((v) => `${v.metric}: ${String(v.actual)}`).join(' · ')}.`;
}

/**
 * One sentence naming who signed off the clinical part of an open gate (COM-55). Without it the
 * athlete reads "all conditions met" and cannot tell a physiotherapist's opinion from their own.
 */
function attestation(gate: GateSpec, input: MetricInput): string | undefined {
  const names = gate.criteria
    .filter((c) => c.metric === 'clinicianClearance' && c.field !== undefined)
    .map((c) => c.field as string);
  if (names.length === 0) return undefined;
  const written = names.map((name) => {
    const entry = input.clearanceTrail?.[name];
    if (!entry) return `${name}: bez zapisa o tome ko je upisao`;
    const day = entry.at.slice(0, 10);
    return entry.source === 'SELF'
      ? `${name}: samopotvrda (${day})`
      : `${name}: potvrdio stručnjak (${day})`;
  });
  return `Saglasnost — ${written.join('; ')}.`;
}
