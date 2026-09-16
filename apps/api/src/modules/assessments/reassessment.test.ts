/**
 * COM-66: ponovna procena bez dvostrukog unosa. Nedelja procene meri rampe kroz sesije; formular
 * posle nje ne traži isti broj ponovo.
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
const MONDAY = (() => {
  const d = new Date(`${TODAY}T00:00:00Z`);
  return shift(-((d.getUTCDay() + 6) % 7));
})();
const fromMonday = (days: number) =>
  new Date(Date.parse(`${MONDAY}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** Šest nedelja pre ovog ponedeljka: ova nedelja je nedelja procene. */
const START = fromMonday(-42);

const { strength: _ramps, aerobic: _test, ...formWithoutRamps } = referenceAssessment;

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
    payload: { email: 'reassess@example.com', password: 'reassess-test-password' },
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

  // ponedeljak nedelje procene: rampa čučnja do 90 kg × 6 na RPE 7,5 → e1RM 116
  const day = await get(`/athletes/${athleteId}/workouts/today?date=${MONDAY}`);
  const workoutId = day.json().workout.id as string;
  const started = await post(`/workouts/${workoutId}/start`, {});
  const squat = (started.json().sets as { id: string; exerciseId: string }[]).filter(
    (s) => s.exerciseId === 'back_squat',
  );
  const ramp = [
    { kg: 60, rpe: 5 },
    { kg: 75, rpe: 6 },
    { kg: 85, rpe: 7 },
    { kg: 90, rpe: 7.5 },
  ];
  for (const [i, set] of squat.entries()) {
    const step = ramp[i] as { kg: number; rpe: number };
    await put(`/workouts/${workoutId}/sets/${set.id}`, {
      actualReps: 6,
      actualKg: step.kg,
      rpe: step.rpe,
      completed: true,
    });
  }
  await post(`/workouts/${workoutId}/finish`, {});
}, 180_000);

afterAll(async () => {
  await app.close();
  await handle.close();
  await container.stop();
});

describe('ponovna procena (COM-66)', () => {
  it('formular bez rampi uzima e1RM iz nedelje procene, ostalo iz formulara', async () => {
    const res = await post(`/athletes/${athleteId}/assessments`, {
      ...formWithoutRamps,
      date: MONDAY,
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    // izmereno u sesiji, ne prepisano iz prve procene (103)
    expect(body.derived.e1rm.back_squat).toBe(116);
    expect((body.reasons as string[]).some((r) => r.includes('iz rampe u nedelji procene'))).toBe(
      true,
    );
    // pokret i telo su iz formulara: flagovi referentnog atlete su i dalje tu
    expect(body.derived.flags.mobility).toContain('ankle_l');
  });

  it('atleta bez plana i bez rampi ne može da preskoči rampe', async () => {
    const other = await post('/athletes', {
      displayName: 'Prva procena',
      birthDate: '1992-03-15',
      timezone: 'Europe/Belgrade',
      profile: { restrictions: [], clinicianClearance: ['strength'] },
    });
    const res = await post(`/athletes/${other.json().id}/assessments`, formWithoutRamps);
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toContain('ramps');
  });
});
