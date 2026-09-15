import { z } from 'zod';
import {
  AclClass,
  DoseString,
  Equipment,
  Joint,
  Muscle,
  Pattern,
  ProgressionType,
  Quality,
  SnakeId,
  StepMode,
} from './enums.js';

/**
 * One exercise in the library (document 10). Referenced everywhere by `id`.
 * Metadata is what the engine uses; cues, mistakes and `why` are for the athlete.
 */
export const Exercise = z
  .object({
    id: SnakeId,
    name: z.string().min(1),
    nameSr: z.string().min(1),
    pattern: Pattern,
    primaryMuscles: z.array(Muscle).min(1),
    secondaryMuscles: z.array(Muscle),
    qualities: z.array(Quality).min(1),
    equipment: z.array(Equipment).min(1),
    unilateral: z.boolean(),
    bodyweight: z.boolean(),
    /**
     * Joints this exercise loads (document 09 §3). A pain flag on a joint reaches every exercise
     * that loads it, not only the one the pain was reported on. Drills carry none: moving a joint
     * through its range is not loading it, and the warmup is what keeps a sore joint usable.
     */
    loadedJoints: z.array(Joint).default([]),
    skill: z.boolean(),
    /** Warmup / mobility drill: logged, never progressed, skipped by substitution search. */
    drill: z.boolean().default(false),
    /** Isolation exercise: carries the nearest pattern but is not a substitute for compound lifts. */
    isolation: z.boolean().default(false),
    /** False when the reference gym lacks the equipment (e.g. rings, sled). */
    available: z.boolean().default(true),
    defaultReps: DoseString,
    progressionType: ProgressionType,
    stepMode: StepMode,
    stepKg: z.number().positive().optional(),
    regressions: z.array(SnakeId),
    progressions: z.array(SnakeId),
    aclClassification: AclClass,
    aclNote: z.string().min(1).optional(),
    cues: z.array(z.string().min(1)),
    mistakes: z.array(z.string().min(1)),
    why: z.string().min(1),
  })
  .superRefine((exercise, ctx) => {
    if (!exercise.drill && exercise.loadedJoints.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['loadedJoints'],
        message: 'loadedJoints is required for every exercise that is not a drill (document 09 §3)',
      });
    }
    if (exercise.aclClassification !== 'SAFE' && !exercise.aclNote) {
      ctx.addIssue({
        code: 'custom',
        path: ['aclNote'],
        message: `aclNote is required when aclClassification is ${exercise.aclClassification}`,
      });
    }
    if (exercise.stepMode === 'kg' && exercise.stepKg === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['stepKg'],
        message: 'stepKg is required when stepMode is kg',
      });
    }
    if (exercise.stepMode !== 'kg' && exercise.stepKg !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['stepKg'],
        message: `stepKg must be omitted when stepMode is ${exercise.stepMode}`,
      });
    }
  });
export type Exercise = z.infer<typeof Exercise>;
export type ExerciseInput = z.input<typeof Exercise>;

/** Lookup used by validators and the engine. */
export type ExerciseIndex = ReadonlyMap<string, Exercise>;

export function indexExercises(exercises: readonly Exercise[]): ExerciseIndex {
  return new Map(exercises.map((exercise) => [exercise.id, exercise]));
}
