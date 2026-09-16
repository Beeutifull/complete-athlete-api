import { describe, expect, it } from 'vitest';
import {
  aerobicSignals,
  assessFatigue,
  type CheckInDay,
  checkInSignals,
  complianceSignals,
  type FatigueInput,
  type LiftSession,
  signalE1rmDrop,
  signalPainRising,
  signalRpeCreep,
  signalTwoDecreases,
} from './fatigue.js';

const lift = (over: Partial<LiftSession> & { date: string }): LiftSession => ({
  exerciseId: 'back_squat',
  kg: 80,
  avgRpe: 7,
  e1rm: null,
  phase: 'PROGRESSION',
  main: true,
  ...over,
});

const checkIn = (date: string, score: number, over: Partial<CheckInDay> = {}): CheckInDay => ({
  date,
  score,
  sleep: 3,
  soreness: 3,
  motivation: 3,
  pain: false,
  ...over,
});

const empty: FatigueInput = {
  today: '2026-10-17',
  lifts: [],
  checkIns: [],
  missedStrength: [],
  cardio: [],
  painDays: [],
};

describe('signali performansa (dokument 13 §2)', () => {
  it('P1: RPE raste na istoj težini kroz tri sesije', () => {
    expect(
      signalRpeCreep(
        [
          lift({ date: '2026-10-01', avgRpe: 7 }),
          lift({ date: '2026-10-08', avgRpe: 8 }),
          lift({ date: '2026-10-15', avgRpe: 8.5 }),
        ],
        '2026-10-17',
      ),
    ).toBe(true);
  });

  it('P1 se gasi kad te sesije izađu iz prozora', () => {
    const lifts = [
      lift({ date: '2026-09-01', avgRpe: 7 }),
      lift({ date: '2026-09-08', avgRpe: 8 }),
      lift({ date: '2026-09-15', avgRpe: 8.5 }),
    ];
    expect(signalRpeCreep(lifts, '2026-09-17')).toBe(true);
    // mesec dana kasnije te tri sesije ne opisuju današnji umor
    expect(signalRpeCreep(lifts, '2026-10-17')).toBe(false);
  });

  it('P1 ne pali kad je i najviši RPE ispod 7, jer je tu ocena šum', () => {
    expect(
      signalRpeCreep(
        [
          lift({ date: '2026-10-01', avgRpe: 5 }),
          lift({ date: '2026-10-08', avgRpe: 6 }),
          lift({ date: '2026-10-15', avgRpe: 6.5 }),
        ],
        '2026-10-17',
      ),
    ).toBe(false);
  });

  it('P1 ne pali kad se težina menjala', () => {
    expect(
      signalRpeCreep(
        [
          lift({ date: '2026-10-01', avgRpe: 7, kg: 75 }),
          lift({ date: '2026-10-08', avgRpe: 8, kg: 80 }),
          lift({ date: '2026-10-15', avgRpe: 9, kg: 85 }),
        ],
        '2026-10-17',
      ),
    ).toBe(false);
  });

  it('sesije pod slabim check-inom i u deloadu ne ulaze u poređenje', () => {
    expect(
      signalRpeCreep(
        [
          lift({ date: '2026-10-01', avgRpe: 7 }),
          lift({ date: '2026-10-05', avgRpe: 9, readiness: 'REDUCED' }),
          lift({ date: '2026-10-08', avgRpe: 8 }),
          lift({ date: '2026-10-11', avgRpe: 9, phase: 'DELOAD' }),
          lift({ date: '2026-10-15', avgRpe: 8.5 }),
        ],
        '2026-10-17',
      ),
    ).toBe(true);
  });

  it('P2: dve različite glavne vežbe spuštene u istoj nedelji', () => {
    const lifts = [
      lift({ date: '2026-10-12', exerciseId: 'bench_press', decision: 'DECREASE' }),
      lift({ date: '2026-10-15', exerciseId: 'overhead_press', decision: 'DECREASE' }),
    ];
    expect(signalTwoDecreases(lifts, '2026-10-17')).toBe(true);
    // ista vežba dvaput nije dva signala
    expect(
      signalTwoDecreases(
        [lifts[0] as LiftSession, { ...(lifts[0] as LiftSession), date: '2026-10-15' }],
        '2026-10-17',
      ),
    ).toBe(false);
  });

  it('P3: najbolji e1RM nedelje je 5% ispod onog od pre tri nedelje', () => {
    const lifts = [lift({ date: '2026-09-30', e1rm: 103 }), lift({ date: '2026-10-15', e1rm: 97 })];
    expect(signalE1rmDrop(lifts, '2026-10-17')).toBe(true);
    expect(
      signalE1rmDrop(
        [lifts[0] as LiftSession, lift({ date: '2026-10-15', e1rm: 101 })],
        '2026-10-17',
      ),
    ).toBe(false);
  });
});

describe('signali check-ina, izostanaka i aerobnog (dokument 13 §2)', () => {
  it('C1 traži bar tri check-ina u prozoru', () => {
    expect(
      checkInSignals([checkIn('2026-10-16', 12), checkIn('2026-10-17', 12)], '2026-10-17'),
    ).toEqual([]);
    expect(
      checkInSignals(
        [checkIn('2026-10-15', 12), checkIn('2026-10-16', 12), checkIn('2026-10-17', 12)],
        '2026-10-17',
      ),
    ).toContain('C1');
  });

  it('C2 i C3 traže tri dana slabog sna odnosno jake upale', () => {
    const days = [
      checkIn('2026-10-15', 14, { sleep: 2, soreness: 2 }),
      checkIn('2026-10-16', 14, { sleep: 2, soreness: 2 }),
      checkIn('2026-10-17', 14, { sleep: 2, soreness: 2 }),
    ];
    const signals = checkInSignals(days, '2026-10-17');
    expect(signals).toContain('C2');
    expect(signals).toContain('C3');
  });

  it('C4 traži i pad motivacije u odnosu na prethodnu nedelju', () => {
    const week = [
      checkIn('2026-10-15', 16, { motivation: 2 }),
      checkIn('2026-10-16', 16, { motivation: 2 }),
      checkIn('2026-10-17', 16, { motivation: 3 }),
    ];
    const before = [checkIn('2026-10-08', 16, { motivation: 4 })];
    expect(checkInSignals([...before, ...week], '2026-10-17')).toContain('C4');
    const flat = [checkIn('2026-10-08', 16, { motivation: 2 }), ...week];
    expect(checkInSignals(flat, '2026-10-17')).not.toContain('C4');
  });

  it('K1 i K2 broje propuštene sesije snage', () => {
    expect(complianceSignals(['2026-10-15', '2026-10-16'], '2026-10-17')).toContain('K1');
    expect(complianceSignals(['2026-10-06', '2026-10-08', '2026-10-15'], '2026-10-17')).toContain(
      'K2',
    );
  });

  it('A2: efikasnost pada ispod 95% trenda koji joj prethodi', () => {
    const cardio = [
      { date: '2026-09-22', ef: 1.16, driftPct: 3, flagged: false, modality: 'bike', minutes: 45 },
      { date: '2026-09-29', ef: 1.17, driftPct: 3, flagged: false, modality: 'bike', minutes: 45 },
      { date: '2026-10-06', ef: 1.15, driftPct: 3, flagged: false, modality: 'bike', minutes: 45 },
      {
        date: '2026-10-13',
        ef: 1.09,
        driftPct: 5.8,
        flagged: false,
        modality: 'bike',
        minutes: 45,
      },
      {
        date: '2026-10-17',
        ef: 1.08,
        driftPct: 5.2,
        flagged: false,
        modality: 'bike',
        minutes: 30,
      },
    ];
    const signals = aerobicSignals(cardio, '2026-10-17');
    expect(signals).toContain('A2');
    expect(signals).toContain('A1');
  });

  it('sesije sa flagom i kraće od 30 minuta ne ulaze u aerobne signale', () => {
    const cardio = [
      { date: '2026-10-06', ef: 1.16, driftPct: 3, flagged: false, modality: 'bike', minutes: 45 },
      { date: '2026-10-13', ef: 0.9, driftPct: 9, flagged: true, modality: 'bike', minutes: 45 },
      { date: '2026-10-17', ef: 0.9, driftPct: 9, flagged: false, modality: 'bike', minutes: 20 },
    ];
    expect(aerobicSignals(cardio, '2026-10-17')).toEqual([]);
  });

  it('B1: dani sa bolom rastu iz nedelje u nedelju', () => {
    expect(signalPainRising(['2026-10-15', '2026-10-16'], '2026-10-17')).toBe(true);
    expect(
      signalPainRising(['2026-10-08', '2026-10-09', '2026-10-15', '2026-10-16'], '2026-10-17'),
    ).toBe(false);
  });
});

describe('referentni atlet, nedelje 4–5 (dokument 13 §9)', () => {
  /** Plan kreće 2026-09-14; nedelja 4 je od 10-05, nedelja 5 od 10-12. */
  const checkIns: CheckInDay[] = [
    checkIn('2026-10-05', 17),
    checkIn('2026-10-08', 15, { sleep: 2 }),
    checkIn('2026-10-09', 14, { sleep: 2, soreness: 2 }),
    checkIn('2026-10-10', 13, { sleep: 2 }),
    checkIn('2026-10-12', 15),
    checkIn('2026-10-13', 13, { sleep: 2, soreness: 2 }),
    checkIn('2026-10-15', 13, { motivation: 2 }),
    checkIn('2026-10-17', 12),
  ];
  const lifts: LiftSession[] = [
    lift({ date: '2026-10-05', avgRpe: 7.17, decision: 'HOLD' }),
    lift({ date: '2026-10-05', exerciseId: 'bench_press', kg: 60, avgRpe: 7, decision: 'HOLD' }),
    lift({
      date: '2026-10-08',
      exerciseId: 'overhead_press',
      kg: 40,
      avgRpe: 7.83,
      decision: 'HOLD',
    }),
    lift({ date: '2026-10-12', avgRpe: 8.17, decision: 'HOLD' }),
    lift({
      date: '2026-10-12',
      exerciseId: 'bench_press',
      kg: 60,
      avgRpe: 8.25,
      decision: 'DECREASE',
    }),
    lift({
      date: '2026-10-15',
      exerciseId: 'overhead_press',
      kg: 40,
      avgRpe: 9,
      decision: 'DECREASE',
    }),
  ];
  const cardio = [
    { date: '2026-09-22', ef: 1.16, driftPct: 3, flagged: false, modality: 'bike', minutes: 45 },
    { date: '2026-09-29', ef: 1.17, driftPct: 3, flagged: false, modality: 'bike', minutes: 45 },
    { date: '2026-10-06', ef: 1.15, driftPct: 3, flagged: false, modality: 'bike', minutes: 45 },
    { date: '2026-10-13', ef: 1.09, driftPct: 5.8, flagged: false, modality: 'bike', minutes: 45 },
    { date: '2026-10-17', ef: 1.08, driftPct: 4, flagged: false, modality: 'bike', minutes: 30 },
  ];

  const at = (today: string, over: Partial<FatigueInput> = {}) =>
    assessFatigue({
      ...empty,
      today,
      checkIns: checkIns.filter((c) => c.date <= today),
      lifts: lifts.filter((l) => l.date <= today),
      cardio: cardio.filter((c) => c.date <= today),
      ...over,
    });

  it('nedelja 4, subota: samo check-in kategorija, nivo 0', () => {
    const result = at('2026-10-10', { missedStrength: ['2026-10-10'] });
    expect(result.signals).toContain('C2');
    expect(result.score).toBe(1);
    expect(result.level).toBe(0);
  });

  it('nedelja 5, četvrtak: dve glavne vežbe spuštene → nivo 1', () => {
    const result = at('2026-10-15', { missedStrength: ['2026-10-10'] });
    expect(result.signals).toContain('P2');
    expect(result.categories.PERFORMANCE).toBe(true);
    expect(result.score).toBe(3);
    expect(result.level).toBe(1);
  });

  it('nedelja 5, subota: pada i efikasnost na biciklu → nivo 2, laka nedelja', () => {
    const result = at('2026-10-17', { missedStrength: ['2026-10-10'] });
    expect(result.signals).toContain('A2');
    expect(result.score).toBe(4);
    expect(result.level).toBe(2);
    expect(result.message).toContain('laku nedelju');
  });
});

describe('nivoi i zaštitne grane (dokument 13 §3, §7)', () => {
  it('pauza zbog bolesti ne računa ništa', () => {
    const result = assessFatigue({
      ...empty,
      paused: true,
      painDays: ['2026-10-16', '2026-10-17'],
    });
    expect(result.score).toBe(0);
    expect(result.level).toBe(0);
    expect(result.message).toContain('Pauza');
  });

  it('bol uz skor 4 diže na nivo 3 i traži kliničara', () => {
    const result = assessFatigue({
      ...empty,
      painDays: ['2026-10-16', '2026-10-17'],
      missedStrength: ['2026-10-15', '2026-10-16'],
      lifts: [lift({ date: '2026-10-14' }), lift({ date: '2026-10-16' })],
      checkIns: [checkIn('2026-10-15', 12), checkIn('2026-10-16', 12), checkIn('2026-10-17', 12)],
    });
    expect(result.categories.PAIN).toBe(true);
    expect(result.score).toBeGreaterThanOrEqual(4);
    expect(result.level).toBe(3);
    expect(result.clinician).toBe(true);
  });

  it('nivo 2 koji traje deset dana prelazi u nivo 3', () => {
    const result = assessFatigue({ ...empty, daysOnLevel2: 10 });
    expect(result.level).toBe(3);
  });

  it('ponovljen umor unutar histereze ide pravo na nivo 3', () => {
    const base: FatigueInput = {
      ...empty,
      missedStrength: ['2026-10-15', '2026-10-16', '2026-10-06'],
      checkIns: [checkIn('2026-10-15', 12), checkIn('2026-10-16', 12), checkIn('2026-10-17', 12)],
      lifts: [
        lift({ date: '2026-10-12', exerciseId: 'bench_press', decision: 'DECREASE' }),
        lift({ date: '2026-10-15', exerciseId: 'overhead_press', decision: 'DECREASE' }),
        lift({ date: '2026-10-16', exerciseId: 'back_squat' }),
      ],
    };
    expect(assessFatigue(base).level).toBe(2);
    expect(assessFatigue({ ...base, daysSinceLastDeload: 5 }).level).toBe(3);
  });

  it('atleta koji je stao sa treningom i koga boli dobija predlog, uprkos tankim podacima', () => {
    const result = assessFatigue({
      ...empty,
      missedStrength: ['2026-10-15', '2026-10-16'],
      painDays: ['2026-10-16', '2026-10-17'],
    });
    expect(result.categories.COMPLIANCE).toBe(true);
    expect(result.categories.PAIN).toBe(true);
    expect(result.level).toBeGreaterThanOrEqual(2);
  });

  it('premalo podataka: čitaju se samo izostanci i bol', () => {
    const result = assessFatigue({
      ...empty,
      checkIns: [checkIn('2026-10-17', 10)],
      lifts: [lift({ date: '2026-10-17', avgRpe: 9 })],
      missedStrength: ['2026-10-15', '2026-10-16'],
    });
    expect(result.signals).toEqual(['K1']);
    expect(result.categories.CHECK_IN).toBe(false);
  });

  it('nedelja označena kao bolest ili odmor ne broji izostanke', () => {
    const result = assessFatigue({
      ...empty,
      missedStrength: ['2026-10-15', '2026-10-16'],
      excusedCompliance: true,
    });
    expect(result.signals).toEqual([]);
    expect(result.level).toBe(0);
  });
});

describe('poruka broji koliko signala je stvarno stiglo (COM-55)', () => {
  it('više lakih signala iz iste kategorije ne zove se „jedan signal"', () => {
    // check-in nosi jedan poen ma koliko signala digao, pa ovo ostaje nivo 0 sa tri signala
    const days = ['2026-10-11', '2026-10-12', '2026-10-13', '2026-10-14'];
    const result = assessFatigue({
      ...empty,
      lifts: [lift({ date: '2026-10-15' }), lift({ date: '2026-10-16' })],
      checkIns: days.map((d) => checkIn(d, 14, { sleep: 2, soreness: 2 })),
    });
    expect(result.level).toBe(0);
    expect(result.signals.length).toBeGreaterThan(1);
    expect(result.message).not.toContain('Jedan signal');
    expect(result.message).toContain(result.signals.join(', '));
  });

  it('jedan signal se i dalje zove jednim', () => {
    const result = assessFatigue({
      ...empty,
      lifts: [lift({ date: '2026-10-15' }), lift({ date: '2026-10-16' })],
      checkIns: [checkIn('2026-10-11', 14), checkIn('2026-10-12', 14), checkIn('2026-10-13', 14)],
    });
    expect(result.level).toBe(0);
    expect(result.signals).toHaveLength(1);
    expect(result.message).toContain('Jedan signal');
  });
});
