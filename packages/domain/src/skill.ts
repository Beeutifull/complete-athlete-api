import { z } from 'zod';
import { ProgressionType, SnakeId } from './enums.js';
import { RepRange, Rpe } from './progression.js';

/** Measurable criterion for entering or leaving a level (document 11 §1). */
export const LevelCriterion = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }),
  z.object({
    kind: z.literal('reps'),
    value: z.number().int().positive(),
    strict: z.boolean().default(true),
    note: z.string().optional(),
  }),
  z.object({
    kind: z.literal('seconds'),
    value: z.number().positive(),
    note: z.string().optional(),
  }),
  z.object({
    kind: z.literal('load'),
    exerciseId: SnakeId,
    kg: z.number().positive(),
    reps: z.number().int().positive(),
    note: z.string().optional(),
  }),
]);
export type LevelCriterion = z.infer<typeof LevelCriterion>;

export const LevelWork = z.object({
  sets: z.number().int().positive(),
  reps: z.union([z.number().int().positive(), RepRange, z.literal('to_rir_2')]).optional(),
  seconds: z.number().positive().optional(),
  /** Increase per step for `duration_progression` levels (document 11: +5 s, L-sit 2–3 s). */
  stepSeconds: z.number().positive().default(5),
  maxRpe: Rpe.default(8),
  perWeek: z.tuple([z.number().int().positive(), z.number().int().positive()]),
});
export type LevelWork = z.infer<typeof LevelWork>;

export const SkillLevel = z.object({
  levelId: z.number().int().positive(),
  name: z.string().min(1),
  exerciseId: SnakeId,
  entry: LevelCriterion,
  exit: LevelCriterion,
  work: LevelWork,
  /**
   * A level that checks position rather than training it (document 11 §3, dip level 1): one
   * passed test at or under `work.maxRpe` moves the athlete up, with no second confirmation
   * and no two-session settling window.
   */
  screening: z.boolean().default(false),
  workRule: ProgressionType,
  typicalWeeks: z.tuple([z.number().int().positive(), z.number().int().positive()]).optional(),
});
export type SkillLevel = z.infer<typeof SkillLevel>;

function criteriaMatch(a: LevelCriterion, b: LevelCriterion): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'none' || b.kind === 'none') return true;
  if (a.kind === 'load' && b.kind === 'load')
    return a.exerciseId === b.exerciseId && a.kg === b.kg && a.reps === b.reps;
  return 'value' in a && 'value' in b && a.value === b.value;
}

/** A skill ladder (document 11). Exit of level N must equal entry of level N+1. */
export const SkillLadder = z
  .object({
    skillId: SnakeId,
    name: z.string().min(1),
    levels: z.array(SkillLevel).min(1),
  })
  .superRefine((ladder, ctx) => {
    ladder.levels.forEach((level, i) => {
      const previous = ladder.levels[i - 1];
      if (!previous) return;
      if (level.levelId !== previous.levelId + 1) {
        ctx.addIssue({
          code: 'custom',
          path: ['levels', i, 'levelId'],
          message: 'level ids must be consecutive',
        });
      }
      if (!criteriaMatch(previous.exit, level.entry)) {
        ctx.addIssue({
          code: 'custom',
          path: ['levels', i, 'entry'],
          message: `entry of level ${level.levelId} must equal exit of level ${previous.levelId}`,
        });
      }
    });
  });
export type SkillLadder = z.infer<typeof SkillLadder>;
