/**
 * COM-64: ekran napretka iz jednog poziva. Provera je na brojevima koje ruta vraća — e1RM iz
 * stvarne serije, relativna snaga iz stvarnog proseka mase, Zone 2 iz stvarnog kardio zapisa.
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

/**
 * Plan počinje u ponedeljak u prošlosti; sesija koja se meri je prvi dan plana, jer ruta seče na
 * današnji dan i sesija iz budućnosti ne postoji ni u stvarnosti.
 */
const START = '2026-09-14';
const DAY_A = START; // ponedeljak nedelje 1, sesija A

interface SetRow {
  id: string;
  exerciseId: string;
  plannedReps: number | null;
}
interface Progress {
  plan: { week: number; startedOn: string } | null;
  strength: {
    exerciseId: string;
    points: { date: string; e1rm: number; relative: number | null }[];
  }[];
  skills: { skillId: string; level: number }[];
  zone2: { week: number; minutes: number; planned: number | null }[];
}

const get = (url: string) => app.inject({ method: 'GET', url, headers: auth });
const post = (url: string, payload: unknown = {}) =>
  app.inject({ method: 'POST', url, headers: auth, payload });
const put = (url: string, payload: unknown) =>
  app.inject({ method: 'PUT', url, headers: auth, payload });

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
    payload: { email: 'progress@example.com', password: 'progress-test-password' },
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

  // četiri jutarnja merenja pre sesije A, da sedmodnevni prosek postoji (dokument 14 §2.2)
  for (const [date, kg] of [
    ['2026-09-11', 100.4],
    ['2026-09-12', 100.0],
    ['2026-09-13', 99.8],
    ['2026-09-14', 99.8],
  ] as const) {
    await post(`/athletes/${athleteId}/body-logs`, { measuredOn: date, weightKg: kg });
  }

  // sesija A nedelje 1: čučanj 80 kg × 6 na RPE 7,5 (e1RM 80 / 0,774 ≈ 103), plus 15 min kardio
  const day = await get(`/athletes/${athleteId}/workouts/today?date=${DAY_A}`);
  const workoutId = day.json().workout.id as string;
  const started = await post(`/workouts/${workoutId}/start`, {});
  const squat = (started.json().sets as SetRow[]).filter((s) => s.exerciseId === 'back_squat');
  for (const set of squat) {
    await put(`/workouts/${workoutId}/sets/${set.id}`, {
      actualReps: 6,
      actualKg: 80,
      rpe: 7.5,
      completed: true,
    });
  }
  await post(`/workouts/${workoutId}/cardio`, {
    exerciseId: 'bike',
    minutes: 15,
    avgHr: 120,
    minutesInZone: 15,
  });
  await post(`/workouts/${workoutId}/finish`, {});
}, 180_000);

afterAll(async () => {
  await app.close();
  await handle.close();
  await container.stop();
});

describe('napredak iz jednog poziva (COM-64)', () => {
  it('e1RM po glavnoj vežbi dolazi iz stvarne serije, relativna snaga iz proseka mase tog dana', async () => {
    const res = await get(`/athletes/${athleteId}/progress`);
    expect(res.statusCode).toBe(200);
    const body = res.json() as Progress;

    const squat = body.strength.find((s) => s.exerciseId === 'back_squat');
    expect(squat?.points).toHaveLength(1);
    const point = squat?.points[0];
    expect(point?.date).toBe(DAY_A);
    // 80 kg × 6 @ 7,5 → 80 / 0,774
    expect(point?.e1rm).toBeGreaterThan(102);
    expect(point?.e1rm).toBeLessThan(104.5);
    // prosek mase 11–14. 9. = 100,0 kg → e1RM / 100
    expect(point?.relative).not.toBeNull();
    expect(point?.relative as number).toBeCloseTo((point?.e1rm as number) / 100, 2);

    // vežba koju atleta nije dizao ima praznu seriju, ne nedostaje iz odgovora
    const bench = body.strength.find((s) => s.exerciseId === 'bench_press');
    expect(bench?.points).toEqual([]);
  });

  it('Zone 2 minuti se sabiraju po planskoj nedelji, pored onoga što je plan tražio', async () => {
    const body = (await get(`/athletes/${athleteId}/progress`)).json() as Progress;
    const week1 = body.zone2.find((z) => z.week === 1);
    expect(week1?.minutes).toBe(15);
    // plan nedelje 1: A 10 + Z 30 + C 20 = 60
    expect(week1?.planned).toBe(60);
  });

  it('nivoi lestvica i pozicija plana dolaze iz stanja', async () => {
    const body = (await get(`/athletes/${athleteId}/progress`)).json() as Progress;
    expect(body.plan?.startedOn).toBe(START);
    expect(body.plan?.week).toBeGreaterThanOrEqual(1);
    // lestvice još nisu radile, pa je lista prazna a ne izmišljena
    expect(Array.isArray(body.skills)).toBe(true);
  });

  it('opseg datuma seče serije', async () => {
    const body = (
      await get(`/athletes/${athleteId}/progress?from=2026-09-15&to=2026-09-16`)
    ).json() as Progress;
    expect(body.strength.find((s) => s.exerciseId === 'back_squat')?.points).toEqual([]);
  });
});
