import { describe, expect, it } from 'vitest';
import { aerobicWeek, distribute } from './rule-d.js';

/** Referentni atlet: Zone 2 prozor 110–129 bpm (dokument 05 §8). */
const zone = { hrFloor: 110, hrCeiling: 129 };
const clean = (minutes: number) => ({ minutes, avgHr: 120, rpe: 3.5 });

describe('aerobicWeek — nedeljna aerobna odluka (dokument 06 §7)', () => {
  it('cap od 15% spušta skok plana, primer iz dokumenta', () => {
    // nedelja 1: 3 × 30 min, sve završeno, u zoni, RPE 3–4; plan za nedelju 2 traži 3 × 40
    const d = aerobicWeek(zone, {
      sessions: [clean(30), clean(30), clean(30)],
      plannedSessions: 3,
      previousMinutes: { A: 30, Z: 30, C: 30 },
      nextMinutes: { A: 40, Z: 40, C: 40 },
    });
    expect(d.action).toBe('INCREASE');
    // 90 × 1,15 = 103,5 → 105 ukupno → 35 po sesiji
    expect(d.nextZone2Minutes).toEqual({ A: 35, Z: 35, C: 35 });
    expect(d.reason).toContain('15');
  });

  it('kad plan traži manje od cap-a, plan prolazi nedirnut', () => {
    const d = aerobicWeek(zone, {
      sessions: [clean(35), clean(35), clean(35)],
      plannedSessions: 3,
      previousMinutes: { A: 35, Z: 35, C: 35 },
      nextMinutes: { A: 40, Z: 40, C: 40 },
    });
    expect(d.action).toBe('INCREASE');
    expect(d.nextZone2Minutes).toEqual({ A: 40, Z: 40, C: 40 });
  });

  it('čuva odnos sesija kad mora da spusti ukupno', () => {
    // plan nedelje 5 dodaje šetnju: 15 + 50 + 30 + 30 = 125 posle 90
    const d = aerobicWeek(zone, {
      sessions: [clean(15), clean(45), clean(30)],
      plannedSessions: 3,
      previousMinutes: { A: 15, Z: 45, C: 30 },
      nextMinutes: { A: 15, Z: 50, C: 30, W: 30 },
    });
    expect(d.action).toBe('INCREASE');
    const next = d.nextZone2Minutes as Record<string, number>;
    expect(Object.values(next).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(105);
    expect(next.Z).toBeGreaterThan(next.A as number);
  });

  it('plafon po sesiji ne pušta duže od 60 min', () => {
    const d = aerobicWeek(zone, {
      sessions: [clean(60), clean(60)],
      plannedSessions: 2,
      previousMinutes: { Z: 60, C: 60 },
      nextMinutes: { Z: 75, C: 60 },
    });
    expect((d.nextZone2Minutes as Record<string, number>).Z).toBe(60);
  });

  it('manje od dve trećine odrađenih sesija drži dozu', () => {
    const d = aerobicWeek(zone, {
      sessions: [clean(30)],
      plannedSessions: 3,
      previousMinutes: { A: 30, Z: 30, C: 30 },
      nextMinutes: { A: 40, Z: 40, C: 40 },
    });
    expect(d.action).toBe('HOLD');
    expect(d.nextZone2Minutes).toEqual({ A: 30, Z: 30, C: 30 });
    expect(d.reason).toContain('1 od 3');
  });

  it('RPE iznad granice drži dozu i traži da se uspori', () => {
    const d = aerobicWeek(zone, {
      sessions: [
        { minutes: 30, avgHr: 120, rpe: 6 },
        { minutes: 30, avgHr: 120, rpe: 6 },
        { minutes: 30, avgHr: 120, rpe: 5 },
      ],
      plannedSessions: 3,
      previousMinutes: { A: 30, Z: 30, C: 30 },
      nextMinutes: { A: 40, Z: 40, C: 40 },
    });
    expect(d.action).toBe('HOLD');
    expect(d.reason).toContain('test');
  });

  it('bez ijednog pulsa ne diže dozu i kaže zašto', () => {
    const d = aerobicWeek(zone, {
      sessions: [
        { minutes: 30, rpe: 3 },
        { minutes: 30, rpe: 3 },
        { minutes: 30, rpe: 3 },
      ],
      plannedSessions: 3,
      previousMinutes: { A: 30, Z: 30, C: 30 },
      nextMinutes: { A: 40, Z: 40, C: 40 },
    });
    expect(d.action).toBe('HOLD');
    expect(d.inZonePct).toBeNull();
    expect(d.reason).toContain('puls');
  });

  it('malo vremena u zoni traži niži intenzitet', () => {
    const d = aerobicWeek(zone, {
      sessions: [
        { minutes: 30, avgHr: 145, rpe: 4 },
        { minutes: 30, avgHr: 150, rpe: 4 },
        { minutes: 30, avgHr: 120, rpe: 3 },
      ],
      plannedSessions: 3,
      previousMinutes: { A: 30, Z: 30, C: 30 },
      nextMinutes: { A: 40, Z: 40, C: 40 },
    });
    expect(d.action).toBe('HOLD');
    expect(d.inZonePct).toBeCloseTo(0.33, 2);
    expect(d.reason).toContain('Spusti intenzitet');
  });

  it('između 60% i 80% u zoni čeka nedelju dana, bez saveta da usporava', () => {
    const d = aerobicWeek(zone, {
      sessions: [
        { minutes: 30, avgHr: 120, rpe: 3 },
        { minutes: 30, avgHr: 120, rpe: 3 },
        { minutes: 30, avgHr: 140, rpe: 4 },
      ],
      plannedSessions: 3,
      previousMinutes: { A: 30, Z: 30, C: 30 },
      nextMinutes: { A: 40, Z: 40, C: 40 },
    });
    expect(d.action).toBe('HOLD');
    expect(d.inZonePct).toBeCloseTo(0.67, 2);
    expect(d.reason).toContain('80');
  });

  it('minuti u zoni sa sata imaju prednost nad prosečnim pulsom', () => {
    const d = aerobicWeek(zone, {
      sessions: [
        { minutes: 40, avgHr: 135, minutesInZone: 36, rpe: 3 },
        { minutes: 40, avgHr: 135, minutesInZone: 34, rpe: 3 },
        { minutes: 40, avgHr: 135, minutesInZone: 34, rpe: 3 },
      ],
      plannedSessions: 3,
      previousMinutes: { A: 40, Z: 40, C: 40 },
      nextMinutes: { A: 45, Z: 45, C: 45 },
    });
    expect(d.action).toBe('INCREASE');
    expect(d.inZonePct).toBeCloseTo(0.87, 2);
  });

  it('nijedna sesija znači da doza ostaje', () => {
    const d = aerobicWeek(zone, {
      sessions: [],
      plannedSessions: 3,
      previousMinutes: { A: 30, Z: 30, C: 30 },
      nextMinutes: { A: 40, Z: 40, C: 40 },
    });
    expect(d.action).toBe('HOLD');
    expect(d.completed).toBe(0);
    expect(d.nextZone2Minutes).toEqual({ A: 30, Z: 30, C: 30 });
  });

  it('računa EF iz vati po otkucaju i preskače sesije sa flagom', () => {
    const d = aerobicWeek(zone, {
      sessions: [
        { minutes: 30, avgHr: 120, avgWatts: 144, rpe: 3 },
        { minutes: 30, avgHr: 125, avgWatts: 150, rpe: 3 },
        { minutes: 30, avgHr: 135, avgWatts: 100, rpe: 4, flagged: true },
      ],
      plannedSessions: 3,
      previousMinutes: { A: 30, Z: 30, C: 30 },
      nextMinutes: { A: 30, Z: 30, C: 30 },
    });
    expect(d.ef).toBeCloseTo(1.2, 2);
  });

  it('plan koji ne raste ne pravi lažni napredak', () => {
    const d = aerobicWeek(zone, {
      sessions: [clean(30), clean(30), clean(30)],
      plannedSessions: 3,
      previousMinutes: { A: 30, Z: 30, C: 30 },
      nextMinutes: { A: 30, Z: 30, C: 30 },
    });
    expect(d.action).toBe('HOLD');
    expect(d.reason).toContain('plan ne traži više');
  });

  it('raspodela bez planiranih minuta vraća prazno', () => {
    expect(distribute(100, {}, 60)).toEqual({});
  });
});

describe('distribute — raspodela nedeljnog zbira po sesijama', () => {
  it('pogađa zbir tačno umesto da drifta po sesiji', () => {
    const out = distribute(70, { A: 15, Z: 40, C: 25 }, 60);
    expect(Object.values(out).reduce((a, b) => a + b, 0)).toBe(70);
    expect(out).toEqual({ A: 15, Z: 35, C: 20 });
  });

  it('primer plana za nedelju 5 ostaje u cap-u i čuva odnos', () => {
    const out = distribute(105, { A: 15, Z: 50, C: 30, W: 30 }, 60);
    expect(Object.values(out).reduce((a, b) => a + b, 0)).toBe(105);
    expect(out.Z).toBeGreaterThan(out.A as number);
  });

  it('ne ide ispod pet minuta po sesiji', () => {
    const out = distribute(20, { A: 10, Z: 60, C: 30 }, 60);
    expect(Math.min(...Object.values(out))).toBe(5);
  });

  it('kad zbir nije manji od plana, plan prolazi nedirnut uz plafon', () => {
    expect(distribute(200, { Z: 75, C: 40 }, 60)).toEqual({ Z: 60, C: 40 });
  });
});
