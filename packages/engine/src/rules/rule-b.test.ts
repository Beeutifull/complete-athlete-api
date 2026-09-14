import { describe, expect, it } from 'vitest';
import { ruleB } from './rule-b.js';

/** Seated row 3 × 8–12 at 50 kg (document 06 §5 table); pins of 2.5 kg to reproduce 52.5. */
const params = { repRange: [8, 12] as const, sets: 3, maxRpe: 8, decreasePct: 4 };
const pin = { mode: 'pin' } as const;
const rounding = { pinKg: 2.5 };
const at = (kg: number, reps: number[], rpe: number) => ({
  currentKg: kg,
  sets: reps.map((r) => ({ reps: r, kg, rpe, completed: true })),
  step: pin,
  rounding,
});

describe('Rule B example (document 06 §5)', () => {
  it('session 1: 10/9/8 @ 8 → HOLD, target 11/9/8', () => {
    expect(ruleB(params, at(50, [10, 9, 8], 8))).toMatchObject({
      action: 'HOLD',
      nextKg: 50,
      targetReps: [11, 9, 8],
    });
  });
  it('session 2: 11/10/9 → HOLD, target 12/10/9', () => {
    expect(ruleB(params, at(50, [11, 10, 9], 8))).toMatchObject({
      action: 'HOLD',
      targetReps: [12, 10, 9],
    });
  });
  it('session 3: 12/11/10 → HOLD, target 12/12/10', () => {
    expect(ruleB(params, at(50, [12, 11, 10], 8))).toMatchObject({
      action: 'HOLD',
      targetReps: [12, 12, 10],
    });
  });
  it('session 4: 12/12/12 @ 8 → INCREASE → 52.5, reps restart at 8', () => {
    const d = ruleB(params, at(50, [12, 12, 12], 8));
    expect(d).toMatchObject({ action: 'INCREASE', nextKg: 52.5, targetReps: [8, 8, 8] });
  });
  it('session 5: 9/8/8 @ 7.5 → HOLD, target 10/8/8', () => {
    expect(ruleB(params, at(52.5, [9, 8, 8], 7.5))).toMatchObject({
      action: 'HOLD',
      nextKg: 52.5,
      targetReps: [10, 8, 8],
    });
  });
  it('session 6: 7/7/6 @ 9 → anyFail → DECREASE → 50', () => {
    const d = ruleB(params, at(52.5, [7, 7, 6], 9));
    expect(d).toMatchObject({ action: 'DECREASE', nextKg: 50, targetReps: [8, 8, 8] });
    expect(d.reason).toContain('3 serije');
  });
});

describe('Rule B edges', () => {
  it('all at max but too hard (avg RPE > maxRpe + 0.5) → HOLD', () => {
    const d = ruleB(params, at(50, [12, 12, 12], 9));
    expect(d.action).toBe('HOLD');
    expect(d.reason).toMatch(/preteško|iznad/);
  });

  it('tolerates maxRpe + 0.5 on the increase', () => {
    expect(ruleB(params, at(50, [12, 12, 12], 8.5)).action).toBe('INCREASE');
  });

  it('unrated sets still progress on reps alone', () => {
    const d = ruleB(params, {
      currentKg: 50,
      sets: [{ reps: 12 }, { reps: 12 }, { reps: 12 }],
      step: pin,
      rounding,
    });
    expect(d.action).toBe('INCREASE');
  });

  it('fewer sets than planned are padded with the range minimum for the target', () => {
    expect(ruleB(params, at(50, [12, 12], 8)).targetReps).toEqual([12, 12, 9]);
  });

  it('bodyweight: INCREASE without kg', () => {
    const d = ruleB(params, { ...at(0, [12, 12, 12], 7), step: { mode: 'none' } });
    expect(d.action).toBe('INCREASE');
    expect(d.nextKg).toBeUndefined();
    const fail = ruleB(params, { ...at(0, [7, 8, 8], 7), step: { mode: 'none' } });
    expect(fail.action).toBe('DECREASE');
    expect(fail.nextKg).toBeUndefined();
  });

  it('dumbbells step by the next pair (2 kg)', () => {
    expect(
      ruleB(params, { ...at(20, [12, 12, 12], 8), step: { mode: 'pair' }, rounding: {} }).nextKg,
    ).toBe(22);
  });
});
