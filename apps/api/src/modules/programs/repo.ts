import type { ProgramTemplate } from '@complete-athlete/domain';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { programTemplates } from '../../db/schema.js';

export interface ProgramRow {
  id: string;
  version: string;
  formatVersion: string;
  publishedAt: Date;
  body: ProgramTemplate;
}

/** Only the header of a template: the blocks and sessions stay in the database. */
export interface ProgramHeader {
  id: string;
  version: string;
  formatVersion: string;
  publishedAt: Date;
  meta: ProgramTemplate['meta'];
  blocks: { id: string; name: string; weeks: number; type: string }[];
  requirements: ProgramTemplate['requirements'] | null;
}

export interface ProgramRepo {
  /**
   * Headers of every published template. The body of one template is tens of kilobytes of
   * sessions, so the projection happens in SQL: the list must not read what it will not send.
   */
  headers(): Promise<ProgramHeader[]>;
  find(id: string, version?: string | undefined): Promise<ProgramRow | undefined>;
}

export function drizzleProgramRepo(db: Db): ProgramRepo {
  return {
    async headers() {
      return db
        .select({
          id: programTemplates.id,
          version: programTemplates.version,
          formatVersion: programTemplates.formatVersion,
          publishedAt: programTemplates.publishedAt,
          meta: sql<ProgramTemplate['meta']>`${programTemplates.body}->'meta'`,
          blocks: sql<ProgramHeader['blocks']>`(
            select coalesce(
              jsonb_agg(
                jsonb_build_object(
                  'id', block->'meta'->>'id',
                  'name', block->'meta'->>'name',
                  'weeks', (block->'meta'->>'weeks')::int,
                  'type', block->>'type'
                )
                order by ordinality
              ),
              '[]'::jsonb
            )
            from jsonb_array_elements(${programTemplates.body}->'blocks') with ordinality as t(block, ordinality)
          )`,
          requirements: sql<
            ProgramTemplate['requirements'] | null
          >`${programTemplates.body}->'requirements'`,
        })
        .from(programTemplates)
        .orderBy(programTemplates.id);
    },
    async find(id, version) {
      const rows = await db
        .select({
          id: programTemplates.id,
          version: programTemplates.version,
          formatVersion: programTemplates.formatVersion,
          publishedAt: programTemplates.publishedAt,
          body: programTemplates.body,
        })
        .from(programTemplates)
        .where(
          version === undefined
            ? eq(programTemplates.id, id)
            : and(eq(programTemplates.id, id), eq(programTemplates.version, version)),
        )
        .orderBy(desc(programTemplates.version));
      return rows[0];
    },
  };
}
