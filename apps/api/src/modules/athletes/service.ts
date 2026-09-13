import { ForbiddenError, NotFoundError } from '../../lib/errors.js';
import type { AthleteRepo, AthleteRow } from './repo.js';

/**
 * Ownership rule for V1: a user sees only athletes where `athletes.user_id` is theirs.
 * A `coach_athletes` table later extends `canAccess` without touching routes (ADR 0007).
 */
export function athleteService(repo: AthleteRepo) {
  async function loadOwned(userId: string, athleteId: string): Promise<AthleteRow> {
    const athlete = await repo.findById(athleteId);
    if (!athlete) throw new NotFoundError('athlete', athleteId);
    if (athlete.userId !== userId) throw new ForbiddenError('this athlete belongs to another user');
    return athlete;
  }
  return {
    get: loadOwned,
    /** For other modules: throws unless the user may act on the athlete. */
    assertAccess: async (userId: string, athleteId: string): Promise<void> => {
      await loadOwned(userId, athleteId);
    },
  };
}
export type AthleteService = ReturnType<typeof athleteService>;
