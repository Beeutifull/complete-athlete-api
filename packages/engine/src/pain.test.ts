import { describe, expect, it } from 'vitest';
import {
  applyPainReport,
  clearPain,
  dueForReview,
  KNEE_RED_FLAG_QUESTIONS,
  needsProfessional,
  type PainFlag,
  raiseRedFlag,
  redFlagBlocks,
} from './pain.js';

const report = (over: Partial<Parameters<typeof applyPainReport>[1]> = {}) => ({
  joint: 'knee_l',
  class: 'BOL_U_ZGLOBU' as const,
  severity: 4,
  exerciseId: 'back_squat',
  on: '2026-09-14',
  ...over,
});

describe('applyPainReport (document 09 §3.2)', () => {
  it('effort and DOMS never raise a flag', () => {
    expect(
      applyPainReport(undefined, report({ class: 'NORMALAN_NAPOR', severity: 2 })),
    ).toBeUndefined();
    expect(applyPainReport(undefined, report({ class: 'DOMS', severity: 5 }))).toBeUndefined();
    expect(
      applyPainReport(undefined, report({ class: 'NELAGODNOST', severity: 3 })),
    ).toBeUndefined();
  });

  it('first joint pain is PENDING, a second one on the same joint turns it ACTIVE', () => {
    const first = applyPainReport(undefined, report());
    expect(first).toMatchObject({
      joint: 'knee_l',
      count: 1,
      status: 'PENDING',
      exerciseIds: ['back_squat'],
    });
    const second = applyPainReport(first, report({ on: '2026-09-17', exerciseId: 'step_down' }));
    expect(second).toMatchObject({
      count: 2,
      status: 'ACTIVE',
      setAt: '2026-09-14',
      lastReportAt: '2026-09-17',
    });
    expect(second?.exerciseIds).toEqual(['back_squat', 'step_down']);
  });

  it('a sharp or unusual report is ACTIVE at once and asks for a professional', () => {
    const sharp = applyPainReport(undefined, report({ class: 'OSTAR_ILI_NEOBICAN', severity: 7 }));
    expect(sharp).toMatchObject({ count: 1, status: 'ACTIVE', severity: 7 });
    expect(needsProfessional(sharp as PainFlag)).toBe(true);
  });

  it('a third occurrence asks for a professional and keeps the highest severity', () => {
    let flag = applyPainReport(undefined, report({ severity: 3 }));
    flag = applyPainReport(flag, report({ on: '2026-09-17', severity: 6 }));
    flag = applyPainReport(flag, report({ on: '2026-09-21', severity: 4 }));
    expect(flag).toMatchObject({ count: 3, status: 'ACTIVE', severity: 6 });
    expect(needsProfessional(flag as PainFlag)).toBe(true);
  });

  it('review is due seven days after the flag went ACTIVE, and a clean session clears it', () => {
    const flag = applyPainReport(
      applyPainReport(undefined, report()),
      report({ on: '2026-09-15' }),
    ) as PainFlag;
    expect(dueForReview(flag, '2026-09-18')).toBe(false);
    expect(dueForReview(flag, '2026-09-21')).toBe(true);
    expect(dueForReview({ ...flag, status: 'PENDING' }, '2026-10-01')).toBe(false);
    expect(clearPain(flag, '2026-09-22')).toMatchObject({ status: 'CLEARED', count: 0 });
  });
});

describe('knee red flags (document 09 §5)', () => {
  it('asks five questions and raises the flag on any yes', () => {
    expect(KNEE_RED_FLAG_QUESTIONS).toHaveLength(5);
    expect(KNEE_RED_FLAG_QUESTIONS.map((q) => q.id)).toContain('giving_way');
    expect(raiseRedFlag('knee_l', [], '2026-09-14')).toBeUndefined();
    expect(raiseRedFlag('knee_l', ['giving_way'], '2026-09-14')).toMatchObject({
      joint: 'knee_l',
      answers: ['giving_way'],
      status: 'ACTIVE',
    });
  });

  it('stops everything that loads the knee, keeps the bike', () => {
    expect(redFlagBlocks('SQUAT', 'back_squat')).toBe(true);
    expect(redFlagBlocks('HINGE', 'romanian_deadlift')).toBe(true);
    expect(redFlagBlocks('LUNGE', 'split_squat')).toBe(true);
    expect(redFlagBlocks('CARRY', 'farmer_carry')).toBe(true);
    expect(redFlagBlocks('JUMP', 'box_jump')).toBe(true);
    expect(redFlagBlocks('LOCOMOTION', 'incline_walk')).toBe(true);
    expect(redFlagBlocks('LOCOMOTION', 'bike')).toBe(false);
    expect(redFlagBlocks('HORIZONTAL_PUSH', 'bench_press')).toBe(false);
    expect(redFlagBlocks('HANG', 'dead_hang')).toBe(false);
    expect(redFlagBlocks('CORE', 'dead_bug')).toBe(false);
  });
});
