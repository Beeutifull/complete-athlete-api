/** COM-65: izvoz svega što atleta ima, kao jedan dokument, bez tuđih i bez tajnih podataka. */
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
let otherAuth: { authorization: string };

const get = (url: string, headers = auth) => app.inject({ method: 'GET', url, headers });
const post = (url: string, payload: unknown = {}) =>
  app.inject({ method: 'POST', url, headers: auth, payload });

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
    payload: { email: 'export@example.com', password: 'export-test-password' },
  });
  auth = { authorization: `Bearer ${reg.json().accessToken}` };
  const other = await app.inject({
    method: 'POST',
    url: '/auth/register',
    payload: { email: 'export-other@example.com', password: 'export-other-password' },
  });
  otherAuth = { authorization: `Bearer ${other.json().accessToken}` };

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
    startDate: '2026-09-14',
  });
  await post(`/athletes/${athleteId}/body-logs`, { measuredOn: '2026-09-14', weightKg: 100.2 });
  // jedna sesija sa serijom, kardiom i prijavom bola, da svaka tabela ima bar jedan red
  const day = await get(`/athletes/${athleteId}/workouts/today?date=2026-09-14`);
  const workoutId = day.json().workout.id as string;
  const started = await post(`/workouts/${workoutId}/start`, {});
  const set = (started.json().sets as { id: string }[])[0];
  await app.inject({
    method: 'PUT',
    url: `/workouts/${workoutId}/sets/${set?.id}`,
    headers: auth,
    payload: { actualReps: 8, actualKg: 20, rpe: 5, completed: true },
  });
  await post(`/workouts/${workoutId}/cardio`, { exerciseId: 'bike', minutes: 10 });
  await post(`/workouts/${workoutId}/pain`, {
    joint: 'shoulder_l',
    class: 'NELAGODNOST',
    severity: 2,
  });
}, 180_000);

afterAll(async () => {
  await app.close();
  await handle.close();
  await container.stop();
});

describe('izvoz podataka (COM-65)', () => {
  it('jedan dokument sa svim tabelama atlete, kao fajl', async () => {
    const res = await get(`/athletes/${athleteId}/export`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toContain('attachment');
    const body = res.json();
    expect(body.format).toBe('complete-athlete-export');
    expect(body.athlete.id).toBe(athleteId);
    expect(body.assessments).toHaveLength(1);
    expect(body.assignments).toHaveLength(1);
    expect(body.workouts).toHaveLength(1);
    expect(body.sets.length).toBeGreaterThan(0);
    expect(body.cardio).toHaveLength(1);
    expect(body.pain).toHaveLength(1);
    expect(body.body).toHaveLength(1);
  });

  it('ne nosi ništa što pripada korisniku, ne atleti', async () => {
    const text = (await get(`/athletes/${athleteId}/export`)).body;
    expect(text).not.toContain('passwordHash');
    expect(text).not.toContain('$argon2');
    expect(text).not.toContain('tokenHash');
  });

  it('tuđi atleta se ne izvozi', async () => {
    const res = await get(`/athletes/${athleteId}/export`, otherAuth);
    expect(res.statusCode).toBe(403);
  });
});
