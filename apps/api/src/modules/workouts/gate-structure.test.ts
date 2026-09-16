/**
 * COM-57: gate koji doda slot menja **indekse** ostalih slotova. Serije se čuvaju po indeksu
 * sekcije i slota, pa `finish` mora da razreši sesiju istim ulazima kao `today`. Bez toga bi
 * pravilo jedne vežbe sudilo serijama druge — greška koja se ne vidi u odgovoru, samo u težini
 * koju plan sledeće nedelje ponudi.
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
/** Dan 1 plana je osam nedelja pre tog ponedeljka, pa je danas u kalendarskoj nedelji 9. */
const START = new Date(Date.parse(`${MONDAY}T00:00:00Z`) - 56 * 86_400_000)
  .toISOString()
  .slice(0, 10);
let bDate = '';
let bWorkout = '';

interface SetRow {
  id: string;
  exerciseId: string;
  plannedReps: number | null;
  plannedKg: number | null;
}
interface Decision {
  exerciseId: string;
  action: string;
  nextKg?: number;
  reason: string;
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
    payload: { email: 'gate-structure@example.com', password: 'gate-structure-password' },
  });
  auth = { authorization: `Bearer ${reg.json().accessToken}` };
  const athlete = await post('/athletes', {
    displayName: 'Nemanja',
    birthDate: '1992-03-15',
    heightCm: 193,
    timezone: 'Europe/Belgrade',
    profile: {
      restrictions: ['acl_left'],
      // sve što gate „skok" traži, uključujući saglasnost stručnjaka
      clinicianClearance: ['strength', 'jumping'],
      clinicalMeasures: {
        lsiQuad: 0.94,
        lsiHamstring: 0.92,
        bilateralLandingPainFree: true,
        kosAdls: 88,
        grs: 70,
      },
    },
  });
  athleteId = athlete.json().id;
  await post(`/athletes/${athleteId}/assessments`, referenceAssessment);
  await post(`/athletes/${athleteId}/assignments`, {
    templateId: 'hybrid_return_foundation_v1',
    startDate: START,
  });

  // Sesije idu redom (dokument 07 §2) i skok se dodaje samo u B, pa se kroz nedelju hoda dok B ne
  // dođe na red. Prvi zahtev je za **stvarni** dan, jer se tu odlučuju gate-ovi.
  for (let day = 0; day < 14 && bWorkout === ''; day += 1) {
    const res = await get(`/athletes/${athleteId}/workouts/today?date=${shift(day)}`);
    const workout = res.json().workout as { id: string; sessionId: string } | null;
    if (!workout) continue;
    if (workout.sessionId === 'B') {
      bDate = shift(day);
      bWorkout = workout.id;
      break;
    }
    await post(`/workouts/${workout.id}/start`, {});
    await post(`/workouts/${workout.id}/finish`, {});
  }
  if (bWorkout === '') throw new Error('sesija B se nije pojavila u nedelji');
}, 120_000);

afterAll(async () => {
  await app.close();
  await handle.close();
  await container.stop();
});

describe('slot koji gate doda ne pomera pravila ostalih slotova (dokument 08 §4)', () => {
  it('otvoren gate stavlja skok u sesiju B, odmah posle skill rada', async () => {
    const res = await get(`/athletes/${athleteId}/workouts/today?date=${bDate}`);
    expect(res.statusCode).toBe(200);
    expect(res.json().workout.sessionId).toBe('B');
    const jumping = (res.json().gates as { id: string; open: boolean }[]).find(
      (g) => g.id === 'jumping',
    );
    expect(jumping?.open).toBe(true);

    const types = (res.json().session.sections as { type: string }[]).map((s) => s.type);
    expect(types).toContain('POWER');
    expect(types.indexOf('POWER')).toBe(types.indexOf('SKILL') + 1);
    // gate je otvoren po kalendaru, iako plan ponavlja nedelju 8 (dokument 08 §3)
    expect(res.json().week.calendar).toBe(9);
    expect(res.json().week.index).toBe(8);
  });

  it('serije se sude po pravilu svoje vežbe, ne po pravilu slota pre nje', async () => {
    const workoutId = bWorkout;
    const started = await post(`/workouts/${workoutId}/start`, {});
    expect(started.statusCode).toBe(200);
    const sets = started.json().sets as SetRow[];
    // skok je u planu, ali ga ne radimo: prazan slot ne sme da pomeri ostale
    expect(sets.some((s) => s.exerciseId === 'box_jump')).toBe(true);

    const press = sets.filter((s) => s.exerciseId === 'overhead_press');
    expect(press.length).toBeGreaterThan(0);
    for (const set of press) {
      const res = await put(`/workouts/${workoutId}/sets/${set.id}`, {
        actualReps: set.plannedReps,
        actualKg: 40,
        rpe: 5,
        completed: true,
      });
      expect(res.statusCode).toBe(200);
    }

    const finished = await post(`/workouts/${workoutId}/finish`, {});
    expect(finished.statusCode).toBe(200);
    const decisions = finished.json().decisions as Decision[];
    const ohp = decisions.find((d) => d.exerciseId === 'overhead_press');
    // Pravilo A: sve serije lakše od cilja → povećanje, uz razlog koji imenuje RPE.
    // Da je `finish` razrešavao bez gate-a, ove serije bi dobile pravilo veslanja (ponavljanja).
    expect(ohp?.action).toBe('INCREASE');
    expect(ohp?.reason).toContain('RPE');
    expect(ohp?.nextKg).toBeGreaterThan(40);
    // vežba koju niko nije radio ne dobija odluku
    expect(decisions.find((d) => d.exerciseId === 'box_jump')).toBeUndefined();
  });
});
