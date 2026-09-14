import { describe, expect, it } from 'vitest';
import { applyReadiness, type DecideInput, decide } from './decide.js';

const kg = { mode: 'kg', kg: 2.5 } as const;
const bench = (reps: number[], rpe: number): DecideInput['session'] => ({
  currentKg: 70,
  plannedReps: 8,
  sets: reps.map((r) => ({ reps: r, kg: 70, rpe, completed: true })),
  step: kg,
});
const ruleA = { type: 'rpe_based', targetRpe: [6, 7], stepKg: 2.5, programmedStep: true } as const;
const ruleB = { type: 'double_progression', repRange: [8, 12], sets: 3, maxRpe: 8 } as const;
const base: DecideInput = {
  rule: ruleA,
  phase: 'PROGRESSION',
  pain: false,
  readiness: 'NORMAL',
  session: bench([8, 8, 8], 6),
};

describe('decide order (document 06 §3)', () => {
  it('pain wins over everything', () => {
    const d = decide({ ...base, pain: true, phase: 'DELOAD', readiness: 'REDUCED' });
    expect(d.action).toBe('PAIN_FLOW');
    expect(d.nextKg).toBeUndefined();
  });

  it('calibration phase runs the calibration step', () => {
    const d = decide({
      ...base,
      phase: 'CALIBRATION',
      calibration: { plannedRpe: 5 },
      session: bench([8, 8, 8], 4),
    });
    expect(d).toMatchObject({ action: 'CALIBRATE', nextKg: 72.5 });
  });

  it('calibration without a planned RPE defers', () => {
    expect(decide({ ...base, phase: 'CALIBRATION' })).toMatchObject({
      action: 'DEFER',
      nextKg: 70,
    });
  });

  it('deload: −10% load, −30% volume, no progression; overrides via input', () => {
    expect(decide({ ...base, phase: 'DELOAD' })).toMatchObject({
      action: 'DELOAD',
      nextKg: 62.5,
      volumeFactorToday: 0.7,
    });
    expect(
      decide({ ...base, phase: 'DELOAD', deload: { weightPct: 20, volumePct: 50 } }),
    ).toMatchObject({ nextKg: 55, volumeFactorToday: 0.5 });
    expect(
      decide({ ...base, phase: 'DELOAD', session: { ...base.session, step: { mode: 'none' } } })
        .nextKg,
    ).toBeUndefined();
  });

  it('assessment week defers', () => {
    expect(decide({ ...base, phase: 'ASSESSMENT' }).action).toBe('DEFER');
  });

  it('rpe_based → rule A (fixed or range reps, range uses the minimum)', () => {
    expect(decide(base)).toMatchObject({ action: 'INCREASE', nextKg: 72.5 });
    expect(decide({ ...base, session: { ...base.session, plannedReps: [8, 10] } })).toMatchObject({
      action: 'INCREASE',
    });
    expect(decide({ ...base, phase: 'CONSOLIDATION' }).action).toBe('INCREASE');
  });

  it('double_progression → rule B', () => {
    const d = decide({
      ...base,
      rule: ruleB,
      session: { ...bench([12, 12, 12], 8), plannedReps: [8, 12] },
    });
    expect(d).toMatchObject({ action: 'INCREASE', nextKg: 72.5, targetReps: [8, 8, 8] });
  });

  it.each([
    'duration_progression',
    'aerobic_zone2',
    'skill_level',
    'vo2_interval',
    'none',
  ] as const)('%s defers until its phase', (type) => {
    const d = decide({ ...base, rule: { type } });
    expect(d).toMatchObject({ action: 'DEFER', nextKg: 70 });
    expect(d.reason).toContain(type);
  });
});

describe('readiness layer (document 05 §6, 06 §3)', () => {
  it('NORMAL leaves the decision alone', () => {
    expect(decide({ ...base, readiness: 'NORMAL' }).action).toBe('INCREASE');
  });

  it('NO_INCREASE turns INCREASE into HOLD and leaves HOLD/DECREASE as they are', () => {
    expect(decide({ ...base, readiness: 'NO_INCREASE' })).toMatchObject({
      action: 'HOLD',
      nextKg: 70,
      readinessOverrode: 'INCREASE',
    });
    expect(
      decide({ ...base, readiness: 'NO_INCREASE', session: bench([8, 8, 7], 8) }),
    ).toMatchObject({ action: 'DECREASE', nextKg: 67.5 });
    expect(
      applyReadiness({ action: 'HOLD', nextKg: 70, reason: 'x' }, 'NO_INCREASE', 70),
    ).toMatchObject({ action: 'HOLD', reason: 'x' });
  });

  it('REDUCED holds the load, cuts today’s volume, and does not count a miss', () => {
    const inc = decide({ ...base, readiness: 'REDUCED' });
    expect(inc).toMatchObject({
      action: 'HOLD',
      nextKg: 70,
      volumeFactorToday: 0.7,
      readinessOverrode: 'INCREASE',
    });
    const dec = decide({ ...base, readiness: 'REDUCED', session: bench([8, 7, 5], 9) });
    expect(dec).toMatchObject({
      action: 'HOLD',
      nextKg: 70,
      volumeFactorToday: 0.7,
      readinessOverrode: 'DECREASE',
    });
    const hold = decide({ ...base, readiness: 'REDUCED', session: bench([8, 8, 8], 8.5) });
    expect(hold).toMatchObject({ action: 'HOLD', nextKg: 70, volumeFactorToday: 0.7 });
    expect(hold.readinessOverrode).toBeUndefined();
    expect(hold.reason).toContain('−30%');
  });

  it('REDUCED also applies to calibration and defer decisions (volume only)', () => {
    const cal = decide({
      ...base,
      readiness: 'REDUCED',
      phase: 'CALIBRATION',
      calibration: { plannedRpe: 5 },
      session: bench([8, 8, 8], 5),
    });
    expect(cal).toMatchObject({ action: 'CALIBRATE', volumeFactorToday: 0.7 });
    expect(decide({ ...base, readiness: 'REDUCED', rule: { type: 'none' } })).toMatchObject({
      action: 'DEFER',
      volumeFactorToday: 0.7,
    });
  });
});
