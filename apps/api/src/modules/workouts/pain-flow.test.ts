/**
 * COM-53: šta se dešava u toku sesije kad nešto zaboli, i šta posle nje. Lestvica iz dokumenta
 * 09 §3 ide jedan korak po seriji, pitanje 24–48 h zatvara ili eskalira, a povratak na original
 * ide kroz rampu (§10), nikad pravo na staru težinu.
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

interface Slot {
  exerciseId: string;
  loadKg?: number;
  substitutedFor?: string;
  source?: string;
}

const slotsOf = (body: { session: { sections: { slots: Slot[] }[] } | null }) =>
  (body.session?.sections ?? []).flatMap((s) => s.slots);

async function athleteWithPlan(email: string) {
  const reg = await app.inject({
    method: 'POST',
    url: '/auth/register',
    payload: { email, password: 'pain-flow-password' },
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

const reportKnee = (workoutId: string, severity = 4) =>
  post(`/workouts/${workoutId}/pain`, {
    joint: 'knee_l',
    class: 'BOL_U_ZGLOBU',
    severity,
    exerciseId: 'back_squat',
  });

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
}, 120_000);

afterAll(async () => {
  await app.close();
  await handle.close();
  await container.stop();
});

describe('lestvica bola u sesiji ide jedan korak po seriji (dokument 09 §3)', () => {
  it('prva prijava skraćuje opseg i spušta težinu za petinu', async () => {
    const id = await athleteWithPlan('ladder1@example.com');
    const day = await get(`/athletes/${id}/workouts/today?date=2026-09-28`);
    const workoutId = day.json().workout.id as string;
    await post(`/workouts/${workoutId}/start`, {});

    const first = await reportKnee(workoutId);
    expect(first.statusCode).toBe(201);
    const ladder = first.json().ladder;
    expect(ladder.action).toBe('REDUCE');
    expect(ladder.step).toBe(1);
    expect(ladder.shortenRom).toBe(true);
    expect(ladder.nextKg).toBeLessThan(day.json().session.sections[1].slots[0].loadKg);
    // dokument 09 §9.1: kraći opseg ne kupuje težinu nazad
    expect(ladder.message).toContain('ne vraća težinu gore');
    expect(first.json().redFlagQuestions).toHaveLength(5);
  });

  it('druga prijava u istoj sesiji menja vežbu, treća prekida sve za taj zglob', async () => {
    const id = await athleteWithPlan('ladder2@example.com');
    const day = await get(`/athletes/${id}/workouts/today?date=2026-09-28`);
    const workoutId = day.json().workout.id as string;
    await post(`/workouts/${workoutId}/start`, {});

    await reportKnee(workoutId);
    const second = await reportKnee(workoutId);
    expect(second.json().ladder).toMatchObject({ action: 'SUBSTITUTE', step: 2, rpeDelta: -1 });

    const third = await reportKnee(workoutId);
    expect(third.json().ladder).toMatchObject({ action: 'STOP_JOINT', step: 3 });
    // koleno otvara pet pitanja pri svakoj prijavi, ne samo prvoj (dokument 09 §9.6)
    expect(third.json().redFlagQuestions).toHaveLength(5);
  });

  it('oštar bol preskače lestvicu i prekida vežbu odmah', async () => {
    const id = await athleteWithPlan('sharp@example.com');
    const day = await get(`/athletes/${id}/workouts/today?date=2026-09-28`);
    const workoutId = day.json().workout.id as string;
    const report = await post(`/workouts/${workoutId}/pain`, {
      joint: 'knee_l',
      class: 'OSTAR_ILI_NEOBICAN',
      severity: 3,
      exerciseId: 'back_squat',
    });
    expect(report.json().ladder).toMatchObject({ action: 'STOP_EXERCISE', step: 3 });
    expect(report.json().flag.status).toBe('ACTIVE');
  });

  it('jaka upala mišića skida volumen i ne diže nikakvu oznaku', async () => {
    const id = await athleteWithPlan('doms@example.com');
    const day = await get(`/athletes/${id}/workouts/today?date=2026-09-28`);
    const report = await post(`/workouts/${day.json().workout.id}/pain`, {
      joint: 'other',
      class: 'DOMS',
      severity: 7,
      exerciseId: 'back_squat',
    });
    expect(report.json().ladder).toMatchObject({
      action: 'REDUCE_VOLUME',
      volumeFactorToday: 0.9,
      dropLastWorkingSet: true,
      raisesFlag: false,
    });
    expect(report.json().flag).toBeUndefined();
  });
});

describe('pitanje posle 48 h zatvara ili eskalira (dokument 09 §3.1)', () => {
  it('pitanje stiže uz plan dana, ne pre roka', async () => {
    const id = await athleteWithPlan('followup@example.com');
    const day = await get(`/athletes/${id}/workouts/today?date=2026-09-28`);
    await reportKnee(day.json().workout.id as string);

    const tooSoon = await get(`/athletes/${id}/workouts/today?date=2026-09-29`);
    expect(tooSoon.json().painQuestions).toEqual([]);

    const due = await get(`/athletes/${id}/workouts/today?date=2026-09-30`);
    const questions = due.json().painQuestions as { joint: string; kind: string }[];
    expect(questions).toHaveLength(1);
    expect(questions[0]).toMatchObject({ joint: 'knee_l', kind: 'FOLLOW_UP' });
  });

  it('"prošao" skida oznaku i vraća čučanj ograničen na 90% prethodne težine', async () => {
    const id = await athleteWithPlan('cleared@example.com');
    const before = await get(`/athletes/${id}/workouts/today?date=2026-09-28`);
    const plannedKg = slotsOf(before.json()).find((s) => s.exerciseId === 'back_squat')
      ?.loadKg as number;
    expect(plannedKg).toBeGreaterThan(0);
    await reportKnee(before.json().workout.id as string);

    const answer = await post(`/athletes/${id}/pain/knee_l/answer`, { answer: 'GONE' });
    expect(answer.statusCode).toBe(200);
    expect(answer.json().flag.status).toBe('CLEARED');
    expect(answer.json().returnPlan).toMatchObject({ loadFactor: 0.9, ramp: false });
    expect(answer.json().professional).toBe(false);

    const back = slotsOf((await get(`/athletes/${id}/workouts/today?date=2026-10-05`)).json());
    const squat = back.find((s) => s.exerciseId === 'back_squat');
    expect(squat).toBeDefined();
    expect(squat?.loadKg).toBeLessThanOrEqual(plannedKg * 0.9 + 0.01);
    expect(squat?.source).toContain('povratak');
  });

  it('"isti" je druga pojava: flag ide na ACTIVE i vežba na zamenu', async () => {
    const id = await athleteWithPlan('worse@example.com');
    const day = await get(`/athletes/${id}/workouts/today?date=2026-09-28`);
    await reportKnee(day.json().workout.id as string);

    const answer = await post(`/athletes/${id}/pain/knee_l/answer`, { answer: 'SAME' });
    expect(answer.json().flag).toMatchObject({ count: 2, status: 'ACTIVE' });
    expect(answer.json().returnPlan).toBeNull();

    const next = slotsOf((await get(`/athletes/${id}/workouts/today?date=2026-10-05`)).json());
    expect(next.map((s) => s.exerciseId)).not.toContain('back_squat');
  });
});

describe('revizija posle 7 dana i povratak kroz rampu (dokument 09 §4.4, §10)', () => {
  it('miran zglob posle 7 dana vraća original ograničen na 85%', async () => {
    const id = await athleteWithPlan('review@example.com');
    const before = await get(`/athletes/${id}/workouts/today?date=2026-09-28`);
    const plannedKg = slotsOf(before.json()).find((s) => s.exerciseId === 'back_squat')
      ?.loadKg as number;
    await reportKnee(before.json().workout.id as string);
    await post(`/athletes/${id}/pain/knee_l/answer`, { answer: 'SAME' }); // → ACTIVE

    const due = await get(`/athletes/${id}/workouts/today?date=2026-10-05`);
    const questions = due.json().painQuestions as { kind: string }[];
    expect(questions[0]?.kind).toBe('REVIEW');

    const answer = await post(`/athletes/${id}/pain/knee_l/answer`, { answer: 'YES' });
    expect(answer.json().flag.status).toBe('CLEARED');
    expect(answer.json().returnPlan).toMatchObject({
      loadFactor: 0.85,
      ramp: true,
      askAboutPainAfterEverySet: true,
    });

    const back = slotsOf((await get(`/athletes/${id}/workouts/today?date=2026-10-12`)).json());
    const squat = back.find((s) => s.exerciseId === 'back_squat');
    expect(squat?.loadKg).toBeLessThanOrEqual(plannedKg * 0.85 + 0.01);
  });

  it('zglob koji i posle revizije boli treći put vodi na pregled', async () => {
    const id = await athleteWithPlan('professional@example.com');
    const day = await get(`/athletes/${id}/workouts/today?date=2026-09-28`);
    await reportKnee(day.json().workout.id as string);
    await post(`/athletes/${id}/pain/knee_l/answer`, { answer: 'SAME' });
    const answer = await post(`/athletes/${id}/pain/knee_l/answer`, { answer: 'NO' });
    expect(answer.json().professional).toBe(true);
    expect(answer.json().flag).toMatchObject({ count: 3, status: 'ACTIVE' });
    expect(answer.json().message).toContain('ne procenjuje uzrok bola');
  });
});
