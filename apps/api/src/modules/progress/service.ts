import type { ParameterValues } from '@complete-athlete/domain';
import {
  e1rm,
  planWeekAt,
  readCarry,
  readState,
  relativeStrength,
  repeatedWeeks,
  weightAverage,
  withCarry,
} from '@complete-athlete/engine';
import type { ContentCache } from '../../lib/content.js';
import { addDays, daysBetween, todayIn } from '../../lib/dates.js';
import { NotFoundError } from '../../lib/errors.js';
import type { AssignmentRepo } from '../assignments/repo.js';
import type { AthleteService } from '../athletes/service.js';
import type { BodyRepo } from '../body/repo.js';
import type { WorkoutRepo } from '../workouts/repo.js';
import { locateWeek, planZone2Minutes, zoneMinutes } from '../workouts/service.js';

/** One session's best estimate for a lift, and what it is worth against body weight. */
export interface StrengthPoint {
  date: string;
  e1rm: number;
  /** e1RM / seven-day body-weight average on that day (document 14 §7); null below four entries. */
  relative: number | null;
}

export interface ProgressResult {
  /** Where the plan stands today; null when no plan is active. */
  plan: {
    week: number;
    calendar: number;
    blockId: string;
    kind: 'TRAINING' | 'ASSESSMENT' | 'COMPLETED';
    startedOn: string;
  } | null;
  strength: { exerciseId: string; points: StrengthPoint[] }[];
  skills: { skillId: string; level: number; sessionsOnLevel: number }[];
  /** Aerobic minutes inside the window, per plan week, next to what the plan asked for. */
  zone2: { week: number; minutes: number; planned: number | null }[];
}

/**
 * GET /athletes/:id/progress (COM-64): the numbers behind the progress screen, gathered once so
 * the app does not have to pull the whole history and compute them itself. Trend, never a score:
 * document 14 §9 rules out grading, comparison and single-day comments, so this returns series
 * and leaves any comparison with the last assessment to the screen.
 */
export function progressService(
  workouts: WorkoutRepo,
  body: BodyRepo,
  assignments: AssignmentRepo,
  content: ContentCache,
  access: AthleteService,
) {
  return {
    async progress(
      userId: string,
      athleteId: string,
      query: { from?: string | undefined; to?: string | undefined } = {},
    ): Promise<ProgressResult> {
      const athlete = await access.assertAccess(userId, athleteId);
      const assignment = await assignments.active(athleteId);
      if (!assignment) throw new NotFoundError('active assignment for athlete', athleteId);
      const template = await content.template(assignment.templateId, assignment.templateVersion);
      // Skill levels live on the athlete, not on the plan (COM-67): the ladder does not fall
      // back to level 1 because a new program started.
      const state = withCarry(readState(assignment.state), readCarry(athlete.state));
      const parameterValues = assignment.parameterValues as ParameterValues;

      const today = todayIn(athlete.timezone);
      const from = query.from ?? assignment.startDate;
      const to = query.to ?? today;

      // The main lifts are the ones the assessment gave an e1RM for; a re-measured one is newer.
      const mainLifts = Object.keys({ ...parameterValues.e1rm, ...(state.measured?.e1rm ?? {}) });
      const [sets, bodyEntries, cardio] = await Promise.all([
        workouts.strengthSets(athleteId, mainLifts, from),
        // Seven days before the range, so the first session's average has a full window.
        body.between(athleteId, addDays(from, -7), to),
        workouts.cardioBetween(athleteId, from, to),
      ]);
      const entries = bodyEntries.map((row) => ({
        date: row.measuredOn,
        weightKg: row.weightKg,
        waistCm: row.waistCm,
      }));

      // Best qualifying set per session per lift (document 05 §3.4: RPE ≥ 7, ≤ 8 reps — the
      // estimator itself refuses anything else). Deload sessions are not evidence (document 13 §5).
      const best = new Map<string, Map<string, number>>();
      for (const row of sets) {
        if (row.phase === 'DELOAD' || row.plannedOn > to) continue;
        if (
          row.actualKg === null ||
          row.actualKg <= 0 ||
          row.actualReps === null ||
          row.rpe === null
        )
          continue;
        const estimate = e1rm(row.actualKg, row.actualReps, row.rpe);
        if (estimate === null) continue;
        const byDate = best.get(row.exerciseId) ?? new Map<string, number>();
        byDate.set(row.plannedOn, Math.max(byDate.get(row.plannedOn) ?? 0, estimate));
        best.set(row.exerciseId, byDate);
      }
      const strength = mainLifts.map((exerciseId) => ({
        exerciseId,
        points: [...(best.get(exerciseId) ?? new Map<string, number>()).entries()]
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([date, value]) => ({
            date,
            e1rm: value,
            // The average on the day of the lift, not today's (document 14 §7): history stays put.
            relative: relativeStrength(value, weightAverage(entries, date).average),
          })),
      }));

      const skills = Object.entries(state.skills ?? {}).map(([skillId, skill]) => ({
        skillId,
        level: skill.level,
        sessionsOnLevel: skill.sessionsOnLevel ?? 0,
      }));

      // Minutes inside the window (document 06 §7), by plan week. The calendar week comes from the
      // plan's start; a repeated week maps to the plan week it repeated (document 08 §3).
      const window = state.measured?.zone2 ?? {
        floor: parameterValues.zone2?.hrFloor,
        ceiling: parameterValues.zone2?.hrCeiling,
      };
      const band =
        window.floor !== undefined && window.ceiling !== undefined
          ? { floor: window.floor, ceiling: window.ceiling }
          : undefined;
      const repeated = repeatedWeeks(state.phase?.checks);
      const perWeek = new Map<number, number>();
      for (const row of cardio) {
        const offset = daysBetween(assignment.startDate, row.performedOn);
        if (offset < 0) continue;
        const week = planWeekAt(Math.floor(offset / 7) + 1, repeated);
        perWeek.set(week, (perWeek.get(week) ?? 0) + zoneMinutes(row, band));
      }
      const zone2 = [...perWeek.entries()]
        .sort(([a], [b]) => a - b)
        .map(([week, minutes]) => {
          const planned = Object.values(planZone2Minutes(template, week));
          return {
            week,
            minutes,
            planned: planned.length > 0 ? planned.reduce((sum, m) => sum + m, 0) : null,
          };
        });

      const offset = daysBetween(assignment.startDate, today);
      const calendar = Math.floor(Math.max(offset, 0) / 7) + 1;
      const week = planWeekAt(calendar, repeated);
      const located = locateWeek(template, week);
      return {
        plan: {
          week,
          calendar,
          blockId: located.blockId,
          kind: located.kind,
          startedOn: assignment.startDate,
        },
        strength,
        skills,
        zone2,
      };
    },
  };
}
export type ProgressService = ReturnType<typeof progressService>;
