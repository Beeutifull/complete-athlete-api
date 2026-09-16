/**
 * COM-67: bol, crvene zastavice i nivoi lestvica žive na atleti, ne na planu. Provera je kroz dva
 * plana: ono što je zabeleženo u prvom mora da stoji i pošto drugi počne, jer koleno ne zaboravlja
 * da je počeo nov program.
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

const TODAY = new Date().toISOString().slice(0, 10);
const shift = (from: string, days: number) =>
  new Date(Date.parse(`${from}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** Ponedeljak ove nedelje: plan počinje danom prve sesije (dokument 07 §2). */
const MONDAY = shift(TODAY, -((new Date(`${TODAY}T00:00:00Z`).getUTCDay() + 6) % 7));
/**
 * Prvi plan počinje trinaest nedelja pre ovog ponedeljka. Traje dvanaest (6 + 1 + 5), pa mu je
 * poslednji dan prošao i drugi plan sme da počne ovog ponedeljka (COM-61).
 */
const OLD_START = shift(MONDAY, -91);
const OLD_A = OLD_START; // ponedeljak nedelje 1, sesija A
const NEW_A = MONDAY; // ponedeljak drugog plana, opet sesija A
/** Vežbe za noge iz sesije A i B; crvena zastavica ih sve sklanja (dokument 09 §5). */
const LOWER_BODY = [
  'back_squat',
  'front_squat',
  'goblet_squat',
  'romanian_deadlift',
  'split_squat',
];

interface SetRow {
  id: string;
  exerciseId: string;
  sectionType: string;
  plannedReps: number | null;
  plannedKg: number | null;
}

const get = (url: string) => app.inject({ method: 'GET', url, headers: auth });
const post = (url: string, payload: unknown = {}) =>
  app.inject({ method: 'POST', url, headers: auth, payload });
const put = (url: string, payload: unknown) =>
  app.inject({ method: 'PUT', url, headers: auth, payload });

/** Nov atleta sa procenom i planom koji je počeo pre trinaest nedelja. */
async function athleteOnOldPlan(name: string): Promise<string> {
  const created = await post('/athletes', {
    displayName: name,
    birthDate: '1992-03-15',
    heightCm: 193,
    timezone: 'Europe/Belgrade',
    profile: { restrictions: ['acl_left'], clinicianClearance: ['strength'] },
  });
  const id = created.json().id as string;
  await post(`/athletes/${id}/assessments`, referenceAssessment);
  const assigned = await post(`/athletes/${id}/assignments`, {
    templateId: 'hybrid_return_foundation_v1',
    startDate: OLD_START,
  });
  expect(assigned.statusCode, JSON.stringify(assigned.json())).toBe(201);
  return id;
}

async function startDay(athleteId: string, date: string) {
  const day = await get(`/athletes/${athleteId}/workouts/today?date=${date}`);
  expect(day.statusCode, JSON.stringify(day.json())).toBe(200);
  const workoutId = day.json().workout.id as string;
  const started = await post(`/workouts/${workoutId}/start`, {});
  return { workoutId, sets: started.json().sets as SetRow[] };
}

/** Drugi plan, od ovog ponedeljka: prvi je istekao, pa ga kreiranje samo zatvara. */
async function startNewPlan(athleteId: string): Promise<void> {
  const created = await post(`/athletes/${athleteId}/assignments`, {
    templateId: 'hybrid_return_foundation_v1',
    startDate: NEW_A,
  });
  expect(created.statusCode, JSON.stringify(created.json())).toBe(201);
}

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
    payload: { email: 'carry@example.com', password: 'carry-test-password' },
  });
  auth = { authorization: `Bearer ${reg.json().accessToken}` };
}, 180_000);

afterAll(async () => {
  await app.close();
  await handle.close();
  await container.stop();
});

describe('bol prelazi u novi plan (COM-67)', () => {
  it('oznaka bola i pitanje koje ona nosi stoje i pošto drugi plan počne', async () => {
    const athleteId = await athleteOnOldPlan('Bol preko planova');
    const { workoutId } = await startDay(athleteId, OLD_A);
    const reported = await post(`/workouts/${workoutId}/pain`, {
      joint: 'knee_l',
      class: 'OSTAR_ILI_NEOBICAN',
      severity: 6,
      exerciseId: 'back_squat',
      reportId: '11111111-1111-4111-8111-111111111111',
    });
    expect(reported.statusCode, JSON.stringify(reported.json())).toBe(201);
    expect(reported.json().flag.joint).toBe('knee_l');
    // oštar bol ide odmah u ACTIVE, i tada pokriva svaku vežbu koja opterećuje zglob (dokument 09 §4)
    expect(reported.json().flag.status).toBe('ACTIVE');

    // oznaka stoji već u starom planu: posle sedam dana stiže pitanje o pregledu (dokument 09 §4.4)
    const questionsBefore = (
      await get(`/athletes/${athleteId}/workouts/today?date=${shift(OLD_A, 7)}`)
    ).json().painQuestions as { joint: string; kind: string }[];
    expect(questionsBefore.map((q) => q.joint)).toContain('knee_l');

    await startNewPlan(athleteId);

    const day = await get(`/athletes/${athleteId}/workouts/today?date=${NEW_A}`);
    expect(day.statusCode, JSON.stringify(day.json())).toBe(200);
    const questions = day.json().painQuestions as { joint: string; kind: string }[];
    expect(questions.map((q) => q.joint)).toContain('knee_l');
    expect(questions.find((q) => q.joint === 'knee_l')?.kind).toBe('REVIEW');

    // i posledica po trening stoji: aktivna oznaka sklanja svaku vežbu koja opterećuje koleno,
    // a kontrola ispod pokazuje da isti taj dan inače nosi i čučanj i ostali rad za noge
    const { sets } = await startDay(athleteId, NEW_A);
    expect(sets.length).toBeGreaterThan(0);
    // čučnja nema: zamena za koleno je nađena (dokument 09 §7). Ono za šta zamene nema — mrtvo
    // dizanje na pravim nogama u pomoćnom radu — ostaje, i to je pravilo, ne propust.
    expect(sets.some((s) => s.exerciseId === 'back_squat')).toBe(false);
    expect(sets.some((s) => s.sectionType === 'MAIN_STRENGTH')).toBe(true);
  });
});

describe('nivo lestvice prelazi u novi plan (COM-67)', () => {
  it('zgibovi se ne vraćaju na nivo iz prve procene kad počne nov plan', async () => {
    const athleteId = await athleteOnOldPlan('Lestvica preko planova');
    // Dan servira prvu nezavršenu sesiju nedelje, ne sesiju po kalendaru: do lestvice zgibova u
    // sesiji B se stiže tek kad A i Z budu iza nas.
    for (const offset of [0, 1]) {
      const done = await startDay(athleteId, shift(OLD_START, offset));
      expect((await post(`/workouts/${done.workoutId}/finish`)).statusCode).toBe(200);
    }
    const { workoutId, sets } = await startDay(athleteId, shift(OLD_START, 3));
    const skill = sets.filter((s) => s.sectionType === 'SKILL');
    expect(skill.length).toBeGreaterThan(0);
    for (const set of skill) {
      const logged = await put(`/workouts/${workoutId}/sets/${set.id}`, {
        actualReps: set.plannedReps ?? 8,
        ...(set.plannedKg !== null ? { actualKg: set.plannedKg } : {}),
        rpe: 7,
        completed: true,
      });
      expect(logged.statusCode, JSON.stringify(logged.json())).toBe(200);
    }
    expect((await post(`/workouts/${workoutId}/finish`)).statusCode).toBe(200);

    const before = (await get(`/athletes/${athleteId}/progress`)).json().skills as {
      skillId: string;
      level: number;
      sessionsOnLevel: number;
    }[];
    expect(before.length).toBeGreaterThan(0);

    await startNewPlan(athleteId);

    const after = (await get(`/athletes/${athleteId}/progress`)).json().skills as typeof before;
    expect(after).toEqual(before);
  });
});

describe('crvena zastavica prelazi u novi plan (COM-67)', () => {
  it('nov plan ne vraća rad za noge dok zastavica stoji', async () => {
    const athleteId = await athleteOnOldPlan('Zastavica preko planova');
    const { workoutId } = await startDay(athleteId, OLD_A);
    await post(`/workouts/${workoutId}/pain`, {
      joint: 'knee_l',
      class: 'OSTAR_ILI_NEOBICAN',
      severity: 7,
      exerciseId: 'back_squat',
      reportId: '22222222-2222-4222-8222-222222222222',
    });
    const raised = await post(`/workouts/${workoutId}/red-flags`, {
      joint: 'knee_l',
      answers: ['giving_way'],
    });
    expect(raised.statusCode, JSON.stringify(raised.json())).toBe(200);
    expect(raised.json().raised).toBe(true);

    await startNewPlan(athleteId);

    const { sets } = await startDay(athleteId, NEW_A);
    expect(sets.length).toBeGreaterThan(0);
    expect(sets.filter((s) => LOWER_BODY.includes(s.exerciseId))).toEqual([]);
  });

  it('kontrola: isti prvi dan istog plana, bez ijedne oznake, nosi i čučanj i rad za noge', async () => {
    const created = await post('/athletes', {
      displayName: 'Bez oznaka',
      birthDate: '1992-03-15',
      heightCm: 193,
      timezone: 'Europe/Belgrade',
      profile: { restrictions: ['acl_left'], clinicianClearance: ['strength'] },
    });
    const athleteId = created.json().id as string;
    await post(`/athletes/${athleteId}/assessments`, referenceAssessment);
    await post(`/athletes/${athleteId}/assignments`, {
      templateId: 'hybrid_return_foundation_v1',
      startDate: NEW_A,
    });
    const { sets } = await startDay(athleteId, NEW_A);
    expect(
      sets.some((s) => s.exerciseId === 'back_squat' && s.sectionType === 'MAIN_STRENGTH'),
    ).toBe(true);
    expect(sets.filter((s) => LOWER_BODY.includes(s.exerciseId)).length).toBeGreaterThan(0);
  });
});
