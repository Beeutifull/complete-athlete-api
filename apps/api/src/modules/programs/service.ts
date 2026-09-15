import { NotFoundError } from '../../lib/errors.js';
import type { ProgramRepo, ProgramRow } from './repo.js';

/** What the picker needs before the athlete opens a plan; the blocks stay out of the list. */
export interface ProgramSummary {
  id: string;
  version: string;
  formatVersion: string;
  name: string;
  description: string | undefined;
  tags: string[];
  weeks: number;
  blocks: { id: string; name: string; weeks: number; type: string }[];
  requiredEquipment: string[];
  targetStatuses: string[];
  publishedAt: string;
}

export function programService(repo: ProgramRepo) {
  return {
    /**
     * GET /programs — one entry per published template, newest version of each first. The body
     * of a template is tens of kilobytes of sessions, so the list carries only what a picker
     * shows; the whole thing comes from `GET /programs/:id?full=true`.
     */
    async list(): Promise<ProgramSummary[]> {
      const rows = await repo.list();
      const newest = new Map<string, (typeof rows)[number]>();
      for (const row of rows) if (!newest.has(row.id)) newest.set(row.id, row);
      const summaries: ProgramSummary[] = [];
      for (const row of newest.values()) {
        const full = await repo.find(row.id, row.version);
        if (full) summaries.push(summarize(full));
      }
      return summaries;
    },

    async get(
      id: string,
      options: { version?: string | undefined; full?: boolean | undefined } = {},
    ): Promise<ProgramSummary & { body?: ProgramRow['body'] }> {
      const row = await repo.find(id, options.version);
      if (!row)
        throw new NotFoundError(
          'program template',
          options.version ? `${id}@${options.version}` : id,
        );
      return options.full ? { ...summarize(row), body: row.body } : summarize(row);
    },
  };
}
export type ProgramService = ReturnType<typeof programService>;

function summarize(row: ProgramRow): ProgramSummary {
  const meta = row.body.meta;
  const blocks = row.body.blocks.map((block) => ({
    id: block.meta.id,
    name: block.meta.name,
    weeks: block.meta.weeks,
    type: block.type,
  }));
  return {
    id: row.id,
    version: row.version,
    formatVersion: row.formatVersion,
    name: meta.name,
    description: meta.description,
    tags: [...(meta.tags ?? [])],
    weeks: blocks.reduce((sum, block) => sum + block.weeks, 0),
    blocks,
    requiredEquipment: [...(row.body.requirements?.requiredEquipment ?? [])],
    targetStatuses: [...(row.body.requirements?.targetStatuses ?? [])],
    publishedAt: row.publishedAt.toISOString(),
  };
}
