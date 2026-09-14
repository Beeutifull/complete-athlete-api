import type { ParameterValues, ProgramTemplate, ResolvedSession } from '@complete-athlete/domain';
import { resolveSession, scheduleWeek, type WeekSchedule } from '@complete-athlete/engine';
import type { ContentCache } from '../../lib/content.js';
import { addDays, daysBetween, todayIn, weekdayOf } from '../../lib/dates.js';
import { AppError, NotFoundError } from '../../lib/errors.js';
import type { AssignmentRepo } from '../assignments/repo.js';
import type { AthleteService } from '../athletes/service.js';
import type { WorkoutRepo, WorkoutRow } from './repo.js';

export interface TodayResult {
  date: string;
  /** Plan week (1-based from startDate) and its block/week mapping. */
  week: {
    index: number;
    blockId: string;
    weekInBlock: number;
    kind: 'TRAINING' | 'ASSESSMENT' | 'COMPLETED';
  };
  schedule: WeekSchedule | null;
  workout: WorkoutRow | null;
  session: ResolvedSession | null;
  plannedSets: number;
}

const STRENGTH_TYPES = new Set(['STRENGTH', 'HYPERTROPHY', 'CALISTHENICS']);

/**
 * GET /athletes/:id/workouts/today (document 15 §5–§6, 07 §2). Reads: athlete (access), active
 * assignment, this week's workouts; content from the cache. Writes: the workout and its
 * planned sets once per date (idempotent). Everything between is pure engine code.
 */
export function workoutService(
  repo: WorkoutRepo,
  assignments: AssignmentRepo,
  content: ContentCache,
  access: AthleteService,
) {
  return {
    async today(userId: string, athleteId: string, dateParam?: string): Promise<TodayResult> {
      const athlete = await access.assertAccess(userId, athleteId);
      const date = dateParam ?? todayIn(athlete.timezone);
      const assignment = await assignments.active(athleteId);
      if (!assignment) throw new NotFoundError('active assignment for athlete', athleteId);
      const [template, exercises] = await Promise.all([
        content.template(assignment.templateId, assignment.templateVersion),
        content.exercises(),
      ]);

      const dayOffset = daysBetween(assignment.startDate, date);
      if (dayOffset < 0)
        throw new AppError(409, 'CONFLICT', `program starts on ${assignment.startDate}`);
      const weekIndex = Math.floor(dayOffset / 7) + 1;
      const located = locateWeek(template, weekIndex);
      const weekStart = addDays(assignment.startDate, (weekIndex - 1) * 7);
      const weekEnd = addDays(weekStart, 6);

      if (located.kind !== 'TRAINING') {
        return {
          date,
          week: { index: weekIndex, ...located },
          schedule: null,
          workout: null,
          session: null,
          plannedSets: 0,
        };
      }
      const block = template.blocks.find((b) => b.meta.id === located.blockId);
      if (!block) throw new NotFoundError('block', located.blockId);

      const existing = await repo.inRange(assignment.id, weekStart, weekEnd);
      const todays = existing.find((w) => w.plannedOn === date);
      const done = existing
        .filter((w) => w.status === 'COMPLETED' && w.plannedOn !== date)
        .map((w) => w.sessionId);
      const strength = block.sessions
        .filter((s) => STRENGTH_TYPES.has(s.meta.primaryType))
        .map((s) => s.meta.id);
      const lastStrength = existing
        .filter(
          (w) => w.status === 'COMPLETED' && strength.includes(w.sessionId) && w.plannedOn < date,
        )
        .map((w) => weekdayOf(w.plannedOn))
        .at(-1);
      const order = template.scheduling.order.filter((id) =>
        block.sessions.some((s) => s.meta.id === id),
      );
      const schedule = scheduleWeek({
        order,
        dayMapping: assignment.dayMapping as Record<string, ReturnType<typeof weekdayOf>>,
        strengthSessions: strength,
        today: weekdayOf(date),
        done,
        lastStrengthDay: lastStrength,
        carryOverMax: template.scheduling.carryOverMax,
        dropPriority: template.scheduling.dropPriority,
      });

      const sessionId = todays?.sessionId ?? schedule.next;
      if (!sessionId) {
        return {
          date,
          week: { index: weekIndex, ...located },
          schedule,
          workout: null,
          session: null,
          plannedSets: 0,
        };
      }
      const state = assignment.state as {
        loads?: Record<string, number>;
        openGates?: string[];
        missingEquipment?: string[];
      };
      const session = resolveSession({
        template,
        blockId: located.blockId,
        weekIndex: located.weekInBlock,
        sessionId,
        date,
        athlete: {
          parameterValues: assignment.parameterValues as ParameterValues,
          exercises,
          state,
        },
      });
      if (todays) {
        return {
          date,
          week: { index: weekIndex, ...located },
          schedule,
          workout: todays,
          session,
          plannedSets: await repo.countSets(todays.id),
        };
      }
      const created = await repo.createPlanned({ athleteId, assignmentId: assignment.id, session });
      if (assignment.currentWeekIndex !== weekIndex)
        await assignments.setCurrentWeek(assignment.id, weekIndex);
      return {
        date,
        week: { index: weekIndex, ...located },
        schedule,
        workout: created.workout,
        session,
        plannedSets: created.plannedSets,
      };
    },
  };
}
export type WorkoutService = ReturnType<typeof workoutService>;

/** Plan week (1-based) → block and week within it; blocks are consecutive (document 15 §2). */
export function locateWeek(
  template: ProgramTemplate,
  weekIndex: number,
): { blockId: string; weekInBlock: number; kind: 'TRAINING' | 'ASSESSMENT' | 'COMPLETED' } {
  let offset = 0;
  for (const block of template.blocks) {
    if (weekIndex <= offset + block.meta.weeks) {
      return {
        blockId: block.meta.id,
        weekInBlock: weekIndex - offset,
        kind: block.type === 'ASSESSMENT' ? 'ASSESSMENT' : 'TRAINING',
      };
    }
    offset += block.meta.weeks;
  }
  const last = template.blocks.at(-1);
  return { blockId: last?.meta.id ?? '', weekInBlock: 0, kind: 'COMPLETED' };
}
