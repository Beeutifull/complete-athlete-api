import { describe, expect, it } from 'vitest';
import { retrainingStep } from './rule-f.js';

describe('Rule F, weekly step during retraining (document 06 §9)', () => {
  it('squat example: (110 − 72.5) / 10 = 3.75 → 5 kg = the default lower-body step', () => {
    const r = retrainingStep({ oldWorkingKg: 110, week2Kg: 72.5, retrainingWeeks: 11, stepKg: 5 });
    expect(r).toMatchObject({ stepKg: 5, active: true });
    expect(r.weeklyGapKg).toBeCloseTo(3.75, 2);
  });

  it('bench: old 90 × 5, week 2 at 52.5 → 3.75 → rounds to 5, above the 2.5 default', () => {
    const r = retrainingStep({ oldWorkingKg: 90, week2Kg: 52.5, retrainingWeeks: 11, stepKg: 2.5 });
    expect(r.stepKg).toBe(5);
  });

  it('a small gap never lowers the step below the default', () => {
    expect(
      retrainingStep({ oldWorkingKg: 80, week2Kg: 75, retrainingWeeks: 11, stepKg: 5 }).stepKg,
    ).toBe(5);
  });

  it('no old weight advantage (old ≤ current) → inactive, default step', () => {
    expect(
      retrainingStep({ oldWorkingKg: 70, week2Kg: 72.5, retrainingWeeks: 11, stepKg: 5 }),
    ).toMatchObject({ stepKg: 5, active: false });
  });

  it('stops after three consecutive weeks above the target RPE', () => {
    const base = { oldWorkingKg: 110, week2Kg: 72.5, retrainingWeeks: 4, stepKg: 5 }; // (110 − 72.5) / 3 = 12.5
    expect(retrainingStep({ ...base, consecutiveWeeksOverTarget: 2 })).toMatchObject({
      stepKg: 12.5,
      active: true,
    });
    expect(retrainingStep({ ...base, consecutiveWeeksOverTarget: 3 })).toMatchObject({
      stepKg: 5,
      active: false,
    });
  });

  it('retrainingWeeks of 1 does not divide by zero', () => {
    expect(
      retrainingStep({ oldWorkingKg: 80, week2Kg: 70, retrainingWeeks: 1, stepKg: 5 }).stepKg,
    ).toBe(10);
  });
});
