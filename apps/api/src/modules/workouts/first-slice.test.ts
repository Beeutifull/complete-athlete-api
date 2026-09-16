/**
 * COM-34 end to end on a real Postgres: register → athlete → assessment (document 05 §8) →
 * assignment → GET /workouts/today = document 07 §6, with the query budget and latency asserted.
 */
import { join } from 'node:path';
import type { ResolvedSession } from '@complete-athlete/domain';
import { referenceAssessment } from '@complete-athlete/engine/derive-fixture';
import { checkSeed } from '@complete-athlete/seed';
import { readSeedDir } from '@complete-athlete/seed/fs';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../app.js';
import { createDb, type DbHandle } from '../../db/client.js';
import { runMigrations } from '../../db/migrate.js';
import * as s from '../../db/schema.js';
import { loadSeed } from '../../db/seed-load.js';

let container: StartedPostgreSqlContainer;
let handle: DbHandle;
let app: FastifyInstance;
let queries: string[] = [];
let auth: { authorization: string };
let athleteId = '';

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:18-alpine').start();
  handle = createDb(container.getConnectionUri(), { max: 3, onQuery: (q) => queries.push(q) });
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
    payload: { email: 'slice@example.com', password: 'first-slice-password' },
  });
  auth = { authorization: `Bearer ${reg.json().accessToken}` };
});
afterAll(async () => {
  await app.close();
  await handle.close();
  await container.stop();
});

describe('athletes', () => {
  it('creates the reference athlete with an ACL restriction and lists it', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/athletes',
      headers: auth,
      payload: {
        displayName: 'Nemanja',
        sex: 'M',
        birthDate: '1992-03-15',
        heightCm: 193,
        timezone: 'Europe/Belgrade',
        profile: {
          restrictions: ['acl_left'],
          equipment: [
            'barbell',
            'rack',
            'bench',
            'dumbbell',
            'cable',
            'pull_up_bar',
            'dip_station',
            'bike',
          ],
        },
      },
    });
    expect(res.statusCode).toBe(201);
    athleteId = res.json().id;
    expect(res.json()).toMatchObject({
      displayName: 'Nemanja',
      timezone: 'Europe/Belgrade',
      trainingStatus: null,
    });
    expect(res.json().profile.restrictions).toEqual(['acl_left']);
    const list = await app.inject({ method: 'GET', url: '/athletes', headers: auth });
    expect(list.json().map((a: { id: string }) => a.id)).toEqual([athleteId]);
  });

  it('rejects an unknown time zone with the field path', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/athletes',
      headers: auth,
      payload: { displayName: 'X', timezone: 'Mars/Olympus' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().issues[0].path).toBe('body.timezone');
  });
});

describe('assessment → derived parameters (document 05 §8)', () => {
  it('stores body + derived and sets the athlete’s training status', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/athletes/${athleteId}/assessments`,
      headers: auth,
      payload: referenceAssessment,
    });
    expect(res.statusCode).toBe(201);
    const d = res.json().derived;
    expect(d.e1rm).toEqual({
      back_squat: 103,
      romanian_deadlift: 98,
      bench_press: 83,
      lat_pulldown: 74,
    });
    expect(d.trainingStatus).toBe('RETURNING_AFTER_BREAK');
    expect(d.retrainingWeeks).toBe(11);
    expect(d.zone2).toMatchObject({ hrFloor: 110, hrCeiling: 129, hrMax: 184 });
    expect(d.flags).toEqual({
      mobility: ['ankle_l', 'ankle_asym', 'step_down_l'],
      restrictions: ['acl_left'],
      clinicianClearance: ['strength'],
    });
    expect(d.skillLevels).toEqual({ pull_up: 5, hang: 2, l_sit: 2, dip: 1, push_up: 3 });
    const athlete = await app.inject({
      method: 'GET',
      url: `/athletes/${athleteId}`,
      headers: auth,
    });
    expect(athlete.json().trainingStatus).toBe('RETURNING_AFTER_BREAK');
    const latest = await app.inject({
      method: 'GET',
      url: `/athletes/${athleteId}/assessments/latest`,
      headers: auth,
    });
    expect(latest.json().derived.e1rm.back_squat).toBe(103);
  });

  it('rejects an invalid assessment with a field path', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/athletes/${athleteId}/assessments`,
      headers: auth,
      payload: {
        ...referenceAssessment,
        strength: [{ exerciseId: 'back_squat', kg: 80, reps: 6, rpe: 7.3 }],
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().issues[0].path).toBe('body.strength.0.rpe');
  });
});

describe('assignment', () => {
  it('assigns the hybrid plan from the latest assessment with the template’s day mapping', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/athletes/${athleteId}/assignments`,
      headers: auth,
      payload: { templateId: 'hybrid_return_foundation_v1', startDate: '2026-09-14' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      templateVersion: '1.0.0',
      status: 'ACTIVE',
      currentWeekIndex: 1,
      dayMapping: { A: 'MON', Z: 'TUE', W: 'WED', B: 'THU', R: 'FRI', C: 'SAT' },
    });
    expect(res.json().parameterValues.e1rm.back_squat).toBe(103);
  });

  it('refuses a second ACTIVE assignment and an unknown template', async () => {
    const dup = await app.inject({
      method: 'POST',
      url: `/athletes/${athleteId}/assignments`,
      headers: auth,
      payload: { templateId: 'hybrid_return_foundation_v1', startDate: '2026-09-14' },
    });
    expect(dup.statusCode).toBe(409);
    const other = await app.inject({
      method: 'POST',
      url: '/athletes',
      headers: auth,
      payload: { displayName: 'B', timezone: 'Europe/Belgrade' },
    });
    const noAssessment = await app.inject({
      method: 'POST',
      url: `/athletes/${other.json().id}/assignments`,
      headers: auth,
      payload: { templateId: 'hybrid_return_foundation_v1', startDate: '2026-09-14' },
    });
    expect(noAssessment.statusCode).toBe(409);
    expect(noAssessment.json().message).toMatch(/assessment/);
  });

  it('a plan whose last week has passed does not block the next one (COM-61)', async () => {
    const other = await app.inject({
      method: 'POST',
      url: '/athletes',
      headers: auth,
      payload: { displayName: 'D', timezone: 'Europe/Belgrade' },
    });
    const otherId = other.json().id as string;
    await app.inject({
      method: 'POST',
      url: `/athletes/${otherId}/assessments`,
      headers: auth,
      payload: referenceAssessment,
    });
    // plan od dvanaest nedelja koji je počeo pre više od godinu dana je odavno gotov
    const old = await app.inject({
      method: 'POST',
      url: `/athletes/${otherId}/assignments`,
      headers: auth,
      payload: { templateId: 'hybrid_return_foundation_v1', startDate: '2025-01-06' },
    });
    expect(old.statusCode).toBe(201);

    const next = await app.inject({
      method: 'POST',
      url: `/athletes/${otherId}/assignments`,
      headers: auth,
      payload: { templateId: 'hybrid_return_foundation_v1', startDate: '2026-09-14' },
    });
    expect(next.statusCode).toBe(201);
    // aktivan je novi, stari je zatvoren
    const active = await app.inject({
      method: 'GET',
      url: `/athletes/${otherId}/assignments/active`,
      headers: auth,
    });
    expect(active.json().startDate).toBe('2026-09-14');
  });

  it('refuses a start date that is not the day the plan week opens', async () => {
    const other = await app.inject({
      method: 'POST',
      url: '/athletes',
      headers: auth,
      payload: { displayName: 'C', timezone: 'Europe/Belgrade' },
    });
    const otherId = other.json().id as string;
    await app.inject({
      method: 'POST',
      url: `/athletes/${otherId}/assessments`,
      headers: auth,
      payload: referenceAssessment,
    });
    // Sreda: re-planiranje unutar nedelje kreće od ponedeljka, pa bi nedelja imala pet dana za
    // šest sesija i subotnja C bi ispadala svake nedelje, tiho (dokument 07 §2).
    const wednesday = await app.inject({
      method: 'POST',
      url: `/athletes/${otherId}/assignments`,
      headers: auth,
      payload: { templateId: 'hybrid_return_foundation_v1', startDate: '2026-09-16' },
    });
    expect(wednesday.statusCode).toBe(400);
    expect(wednesday.json().message).toMatch(/MON/);

    const monday = await app.inject({
      method: 'POST',
      url: `/athletes/${otherId}/assignments`,
      headers: auth,
      payload: { templateId: 'hybrid_return_foundation_v1', startDate: '2026-09-14' },
    });
    expect(monday.statusCode).toBe(201);
  });
});

describe('GET /workouts/today (document 07 §6)', () => {
  let firstWorkoutId = '';

  it('day 1 (Monday): session A resolved with the reference loads, planned sets created', async () => {
    queries = [];
    const started = performance.now();
    const res = await app.inject({
      method: 'GET',
      url: `/athletes/${athleteId}/workouts/today?date=2026-09-14`,
      headers: auth,
    });
    const elapsed = performance.now() - started;
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.week).toEqual({
      index: 1,
      blockId: 'block_1',
      weekInBlock: 1,
      kind: 'TRAINING',
      calendar: 1,
      repeated: false,
    });
    expect(body.schedule.next).toBe('A');
    expect(body.workout).toMatchObject({
      status: 'PLANNED',
      sessionId: 'A',
      plannedOn: '2026-09-14',
    });
    firstWorkoutId = body.workout.id;
    const session = body.session as ResolvedSession;
    expect(session.phase).toBe('CALIBRATION');
    const slots = session.sections.flatMap((s) => s.slots);
    const squat = slots.find((s) => s.exerciseId === 'back_squat');
    expect(squat).toMatchObject({
      variant: 'heels_elevated',
      sets: 3,
      reps: 6,
      loadKg: 67.5,
      rpeTarget: { max: 5 },
      restSec: 150,
      source: 'e1RM 103 × 0.739 × 0.90',
    });
    expect(slots.find((s) => s.exerciseId === 'bench_press')).toMatchObject({ loadKg: 50 });
    expect(slots.find((s) => s.exerciseId === 'romanian_deadlift')).toMatchObject({
      loadKg: 60,
      tempo: '1-0-3',
    });
    expect(slots.find((s) => s.exerciseId === 'lat_pulldown')).toMatchObject({
      loadKg: 45,
      rpeTarget: { max: 7 },
    });
    expect(session.sections.find((s) => s.type === 'ZONE_2')?.slots[0]).toMatchObject({
      minutes: 10,
      hr: [110, 129],
    });
    // warmup 10 + squat 3 + bench 3 + RDL 2 + pulldown 3 + row 2 + carry 3 + cooldown 6 (deep squat hold 2 sets) = 32
    expect(body.plannedSets).toBe(32);
    // performance budget (ticket): few queries, well under 100 ms on the server
    const reads = queries.filter((q) => /^select/i.test(q));
    const writes = queries.filter((q) => /^insert|^update/i.test(q));
    expect(reads.length).toBeLessThanOrEqual(6); // athlete, assignment, template, exercises, week workouts (+ auth) — no N+1
    expect(writes.length).toBeLessThanOrEqual(3); // workout, sets, current week
    expect(elapsed).toBeLessThan(2_000); // cold: template + exercises enter the cache on this call
  });

  it('is idempotent: the same date returns the same workout and adds nothing', async () => {
    queries = [];
    const started = performance.now();
    const res = await app.inject({
      method: 'GET',
      url: `/athletes/${athleteId}/workouts/today?date=2026-09-14`,
      headers: auth,
    });
    const warmMs = performance.now() - started;
    // budget: 100 ms server-side in isolation; 400 here because several Postgres containers run in parallel in the suite
    expect(warmMs).toBeLessThan(400);
    expect(res.json().workout.id).toBe(firstWorkoutId);
    expect(res.json().plannedSets).toBe(32);
    expect(queries.filter((q) => /^insert/i.test(q))).toHaveLength(0);
    expect(queries.filter((q) => /^select/i.test(q)).length).toBeLessThanOrEqual(5); // content served from the cache
  });

  it('a missed Monday moves session A to Wednesday and shifts the rest of the week (document 07 §2)', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/athletes/${athleteId}/workouts/today?date=2026-09-16`,
      headers: auth,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().workout).toMatchObject({ sessionId: 'A', plannedOn: '2026-09-16' });
    expect(
      res
        .json()
        .schedule.planned.map((p: { sessionId: string; day: string }) => `${p.sessionId}:${p.day}`),
    ).toEqual(['A:WED', 'Z:THU', 'B:FRI', 'R:SAT', 'C:SUN']);
  });

  it('with A and Z completed, Wednesday is a rest day: no workout, schedule shows B/R/C on their days', async () => {
    // fresh athlete so the earlier Wednesday workout does not interfere
    const created = await app.inject({
      method: 'POST',
      url: '/athletes',
      headers: auth,
      payload: {
        displayName: 'Rest',
        birthDate: '1992-03-15',
        timezone: 'Europe/Belgrade',
        profile: { restrictions: ['acl_left'] },
      },
    });
    const id = created.json().id;
    await app.inject({
      method: 'POST',
      url: `/athletes/${id}/assessments`,
      headers: auth,
      payload: referenceAssessment,
    });
    await app.inject({
      method: 'POST',
      url: `/athletes/${id}/assignments`,
      headers: auth,
      payload: { templateId: 'hybrid_return_foundation_v1', startDate: '2026-09-14' },
    });
    const complete = (workoutId: string, day: string) =>
      handle.db
        .update(s.workouts)
        .set({
          status: 'COMPLETED',
          startedAt: new Date(`${day}T17:00:00Z`),
          finishedAt: new Date(`${day}T18:00:00Z`),
        })
        .where(inArray(s.workouts.id, [workoutId]));
    // each day is completed before the next is requested, otherwise the schedule (rightly) re-offers the missed session
    const mon = await app.inject({
      method: 'GET',
      url: `/athletes/${id}/workouts/today?date=2026-09-14`,
      headers: auth,
    });
    expect(mon.json().workout.sessionId).toBe('A');
    await complete(mon.json().workout.id, '2026-09-14');
    const tue = await app.inject({
      method: 'GET',
      url: `/athletes/${id}/workouts/today?date=2026-09-15`,
      headers: auth,
    });
    expect(tue.json().workout.sessionId).toBe('Z');
    await complete(tue.json().workout.id, '2026-09-15');
    const wed = await app.inject({
      method: 'GET',
      url: `/athletes/${id}/workouts/today?date=2026-09-16`,
      headers: auth,
    });
    expect(wed.statusCode).toBe(200);
    expect(wed.json().workout).toBeNull();
    expect(wed.json().session).toBeNull();
    expect(wed.json().schedule.next).toBeNull();
    expect(
      wed
        .json()
        .schedule.planned.map((p: { sessionId: string; day: string }) => `${p.sessionId}:${p.day}`),
    ).toEqual(['B:THU', 'R:FRI', 'C:SAT']);
  });

  it('week 3 Monday resolves session A at full target loads', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/athletes/${athleteId}/workouts/today?date=2026-09-28`,
      headers: auth,
    });
    expect(res.json().week).toEqual({
      index: 3,
      blockId: 'block_1',
      weekInBlock: 3,
      kind: 'TRAINING',
      calendar: 3,
      repeated: false,
    });
    const squat = (res.json().session as ResolvedSession).sections
      .flatMap((s) => s.slots)
      .find((s) => s.exerciseId === 'back_squat');
    expect(squat).toMatchObject({ loadKg: 75, rpeTarget: { min: 6, max: 7 } });
    expect(squat?.variant).toBeUndefined();
  });

  it('week 7 is the assessment week, and it has sessions; a date before the start is rejected', async () => {
    const w7 = await app.inject({
      method: 'GET',
      url: `/athletes/${athleteId}/workouts/today?date=2026-10-26`,
      headers: auth,
    });
    expect(w7.json().week).toMatchObject({ index: 7, blockId: 'assessment_1', kind: 'ASSESSMENT' });
    // dokument 08 §6: nedelja procene je puna nedelja, ne prazan ekran
    expect(w7.json().session).not.toBeNull();
    expect(w7.json().session.phase).toBe('ASSESSMENT');
    expect(w7.json().workout.sessionId).toBe('A');
    const early = await app.inject({
      method: 'GET',
      url: `/athletes/${athleteId}/workouts/today?date=2026-09-13`,
      headers: auth,
    });
    expect(early.statusCode).toBe(409);
  });

  it('a finished plan is a result, not an empty screen (COM-61)', async () => {
    // plan traje 12 nedelja; 84 dana posle početka je prva nedelja posle njega
    const after = await app.inject({
      method: 'GET',
      url: `/athletes/${athleteId}/workouts/today?date=2026-12-14`,
      headers: auth,
    });
    expect(after.statusCode).toBe(200);
    expect(after.json().week.kind).toBe('COMPLETED');
    expect(after.json().session).toBeNull();
    expect(after.json().notice).toMatchObject({ code: 'PLAN_FINISHED', weeksDone: 12 });
    expect(after.json().notice.message).toContain('ponovna procena');
  });

  it('another user cannot read this athlete’s workouts', async () => {
    const reg = await app.inject({
      method: 'POST',
      url: '/auth/register',
      payload: { email: 'other@example.com', password: 'another-password-1' },
    });
    const res = await app.inject({
      method: 'GET',
      url: `/athletes/${athleteId}/workouts/today`,
      headers: { authorization: `Bearer ${reg.json().accessToken}` },
    });
    expect(res.statusCode).toBe(403);
  });
});
