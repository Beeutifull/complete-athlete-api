/**
 * COM-47: what protects the body is live. An injury the athlete did not have at the start must
 * shape the very next session, without touching the progression parameters frozen in the assignment.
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

const get = (url: string) => app.inject({ method: 'GET', url, headers: auth });
const post = (url: string, payload: unknown = {}) =>
  app.inject({ method: 'POST', url, headers: auth, payload });
const patch = (url: string, payload: unknown) =>
  app.inject({ method: 'PATCH', url, headers: auth, payload });
const put = (url: string, payload: unknown) =>
  app.inject({ method: 'PUT', url, headers: auth, payload });

interface Slot {
  exerciseId: string;
  aclNote?: string;
  painFlag?: boolean;
  substitutedFor?: string;
  substitutionNote?: string;
  rampFromScratch?: boolean;
  sets?: number;
  loadKg?: number;
  alternatives?: { exerciseId: string }[];
}

/** An athlete who declared no injuries at all. */
async function healthyAthlete(email: string) {
  const reg = await app.inject({
    method: 'POST',
    url: '/auth/register',
    payload: { email, password: 'safety-test-password' },
  });
  auth = { authorization: `Bearer ${reg.json().accessToken}` };
  const athlete = await post('/athletes', {
    displayName: 'Bez povreda',
    birthDate: '1992-03-15',
    timezone: 'Europe/Belgrade',
    profile: { restrictions: [], injuries: [], clinicianClearance: ['strength'] },
  });
  const id = athlete.json().id as string;
  await post(`/athletes/${id}/assessments`, {
    ...referenceAssessment,
    movement: {
      ...referenceAssessment.movement,
      kneeToWall: { leftCm: 11, rightCm: 11 },
      stepDown: { left: 'PASS', right: 'PASS' },
    },
  });
  await post(`/athletes/${id}/assignments`, {
    templateId: 'hybrid_return_foundation_v1',
    startDate: '2026-09-14',
  });
  return id;
}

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
});

afterAll(async () => {
  await app.close();
  await handle.close();
  await container.stop();
});

describe('an injury declared later applies to the next session', () => {
  it('PATCH adds acl_left mid-block and the next session carries the ACL notes', async () => {
    const id = await healthyAthlete('acl@example.com');
    const before = slotsOf((await get(`/athletes/${id}/workouts/today?date=2026-09-28`)).json());
    expect(before.find((s) => s.exerciseId === 'back_squat')?.aclNote).toBeUndefined();

    const updated = await patch(`/athletes/${id}`, {
      profile: { restrictions: ['acl_left'], injuries: ['ACL levo, bez operacije'] },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().profile.restrictions).toEqual(['acl_left']);
    // the patch merges: clearance from before survives
    expect(updated.json().profile.clinicianClearance).toEqual(['strength']);

    const after = slotsOf((await get(`/athletes/${id}/workouts/today?date=2026-10-05`)).json());
    expect(after.find((s) => s.exerciseId === 'back_squat')?.aclNote).toMatch(/30°/);

    // the frozen progression parameters did not move
    const assignment = await get(`/athletes/${id}/assignments/active`);
    expect(assignment.json().parameterValues.flags.restrictions).toEqual([]);
    expect(assignment.json().parameterValues.e1rm.back_squat).toBe(103);
  });

  it('rejects an unknown time zone and an empty patch', async () => {
    const id = await healthyAthlete('patch@example.com');
    expect((await patch(`/athletes/${id}`, { timezone: 'Mars/Olympus' })).statusCode).toBe(400);
    expect((await patch(`/athletes/${id}`, {})).statusCode).toBe(400);
  });
});

describe('a pain flag outlives the session it was reported in', () => {
  it('pain on the squat on Monday still flags the squat the following week', async () => {
    const id = await healthyAthlete('pain@example.com');
    const monday = await get(`/athletes/${id}/workouts/today?date=2026-09-28`);
    const workoutId = monday.json().workout.id as string;
    await post(`/workouts/${workoutId}/start`, {});

    const report = await post(`/workouts/${workoutId}/pain`, {
      joint: 'knee_l',
      class: 'BOL_U_ZGLOBU',
      severity: 4,
      exerciseId: 'back_squat',
    });
    expect(report.statusCode).toBe(201);
    expect(report.json().flag).toMatchObject({
      joint: 'knee_l',
      count: 1,
      status: 'PENDING',
      exerciseIds: ['back_squat'],
    });
    // a knee report always asks the five red-flag questions (document 09 §5)
    expect(report.json().redFlagQuestions).toHaveLength(5);

    const sets = (await post(`/workouts/${workoutId}/start`, {})).json().sets as {
      id: string;
      exerciseId: string;
    }[];
    for (const set of sets.filter((s) => s.exerciseId === 'bench_press')) {
      await put(`/workouts/${workoutId}/sets/${set.id}`, {
        actualReps: 8,
        actualKg: 57.5,
        rpe: 6,
        completed: true,
      });
    }
    for (const set of sets.filter((s) => s.exerciseId === 'back_squat')) {
      await put(`/workouts/${workoutId}/sets/${set.id}`, {
        actualReps: 6,
        actualKg: 75,
        rpe: 6,
        completed: true,
      });
    }
    const finished = await post(`/workouts/${workoutId}/finish`, {});
    const decisions = finished.json().decisions as { exerciseId: string; action: string }[];
    expect(decisions.find((d) => d.exerciseId === 'back_squat')?.action).toBe('PAIN_FLOW');
    expect(decisions.find((d) => d.exerciseId === 'bench_press')?.action).toBe('INCREASE');

    // next week: the flag stands, the exercise is marked and offers the plan's substitutes
    const nextWeek = slotsOf((await get(`/athletes/${id}/workouts/today?date=2026-10-05`)).json());
    const squat = nextWeek.find((s) => s.exerciseId === 'back_squat');
    expect(squat?.painFlag).toBe(true);
    expect(squat?.alternatives?.map((a) => a.exerciseId)).toContain('front_squat');
    expect(nextWeek.find((s) => s.exerciseId === 'bench_press')?.painFlag).toBeUndefined();
  });

  it('a second report on the same joint escalates the flag to ACTIVE', async () => {
    const id = await healthyAthlete('escalate@example.com');
    const first = await get(`/athletes/${id}/workouts/today?date=2026-09-28`);
    await post(`/workouts/${first.json().workout.id}/pain`, {
      joint: 'shoulder_l',
      class: 'BOL_U_ZGLOBU',
      severity: 3,
      exerciseId: 'bench_press',
    });
    const second = await get(`/athletes/${id}/workouts/today?date=2026-09-29`);
    const report = await post(`/workouts/${second.json().workout.id}/pain`, {
      joint: 'shoulder_l',
      class: 'BOL_U_ZGLOBU',
      severity: 5,
      exerciseId: 'bench_press',
    });
    expect(report.json().flag).toMatchObject({ count: 2, status: 'ACTIVE', severity: 5 });
    expect(report.json().redFlagQuestions).toBeUndefined(); // only the knee gets the questions
  });
});

describe('an ACTIVE flag substitutes every exercise that loads the joint (dokument 09 §4.2)', () => {
  it('druga prijava bola u kolenu menja i čučanj i step-down, a hamstring rad ostaje', async () => {
    const id = await healthyAthlete('substitute@example.com');
    // dve prijave na istom zglobu, u dve sesije: flag ide na ACTIVE (dokument 09 §3.2)
    for (const date of ['2026-09-28', '2026-09-29']) {
      const day = await get(`/athletes/${id}/workouts/today?date=${date}`);
      await post(`/workouts/${day.json().workout.id}/pain`, {
        joint: 'knee_l',
        class: 'BOL_U_ZGLOBU',
        severity: 4,
        exerciseId: 'back_squat',
      });
    }

    const monday = slotsOf((await get(`/athletes/${id}/workouts/today?date=2026-10-05`)).json());
    const ids = monday.map((s) => s.exerciseId);
    // čučanj je zamenjen vežbom koja ne opterećuje koleno
    expect(ids).not.toContain('back_squat');
    const swap = monday.find((s) => s.substitutedFor === 'back_squat');
    expect(swap).toBeDefined();
    expect(swap?.exerciseId).toBe('romanian_deadlift');

    // sesija A već ima RDL: dokument 09 §8 traži jednu seriju više, ne drugi slot
    expect(ids.filter((x) => x === 'romanian_deadlift')).toHaveLength(1);
    // RDL u sesiji A ima 2 serije; zamena čučnja mu dodaje treću
    expect(swap?.sets).toBe(3);
    expect(swap?.substitutionNote).toContain('seriju više');

    // vežbe koje ne opterećuju koleno idu po planu
    expect(ids).toContain('bench_press');
  });

  it('zamena ostaje zapisana na seriji, pa istorija zna šta je plan tražio', async () => {
    const id = await healthyAthlete('substitute-sets@example.com');
    for (const date of ['2026-09-28', '2026-09-29']) {
      const day = await get(`/athletes/${id}/workouts/today?date=${date}`);
      await post(`/workouts/${day.json().workout.id}/pain`, {
        joint: 'knee_l',
        class: 'BOL_U_ZGLOBU',
        severity: 4,
        exerciseId: 'back_squat',
      });
    }
    const monday = await get(`/athletes/${id}/workouts/today?date=2026-10-05`);
    const started = await post(`/workouts/${monday.json().workout.id}/start`, {});
    const sets = started.json().sets as { exerciseId: string; plannedExerciseId: string | null }[];
    const swapped = sets.filter((s) => s.plannedExerciseId === 'back_squat');
    expect(swapped).toHaveLength(3);
    expect(swapped[0]?.exerciseId).toBe('romanian_deadlift');
  });
});

describe('knee red flags stop lower-body work', () => {
  it('a yes on any question removes every knee-loading item and keeps the bike', async () => {
    const id = await healthyAthlete('redflag@example.com');
    const monday = await get(`/athletes/${id}/workouts/today?date=2026-09-28`);
    const workoutId = monday.json().workout.id as string;
    await post(`/workouts/${workoutId}/pain`, {
      joint: 'knee_l',
      class: 'OSTAR_ILI_NEOBICAN',
      severity: 7,
      exerciseId: 'back_squat',
    });

    const none = await post(`/workouts/${workoutId}/red-flags`, { joint: 'knee_l', answers: [] });
    expect(none.json()).toMatchObject({ raised: false });

    const raised = await post(`/workouts/${workoutId}/red-flags`, {
      joint: 'knee_l',
      answers: ['giving_way', 'swelling'],
    });
    expect(raised.json()).toMatchObject({
      raised: true,
      flag: { joint: 'knee_l', status: 'ACTIVE' },
    });
    expect(raised.json().message).toMatch(/fizioterapeuta|ortopeda/);

    const after = slotsOf((await get(`/athletes/${id}/workouts/today?date=2026-10-05`)).json()).map(
      (s) => s.exerciseId,
    );
    for (const blocked of [
      'back_squat',
      'romanian_deadlift',
      'farmer_carry',
      'bodyweight_squat',
      'reverse_lunge',
    ]) {
      expect(after, blocked).not.toContain(blocked);
    }
    expect(after).toContain('bench_press');
    expect(after).toContain('lat_pulldown');
    expect(after).toContain('bike');
  });
});

describe('progression parameters never change silently', () => {
  it('a new assessment needs an explicit confirm before it moves e1RM', async () => {
    const id = await healthyAthlete('reparam@example.com');
    const stronger = {
      ...referenceAssessment,
      date: '2026-10-26',
      strength: [
        { exerciseId: 'back_squat', kg: 95, reps: 6, rpe: 7.5 },
        { exerciseId: 'bench_press', kg: 72.5, reps: 6, rpe: 8 },
      ],
    };
    await post(`/athletes/${id}/assessments`, stronger);

    // the active assignment still carries the old numbers
    expect(
      (await get(`/athletes/${id}/assignments/active`)).json().parameterValues.e1rm.back_squat,
    ).toBe(103);

    const preview = await post(`/athletes/${id}/assignments/active/reparameterize`, {});
    expect(preview.json().applied).toBe(false);
    expect(preview.json().assessedOn).toBe('2026-10-26');
    expect(preview.json().changes).toContainEqual({
      field: 'e1rm.back_squat',
      from: '103',
      to: '123',
    });
    expect(
      (await get(`/athletes/${id}/assignments/active`)).json().parameterValues.e1rm.back_squat,
    ).toBe(103);

    const applied = await post(`/athletes/${id}/assignments/active/reparameterize`, {
      confirm: true,
    });
    expect(applied.json().applied).toBe(true);
    expect(
      (await get(`/athletes/${id}/assignments/active`)).json().parameterValues.e1rm.back_squat,
    ).toBe(123);
  });
});
