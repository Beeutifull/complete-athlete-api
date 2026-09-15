/**
 * COM-48: the parts of the week that phase 3 unlocked. Session C carries the hang and L-sit
 * ladders and the dip screening level; session B carries the pull-up ladder and the suitcase
 * carry. The loop here is the real one: today → log → finish → the next session shows the move.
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

const START = '2026-09-14'; // ponedeljak, dan 1 plana

/** Days of plan week `n`, Monday first. */
function week(n: number): string[] {
  const monday = Date.UTC(2026, 8, 14) + (n - 1) * 7 * 86_400_000;
  return Array.from({ length: 7 }, (_, i) =>
    new Date(monday + i * 86_400_000).toISOString().slice(0, 10),
  );
}

interface SetRow {
  id: string;
  exerciseId: string;
  setIndex: number;
  sectionType: string;
  plannedSeconds: number | null;
  plannedMeters: number | null;
  plannedReps: number | null;
}

interface DecisionRow {
  exerciseId: string;
  action: string;
  targetDuration?: number;
  nextSkillLevel?: number;
  targetReps?: number[];
  reason: string;
}

const get = (url: string) => app.inject({ method: 'GET', url, headers: auth });
const post = (url: string, payload: unknown = {}) =>
  app.inject({ method: 'POST', url, headers: auth, payload });
const put = (url: string, payload: unknown) =>
  app.inject({ method: 'PUT', url, headers: auth, payload });

/**
 * The week is an order, not a calendar (document 07 §2): the next session is whatever the plan
 * has left. To reach B or C, the sessions before them are started and finished as they come.
 */
async function reach(sessionId: string, days: string[]) {
  for (const date of days) {
    const today = await get(`/athletes/${athleteId}/workouts/today?date=${date}`);
    const workout = today.json().workout;
    if (!workout) continue;
    if (workout.sessionId === sessionId) {
      const started = await post(`/workouts/${workout.id}/start`, {});
      return { workoutId: workout.id as string, sets: started.json().sets as SetRow[], date };
    }
    await post(`/workouts/${workout.id}/start`, {});
    await post(`/workouts/${workout.id}/finish`, {});
  }
  throw new Error(`session ${sessionId} never came up in ${days[0]}..${days.at(-1)}`);
}

/** Logs every set of one exercise; `per` may vary by set index for a test set. */
async function log(
  workoutId: string,
  sets: SetRow[],
  exerciseId: string,
  per: (index: number, set: SetRow) => Record<string, unknown>,
) {
  const mine = sets.filter((s) => s.exerciseId === exerciseId);
  expect(mine.length).toBeGreaterThan(0);
  for (const [i, set] of mine.entries()) {
    const res = await put(`/workouts/${workoutId}/sets/${set.id}`, {
      completed: true,
      ...per(i, set),
    });
    expect(res.statusCode).toBe(200);
  }
  return mine;
}

async function finish(workoutId: string): Promise<DecisionRow[]> {
  const res = await post(`/workouts/${workoutId}/finish`, {});
  expect(res.statusCode).toBe(200);
  return res.json().decisions as DecisionRow[];
}

const decisionFor = (decisions: DecisionRow[], exerciseId: string): DecisionRow => {
  const found = decisions.find((d) => d.exerciseId === exerciseId);
  if (!found)
    throw new Error(
      `no decision for ${exerciseId} in ${decisions.map((d) => d.exerciseId).join(', ')}`,
    );
  return found;
};

const slotOf = (sets: SetRow[], exerciseId: string) => {
  const found = sets.find((s) => s.exerciseId === exerciseId);
  if (!found) throw new Error(`no planned set for ${exerciseId}`);
  return found;
};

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
    payload: { email: 'skills@example.com', password: 'skills-test-password' },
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
}, 120_000);

afterAll(async () => {
  await app.close();
  await handle.close();
  await container.stop();
});

describe('a season of skill work for the reference athlete (documents 06 §6–§8, 11 §10)', () => {
  it('week 1 session B: the pull-up ladder opens on level 5 and the carry on 30 m', async () => {
    const { workoutId, sets } = await reach('B', week(1));
    expect(sets.some((s) => s.exerciseId === 'pull_up')).toBe(true);
    expect(slotOf(sets, 'suitcase_carry').plannedMeters).toBe(30);

    // dokument 06 §8, primer: nedelja 1 daje 3 / 3 / 2
    await log(workoutId, sets, 'pull_up', (i) => ({
      actualReps: [3, 3, 2][i] ?? 2,
      rpe: 8,
      strict: true,
    }));
    await log(workoutId, sets, 'suitcase_carry', () => ({
      actualMeters: 30,
      actualKg: 24,
      rpe: 7,
    }));
    const decisions = await finish(workoutId);

    // prve dve sesije na nivou nemaju test (dokument 11 §8.7)
    const pullUp = decisionFor(decisions, 'pull_up');
    expect(pullUp.action).not.toBe('PROGRESS_LEVEL');
    expect(pullUp.nextSkillLevel).toBe(5);

    const carry = decisionFor(decisions, 'suitcase_carry');
    expect(carry.action).toBe('INCREASE');
    expect(carry.targetDuration).toBe(40);
  });

  it('week 1 session C: the hang opens at the 35 s the assessment measured, the dip at the support hold', async () => {
    const { workoutId, sets } = await reach('C', week(1));
    expect(slotOf(sets, 'dead_hang').plannedSeconds).toBe(35);
    expect(slotOf(sets, 'tuck_l_sit').plannedSeconds).toBe(12);
    expect(sets.some((s) => s.exerciseId === 'dip_support_hold')).toBe(true);
    expect(sets.some((s) => s.exerciseId === 'dip')).toBe(false);

    await log(workoutId, sets, 'dead_hang', () => ({ actualSeconds: 35, rpe: 7 }));
    await log(workoutId, sets, 'tuck_l_sit', () => ({ actualSeconds: 12, rpe: 8 }));
    // dokument 11 §3: prva serija je test support holda, ostale su rad
    await log(workoutId, sets, 'dip_support_hold', (i) => ({
      actualSeconds: i === 0 ? 30 : 15,
      rpe: 7,
    }));
    const decisions = await finish(workoutId);

    const hang = decisionFor(decisions, 'dead_hang');
    expect(hang.action).toBe('INCREASE');
    expect(hang.targetDuration).toBe(40);
    expect(hang.nextSkillLevel).toBe(2);

    const lSit = decisionFor(decisions, 'tuck_l_sit');
    expect(lSit.action).toBe('INCREASE');
    expect(lSit.targetDuration).toBe(17);

    const dip = decisionFor(decisions, 'dip_support_hold');
    expect(dip.action).toBe('PROGRESS_LEVEL');
    expect(dip.nextSkillLevel).toBe(2);

    // Zone 2 se ne beleži serijama nego kroz POST /cardio, pa ovde nema odluke po vežbi:
    // aerobnu dozu odlučuje nedelja, ne sesija (dokument 06 §7).
    expect(decisions.some((d) => d.exerciseId === 'bike')).toBe(false);
  });

  it('week 2 session B: the second session on the level still carries no test', async () => {
    const { workoutId, sets } = await reach('B', week(2));
    await log(workoutId, sets, 'pull_up', (i) => ({
      actualReps: [4, 3, 3][i] ?? 3,
      rpe: 8,
      strict: true,
    }));
    const pullUp = decisionFor(await finish(workoutId), 'pull_up');
    expect(pullUp.action).not.toBe('PROGRESS_LEVEL');
  });

  it('week 2 session C: the next session carries the targets the engine set', async () => {
    const { workoutId, sets } = await reach('C', week(2));
    expect(slotOf(sets, 'dead_hang').plannedSeconds).toBe(40);
    expect(slotOf(sets, 'tuck_l_sit').plannedSeconds).toBe(17);
    expect(sets.some((s) => s.exerciseId === 'band_assisted_dip')).toBe(true);
    expect(sets.some((s) => s.exerciseId === 'dip_support_hold')).toBe(false);

    // treća serija daleko ispod cilja: 25 < 0,7 × 40 = 28 → cilj se spušta
    await log(workoutId, sets, 'dead_hang', (i) => ({
      actualSeconds: i === 2 ? 25 : 40,
      rpe: 9,
    }));
    const hang = decisionFor(await finish(workoutId), 'dead_hang');
    expect(hang.action).toBe('DECREASE');
    expect(hang.targetDuration).toBe(35);
  });

  it('week 3 session B: the first exit hit is recorded but does not move the level', async () => {
    const { workoutId, sets } = await reach('B', week(3));
    await log(workoutId, sets, 'pull_up', (i) => ({
      actualReps: [5, 4, 3][i] ?? 3,
      rpe: 8,
      strict: true,
    }));
    const pullUp = decisionFor(await finish(workoutId), 'pull_up');
    expect(pullUp.action).not.toBe('PROGRESS_LEVEL');
    expect(pullUp.nextSkillLevel).toBe(5);
    expect(pullUp.reason).toContain('prvi put');
  });

  it('week 4 session B: the second hit inside two weeks moves the ladder to level 6', async () => {
    const { workoutId, sets } = await reach('B', week(4));
    await log(workoutId, sets, 'pull_up', (i) => ({
      actualReps: [5, 4, 4][i] ?? 4,
      rpe: 8,
      strict: true,
    }));
    const pullUp = decisionFor(await finish(workoutId), 'pull_up');
    expect(pullUp.action).toBe('PROGRESS_LEVEL');
    expect(pullUp.nextSkillLevel).toBe(6);
    expect(pullUp.targetReps).toEqual([5, 5, 5]);
  });

  it('week 5 session B: the new level opens at the bottom of its range', async () => {
    const { sets } = await reach('B', week(5));
    expect(slotOf(sets, 'pull_up').plannedReps).toBe(5);
  });
});
