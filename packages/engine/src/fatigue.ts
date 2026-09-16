/**
 * Fatigue signals and the graded response (document 13). Deload arrives when the data says so,
 * not because four weeks passed (document 01 §4.4, document 13 §6).
 *
 * Every signal is a boolean over a rolling window. The categories are not worth the same: what
 * the bar says and what the joints say are hard evidence, a check-in is subjective and noisy,
 * and a missed session can be life rather than fatigue. Hence a weighted sum, not a count.
 */

export type FatigueCategory = 'PERFORMANCE' | 'CHECK_IN' | 'COMPLIANCE' | 'AEROBIC' | 'PAIN';
export type FatigueLevel = 0 | 1 | 2 | 3;

/** Weights from document 13 §3; the score runs 0–7. */
export const FATIGUE_WEIGHTS: Record<FatigueCategory, number> = {
  PERFORMANCE: 2,
  CHECK_IN: 1,
  COMPLIANCE: 1,
  AEROBIC: 1,
  PAIN: 2,
};

/** One session of one exercise, as the signals read it. */
export interface LiftSession {
  date: string;
  exerciseId: string;
  kg: number;
  /** Average RPE over the working sets, when any was rated. */
  avgRpe: number | null;
  /** Best estimated 1RM of the session, when a set qualified (RPE ≥ 7, ≤ 8 reps). */
  e1rm: number | null;
  /** Sessions run under REDUCED or in a deload are not compared (document 13 §2). */
  phase: string;
  readiness?: string | undefined;
  /** MAIN_STRENGTH slots are the ones P2 counts. */
  main: boolean;
  /** Rule A's answer to this session, when it made one. */
  decision?: string | undefined;
}

export interface CheckInDay {
  date: string;
  /** Sum of the five answers, 5–25 (document 05 §6). */
  score: number;
  sleep: number;
  soreness: number;
  motivation: number;
  pain: boolean;
}

export interface AerobicDay {
  date: string;
  /** Watts per beat; null when the session carried no power. */
  ef: number | null;
  driftPct: number | null;
  /** Heat, caffeine, bad sleep, changed cadence: kept out of the comparison (document 06 §7). */
  flagged: boolean;
  modality: string;
  minutes: number;
}

export interface FatigueInput {
  today: string;
  lifts: readonly LiftSession[];
  checkIns: readonly CheckInDay[];
  /** Strength sessions the athlete neither did nor moved (document 07 §2). */
  missedStrength: readonly string[];
  cardio: readonly AerobicDay[];
  /** Dates on which a pain flag was raised or a check-in reported pain. */
  painDays: readonly string[];
  /** Illness or a declared break: nothing is computed (document 13 §7). */
  paused?: boolean | undefined;
  /** Weeks the athlete marked as sick, travel or holiday: compliance does not count them. */
  excusedCompliance?: boolean | undefined;
  /** Days since the athlete last left level 2; inside 14 days the hysteresis applies. */
  daysSinceLastDeload?: number | undefined;
  /** Days the current level 2 has run, for the ten-day escape hatch. */
  daysOnLevel2?: number | undefined;
}

export interface FatigueAssessment {
  score: number;
  level: FatigueLevel;
  categories: Record<FatigueCategory, boolean>;
  /** Ids of the signals that fired, for the widget and the message. */
  signals: string[];
  /** What we noticed → what we do → why, with numbers (document 13 §8). */
  message: string;
  /** Level 3 with pain active points at a clinician (document 13 §4). */
  clinician: boolean;
}

const dayMs = 86_400_000;
const parse = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const daysBetween = (from: string, to: string) => Math.round((parse(to) - parse(from)) / dayMs);
const within = (date: string, today: string, days: number) => {
  const diff = daysBetween(date, today);
  return diff >= 0 && diff < days;
};
const mean = (values: readonly number[]) =>
  values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length;

/** Sessions that may be compared: a deload or a REDUCED check-in changes the numbers, not the athlete. */
function comparable(lifts: readonly LiftSession[]): LiftSession[] {
  return lifts
    .filter((l) => l.phase !== 'DELOAD' && l.readiness !== 'REDUCED')
    .slice()
    .sort((a, b) => parse(a.date) - parse(b.date));
}

/**
 * P1: RPE climbing at the same weight (document 13 §2). Three sessions of one exercise at one
 * load, each step at least a full RPE above the first, with the top one at RPE 7 or higher —
 * below that the rating is noise, not fatigue (spike COM-6).
 */
export function signalRpeCreep(lifts: readonly LiftSession[], today: string, days = 21): boolean {
  const byExercise = new Map<string, LiftSession[]>();
  // Without a window, three sessions from a month ago keep the signal lit until the fourth one
  // happens; every other signal here reads a rolling window and so must this.
  for (const session of comparable(lifts).filter((l) => within(l.date, today, days))) {
    byExercise.set(session.exerciseId, [...(byExercise.get(session.exerciseId) ?? []), session]);
  }
  for (const sessions of byExercise.values()) {
    const last = sessions.slice(-3);
    if (last.length < 3) continue;
    const [a, b, c] = last as [LiftSession, LiftSession, LiftSession];
    if (a.avgRpe === null || b.avgRpe === null || c.avgRpe === null) continue;
    if (!(a.kg === b.kg && b.kg === c.kg)) continue;
    if (b.avgRpe - a.avgRpe >= 1 && c.avgRpe - a.avgRpe >= 1 && Math.max(b.avgRpe, c.avgRpe) >= 7) {
      return true;
    }
  }
  return false;
}

/** P2: Rule A lowered the load on two different main lifts inside one calendar week. */
export function signalTwoDecreases(lifts: readonly LiftSession[], today: string): boolean {
  const week = new Set(
    lifts
      .filter((l) => l.main && l.decision === 'DECREASE' && within(l.date, today, 7))
      .map((l) => l.exerciseId),
  );
  return week.size >= 2;
}

/** P3: the best qualifying e1RM of the last week is 5% below the one from three weeks ago. */
export function signalE1rmDrop(lifts: readonly LiftSession[], today: string): boolean {
  const byExercise = new Map<string, LiftSession[]>();
  for (const session of comparable(lifts)) {
    if (session.e1rm === null) continue;
    byExercise.set(session.exerciseId, [...(byExercise.get(session.exerciseId) ?? []), session]);
  }
  for (const sessions of byExercise.values()) {
    const recent = sessions.filter((s) => within(s.date, today, 7)).map((s) => s.e1rm as number);
    const baseline = sessions
      .filter((s) => {
        const age = daysBetween(s.date, today);
        return age >= 14 && age <= 21;
      })
      .map((s) => s.e1rm as number);
    if (recent.length === 0 || baseline.length === 0) continue;
    const before = Math.max(...baseline);
    if (before <= 0) continue;
    if (Math.max(...recent) <= 0.95 * before) return true;
  }
  return false;
}

export function checkInSignals(checkIns: readonly CheckInDay[], today: string): string[] {
  const week = checkIns.filter((c) => within(c.date, today, 7));
  const previous = checkIns.filter((c) => {
    const age = daysBetween(c.date, today);
    return age >= 7 && age < 14;
  });
  const signals: string[] = [];
  if (week.length >= 3) {
    const average = mean(week.map((c) => c.score));
    if (average !== null && average < 15) signals.push('C1');
  }
  if (week.filter((c) => c.sleep <= 2).length >= 3) signals.push('C2');
  if (week.filter((c) => c.soreness <= 2).length >= 3) signals.push('C3');
  const motivation = week.length >= 3 ? mean(week.map((c) => c.motivation)) : null;
  const before = mean(previous.map((c) => c.motivation));
  if (motivation !== null && motivation <= 2.5 && (before === null || motivation < before)) {
    signals.push('C4');
  }
  return signals;
}

export function complianceSignals(missed: readonly string[], today: string): string[] {
  const signals: string[] = [];
  if (missed.filter((d) => within(d, today, 7)).length >= 2) signals.push('K1');
  if (missed.filter((d) => within(d, today, 14)).length >= 3) signals.push('K2');
  return signals;
}

/**
 * A1 and A2 (document 13 §2): drift and efficiency on the last two clean sessions, against the
 * four-week average. A3 (resting heart rate) needs a wearable feed the app does not have yet.
 */
export function aerobicSignals(cardio: readonly AerobicDay[], today: string): string[] {
  const clean = cardio
    .filter((c) => !c.flagged && c.minutes >= 30 && within(c.date, today, 28))
    .slice()
    .sort((a, b) => parse(a.date) - parse(b.date));
  const signals: string[] = [];
  const lastTwo = clean.slice(-2);
  // Both of them have to be recent: a pair from three weeks ago describes a month ago, not now.
  if (lastTwo.length < 2 || !lastTwo.every((c) => within(c.date, today, 14))) return signals;
  // The two sessions under test are compared against the trend **before** them; leaving them in
  // the average would let a drop drag its own baseline down and hide itself.
  const baseline = clean.slice(0, -2);

  const drifts = lastTwo.map((c) => c.driftPct).filter((d): d is number => d !== null);
  const driftAverage = mean(baseline.map((c) => c.driftPct).filter((d): d is number => d !== null));
  if (
    drifts.length === 2 &&
    drifts.every((d) => d >= 5) &&
    driftAverage !== null &&
    driftAverage < 5
  ) {
    signals.push('A1');
  }

  const efs = lastTwo.map((c) => c.ef).filter((e): e is number => e !== null);
  const sameModality = baseline.filter((c) => c.modality === lastTwo[1]?.modality);
  const efAverage = mean(sameModality.map((c) => c.ef).filter((e): e is number => e !== null));
  if (efs.length === 2 && efAverage !== null && efs.every((e) => e <= 0.95 * efAverage)) {
    signals.push('A2');
  }
  return signals;
}

/** B1: pain days rising week on week (document 13 §2). */
export function signalPainRising(painDays: readonly string[], today: string): boolean {
  const week = painDays.filter((d) => within(d, today, 7)).length;
  const previous = painDays.filter((d) => {
    const age = daysBetween(d, today);
    return age >= 7 && age < 14;
  }).length;
  return week >= 2 && week > previous;
}

/**
 * The whole of document 13 §2–§3 in one call. Thin data is handled the way the document asks:
 * with fewer than two strength sessions or three check-ins in the window, only compliance and
 * pain are read, because the rest would be noise dressed up as evidence.
 */
export function assessFatigue(input: FatigueInput): FatigueAssessment {
  const empty: Record<FatigueCategory, boolean> = {
    PERFORMANCE: false,
    CHECK_IN: false,
    COMPLIANCE: false,
    AEROBIC: false,
    PAIN: false,
  };
  if (input.paused) {
    return {
      score: 0,
      level: 0,
      categories: empty,
      signals: [],
      clinician: false,
      message: 'Pauza je u toku: signali umora se ne računaju dok se ne vratiš treningu.',
    };
  }

  const recentLifts = input.lifts.filter((l) => within(l.date, input.today, 7));
  const recentCheckIns = input.checkIns.filter((c) => within(c.date, input.today, 7));
  const thin = recentLifts.length < 2 || recentCheckIns.length < 3;

  const signals: string[] = [];
  if (!thin) {
    if (signalRpeCreep(input.lifts, input.today)) signals.push('P1');
    if (signalTwoDecreases(input.lifts, input.today)) signals.push('P2');
    if (signalE1rmDrop(input.lifts, input.today)) signals.push('P3');
    signals.push(...checkInSignals(input.checkIns, input.today));
    signals.push(...aerobicSignals(input.cardio, input.today));
  }
  if (!input.excusedCompliance) {
    signals.push(...complianceSignals(input.missedStrength, input.today));
  }
  if (signalPainRising(input.painDays, input.today)) signals.push('B1');

  const categories: Record<FatigueCategory, boolean> = {
    PERFORMANCE: signals.some((s) => s.startsWith('P')),
    CHECK_IN: signals.some((s) => s.startsWith('C')),
    COMPLIANCE: signals.some((s) => s.startsWith('K')),
    AEROBIC: signals.some((s) => s.startsWith('A')),
    PAIN: signals.includes('B1'),
  };
  const score = (Object.keys(categories) as FatigueCategory[]).reduce(
    (sum, key) => sum + (categories[key] ? FATIGUE_WEIGHTS[key] : 0),
    0,
  );

  // Document 13 §3 reads only compliance and pain when the data is thin, and with its weights
  // that caps the score at 3 — so the athlete who stopped training **because** something hurts
  // could never reach a proposal. Missing sessions plus pain is itself the evidence.
  const collapsed = thin && categories.COMPLIANCE && categories.PAIN;
  const level = (
    collapsed
      ? Math.max(levelFor(score, categories.PAIN, input), 2)
      : levelFor(score, categories.PAIN, input)
  ) as FatigueLevel;
  return {
    score,
    level,
    categories,
    signals,
    clinician: level === 3 && categories.PAIN,
    message: messageFor(level, score, signals),
  };
}

/** Document 13 §3, including the ten-day escape from level 2 and the fourteen-day hysteresis. */
function levelFor(score: number, painActive: boolean, input: FatigueInput): FatigueLevel {
  const stuckOnLevel2 = (input.daysOnLevel2 ?? 0) >= 10;
  const inHysteresis = (input.daysSinceLastDeload ?? Number.POSITIVE_INFINITY) < 14;
  if (score >= 6 || (score >= 4 && painActive) || stuckOnLevel2) return 3;
  if (score >= 4) return inHysteresis ? 3 : 2;
  if (score >= 2) return 1;
  return 0;
}

function messageFor(level: FatigueLevel, score: number, signals: string[]): string {
  const list = signals.join(', ');
  switch (level) {
    case 0:
      // Signals carry fractional weights, so level 0 can hold several of them: four quarter-point
      // signals still score below one. Saying "one signal" and then listing four reads as a bug.
      if (signals.length === 0) return 'Nema znakova umora. Nastavljamo po planu.';
      return signals.length === 1
        ? `Jedan signal umora (${list}). Za sada samo pratimo.`
        : `Blagi signali umora (${list}). Za sada samo pratimo.`;
    case 1:
      return `Signali umora: ${list}. Sledeća sesija snage ide sa jednom serijom manje i ciljnim RPE za jedan niži. Sutra gledamo ponovo.`;
    case 2:
      return `Signali umora: ${list}. Predlažemo laku nedelju: −10% težine, manje serija, bicikl lagano. Snaga se ne gubi za 7 dana.`;
    default:
      return `Umor je visok (${score}/7): ${list}. Dva do tri dana bez tegova, pa laka nedelja. Ti odlučuješ kad krećeš.`;
  }
}
