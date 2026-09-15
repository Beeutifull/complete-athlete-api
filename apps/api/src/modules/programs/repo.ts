import type { ProgramTemplate } from '@complete-athlete/domain';
import { and, desc, eq } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { programTemplates } from '../../db/schema.js';

export interface ProgramRow {
  id: string;
  version: string;
  formatVersion: string;
  publishedAt: Date;
  body: ProgramTemplate;
}

export interface ProgramRepo {
  list(): Promise<Omit<ProgramRow, 'body'>[]>;
  find(id: string, version?: string | undefined): Promise<ProgramRow | undefined>;
}

export function drizzleProgramRepo(db: Db): ProgramRepo {
  return {
    async list() {
      return db
        .select({
          id: programTemplates.id,
          version: programTemplates.version,
          formatVersion: programTemplates.formatVersion,
          publishedAt: programTemplates.publishedAt,
        })
        .from(programTemplates)
        .orderBy(programTemplates.id, desc(programTemplates.version));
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
