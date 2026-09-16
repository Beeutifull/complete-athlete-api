/**
 * COM-60: čitanje odrađenih treninga. Do sada je istorija postojala samo po danu i po vežbi, pa
 * ekran „moji treninzi" nije mogao da se napravi, a završena sesija se više nije mogla otvoriti.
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
let firstWorkoutId = '';

/** Plan počinje u ponedeljak, kao i svaki (dokument 07 §2); ovde u prošlosti, da ima šta da se čita. */
const START = '2026-09-14';
const DAYS = ['2026-09-14', '2026-09-15', '2026-09-17'];

interface SetRow {
  id: string;
  exerciseId: string;
  sectionType: string;
  plannedReps: number | null;
  plannedKg: number | null;
}
interface Summary {
  id: string;
  plannedOn: string;
  status: string;
  sessionId: string;
  loggedSets: number;
  tonnageKg: number | null;
  cardioMinutes: number;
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
    payload: { email: 'history@example.com', password: 'history-test-password' },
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

  // tri odrađena dana: prvi sa serijama i kardiom, ostala dva samo započeta i završena
  for (const date of DAYS) {
    const day = await get(`/athletes/${athleteId}/workouts/today?date=${date}`);
    const workoutId = day.json().workout.id as string;
    if (date === DAYS[0]) firstWorkoutId = workoutId;
    const started = await post(`/workouts/${workoutId}/start`, {
      checkIn: { sleep: 4, energy: 4, soreness: 4, stress: 4, motivation: 4, pain: false },
    });
    if (date === DAYS[0]) {
      const sets = (started.json().sets as SetRow[]).filter((s) => s.exerciseId === 'back_squat');
      for (const set of sets) {
        await put(`/workouts/${workoutId}/sets/${set.id}`, {
          actualReps: 6,
          actualKg: 60,
          rpe: 7,
          completed: true,
        });
      }
      await post(`/workouts/${workoutId}/cardio`, {
        exerciseId: 'bike',
        minutes: 12,
        avgHr: 120,
        minutesInZone: 12,
        rpe: 3,
      });
    }
    await post(`/workouts/${workoutId}/finish`, {});
  }
}, 180_000);

afterAll(async () => {
  await app.close();
  await handle.close();
  await container.stop();
});

describe('jedna sesija se može ponovo otvoriti (COM-60)', () => {
  it('nosi serije, aerobni blok i odluke koje je engine doneo', async () => {
    const res = await get(`/workouts/${firstWorkoutId}`);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.workout).toMatchObject({ id: firstWorkoutId, status: 'COMPLETED', sessionId: 'A' });
    expect(body.workout.checkIn.sleep).toBe(4);

    const squat = (body.sets as { exerciseId: string; actualKg: number | null }[]).filter(
      (s) => s.exerciseId === 'back_squat',
    );
    expect(squat.length).toBeGreaterThan(0);
    expect(squat[0]?.actualKg).toBe(60);
    expect(body.cardio).toHaveLength(1);
    expect(body.cardio[0].minutes).toBe(12);
    // odluke stoje u stanju dodele, pod id-jem ovog treninga
    const decision = (body.decisions as { exerciseId: string }[]).find(
      (d) => d.exerciseId === 'back_squat',
    );
    expect(decision).toBeDefined();
  });

  it('tuđi trening ne može da se pročita', async () => {
    const other = await app.inject({
      method: 'POST',
      url: '/auth/register',
      payload: { email: 'history-other@example.com', password: 'history-other-password' },
    });
    const res = await app.inject({
      method: 'GET',
      url: `/workouts/${firstWorkoutId}`,
      headers: { authorization: `Bearer ${other.json().accessToken}` },
    });
    // ista konvencija kao svuda u API-ju: vlasništvo se odbija sa 403, ne krije iza 404
    expect(res.statusCode).toBe(403);
  });
});

describe('lista sesija je dnevnik treninga (COM-60)', () => {
  it('najnovija prva, sa sažetkom po sesiji', async () => {
    const res = await get(`/athletes/${athleteId}/workouts`);
    expect(res.statusCode).toBe(200);
    const items = res.json().items as Summary[];
    expect(items).toHaveLength(3);
    expect(items.map((w) => w.plannedOn)).toEqual([...DAYS].reverse());

    const first = items.find((w) => w.plannedOn === DAYS[0]) as Summary;
    expect(first.status).toBe('COMPLETED');
    expect(first.loggedSets).toBe(3);
    expect(first.tonnageKg).toBe(3 * 6 * 60);
    expect(first.cardioMinutes).toBe(12);
    // dan bez upisanih serija nema ni tonažu, i to je null a ne nula
    const empty = items.find((w) => w.plannedOn === DAYS[2]) as Summary;
    expect(empty.loggedSets).toBe(0);
    expect(empty.tonnageKg).toBeNull();
  });

  it('kursor vodi kroz stranice bez preskakanja i ponavljanja', async () => {
    const page1 = await get(`/athletes/${athleteId}/workouts?limit=2`);
    const items1 = page1.json().items as Summary[];
    expect(items1).toHaveLength(2);
    expect(page1.json().nextCursor).not.toBeNull();

    const page2 = await get(
      `/athletes/${athleteId}/workouts?limit=2&cursor=${page1.json().nextCursor}`,
    );
    const items2 = page2.json().items as Summary[];
    expect(items2).toHaveLength(1);
    expect(page2.json().nextCursor).toBeNull();
    // nijedan trening se ne pojavljuje dvaput
    const ids = [...items1, ...items2].map((w) => w.id);
    expect(new Set(ids).size).toBe(3);
  });

  it('opseg datuma seče listu', async () => {
    const res = await get(`/athletes/${athleteId}/workouts?from=${DAYS[1]}&to=${DAYS[1]}`);
    const items = res.json().items as Summary[];
    expect(items).toHaveLength(1);
    expect(items[0]?.plannedOn).toBe(DAYS[1]);
  });

  it('izmišljen kursor je greška klijenta, ne prazna lista', async () => {
    const res = await get(`/athletes/${athleteId}/workouts?cursor=bezveze`);
    expect(res.statusCode).toBe(400);
  });
});
