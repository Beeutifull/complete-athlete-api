import type { Assessment } from '@complete-athlete/domain';
import { type Derived, deriveParameterValues, readState } from '@complete-athlete/engine';
import { ConflictError, NotFoundError } from '../../lib/errors.js';
import type { AssignmentRepo } from '../assignments/repo.js';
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
  assignments?: AssignmentRepo,
) {
  return {
    async create(userId: string, athleteId: string, body: Assessment): Promise<SavedAssessment> {
      const athlete = await access.assertAccess(userId, athleteId);
      // A re-assessment (COM-66) may leave the ramps out: the assessment week ran them as sessions
      // and the plan's state holds what they measured. A first assessment has nowhere else to look.
      const active = assignments ? await assignments.active(athleteId) : undefined;
      const measured = active ? readState(active.state).measured : undefined;
      if (body.strength.length === 0 && !measured?.e1rm) {
        throw new ConflictError(
          'strength ramps are required: no plan has measured them yet (document 05 §3.4)',
        );
      }
      const derived = deriveParameterValues({
        assessment: body,
        restrictions: athlete.profile.restrictions,
        birthDate: athlete.birthDate ?? undefined,
        ...(measured ? { measured } : {}),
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
