/**
 * COM-49: plan sam prepoznaje kad treba da uspori (dokument 13). Ovde se signali skupljaju kroz
 * pravu bazu: slabi check-ini, propuštene sesije i dve glavne vežbe koje su pale u istoj nedelji.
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

const get = (url: string) => app.inject({ method: 'GET', url, headers: auth });
const post = (url: string, payload: unknown = {}) =>
  app.inject({ method: 'POST', url, headers: auth, payload });
const put = (url: string, payload: unknown) =>
  app.inject({ method: 'PUT', url, headers: auth, payload });

interface SetRow {
  id: string;
  exerciseId: string;
  sectionType: string;
  plannedKg: number | null;
  plannedReps: number | null;
}
interface Slot {
  exerciseId: string;
  sets?: number;
  loadKg?: number;
  rpeTarget?: { min?: number; max?: number };
  hr?: [number, number];
}

const slotsOf = (body: { session: { sections: { slots: Slot[] }[] } | null }) =>
  (body.session?.sections ?? []).flatMap((s) => s.slots);

/** Slab check-in: san 2, upala 2 → skor 12, signal REDUCED. */
const tired = { sleep: 2, energy: 2, soreness: 2, stress: 3, motivation: 3, pain: false };
/**
 * Osrednji check-in: skor 14, bez ijedne dvojke. Signal je NO_INCREASE, koji ne poništava
 * smanjenje težine; pod REDUCED se loša sesija namerno ne računa kao promašaj (dokument 05 §6).
 */
const meh = { sleep: 3, energy: 3, soreness: 3, stress: 3, motivation: 2, pain: false };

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
    payload: { email: 'deload@example.com', password: 'deload-test-password' },
  });
  auth = { authorization: `Bearer ${reg.json().accessToken}` };
  const athlete = await post('/athletes', {
    displayName: 'Umoran',
    birthDate: '1992-03-15',
    timezone: 'Europe/Belgrade',
    profile: { restrictions: [], clinicianClearance: ['strength'] },
  });
  athleteId = athlete.json().id;
  await post(`/athletes/${athleteId}/assessments`, referenceAssessment);
  await post(`/athletes/${athleteId}/assignments`, {
    templateId: 'hybrid_return_foundation_v1',
    startDate: '2026-09-14',
  });
}, 120_000);

afterAll(async () => {
  await app.close();
  await handle.close();
  await container.stop();
});

describe('signali umora se skupljaju iz stvarnih sesija (dokument 13 §2)', () => {
  it('prva nedelja nema šta da čita, pa ni procene nema', async () => {
    const today = await get(`/athletes/${athleteId}/workouts/today?date=2026-09-14`);
    expect(today.json().fatigue).toBeNull();
  });

  it('slabi check-ini, propuštene sesije i dve pale glavne vežbe dižu predlog lake nedelje', async () => {
    // tri sesije snage koje su samo isplanirane i nikad započete → izostanci (dokument 13 §2, K1/K2)
    for (const date of ['2026-09-24', '2026-09-25', '2026-09-26']) {
      const day = await get(`/athletes/${athleteId}/workouts/today?date=${date}`);
      expect(day.json().workout).not.toBeNull();
    }

    // sesija A u kojoj i čučanj i bench promaše ponavljanja, pa dva slaba check-ina posle nje
    for (const date of ['2026-09-28', '2026-09-29', '2026-09-30']) {
      const day = await get(`/athletes/${athleteId}/workouts/today?date=${date}`);
      const workoutId = day.json().workout.id as string;
      const started = await post(`/workouts/${workoutId}/start`, {
        checkIn: date === '2026-09-28' ? meh : tired,
      });
      if (date !== '2026-09-28') continue;

      const sets = started.json().sets as SetRow[];
      for (const set of sets.filter((s) => s.sectionType === 'MAIN_STRENGTH')) {
        // dve serije ispod plana na obe glavne vežbe → Pravilo A spušta obe
        await put(`/workouts/${workoutId}/sets/${set.id}`, {
          actualReps: Math.max((set.plannedReps ?? 6) - 3, 1),
          actualKg: set.plannedKg,
          rpe: 9.5,
          completed: true,
        });
      }
      const finished = await post(`/workouts/${workoutId}/finish`, {});
      const decisions = finished.json().decisions as { exerciseId: string; action: string }[];
      const decreased = decisions.filter((d) => d.action === 'DECREASE').map((d) => d.exerciseId);
      expect(decreased).toContain('back_squat');
      expect(decreased).toContain('bench_press');
    }

    const today = await get(`/athletes/${athleteId}/workouts/today?date=2026-10-01`);
    const fatigue = today.json().fatigue as {
      score: number;
      level: number;
      signals: string[];
      deload: { status: string; level: number } | null;
    };
    expect(fatigue).not.toBeNull();
    // sve tri pripremljene kategorije moraju stvarno da upale, ne samo jedna
    expect(fatigue.signals).toContain('P2');
    expect(fatigue.signals.some((s) => s.startsWith('C'))).toBe(true);
    expect(fatigue.signals.some((s) => s.startsWith('K'))).toBe(true);
    expect(fatigue.score).toBe(4);
    expect(fatigue.level).toBe(2);
    expect(fatigue.deload).toMatchObject({ status: 'PROPOSED', level: 2 });
  });
});

describe('predlog čeka odgovor, a prihvaćen menja sesiju (dokument 13 §4)', () => {
  it('dok predlog stoji neprihvaćen, sesija je nepromenjena', async () => {
    const today = await get(`/athletes/${athleteId}/workouts/today?date=2026-10-01`);
    expect(today.json().session.phase).not.toBe('DELOAD');
  });

  it('odlaganje pomera predlog za tri dana', async () => {
    const answer = await post(`/athletes/${athleteId}/deload`, { action: 'DEFER' });
    expect(answer.statusCode).toBe(200);
    expect(answer.json().deload).toMatchObject({
      status: 'PROPOSED',
      deferredTo: expect.any(String),
    });
  });

  it('prihvatanje spušta težinu za 10%, serije na dve trećine i RPE na 7', async () => {
    // dan pre nego što laka nedelja krene: pun pulsni opseg iz procene
    const beforeDay = await get(`/athletes/${athleteId}/workouts/today?date=2026-09-14`);
    const bikeBefore = slotsOf(beforeDay.json()).find((s) => s.hr !== undefined)?.hr;
    expect(bikeBefore).toBeDefined();

    const answer = await post(`/athletes/${athleteId}/deload`, { action: 'ACCEPT' });
    expect(answer.json().deload).toMatchObject({ status: 'ACTIVE' });

    const after = await get(`/athletes/${athleteId}/workouts/today?date=2026-10-05`);
    expect(after.json().session.phase).toBe('DELOAD');
    const slots = slotsOf(after.json());
    const squat = slots.find((s) => s.exerciseId === 'back_squat');
    // plan traži 3 radne serije; deload ih spušta na 2 (dokument 13 §4)
    expect(squat?.sets).toBe(2);
    expect(squat?.rpeTarget?.max).toBeLessThanOrEqual(7);

    // Zone 2 se spušta na dno prozora i sužava na osam otkucaja
    const bike = slots.find((s) => s.hr !== undefined);
    expect(bike?.hr?.[0]).toBe(bikeBefore?.[0]);
    expect(bike?.hr?.[1]).toBe((bike?.hr?.[0] as number) + 8);
    expect(bike?.hr?.[1]).toBeLessThan(bikeBefore?.[1] as number);
  });

  it('zatvaranje lake nedelje vraća fazu iz plana', async () => {
    const answer = await post(`/athletes/${athleteId}/deload`, { action: 'END' });
    expect(answer.json().deload).toBeNull();
    const after = await get(`/athletes/${athleteId}/workouts/today?date=2026-10-06`);
    expect(after.json().session.phase).not.toBe('DELOAD');
  });
});
