import { type BodySummary, bodySummary } from '@complete-athlete/engine';
import { todayIn } from '../../lib/dates.js';
import { AppError } from '../../lib/errors.js';
import type { AthleteService } from '../athletes/service.js';
import type { BodyLogRow, BodyRepo } from './repo.js';

export interface BodyLogInput {
  measuredOn?: string | undefined;
  /** Absent leaves what the day already held; explicit null clears it. */
  weightKg?: number | null | undefined;
  waistCm?: number | null | undefined;
  note?: string | null | undefined;
}

export interface BodyHistory {
  entries: BodyLogRow[];
  /** Trends derived on read; document 14 §10 stores raw entries only. */
  summary: BodySummary;
}

/** Days of history the summary needs: two 28-day windows plus the seven-day average. */
const SUMMARY_WINDOW_DAYS = 35;

export function bodyService(repo: BodyRepo, access: AthleteService) {
  return {
    /** POST /athletes/:id/body-logs — one morning's measurement (document 14 §2.1, §3.1). */
    async log(userId: string, athleteId: string, input: BodyLogInput): Promise<BodyLogRow> {
      const athlete = await access.assertAccess(userId, athleteId);
      if (input.weightKg === undefined && input.waistCm === undefined) {
        throw new AppError(400, 'VALIDATION', 'unesi bar jedno: weightKg ili waistCm');
      }
      const onlyClearing = (input.weightKg ?? null) === null && (input.waistCm ?? null) === null;
      if (input.weightKg === null && input.waistCm === null) {
        throw new AppError(400, 'VALIDATION', 'merenje ne može da ostane bez ijedne vrednosti');
      }
      const today = todayIn(athlete.timezone);
      const measuredOn = input.measuredOn ?? today;
      if (measuredOn > today) {
        throw new AppError(400, 'VALIDATION', 'merenje ne može da bude u budućnosti');
      }
      if (onlyClearing) {
        const existing = await repo.between(athleteId, measuredOn, measuredOn);
        if (existing.length === 0) {
          throw new AppError(404, 'NOT_FOUND', `nema merenja za ${measuredOn} koje bi se brisalo`);
        }
      }
      return repo.upsert({
        athleteId,
        measuredOn,
        ...(input.weightKg !== undefined ? { weightKg: input.weightKg } : {}),
        ...(input.waistCm !== undefined ? { waistCm: input.waistCm } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
      });
    },

    /**
     * GET /athletes/:id/body-logs — the entries in a range, plus the trends of document 14.
     * The summary always reads a full window regardless of the range asked for, because a
     * seven-day average built from whatever the caller happened to request is not an average.
     */
    async history(
      userId: string,
      athleteId: string,
      range: { from?: string | undefined; to?: string | undefined },
    ): Promise<BodyHistory> {
      const athlete = await access.assertAccess(userId, athleteId);
      const today = todayIn(athlete.timezone);
      // A window that ends in the future is an empty window; clamp instead of returning nothing.
      const to = range.to !== undefined && range.to < today ? range.to : today;
      const from = range.from ?? shift(to, -SUMMARY_WINDOW_DAYS);
      if (from > to) throw new AppError(400, 'VALIDATION', 'from mora da bude pre to');
      const summaryFrom = shift(to, -SUMMARY_WINDOW_DAYS);
      const entries = await repo.between(athleteId, from < summaryFrom ? from : summaryFrom, to);
      return {
        entries: entries.filter((e) => e.measuredOn >= from),
        summary: bodySummary(
          entries.map((e) => ({ date: e.measuredOn, weightKg: e.weightKg, waistCm: e.waistCm })),
          to,
        ),
      };
    },
  };
}
export type BodyService = ReturnType<typeof bodyService>;

function shift(iso: string, days: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
