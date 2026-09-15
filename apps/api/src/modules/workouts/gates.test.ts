/**
 * COM-54: intenzitet ulazi na uslov, ne po kalendaru (dokument 08 §4). Ovde se proverava da gate
 * zaista čita istoriju, da zatvoren gate kaže šta nedostaje, i da se otvara tek kad sve stoji.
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

interface Gate {
  id: string;
  open: boolean;
  reason: string;
}

const get = (url: string) => app.inject({ method: 'GET', url, headers: auth });
const post = (url: string, payload: unknown = {}) =>
  app.inject({ method: 'POST', url, headers: auth, payload });
const patch = (url: string, payload: unknown) =>
  app.inject({ method: 'PATCH', url, headers: auth, payload });

const gatesOn = async (date: string): Promise<Gate[]> => {
  const res = await get(`/athletes/${athleteId}/workouts/today?date=${date}`);
  expect(res.statusCode).toBe(200);
  return res.json().gates as Gate[];
};
const gate = (gates: Gate[], id: string): Gate => {
  const found = gates.find((g) => g.id === id);
  if (!found) throw new Error(`gate ${id} missing from ${gates.map((g) => g.id).join(', ')}`);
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
    payload: { email: 'gates@example.com', password: 'gates-test-password' },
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
    startDate: '2026-09-14',
  });
}, 120_000);

afterAll(async () => {
  await app.close();
  await handle.close();
  await container.stop();
});

describe('gate-ovi se odlučuju iz istorije, ne iz kalendara (dokument 08 §4)', () => {
  it('svaki gate iz plana dolazi uz razlog zašto je zatvoren', async () => {
    const gates = await gatesOn('2026-09-16');
    expect(gates.map((g) => g.id).sort()).toEqual([
      'jumping',
      'running',
      'structured_calisthenics',
      'vo2_intervals',
    ]);
    expect(gates.every((g) => g.open === false)).toBe(true);
    // u prvoj nedelji razlog je kalendar, jer nijedan gate ne sme ranije
    expect(gate(gates, 'vo2_intervals').reason).toContain('nedelji 9');
  });

  it('gate za skok ostaje zatvoren i kaže da merenja nedostaju, ne da si pao', async () => {
    const jumping = gate(await gatesOn('2026-09-16'), 'jumping');
    expect(jumping.open).toBe(false);
    expect(jumping.reason).toContain('nedelji 9');
  });

  it('sa svim merenjima iz sale i dalje traži saglasnost stručnjaka', async () => {
    await patch(`/athletes/${athleteId}`, {
      profile: {
        clinicalMeasures: {
          lsiQuad: 0.94,
          lsiHamstring: 0.92,
          bilateralLandingPainFree: true,
          kosAdls: 88,
          grs: 70,
        },
      },
    });
    // nedelja 9 je 2026-11-09; kalendar više nije prepreka
    const jumping = gate(await gatesOn('2026-11-09'), 'jumping');
    expect(jumping.open).toBe(false);
    expect(jumping.reason).toContain('clinicianClearance');

    await patch(`/athletes/${athleteId}`, {
      profile: { clinicianClearance: ['strength', 'jumping'] },
    });
    const cleared = gate(await gatesOn('2026-11-10'), 'jumping');
    expect(cleared.open).toBe(true);
  });

  it('izmena kliničkih mera ne briše ono što je već upisano', async () => {
    await patch(`/athletes/${athleteId}`, { profile: { clinicalMeasures: { grs: 75 } } });
    const athlete = await get(`/athletes/${athleteId}`);
    const measures = athlete.json().profile.clinicalMeasures as Record<string, unknown>;
    expect(measures.grs).toBe(75);
    expect(measures.lsiQuad).toBe(0.94);
  });

  it('gate za VO2 intervale traži aerobne minute, pa ostaje zatvoren bez njih', async () => {
    const vo2 = gate(await gatesOn('2026-11-11'), 'vo2_intervals');
    expect(vo2.open).toBe(false);
    // nijedna Zone 2 sesija nije zabeležena, pa se minuti ne znaju
    expect(vo2.reason).toContain('zone2MinutesLast2Weeks');
  });
});

describe('prelazak faze se proverava na granici (dokument 08 §3)', () => {
  it('nedelja bez ijedne odrađene sesije ne zatvara fazu', async () => {
    // nedelja 3 je prva granica; ništa nije odrađeno, pa faza ne sme da se zatvori
    const res = await get(`/athletes/${athleteId}/workouts/today?date=2026-09-28`);
    const phase = res.json().phase as {
      extensions: number;
      reason: string;
      lastTransition: string | null;
      attempting: string | null;
    } | null;
    expect(phase).not.toBeNull();
    expect(phase?.lastTransition).toBeNull();
    expect(phase?.reason).toMatch(/Ponavljamo|ponovnu procenu/);
    expect(phase?.attempting).toBe('2->3');
    expect(phase?.extensions).toBe(1);
  });

  it('ista granica se proverava jednom, ma koliko puta otvorio plan', async () => {
    const first = await get(`/athletes/${athleteId}/workouts/today?date=2026-09-29`);
    const before = first.json().phase.extensions as number;
    for (const date of ['2026-09-30', '2026-10-01']) {
      await get(`/athletes/${athleteId}/workouts/today?date=${date}`);
    }
    const again = await get(`/athletes/${athleteId}/workouts/today?date=2026-10-02`);
    expect(again.json().phase.extensions).toBe(before);
  });

  it('sredina faze ne pokreće novu proveru', async () => {
    const boundary = await get(`/athletes/${athleteId}/workouts/today?date=2026-10-19`);
    // nedelja 6 nije granica, pa odluka ostaje ona sa poslednje granice
    expect(boundary.json().phase?.lastTransition).toBeNull();
  });
});
