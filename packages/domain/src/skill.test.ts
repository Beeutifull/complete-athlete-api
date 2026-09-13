import { describe, expect, it } from 'vitest';
import { SkillLadder } from './skill.js';

const pullUp = {
  skillId: 'pull_up',
  name: 'Pull-up',
  levels: [
    {
      levelId: 4,
      name: 'Band-assisted pull-up',
      exerciseId: 'band_assisted_pull_up',
      entry: { kind: 'reps', value: 5, note: 'asistirani × 5' },
      exit: { kind: 'reps', value: 1, strict: true },
      work: { sets: 3, reps: [5, 8], maxRpe: 8, perWeek: [1, 2] },
      workRule: 'double_progression',
    },
    {
      levelId: 5,
      name: 'Pull-up (1–4)',
      exerciseId: 'pull_up',
      entry: { kind: 'reps', value: 1, strict: true },
      exit: { kind: 'reps', value: 5, strict: true },
      work: { sets: 3, reps: 'to_rir_2', maxRpe: 8, perWeek: [1, 2] },
      workRule: 'double_progression',
    },
  ],
};

describe('SkillLadder (document 11)', () => {
  it('parses a ladder whose levels are consecutive', () => {
    expect(SkillLadder.parse(pullUp).levels).toHaveLength(2);
  });

  it('rejects non-consecutive level ids', () => {
    const bad = { ...pullUp, levels: [pullUp.levels[0], { ...pullUp.levels[1], levelId: 7 }] };
    expect(SkillLadder.safeParse(bad).success).toBe(false);
  });

  it('requires exit of level N to equal entry of level N+1 (document 11 §1)', () => {
    const bad = {
      ...pullUp,
      levels: [
        pullUp.levels[0],
        { ...pullUp.levels[1], entry: { kind: 'reps', value: 2, strict: true } },
      ],
    };
    expect(SkillLadder.safeParse(bad).success).toBe(false);
  });

  it('accepts seconds-based criteria for holds', () => {
    const hang = {
      skillId: 'hang',
      name: 'Hang',
      levels: [
        {
          levelId: 1,
          name: 'Dead hang to 30 s',
          exerciseId: 'dead_hang',
          entry: { kind: 'none' },
          exit: { kind: 'seconds', value: 30 },
          work: { sets: 3, seconds: 15, maxRpe: 8, perWeek: [1, 2] },
          workRule: 'duration_progression',
        },
        {
          levelId: 2,
          name: 'Dead hang to 60 s',
          exerciseId: 'dead_hang',
          entry: { kind: 'seconds', value: 30 },
          exit: { kind: 'seconds', value: 60 },
          work: { sets: 3, seconds: 30, maxRpe: 8, perWeek: [1, 2] },
          workRule: 'duration_progression',
        },
      ],
    };
    expect(SkillLadder.safeParse(hang).success).toBe(true);
  });
});
