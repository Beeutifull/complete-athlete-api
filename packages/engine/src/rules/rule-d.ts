import type { Decision } from '../decision.js';
import { fmt } from '../session.js';

export interface RuleDParams {
  /** Zone 2 heart-rate window from the assessment (document 05 §4.3). */
  hrFloor?: number | undefined;
  hrCeiling?: number | undefined;
  /** How much the weekly total may grow (document 06 §7). */
  weeklyCapPct?: number | undefined;
  maxMinutesPerSession?: number | undefined;
  /** Zone 2 is an RPE 3–4 effort; above this the dose does not grow. */
  maxRpe?: number | undefined;
}

/** One Zone 2 session as it was logged (`cardio_logs`). */
export interface AerobicSession {
  minutes: number;
  avgHr?: number | undefined;
  /** Minutes inside the window, when the wearable reported them; otherwise derived from avgHr. */
  minutesInZone?: number | undefined;
  rpe?: number | undefined;
  avgWatts?: number | undefined;
  /** Heat, caffeine, bad sleep, changed cadence: kept out of the trend (document 06 §7). */
  flagged?: boolean | undefined;
}

export interface RuleDWeek {
  /** Zone 2 sessions actually performed in the week that just ended. */
  sessions: readonly AerobicSession[];
  /** Zone 2 sessions the plan asked for in that week. */
  plannedSessions: number;
  /** Minutes the plan asked for in that week, per session id; their sum is the baseline. */
  previousMinutes: Readonly<Record<string, number>>;
  /** Minutes the plan asks for in the coming week, per session id. */
  nextMinutes: Readonly<Record<string, number>>;
}

export interface AerobicOutcome extends Decision {
  /** Share of the planned Zone 2 sessions that were performed. */
  completed: number;
  /** Share of the logged minutes that fell inside the window; null when no session carried a heart rate. */
  inZonePct: number | null;
  /** Efficiency factor, watts per beat, over the sessions that carry both (document 06 §7). */
  ef: number | null;
}

export const AEROBIC_MIN_COMPLETED = 0.66;
export const AEROBIC_MIN_IN_ZONE = 0.8;
/** Below this the advice is to slow down, not to add minutes. */
export const AEROBIC_POOR_IN_ZONE = 0.6;
export const AEROBIC_WEEKLY_CAP_PCT = 15;
export const AEROBIC_MAX_MINUTES = 60;
export const AEROBIC_MAX_RPE = 4;
/** Zone 2 doses are shown in whole five-minute steps. */
export const AEROBIC_STEP_MINUTES = 5;

const round5 = (n: number) =>
  Math.max(Math.round(n / AEROBIC_STEP_MINUTES) * AEROBIC_STEP_MINUTES, 0);
const sum = (values: Iterable<number>) => [...values].reduce((a, b) => a + b, 0);

/**
 * Rule D, aerobic progression (document 06 §7). The unit of decision is the **week**: at the end
 * of one, completion, time in the heart-rate window and effort decide whether the plan's next
 * dose is allowed through, and the weekly total never grows by more than the cap.
 *
 * The plan proposes the ramp; this rule only ever restrains it. That keeps one source of shape
 * (the template) and one source of restraint (the engine), instead of two ramps that disagree.
 */
export function aerobicWeek(params: RuleDParams, week: RuleDWeek): AerobicOutcome {
  const maxRpe = params.maxRpe ?? AEROBIC_MAX_RPE;
  const capPct = params.weeklyCapPct ?? AEROBIC_WEEKLY_CAP_PCT;
  const maxPerSession = params.maxMinutesPerSession ?? AEROBIC_MAX_MINUTES;

  const previousTotal = sum(Object.values(week.previousMinutes));
  const plannedNextTotal = sum(Object.values(week.nextMinutes));
  const completed = week.plannedSessions > 0 ? week.sessions.length / week.plannedSessions : 0;
  const { inZonePct, minutesWithHr } = timeInZone(week.sessions, params);
  const rated = week.sessions.map((s) => s.rpe).filter((r): r is number => typeof r === 'number');
  const avgRpe = rated.length > 0 ? Math.round((sum(rated) / rated.length) * 2) / 2 : undefined;
  const ef = efficiencyFactor(week.sessions);

  const base: Pick<AerobicOutcome, 'completed' | 'inZonePct' | 'ef'> & { avgRpe?: number } = {
    completed: Math.round(completed * 100) / 100,
    inZonePct,
    ef,
    ...(avgRpe !== undefined ? { avgRpe } : {}),
  };

  const hold = (reason: string): AerobicOutcome => ({
    ...base,
    action: 'HOLD',
    nextZone2Minutes: distribute(
      Math.min(previousTotal, plannedNextTotal),
      week.nextMinutes,
      maxPerSession,
    ),
    reason,
  });

  if (week.sessions.length === 0) {
    return hold(
      `Nijedna Zone 2 sesija nije zabeležena. Ostajemo na ${fmt(previousTotal)} min nedeljno.`,
    );
  }
  if (completed < AEROBIC_MIN_COMPLETED) {
    return hold(
      `Odrađeno ${week.sessions.length} od ${week.plannedSessions} aerobnih sesija. Doza ostaje ${fmt(previousTotal)} min dok se ritam ne vrati.`,
    );
  }
  if (avgRpe !== undefined && avgRpe > maxRpe) {
    return hold(
      `Prosek RPE ${fmt(avgRpe)} je iznad ${fmt(maxRpe)}: to više nije Zone 2. Uspori do testa pričanja, minuti ostaju ${fmt(previousTotal)}.`,
    );
  }
  if (inZonePct === null) {
    return hold(
      `Nijedna sesija nema puls, pa se ne zna koliko je bilo u zoni. Minuti ostaju ${fmt(previousTotal)}; upiši prosečan puls.`,
    );
  }
  if (inZonePct < AEROBIC_POOR_IN_ZONE) {
    return hold(
      `Samo ${fmt(Math.round(inZonePct * 100))}% od ${fmt(minutesWithHr)} min bilo je u zoni. Spusti intenzitet, minuti ostaju ${fmt(previousTotal)}.`,
    );
  }
  if (inZonePct < AEROBIC_MIN_IN_ZONE) {
    return hold(
      `${fmt(Math.round(inZonePct * 100))}% vremena u zoni, treba ${fmt(AEROBIC_MIN_IN_ZONE * 100)}%. Minuti ostaju ${fmt(previousTotal)} još nedelju.`,
    );
  }

  const capTotal = round5(previousTotal * (1 + capPct / 100));
  const allowedTotal = Math.min(plannedNextTotal, capTotal);
  const nextZone2Minutes = distribute(allowedTotal, week.nextMinutes, maxPerSession);
  const actualTotal = sum(Object.values(nextZone2Minutes));

  if (actualTotal <= previousTotal) {
    return {
      ...base,
      action: 'HOLD',
      nextZone2Minutes,
      reason: `Nedelja je prošla čisto, ali plan ne traži više minuta. Ostajemo na ${fmt(actualTotal)} min.`,
    };
  }
  const capped = plannedNextTotal > capTotal;
  return {
    ...base,
    action: 'INCREASE',
    nextZone2Minutes,
    reason: capped
      ? `Plan traži ${fmt(plannedNextTotal)} min, a najviše je ${fmt(capPct)}% više od ${fmt(previousTotal)}. Sledeća nedelja: ${fmt(actualTotal)} min.`
      : `${fmt(Math.round(inZonePct * 100))}% u zoni na RPE ${fmt(avgRpe ?? maxRpe)}. Sledeća nedelja: ${fmt(actualTotal)} min.`,
  };
}

/**
 * Time inside the window. A wearable that reports it is believed; otherwise the session counts
 * whole or not at all by its average heart rate, which is the best a single number allows.
 * Sessions with no heart rate at all leave the ratio alone instead of being guessed at.
 */
function timeInZone(
  sessions: readonly AerobicSession[],
  params: RuleDParams,
): { inZonePct: number | null; minutesWithHr: number } {
  let minutes = 0;
  let inZone = 0;
  for (const s of sessions) {
    if (s.minutesInZone !== undefined) {
      minutes += s.minutes;
      inZone += Math.min(s.minutesInZone, s.minutes);
      continue;
    }
    if (s.avgHr === undefined) continue;
    minutes += s.minutes;
    const floor = params.hrFloor ?? 0;
    const ceiling = params.hrCeiling ?? Number.POSITIVE_INFINITY;
    if (s.avgHr >= floor && s.avgHr <= ceiling) inZone += s.minutes;
  }
  return {
    inZonePct: minutes > 0 ? Math.round((inZone / minutes) * 100) / 100 : null,
    minutesWithHr: minutes,
  };
}

/** Watts per beat, over the unflagged sessions that carry both numbers (document 06 §7). */
function efficiencyFactor(sessions: readonly AerobicSession[]): number | null {
  const usable = sessions.filter((s) => !s.flagged && s.avgWatts !== undefined && s.avgHr);
  if (usable.length === 0) return null;
  const values = usable.map((s) => (s.avgWatts as number) / (s.avgHr as number));
  return Math.round((sum(values) / values.length) * 1000) / 1000;
}

/**
 * Spreads a weekly total over the sessions the plan named, keeping their proportions and the
 * five-minute step the app shows. Largest remainder first, so the parts add up to the total
 * instead of drifting a step per session.
 */
export function distribute(
  total: number,
  planned: Readonly<Record<string, number>>,
  maxPerSession: number,
): Record<string, number> {
  const entries = Object.entries(planned);
  const plannedTotal = sum(entries.map(([, m]) => m));
  if (plannedTotal <= 0) return {};
  if (total >= plannedTotal) {
    return Object.fromEntries(entries.map(([id, m]) => [id, Math.min(m, maxPerSession)]));
  }
  const factor = total / plannedTotal;
  const scaled = entries.map(([id, m]) => {
    const exact = m * factor;
    const floored = Math.floor(exact / AEROBIC_STEP_MINUTES) * AEROBIC_STEP_MINUTES;
    return { id, minutes: Math.max(floored, AEROBIC_STEP_MINUTES), remainder: exact - floored };
  });
  let left = total - sum(scaled.map((s) => s.minutes));
  for (const part of [...scaled].sort((a, b) => b.remainder - a.remainder)) {
    if (left < AEROBIC_STEP_MINUTES) break;
    if (part.minutes + AEROBIC_STEP_MINUTES > maxPerSession) continue;
    part.minutes += AEROBIC_STEP_MINUTES;
    left -= AEROBIC_STEP_MINUTES;
  }
  return Object.fromEntries(scaled.map((p) => [p.id, Math.min(p.minutes, maxPerSession)]));
}
