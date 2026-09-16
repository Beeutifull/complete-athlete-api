import { join } from 'node:path';
import { checkSeed } from '@complete-athlete/seed';
import { readSeedDir } from '@complete-athlete/seed/fs';
import { describe, expect, it } from 'vitest';
import {
  type Criterion,
  checkPhaseTransition,
  evaluateCriterion,
  evaluateGates,
  type GateReminderSpec,
  type GateSpec,
  gateReminders,
  gateValues,
  isRepeatedWeek,
  type MetricInput,
  planWeekAt,
  readMetric,
  repeatedWeeks,
} from './gates.js';

const seed = checkSeed(readSeedDir(join(import.meta.dirname, '..', '..', '..', 'seed'))).seed;
if (!seed) throw new Error('seed invalid');
const template = seed.programs[0];
if (!template) throw new Error('no program');
const gateOf = (id: string): GateSpec => {
  const gate = template.gates.find((g) => g.id === id);
  if (!gate) throw new Error(`gate ${id} missing from the seed`);
  return gate as GateSpec;
};

const base: MetricInput = {
  today: '2026-11-09',
  weekIndex: 9,
  strengthSessions: [],
  checkIns: [],
  flagsAtPhaseStart: [],
  flagsNow: [],
  painFlags: [],
  redFlags: [],
  zone2: [],
  driftTests: [],
  holds: [],
};

/** Zone 2 sessions totalling `minutes` in each of the last two weeks. */
const zone2Weeks = (thisWeek: number, lastWeek: number) => [
  { date: '2026-11-06', minutes: thisWeek },
  { date: '2026-10-30', minutes: lastWeek },
];

describe('registar metrika (dokument 15 §9.4)', () => {
  it('neizmerena metrika vraća null, ne nulu', () => {
    // razlika je suštinska: simetrija koju niko nije merio nije simetrija nula
    expect(readMetric({ metric: 'lsiQuad' }, base)).toBeNull();
    expect(readMetric({ metric: 'lsiQuad' }, { ...base, clinical: { lsiQuad: 0 } })).toBe(0);
  });

  it('completion je udeo završenih sesija snage, null kad ih nema planiranih', () => {
    expect(readMetric({ metric: 'completion' }, base)).toBeNull();
    const sessions = [
      { date: '2026-11-02', status: 'COMPLETED' },
      { date: '2026-11-04', status: 'COMPLETED' },
      { date: '2026-11-06', status: 'ABANDONED' },
      { date: '2026-11-07', status: 'COMPLETED' },
      { date: '2026-11-08', status: 'COMPLETED' },
    ];
    expect(readMetric({ metric: 'completion' }, { ...base, strengthSessions: sessions })).toBe(0.8);
  });

  it('checkin7dAvg gleda samo poslednjih sedam dana', () => {
    const checkIns = [
      { date: '2026-11-09', score: 20 },
      { date: '2026-11-08', score: 18 },
      { date: '2026-11-01', score: 4 }, // van prozora
    ];
    expect(readMetric({ metric: 'checkin7dAvg' }, { ...base, checkIns })).toBe(19);
  });

  it('newLimitedFlags broji samo ono što se pojavilo posle početka faze', () => {
    const input = {
      ...base,
      flagsAtPhaseStart: ['ankle_l', 'deep_squat'],
      flagsNow: ['ankle_l', 'deep_squat', 'shoulder'],
    };
    expect(readMetric({ metric: 'newLimitedFlags' }, input)).toBe(1);
    // flag koji je nestao ne pravi negativan broj
    expect(readMetric({ metric: 'newLimitedFlags' }, { ...input, flagsNow: ['ankle_l'] })).toBe(0);
  });

  it('painFlag sluša samo zglobove koje kriterijum imenuje', () => {
    const input = {
      ...base,
      painFlags: [
        { joint: 'knee_l', status: 'ACTIVE' },
        { joint: 'shoulder_r', status: 'PENDING' },
      ],
    };
    expect(readMetric({ metric: 'painFlag', joint: ['shoulder', 'elbow'] }, input)).toBe(1);
    expect(readMetric({ metric: 'painFlag', joint: ['hip'] }, input)).toBe(0);
    // painFlagsActive broji sve zglobove kojima oznaka stoji, uključujući tek prijavljene
    expect(readMetric({ metric: 'painFlagsActive' }, input)).toBe(2);
  });

  it('deadHangSeconds traži da vrednost izdrži u traženom broju sesija', () => {
    const holds = [
      { exerciseId: 'dead_hang', date: '2026-11-01', seconds: 35 },
      { exerciseId: 'dead_hang', date: '2026-11-05', seconds: 31 },
      { exerciseId: 'dead_hang', date: '2026-11-08', seconds: 22 },
    ];
    // druga najbolja je 31: dve sesije preko 30 postoje
    expect(readMetric({ metric: 'deadHangSeconds', sessions: 2 }, { ...base, holds })).toBe(31);
    // tri sesije preko 30 ne postoje
    expect(readMetric({ metric: 'deadHangSeconds', sessions: 3 }, { ...base, holds })).toBe(22);
    // manje sesija nego što se traži znači da se ne zna
    expect(readMetric({ metric: 'deadHangSeconds', sessions: 4 }, { ...base, holds })).toBeNull();
  });

  it('zone2MinutesLast2Weeks uzima slabiju nedelju, ne prosek', () => {
    // jedna velika nedelja ne sme da provuče praznu kroz gate
    const input = { ...base, zone2: zone2Weeks(220, 80) };
    expect(readMetric({ metric: 'zone2MinutesLast2Weeks' }, input)).toBe(80);
    expect(
      readMetric({ metric: 'zone2MinutesLast2Weeks' }, { ...base, zone2: zone2Weeks(160, 155) }),
    ).toBe(155);
    // nedelja bez ijedne sesije je nula minuta, a ne nepoznata veličina
    expect(readMetric({ metric: 'zone2MinutesLast2Weeks' }, base)).toBe(0);
  });

  it('hrDriftPct uzima najskoriji test koji je dovoljno dugačak', () => {
    const driftTests = [
      { date: '2026-11-08', pct: 3.2, minutes: 20 },
      { date: '2026-11-01', pct: 4.4, minutes: 45 },
    ];
    // test od 20 minuta ne zadovoljava uslov „45+ min" (dokument 08 §4.2)
    expect(readMetric({ metric: 'hrDriftPct', minMinutes: 45 }, { ...base, driftTests })).toBe(4.4);
    expect(
      readMetric({ metric: 'hrDriftPct', minMinutes: 60 }, { ...base, driftTests }),
    ).toBeNull();
  });

  it('clinicianClearance traži ime saglasnosti i vraća null dok nije upisana', () => {
    expect(readMetric({ metric: 'clinicianClearance', field: 'jumping' }, base)).toBeNull();
    const input = { ...base, clearances: ['jumping'] };
    expect(readMetric({ metric: 'clinicianClearance', field: 'jumping' }, input)).toBe(true);
    expect(readMetric({ metric: 'clinicianClearance' }, input)).toBeNull();
    // merenje istog imena nije saglasnost
    expect(
      readMetric(
        { metric: 'clinicianClearance', field: 'jumping' },
        { ...base, clinical: { jumping: true } },
      ),
    ).toBeNull();
  });
});

describe('poređenje kriterijuma', () => {
  const cmp = (c: Criterion, input: MetricInput) => evaluateCriterion(c, input).ok;

  it('poštuje svaki operator na granici', () => {
    const input = { ...base, weekIndex: 8 };
    expect(cmp({ metric: 'weekIndex', op: '>=', value: 8 }, input)).toBe(true);
    expect(cmp({ metric: 'weekIndex', op: '>', value: 8 }, input)).toBe(false);
    expect(cmp({ metric: 'weekIndex', op: '<=', value: 8 }, input)).toBe(true);
    expect(cmp({ metric: 'weekIndex', op: '<', value: 8 }, input)).toBe(false);
    expect(cmp({ metric: 'weekIndex', op: '==', value: 8 }, input)).toBe(true);
    expect(cmp({ metric: 'weekIndex', op: '!=', value: 8 }, input)).toBe(false);
  });

  it('neizmerena metrika nije ni tačno ni netačno', () => {
    expect(cmp({ metric: 'lsiQuad', op: '>=', value: 0.9 }, base)).toBeNull();
  });

  it('poredi i logičke i tekstualne vrednosti', () => {
    const input = { ...base, clinical: { effusion: false, singleLegSquatControl: 'PASS' } };
    expect(cmp({ metric: 'effusion', op: '==', value: false }, input)).toBe(true);
    expect(cmp({ metric: 'singleLegSquatControl', op: '==', value: 'PASS' }, input)).toBe(true);
    expect(cmp({ metric: 'singleLegSquatControl', op: '!=', value: 'PASS' }, input)).toBe(false);
  });
});

describe('gate za VO2max intervale (dokument 08 §4.2)', () => {
  const gate = gateOf('vo2_intervals');
  const ready: MetricInput = {
    ...base,
    weekIndex: 9,
    zone2: zone2Weeks(165, 155),
    driftTests: [{ date: '2026-11-08', pct: 4.2, minutes: 45 }],
  };

  it('otvara se tačno kad sva tri uslova stoje', () => {
    const [result] = evaluateGates([gate], ready);
    expect(result?.open).toBe(true);
    expect(result?.failed).toEqual([]);
    expect(result?.unmeasured).toEqual([]);
  });

  it('pada kad bilo koji od tri padne', () => {
    const lowMinutes = evaluateGates([gate], { ...ready, zone2: zone2Weeks(165, 140) })[0];
    expect(lowMinutes?.open).toBe(false);
    expect(lowMinutes?.failed.map((f) => f.metric)).toEqual(['zone2MinutesLast2Weeks']);

    const highDrift = evaluateGates([gate], {
      ...ready,
      driftTests: [{ date: '2026-11-08', pct: 5.4, minutes: 45 }],
    })[0];
    expect(highDrift?.open).toBe(false);
    expect(highDrift?.failed.map((f) => f.metric)).toEqual(['hrDriftPct']);

    const earlyWeek = evaluateGates([gate], { ...ready, weekIndex: 7 })[0];
    expect(earlyWeek?.open).toBe(false);
  });

  it('kratak drift test ne zadovoljava uslov, i to se kaže kao neizmereno', () => {
    const shortTest = evaluateGates([gate], {
      ...ready,
      driftTests: [{ date: '2026-11-08', pct: 2, minutes: 20 }],
    })[0];
    expect(shortTest?.open).toBe(false);
    expect(shortTest?.unmeasured.map((r) => r.metric)).toEqual(['hrDriftPct']);
    expect(shortTest?.reason).toContain('nije izmereno');
  });

  it('pre najranije nedelje je zatvoren i kad su svi uslovi ispunjeni', () => {
    const [result] = evaluateGates([gate], { ...ready, weekIndex: 8 });
    expect(result?.open).toBe(false);
    expect(result?.reason).toContain('nedelji 9');
  });
});

describe('gate za skok ostaje zatvoren bez kliničke potvrde (dokument 08 §4.3)', () => {
  const gate = gateOf('jumping');

  it('šest uslova, od kojih se pet meri u sali a jedan ne', () => {
    const [result] = evaluateGates([gate], { ...base, weekIndex: 9 });
    expect(result?.open).toBe(false);
    // ništa od toga nije izmereno, pa gate ne zna da odgovori sa „ne", nego sa „ne znam"
    expect(result?.unmeasured).toHaveLength(6);
    expect(result?.reason).toContain('nije izmereno');
  });

  it('i sa svim merenjima iz sale ostaje zatvoren dok saglasnost nije upisana', () => {
    const measured = {
      ...base,
      weekIndex: 9,
      clinical: {
        lsiQuad: 0.94,
        lsiHamstring: 0.92,
        bilateralLandingPainFree: true,
        kosAdls: 88,
        grs: 70,
      },
    };
    const [result] = evaluateGates([gate], measured);
    expect(result?.open).toBe(false);
    expect(result?.unmeasured.map((r) => r.metric)).toEqual(['clinicianClearance']);

    const cleared = evaluateGates([gate], { ...measured, clearances: ['jumping'] })[0];
    expect(cleared?.open).toBe(true);
  });
});

describe('prelazak faze (dokument 08 §3)', () => {
  const healthy: MetricInput = {
    ...base,
    strengthSessions: Array.from({ length: 10 }, (_, i) => ({
      date: `2026-11-0${(i % 9) + 1}`,
      status: i < 9 ? 'COMPLETED' : 'ABANDONED',
    })),
    checkIns: [
      { date: '2026-11-09', score: 18 },
      { date: '2026-11-08', score: 17 },
      { date: '2026-11-07', score: 16 },
    ],
  };

  it('sva četiri uslova ispunjena znače prelazak', () => {
    const result = checkPhaseTransition(healthy);
    expect(result.ok).toBe(true);
    expect(result.action).toBe('ADVANCE');
  });

  it('completion ispod 80% zaustavlja fazu', () => {
    const result = checkPhaseTransition({
      ...healthy,
      strengthSessions: healthy.strengthSessions.map((s, i) => ({
        ...s,
        status: i < 7 ? 'COMPLETED' : 'ABANDONED',
      })),
    });
    expect(result.action).toBe('EXTEND');
    expect(result.failed[0]).toContain('completion');
  });

  it('jedan slab dan je dozvoljen, dva nisu', () => {
    const one = checkPhaseTransition({
      ...healthy,
      checkIns: [
        { date: '2026-11-09', score: 20 },
        { date: '2026-11-08', score: 20 },
        { date: '2026-11-07', score: 11 },
      ],
    });
    expect(one.ok).toBe(true);

    const two = checkPhaseTransition({
      ...healthy,
      checkIns: [
        { date: '2026-11-09', score: 22 },
        { date: '2026-11-08', score: 11 },
        { date: '2026-11-07', score: 12 },
      ],
    });
    expect(two.ok).toBe(false);
    expect(two.failed.join(' ')).toContain('≤ 12');
  });

  it('nov flag i aktivan bol svaki za sebe zaustavljaju fazu', () => {
    const flagged = checkPhaseTransition({
      ...healthy,
      flagsAtPhaseStart: ['ankle_l'],
      flagsNow: ['ankle_l', 'shoulder'],
    });
    expect(flagged.failed.join(' ')).toContain('shoulder');

    const painful = checkPhaseTransition({
      ...healthy,
      painFlags: [{ joint: 'knee_l', status: 'ACTIVE' }],
    });
    expect(painful.failed.join(' ')).toContain('knee_l');
  });

  it('crvena zastavica zaustavlja fazu i četrnaest dana posle dizanja', () => {
    const recent = checkPhaseTransition({
      ...healthy,
      redFlags: [{ joint: 'knee_l', setAt: '2026-11-01', status: 'CLEARED' }],
    });
    expect(recent.ok).toBe(false);

    const old = checkPhaseTransition({
      ...healthy,
      redFlags: [{ joint: 'knee_l', setAt: '2026-10-20', status: 'CLEARED' }],
    });
    expect(old.ok).toBe(true);
  });

  it('treći neuspeh traži ponovnu procenu, ne još jednu istu nedelju', () => {
    const failing = { ...healthy, painFlags: [{ joint: 'knee_l', status: 'ACTIVE' }] };
    expect(checkPhaseTransition(failing, 0).action).toBe('EXTEND');
    expect(checkPhaseTransition(failing, 1).action).toBe('EXTEND');
    expect(checkPhaseTransition(failing, 2).action).toBe('REASSESS');
  });
});

describe('nalazi iz recenzije: tiho propuštanje (dokument 08 §4)', () => {
  it('kriterijum bez vrednosti ne prolazi, nego se javlja kao neispravan', () => {
    // tipfeler u seedu („values" umesto „value") ne sme da otvori gate
    const result = evaluateCriterion({ metric: 'weekIndex', op: '>=' }, { ...base, weekIndex: 9 });
    expect(result.ok).toBeNull();
    expect(result.expected).toContain('bez vrednosti');
  });

  it('tekst ne može da glumi logičku vrednost', () => {
    const asText = { ...base, clinical: { bilateralLandingPainFree: 'true' } };
    expect(
      evaluateCriterion({ metric: 'bilateralLandingPainFree', op: '==', value: true }, asText).ok,
    ).toBeNull();
    const asBoolean = { ...base, clinical: { bilateralLandingPainFree: true } };
    expect(
      evaluateCriterion({ metric: 'bilateralLandingPainFree', op: '==', value: true }, asBoolean)
        .ok,
    ).toBe(true);
  });

  it('poredbeni operator nad tekstom je neispravan kriterijum, ne pad', () => {
    const input = { ...base, clinical: { singleLegSquatControl: 'PASS' } };
    expect(
      evaluateCriterion({ metric: 'singleLegSquatControl', op: '>=', value: 'PASS' }, input).ok,
    ).toBeNull();
  });

  it('saglasnost se ne može upisati kao merenje', () => {
    const asMeasure = { ...base, clinical: { jumping: true } };
    expect(
      evaluateCriterion(
        { metric: 'clinicianClearance', field: 'jumping', op: '==', value: true },
        asMeasure,
      ).ok,
    ).toBeNull();
    const asClearance = { ...base, clearances: ['jumping'] };
    expect(
      evaluateCriterion(
        { metric: 'clinicianClearance', field: 'jumping', op: '==', value: true },
        asClearance,
      ).ok,
    ).toBe(true);
  });

  it('completion se ne zaokružuje, pa 79,6% ne prolazi prag od 80%', () => {
    const sessions = Array.from({ length: 49 }, (_, i) => ({
      date: '2026-11-01',
      status: i < 39 ? 'COMPLETED' : 'ABANDONED',
    }));
    const input = { ...base, strengthSessions: sessions };
    expect(evaluateCriterion({ metric: 'completion', op: '>=', value: 0.8 }, input).ok).toBe(false);
    expect(checkPhaseTransition(input).failed.join(' ')).toContain('completion');
  });

  it('tek prijavljen bol se broji isto kao potvrđen', () => {
    const input = { ...base, painFlags: [{ joint: 'knee_l', status: 'PENDING' }] };
    expect(readMetric({ metric: 'painFlagsActive' }, input)).toBe(1);
    expect(
      checkPhaseTransition({
        ...input,
        strengthSessions: [{ date: '2026-11-01', status: 'COMPLETED' }],
        checkIns: [
          { date: '2026-11-09', score: 20 },
          { date: '2026-11-08', score: 20 },
          { date: '2026-11-07', score: 20 },
        ],
      }).ok,
    ).toBe(false);
  });

  it('crvena zastavica blokira i tačno četrnaestog dana', () => {
    const healthy = {
      ...base,
      strengthSessions: [{ date: '2026-11-01', status: 'COMPLETED' }],
      checkIns: [
        { date: '2026-11-09', score: 20 },
        { date: '2026-11-08', score: 20 },
        { date: '2026-11-07', score: 20 },
      ],
    };
    const day14 = {
      ...healthy,
      redFlags: [{ joint: 'knee_l', setAt: '2026-10-26', status: 'CLEARED' }],
    };
    expect(checkPhaseTransition(day14).ok).toBe(false);
    const day15 = {
      ...healthy,
      redFlags: [{ joint: 'knee_l', setAt: '2026-10-25', status: 'CLEARED' }],
    };
    expect(checkPhaseTransition(day15).ok).toBe(true);
  });

  it('star drift test ne otvara gate', () => {
    const fresh = { ...base, driftTests: [{ date: '2026-11-08', pct: 3, minutes: 45 }] };
    expect(readMetric({ metric: 'hrDriftPct', minMinutes: 45 }, fresh)).toBe(3);
    const stale = { ...base, driftTests: [{ date: '2026-08-01', pct: 3, minutes: 45 }] };
    expect(readMetric({ metric: 'hrDriftPct', minMinutes: 45 }, stale)).toBeNull();
  });

  it('nedelja bez Zone 2 je nula minuta, ne nepoznato', () => {
    expect(readMetric({ metric: 'zone2MinutesLast2Weeks' }, base)).toBe(0);
  });

  it('bol ili crvena zastavica zatvaraju svaki gate, ma šta kriterijumi govorili', () => {
    const ready: MetricInput = {
      ...base,
      weekIndex: 9,
      zone2: zone2Weeks(165, 155),
      driftTests: [{ date: '2026-11-08', pct: 4.2, minutes: 45 }],
    };
    expect(evaluateGates([gateOf('vo2_intervals')], ready)[0]?.open).toBe(true);

    const hurting = { ...ready, painFlags: [{ joint: 'knee_l', status: 'PENDING' }] };
    const blocked = evaluateGates([gateOf('vo2_intervals')], hurting)[0];
    expect(blocked?.open).toBe(false);
    expect(blocked?.reason).toContain('knee_l');
  });

  it('poruka kaže i šta nedostaje i šta je palo, ne jedno po jedno', () => {
    const partial: MetricInput = { ...base, weekIndex: 9, zone2: zone2Weeks(100, 90) };
    const result = evaluateGates([gateOf('vo2_intervals')], partial)[0];
    expect(result?.reason).toContain('nije izmereno');
    expect(result?.reason).toContain('nedostaje');
  });
});

describe('produžetak faze pomera plansku nedelju (dokument 08 §3)', () => {
  it('nedelja u kojoj je provera pala ponavlja prethodnu plansku nedelju', () => {
    const checks = { '2->3': { checkedOn: '2026-09-28', failedWeeks: [3] } };
    // kalendar ide dalje, plan se vraća na nedelju 2 i tek sledeće nedelje pokušava ponovo
    expect(planWeekAt(3, repeatedWeeks(checks))).toBe(2);
    expect(planWeekAt(4, repeatedWeeks(checks))).toBe(3);
    expect(planWeekAt(5, repeatedWeeks(checks))).toBe(4);
    expect(isRepeatedWeek(checks, 3)).toBe(true);
    expect(isRepeatedWeek(checks, 4)).toBe(false);
  });

  it('dva produžetka pomeraju plan za dve nedelje, ne za jednu', () => {
    const checks = { '2->3': { checkedOn: '2026-10-05', failedWeeks: [3, 4] } };
    expect(planWeekAt(4, repeatedWeeks(checks))).toBe(2);
    expect(planWeekAt(5, repeatedWeeks(checks))).toBe(3);
  });

  it('produžeci na različitim granicama se sabiraju', () => {
    const checks = {
      '2->3': { checkedOn: '2026-09-28', failedWeeks: [3] },
      '4->5': { checkedOn: '2026-10-19', failedWeeks: [6] },
    };
    expect(repeatedWeeks(checks)).toEqual(new Set([3, 6]));
    expect(planWeekAt(6, repeatedWeeks(checks))).toBe(4);
    expect(planWeekAt(9, repeatedWeeks(checks))).toBe(7);
  });

  it('buduća pala nedelja ne pomera prošlu', () => {
    // stanje se čita i za ranije datume; nedelja 5 ne sme da promeni šta je nedelja 3 trenirala
    const checks = { '4->5': { checkedOn: '2026-10-19', failedWeeks: [5] } };
    expect(planWeekAt(3, repeatedWeeks(checks))).toBe(3);
  });

  it('plan nikad ne pada ispod nedelje 1', () => {
    expect(planWeekAt(1, new Set([1, 2, 3]))).toBe(1);
  });

  it('treći pad ne ulazi u brojač: predlog je ponovna procena, ne još jedna ista nedelja', () => {
    const failing: MetricInput = {
      ...base,
      strengthSessions: [{ date: '2026-11-02', status: 'ABANDONED' }],
      checkIns: [{ date: '2026-11-08', score: 19 }],
    };
    expect(checkPhaseTransition(failing, 0).action).toBe('EXTEND');
    expect(checkPhaseTransition(failing, 1).action).toBe('EXTEND');
    expect(checkPhaseTransition(failing, 2).action).toBe('REASSESS');
  });
});

describe('podsetnici gate-ova (dokument 08 §4.3)', () => {
  const jumping = template.gates.find((g) => g.id === 'jumping') as GateReminderSpec;
  const closed = new Set<string>();

  it('zatvoren gate podseća u svojoj nedelji i ćuti ostalih', () => {
    const week9 = gateReminders([jumping], closed, { plan: 9, kind: 'TRAINING' });
    expect(week9).toHaveLength(1);
    expect(week9[0]?.messageId).toBe('gate_jump_physio');
    expect(week9[0]?.text).toContain('fizioterapeuta');
    expect(gateReminders([jumping], closed, { plan: 10, kind: 'TRAINING' })).toEqual([]);
    expect(gateReminders([jumping], closed, { plan: 8, kind: 'TRAINING' })).toEqual([]);
  });

  it('ponavlja se na sledećoj proceni, ne svake nedelje', () => {
    expect(gateReminders([jumping], closed, { plan: 13, kind: 'ASSESSMENT' })).toHaveLength(1);
    expect(gateReminders([jumping], closed, { plan: 13, kind: 'TRAINING' })).toEqual([]);
  });

  it('otvoren gate više ne podseća na ono što je čekao', () => {
    const open = new Set(['jumping']);
    expect(gateReminders([jumping], open, { plan: 9, kind: 'TRAINING' })).toEqual([]);
  });

  it('nosi izmerene brojeve, a preskače ono što niko nije izmerio', () => {
    const measured: MetricInput = {
      ...base,
      weekIndex: 9,
      clinical: { lsiQuad: 0.82, kosAdls: 78 },
    };
    const result = evaluateGates([gateOf('jumping')], measured)[0];
    if (!result) throw new Error('no gate result');
    const values = gateValues(result);
    expect(values).toContainEqual({ metric: 'lsiQuad', actual: 0.82 });
    expect(values.map((v) => v.metric)).not.toContain('grs');

    const text = gateReminders([jumping], closed, { plan: 9, kind: 'TRAINING' }, [
      { id: 'jumping', values },
    ])[0]?.text;
    expect(text).toContain('lsiQuad: 0.82');
    expect(text).toContain('kosAdls: 78');
    expect(text).not.toContain('grs');
  });

  it('nepoznata poruka ne stiže do atlete kao sirov identifikator', () => {
    const unknown: GateReminderSpec = {
      id: 'x',
      ifClosed: { remind: { week: 9, message: 'nema_ovakve_poruke' } },
    };
    expect(gateReminders([unknown], closed, { plan: 9, kind: 'TRAINING' })).toEqual([]);
  });
});

describe('ko je potvrdio kliničku saglasnost (COM-55)', () => {
  const ready: MetricInput = {
    ...base,
    weekIndex: 9,
    clinical: {
      lsiQuad: 0.94,
      lsiHamstring: 0.92,
      bilateralLandingPainFree: true,
      kosAdls: 88,
      grs: 70,
    },
    clearances: ['jumping'],
  };

  it('otvoren gate kaže da je saglasnost samopotvrda, ne nalaz stručnjaka', () => {
    const result = evaluateGates([gateOf('jumping')], {
      ...ready,
      clearanceTrail: { jumping: { at: '2026-09-16T10:00:00+02:00', source: 'SELF' } },
    })[0];
    expect(result?.open).toBe(true);
    expect(result?.reason).toContain('samopotvrda');
    expect(result?.reason).toContain('2026-09-16');
  });

  it('potvrda stručnjaka se čita drugačije', () => {
    const result = evaluateGates([gateOf('jumping')], {
      ...ready,
      clearanceTrail: { jumping: { at: '2026-09-16T10:00:00+02:00', source: 'CLINICIAN' } },
    })[0];
    expect(result?.reason).toContain('stručnjak');
    expect(result?.reason).not.toContain('samopotvrda');
  });

  it('saglasnost bez zapisa se ne prećutkuje', () => {
    const result = evaluateGates([gateOf('jumping')], ready)[0];
    expect(result?.open).toBe(true);
    expect(result?.reason).toContain('bez zapisa');
  });

  it('gate koji ne traži saglasnost ne dobija tu rečenicu', () => {
    const vo2: MetricInput = {
      ...base,
      weekIndex: 9,
      zone2: zone2Weeks(165, 155),
      driftTests: [{ date: '2026-11-08', pct: 4.2, minutes: 45 }],
    };
    const result = evaluateGates([gateOf('vo2_intervals')], vo2)[0];
    expect(result?.open).toBe(true);
    expect(result?.reason).toBe('Svi uslovi ispunjeni.');
  });

  it('zatvoren gate i dalje govori šta nedostaje, ne ko je potvrdio', () => {
    const result = evaluateGates([gateOf('jumping')], { ...ready, clearances: [] })[0];
    expect(result?.open).toBe(false);
    expect(result?.reason).toContain('clinicianClearance');
    expect(result?.reason).not.toContain('samopotvrda');
  });
});
