import type { AthleteService } from '../athletes/service.js';
import type { ExportRepo } from './repo.js';

export interface ExportDocument {
  /** What produced the file, so a later import knows what it is reading. */
  format: 'complete-athlete-export';
  version: 1;
  exportedAt: string;
  athlete: Record<string, unknown> | undefined;
  assessments: Record<string, unknown>[];
  assignments: Record<string, unknown>[];
  workouts: Record<string, unknown>[];
  sets: Record<string, unknown>[];
  cardio: Record<string, unknown>[];
  pain: Record<string, unknown>[];
  body: Record<string, unknown>[];
}

/**
 * GET /athletes/:id/export (COM-65): the athlete's data as one document. Rows as stored, not as
 * the API shapes them — the point is that the data leaves whole, not that it reads nicely. No
 * tokens, no password hashes: those live on the user, and the user is not part of an athlete.
 */
export function exportService(repo: ExportRepo, access: AthleteService) {
  return {
    async everything(userId: string, athleteId: string): Promise<ExportDocument> {
      await access.assertAccess(userId, athleteId);
      const rows = await repo.everything(athleteId);
      return {
        format: 'complete-athlete-export',
        version: 1,
        exportedAt: new Date().toISOString(),
        ...rows,
      };
    },
  };
}
export type ExportService = ReturnType<typeof exportService>;
