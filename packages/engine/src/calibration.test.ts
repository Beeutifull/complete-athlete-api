import { describe, expect, it } from 'vitest';
import {
  bestE1rmFromSets,
  calibrationComplete,
  calibrationStep,
  week3LoadWithoutE1rm,
} from './calibration.js';

const kg5 = { mode: 'kg', kg: 5 } as const;
const sets = (...rpes: number[]) =>
  rpes.map((rpe) => ({ reps: 6, kg: 67.5, rpe, completed: true }));

describe('calibrationStep (document 05 §5)', () => {
  it('holds when the average is within ±0.5 of plan', () => {
    const r = calibrationStep({ currentKg: 67.5, plannedRpe: 5, sets: sets(5, 5.5, 5), step: kg5 });
    expect(r).toMatchObject({ action: 'CALIBRATE', nextKg: 67.5, delta: 0, freeze: false });
  });

  it('easier by a full RPE → +4% (2% per 0.5), capped at +6%', () => {
    const r = calibrationStep({ currentKg: 67.5, plannedRpe: 5, sets: sets(4, 4, 4), step: kg5 });
    expect(r.delta).toBe(-1);
    expect(r.nextKg).toBe(70); // 67.5 × 1.04 = 70.2 → 70
    const big = calibrationStep({ currentKg: 100, plannedRpe: 5, sets: sets(2, 2, 2), step: kg5 });
    expect(big.nextKg).toBe(105); // cap 6%, not 12%
    expect(big.reason).toContain('+6');
  });

  it('harder by a full RPE → −4%', () => {
    const r = calibrationStep({ currentKg: 67.5, plannedRpe: 5, sets: sets(6, 6, 6.5), step: kg5 });
    expect(r.delta).toBe(1);
    expect(r.nextKg).toBe(65); // 64.8 → 65
  });

  it('any set at RIR ≤ 1 (RPE ≥ 9) → −5% and freeze until next week', () => {
    const r = calibrationStep({ currentKg: 67.5, plannedRpe: 5, sets: sets(5, 5, 9), step: kg5 });
    expect(r).toMatchObject({ freeze: true, freezeProgrammedStepWeeks: 1 });
    expect(r.nextKg).toBe(65); // 67.5 × 0.95 = 64.1 → nearest 2.5 = 65, still below 67.5
  });

  it('no RPE logged → unchanged with a nudge', () => {
    const r = calibrationStep({
      currentKg: 67.5,
      plannedRpe: 5,
      sets: [{ reps: 6, completed: true }],
      step: kg5,
    });
    expect(r.nextKg).toBe(67.5);
    expect(r.delta).toBeUndefined();
  });

  it('bodyweight work has no nextKg', () => {
    const r = calibrationStep({
      currentKg: 0,
      plannedRpe: 5,
      sets: sets(3, 3, 3),
      step: { mode: 'none' },
    });
    expect(r.nextKg).toBeUndefined();
  });
});

describe('calibrationComplete', () => {
  it('needs the last two sessions within ±0.5', () => {
    expect(calibrationComplete([0.5])).toBe(false);
    expect(calibrationComplete([-1, 0, 0.5])).toBe(true);
    expect(calibrationComplete([0, 1])).toBe(false);
    expect(calibrationComplete([0, undefined])).toBe(false);
  });
});

describe('end of week 2', () => {
  it('bestE1rmFromSets takes the best qualifying set', () => {
    expect(
      bestE1rmFromSets([
        { kg: 72.5, reps: 6, rpe: 6.5 }, // below RPE 7: ignored
        { kg: 72.5, reps: 6, rpe: 7 }, // 72.5 / 0.762 = 95
        { kg: 72.5, reps: 6, rpe: 7.5 }, // 72.5 / 0.774 = 94
      ]),
    ).toBe(95);
    expect(bestE1rmFromSets([{ kg: 72.5, reps: 6, rpe: 6 }])).toBeNull();
  });

  it('week 3 without e1RM: last load × 1.05', () => {
    expect(week3LoadWithoutE1rm(70, kg5)).toBe(72.5);
    expect(week3LoadWithoutE1rm(45, { mode: 'pin' })).toBe(45); // 47.25 → 45 on 5 kg pins
  });
});
