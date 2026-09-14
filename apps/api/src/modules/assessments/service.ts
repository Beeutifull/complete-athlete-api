import type { Assessment } from '@complete-athlete/domain';
import { type Derived, deriveParameterValues } from '@complete-athlete/engine';
import { NotFoundError } from '../../lib/errors.js';
import type { AthleteRepo } from '../athletes/repo.js';
import type { AthleteService } from '../athletes/service.js';
import type { AssessmentRepo, AssessmentRow } from './repo.js';

export interface SavedAssessment {
  row: AssessmentRow;
  derived: Derived;
}

/**
 * Stores the assessment as entered and what the engine derived from it (document 05 §4), and
 * updates the athlete's training status. The assignment later copies `derived` and stops
 * depending on the assessment.
 */
export function assessmentService(
  repo: AssessmentRepo,
  athletes: AthleteRepo,
  access: AthleteService,
) {
  return {
    async create(userId: string, athleteId: string, body: Assessment): Promise<SavedAssessment> {
      const athlete = await access.assertAccess(userId, athleteId);
      const derived = deriveParameterValues({
        assessment: body,
        restrictions: athlete.profile.restrictions,
        birthDate: athlete.birthDate ?? undefined,
      });
      const row = await repo.insert({
        athleteId,
        assessedOn: body.date,
        body,
        derived: derived.parameterValues,
      });
      await athletes.setTrainingStatus(athleteId, derived.parameterValues.trainingStatus);
      return { row, derived };
    },
    async latest(userId: string, athleteId: string): Promise<AssessmentRow> {
      await access.assertAccess(userId, athleteId);
      const row = await repo.latest(athleteId);
      if (!row) throw new NotFoundError('assessment for athlete', athleteId);
      return row;
    },
  };
}
export type AssessmentService = ReturnType<typeof assessmentService>;
