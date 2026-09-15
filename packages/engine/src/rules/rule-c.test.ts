import { describe, expect, it } from 'vitest';
import { ruleC } from './rule-c.js';

const hold = { currentKg: 0, step: { mode: 'none' } as const };

describe('ruleC — progresija trajanja (dokument 06 §6)', () => {
  it('podiže cilj kad su sve serije na cilju uz RPE u granici', () => {
    // dokument 06 §6, primer: dead hang 3 × 30 s, ostvareno 32 / 30 / 30 na RPE 7 → cilj 35 s
    const d = ruleC(
      { targetSeconds: 30, stepSeconds: 5, sets: 3, maxRpe: 8, maxSeconds: 60 },
      {
        ...hold,
        sets: [
          { reps: 1, seconds: 32, rpe: 7 },
          { reps: 1, seconds: 30, rpe: 7 },
          { reps: 1, seconds: 30, rpe: 7 },
        ],
      },
    );
    expect(d.action).toBe('INCREASE');
    expect(d.targetDuration).toBe(35);
  });

  it('drži cilj kad je najslabija serija iznad 70% cilja', () => {
    // isti primer, sledeća sesija: 35 / 35 / 28 na RPE 8; 28 ≥ 0,7 × 35 = 24,5 → HOLD
    const d = ruleC(
      { targetSeconds: 35, stepSeconds: 5, sets: 3, maxRpe: 8, maxSeconds: 60 },
      {
        ...hold,
        sets: [
          { reps: 1, seconds: 35, rpe: 8 },
          { reps: 1, seconds: 35, rpe: 8 },
          { reps: 1, seconds: 28, rpe: 8 },
        ],
      },
    );
    expect(d.action).toBe('HOLD');
    expect(d.targetDuration).toBe(35);
  });

  it('spušta cilj kad serija padne ispod 70% cilja', () => {
    const d = ruleC(
      { targetSeconds: 35, stepSeconds: 5, sets: 3, maxRpe: 8, maxSeconds: 60 },
      {
        ...hold,
        sets: [
          { reps: 1, seconds: 35, rpe: 8 },
          { reps: 1, seconds: 30, rpe: 9 },
          { reps: 1, seconds: 20, rpe: 9 },
        ],
      },
    );
    expect(d.action).toBe('DECREASE');
    expect(d.targetDuration).toBe(30);
  });

  it('drži cilj kad je ispunjen ali je RPE iznad granice', () => {
    const d = ruleC(
      { targetSeconds: 30, stepSeconds: 5, sets: 3, maxRpe: 8, maxSeconds: 60 },
      {
        ...hold,
        sets: [
          { reps: 1, seconds: 30, rpe: 9 },
          { reps: 1, seconds: 30, rpe: 9 },
          { reps: 1, seconds: 30, rpe: 9 },
        ],
      },
    );
    expect(d.action).toBe('HOLD');
    expect(d.targetDuration).toBe(30);
    expect(d.reason).toContain('9');
  });

  it('na plafonu bez dodatnog tega traži težu varijantu', () => {
    const d = ruleC(
      { targetSeconds: 60, stepSeconds: 5, sets: 3, maxRpe: 8, maxSeconds: 60 },
      {
        ...hold,
        sets: [
          { reps: 1, seconds: 60, rpe: 7 },
          { reps: 1, seconds: 60, rpe: 7 },
          { reps: 1, seconds: 60, rpe: 7 },
        ],
      },
    );
    expect(d.action).toBe('PROGRESS_LEVEL');
  });

  it('carry na plafonu distance dodaje težinu, distanca ostaje', () => {
    // dokument 06 §6: farmer carry 3 × 40 m sa 2 × 24 kg, sve bez spuštanja na RPE ≤ 8
    const d = ruleC(
      {
        targetMeters: 40,
        stepMeters: 10,
        sets: 3,
        maxRpe: 8,
        maxMeters: 40,
        thenStep: { mode: 'pair' },
      },
      {
        currentKg: 24,
        step: { mode: 'pair' },
        rounding: { pairKg: 4 },
        sets: [
          { reps: 1, meters: 40, rpe: 8 },
          { reps: 1, meters: 40, rpe: 8 },
          { reps: 1, meters: 40, rpe: 8 },
        ],
      },
    );
    expect(d.action).toBe('INCREASE');
    expect(d.nextKg).toBe(28);
    expect(d.targetDuration).toBe(40);
  });

  it('carry ispod plafona prvo produžava distancu', () => {
    const d = ruleC(
      { targetMeters: 30, stepMeters: 10, sets: 3, maxRpe: 8, maxMeters: 40 },
      {
        currentKg: 24,
        step: { mode: 'pair' },
        sets: [
          { reps: 1, meters: 30, rpe: 7 },
          { reps: 1, meters: 30, rpe: 7 },
          { reps: 1, meters: 30, rpe: 7 },
        ],
      },
    );
    expect(d.action).toBe('INCREASE');
    expect(d.targetDuration).toBe(40);
    expect(d.nextKg).toBeUndefined();
  });

  it('bez unetih sekundi ne odlučuje ništa', () => {
    const d = ruleC({ targetSeconds: 30, sets: 3 }, { ...hold, sets: [{ reps: 1 }] });
    expect(d.action).toBe('HOLD');
    expect(d.targetDuration).toBe(30);
  });
});
