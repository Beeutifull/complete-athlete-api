import type { AthleteProfile } from '@complete-athlete/domain';
import { isValidTimeZone } from '../../lib/dates.js';
import { AppError, ForbiddenError, NotFoundError } from '../../lib/errors.js';
import type { AthleteRepo, AthleteRow } from './repo.js';

export interface CreateAthleteInput {
  displayName: string;
  sex?: string | undefined;
  birthDate?: string | undefined;
  heightCm?: number | undefined;
  timezone: string;
  profile?: AthleteProfile | undefined;
}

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
    assertAccess: async (userId: string, athleteId: string): Promise<AthleteRow> =>
      loadOwned(userId, athleteId),
    list: (userId: string) => repo.listByUser(userId),
    async create(userId: string, input: CreateAthleteInput): Promise<AthleteRow> {
      if (!isValidTimeZone(input.timezone))
        throw new AppError(400, 'VALIDATION', `unknown IANA time zone '${input.timezone}'`, [
          { path: 'body.timezone', message: 'unknown time zone' },
        ]);
      return repo.insert({
        userId,
        displayName: input.displayName,
        sex: input.sex,
        birthDate: input.birthDate,
        heightCm: input.heightCm,
        timezone: input.timezone,
        profile: input.profile ?? { goals: [], equipment: [], restrictions: [], injuries: [] },
      });
    },
  };
}
export type AthleteService = ReturnType<typeof athleteService>;
