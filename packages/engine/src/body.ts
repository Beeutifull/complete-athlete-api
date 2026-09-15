/**
 * Body composition trends (document 14). Two rules run through all of it: **one day is not data**,
 * and the app describes rather than judges. Nothing here returns a score, a colour or advice; a
 * single measurement never gets a comment, and centimetres are never turned into kilograms of fat.
 */

export interface BodyEntry {
  /** ISO date of the measurement; a full timestamp is accepted and truncated to its day. */
  date: string;
  weightKg?: number | null | undefined;
  waistCm?: number | null | undefined;
}

/** How weight moved (document 14 §2.3): description, never a verdict. */
export type TrendDirection = 'STABLE' | 'UP_SLIGHT' | 'DOWN_SLIGHT' | 'UP_CLEAR' | 'DOWN_CLEAR';
/**
 * How the waist moved. Document 14 §3.2 gives the waist a direction only, with no strong tier:
 * a single measurement carries about a centimetre of noise, so grading its size would be false
 * precision.
 */
export type WaistDirection = 'STABLE' | 'UP' | 'DOWN';

export interface WeightTrend {
  /** Seven-day rolling average; null while the window holds fewer than four entries. */
  average: number | null;
  /** Days the average was built from. */
  entries: number;
  /** Change against the average of fourteen and twenty-eight days ago (document 14 §2.3). */
  delta14: number | null;
  delta28: number | null;
  direction14: TrendDirection | null;
  direction28: TrendDirection | null;
}

export interface WaistTrend {
  /** Most recent measurement **inside the four-week window**, with the day it was taken. */
  latest: { cm: number; on: string } | null;
  /** Change across the window; null until two measurements sit far enough apart to mean it. */
  delta4w: number | null;
  /** Days between the two measurements the delta was taken from. */
  spanDays: number | null;
  direction: WaistDirection | null;
}

export interface BodySummary {
  weight: WeightTrend;
  waist: WaistTrend;
  /** Weight and waist side by side, with no conclusion drawn about composition (document 14 §3.2). */
  note: string;
}

/** Entries needed in the seven-day window before an average means anything (document 14 §2.2). */
export const WEIGHT_MIN_ENTRIES = 4;
export const WEIGHT_WINDOW_DAYS = 7;
/** Thresholds for a ~100 kg athlete (document 14 §2.3, open question 1). */
export const WEIGHT_STABLE_KG = 0.5;
export const WEIGHT_CLEAR_KG = 1.5;
/** Four weeks, counted the same way as the weight window: today and the days before it. */
export const WAIST_WINDOW_DAYS = 28;
/**
 * A delta across less than this is not a four-week trend. The protocol measures the waist weekly
 * (document 14 §3.1), so two readings a day apart describe one morning, not a month.
 */
export const WAIST_MIN_SPAN_DAYS = 14;
/** A single waist measurement carries about a centimetre of noise (document 14 §3.2). */
export const WAIST_NOISE_CM = 1;
export const WAIST_CLEAR_CM = 2;
/** Consecutive readings must be at least this far apart to count as separate weeks. */
export const WAIST_WEEK_GAP_DAYS = 5;

const dayMs = 86_400_000;
const day = (iso: string) => iso.slice(0, 10);
const parse = (iso: string) => Date.parse(`${day(iso)}T00:00:00Z`);
const shift = (iso: string, days: number) =>
  new Date(parse(iso) + days * dayMs).toISOString().slice(0, 10);
const isDate = (iso: string) => Number.isFinite(parse(iso));

/**
 * Rounds to one decimal without the binary artefact: 99.15 × 10 lands just under the half in
 * floating point and would round down, which would make a body-weight average depend on the
 * order its parts were added.
 */
export function round1(value: number): number {
  return Math.round(Number((value * 10).toPrecision(15))) / 10;
}

/**
 * Seven-day rolling average of body weight ending on `on` (document 14 §2.2). Missing days are
 * never interpolated: the average works with what exists, and below four days it is null,
 * because a number built from two mornings would be read as if it meant something.
 */
export function weightAverage(
  entries: readonly BodyEntry[],
  on: string,
  windowDays = WEIGHT_WINDOW_DAYS,
): { average: number | null; entries: number } {
  if (!isDate(on)) return { average: null, entries: 0 };
  const from = parse(shift(on, -(windowDays - 1)));
  const to = parse(on);
  // One value per day: the database enforces it, but the engine is a library and cannot assume so.
  const perDay = new Map<string, number>();
  for (const entry of entries) {
    if (typeof entry.weightKg !== 'number' || !isDate(entry.date)) continue;
    const at = parse(entry.date);
    if (at < from || at > to) continue;
    perDay.set(day(entry.date), entry.weightKg);
  }
  const values = [...perDay.values()];
  if (values.length < WEIGHT_MIN_ENTRIES) return { average: null, entries: values.length };
  const sum = values.reduce((a, b) => a + b, 0);
  return { average: round1(sum / values.length), entries: values.length };
}

/** Document 14 §2.3: under 0.5 kg is stable, up to 1.5 kg is a slight trend, above it a clear one. */
export function weightDirection(delta: number): TrendDirection {
  const size = Math.abs(delta);
  if (size < WEIGHT_STABLE_KG) return 'STABLE';
  if (size <= WEIGHT_CLEAR_KG) return delta > 0 ? 'UP_SLIGHT' : 'DOWN_SLIGHT';
  return delta > 0 ? 'UP_CLEAR' : 'DOWN_CLEAR';
}

export function weightTrend(entries: readonly BodyEntry[], on: string): WeightTrend {
  const today = weightAverage(entries, on);
  const two = weightAverage(entries, shift(on, -14));
  const four = weightAverage(entries, shift(on, -28));
  const delta = (past: number | null) =>
    today.average === null || past === null ? null : round1(today.average - past);
  const delta14 = delta(two.average);
  const delta28 = delta(four.average);
  return {
    average: today.average,
    entries: today.entries,
    delta14,
    delta28,
    direction14: delta14 === null ? null : weightDirection(delta14),
    direction28: delta28 === null ? null : weightDirection(delta28),
  };
}

/**
 * Waist across four weeks (document 14 §3.2). One centimetre sits inside the noise of a single
 * measurement, so a direction needs either two centimetres, or a smaller change that held across
 * two separate weekly readings. Readings closer together than that describe one morning.
 */
export function waistTrend(entries: readonly BodyEntry[], on: string): WaistTrend {
  if (!isDate(on)) return { latest: null, delta4w: null, spanDays: null, direction: null };
  const from = parse(shift(on, -(WAIST_WINDOW_DAYS - 1)));
  const to = parse(on);
  const perDay = new Map<string, number>();
  for (const entry of entries) {
    if (typeof entry.waistCm !== 'number' || !isDate(entry.date)) continue;
    const at = parse(entry.date);
    if (at < from || at > to) continue;
    perDay.set(day(entry.date), entry.waistCm);
  }
  const measured = [...perDay.entries()]
    .map(([date, cm]) => ({ date, cm }))
    .sort((a, b) => parse(a.date) - parse(b.date));

  const newest = measured.at(-1);
  if (!newest) return { latest: null, delta4w: null, spanDays: null, direction: null };
  const latest = { cm: newest.cm, on: newest.date };
  const oldest = measured[0];
  if (measured.length < 2 || !oldest)
    return { latest, delta4w: null, spanDays: null, direction: null };

  const spanDays = Math.round((parse(newest.date) - parse(oldest.date)) / dayMs);
  if (spanDays < WAIST_MIN_SPAN_DAYS) {
    return { latest, delta4w: null, spanDays, direction: null };
  }
  const delta = round1(newest.cm - oldest.cm);
  const size = Math.abs(delta);
  const direction: WaistDirection =
    size >= WAIST_CLEAR_CM || heldAcrossTwoWeeks(measured, delta)
      ? delta > 0
        ? 'UP'
        : 'DOWN'
      : 'STABLE';
  return { latest, delta4w: delta, spanDays, direction };
}

/**
 * "At least a centimetre held across two consecutive weekly readings" (document 14 §3.2). Both
 * steps must move the same way and the readings must be a week apart; three measurements taken
 * on three consecutive days are one reading, not three.
 */
function heldAcrossTwoWeeks(
  measured: readonly { date: string; cm: number }[],
  delta: number,
): boolean {
  if (measured.length < 3 || Math.abs(delta) < WAIST_NOISE_CM) return false;
  const last = measured.at(-1) as { date: string; cm: number };
  const middle = measured.at(-2) as { date: string; cm: number };
  const before = measured.at(-3) as { date: string; cm: number };
  const gaps = [
    (parse(last.date) - parse(middle.date)) / dayMs,
    (parse(middle.date) - parse(before.date)) / dayMs,
  ];
  if (gaps.some((gap) => gap < WAIST_WEEK_GAP_DAYS)) return false;
  const steps = [last.cm - middle.cm, middle.cm - before.cm];
  return steps.every((step) => Math.sign(step) === Math.sign(delta));
}

/**
 * The two trends side by side (document 14 §3.2). The app says what each one did and stops there:
 * naming a cause would be a claim about body composition that two numbers cannot support.
 */
export function bodySummary(entries: readonly BodyEntry[], on: string): BodySummary {
  const weight = weightTrend(entries, on);
  const waist = waistTrend(entries, on);
  return { weight, waist, note: describe(weight, waist) };
}

function describe(weight: WeightTrend, waist: WaistTrend): string {
  if (weight.average === null) {
    return `Nedovoljno merenja za prosek: treba ${WEIGHT_MIN_ENTRIES} u sedam dana, ima ${weight.entries}.`;
  }
  // The longer window is the better evidence, but a four-week trend takes four weeks to exist;
  // until then the two-week one is what the athlete has, and saying nothing would be a lie.
  const direction = weight.direction28 ?? weight.direction14;
  const over = weight.direction28 !== null ? '28 dana' : '14 dana';
  const mass =
    direction === null
      ? `Prosek mase ${weight.average} kg; za trend treba još merenja.`
      : direction === 'STABLE'
        ? `Masa stabilna na ${weight.average} kg (${over}).`
        : direction.startsWith('DOWN')
          ? `Masa u padu, prosek ${weight.average} kg (${over}).`
          : `Masa u rastu, prosek ${weight.average} kg (${over}).`;
  if (waist.direction === null) return mass;
  const belly =
    waist.direction === 'STABLE'
      ? 'struk stabilan'
      : waist.direction === 'DOWN'
        ? 'struk u padu'
        : 'struk u rastu';
  return `${mass} Uz to, ${belly} (${waist.latest?.cm} cm).`;
}

/**
 * Relative strength (document 14 §7): always shown paired with the absolute number, and never
 * shown at all while the average is missing, because dividing by a guess produces a guess.
 */
export function relativeStrength(e1rm: number, bodyweightAverage: number | null): number | null {
  if (bodyweightAverage === null || bodyweightAverage <= 0) return null;
  return Math.round((e1rm / bodyweightAverage) * 100) / 100;
}
