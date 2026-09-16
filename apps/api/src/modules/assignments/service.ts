import type { ParameterValues } from '@complete-athlete/domain';
import { WEEKDAYS } from '@complete-athlete/engine';
import type { ContentCache } from '../../lib/content.js';
import { addDays, weekdayOf } from '../../lib/dates.js';
import { AppError, ConflictError, NotFoundError } from '../../lib/errors.js';
import type { AssessmentRepo } from '../assessments/repo.js';
import type { AthleteService } from '../athletes/service.js';
import type { AssignmentRepo, AssignmentRow } from './repo.js';

export interface CreateAssignmentInput {
  templateId: string;
  templateVersion?: string | undefined;
  startDate: string;
  dayMapping?: Record<string, string> | undefined;
}

/**
 * Links an athlete to a template version (document 15 §2). Parameters come from the latest
 * assessment; the day mapping defaults to the template's. One ACTIVE assignment per athlete,
 * enforced here (409) and by the database (unique partial index).
 */
export function assignmentService(
  repo: AssignmentRepo,
  assessments: AssessmentRepo,
  content: ContentCache,
  access: AthleteService,
) {
  return {
    async create(
      userId: string,
      athleteId: string,
      input: CreateAssignmentInput,
    ): Promise<AssignmentRow> {
      await access.assertAccess(userId, athleteId);
      const open = await repo.active(athleteId);
      if (open) {
        // A plan whose last week has passed is over; it must not block the next one (COM-61).
        const template = await content.template(open.templateId, open.templateVersion);
        const weeks = template.blocks.reduce((sum, b) => sum + b.meta.weeks, 0);
        const lastDay = addDays(open.startDate, weeks * 7 - 1);
        if (lastDay >= todayIso())
          throw new ConflictError('athlete already has an ACTIVE assignment');
        await repo.complete(open.id);
      }
      const assessment = await assessments.latest(athleteId);
      if (!assessment?.derived)
        throw new ConflictError('an assessment is required before assigning a program');
      const version = input.templateVersion ?? (await content.latestVersion(input.templateId));
      const template = await content.template(input.templateId, version);
      const dayMapping = input.dayMapping ?? template.scheduling.defaultDayMapping;
      for (const sessionId of Object.keys(dayMapping)) {
        if (!template.scheduling.order.includes(sessionId))
          throw new NotFoundError('session in template', sessionId);
      }
      // The plan week runs from `startDate`, while re-planning inside the week runs from the day
      // the first session sits on (document 07 §2). If the two disagree, the week is short by the
      // difference and the sessions at the end of the order are dropped **every** week — silently,
      // week after week. Cheaper to refuse the start date than to lose Saturday forever.
      const first = firstDay(dayMapping);
      if (first && weekdayOf(input.startDate) !== first) {
        throw new AppError(
          400,
          'BAD_REQUEST',
          `program starts on ${first}: pick a start date that falls on that day, or move the day mapping`,
        );
      }
      return repo.insert({
        athleteId,
        templateId: input.templateId,
        templateVersion: version,
        startDate: input.startDate,
        parameterValues: assessment.derived,
        dayMapping,
      });
    },
    /**
     * Pulls the parameters of the latest assessment into the ACTIVE assignment (COM-47).
     * Progression parameters are frozen on purpose, so this never happens silently: without
     * `confirm` it only reports what would change. Safety facts (restrictions, clearance, pain)
     * do not go through here; they are read live on every resolve.
     */
    async reparameterize(
      userId: string,
      athleteId: string,
      confirm: boolean,
    ): Promise<ReparameterizeResult> {
      await access.assertAccess(userId, athleteId);
      const assignment = await repo.active(athleteId);
      if (!assignment) throw new NotFoundError('active assignment for athlete', athleteId);
      const assessment = await assessments.latest(athleteId);
      if (!assessment?.derived) throw new ConflictError('no assessment to take parameters from');
      const changes = diffParameters(assignment.parameterValues, assessment.derived);
      if (!confirm) return { applied: false, assessedOn: assessment.assessedOn, changes };
      await repo.setParameterValues(assignment.id, assessment.derived);
      return { applied: true, assessedOn: assessment.assessedOn, changes };
    },

    async active(userId: string, athleteId: string): Promise<AssignmentRow> {
      await access.assertAccess(userId, athleteId);
      const row = await repo.active(athleteId);
      if (!row) throw new NotFoundError('active assignment for athlete', athleteId);
      return row;
    },
  };
}
export type AssignmentService = ReturnType<typeof assignmentService>;

export interface ParameterChange {
  field: string;
  from: string | null;
  to: string | null;
}

export interface ReparameterizeResult {
  applied: boolean;
  assessedOn: string;
  changes: ParameterChange[];
}

/** Human-readable difference between the frozen parameters and a new assessment. */
export function diffParameters(current: ParameterValues, next: ParameterValues): ParameterChange[] {
  const changes: ParameterChange[] = [];
  const ids = new Set([...Object.keys(current.e1rm ?? {}), ...Object.keys(next.e1rm ?? {})]);
  for (const id of [...ids].sort()) {
    const from = current.e1rm?.[id];
    const to = next.e1rm?.[id];
    if (from !== to)
      changes.push({
        field: `e1rm.${id}`,
        from: from?.toString() ?? null,
        to: to?.toString() ?? null,
      });
  }
  if (current.trainingStatus !== next.trainingStatus) {
    changes.push({
      field: 'trainingStatus',
      from: current.trainingStatus,
      to: next.trainingStatus,
    });
  }
  const zone = (z: ParameterValues['zone2']) => (z ? `${z.hrFloor}–${z.hrCeiling}` : null);
  if (zone(current.zone2) !== zone(next.zone2)) {
    changes.push({ field: 'zone2', from: zone(current.zone2), to: zone(next.zone2) });
  }
  const skills = new Set([
    ...Object.keys(current.skillLevels ?? {}),
    ...Object.keys(next.skillLevels ?? {}),
  ]);
  for (const id of [...skills].sort()) {
    const from = current.skillLevels?.[id];
    const to = next.skillLevels?.[id];
    if (from !== to) {
      changes.push({
        field: `skillLevels.${id}`,
        from: from?.toString() ?? null,
        to: to?.toString() ?? null,
      });
    }
  }
  return changes;
}

/** The weekday the plan week opens on: the earliest day any session is mapped to. */
function firstDay(dayMapping: Readonly<Record<string, string>>): string | undefined {
  let earliest: number | undefined;
  for (const day of Object.values(dayMapping)) {
    const index = WEEKDAYS.indexOf(day as (typeof WEEKDAYS)[number]);
    if (index >= 0 && (earliest === undefined || index < earliest)) earliest = index;
  }
  return earliest === undefined ? undefined : WEEKDAYS[earliest];
}

/** Today in UTC: the plan's last day is a date, and a date is the same everywhere it is compared. */
function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}
