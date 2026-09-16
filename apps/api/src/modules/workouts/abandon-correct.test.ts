/**
 * COM-63: prekid započete sesije i ispravka serije posle kraja. Oba menjaju ono što engine vidi,
 * pa se proverava šta se desilo sa odlukom, ne samo koji je status vraćen.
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
const fromMonday = (days: number) =>
  new Date(Date.parse(`${MONDAY}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** Tri nedelje pre ovog ponedeljka: nedelja 4, faza progresije, Pravilo A odlučuje o težini. */
const START = fromMonday(-21);

interface SetRow {
  id: string;
  exerciseId: string;
  sectionType: string;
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

/** Otvori dan, startuj ga i vrati id i serije. */
async function startDay(date: string) {
  const day = await get(`/athletes/${athleteId}/workouts/today?date=${date}`);
  const workoutId = day.json().workout.id as string;
  const started = await post(`/workouts/${workoutId}/start`, {});
  return {
    workoutId,
    sets: started.json().sets as SetRow[],
    sessionId: day.json().workout.sessionId as string,
  };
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
    payload: { email: 'abandon@example.com', password: 'abandon-test-password' },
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
}, 180_000);

afterAll(async () => {
  await app.close();
  await handle.close();
  await container.stop();
});

describe('prekid započete sesije (COM-63)', () => {
  it('serije ostaju, engine ne odlučuje, sesija se više ne može završiti', async () => {
    // prošli ponedeljak: sesija A, dve serije čučnja pa „morao sam da odem"
    const { workoutId, sets } = await startDay(fromMonday(-7));
    const squat = sets.filter((s) => s.exerciseId === 'back_squat');
    for (const set of squat.slice(0, 2)) {
      await put(`/workouts/${workoutId}/sets/${set.id}`, {
        actualReps: 6,
        actualKg: 70,
        rpe: 6.5,
        completed: true,
      });
    }
    const abandoned = await post(`/workouts/${workoutId}/abandon`);
    expect(abandoned.statusCode).toBe(200);
    expect(abandoned.json().workout.status).toBe('ABANDONED');

    const detail = await get(`/workouts/${workoutId}`);
    const kept = (detail.json().sets as { exerciseId: string; completed: boolean }[]).filter(
      (s) => s.exerciseId === 'back_squat' && s.completed,
    );
    expect(kept).toHaveLength(2);
    // nedovršena sesija nije dokaz ni za ni protiv težine
    expect(detail.json().decisions).toEqual([]);

    expect((await post(`/workouts/${workoutId}/finish`)).statusCode).toBe(409);
    // ni serije se više ne upisuju u prekinutu sesiju
    const late = await put(`/workouts/${workoutId}/sets/${squat[2]?.id}`, {
      actualReps: 6,
      actualKg: 70,
      rpe: 7,
      completed: true,
    });
    expect(late.statusCode).toBe(409);
    // prekid je idempotentan
    expect((await post(`/workouts/${workoutId}/abandon`)).statusCode).toBe(200);
  });

  it('prekinuta sesija sa odrađenim serijama nije propuštena; prazna jeste', async () => {
    // Dokument 13 §2, K2: ≥ 3 propuštene sesije snage u 14 dana. Prošli četvrtak i ovaj ponedeljak
    // su takođe započeti, odrađena po serija, pa prekinuti — sa ponedeljkom od gore to su tri
    // prekida sa radom u 14 dana. Po starom brojanju to je K2; po dokumentu nije nijedan propust.
    for (const date of [fromMonday(-4), MONDAY]) {
      const { workoutId, sets } = await startDay(date);
      // radna serija, ne zagrevanje: samo rad snage brani sesiju od statusa „propuštena"
      const first = sets.find((s) => s.sectionType === 'MAIN_STRENGTH');
      if (!first) throw new Error(`nema serije snage na ${date}`);
      const logged = await put(`/workouts/${workoutId}/sets/${first.id}`, {
        actualReps: first.plannedReps,
        actualKg: first.plannedKg ?? 0,
        rpe: 7,
        completed: true,
      });
      expect(logged.statusCode, JSON.stringify(logged.json())).toBe(200);
      expect(logged.json().completed).toBe(true);
      expect((await post(`/workouts/${workoutId}/abandon`)).statusCode).toBe(200);
    }
    const today = await get(`/athletes/${athleteId}/workouts/today`);
    expect(today.statusCode).toBe(200);
    const signals = (today.json().fatigue?.signals ?? []) as string[];
    expect(signals).not.toContain('K2');
    expect(signals).not.toContain('K1');
  });

  it('kontrola: tri prekinute sesije bez ijedne serije jesu propuštene', async () => {
    // drugi atleta istog korisnika, isti plan, iste tri sesije — samo bez rada
    const other = await post('/athletes', {
      displayName: 'Prazni prekidi',
      birthDate: '1992-03-15',
      heightCm: 193,
      timezone: 'Europe/Belgrade',
      profile: { restrictions: ['acl_left'], clinicianClearance: ['strength'] },
    });
    const otherId = other.json().id as string;
    await post(`/athletes/${otherId}/assessments`, referenceAssessment);
    await post(`/athletes/${otherId}/assignments`, {
      templateId: 'hybrid_return_foundation_v1',
      startDate: START,
    });
    for (const date of [fromMonday(-7), fromMonday(-4), MONDAY]) {
      const day = await get(`/athletes/${otherId}/workouts/today?date=${date}`);
      const workoutId = day.json().workout.id as string;
      await post(`/workouts/${workoutId}/start`, {});
      expect((await post(`/workouts/${workoutId}/abandon`)).statusCode).toBe(200);
    }
    const today = await get(`/athletes/${otherId}/workouts/today`);
    const signals = (today.json().fatigue?.signals ?? []) as string[];
    expect(signals).toContain('K2');
  });
});

describe('ispravka serije posle kraja (COM-63)', () => {
  it('ispravljena težina menja odluku engine-a, dok ova sesija drži poslednju reč', async () => {
    const { workoutId, sets } = await startDay(TODAY);
    const bench = sets.filter((s) => s.exerciseId === 'bench_press');
    expect(bench.length).toBeGreaterThan(0);
    // sve serije lakše od cilja, ali sa pogrešno upisanom težinom: 40 umesto 50
    for (const set of bench) {
      await put(`/workouts/${workoutId}/sets/${set.id}`, {
        actualReps: set.plannedReps,
        actualKg: 40,
        rpe: 5,
        completed: true,
      });
    }
    const finished = await post(`/workouts/${workoutId}/finish`);
    expect(finished.statusCode).toBe(200);
    const before = (finished.json().decisions as Decision[]).find(
      (d) => d.exerciseId === 'bench_press',
    );
    expect(before?.action).toBe('INCREASE');
    const beforeKg = before?.nextKg as number;

    // kod kuće: bilo je 50, ne 40
    for (const set of bench) {
      const res = await put(`/workouts/${workoutId}/sets/${set.id}`, { actualKg: 50 });
      expect(res.statusCode).toBe(200);
    }
    const detail = await get(`/workouts/${workoutId}`);
    const after = (detail.json().decisions as Decision[]).find(
      (d) => d.exerciseId === 'bench_press',
    );
    // ista odluka po vrsti, ali iz ispravljene težine: sledeći put je više nego pre ispravke
    expect(after?.action).toBe('INCREASE');
    expect(after?.nextKg as number).toBeGreaterThan(beforeKg);
    // zapis je ispravljen
    const corrected = (detail.json().sets as { exerciseId: string; actualKg: number }[]).filter(
      (s) => s.exerciseId === 'bench_press',
    );
    expect(corrected.every((s) => s.actualKg === 50)).toBe(true);
  });

  it('ispravka ne dira odluku o vežbi koju niko nije ispravio', async () => {
    const today = await get(`/athletes/${athleteId}/workouts/today?date=${TODAY}`);
    const workoutId = today.json().workout.id as string;
    const detail = await get(`/workouts/${workoutId}`);
    const decisions = detail.json().decisions as Decision[];
    // čučanj u ovoj sesiji nije ni upisan → nema odluke ni pre ni posle ispravke bencha
    expect(decisions.find((d) => d.exerciseId === 'back_squat')).toBeUndefined();
    expect(decisions.filter((d) => d.exerciseId === 'bench_press')).toHaveLength(1);
  });
});
