export type Weekday = 'MON' | 'TUE' | 'WED' | 'THU' | 'FRI' | 'SAT' | 'SUN';
export const WEEKDAYS: readonly Weekday[] = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];

export interface ScheduleInput {
  /** Session order for the week (document 07 §2: order, not date). */
  order: readonly string[];
  /** Preferred day per session; a session is never pulled earlier than its day while the week is on track. */
  dayMapping: Readonly<Record<string, Weekday>>;
  /** Sessions that count as strength (≥ 48 h apart, at most one per day). */
  strengthSessions: readonly string[];
  today: Weekday;
  /** Sessions already completed this week. */
  done: readonly string[];
  /** Day of the last completed strength session this week, for the 48 h gap. */
  lastStrengthDay?: Weekday | undefined;
  carryOverMax?: number | undefined;
  /** Which sessions to give up first when the week cannot hold them (document 07 §2: [C, Z, R]). */
  dropPriority?: readonly string[] | undefined;
  /** Whole days between strength sessions; 2 ≈ 48 h. */
  minDaysBetweenStrength?: number | undefined;
}

export interface PlannedSession {
  sessionId: string;
  day: Weekday;
}

export interface WeekSchedule {
  /** First session planned for today, if any. */
  next: string | null;
  planned: PlannedSession[];
  /** Strength sessions that move to the start of next week (at most carryOverMax). */
  carryOver: string[];
  /** Sessions that neither fit this week nor carry over; logged as missed. */
  dropped: string[];
}

const dayIndex = (d: Weekday) => WEEKDAYS.indexOf(d);

/**
 * Re-plans the rest of the week (document 07 §2). Sessions keep their order; a missed day means the
 * next free day takes the next session in order. Strength sessions need ≥ 48 h between them; Zone 2
 * and mobility may share a day with strength when nothing else fits. The week ends on Sunday: at most
 * `carryOverMax` strength sessions roll into next week as its first sessions, the rest are dropped by
 * `dropPriority`.
 */
export function scheduleWeek(input: ScheduleInput): WeekSchedule {
  const strength = new Set(input.strengthSessions);
  const minGap = input.minDaysBetweenStrength ?? 2;
  const carryOverMax = input.carryOverMax ?? 1;
  const dropPriority = input.dropPriority ?? [];
  const doneSet = new Set(input.done);
  const remaining = input.order.filter((id) => !doneSet.has(id));
  const todayIdx = dayIndex(input.today);
  const days = WEEKDAYS.slice(todayIdx);
  let lastStrength = input.lastStrengthDay
    ? dayIndex(input.lastStrengthDay)
    : Number.NEGATIVE_INFINITY;

  const planned: PlannedSession[] = [];
  const queue = [...remaining];
  const usedForStrength = new Set<Weekday>();
  const usedForOther = new Set<Weekday>();

  // Pass 1: one session per day, in order, never before its preferred day, strength gap respected.
  for (const day of days) {
    const d = dayIndex(day);
    const candidate = queue[0];
    if (candidate === undefined) break;
    const preferred = input.dayMapping[candidate];
    const preferredIdx = preferred ? dayIndex(preferred) : d;
    if (d < preferredIdx) continue; // on track: wait for its own day
    if (strength.has(candidate)) {
      if (d - lastStrength < minGap) continue;
      lastStrength = d;
      usedForStrength.add(day);
    } else {
      usedForOther.add(day);
    }
    planned.push({ sessionId: candidate, day });
    queue.shift();
  }

  // Pass 2: leftover Zone 2 / mobility may double up on a strength-only day (document 07 §2).
  for (const id of [...queue]) {
    if (strength.has(id)) continue;
    const day = days.find((x) => usedForStrength.has(x) && !usedForOther.has(x));
    if (!day) continue;
    planned.push({ sessionId: id, day });
    usedForOther.add(day);
    queue.splice(queue.indexOf(id), 1);
  }
  planned.sort(
    (a, b) =>
      dayIndex(a.day) - dayIndex(b.day) ||
      input.order.indexOf(a.sessionId) - input.order.indexOf(b.sessionId),
  );

  // Leftovers: strength carries over (up to the cap), everything else drops by priority.
  const leftoverStrength = queue.filter((id) => strength.has(id));
  const leftoverOther = queue.filter((id) => !strength.has(id));
  const byPriority = (ids: string[]) =>
    [...ids].sort(
      (a, b) =>
        rank(dropPriority, a) - rank(dropPriority, b) ||
        input.order.indexOf(a) - input.order.indexOf(b),
    );
  const droppedStrength = byPriority(leftoverStrength).slice(
    0,
    Math.max(leftoverStrength.length - carryOverMax, 0),
  );
  const carryOver = leftoverStrength.filter((id) => !droppedStrength.includes(id));
  const dropped = [...droppedStrength, ...byPriority(leftoverOther)];

  const next = planned.find((p) => p.day === input.today)?.sessionId ?? null;
  return { next, planned, carryOver, dropped };
}

function rank(priority: readonly string[], id: string): number {
  const i = priority.indexOf(id);
  return i === -1 ? priority.length : i;
}
