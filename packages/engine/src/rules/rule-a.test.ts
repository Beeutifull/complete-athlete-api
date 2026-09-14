import { describe, expect, it } from 'vitest';
import { applyReadiness } from '../decide.js';
import { ruleA } from './rule-a.js';

/** Bench, plan 3 × 8, target RPE [6, 7], stepKg 2.5, programmedStep true (document 06 §4 table). */
const params = {
  targetRpe: [6, 7] as const,
  stepKg: 2.5,
  decreasePct: 4,
  maxIncreasePct: 6,
  programmedStep: true,
};
const kg = { mode: 'kg', kg: 2.5 } as const;
const session = (reps: number[], rpes: number[]) => ({
  currentKg: 70,
  plannedReps: 8,
  sets: reps.map((r, i) => ({ reps: r, kg: 70, rpe: rpes[i] ?? rpes[0], completed: true })),
  step: kg,
});

describe('Rule A examples (document 06 §4)', () => {
  it('1: 8/8/8 @ RPE 6 → INCREASE programmed step → 72.5', () => {
    const d = ruleA(params, session([8, 8, 8], [6, 6, 6]));
    expect(d).toMatchObject({ action: 'INCREASE', nextKg: 72.5 });
    expect(d.reason).toContain('+2,5');
  });

  it('2: 8/8/8 @ RPE 5 → INCREASE 2.5 + 4% = 5.3 → cap 6% = 4.2 → 75', () => {
    const d = ruleA(params, session([8, 8, 8], [5, 5, 5]));
    expect(d).toMatchObject({ action: 'INCREASE', nextKg: 75 });
    expect(d.reason).toMatch(/Lakše/);
  });

  it('3: 8/8/8 @ RPE 8.5 → HOLD (above max, below max + 2, all reps)', () => {
    const d = ruleA(params, session([8, 8, 8], [8.5, 8.5, 8.5]));
    expect(d).toMatchObject({ action: 'HOLD', nextKg: 70 });
    expect(d.reason).toContain('8,5');
  });

  it('4: 8/7/5 @ RPE 9 → two failed sets → DECREASE 5% + freeze → 67.5', () => {
    const d = ruleA(params, session([8, 7, 5], [9, 9, 9]));
    expect(d).toMatchObject({ action: 'DECREASE', nextKg: 67.5, freezeProgrammedStepWeeks: 1 });
    expect(d.reason).toContain('2 serije');
  });

  it('5: 8/8/7 @ RPE 8 → one failed set → DECREASE 4% → 67.5', () => {
    const d = ruleA(params, session([8, 8, 7], [8, 8, 8]));
    expect(d).toMatchObject({ action: 'DECREASE', nextKg: 67.5 });
    expect(d.freezeProgrammedStepWeeks).toBeUndefined();
  });

  it('6: 8/8/8 @ RPE 6 with readiness NO_INCREASE → HOLD, both facts in the reason', () => {
    const d = applyReadiness(ruleA(params, session([8, 8, 8], [6, 6, 6])), 'NO_INCREASE', 70);
    expect(d).toMatchObject({ action: 'HOLD', nextKg: 70, readinessOverrode: 'INCREASE' });
    expect(d.reason).toMatch(/check-in/);
  });
});

describe('Rule A edges', () => {
  it('RPE 10 anywhere → DECREASE 5% + freeze even with all reps', () => {
    expect(ruleA(params, session([8, 8, 8], [7, 7, 10]))).toMatchObject({
      action: 'DECREASE',
      nextKg: 67.5,
      freezeProgrammedStepWeeks: 1,
    });
  });

  it('average ≥ max + 2 without a miss → DECREASE 4%', () => {
    expect(ruleA(params, session([8, 8, 8], [9, 9, 9]))).toMatchObject({
      action: 'DECREASE',
      nextKg: 67.5,
    });
  });

  it('in range without a programmed step → HOLD', () => {
    expect(
      ruleA({ ...params, programmedStep: false }, session([8, 8, 8], [6.5, 6.5, 6.5])),
    ).toMatchObject({ action: 'HOLD', nextKg: 70 });
  });

  it('easier by 0.5 → step + 2%: 2.5 + 1.4 = 3.9 → 73.9 → 75', () => {
    expect(ruleA(params, session([8, 8, 8], [5.5, 5.5, 5.5]))).toMatchObject({
      action: 'INCREASE',
      nextKg: 75,
    });
  });

  it('pin equipment uses the pin as the step (5 kg by default)', () => {
    const d = ruleA(params, { ...session([8, 8, 8], [6, 6, 6]), step: { mode: 'pin' } });
    expect(d.nextKg).toBe(75);
  });

  it('bodyweight: INCREASE without kg, advice to progress the variant', () => {
    const d = ruleA(params, { ...session([8, 8, 8], [6, 6, 6]), step: { mode: 'none' } });
    expect(d.action).toBe('INCREASE');
    expect(d.nextKg).toBeUndefined();
    const below = ruleA(params, { ...session([8, 8, 8], [4, 4, 4]), step: { mode: 'none' } });
    expect(below.action).toBe('INCREASE');
    expect(below.nextKg).toBeUndefined();
  });

  it('no RPE logged → HOLD with a nudge', () => {
    expect(
      ruleA(params, { ...session([8, 8, 8], []), sets: [{ reps: 8 }, { reps: 8 }, { reps: 8 }] }),
    ).toMatchObject({ action: 'HOLD', nextKg: 70 });
  });

  it('an incomplete set counts as 0 reps', () => {
    const d = ruleA(params, {
      ...session([8, 8, 8], [7, 7, 7]),
      sets: [
        { reps: 8, rpe: 7 },
        { reps: 8, rpe: 7 },
        { reps: 8, rpe: 7, completed: false },
      ],
    });
    expect(d.action).toBe('DECREASE');
  });
});
