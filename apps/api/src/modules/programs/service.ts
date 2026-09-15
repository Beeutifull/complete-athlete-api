import { NotFoundError } from '../../lib/errors.js';
import type { ProgramHeader, ProgramRepo, ProgramRow } from './repo.js';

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
     * GET /programs — one entry per template, its newest version. The body of a template is tens
     * of kilobytes of sessions and is never read here: the projection happens in SQL, so the list
     * costs one query and carries only what a picker shows.
     */
    async list(): Promise<ProgramSummary[]> {
      const rows = await repo.headers();
      const newest = new Map<string, ProgramHeader>();
      for (const row of rows) {
        const current = newest.get(row.id);
        // Versions are text in the database, where '1.9.0' sorts above '1.10.0'.
        if (!current || compareSemver(row.version, current.version) > 0) newest.set(row.id, row);
      }
      return [...newest.values()].map(fromHeader);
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

/** Semantic order, not the text order the database column would give. */
export function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

function fromHeader(row: ProgramHeader): ProgramSummary {
  const blocks = row.blocks ?? [];
  return {
    id: row.id,
    version: row.version,
    formatVersion: row.formatVersion,
    name: row.meta.name,
    description: row.meta.description,
    tags: [...(row.meta.tags ?? [])],
    weeks: blocks.reduce((sum, block) => sum + block.weeks, 0),
    blocks,
    requiredEquipment: [...(row.requirements?.requiredEquipment ?? [])],
    targetStatuses: [...(row.requirements?.targetStatuses ?? [])],
    publishedAt: row.publishedAt.toISOString(),
  };
}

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
