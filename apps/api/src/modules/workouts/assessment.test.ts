/**
 * COM-59: nedelja procene (dokument 08 §6, dokument 05 §2 i §7). Do sada je planska nedelja 7
 * bila prazna — bez sesija, bez novog e1RM, bez novog Zone 2 prozora, a Blok 2 se oslanja na oba.
 */
import { join } from 'node:path';
import { referenceAssessment } from '@complete-athlete/engine/derive-fixture';
import { checkSeed } from '@complete-athlete/seed';
import { readSeedDir } from '@complete-athlete/seed/fs';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../app.js';
import { createDb, type DbHandle } from '../../db/client.js';
import { runMigrations } from '../../db/migrate.js';
import { loadSeed } from '../../db/seed-load.js';

let container: StartedPostgreSqlContainer;
let handle: DbHandle;
let app: FastifyInstance;
let auth: { authorization: string };
let athleteId = '';

const TODAY = new Date().toISOString().slice(0, 10);
const shift = (days: number) =>
  new Date(Date.parse(`${TODAY}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** Poslednji ponedeljak: plan počinje danom prve sesije (dokument 07 §2). */
const MONDAY = (() => {
  const d = new Date(`${TODAY}T00:00:00Z`);
  return shift(-((d.getUTCDay() + 6) % 7));
})();
const fromMonday = (days: number) =>
  new Date(Date.parse(`${MONDAY}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** Šest nedelja pre ovog ponedeljka: ova nedelja je planska nedelja 7, nedelja procene. */
const START = fromMonday(-42);

interface SetRow {
  id: string;
  exerciseId: string;
  sectionType: string;
  plannedReps: number | null;
  plannedKg: number | null;
}
interface Slot {
  exerciseId: string;
  sets?: number;
  reps?: number | [number, number];
  minutes?: number;
  loadKg?: number;
  source?: string;
  hr?: [number, number];
}

const get = (url: string) => app.inject({ method: 'GET', url, headers: auth });
const post = (url: string, payload: unknown = {}) =>
  app.inject({ method: 'POST', url, headers: auth, payload });
const put = (url: string, payload: unknown) =>
  app.inject({ method: 'PUT', url, headers: auth, payload });
const slotsOf = (body: { session: { sections: { slots: Slot[] }[] } | null }) =>
  (body.session?.sections ?? []).flatMap((s) => s.slots);

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:18-alpine').start();
  handle = createDb(container.getConnectionUri(), { max: 3 });
  await runMigrations(handle.db);
  const seed = checkSeed(
    readSeedDir(join(import.meta.dirname, '..', '..', '..', '..', '..', 'seed')),
  ).seed;
  if (!seed) throw new Error('seed invalid');
  await loadSeed(handle.db, seed);
  app = await buildApp({ logger: false, db: handle.db, openapi: false, rateLimitMax: 10_000 });

  const reg = await app.inject({
    method: 'POST',
    url: '/auth/register',
    payload: { email: 'assessment@example.com', password: 'assessment-password' },
  });
  auth = { authorization: `Bearer ${reg.json().accessToken}` };
  const athlete = await post('/athletes', {
    displayName: 'Nemanja',
    birthDate: '1992-03-15',
    heightCm: 193,
    timezone: 'Europe/Belgrade',
    profile: { restrictions: ['acl_left'], clinicianClearance: ['strength'] },
  });
  athleteId = athlete.json().id;
  await post(`/athletes/${athleteId}/assessments`, referenceAssessment);
  await post(`/athletes/${athleteId}/assignments`, {
    templateId: 'hybrid_return_foundation_v1',
    startDate: START,
  });
}, 180_000);

afterAll(async () => {
  await app.close();
  await handle.close();
  await container.stop();
});

describe('nedelja procene je puna nedelja (dokument 08 §6)', () => {
  it('ponedeljak nosi rampe za squat i hinge, bez radnih serija', async () => {
    const day = await get(`/athletes/${athleteId}/workouts/today?date=${MONDAY}`);
    expect(day.statusCode).toBe(200);
    expect(day.json().week).toMatchObject({
      index: 7,
      blockId: 'assessment_1',
      kind: 'ASSESSMENT',
    });
    expect(day.json().session.phase).toBe('ASSESSMENT');
    expect(day.json().workout.sessionId).toBe('A');

    const ids = slotsOf(day.json()).map((s) => s.exerciseId);
    expect(ids).toContain('back_squat');
    expect(ids).toContain('romanian_deadlift');
    // rampa je 4 serije od 6; prikazana težina je poslednja radna, kao orijentir odakle se kreće
    const squat = slotsOf(day.json()).find((s) => s.exerciseId === 'back_squat');
    expect(squat?.sets).toBe(4);
    expect(squat?.reps).toBe(6);
    // rampa nema propisanu težinu: kreće se od poslednje radne, a ovaj atleta je tek dobio plan
    expect(squat?.loadKg).toBeUndefined();
  });

  it('rampa daje novi e1RM, a Blok 2 računa težine iz njega bez zaštitne nedelje', async () => {
    const day = await get(`/athletes/${athleteId}/workouts/today?date=${MONDAY}`);
    const workoutId = day.json().workout.id as string;

    const started = await post(`/workouts/${workoutId}/start`, {});
    const sets = (started.json().sets as SetRow[]).filter((s) => s.exerciseId === 'back_squat');
    expect(sets.length).toBe(4);
    // rampa: 60 → 75 → 85 → 90 kg, poslednja na RPE 7,5 (dokument 05 §3.4)
    const ramp = [
      { kg: 60, rpe: 5 },
      { kg: 75, rpe: 6 },
      { kg: 85, rpe: 7 },
      { kg: 90, rpe: 7.5 },
    ];
    for (const [i, set] of sets.entries()) {
      const step = ramp[i] as { kg: number; rpe: number };
      const res = await put(`/workouts/${workoutId}/sets/${set.id}`, {
        actualReps: 6,
        actualKg: step.kg,
        rpe: step.rpe,
        completed: true,
      });
      expect(res.statusCode).toBe(200);
    }

    const finished = await post(`/workouts/${workoutId}/finish`, {});
    expect(finished.statusCode).toBe(200);
    const squatDecision = (
      finished.json().decisions as { exerciseId: string; action: string }[]
    ).find((d) => d.exerciseId === 'back_squat');
    // procena ne pomera težine sama po sebi; to radi novi e1RM u sledećem bloku
    expect(squatDecision?.action).toBe('DEFER');

    // 90 kg × 6 na RPE 7,5 → e1RM 116 kg (90 / 0,774), a nedelja 8 računa pun pct(5, cilj), bez × 0,90
    const week8 = await get(`/athletes/${athleteId}/workouts/today?date=${fromMonday(7)}`);
    expect(week8.json().week).toMatchObject({ index: 8, blockId: 'block_2' });
    const squat8 = slotsOf(week8.json()).find((s) => s.exerciseId === 'back_squat');
    expect(squat8?.source).toContain('e1RM 116');
    expect(squat8?.source).not.toContain('× 0.90');
    // stari e1RM iz procene je bio 103 kg; nova težina mora biti iznad onoga što bi on dao
    expect(squat8?.loadKg as number).toBeGreaterThan(103 * 0.8);
  });
});
