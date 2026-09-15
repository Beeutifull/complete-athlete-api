/**
 * Body composition trends (document 14). Two rules run through all of it: **one day is not data**,
 * and the app describes rather than judges. Nothing here returns a score, a colour or advice; a
 * single measurement never gets a comment, and centimetres are never turned into kilograms of fat.
 */

export interface BodyEntry {
  /** ISO date of the measurement. */
  date: string;
  weightKg?: number | null | undefined;
  waistCm?: number | null | undefined;
}

/** Direction words the app is allowed to use (document 14 §2.3): description, never a verdict. */
export type TrendDirection = 'STABLE' | 'UP_SLIGHT' | 'DOWN_SLIGHT' | 'UP_CLEAR' | 'DOWN_CLEAR';

export interface WeightTrend {
  /** Seven-day rolling average; null while the window holds fewer than four entries. */
  average: number | null;
  /** Entries the average was built from. */
  entries: number;
  /** Change against the average of fourteen and twenty-eight days ago (document 14 §2.3). */
  delta14: number | null;
  delta28: number | null;
  direction14: TrendDirection | null;
  direction28: TrendDirection | null;
}

export interface WaistTrend {
  latest: number | null;
  /** Change over four weeks, when at least two entries fall in that span (document 14 §3.2). */
  delta4w: number | null;
  direction: TrendDirection | null;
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
/** A single waist measurement carries about a centimetre of noise (document 14 §3.2). */
export const WAIST_NOISE_CM = 1;
export const WAIST_CLEAR_CM = 2;

const dayMs = 86_400_000;
const parse = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const shift = (iso: string, days: number) =>
  new Date(parse(iso) + days * dayMs).toISOString().slice(0, 10);

/**
 * Seven-day rolling average of body weight ending on `on` (document 14 §2.2). Missing days are
 * never interpolated: the average works with what exists, and below four entries it is null,
 * because a number built from two mornings would be read as if it meant something.
 */
export function weightAverage(
  entries: readonly BodyEntry[],
  on: string,
  windowDays = WEIGHT_WINDOW_DAYS,
): { average: number | null; entries: number } {
  const from = parse(shift(on, -(windowDays - 1)));
  const to = parse(on);
  const values = entries
    .filter((e) => typeof e.weightKg === 'number' && parse(e.date) >= from && parse(e.date) <= to)
    .map((e) => e.weightKg as number);
  if (values.length < WEIGHT_MIN_ENTRIES) return { average: null, entries: values.length };
  // Summed in tenths, which the protocol already records in: adding 99.15 in binary lands just
  // under the half and rounds the wrong way, and a body-weight average must not wobble like that.
  const tenths = values.reduce((sum, kg) => sum + Math.round(kg * 10), 0);
  return { average: Math.round(tenths / values.length) / 10, entries: values.length };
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
    today.average === null || past === null ? null : Math.round((today.average - past) * 10) / 10;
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
 * Waist over four weeks (document 14 §3.2). One centimetre is inside the noise of a single
 * measurement, so it is only called a direction at two centimetres, or when a smaller change
 * held across two consecutive readings.
 */
export function waistTrend(entries: readonly BodyEntry[], on: string): WaistTrend {
  const measured = entries
    .filter((e) => typeof e.waistCm === 'number' && parse(e.date) <= parse(on))
    .slice()
    .sort((a, b) => parse(a.date) - parse(b.date));
  const latest = measured.at(-1);
  if (!latest) return { latest: null, delta4w: null, direction: null };

  const from = parse(shift(on, -28));
  const inWindow = measured.filter((e) => parse(e.date) >= from);
  if (inWindow.length < 2)
    return { latest: latest.waistCm as number, delta4w: null, direction: null };

  const first = inWindow[0] as BodyEntry;
  const delta =
    (Math.round((latest.waistCm as number) * 10) - Math.round((first.waistCm as number) * 10)) / 10;
  const size = Math.abs(delta);
  const heldTwice =
    inWindow.length >= 3 &&
    size >= WAIST_NOISE_CM &&
    Math.sign((inWindow.at(-2)?.waistCm as number) - (first.waistCm as number)) ===
      Math.sign(delta);
  const direction: TrendDirection =
    size >= WAIST_CLEAR_CM || heldTwice ? (delta > 0 ? 'UP_SLIGHT' : 'DOWN_SLIGHT') : 'STABLE';
  return { latest: latest.waistCm as number, delta4w: delta, direction };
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
  const mass =
    weight.direction28 === null
      ? `Prosek mase ${weight.average} kg; za trend treba još merenja.`
      : weight.direction28 === 'STABLE'
        ? `Masa stabilna na ${weight.average} kg.`
        : weight.direction28.startsWith('DOWN')
          ? `Masa u padu, prosek ${weight.average} kg.`
          : `Masa u rastu, prosek ${weight.average} kg.`;
  if (waist.direction === null) return mass;
  const belly =
    waist.direction === 'STABLE'
      ? 'struk stabilan'
      : waist.direction.startsWith('DOWN')
        ? 'struk u padu'
        : 'struk u rastu';
  return `${mass} Uz to, ${belly} (${waist.latest} cm).`;
}

/**
 * Relative strength (document 14 §7): always shown paired with the absolute number, and never
 * shown at all while the average is missing, because dividing by a guess produces a guess.
 */
export function relativeStrength(e1rm: number, bodyweightAverage: number | null): number | null {
  if (bodyweightAverage === null || bodyweightAverage <= 0) return null;
  return Math.round((e1rm / bodyweightAverage) * 100) / 100;
}
