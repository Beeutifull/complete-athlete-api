import { describe, expect, it } from 'vitest';
import { ProgressionRule } from './progression.js';

describe('ProgressionRule (document 06 §12, 15 §3.6)', () => {
  it('parses rpe_based with defaults for decreasePct, maxIncreasePct and programmedStep', () => {
    const rule = ProgressionRule.parse({ type: 'rpe_based', targetRpe: [6, 7], stepKg: 5 });
    expect(rule).toEqual({
      type: 'rpe_based',
      targetRpe: [6, 7],
      stepKg: 5,
      decreasePct: 4,
      maxIncreasePct: 6,
      programmedStep: false,
    });
  });

  it('rejects an rpe_based target range where min > max', () => {
    expect(
      ProgressionRule.safeParse({ type: 'rpe_based', targetRpe: [8, 7], stepKg: 5 }).success,
    ).toBe(false);
  });

  it('parses double_progression with a rep range and maxRpe default 8', () => {
    const rule = ProgressionRule.parse({
      type: 'double_progression',
      repRange: [8, 12],
      sets: 3,
      step: { mode: 'pin' },
    });
    expect(rule.type === 'double_progression' && rule.maxRpe).toBe(8);
  });

  it('parses duration_progression for seconds or meters, not both', () => {
    expect(
      ProgressionRule.safeParse({
        type: 'duration_progression',
        targetSeconds: 30,
        stepSeconds: 5,
        sets: 3,
        maxSeconds: 60,
      }).success,
    ).toBe(true);
    expect(
      ProgressionRule.safeParse({
        type: 'duration_progression',
        targetSeconds: 30,
        targetMeters: 40,
        stepSeconds: 5,
        sets: 3,
      }).success,
    ).toBe(false);
  });

  it('parses aerobic_zone2 with weekly defaults from document 06 §7', () => {
    const rule = ProgressionRule.parse({ type: 'aerobic_zone2' });
    expect(rule).toMatchObject({ weeklyCapPct: 15, maxMinutesPerSession: 60, maxRpe: 4 });
  });

  it('parses skill_level with a skillId', () => {
    expect(ProgressionRule.safeParse({ type: 'skill_level', skillId: 'pull_up' }).success).toBe(
      true,
    );
    expect(ProgressionRule.safeParse({ type: 'skill_level' }).success).toBe(false);
  });

  it('parses vo2_interval stages', () => {
    expect(
      ProgressionRule.safeParse({ type: 'vo2_interval', stage: 'SHORT', hrTargetPct: 0.9 }).success,
    ).toBe(true);
    expect(
      ProgressionRule.safeParse({ type: 'vo2_interval', stage: 'MEDIUM', hrTargetPct: 0.9 })
        .success,
    ).toBe(false);
  });

  it('rejects unknown rule types', () => {
    expect(ProgressionRule.safeParse({ type: 'linear' }).success).toBe(false);
  });
});
