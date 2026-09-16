import { describe, expect, it } from 'vitest';
import {
  decideStage,
  INTERVAL_STAGES,
  intervalMinutes,
  intervalsToday,
  planIntervals,
} from './intervals.js';

/** Referentni atleta: HRmax 185, subotnja sesija 45 min, nedelja 165 min (dokument 08 §7.3). */
const base = {
  hrMax: 185,
  sessionMinutes: 45,
  weeklyAerobicMinutes: 165,
  maxSharePct: 20,
} as const;

describe('intervalni protokol (dokument 08 §4.2)', () => {
  it('SHORT je 6 × 1 min sa 2 min oporavka, LONG 4 × 4 sa 3 min', () => {
    expect(intervalMinutes(INTERVAL_STAGES.SHORT, 6)).toBe(18);
    expect(intervalMinutes(INTERVAL_STAGES.LONG, 4)).toBe(28);
  });

  it('puls rada se računa iz HRmax, ne iz Zone 2 prozora', () => {
    const short = planIntervals({ ...base, stage: 'SHORT' });
    // ≥ 90% HRmax: 0,90 × 185 = 166,5 → 167
    expect(short?.workHr).toEqual([167, 185]);
    const long = planIntervals({ ...base, stage: 'LONG' });
    expect(long?.workHr).toEqual([167, 176]);
    // dugi intervali imaju i ciljani oporavak (~70%), kratki se oporavljaju lagano bez broja
    expect(long?.recoverHr).toBeDefined();
    expect(short?.recoverHr).toBeUndefined();
  });

  it('ostatak sesije ostaje Zone 2', () => {
    const short = planIntervals({ ...base, stage: 'SHORT' });
    expect(short?.minutes).toBe(18);
    expect(short?.easyMinutes).toBe(27);
    expect((short?.minutes ?? 0) + (short?.easyMinutes ?? 0)).toBe(base.sessionMinutes);
  });

  it('udeo od 20% skraćuje serije u lakoj nedelji, umesto da hard deo naraste', () => {
    // 100 min nedeljno → 20 min za intervale; 4 × 4 + 3 = 28 ne staje, 2 serije staju
    const long = planIntervals({ ...base, stage: 'LONG', weeklyAerobicMinutes: 100 });
    expect(long?.reps).toBe(2);
    expect(long?.minutes).toBe(14);
    expect(long?.reason).toContain('20%');
  });

  it('kad ni dve serije ne staju, nema intervalne sesije', () => {
    // 60 min nedeljno → 12 min; jedna serija dugih intervala (7 min) je sve što staje
    expect(planIntervals({ ...base, stage: 'LONG', weeklyAerobicMinutes: 60 })).toBeNull();
  });

  it('kratka sesija ograničava blok isto kao i nedelja', () => {
    const short = planIntervals({ ...base, stage: 'SHORT', sessionMinutes: 12 });
    expect(short?.reps).toBe(4);
    expect(short?.easyMinutes).toBe(0);
  });
});

describe('kad se intervali zamenjuju Zone 2 blokom (dokument 08 §4.2)', () => {
  it('check-in ispod 18 pomera intervale', () => {
    expect(intervalsToday({ checkInScore: 17, painJoints: [], kneeRedFlag: false }).ok).toBe(false);
    expect(intervalsToday({ checkInScore: 18, painJoints: [], kneeRedFlag: false }).ok).toBe(true);
  });

  it('nepostojeći check-in nije nizak check-in', () => {
    // sesija još nije počela: nema šta da se pročita, i to nije razlog da se plan menja
    expect(intervalsToday({ painJoints: [], kneeRedFlag: false }).ok).toBe(true);
  });

  it('bol u donjem delu i crvena zastavica na kolenu sklanjaju intervale', () => {
    expect(intervalsToday({ painJoints: ['knee'], kneeRedFlag: false }).ok).toBe(false);
    expect(intervalsToday({ painJoints: ['hip'], kneeRedFlag: false }).ok).toBe(false);
    expect(intervalsToday({ painJoints: ['low_back'], kneeRedFlag: false }).ok).toBe(false);
    expect(intervalsToday({ painJoints: [], kneeRedFlag: true }).ok).toBe(false);
    // rame ne dira vožnju bicikla
    expect(intervalsToday({ painJoints: ['shoulder'], kneeRedFlag: false }).ok).toBe(true);
  });

  it('razlog imenuje uzrok, da atleta zna zašto je subota drugačija', () => {
    expect(intervalsToday({ painJoints: ['knee'], kneeRedFlag: false }).reason).toContain('knee');
    expect(
      intervalsToday({ checkInScore: 12, painJoints: [], kneeRedFlag: false }).reason,
    ).toContain('12');
  });
});

describe('SHORT → LONG na kraju nedelje 10 (dokument 08 §4.2)', () => {
  const two = [
    { completed: true, rpe: 8 },
    { completed: true, rpe: 7 },
  ];

  it('obe sesije završene na RPE ≤ 8 prelaze na duge intervale', () => {
    expect(decideStage({ stage: 'SHORT', sessions: two, planned: 2, kneeFlag: false }).stage).toBe(
      'LONG',
    );
  });

  it('propuštena sesija ostavlja kratke intervale', () => {
    const one = [
      { completed: true, rpe: 7 },
      { completed: false, rpe: null },
    ];
    const result = decideStage({ stage: 'SHORT', sessions: one, planned: 2, kneeFlag: false });
    expect(result.stage).toBe('SHORT');
    expect(result.reason).toContain('1 od 2');
  });

  it('sesija iznad RPE 8 ostavlja kratke intervale', () => {
    const hard = [
      { completed: true, rpe: 9 },
      { completed: true, rpe: 7 },
    ];
    expect(decideStage({ stage: 'SHORT', sessions: hard, planned: 2, kneeFlag: false }).stage).toBe(
      'SHORT',
    );
  });

  it('sesija bez upisanog RPE nije dokaz da je bila laka', () => {
    const unknown = [
      { completed: true, rpe: null },
      { completed: true, rpe: 7 },
    ];
    const result = decideStage({ stage: 'SHORT', sessions: unknown, planned: 2, kneeFlag: false });
    expect(result.stage).toBe('SHORT');
    expect(result.reason).toContain('RPE');
  });

  it('flag na kolenu zaustavlja prelazak ma kakve sesije bile', () => {
    expect(decideStage({ stage: 'SHORT', sessions: two, planned: 2, kneeFlag: true }).stage).toBe(
      'SHORT',
    );
  });

  it('jednom prešao na duge, ne vraća se sam', () => {
    // vraćanje na kratke je odluka deloada ili bola, ne ovog pravila
    expect(decideStage({ stage: 'LONG', sessions: [], planned: 2, kneeFlag: false }).stage).toBe(
      'LONG',
    );
  });
});
