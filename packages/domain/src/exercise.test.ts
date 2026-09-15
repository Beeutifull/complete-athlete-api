import { describe, expect, it } from 'vitest';
import { AclClass, Equipment, Pattern, Quality } from './enums.js';
import { Exercise } from './exercise.js';

const backSquat = {
  id: 'back_squat',
  name: 'Back squat',
  nameSr: 'Zadnji čučanj',
  pattern: 'SQUAT',
  primaryMuscles: ['quads', 'glutes'],
  secondaryMuscles: ['adductors', 'hamstrings', 'erectors', 'core'],
  qualities: ['MAX_STRENGTH', 'HYPERTROPHY'],
  equipment: ['barbell', 'rack'],
  unilateral: false,
  bodyweight: false,
  skill: false,
  loadedJoints: ['knee', 'hip', 'ankle', 'low_back'],
  defaultReps: '6',
  progressionType: 'rpe_based',
  stepMode: 'kg',
  stepKg: 5,
  regressions: ['goblet_squat', 'leg_press'],
  progressions: [],
  aclClassification: 'CONDITIONAL',
  aclNote: 'kontrolisan tempo u poslednjih 30° ekstenzije, bez odskoka',
  cues: ['šipka na trapezu, laktovi pod šipku', 'kolena prate stopala'],
  mistakes: ['pete se odižu', 'odskok sa dna'],
  why: 'glavni obrazac maksimalne snage donjeg dela',
};

describe('loadedJoints (dokument 09 §3)', () => {
  it('requires at least one joint on an exercise that is not a drill', () => {
    const { loadedJoints: _omitted, ...withoutJoints } = backSquat;
    expect(Exercise.safeParse(withoutJoints).success).toBe(false);
  });

  it('lets a drill carry none: moving a joint is not loading it', () => {
    const { loadedJoints: _omitted, ...withoutJoints } = backSquat;
    const drill = { ...withoutJoints, id: 'bodyweight_squat', drill: true };
    expect(Exercise.safeParse(drill).success).toBe(true);
  });
});

describe('enums', () => {
  it('lists the 15 movement patterns from the spec', () => {
    expect(Pattern.options).toHaveLength(15);
    expect(Pattern.options).toContain('ANTI_ROTATION');
  });

  it('lists the 9 training qualities', () => {
    expect(Quality.options).toHaveLength(9);
  });

  it('knows the gym equipment vocabulary including rings and medicine_ball (doc 10 §2.15)', () => {
    expect(Equipment.options).toContain('rings');
    expect(Equipment.options).toContain('medicine_ball');
  });

  it('has exactly three ACL classes', () => {
    expect(AclClass.options).toEqual(['SAFE', 'CONDITIONAL', 'GATED']);
  });
});

describe('Exercise', () => {
  it('parses a complete exercise and defaults drill/isolation/available', () => {
    const parsed = Exercise.parse(backSquat);
    expect(parsed.drill).toBe(false);
    expect(parsed.isolation).toBe(false);
    expect(parsed.available).toBe(true);
  });

  it('rejects ids that are not snake_case', () => {
    expect(Exercise.safeParse({ ...backSquat, id: 'Back Squat' }).success).toBe(false);
  });

  it('requires aclNote when classification is CONDITIONAL or GATED', () => {
    const { aclNote: _omit, ...withoutNote } = backSquat;
    expect(Exercise.safeParse(withoutNote).success).toBe(false);
    expect(Exercise.safeParse({ ...withoutNote, aclClassification: 'SAFE' }).success).toBe(true);
  });

  it('requires stepKg when stepMode is kg and forbids it otherwise', () => {
    expect(Exercise.safeParse({ ...backSquat, stepKg: undefined }).success).toBe(false);
    expect(Exercise.safeParse({ ...backSquat, stepMode: 'pin', stepKg: undefined }).success).toBe(
      true,
    );
    expect(Exercise.safeParse({ ...backSquat, stepMode: 'pin' }).success).toBe(false);
  });

  it('accepts dose strings for reps, ranges, seconds, meters and minutes', () => {
    for (const defaultReps of ['6', '8-12', '30s', '40m', '30min']) {
      expect(Exercise.safeParse({ ...backSquat, defaultReps }).success).toBe(true);
    }
    expect(Exercise.safeParse({ ...backSquat, defaultReps: 'many' }).success).toBe(false);
  });

  it('rejects unknown muscles', () => {
    expect(Exercise.safeParse({ ...backSquat, primaryMuscles: ['bicep'] }).success).toBe(false);
  });
});
