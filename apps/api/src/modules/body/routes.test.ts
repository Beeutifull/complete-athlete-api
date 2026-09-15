/**
 * COM-51: telesna kompozicija i pregled planova. Dokument 14 traži da nijedan pojedinačni dan
 * ne dobije komentar i da glavni broj bude sedmodnevni prosek, pa se to ovde i proverava.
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

const log = (measuredOn: string, body: Record<string, unknown>) =>
  post(`/athletes/${athleteId}/body-logs`, { measuredOn, ...body });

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
    payload: { email: 'body@example.com', password: 'body-test-password' },
  });
  auth = { authorization: `Bearer ${reg.json().accessToken}` };
  const athlete = await post('/athletes', {
    displayName: 'Nemanja',
    birthDate: '1992-03-15',
    heightCm: 193,
    timezone: 'Europe/Belgrade',
  });
  athleteId = athlete.json().id;
  await post(`/athletes/${athleteId}/assessments`, referenceAssessment);
}, 120_000);

afterAll(async () => {
  await app.close();
  await handle.close();
  await container.stop();
});

describe('POST /athletes/:id/body-logs', () => {
  it('prima masu i struk, i traži bar jedno od to dvoje', async () => {
    const ok = await log('2026-09-01', { weightKg: 100.4, waistCm: 96 });
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toMatchObject({ measuredOn: '2026-09-01', weightKg: 100.4, waistCm: 96 });

    const empty = await log('2026-09-01', { note: 'ništa' });
    expect(empty.statusCode).toBe(400);
  });

  it('drugi unos istog dana gazi prvi (dokument 14 §2.4)', async () => {
    await log('2026-09-02', { weightKg: 101 });
    const second = await log('2026-09-02', { weightKg: 100.6 });
    expect(second.statusCode).toBe(201);
    const history = await get(`/athletes/${athleteId}/body-logs?from=2026-09-02&to=2026-09-02`);
    expect(history.json().entries).toHaveLength(1);
    expect(history.json().entries[0].weightKg).toBe(100.6);
  });

  it('odbija merenje u budućnosti', async () => {
    const future = await log('2099-01-01', { weightKg: 100 });
    expect(future.statusCode).toBe(400);
  });

  it('tuđi atleta nije dostupan', async () => {
    const other = await app.inject({
      method: 'POST',
      url: '/auth/register',
      payload: { email: 'body-other@example.com', password: 'other-test-password' },
    });
    const res = await app.inject({
      method: 'POST',
      url: `/athletes/${athleteId}/body-logs`,
      headers: { authorization: `Bearer ${other.json().accessToken}` },
      payload: { weightKg: 100 },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe('GET /athletes/:id/body-logs — prosek i trendovi (dokument 14 §2, §3)', () => {
  it('ispod četiri merenja u prozoru nema proseka ni trenda', async () => {
    const history = await get(`/athletes/${athleteId}/body-logs?to=2026-09-02`);
    const summary = history.json().summary;
    expect(summary.weight.average).toBeNull();
    expect(summary.weight.delta14).toBeNull();
    expect(summary.note).toContain('Nedovoljno merenja');
  });

  it('od četvrtog merenja glavni broj je sedmodnevni prosek', async () => {
    for (const [date, kg] of [
      ['2026-09-03', 100.2],
      ['2026-09-04', 100],
      ['2026-09-05', 99.8],
    ] as const) {
      await log(date, { weightKg: kg });
    }
    const summary = (await get(`/athletes/${athleteId}/body-logs?to=2026-09-05`)).json().summary;
    expect(summary.weight.entries).toBe(5);
    expect(summary.weight.average).toBeCloseTo(100.2, 1);
    expect(summary.note).toContain('kg');
  });

  it('trend na 14 dana se računa iz dva proseka', async () => {
    // prosek od pre dve nedelje, pa četiri merenja u tekućem prozoru
    for (const [date, kg] of [
      ['2026-08-25', 100.5],
      ['2026-08-26', 100.4],
      ['2026-08-27', 100.6],
      ['2026-08-28', 100.5],
      ['2026-09-08', 98.6],
      ['2026-09-09', 98.5],
      ['2026-09-10', 98.7],
      ['2026-09-11', 98.6],
    ] as const) {
      await log(date, { weightKg: kg });
    }
    const summary = (await get(`/athletes/${athleteId}/body-logs?to=2026-09-11`)).json().summary;
    expect(summary.weight.average).toBeCloseTo(98.8, 1);
    expect(summary.weight.delta14).toBeLessThan(0);
    expect(summary.weight.direction14).toBe('DOWN_CLEAR');
  });

  it('opseg u upitu seče listu unosa, ali ne i prozor za prosek', async () => {
    const history = await get(`/athletes/${athleteId}/body-logs?from=2026-09-11&to=2026-09-11`);
    expect(history.json().entries).toHaveLength(1);
    // prosek i dalje čita ceo sedmodnevni prozor, ne samo traženi dan
    expect(history.json().summary.weight.entries).toBeGreaterThanOrEqual(4);
  });

  it('struk dobija smer tek na dva centimetra u četiri nedelje', async () => {
    await log('2026-09-11', { weightKg: 98.6, waistCm: 94 });
    const summary = (await get(`/athletes/${athleteId}/body-logs?to=2026-09-11`)).json().summary;
    expect(summary.waist.latest).toBe(94);
    expect(summary.waist.delta4w).toBe(-2);
    expect(summary.waist.direction).toBe('DOWN_SLIGHT');
    expect(summary.note).toContain('struk u padu');
  });
});

describe('GET /programs', () => {
  it('lista nosi zaglavlje plana bez sesija, da odgovor ostane mali', async () => {
    const res = await get('/programs');
    expect(res.statusCode).toBe(200);
    const programs = res.json().programs as Record<string, unknown>[];
    expect(programs).toHaveLength(1);
    expect(programs[0]).toMatchObject({
      id: 'hybrid_return_foundation_v1',
      version: '1.0.0',
      weeks: 12,
    });
    const first = programs[0] as Record<string, unknown>;
    expect(first.body).toBeUndefined();
    expect((first.blocks as unknown[]).length).toBeGreaterThan(1);
  });

  it('pojedinačan plan daje sesije tek na zahtev', async () => {
    const lean = await get('/programs/hybrid_return_foundation_v1');
    expect(lean.json().body).toBeUndefined();

    const full = await get('/programs/hybrid_return_foundation_v1?full=true');
    expect(full.json().body.meta.id).toBe('hybrid_return_foundation_v1');
    expect(full.json().body.blocks[0].sessions.length).toBeGreaterThan(0);
  });

  it('nepoznat plan i nepoznata verzija vraćaju 404', async () => {
    expect((await get('/programs/nema_ovoga')).statusCode).toBe(404);
    expect((await get('/programs/hybrid_return_foundation_v1?version=9.9.9')).statusCode).toBe(404);
  });
});
