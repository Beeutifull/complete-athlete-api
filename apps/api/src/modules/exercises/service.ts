import type { Exercise } from '@complete-athlete/domain';
import { NotFoundError } from '../../lib/errors.js';
import type { ExerciseFilter, ExerciseRepo } from './repo.js';

/**
 * Use cases for the exercise library. Thin today (read-only content), but this is where
 * rules that are not SQL live: e.g. hiding GATED exercises for an athlete with an ACL flag
 * once athletes exist (document 10 §1).
 */
export function exerciseService(repo: ExerciseRepo) {
  return {
    list(filter: ExerciseFilter): Promise<Exercise[]> {
      return repo.list(filter);
    },
    async get(id: string): Promise<Exercise> {
      const exercise = await repo.findById(id);
      if (!exercise) throw new NotFoundError('exercise', id);
      return exercise;
    },
  };
}
export type ExerciseService = ReturnType<typeof exerciseService>;
