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

  it('deload ne upisuje novu radnu težinu, samo spušta današnju (dokument 13 §4)', () => {
    const d = decide({ ...base, phase: 'DELOAD' });
    expect(d).toMatchObject({ action: 'DELOAD', volumeFactorToday: 0.65 });
    // ključno: bez nextKg, inače bi svaka deload sesija oduzimala još desetinu od prethodne
    expect(d.nextKg).toBeUndefined();
    expect(d.reason).toContain('62,5');
  });

  it('plan sme da propiše drugačiji udeo serija u deloadu', () => {
    const d = decide({ ...base, phase: 'DELOAD', deload: { setFactor: 0.5 } });
    expect(d.volumeFactorToday).toBe(0.5);
  });

  it('deload ostavlja težinu pomoćnim vežbama, a skill nivou ne sudi', () => {
    const accessory = decide({
      ...base,
      phase: 'DELOAD',
      rule: { type: 'double_progression', repRange: [8, 12], sets: 3 },
    });
    expect(accessory.action).toBe('DELOAD');
    expect(accessory.nextKg).toBeUndefined();
    expect(accessory.reason).toContain('težina ostaje');

    const skill = decide({
      ...base,
      phase: 'DELOAD',
      rule: { type: 'skill_level', skillId: 'hang' },
    });
    expect(skill.action).toBe('DELOAD');
    expect(skill.reason).toContain('ne testira');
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

  it('a rule the engine does not have yet defers without touching the load', () => {
    const d = decide({ ...base, rule: { type: 'none' } });
    expect(d).toMatchObject({ action: 'DEFER', nextKg: 70 });
    expect(d.reason).toContain('none');
  });

  it('routes duration_progression to Rule C (document 06 §6)', () => {
    const d = decide({
      ...base,
      rule: { type: 'duration_progression', targetSeconds: 30, stepSeconds: 5, sets: 3, maxRpe: 8 },
      session: {
        ...base.session,
        sets: [
          { reps: 1, seconds: 32, rpe: 7 },
          { reps: 1, seconds: 30, rpe: 7 },
          { reps: 1, seconds: 30, rpe: 7 },
        ],
      },
    });
    expect(d).toMatchObject({ action: 'INCREASE', targetDuration: 35 });
  });

  it('takes the Rule C target from the state when it moved past the prescription', () => {
    const d = decide({
      ...base,
      rule: { type: 'duration_progression', targetSeconds: 30, stepSeconds: 5, sets: 3, maxRpe: 8 },
      session: {
        ...base.session,
        targetDuration: 40,
        sets: [
          { reps: 1, seconds: 40, rpe: 7 },
          { reps: 1, seconds: 40, rpe: 7 },
          { reps: 1, seconds: 40, rpe: 7 },
        ],
      },
    });
    expect(d).toMatchObject({ action: 'INCREASE', targetDuration: 45 });
  });

  it('a carry takes its metres from the state too', () => {
    const d = decide({
      ...base,
      rule: {
        type: 'duration_progression',
        targetMeters: 30,
        stepMeters: 10,
        sets: 3,
        maxRpe: 8,
        maxMeters: 60,
      },
      session: {
        ...base.session,
        targetDuration: 40,
        sets: [
          { reps: 1, meters: 40, rpe: 7 },
          { reps: 1, meters: 40, rpe: 7 },
          { reps: 1, meters: 40, rpe: 7 },
        ],
      },
    });
    expect(d).toMatchObject({ action: 'INCREASE', targetDuration: 50 });
  });

  it('routes skill_level to Rule E when the ladder is loaded (document 06 §8)', () => {
    const ladder = [
      {
        levelId: 1,
        name: 'Dead hang do 30 s',
        exerciseId: 'dead_hang',
        entry: { kind: 'none' } as const,
        exit: { kind: 'seconds', value: 30 } as const,
        work: { sets: 3, seconds: 15, stepSeconds: 5, maxRpe: 8 },
        workRule: 'duration_progression',
      },
    ];
    const d = decide({
      ...base,
      rule: { type: 'skill_level', skillId: 'hang', maxRpe: 8 },
      skill: {
        ladder,
        state: { level: 1, sessionsOnLevel: 3, targetSeconds: 20 },
        weekIndex: 3,
      },
      session: {
        ...base.session,
        sets: [
          { reps: 1, seconds: 20, rpe: 7 },
          { reps: 1, seconds: 20, rpe: 7 },
          { reps: 1, seconds: 20, rpe: 7 },
        ],
      },
    });
    expect(d).toMatchObject({ action: 'INCREASE', targetDuration: 25, nextSkillLevel: 1 });
  });

  it('a REDUCED check-in cancels the level test when the caller says nothing', () => {
    const ladder = [
      {
        levelId: 1,
        name: 'Dead hang do 30 s',
        exerciseId: 'dead_hang',
        entry: { kind: 'none' } as const,
        exit: { kind: 'seconds', value: 30 } as const,
        work: { sets: 3, seconds: 15, stepSeconds: 5 },
        workRule: 'duration_progression',
      },
    ];
    const d = decide({
      ...base,
      readiness: 'REDUCED',
      rule: { type: 'skill_level', skillId: 'hang' },
      skill: { ladder, state: { level: 1, sessionsOnLevel: 4 }, weekIndex: 3 },
      session: {
        ...base.session,
        sets: [
          { reps: 1, seconds: 30, rpe: 7 },
          { reps: 1, seconds: 30, rpe: 7 },
          { reps: 1, seconds: 30, rpe: 7 },
        ],
      },
    });
    expect(d.skillTest).toBeUndefined();
    expect(d.volumeFactorToday).toBe(0.7);
  });

  it('skill_level without a loaded ladder defers instead of guessing', () => {
    const d = decide({ ...base, rule: { type: 'skill_level', skillId: 'hang' } });
    expect(d.action).toBe('DEFER');
    expect(d.reason).toContain('hang');
  });

  it('aerobic_zone2 holds: the decision unit is the week (document 06 §7)', () => {
    const d = decide({ ...base, rule: { type: 'aerobic_zone2' } });
    expect(d.action).toBe('HOLD');
    expect(d.reason).toContain('nedelj');
  });

  it('vo2_interval holds: the protocol changes at the end of the block (document 08 §4.2)', () => {
    const d = decide({ ...base, rule: { type: 'vo2_interval' } });
    expect(d.action).toBe('HOLD');
    // nothing about today's sets may move the load of a bike session
    expect(d.nextKg).toBeUndefined();
    expect(d.reason).toContain('blok');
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

describe('Rule F inside decide (document 06 §9)', () => {
  const squat = { type: 'rpe_based', targetRpe: [6, 7], stepKg: 5, programmedStep: true } as const;
  const session = (rpe: number): DecideInput['session'] => ({
    currentKg: 75,
    plannedReps: 6,
    sets: [6, 6, 6].map((r) => ({ reps: r, kg: 75, rpe, completed: true })),
    step: { mode: 'kg', kg: 5 },
  });
  const retraining = { oldWorkingKg: 110, week2Kg: 72.5, retrainingWeeks: 4 }; // gap 12.5/week

  it('uses the retraining step when Rule A says INCREASE and explains it', () => {
    const d = decide({ ...base, rule: squat, session: session(6.5), retraining });
    expect(d).toMatchObject({ action: 'INCREASE', nextKg: 87.5 });
    expect(d.reason).toContain('110');
  });

  it('does not touch HOLD or DECREASE', () => {
    expect(decide({ ...base, rule: squat, session: session(8), retraining })).toMatchObject({
      action: 'HOLD',
      nextKg: 75,
    });
  });

  it('after three weeks over target the default step is back', () => {
    const d = decide({
      ...base,
      rule: squat,
      session: session(6.5),
      retraining: { ...retraining, consecutiveWeeksOverTarget: 3 },
    });
    expect(d).toMatchObject({ action: 'INCREASE', nextKg: 80 });
    expect(d.reason).not.toContain('Pravilo F');
  });

  it('when the gap step equals the default there is no extra sentence', () => {
    const d = decide({
      ...base,
      rule: squat,
      session: session(6.5),
      retraining: { oldWorkingKg: 110, week2Kg: 72.5, retrainingWeeks: 11 },
    });
    expect(d).toMatchObject({ action: 'INCREASE', nextKg: 80 });
    expect(d.reason).not.toContain('Pravilo F');
  });

  it('bodyweight retraining falls back to a 2.5 kg increment for the gap step', () => {
    const d = decide({
      ...base,
      rule: squat,
      session: { ...session(6.5), step: { mode: 'none' } },
      retraining,
    });
    expect(d.action).toBe('INCREASE');
    expect(d.nextKg).toBeUndefined();
  });
});
