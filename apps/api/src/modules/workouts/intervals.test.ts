/**
 * COM-57: VO2max intervali (dokument 08 §4.2). Gate se otvara iz istorije, a sam blok mora da
 * izdrži i **današnji dan**: nizak check-in ga vraća na Zone 2 iste dužine.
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
let cDate = '';
let cWorkout = '';

const TODAY = new Date().toISOString().slice(0, 10);
const shift = (days: number) =>
  new Date(Date.parse(`${TODAY}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** Poslednji ponedeljak: plan počinje danom prve sesije (dokument 07 §2). */
const MONDAY = (() => {
  const d = new Date(`${TODAY}T00:00:00Z`);
  return shift(-((d.getUTCDay() + 6) % 7));
})();
const shiftFrom = (from: string, days: number) =>
  new Date(Date.parse(`${from}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/**
 * Dan 1 plana je devet nedelja pre tog ponedeljka, pa je danas u kalendarskoj nedelji 10. Nedelja
 * 7 je procena bez sesija i mora da ostane van poslednje dve nedelje iz kojih se meri aerobna baza.
 */
const START = shiftFrom(MONDAY, -63);

interface Slot {
  exerciseId: string;
  minutes?: number;
  hr?: [number, number];
  rpeTarget?: { min?: number; max?: number };
  intervals?: {
    stage: string;
    reps: number;
    workMinutes: number;
    minutes: number;
    easyMinutes: number;
    workHr: [number, number];
  };
}

const get = (url: string) => app.inject({ method: 'GET', url, headers: auth });
const post = (url: string, payload: unknown = {}) =>
  app.inject({ method: 'POST', url, headers: auth, payload });

const zone2Slot = (body: { session: { sections: { type: string; slots: Slot[] }[] } }) =>
  body.session.sections.find((s) => s.type === 'ZONE_2')?.slots[0];

/** Zone 2 sesija na dati dan, sa svim minutima unutar pulsnog prozora. Vraća upisane minute. */
async function logCardio(day: number, minutes: number, drift?: [number, number]): Promise<number> {
  const res = await get(`/athletes/${athleteId}/workouts/today?date=${shift(day)}`);
  const workout = res.json().workout as { id: string } | null;
  if (!workout) return 0;
  const logged = await post(`/workouts/${workout.id}/cardio`, {
    exerciseId: 'bike',
    minutes,
    avgHr: 120,
    minutesInZone: minutes,
    ...(drift ? { hrFirstHalf: drift[0], hrSecondHalf: drift[1] } : {}),
  });
  expect(logged.statusCode).toBe(201);
  return minutes;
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
    payload: { email: 'intervals@example.com', password: 'intervals-test-password' },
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

  // Aerobna baza koju gate traži: ≥ 150 min u svakoj od poslednje dve nedelje, plus drift test
  // od 45+ min ispod 5% (dokument 08 §4.2). Sve na prošle dane, koji ne diraju stanje.
  let older = 0;
  let recent = 0;
  for (let day = -13; day <= -7; day += 1) older += await logCardio(day, 45);
  for (let day = -6; day <= -1; day += 1) {
    recent += await logCardio(day, day === -4 ? 50 : 45, day === -4 ? [120, 124] : undefined);
  }
  expect(older).toBeGreaterThanOrEqual(150);
  expect(recent).toBeGreaterThanOrEqual(150);

  // Sesije idu redom (dokument 07 §2), a C je poslednja: koliko dana treba da dođe na red zavisi
  // od toga koji je danas dan u nedelji, pa se hoda dok se ne pojavi, najviše dve nedelje.
  for (let day = 0; day < 14 && cWorkout === ''; day += 1) {
    const res = await get(`/athletes/${athleteId}/workouts/today?date=${shift(day)}`);
    const workout = res.json().workout as { id: string; sessionId: string } | null;
    if (!workout) continue;
    if (workout.sessionId === 'C') {
      cDate = shift(day);
      cWorkout = workout.id;
      break;
    }
    await post(`/workouts/${workout.id}/start`, {});
    await post(`/workouts/${workout.id}/finish`, {});
  }
  if (cWorkout === '') throw new Error('sesija C se nije pojavila');
}, 180_000);

afterAll(async () => {
  await app.close();
  await handle.close();
  await container.stop();
});

describe('VO2max intervali ulaze tek kad gate stoji otvoren (dokument 08 §4.2)', () => {
  it('izgrađena aerobna baza otvara gate i subota dobija intervalni blok', async () => {
    const res = await get(`/athletes/${athleteId}/workouts/today?date=${cDate}`);
    expect(res.statusCode).toBe(200);
    const gate = (res.json().gates as { id: string; open: boolean; reason: string }[]).find(
      (g) => g.id === 'vo2_intervals',
    );
    expect(gate?.open).toBe(true);

    const slot = zone2Slot(res.json());
    expect(slot?.intervals).toBeDefined();
    expect(slot?.intervals?.stage).toBe('SHORT');
    expect(slot?.intervals?.reps).toBe(6);
    // rad je na ≥ 90% HRmax, daleko iznad Zone 2 prozora (110–129)
    expect(slot?.intervals?.workHr[0]).toBeGreaterThan(150);
    expect((slot?.intervals?.minutes ?? 0) + (slot?.intervals?.easyMinutes ?? 0)).toBe(
      slot?.minutes,
    );
  });

  it('nizak check-in istog dana vraća subotu na Zone 2 iste dužine', async () => {
    const before = zone2Slot(
      (await get(`/athletes/${athleteId}/workouts/today?date=${cDate}`)).json(),
    );
    expect(before?.intervals).toBeDefined();

    const started = await post(`/workouts/${cWorkout}/start`, {
      checkIn: { sleep: 2, energy: 2, soreness: 3, stress: 2, motivation: 3, pain: false },
    });
    expect(started.statusCode).toBe(200);

    const after = zone2Slot(
      (await get(`/athletes/${athleteId}/workouts/today?date=${cDate}`)).json(),
    );
    expect(after?.intervals).toBeUndefined();
    // ista dužina, ali puls i RPE su opet oni iz plana
    expect(after?.minutes).toBe(before?.minutes);
    expect(after?.hr?.[1]).toBeLessThan(150);
    expect(after?.rpeTarget?.max).toBeLessThan(5);
  });
});
