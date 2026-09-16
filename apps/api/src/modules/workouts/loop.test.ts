/**
 * COM-35, the full vertical slice (spec §42): start → log sets → finish → the engine decides →
 * next session carries the new load, and history answers "what did I do last time".
 */
import { join } from 'node:path';
import { referenceAssessment } from '@complete-athlete/engine/derive-fixture';
import { checkSeed } from '@complete-athlete/seed';
import { readSeedDir } from '@complete-athlete/seed/fs';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../app.js';
import { createDb, type DbHandle } from '../../db/client.js';
import { runMigrations } from '../../db/migrate.js';
import * as schema from '../../db/schema.js';
import { loadSeed } from '../../db/seed-load.js';

let container: StartedPostgreSqlContainer;
let handle: DbHandle;
let app: FastifyInstance;
let auth: { authorization: string };
let athleteId = '';

const START = '2026-09-14'; // Monday, day 1 of the plan
const WEEK_2_A = '2026-09-21';
const WEEK_3_A = '2026-09-28';
const WEEK_4_A = '2026-10-05';

interface SetRow {
  id: string;
  exerciseId: string;
  setIndex: number;
  sectionType: string;
  plannedKg: number | null;
  plannedReps: number | null;
}

const get = (url: string) => app.inject({ method: 'GET', url, headers: auth });
const post = (url: string, payload: unknown = {}) =>
  app.inject({ method: 'POST', url, headers: auth, payload });
const put = (url: string, payload: unknown) =>
  app.inject({ method: 'PUT', url, headers: auth, payload });

async function startWorkout(date: string, checkIn?: unknown) {
  const today = await get(`/athletes/${athleteId}/workouts/today?date=${date}`);
  const workoutId = today.json().workout.id as string;
  const started = await post(`/workouts/${workoutId}/start`, checkIn ? { checkIn } : {});
  return {
    workoutId,
    today: today.json(),
    sets: started.json().sets as SetRow[],
    started: started.json(),
  };
}

/** Logs every set of one exercise with the same numbers. */
async function logExercise(
  workoutId: string,
  sets: SetRow[],
  exerciseId: string,
  kg: number,
  reps: number,
  rpe: number,
) {
  const mine = sets.filter((s) => s.exerciseId === exerciseId);
  for (const set of mine) {
    const res = await put(`/workouts/${workoutId}/sets/${set.id}`, {
      actualReps: reps,
      actualKg: kg,
      rpe,
      completed: true,
    });
    expect(res.statusCode).toBe(200);
  }
  return mine.length;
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
    payload: { email: 'loop@example.com', password: 'loop-test-password' },
  });
  auth = { authorization: `Bearer ${reg.json().accessToken}` };
  const athlete = await post('/athletes', {
    displayName: 'Nemanja',
    sex: 'M',
    birthDate: '1992-03-15',
    heightCm: 193,
    timezone: 'Europe/Belgrade',
    profile: { restrictions: ['acl_left'] },
  });
  athleteId = athlete.json().id;
  await post(`/athletes/${athleteId}/assessments`, referenceAssessment);
  await post(`/athletes/${athleteId}/assignments`, {
    templateId: 'hybrid_return_foundation_v1',
    startDate: START,
  });
});

afterAll(async () => {
  await app.close();
  await handle.close();
  await container.stop();
});

describe('start', () => {
  it('records the check-in and returns the readiness signal and the planned sets', async () => {
    const { started, sets } = await startWorkout(START, {
      sleep: 3,
      energy: 4,
      soreness: 5,
      stress: 3,
      motivation: 5,
      pain: false,
    });
    expect(started.workout.status).toBe('IN_PROGRESS');
    expect(started.workout.startedAt).not.toBeNull();
    expect(started.readiness).toMatchObject({
      score: 20,
      signal: 'NORMAL',
      volumeFactor: 1,
      pain: false,
    });
    expect(sets).toHaveLength(32);
    expect(sets.filter((s) => s.exerciseId === 'back_squat')).toHaveLength(3);
    expect(sets.find((s) => s.exerciseId === 'back_squat')?.plannedKg).toBe(67.5);
  });

  it('a weak check-in asks for less work today (document 05 §6)', async () => {
    const res = await post(
      `/workouts/${(await get(`/athletes/${athleteId}/workouts/today?date=${START}`)).json().workout.id}/start`,
      {
        checkIn: { sleep: 2, energy: 2, soreness: 3, stress: 2, motivation: 3, pain: false },
      },
    );
    expect(res.json().readiness).toMatchObject({
      signal: 'REDUCED',
      volumeFactor: 0.7,
      rpeDelta: -1,
    });
    expect(res.json().readiness.reason).toContain('−30%');
  });
});

describe('week 1 (CALIBRATION): logging and finishing', () => {
  let workoutId = '';
  let sets: SetRow[] = [];

  it('logs sets idempotently, including a substitution that keeps the planned exercise', async () => {
    const started = await startWorkout(START, {
      sleep: 3,
      energy: 4,
      soreness: 5,
      stress: 3,
      motivation: 5,
      pain: false,
    });
    workoutId = started.workoutId;
    sets = started.sets;
    await logExercise(workoutId, sets, 'back_squat', 67.5, 6, 5);
    await logExercise(workoutId, sets, 'bench_press', 50, 8, 5);
    await logExercise(workoutId, sets, 'romanian_deadlift', 60, 8, 5);

    const one = sets.filter((s) => s.exerciseId === 'back_squat')[0];
    if (!one) throw new Error('no squat set');
    const first = await put(`/workouts/${workoutId}/sets/${one.id}`, {
      actualReps: 6,
      actualKg: 67.5,
      rpe: 5,
      completed: true,
    });
    const again = await put(`/workouts/${workoutId}/sets/${one.id}`, {
      actualReps: 6,
      actualKg: 67.5,
      rpe: 5,
      completed: true,
    });
    expect(again.statusCode).toBe(200);
    expect(again.json().actualKg).toBe(first.json().actualKg);

    const row = sets.find((s) => s.exerciseId === 'seated_cable_row');
    if (!row) throw new Error('no row set');
    const sub = await put(`/workouts/${workoutId}/sets/${row.id}`, {
      exerciseId: 'chest_supported_row',
      actualReps: 12,
      actualKg: 30,
      rpe: 7,
      completed: true,
    });
    expect(sub.json()).toMatchObject({
      exerciseId: 'chest_supported_row',
      plannedExerciseId: 'seated_cable_row',
    });
  });

  it('logs the aerobic block into cardio_logs, not into sets', async () => {
    const res = await post(`/workouts/${workoutId}/cardio`, {
      exerciseId: 'bike',
      minutes: 10,
      avgHr: 118,
      hrFirstHalf: 116,
      hrSecondHalf: 120,
      avgWatts: 140,
      rpe: 3,
    });
    expect(res.statusCode).toBe(201);
    const rows = await handle.db
      .select()
      .from(schema.cardioLogs)
      .where(eq(schema.cardioLogs.workoutId, workoutId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ minutes: 10, avgHr: 118, exerciseId: 'bike' });
  });

  it('finish runs the calibration rules and stores a reason per exercise', async () => {
    const res = await post(`/workouts/${workoutId}/finish`, {});
    expect(res.statusCode).toBe(200);
    expect(res.json().workout.status).toBe('COMPLETED');
    const decisions = res.json().decisions as {
      exerciseId: string;
      action: string;
      nextKg?: number;
      reason: string;
    }[];
    const squat = decisions.find((d) => d.exerciseId === 'back_squat');
    expect(squat?.action).toBe('CALIBRATE');
    expect(squat?.nextKg).toBe(67.5); // RPE 5 equals the planned cap: nothing to correct
    expect(squat?.reason).toMatch(/RPE/);
    // untouched warmup slots produce no decision
    expect(decisions.find((d) => d.exerciseId === 'bodyweight_squat')).toBeUndefined();
    // the substituted row was decided under the exercise that was actually performed
    expect(decisions.find((d) => d.exerciseId === 'chest_supported_row')).toBeDefined();
  });

  it('finishing twice is idempotent and returns the stored decisions', async () => {
    const res = await post(`/workouts/${workoutId}/finish`, {});
    expect(res.statusCode).toBe(200);
    expect(res.json().alreadyFinished).toBe(true);
    expect(
      res.json().decisions.find((d: { exerciseId: string }) => d.exerciseId === 'back_squat'),
    ).toBeDefined();
    // a set may still be corrected after finish (COM-63): the record is fixed, and the engine's
    // verdict for that exercise is redone while this session holds the last word on it
    const sets2 = await put(`/workouts/${workoutId}/sets/${sets[0]?.id}`, { actualReps: 6 });
    expect(sets2.statusCode).toBe(200);
    expect(sets2.json().actualReps).toBe(6);
  });
});

describe('week 2 (CALIBRATION) records the load Rule F measures from', () => {
  it('calibration that was harder than planned lowers the next load by 4%', async () => {
    const { workoutId, sets } = await startWorkout(WEEK_2_A, {
      sleep: 4,
      energy: 4,
      soreness: 4,
      stress: 4,
      motivation: 4,
      pain: false,
    });
    await logExercise(workoutId, sets, 'bench_press', 52.5, 8, 7); // planned cap 6 → delta +1
    await logExercise(workoutId, sets, 'back_squat', 72.5, 6, 6);
    const res = await post(`/workouts/${workoutId}/finish`, {});
    const bench = (
      res.json().decisions as { exerciseId: string; action: string; nextKg: number }[]
    ).find((d) => d.exerciseId === 'bench_press');
    expect(bench).toMatchObject({ action: 'CALIBRATE', nextKg: 50 }); // 52.5 × 0.96 = 50.4 → 50
    const [assignment] = await handle.db
      .select()
      .from(schema.programAssignments)
      .where(eq(schema.programAssignments.athleteId, athleteId));
    const state = assignment?.state as {
      exercises: Record<string, { week2Kg?: number; nextKg?: number }>;
    };
    expect(state.exercises.bench_press?.week2Kg).toBe(52.5);
    expect(state.exercises.back_squat?.week2Kg).toBe(72.5);
  });
});

describe('week 3 (PROGRESSION): Rule A decides the next session', () => {
  let workoutId = '';

  it('bench 70 kg 8/8/8 at RPE 6 → increase, sized by Rule F for a returning athlete', async () => {
    const started = await startWorkout(WEEK_3_A, {
      sleep: 4,
      energy: 4,
      soreness: 5,
      stress: 4,
      motivation: 5,
      pain: false,
    });
    workoutId = started.workoutId;
    expect(started.today.session.phase).toBe('PROGRESSION');
    await logExercise(workoutId, started.sets, 'bench_press', 70, 8, 6);
    await logExercise(workoutId, started.sets, 'back_squat', 75, 6, 8.5);
    await logExercise(workoutId, started.sets, 'lat_pulldown', 50, 10, 7);

    const res = await post(`/workouts/${workoutId}/finish`, {});
    const decisions = res.json().decisions as {
      exerciseId: string;
      action: string;
      nextKg?: number;
      reason: string;
      avgRpe?: number;
    }[];
    const bench = decisions.find((d) => d.exerciseId === 'bench_press');
    // Rule A alone would add the default 2.5 kg (document 06 §4, example 1). This athlete is
    // RETURNING and benched 90 × 5 before the break, so Rule F sizes the weekly step to close
    // that gap: (90 − 52.5) / 10 = 3.75 → 5 kg (document 06 §9).
    expect(bench).toMatchObject({ action: 'INCREASE', nextKg: 75, avgRpe: 6 });
    expect(bench?.reason).toContain('Pravilo F');
    expect(bench?.reason).toContain('90');
    // squat above the target range but every rep done → hold (document 06 §4, example 3)
    expect(decisions.find((d) => d.exerciseId === 'back_squat')).toMatchObject({
      action: 'HOLD',
      nextKg: 75,
    });
    // pulldown filled the whole 8–10 range at RPE 7 → double progression steps the pin
    expect(decisions.find((d) => d.exerciseId === 'lat_pulldown')).toMatchObject({
      action: 'INCREASE',
      nextKg: 55,
    });
  });

  it('the next session carries the decided loads, not the assessment ones', async () => {
    const res = await get(`/athletes/${athleteId}/workouts/today?date=${WEEK_4_A}`);
    const slots = res.json().session.sections.flatMap((s: { slots: unknown[] }) => s.slots) as {
      exerciseId: string;
      loadKg?: number;
      source?: string;
    }[];
    expect(slots.find((s) => s.exerciseId === 'bench_press')).toMatchObject({
      loadKg: 75,
      source: 'poslednja odluka engine-a',
    });
    expect(slots.find((s) => s.exerciseId === 'back_squat')?.loadKg).toBe(75);
    expect(slots.find((s) => s.exerciseId === 'lat_pulldown')?.loadKg).toBe(55);
  });

  it('history answers "what did I do last time" with the e1RM trend', async () => {
    const res = await get(`/athletes/${athleteId}/exercises/bench_press/history`);
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      sessions: {
        date: string;
        e1rm: number | null;
        sets: { kg: number | null; reps: number | null; rpe: number | null }[];
      }[];
      e1rmTrend: { date: string; e1rm: number }[];
      best: { kg: number | null; e1rm: number | null } | null;
    };
    expect(body.sessions[0]?.date).toBe(WEEK_3_A);
    expect(body.sessions[0]?.sets).toHaveLength(3);
    expect(body.sessions[0]?.sets[0]).toMatchObject({ kg: 70, reps: 8, rpe: 6 });
    // only sets at RPE ≥ 7 and ≤ 8 reps yield an e1RM (document 05 §3.4)
    expect(body.sessions[0]?.e1rm).toBeNull();
    expect(body.e1rmTrend.map((p) => p.date)).toEqual([WEEK_2_A]);
    expect(body.best?.kg).toBe(52.5);
    const missing = await get(`/athletes/${athleteId}/exercises/hack_squat/history`);
    expect(missing.json().sessions).toEqual([]);
  });
});

describe('readiness and pain change what the engine decides', () => {
  it('a weak check-in turns an earned increase into a hold', async () => {
    const { workoutId, sets } = await startWorkout(WEEK_4_A, {
      sleep: 2,
      energy: 2,
      soreness: 2,
      stress: 2,
      motivation: 3,
      pain: false,
    });
    await logExercise(workoutId, sets, 'bench_press', 72.5, 8, 6);
    const res = await post(`/workouts/${workoutId}/finish`, {});
    const bench = (
      res.json().decisions as {
        exerciseId: string;
        action: string;
        nextKg: number;
        readinessOverrode?: string;
        reason: string;
      }[]
    ).find((d) => d.exerciseId === 'bench_press');
    expect(bench).toMatchObject({ action: 'HOLD', nextKg: 72.5, readinessOverrode: 'INCREASE' });
    expect(bench?.reason).toMatch(/check-in/);
  });

  it('pain reported on an exercise sends it to the pain flow instead of progression', async () => {
    const { workoutId, sets } = await startWorkout('2026-10-12');
    await post(`/workouts/${workoutId}/pain`, {
      joint: 'knee_l',
      class: 'BOL_U_ZGLOBU',
      severity: 4,
      exerciseId: 'back_squat',
    });
    await logExercise(workoutId, sets, 'back_squat', 75, 6, 6);
    await logExercise(workoutId, sets, 'bench_press', 72.5, 8, 6);
    const res = await post(`/workouts/${workoutId}/finish`, {});
    const decisions = res.json().decisions as {
      exerciseId: string;
      action: string;
      nextKg?: number;
    }[];
    expect(decisions.find((d) => d.exerciseId === 'back_squat')).toMatchObject({
      action: 'PAIN_FLOW',
    });
    expect(decisions.find((d) => d.exerciseId === 'back_squat')?.nextKg).toBeUndefined();
    expect(decisions.find((d) => d.exerciseId === 'bench_press')?.action).toBe('INCREASE');
    const rows = await handle.db
      .select()
      .from(schema.painReports)
      .where(eq(schema.painReports.workoutId, workoutId));
    expect(rows[0]).toMatchObject({ joint: 'knee_l', severity: 4, exerciseId: 'back_squat' });
  });
});

describe('guards', () => {
  it('a workout that was planned in the past and never started becomes ABANDONED', async () => {
    const planned = await get(`/athletes/${athleteId}/workouts/today?date=2026-10-19`); // week 6 Monday
    const id = planned.json().workout.id as string;
    await get(`/athletes/${athleteId}/workouts/today?date=2026-10-20`);
    const [row] = await handle.db.select().from(schema.workouts).where(eq(schema.workouts.id, id));
    expect(row?.status).toBe('ABANDONED');
  });

  it('another user cannot start, log, finish or read history', async () => {
    const reg = await app.inject({
      method: 'POST',
      url: '/auth/register',
      payload: { email: 'intruder@example.com', password: 'intruder-password' },
    });
    const headers = { authorization: `Bearer ${reg.json().accessToken}` };
    const today = await get(`/athletes/${athleteId}/workouts/today?date=${WEEK_4_A}`);
    const id = today.json().workout.id;
    expect(
      (await app.inject({ method: 'POST', url: `/workouts/${id}/start`, headers, payload: {} }))
        .statusCode,
    ).toBe(403);
    expect(
      (await app.inject({ method: 'POST', url: `/workouts/${id}/finish`, headers, payload: {} }))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/athletes/${athleteId}/exercises/bench_press/history`,
          headers,
        })
      ).statusCode,
    ).toBe(403);
  });

  it('rejects an unknown workout, an unknown set and an RPE that is not a 0.5 step', async () => {
    expect(
      (await post('/workouts/019a0000-0000-7000-8000-000000000000/start', {})).statusCode,
    ).toBe(404);
    // a session that is still open, so a missing set is the reason for the 404
    const today = await get(`/athletes/${athleteId}/workouts/today?date=2026-11-09`);
    const id = today.json().workout.id;
    expect(
      (await put(`/workouts/${id}/sets/019a0000-0000-7000-8000-000000000000`, { actualReps: 5 }))
        .statusCode,
    ).toBe(404);
    const bad = await put(`/workouts/${id}/sets/019a0000-0000-7000-8000-000000000000`, {
      rpe: 6.3,
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().issues[0].path).toBe('body.rpe');
  });
});
