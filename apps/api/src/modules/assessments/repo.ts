import type { Assessment, ParameterValues } from '@complete-athlete/domain';
import { desc, eq } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { assessments } from '../../db/schema.js';

export interface AssessmentRow {
  id: string;
  athleteId: string;
  assessedOn: string;
  body: Assessment;
  derived: ParameterValues | null;
  createdAt: Date;
}

export interface AssessmentRepo {
  insert(row: {
    athleteId: string;
    assessedOn: string;
    body: Assessment;
    derived: ParameterValues;
  }): Promise<AssessmentRow>;
  latest(athleteId: string): Promise<AssessmentRow | undefined>;
}

const columns = {
  id: assessments.id,
  athleteId: assessments.athleteId,
  assessedOn: assessments.assessedOn,
  body: assessments.body,
  derived: assessments.derived,
  createdAt: assessments.createdAt,
};

export function drizzleAssessmentRepo(db: Db): AssessmentRepo {
  return {
    async insert(row) {
      const [inserted] = await db.insert(assessments).values(row).returning(columns);
      if (!inserted) throw new Error('insert assessments returned nothing');
      return inserted;
    },
    async latest(athleteId) {
      const [row] = await db
        .select(columns)
        .from(assessments)
        .where(eq(assessments.athleteId, athleteId))
        .orderBy(desc(assessments.assessedOn), desc(assessments.createdAt))
        .limit(1);
      return row;
    },
  };
}
