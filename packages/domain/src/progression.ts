import { z } from 'zod';
import { SnakeId, StepMode } from './enums.js';

/** RPE value in 0.5 steps, 1–10. */
export const Rpe = z.number().min(1).max(10).multipleOf(0.5);
export type Rpe = z.infer<typeof Rpe>;

/** Inclusive [min, max] with min <= max. */
export const RpeRange = z
  .tuple([Rpe, Rpe])
  .refine(([min, max]) => min <= max, { message: 'rpe range min must be <= max' });
export type RpeRange = z.infer<typeof RpeRange>;

export const RepRange = z
  .tuple([z.number().int().positive(), z.number().int().positive()])
  .refine(([min, max]) => min < max, { message: 'rep range min must be < max' });
export type RepRange = z.infer<typeof RepRange>;

/** Load step: kilograms, next machine pin, next dumbbell pair, or none (document 15 §9.2). */
export const LoadStep = z
  .object({ mode: StepMode, kg: z.number().positive().optional() })
  .refine((s) => (s.mode === 'kg' ? s.kg !== undefined : s.kg === undefined), {
    message: 'kg is required for mode kg and forbidden otherwise',
    path: ['kg'],
  });
export type LoadStep = z.infer<typeof LoadStep>;

/** Pravilo A (document 06 §4). */
const RpeBased = z.object({
  type: z.literal('rpe_based'),
  targetRpe: RpeRange,
  stepKg: z.number().positive(),
  decreasePct: z.number().positive().max(20).default(4),
  maxIncreasePct: z.number().positive().max(20).default(6),
  programmedStep: z.boolean().default(false),
});

/** Pravilo B (document 06 §5). */
const DoubleProgression = z.object({
  type: z.literal('double_progression'),
  repRange: RepRange,
  sets: z.number().int().positive(),
  step: LoadStep,
  maxRpe: Rpe.default(8),
  decreasePct: z.number().positive().max(20).default(4),
});

/** Pravilo C (document 06 §6): seconds for holds, meters for carries. */
const DurationProgression = z
  .object({
    type: z.literal('duration_progression'),
    targetSeconds: z.number().positive().optional(),
    targetMeters: z.number().positive().optional(),
    stepSeconds: z.number().positive().optional(),
    stepMeters: z.number().positive().optional(),
    sets: z.number().int().positive(),
    maxRpe: Rpe.default(8),
    maxSeconds: z.number().positive().optional(),
    maxMeters: z.number().positive().optional(),
    thenStep: LoadStep.optional(),
  })
  .refine((r) => (r.targetSeconds === undefined) !== (r.targetMeters === undefined), {
    message: 'exactly one of targetSeconds or targetMeters is required',
  });

/** Pravilo D (document 06 §7): decided weekly, reads zone2 parameter and zone2Minutes. */
const AerobicZone2 = z.object({
  type: z.literal('aerobic_zone2'),
  sharedPool: z.literal('weekly').default('weekly'),
  weeklyCapPct: z.number().positive().default(15),
  maxMinutesPerSession: z.number().positive().default(60),
  maxRpe: z.number().min(1).max(10).default(4),
});

/** Pravilo E (document 06 §8, document 11). */
const SkillLevel = z.object({
  type: z.literal('skill_level'),
  skillId: SnakeId,
  maxRpe: Rpe.default(8),
});

/** VO2max intervals (document 08 §4.2). */
const Vo2Interval = z.object({
  type: z.literal('vo2_interval'),
  stage: z.enum(['SHORT', 'LONG']),
  hrTargetPct: z.number().min(0.8).max(1),
  sessionsPerWeek: z.number().int().positive().default(1),
  maxSharePct: z.number().positive().max(50).default(20),
});

const None = z.object({ type: z.literal('none') });

export const ProgressionRule = z.discriminatedUnion('type', [
  RpeBased,
  DoubleProgression,
  DurationProgression,
  AerobicZone2,
  SkillLevel,
  Vo2Interval,
  None,
]);
export type ProgressionRule = z.infer<typeof ProgressionRule>;
export type ProgressionRuleInput = z.input<typeof ProgressionRule>;
