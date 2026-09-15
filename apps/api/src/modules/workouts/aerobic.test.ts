/**
 * COM-52: Pravilo D odlučuje na nivou nedelje (dokument 06 §7). Ovaj test vodi referentnog
 * atletu kroz tri nedelje plana i proverava da doza raste samo kad je nedelja bila čista, a
 * da inače stoji, bez obzira na to što šablon predlaže više.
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

const START = '2026-09-14';

function week(n: number): string[] {
  const monday = Date.UTC(2026, 8, 14) + (n - 1) * 7 * 86_400_000;
  return Array.from({ length: 7 }, (_, i) =>
    new Date(monday + i * 86_400_000).toISOString().slice(0, 10),
  );
}

const get = (url: string) => app.inject({ method: 'GET', url, headers: auth });
const post = (url: string, payload: unknown = {}) =>
  app.inject({ method: 'POST', url, headers: auth, payload });

interface Slot {
  exerciseId: string;
  minutes?: number;
}

/** Minutes of the Zone 2 block of a session, as the app would show them. */
function zone2Minutes(session: {
  sections: { type: string; slots: Slot[] }[];
}): number | undefined {
  return session.sections
    .filter((s) => s.type === 'ZONE_2')
    .flatMap((s) => s.slots)
    .find((s) => s.exerciseId === 'bike')?.minutes;
}

/** Walks a plan week, logging the aerobic block of every session that has one. */
async function trainWeek(
  n: number,
  cardio: ((sessionId: string) => Record<string, unknown> | null) | null,
): Promise<Record<string, number>> {
  const minutes: Record<string, number> = {};
  for (const date of week(n)) {
    const today = await get(`/athletes/${athleteId}/workouts/today?date=${date}`);
    const body = today.json();
    if (!body.workout) continue;
    const planned = zone2Minutes(body.session);
    if (planned !== undefined) minutes[body.workout.sessionId] = planned;
    await post(`/workouts/${body.workout.id}/start`, {});
    const log = cardio?.(body.workout.sessionId);
    if (log && planned !== undefined) {
      const res = await post(`/workouts/${body.workout.id}/cardio`, {
        exerciseId: 'bike',
        minutes: planned,
        ...log,
      });
      expect(res.statusCode).toBe(201);
    }
    await post(`/workouts/${body.workout.id}/finish`, {});
  }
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
    payload: { email: 'aerobic@example.com', password: 'aerobic-test-password' },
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

describe('Pravilo D: nedeljna aerobna odluka (dokument 06 §7)', () => {
  it('nedelja 1 ide po planu, bez odluke i bez upisa', async () => {
    // šablon: A 10, Z 30, C 20 = 60 min
    const minutes = await trainWeek(1, () => ({ avgHr: 120, rpe: 3 }));
    expect(minutes).toEqual({ A: 10, Z: 30, C: 20 });
  });

  it('čista nedelja pušta rampu plana kroz cap od 15%', async () => {
    // 60 × 1,15 = 69 → 70; plan nedelje 2 traži tačno 70, pa prolazi nedirnut
    const minutes = await trainWeek(2, null);
    expect(minutes).toEqual({ A: 15, Z: 35, C: 20 });
  });

  it('nedelja bez ijedne aerobne sesije drži dozu umesto da prati plan', async () => {
    // u nedelji 2 nije zabeležen nijedan kardio; plan nedelje 3 traži 80, doza ostaje 70
    const minutes = await trainWeek(3, () => ({ avgHr: 120, rpe: 3 }));
    expect(Object.values(minutes).reduce((a, b) => a + b, 0)).toBe(70);
    expect(minutes).toEqual({ A: 15, Z: 35, C: 20 });
  });

  it('posle čiste nedelje doza opet prati plan', async () => {
    // nedelja 3 je odrađena sa pulsom u zoni: 70 × 1,15 = 80,5 → 80; plan nedelje 4 traži 90
    const minutes = await trainWeek(4, null);
    expect(Object.values(minutes).reduce((a, b) => a + b, 0)).toBe(80);
  });

  it('razlog odluke stiže uz plan dana, da atleta zna zašto je doza takva', async () => {
    const today = await get(`/athletes/${athleteId}/workouts/today?date=${week(4)[0]}`);
    const aerobic = today.json().aerobic as {
      action: string;
      reason: string;
      minutes: Record<string, number>;
    };
    expect(aerobic).not.toBeNull();
    expect(aerobic.action).toBe('INCREASE');
    expect(aerobic.reason).toMatch(/min/);
    expect(Object.values(aerobic.minutes).reduce((a, b) => a + b, 0)).toBe(80);
  });

  it('u prvoj nedelji nema odluke, jer iza nje ne stoji nijedna nedelja', async () => {
    const today = await get(`/athletes/${athleteId}/workouts/today?date=${week(1)[0]}`);
    expect(today.json().aerobic).toBeNull();
  });
});
