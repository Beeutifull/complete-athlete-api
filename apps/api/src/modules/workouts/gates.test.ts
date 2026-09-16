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
/**
 * Plan se postavlja tako da je **stvarni današnji dan** nedelja 9 plana. Ranija verzija testa je
 * putovala u budućnost preko `?date=`, što je sakrivalo to da upis sme samo za stvarni dan.
 */
const TODAY = new Date().toISOString().slice(0, 10);
const shift = (days: number) =>
  new Date(Date.parse(`${TODAY}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** Poslednji ponedeljak: plan počinje danom prve sesije (dokument 07 §2). */
const MONDAY = (() => {
  const d = new Date(`${TODAY}T00:00:00Z`);
  return shift(-((d.getUTCDay() + 6) % 7));
})();
/** Dan 1 plana je osam nedelja pre tog ponedeljka, pa je danas u kalendarskoj nedelji 9. */
const START = new Date(Date.parse(`${MONDAY}T00:00:00Z`) - 56 * 86_400_000)
  .toISOString()
  .slice(0, 10);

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
const put = (url: string, payload: unknown) =>
  app.inject({ method: 'PUT', url, headers: auth, payload });

interface SetRow {
  id: string;
  exerciseId: string;
  plannedReps: number | null;
  plannedKg: number | null;
}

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
    startDate: START,
  });
}, 120_000);

afterAll(async () => {
  await app.close();
  await handle.close();
  await container.stop();
});

describe('gate-ovi se odlučuju iz istorije, ne iz kalendara (dokument 08 §4)', () => {
  it('svaki gate iz plana dolazi uz razlog, i nijedan nije otvoren bez podataka', async () => {
    const gates = await gatesOn(TODAY);
    expect(gates.map((g) => g.id).sort()).toEqual([
      'jumping',
      'running',
      'structured_calisthenics',
      'vo2_intervals',
    ]);
    expect(gates.every((g) => g.open === false)).toBe(true);
    // aerobna baza nije građena, pa gate za intervale to i kaže
    expect(gate(gates, 'vo2_intervals').reason).toContain('zone2MinutesLast2Weeks');
  });

  it('zatvoren gate kaže da merenja nedostaju, ne da si pao na testu', async () => {
    const jumping = gate(await gatesOn(TODAY), 'jumping');
    expect(jumping.open).toBe(false);
    // ovo je suština: šest kliničkih stavki nije izmereno, nijedna nije „ne"
    expect(jumping.reason).toContain('nije izmereno');
    expect(jumping.reason).toContain('lsiQuad');
    expect(jumping.reason).not.toContain('nedostaje');
  });

  it('merenja iz sale ne zamenjuju saglasnost, ni kad se upišu pod njenim imenom', async () => {
    await patch(`/athletes/${athleteId}`, {
      profile: {
        clinicalMeasures: {
          lsiQuad: 0.94,
          lsiHamstring: 0.92,
          bilateralLandingPainFree: true,
          kosAdls: 88,
          grs: 70,
          // pokušaj da se saglasnost upiše kao merenje: ne sme da prođe
          jumping: true,
        },
      },
    });
    const jumping = gate(await gatesOn(TODAY), 'jumping');
    expect(jumping.open).toBe(false);
    expect(jumping.reason).toContain('clinicianClearance');
  });

  it('tek upisana saglasnost otvara gate, i to istog dana', async () => {
    const res = await patch(`/athletes/${athleteId}`, {
      profile: { clinicianClearance: ['strength', 'jumping'] },
    });
    expect(res.statusCode).toBe(200);
    const jumping = gate(await gatesOn(TODAY), 'jumping');
    expect(jumping.open).toBe(true);
    // API još nema rolu kliničara: gate mora da kaže čijom je rečju otvoren (COM-55)
    expect(jumping.reason).toContain('samopotvrda');
  });

  it('trag saglasnosti pamti ko je i kada upisao, i ne prepisuje se pri sledećoj izmeni', async () => {
    const first = (await get(`/athletes/${athleteId}`)).json().profile.clearanceTrail as Record<
      string,
      { at: string; source: string; byUserId?: string }
    >;
    expect(first.jumping?.source).toBe('SELF');
    expect(first.jumping?.byUserId).toBeDefined();
    expect(first.jumping?.at.slice(0, 10)).toBe(TODAY);

    await patch(`/athletes/${athleteId}`, {
      profile: { clinicianClearance: ['strength', 'jumping', 'landingPrep'] },
    });
    const second = (await get(`/athletes/${athleteId}`)).json().profile.clearanceTrail as Record<
      string,
      { at: string }
    >;
    // stara saglasnost zadržava svoj datum, nova dobija svoj
    expect(second.jumping?.at).toBe(first.jumping?.at);
    expect(second.landingPrep).toBeDefined();

    // povučena saglasnost ne ostavlja zapis iza sebe
    await patch(`/athletes/${athleteId}`, {
      profile: { clinicianClearance: ['strength', 'jumping'] },
    });
    const third = (await get(`/athletes/${athleteId}`)).json().profile.clearanceTrail as Record<
      string,
      unknown
    >;
    expect(third.landingPrep).toBeUndefined();
    expect(third.jumping).toBeDefined();
  });

  it('prijava bola posle otvaranja zatvara gate isti dan, ne sutra', async () => {
    const before = gate(await gatesOn(TODAY), 'jumping');
    expect(before.open).toBe(true);

    const day = await get(`/athletes/${athleteId}/workouts/today?date=${TODAY}`);
    const workoutId = day.json().workout.id as string;
    const report = await post(`/workouts/${workoutId}/pain`, {
      joint: 'knee_l',
      class: 'OSTAR_ILI_NEOBICAN',
      severity: 6,
      exerciseId: 'back_squat',
    });
    expect(report.statusCode).toBe(201);

    const after = gate(await gatesOn(TODAY), 'jumping');
    expect(after.open).toBe(false);
    expect(after.reason).toContain('knee_l');
  });

  it('izmena kliničkih mera ne briše ono što je već upisano', async () => {
    await patch(`/athletes/${athleteId}`, { profile: { clinicalMeasures: { grs: 75 } } });
    const athlete = await get(`/athletes/${athleteId}`);
    const measures = athlete.json().profile.clinicalMeasures as Record<string, unknown>;
    expect(measures.grs).toBe(75);
    expect(measures.lsiQuad).toBe(0.94);
  });

  it('pogled u budući dan ne otvara gate niti upisuje odluku', async () => {
    const future = shift(30);
    const peeked = await gatesOn(future);
    const jumping = gate(peeked, 'jumping');
    // stanje ostaje ono od danas, ma koji datum klijent tražio
    expect(jumping.open).toBe(false);
    const stillToday = gate(await gatesOn(TODAY), 'jumping');
    expect(stillToday.reason).toBe(jumping.reason);
  });
});

describe('prelazak faze se proverava na granici (dokument 08 §3)', () => {
  it('granica bez odrađenih sesija ne prolazi, i razlog imenuje uzrok', async () => {
    const res = await get(`/athletes/${athleteId}/workouts/today?date=${TODAY}`);
    const phase = res.json().phase as {
      extensions: number;
      reason: string;
      lastTransition: string | null;
      attempting: string | null;
    } | null;
    expect(phase).not.toBeNull();
    expect(phase?.attempting).toBe('8->9');
    expect(phase?.lastTransition).toBeNull();
    // uzrok, ne bilo koji razlog pada
    expect(phase?.reason).toContain('completion');
    expect(phase?.extensions).toBe(1);
  });

  it('ista granica se proverava jednom dnevno, ma koliko puta otvorio plan', async () => {
    const before = (await get(`/athletes/${athleteId}/workouts/today?date=${TODAY}`)).json().phase;
    for (let i = 0; i < 3; i += 1) {
      await get(`/athletes/${athleteId}/workouts/today?date=${TODAY}`);
    }
    const after = (await get(`/athletes/${athleteId}/workouts/today?date=${TODAY}`)).json().phase;
    expect(after.extensions).toBe(before.extensions);
  });

  it('pogled u raniju nedelju ne resetuje brojač na granici', async () => {
    const before = (await get(`/athletes/${athleteId}/workouts/today?date=${TODAY}`)).json().phase;
    // nedelja 3 je druga granica; gledanje u nju ne sme da dira stanje nedelje 9
    await get(`/athletes/${athleteId}/workouts/today?date=${shift(-42)}`);
    const after = (await get(`/athletes/${athleteId}/workouts/today?date=${TODAY}`)).json().phase;
    expect(after.attempting).toBe('8->9');
    expect(after.extensions).toBe(before.extensions);
  });
});

describe('produžetak faze i podsetnici (dokument 08 §3, §4.3)', () => {
  it('pala provera vraća plan na poslednju nedelju faze, a kalendar ide dalje', async () => {
    const res = await get(`/athletes/${athleteId}/workouts/today?date=${TODAY}`);
    expect(res.statusCode).toBe(200);
    const week = res.json().week as {
      index: number;
      calendar: number;
      repeated: boolean;
      blockId: string;
      weekInBlock: number;
    };
    // kalendar je nedelja 9, ali prelaz 8→9 nije prošao, pa se trenira nedelja 8 ponovo
    expect(week.calendar).toBe(9);
    expect(week.index).toBe(8);
    expect(week.repeated).toBe(true);
    expect(week.blockId).toBe('block_2');
    expect(week.weekInBlock).toBe(1);
    // i dalje se pokušava isti prelaz, inače bi atleta video „sredina faze" bez razloga
    expect(res.json().phase.attempting).toBe('8->9');
    expect(res.json().phase.extensions).toBe(1);
  });

  it('podsetnik za fizioterapeuta stiže u svojoj nedelji, sa brojevima iz sale', async () => {
    // danas je plan nedelja 8; nedelja 9 plana pada u sledeću kalendarsku nedelju
    const today = await get(`/athletes/${athleteId}/workouts/today?date=${TODAY}`);
    expect(today.json().reminders).toEqual([]);

    const next = await get(`/athletes/${athleteId}/workouts/today?date=${shift(7)}`);
    expect(next.json().week.index).toBe(9);
    const reminders = next.json().reminders as {
      gateId: string;
      messageId: string;
      text: string;
    }[];
    expect(reminders).toHaveLength(1);
    expect(reminders[0]?.gateId).toBe('jumping');
    expect(reminders[0]?.messageId).toBe('gate_jump_physio');
    expect(reminders[0]?.text).toContain('fizioterapeuta');
    // ono što je izmereno u sali ide uz podsetnik, da atleta ima šta da ponese na pregled
    expect(reminders[0]?.text).toContain('lsiQuad: 0.94');
  });

  it('ponovljena nedelja se trenira sa istim parametrima: bez planiranog skoka', async () => {
    const today = await get(`/athletes/${athleteId}/workouts/today?date=${TODAY}`);
    const workoutId = today.json().workout.id as string;
    const started = await post(`/workouts/${workoutId}/start`, {});
    expect(started.statusCode).toBe(200);
    const sets = (started.json().sets as SetRow[]).filter((s) => s.exerciseId === 'bench_press');
    expect(sets.length).toBeGreaterThan(0);
    for (const set of sets) {
      const res = await put(`/workouts/${workoutId}/sets/${set.id}`, {
        actualReps: set.plannedReps,
        actualKg: set.plannedKg,
        rpe: 7,
        completed: true,
      });
      expect(res.statusCode).toBe(200);
    }
    const finished = await post(`/workouts/${workoutId}/finish`, {});
    expect(finished.statusCode).toBe(200);
    const bench = (
      finished.json().decisions as {
        exerciseId: string;
        action: string;
        nextKg?: number;
        reason: string;
      }[]
    ).find((d) => d.exerciseId === 'bench_press');
    // sve serije u ciljnom RPE: da nedelja nije ponovljena, plan bi ovde nosio +2,5 kg
    expect(bench?.action).toBe('HOLD');
    expect(bench?.nextKg).toBe(sets[0]?.plannedKg);
    // razlog mora biti baš izostanak skoka, a ne RPE iznad cilja ili nešto treće
    expect(bench?.reason).toContain('Bez programiranog skoka');
  });
});
