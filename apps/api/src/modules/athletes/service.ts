import { AthleteProfile, type AthleteProfilePatch } from '@complete-athlete/domain';
import { isValidTimeZone } from '../../lib/dates.js';
import { AppError, ForbiddenError, NotFoundError } from '../../lib/errors.js';
import type { AthletePatch, AthleteRepo, AthleteRow } from './repo.js';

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
    /**
     * PATCH /athletes/:id (COM-47). The profile carries the facts that protect the body —
     * restrictions, injuries, clinician clearance — and those are read live on every resolve,
     * so an injury reported today shapes tomorrow's session without touching the assignment.
     */
    async update(
      userId: string,
      athleteId: string,
      patch: Omit<AthletePatch, 'profile'> & { profile?: AthleteProfilePatch | undefined },
    ): Promise<AthleteRow> {
      const current = await loadOwned(userId, athleteId);
      if (patch.timezone !== undefined && !isValidTimeZone(patch.timezone)) {
        throw new AppError(400, 'VALIDATION', `unknown IANA time zone '${patch.timezone}'`, [
          { path: 'body.timezone', message: 'unknown time zone' },
        ]);
      }
      // merged field by field: a patch must never wipe what it did not mention
      const base = AthleteProfile.parse(current.profile);
      const p = patch.profile;
      const profile = p
        ? {
            goals: p.goals ?? base.goals,
            equipment: p.equipment ?? base.equipment,
            restrictions: p.restrictions ?? base.restrictions,
            injuries: p.injuries ?? base.injuries,
            clinicianClearance: p.clinicianClearance ?? base.clinicianClearance,
            // Merged, not replaced: a clinician who writes one number must not erase the others.
            clinicalMeasures: p.clinicalMeasures
              ? { ...base.clinicalMeasures, ...p.clinicalMeasures }
              : base.clinicalMeasures,
          }
        : undefined;
      const { profile: _patchProfile, ...rest } = patch;
      return repo.update(athleteId, { ...rest, ...(profile ? { profile } : {}) });
    },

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
        profile: input.profile ?? {
          goals: [],
          equipment: [],
          restrictions: [],
          injuries: [],
          clinicianClearance: [],
          clinicalMeasures: {},
        },
      });
    },
  };
}
export type AthleteService = ReturnType<typeof athleteService>;
