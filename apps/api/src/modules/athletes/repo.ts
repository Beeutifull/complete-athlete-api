import { eq } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { athletes } from '../../db/schema.js';

export interface AthleteRow {
  id: string;
  userId: string;
  displayName: string;
  sex: string | null;
  birthDate: string | null;
  heightCm: number | null;
  timezone: string;
  trainingStatus: string | null;
  createdAt: Date;
}

export interface AthleteRepo {
  findById(id: string): Promise<AthleteRow | undefined>;
}

export function drizzleAthleteRepo(db: Db): AthleteRepo {
  return {
    async findById(id) {
      const [row] = await db
        .select({
          id: athletes.id,
          userId: athletes.userId,
          displayName: athletes.displayName,
          sex: athletes.sex,
          birthDate: athletes.birthDate,
          heightCm: athletes.heightCm,
          timezone: athletes.timezone,
          trainingStatus: athletes.trainingStatus,
          createdAt: athletes.createdAt,
        })
        .from(athletes)
        .where(eq(athletes.id, id))
        .limit(1);
      return row;
    },
  };
}
