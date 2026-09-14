import type { Weekday } from '@complete-athlete/engine';
import { WEEKDAYS } from '@complete-athlete/engine';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Days from `from` to `to` (YYYY-MM-DD, calendar days, DST-proof via UTC noon). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.UTC(...parts(to)) - Date.UTC(...parts(from))) / DAY_MS);
}

export function addDays(date: string, days: number): string {
  const d = new Date(Date.UTC(...parts(date)) + days * DAY_MS);
  return d.toISOString().slice(0, 10);
}

/** Weekday of a calendar date; Monday-first names used by plans. */
export function weekdayOf(date: string): Weekday {
  const js = new Date(Date.UTC(...parts(date))).getUTCDay(); // 0 = Sunday
  return WEEKDAYS[(js + 6) % 7] as Weekday;
}

/** Today's calendar date in the athlete's IANA time zone. */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function parts(date: string): [number, number, number] {
  const [y, m, d] = date.split('-').map(Number);
  if (!y || !m || !d) throw new RangeError(`bad date ${date}`);
  return [y, m - 1, d];
}
