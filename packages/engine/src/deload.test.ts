import { describe, expect, it } from 'vitest';
import {
  DELOAD_EXIT_SCORE,
  deloadDecision,
  deloadExit,
  deloadLevel3Exit,
  deloadLoad,
  deloadResting,
  deloadReturnLoad,
  deloadSets,
  deloadZone2Band,
} from './deload.js';

const barbell = { step: { mode: 'kg', kg: 5 } as const };

describe('deload nedelja (dokument 13 §4)', () => {
  it('serije: 4 → 3, 3 → 2, 2 → 1', () => {
    expect(deloadSets(4)).toBe(3);
    expect(deloadSets(3)).toBe(2);
    expect(deloadSets(2)).toBe(1);
    expect(deloadSets(1)).toBe(1);
  });

  it('nošenje gubi jednu seriju umesto da se skalira', () => {
    expect(deloadSets(3, 'CARRY')).toBe(2);
  });

  it('Zone 2 ostaje na dnu prozora, osam otkucaja iznad poda', () => {
    expect(deloadZone2Band(110)).toEqual([110, 118]);
  });

  it('današnja težina ide na 90% i zaokružuje se nadole', () => {
    // 80 × 0,90 = 72; na šipci sa korakom 2,5 to je 70, ne 72,5 nagore
    expect(deloadLoad(80, { mode: 'kg', kg: 5 })).toBe(70);
    expect(deloadLoad(60, { mode: 'kg', kg: 2.5 })).toBe(52.5);
    expect(deloadLoad(0, { mode: 'kg', kg: 5 })).toBeUndefined();
    expect(deloadLoad(50, { mode: 'none' })).toBeUndefined();
    // nikad ispod jednog koraka
    expect(deloadLoad(2, { mode: 'kg', kg: 2.5 })).toBe(2.5);
  });

  it('odluka ne nosi novu radnu težinu, samo je pominje u poruci', () => {
    const d = deloadDecision({
      rule: { type: 'rpe_based', targetRpe: [6, 7], stepKg: 5 },
      currentKg: 80,
      ...barbell,
    });
    expect(d.action).toBe('DELOAD');
    expect(d.nextKg).toBeUndefined();
    expect(d.reason).toContain('−10%');
  });

  it('pomoćna vežba zadržava težinu, a gubi seriju', () => {
    const d = deloadDecision({
      rule: { type: 'double_progression', repRange: [8, 12], sets: 3 },
      currentKg: 50,
      step: { mode: 'pin' },
    });
    expect(d.nextKg).toBeUndefined();
    expect(d.reason).toContain('težina ostaje 50');
  });

  it('skill nivo se u deloadu ne testira i ne može da padne', () => {
    const d = deloadDecision({
      rule: { type: 'skill_level', skillId: 'pull_up' },
      currentKg: 0,
      step: { mode: 'none' },
    });
    expect(d.nextKg).toBeUndefined();
    expect(d.reason).toContain('ne testira');
  });

  it('bez tega na šipci nema šta da se spusti, ni u poruci', () => {
    const d = deloadDecision({
      rule: { type: 'rpe_based', targetRpe: [6, 7], stepKg: 5 },
      currentKg: 0,
      step: { mode: 'none' },
    });
    expect(d.nextKg).toBeUndefined();
    expect(d.reason).not.toContain('0 kg');
  });
});

describe('povratak posle deloada (dokument 13 §5)', () => {
  it('uzima 95% poslednje dignute težine', () => {
    // dokument 13 §9: squat min(80 × 0,95 = 76, —) → 75 kg
    expect(deloadReturnLoad({ lastLiftedKg: 80, ...barbell })).toBe(75);
  });

  it('nikad ne prelazi ono što je plan već imao spremno', () => {
    // bench min(60 × 0,95 = 57, pending 57,5) → 57,5 nije moguće, ide 55
    expect(deloadReturnLoad({ lastLiftedKg: 60, pendingKg: 57.5, ...barbell })).toBe(55);
    // kad je pending niži od 95%, pobeđuje pending
    expect(deloadReturnLoad({ lastLiftedKg: 80, pendingKg: 70, ...barbell })).toBe(70);
  });

  it('bodyweight vežba nema šta da zaokruži', () => {
    expect(deloadReturnLoad({ lastLiftedKg: 0, step: { mode: 'none' } })).toBe(0);
  });
});

describe('izlazak iz lake nedelje (dokument 13 §4)', () => {
  it('traži sedam dana i tri check-ina iznad 18', () => {
    expect(deloadExit({ checkInScores: [16, 17, 19, 20, 21], days: 7 })).toMatchObject({
      done: true,
      escalate: false,
    });
    expect(deloadExit({ checkInScores: [16, 17, 19], days: 5 }).done).toBe(false);
    expect(deloadExit({ checkInScores: [16, 17, 17], days: 7 }).done).toBe(false);
  });

  it('deset dana bez oporavka vodi na dodatni odmor', () => {
    const exit = deloadExit({ checkInScores: [14, 15, 16], days: 10 });
    expect(exit.done).toBe(false);
    expect(exit.escalate).toBe(true);
  });

  it('prva sesija po povratku teža od cilja na dve vežbe vraća na nivo 3', () => {
    const exit = deloadExit({
      checkInScores: [19, 20, 21],
      days: 8,
      liftsInRange: [true, false, false],
    });
    expect(exit.escalate).toBe(true);
  });

  it('dve od tri vežbe u opsegu su dovoljne (dokument 13 §9)', () => {
    const exit = deloadExit({
      checkInScores: [19, 20, 21],
      days: 8,
      liftsInRange: [true, true, false],
    });
    expect(exit.done).toBe(true);
  });

  it('prag check-ina je 18', () => {
    expect(DELOAD_EXIT_SCORE).toBe(18);
  });
});

describe('nivo 3: dva do tri dana bez tegova (dokument 13 §4)', () => {
  const active = { level: 3, status: 'ACTIVE', startedOn: '2026-10-12' };

  it('odmor traje dok mu ne prođu dani, i tek onda se gleda oporavak', () => {
    expect(deloadResting(active, '2026-10-12')).toBe(true);
    expect(deloadResting(active, '2026-10-14')).toBe(true);
    expect(deloadResting(active, '2026-10-15')).toBe(false);
    // nivo 2 nije odmor: on je laka nedelja sa tegovima
    expect(deloadResting({ ...active, level: 2 }, '2026-10-13')).toBe(false);
    expect(deloadResting({ ...active, status: 'PROPOSED' }, '2026-10-13')).toBe(false);
  });

  it('povratak ide kroz laku nedelju, nikad pravo na pun plan', () => {
    const back = deloadLevel3Exit({ days: 3, checkInScores: [19, 20], newPainFlag: false });
    expect(back.toLevel2).toBe(true);
    expect(back.reason).toContain('laku nedelju');
  });

  it('dva check-ina iznad 18 su uslov, ne jedan', () => {
    expect(deloadLevel3Exit({ days: 3, checkInScores: [20], newPainFlag: false }).toLevel2).toBe(
      false,
    );
    expect(
      deloadLevel3Exit({ days: 3, checkInScores: [17, 20], newPainFlag: false }).toLevel2,
    ).toBe(false);
  });

  it('nov bol tokom odmora zadržava atletu bez tegova', () => {
    const blocked = deloadLevel3Exit({ days: 4, checkInScores: [20, 21], newPainFlag: true });
    expect(blocked.toLevel2).toBe(false);
    expect(blocked.reason).toContain('stručnjaku');
  });

  it('pre isteka dana se ne izlazi ma kako dobri bili check-ini', () => {
    expect(
      deloadLevel3Exit({ days: 1, checkInScores: [21, 22], newPainFlag: false }).toLevel2,
    ).toBe(false);
  });
});
