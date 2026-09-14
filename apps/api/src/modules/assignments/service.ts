import type { ContentCache } from '../../lib/content.js';
import { ConflictError, NotFoundError } from '../../lib/errors.js';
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
      if (await repo.active(athleteId))
        throw new ConflictError('athlete already has an ACTIVE assignment');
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
      return repo.insert({
        athleteId,
        templateId: input.templateId,
        templateVersion: version,
        startDate: input.startDate,
        parameterValues: assessment.derived,
        dayMapping,
      });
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
