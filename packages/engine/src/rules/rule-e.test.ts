import { describe, expect, it } from 'vitest';
import { emptyState, recordDecision } from '../state.js';
import { ruleE, type SkillLevelSpec, type SkillState } from './rule-e.js';

/** Dokument 11 §2, nivoi 5–6 lestvice pull_up, prepisani iz seed/skills.yaml. */
const pullUp: SkillLevelSpec[] = [
  {
    levelId: 4,
    name: 'Band-assisted pull-up',
    exerciseId: 'band_assisted_pull_up',
    entry: { kind: 'reps', value: 5 },
    exit: { kind: 'reps', value: 1 },
    work: { sets: 3, reps: [5, 8], maxRpe: 8 },
    workRule: 'double_progression',
  },
  {
    levelId: 5,
    name: 'Pull-up 1–4',
    exerciseId: 'pull_up',
    entry: { kind: 'reps', value: 1 },
    exit: { kind: 'reps', value: 5 },
    work: { sets: 3, reps: 'to_rir_2', maxRpe: 8 },
    workRule: 'double_progression',
  },
  {
    levelId: 6,
    name: 'Pull-up 5–9',
    exerciseId: 'pull_up',
    entry: { kind: 'reps', value: 5 },
    exit: { kind: 'reps', value: 10 },
    work: { sets: 3, reps: [5, 8], maxRpe: 8 },
    workRule: 'double_progression',
  },
];

/** Dokument 11 §4, nivo 2 lestvice hang: dead hang do 60 s. */
const hang: SkillLevelSpec[] = [
  {
    levelId: 1,
    name: 'Dead hang do 30 s',
    exerciseId: 'dead_hang',
    entry: { kind: 'none' },
    exit: { kind: 'seconds', value: 30 },
    work: { sets: 3, seconds: 15, stepSeconds: 5, maxRpe: 8 },
    workRule: 'duration_progression',
  },
  {
    levelId: 2,
    name: 'Dead hang do 60 s',
    exerciseId: 'dead_hang',
    entry: { kind: 'seconds', value: 30 },
    exit: { kind: 'seconds', value: 60 },
    work: { sets: 3, seconds: 30, stepSeconds: 5, maxRpe: 8 },
    workRule: 'duration_progression',
  },
  {
    levelId: 3,
    name: 'Active hang do 30 s',
    exerciseId: 'active_hang',
    entry: { kind: 'seconds', value: 60 },
    exit: { kind: 'seconds', value: 30 },
    work: { sets: 3, seconds: 15, stepSeconds: 5, maxRpe: 8 },
    workRule: 'duration_progression',
  },
];

const bodyweight = { currentKg: 0, step: { mode: 'none' } as const };
const settled = (level: number, extra: Partial<SkillState> = {}): SkillState => ({
  level,
  sessionsOnLevel: 4,
  ...extra,
});

describe('ruleE — lestvice veština (dokument 06 §8, dokument 11)', () => {
  it('prvi ispunjen uslov izlaza ne pomera nivo', () => {
    // dokument 11 §10, referentni atlet: pull-up nivo 5, nedelja 3 daje 5 / 4 / 3
    const d = ruleE(
      { skillId: 'pull_up', ladder: pullUp, state: settled(5), weekIndex: 3, testable: true },
      {
        ...bodyweight,
        sets: [
          { reps: 5, rpe: 8 },
          { reps: 4, rpe: 8 },
          { reps: 3, rpe: 8 },
        ],
      },
    );
    expect(d.action).not.toBe('PROGRESS_LEVEL');
    expect(d.nextSkillLevel).toBe(5);
    expect(d.skillTest).toEqual({ tested: true, value: 5, exitMet: true, entryMet: true });
    expect(d.reason).toContain('prvi put');
  });

  it('drugi ispunjen uslov u dve nedelje diže nivo, rad kreće od donje granice', () => {
    // nedelja 4: 5 / 4 / 4 → nivo 6 (dokument 06 §8, primer)
    const d = ruleE(
      {
        skillId: 'pull_up',
        ladder: pullUp,
        state: settled(5, { exitWeeks: [3] }),
        weekIndex: 4,
        testable: true,
      },
      {
        ...bodyweight,
        sets: [
          { reps: 5, rpe: 8 },
          { reps: 4, rpe: 8 },
          { reps: 4, rpe: 8 },
        ],
      },
    );
    expect(d.action).toBe('PROGRESS_LEVEL');
    expect(d.nextSkillLevel).toBe(6);
    expect(d.targetReps).toEqual([5, 5, 5]);
  });

  it('dva ispunjena uslova dalje od dve nedelje ne diže nivo', () => {
    const d = ruleE(
      {
        skillId: 'pull_up',
        ladder: pullUp,
        state: settled(5, { exitWeeks: [1] }),
        weekIndex: 4,
        testable: true,
      },
      { ...bodyweight, sets: [{ reps: 5, rpe: 8 }, { reps: 4 }, { reps: 4 }] },
    );
    expect(d.action).not.toBe('PROGRESS_LEVEL');
    expect(d.nextSkillLevel).toBe(5);
  });

  it('nestroga ponavljanja se ne broje kao test', () => {
    const d = ruleE(
      {
        skillId: 'pull_up',
        ladder: pullUp,
        state: settled(5, { exitWeeks: [3] }),
        weekIndex: 4,
        testable: true,
      },
      { ...bodyweight, sets: [{ reps: 6, strict: false, rpe: 8 }, { reps: 4 }, { reps: 4 }] },
    );
    expect(d.action).not.toBe('PROGRESS_LEVEL');
    expect(d.skillTest?.value).toBe(0);
  });

  it('prve dve sesije na novom nivou nemaju test (dokument 11 §8.7)', () => {
    const d = ruleE(
      {
        skillId: 'pull_up',
        ladder: pullUp,
        state: { level: 5, sessionsOnLevel: 1, exitWeeks: [3] },
        weekIndex: 4,
        testable: true,
      },
      { ...bodyweight, sets: [{ reps: 5, rpe: 8 }, { reps: 4 }, { reps: 4 }] },
    );
    expect(d.action).not.toBe('PROGRESS_LEVEL');
    expect(d.skillTest).toBeUndefined();
  });

  it('pod slabim check-inom nema testa (dokument 11 §8.6)', () => {
    const d = ruleE(
      {
        skillId: 'pull_up',
        ladder: pullUp,
        state: settled(5, { exitWeeks: [3] }),
        weekIndex: 4,
        testable: false,
      },
      { ...bodyweight, sets: [{ reps: 5, rpe: 8 }, { reps: 4 }, { reps: 4 }] },
    );
    expect(d.action).not.toBe('PROGRESS_LEVEL');
    expect(d.skillTest).toBeUndefined();
  });

  it('dva propuštena ulaza zaredom spuštaju nivo', () => {
    const d = ruleE(
      {
        skillId: 'pull_up',
        ladder: pullUp,
        state: settled(5, { entryMisses: 1 }),
        weekIndex: 6,
        testable: true,
      },
      { ...bodyweight, sets: [{ reps: 0, completed: false }, { reps: 0 }, { reps: 0 }] },
    );
    expect(d.action).toBe('REGRESS_LEVEL');
    expect(d.nextSkillLevel).toBe(4);
    expect(d.targetReps).toEqual([5, 5, 5]);
  });

  it('jedan propušten ulaz ne spušta nivo', () => {
    const d = ruleE(
      { skillId: 'pull_up', ladder: pullUp, state: settled(5), weekIndex: 6, testable: true },
      { ...bodyweight, sets: [{ reps: 0, completed: false }, { reps: 0 }, { reps: 0 }] },
    );
    expect(d.action).not.toBe('REGRESS_LEVEL');
    expect(d.nextSkillLevel).toBe(5);
  });

  it('rad na nivou sa sekundama produžava vis (dokument 11 §10)', () => {
    // referentni atlet: hang nivo 2, rad 3 × 35 s; sve tri na RPE ≤ 8 → 40 s
    const d = ruleE(
      {
        skillId: 'hang',
        ladder: hang,
        state: settled(2, { targetSeconds: 35 }),
        weekIndex: 3,
        testable: true,
      },
      {
        ...bodyweight,
        sets: [
          { reps: 1, seconds: 35, rpe: 8 },
          { reps: 1, seconds: 35, rpe: 8 },
          { reps: 1, seconds: 35, rpe: 8 },
        ],
      },
    );
    expect(d.action).toBe('INCREASE');
    expect(d.targetDuration).toBe(40);
    expect(d.nextSkillLevel).toBe(2);
  });

  it('na plafonu nivoa čeka drugu potvrdu umesto da sam pređe nivo', () => {
    const d = ruleE(
      {
        skillId: 'hang',
        ladder: hang,
        state: settled(2, { targetSeconds: 60 }),
        weekIndex: 5,
        testable: true,
      },
      {
        ...bodyweight,
        sets: [
          { reps: 1, seconds: 60, rpe: 7 },
          { reps: 1, seconds: 60, rpe: 7 },
          { reps: 1, seconds: 60, rpe: 7 },
        ],
      },
    );
    expect(d.action).toBe('HOLD');
    expect(d.nextSkillLevel).toBe(2);
    expect(d.targetDuration).toBe(60);
    expect(d.skillTest?.exitMet).toBe(true);
  });

  it('druga potvrda plafona prelazi na sledeći nivo lestvice', () => {
    const d = ruleE(
      {
        skillId: 'hang',
        ladder: hang,
        state: settled(2, { targetSeconds: 60, exitWeeks: [5] }),
        weekIndex: 6,
        testable: true,
      },
      {
        ...bodyweight,
        sets: [
          { reps: 1, seconds: 60, rpe: 7 },
          { reps: 1, seconds: 60, rpe: 7 },
          { reps: 1, seconds: 60, rpe: 7 },
        ],
      },
    );
    expect(d.action).toBe('PROGRESS_LEVEL');
    expect(d.nextSkillLevel).toBe(3);
    expect(d.targetDuration).toBe(15);
  });

  it('na vrhu lestvice ostaje na nivou', () => {
    const d = ruleE(
      {
        skillId: 'hang',
        ladder: hang,
        state: settled(3, { targetSeconds: 30, exitWeeks: [9] }),
        weekIndex: 10,
        testable: true,
      },
      {
        ...bodyweight,
        sets: [
          { reps: 1, seconds: 30, rpe: 7 },
          { reps: 1, seconds: 30, rpe: 7 },
          { reps: 1, seconds: 30, rpe: 7 },
        ],
      },
    );
    expect(d.action).toBe('HOLD');
    expect(d.nextSkillLevel).toBe(3);
  });

  it('skill rad iznad RPE granice spušta cilj ponavljanja, nikad do otkaza', () => {
    const d = ruleE(
      { skillId: 'pull_up', ladder: pullUp, state: settled(5), weekIndex: 3, testable: true },
      {
        ...bodyweight,
        sets: [
          { reps: 3, rpe: 9.5 },
          { reps: 2, rpe: 9.5 },
          { reps: 2, rpe: 9.5 },
        ],
      },
    );
    expect(d.action).toBe('DECREASE');
    expect(d.targetReps).toEqual([2, 1, 1]);
  });

  it('stanje pamti pogodak izlaza i resetuje brojače posle prelaska nivoa', () => {
    const week3 = ruleE(
      { skillId: 'pull_up', ladder: pullUp, state: settled(5), weekIndex: 3, testable: true },
      { ...bodyweight, sets: [{ reps: 5, rpe: 8 }, { reps: 4 }, { reps: 3 }] },
    );
    const afterWeek3 = recordDecision({
      state: { ...emptyState(), skills: { pull_up: settled(5) } },
      exerciseId: 'pull_up',
      decision: week3,
      weekIndex: 3,
      workoutId: 'w1',
      at: '2026-09-21T10:00:00.000Z',
    });
    expect(afterWeek3.skills?.pull_up?.exitWeeks).toEqual([3]);
    expect(afterWeek3.skills?.pull_up?.sessionsOnLevel).toBe(5);

    const week4 = ruleE(
      {
        skillId: 'pull_up',
        ladder: pullUp,
        state: afterWeek3.skills?.pull_up as SkillState,
        weekIndex: 4,
        testable: true,
      },
      { ...bodyweight, sets: [{ reps: 5, rpe: 8 }, { reps: 4 }, { reps: 4 }] },
    );
    const afterWeek4 = recordDecision({
      state: afterWeek3,
      exerciseId: 'pull_up',
      decision: week4,
      weekIndex: 4,
      workoutId: 'w2',
      at: '2026-09-28T10:00:00.000Z',
    });
    expect(afterWeek4.skills?.pull_up?.level).toBe(6);
    expect(afterWeek4.skills?.pull_up?.exitWeeks).toEqual([]);
    expect(afterWeek4.skills?.pull_up?.entryMisses).toBe(0);
    expect(afterWeek4.skills?.pull_up?.sessionsOnLevel).toBe(0);
    expect(afterWeek4.skills?.pull_up?.targetReps).toEqual([5, 5, 5]);
  });
});

/** Dokument 11 §3: dip nivo 1 je provera pozicije, ne trening. */
const dip: SkillLevelSpec[] = [
  {
    levelId: 1,
    name: 'Dip support hold',
    exerciseId: 'dip_support_hold',
    entry: { kind: 'none' },
    exit: { kind: 'seconds', value: 30 },
    work: { sets: 3, seconds: 15, stepSeconds: 5, maxRpe: 7 },
    workRule: 'duration_progression',
    screening: true,
  },
  {
    levelId: 2,
    name: 'Band-assisted dip',
    exerciseId: 'band_assisted_dip',
    entry: { kind: 'seconds', value: 30 },
    exit: { kind: 'reps', value: 1 },
    work: { sets: 3, reps: [5, 8], maxRpe: 8 },
    workRule: 'double_progression',
  },
];

describe('screening nivo (dokument 11 §3)', () => {
  it('jedan čist test odmah diže nivo, bez druge potvrde i bez čekanja dve sesije', () => {
    const d = ruleE(
      {
        skillId: 'dip',
        ladder: dip,
        state: { level: 1, sessionsOnLevel: 0 },
        weekIndex: 1,
        testable: true,
        maxRpe: 7,
      },
      {
        ...bodyweight,
        sets: [
          { reps: 1, seconds: 30, rpe: 7 },
          { reps: 1, seconds: 15, rpe: 7 },
          { reps: 1, seconds: 15, rpe: 7 },
        ],
      },
    );
    expect(d.action).toBe('PROGRESS_LEVEL');
    expect(d.nextSkillLevel).toBe(2);
    expect(d.targetReps).toEqual([5, 5, 5]);
  });

  it('test iznad dozvoljenog RPE ne prolazi', () => {
    const d = ruleE(
      {
        skillId: 'dip',
        ladder: dip,
        state: { level: 1, sessionsOnLevel: 0 },
        weekIndex: 1,
        testable: true,
        maxRpe: 7,
      },
      {
        ...bodyweight,
        sets: [
          { reps: 1, seconds: 32, rpe: 9 },
          { reps: 1, seconds: 15, rpe: 8 },
          { reps: 1, seconds: 15, rpe: 8 },
        ],
      },
    );
    expect(d.action).not.toBe('PROGRESS_LEVEL');
    expect(d.nextSkillLevel).toBe(1);
  });
});
