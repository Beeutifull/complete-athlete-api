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
const put = (url: string, payload: unknown) =>
  app.inject({ method: 'PUT', url, headers: auth, payload });

interface Slot {
  painFlag?: boolean;
  exerciseId: string;
  loadKg?: number;
  substitutedFor?: string;
  source?: string;
}

const slotsOf = (body: { session: { sections: { slots: Slot[] }[] } | null }) =>
  (body.session?.sections ?? []).flatMap((s) => s.slots);

async function athleteWithPlan(email: string, startDate = '2026-09-14') {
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
    startDate,
  });
  return id;
}

const TODAY = new Date().toISOString().slice(0, 10);
const shift = (days: number) =>
  new Date(Date.parse(`${TODAY}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** Ponedeljak ove nedelje; plan počinje danom prve sesije (dokument 07 §2). */
const MONDAY = (() => {
  const d = new Date(`${TODAY}T00:00:00Z`);
  return shift(-((d.getUTCDay() + 6) % 7));
})();
const fromMonday = (days: number) =>
  new Date(Date.parse(`${MONDAY}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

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
    const squat = slotsOf(day.json()).find((s) => s.exerciseId === 'back_squat');
    const plannedKg = squat?.loadKg as number;
    expect(ladder.action).toBe('REDUCE');
    expect(ladder.step).toBe(1);
    expect(ladder.shortenRom).toBe(true);
    // faktor je 0,80, zaokružen nadole na korak šipke: ni manje ni više od toga
    expect(ladder.nextKg).toBeGreaterThanOrEqual(plannedKg * 0.8 - 2.5);
    expect(ladder.nextKg).toBeLessThanOrEqual(plannedKg * 0.8);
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

  it('ponovljena prijava je ista prijava, a drugi korak imenuje zamenu (COM-55)', async () => {
    const id = await athleteWithPlan('ladder-retry@example.com');
    const day = await get(`/athletes/${id}/workouts/today?date=2026-09-28`);
    const workoutId = day.json().workout.id as string;
    await post(`/workouts/${workoutId}/start`, {});

    const reportId = '0192f0a0-0000-7000-8000-000000000001';
    const body = {
      joint: 'knee_l',
      class: 'BOL_U_ZGLOBU',
      severity: 4,
      exerciseId: 'back_squat',
      reportId,
    };
    const first = await post(`/workouts/${workoutId}/pain`, body);
    expect(first.json().ladder.step).toBe(1);
    expect(first.json().flag.count).toBe(1);
    expect(first.json().substitute).toBeNull();

    // klijentu je pukla veza, pa šalje istu prijavu ponovo: ni lestvica ni brojač ne mrdaju
    const retry = await post(`/workouts/${workoutId}/pain`, body);
    expect(retry.statusCode).toBe(201);
    expect(retry.json().id).toBe(reportId);
    expect(retry.json().ladder.step).toBe(1);
    expect(retry.json().flag.count).toBe(1);

    // nova prijava, novi id → lestvica ide dalje i imenuje vežbu koja menja čučanj
    const next = await post(`/workouts/${workoutId}/pain`, {
      ...body,
      reportId: '0192f0a0-0000-7000-8000-000000000002',
    });
    expect(next.json().ladder.action).toBe('SUBSTITUTE');
    expect(next.json().flag.count).toBe(2);
    const substitute = next.json().substitute as { exerciseId: string; nameSr: string } | null;
    expect(substitute).not.toBeNull();
    expect(substitute?.exerciseId).not.toBe('back_squat');

    // ista vežba koju plan i prikazuje umesto čučnja
    const after = await get(`/athletes/${id}/workouts/today?date=2026-09-28`);
    const swapped = slotsOf(after.json()).find((sl) => sl.substitutedFor === 'back_squat');
    expect(swapped?.exerciseId).toBe(substitute?.exerciseId);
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

    // pre roka nema pitanja, pa ni odgovora
    const tooSoon = await post(`/athletes/${id}/pain/knee_l/answer?date=2026-09-29`, {
      answer: 'GONE',
    });
    expect(tooSoon.statusCode).toBe(409);

    const answer = await post(`/athletes/${id}/pain/knee_l/answer?date=2026-09-30`, {
      answer: 'GONE',
    });
    expect(answer.statusCode).toBe(200);
    expect(answer.json().flag.status).toBe('CLEARED');
    expect(answer.json().returnPlan).toMatchObject({ loadFactor: 0.9, ramp: false });
    expect(answer.json().professional).toBe(false);

    const back = slotsOf((await get(`/athletes/${id}/workouts/today?date=2026-10-05`)).json());
    const squat = back.find((s) => s.exerciseId === 'back_squat');
    expect(squat).toBeDefined();
    // plafon je 90%, zaokružen nadole na težinu koju šipka može da napravi
    expect(squat?.loadKg).toBeLessThanOrEqual(plannedKg * 0.9);
    expect(squat?.loadKg).toBeGreaterThan(plannedKg * 0.9 - 2.5);
    expect(squat?.source).toContain('povratak');
  });

  it('"isti" je druga pojava: flag ide na ACTIVE i vežba na zamenu', async () => {
    const id = await athleteWithPlan('worse@example.com');
    const day = await get(`/athletes/${id}/workouts/today?date=2026-09-28`);
    await reportKnee(day.json().workout.id as string);

    const wrongAnswer = await post(`/athletes/${id}/pain/knee_l/answer?date=2026-09-30`, {
      answer: 'YES',
    });
    expect(wrongAnswer.statusCode).toBe(400);

    const answer = await post(`/athletes/${id}/pain/knee_l/answer?date=2026-09-30`, {
      answer: 'SAME',
    });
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
    await post(`/athletes/${id}/pain/knee_l/answer?date=2026-09-30`, { answer: 'SAME' }); // → ACTIVE

    const due = await get(`/athletes/${id}/workouts/today?date=2026-10-05`);
    const questions = due.json().painQuestions as { kind: string }[];
    expect(questions[0]?.kind).toBe('REVIEW');

    const answer = await post(`/athletes/${id}/pain/knee_l/answer?date=2026-10-05`, {
      answer: 'YES',
    });
    expect(answer.json().flag.status).toBe('CLEARED');
    expect(answer.json().returnPlan).toMatchObject({
      loadFactor: 0.85,
      ramp: true,
      askAboutPainAfterEverySet: true,
    });

    const back = slotsOf((await get(`/athletes/${id}/workouts/today?date=2026-10-12`)).json());
    const squat = back.find((s) => s.exerciseId === 'back_squat');
    expect(squat?.loadKg).toBeLessThanOrEqual(plannedKg * 0.85);
    expect(squat?.loadKg).toBeGreaterThan(plannedKg * 0.85 - 2.5);
  });

  it('zglob koji i posle revizije boli treći put vodi na pregled', async () => {
    const id = await athleteWithPlan('professional@example.com');
    const day = await get(`/athletes/${id}/workouts/today?date=2026-09-28`);
    await reportKnee(day.json().workout.id as string);
    await post(`/athletes/${id}/pain/knee_l/answer?date=2026-09-30`, { answer: 'SAME' });
    const answer = await post(`/athletes/${id}/pain/knee_l/answer?date=2026-10-05`, {
      answer: 'NO',
    });
    expect(answer.json().professional).toBe(true);
    expect(answer.json().flag).toMatchObject({ count: 3, status: 'ACTIVE' });
    expect(answer.json().message).toContain('ne procenjuje uzrok bola');
  });
});

describe('crvene zastavice prate svaku prijavu na kolenu (dokument 09 §9.6)', () => {
  let sharedAthleteId = '';

  it('i blaga nelagodnost i upala otvaraju pet pitanja', async () => {
    const id = await athleteWithPlan('redflags-always@example.com');
    sharedAthleteId = id;
    const day = await get(`/athletes/${id}/workouts/today?date=2026-09-28`);
    const workoutId = day.json().workout.id as string;

    for (const [klasa, jacina] of [
      ['NELAGODNOST', 2],
      ['DOMS', 4],
      ['NORMALAN_NAPOR', 2],
    ] as const) {
      const res = await post(`/workouts/${workoutId}/pain`, {
        joint: 'knee_l',
        class: klasa,
        severity: jacina,
        exerciseId: 'back_squat',
      });
      expect(res.statusCode).toBe(201);
      expect(res.json().redFlagQuestions, `${klasa} ${jacina}`).toHaveLength(5);
    }

    // rame nije koleno: tamo pitanja ne idu
    const shoulder = await post(`/workouts/${workoutId}/pain`, {
      joint: 'shoulder_l',
      class: 'BOL_U_ZGLOBU',
      severity: 4,
      exerciseId: 'bench_press',
    });
    expect(shoulder.json().redFlagQuestions).toBeUndefined();
  });

  it('nelagodnost preko praga ostavlja oznaku, ne nestaje sa sesijom', async () => {
    // isti atleta kao gore: rute za prijavu imaju svoje ograničenje broja registracija po minutu
    const today = await get(`/athletes/${sharedAthleteId}/workouts/today?date=2026-09-28`);
    const res = await post(`/workouts/${today.json().workout.id}/pain`, {
      joint: 'elbow',
      class: 'NELAGODNOST',
      severity: 4,
      exerciseId: 'bench_press',
    });
    expect(res.json().ladder.action).toBe('REDUCE');
    expect(res.json().flag).toMatchObject({ joint: 'elbow', count: 1, status: 'PENDING' });

    // i pitanje posle 48 h stiže, jer oznaka postoji
    const due = await get(`/athletes/${sharedAthleteId}/workouts/today?date=2026-09-30`);
    expect((due.json().painQuestions as { joint: string }[]).map((q) => q.joint)).toContain(
      'elbow',
    );
  });
});

describe('oznaka koja se sama gasi kad zglob prođe sesiju bez bola (dokument 09 §3.2)', () => {
  it('PENDING oznaka pada kad kasnija završena sesija optereti zglob bez nove prijave', async () => {
    // plan kreće dve nedelje pre ovog ponedeljka, da bi prošle sesije imale gde da stanu
    const id = await athleteWithPlan('quiet-joint@example.com', fromMonday(-14));

    // ponedeljak prošle nedelje: prijava nelagodnosti preko praga → oznaka PENDING
    const first = await get(`/athletes/${id}/workouts/today?date=${fromMonday(-7)}`);
    const firstWorkout = first.json().workout.id as string;
    await post(`/workouts/${firstWorkout}/start`, {});
    const report = await post(`/workouts/${firstWorkout}/pain`, {
      joint: 'knee_l',
      class: 'NELAGODNOST',
      severity: 4,
      exerciseId: 'back_squat',
    });
    expect(report.json().flag.status).toBe('PENDING');

    // kasnija sesija koja opterećuje koleno, završena, bez ijedne prijave
    const later = await get(`/athletes/${id}/workouts/today?date=${fromMonday(-4)}`);
    const laterWorkout = later.json().workout.id as string;
    const started = await post(`/workouts/${laterWorkout}/start`, {});
    const sets = (started.json().sets as { id: string; exerciseId: string }[]).filter(
      (set) => set.exerciseId === 'split_squat' || set.exerciseId === 'back_squat',
    );
    expect(sets.length).toBeGreaterThan(0);
    for (const set of sets) {
      await put(`/workouts/${laterWorkout}/sets/${set.id}`, {
        actualReps: 8,
        actualKg: 40,
        rpe: 7,
        completed: true,
      });
    }
    expect((await post(`/workouts/${laterWorkout}/finish`, {})).statusCode).toBe(200);

    // dnevni prolaz na stvarni dan skida oznaku; do sada je to mogao samo odgovor na pitanje
    const today = await get(`/athletes/${id}/workouts/today`);
    expect(today.statusCode).toBe(200);
    const flags = today.json().session
      ? slotsOf(today.json()).filter((slot) => slot.painFlag === true)
      : [];
    expect(flags).toHaveLength(0);
    // i gate-ovi više nisu zaključani zbog nje
    const blocked = (today.json().gates as { reason: string }[]).filter((g) =>
      g.reason.includes('knee_l'),
    );
    expect(blocked).toHaveLength(0);
  });
});
