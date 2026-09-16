import { z } from 'zod';
import { CheckIn, IsoDate } from './athlete.js';
import { Phase, SectionType, SnakeId } from './enums.js';
import { Alternative, SessionId } from './program.js';

import { Rpe } from './progression.js';

/** One logged set. Planned values are copied at resolve time so history is self-contained. */
export const SetLog = z.object({
  setIndex: z.number().int().positive(),
  plannedReps: z.number().int().positive().optional(),
  plannedKg: z.number().nonnegative().optional(),
  plannedSeconds: z.number().positive().optional(),
  plannedMeters: z.number().positive().optional(),
  actualReps: z.number().int().nonnegative().optional(),
  actualKg: z.number().nonnegative().optional(),
  actualSeconds: z.number().nonnegative().optional(),
  actualMeters: z.number().nonnegative().optional(),
  /** Skill test set: false marks reps that broke the strict standard (document 11 §8.4). */
  strict: z.boolean().optional(),
  rpe: Rpe.optional(),
  completed: z.boolean(),
  note: z.string().optional(),
});
export type SetLog = z.infer<typeof SetLog>;

/** A slot after the engine resolved template + athlete parameters (document 15 §6). */
export const ResolvedSlot = z.object({
  exerciseId: SnakeId,
  variant: z.string().optional(),
  sets: z.number().int().positive().optional(),
  reps: z
    .union([
      z.number().int().positive(),
      z.tuple([z.number().int().positive(), z.number().int().positive()]),
    ])
    .optional(),
  seconds: z.number().positive().optional(),
  meters: z.number().positive().optional(),
  minutes: z.number().positive().optional(),
  loadKg: z.number().nonnegative().optional(),
  /** Dose is per side (unilateral exercises: "8 / noga"). */
  perSide: z.boolean().optional(),
  /** Load is per hand (carries, dumbbells). */
  perHand: z.boolean().optional(),
  rpeTarget: z.object({ min: Rpe.optional(), max: Rpe.optional() }).optional(),
  restSec: z.number().int().nonnegative().optional(),
  tempo: z.string().optional(),
  hr: z.tuple([z.number().int().positive(), z.number().int().positive()]).optional(),
  /**
   * VO2max interval block inside an aerobic slot (document 08 §4.2). `minutes` on the slot stays
   * the whole session; this says how much of it is the hard part and what the rest is.
   */
  intervals: z
    .object({
      stage: z.enum(['SHORT', 'LONG']),
      reps: z.number().int().positive(),
      workMinutes: z.number().positive(),
      recoverMinutes: z.number().positive(),
      workHr: z.tuple([z.number().int().positive(), z.number().int().positive()]),
      /** Only the long protocol prescribes a recovery intensity; short recovery is simply easy. */
      recoverHr: z.tuple([z.number().int().positive(), z.number().int().positive()]).optional(),
      /** Work plus recovery, the number the 20% weekly cap limits. */
      minutes: z.number().positive(),
      /** Zone 2 minutes around the block, so the session still adds up. */
      easyMinutes: z.number().nonnegative(),
    })
    .optional(),
  cadence: z.tuple([z.number().int().positive(), z.number().int().positive()]).optional(),
  source: z.string().optional(),
  aclNote: z.string().optional(),
  /** An active pain flag covers this exercise: it is shown with a warning and does not progress (document 09 §4). */
  painFlag: z.boolean().optional(),
  /** Set when this slot is a substitution: the exercise the plan originally asked for (document 09 §7). */
  substitutedFor: SnakeId.optional(),
  /** Why the swap happened, in one sentence for the athlete (document 09 §6). */
  substitutionNote: z.string().optional(),
  /** A pain substitute trains one RPE below target and starts its load from scratch (document 09 §7). */
  rampFromScratch: z.boolean().optional(),
  /** Substitutes the plan allows for this slot, so the app can offer a swap (document 09 §7). */
  alternatives: z.array(Alternative).optional(),
  why: z.string().optional(),
});
export type ResolvedSlot = z.infer<typeof ResolvedSlot>;

export const ResolvedSection = z.object({
  type: SectionType,
  slots: z.array(ResolvedSlot),
});
export type ResolvedSection = z.infer<typeof ResolvedSection>;

/** Which template session a resolved session or a log belongs to. */
export const SessionRef = z.object({
  program: SnakeId,
  block: SnakeId,
  week: z.number().int().positive(),
  session: SessionId,
});
export type SessionRef = z.infer<typeof SessionRef>;

export const ResolvedSession = z.object({
  date: IsoDate,
  template: SessionRef,
  phase: Phase,
  sections: z.array(ResolvedSection).min(1),
});
export type ResolvedSession = z.infer<typeof ResolvedSession>;

/** ISO 8601 timestamp with offset or Z, e.g. 2026-09-14T18:05:00+02:00. */
export const IsoDateTime = z.iso.datetime({ offset: true });
export type IsoDateTime = z.infer<typeof IsoDateTime>;

export const WorkoutStatus = z.enum(['IN_PROGRESS', 'COMPLETED', 'ABANDONED']);
export type WorkoutStatus = z.infer<typeof WorkoutStatus>;

/** Pain reported during a set or an exercise (document 09 pain flow). 0 = none, 10 = worst. */
export const PainReport = z.object({
  joint: z.enum([
    'knee_l',
    'knee_r',
    'hip',
    'low_back',
    'shoulder_l',
    'shoulder_r',
    'elbow',
    'wrist',
    'ankle_l',
    'ankle_r',
    'other',
  ]),
  severity: z.number().int().min(1).max(10),
  note: z.string().optional(),
});
export type PainReport = z.infer<typeof PainReport>;

/**
 * Everything logged for one exercise slot in one workout. `exerciseId` is what was
 * actually performed; `plannedExerciseId` is kept when the engine or the athlete
 * substituted (document 09), so history and progression stay attached to the right slot.
 */
export const ExerciseLog = z
  .object({
    sectionType: SectionType,
    exerciseId: SnakeId,
    plannedExerciseId: SnakeId.optional(),
    variant: z.string().optional(),
    sets: z.array(SetLog).min(1),
    pain: PainReport.optional(),
    note: z.string().optional(),
  })
  .superRefine((log, ctx) => {
    const seen = new Set<number>();
    for (const [i, set] of log.sets.entries()) {
      if (seen.has(set.setIndex)) {
        ctx.addIssue({
          code: 'custom',
          path: ['sets', i, 'setIndex'],
          message: `duplicate setIndex ${set.setIndex}`,
        });
      }
      seen.add(set.setIndex);
    }
  });
export type ExerciseLog = z.infer<typeof ExerciseLog>;

/**
 * One performed (or started) workout. This is the data the engine reads after a session
 * to decide the next prescription (document 06): actual sets and RPE per exercise, the
 * pre-workout check-in, pain and substitutions. It is not part of the plan format
 * (document 15 §8); it is what the app generates.
 */
export const WorkoutLog = z
  .object({
    athleteId: z.string().min(1),
    date: IsoDate,
    template: SessionRef,
    phase: Phase,
    status: WorkoutStatus,
    startedAt: IsoDateTime,
    finishedAt: IsoDateTime.optional(),
    checkIn: CheckIn.optional(),
    exercises: z.array(ExerciseLog),
    note: z.string().optional(),
  })
  .superRefine((log, ctx) => {
    if (log.status === 'COMPLETED' && !log.finishedAt) {
      ctx.addIssue({
        code: 'custom',
        path: ['finishedAt'],
        message: 'required when status is COMPLETED',
      });
    }
    if (log.finishedAt && Date.parse(log.finishedAt) < Date.parse(log.startedAt)) {
      ctx.addIssue({
        code: 'custom',
        path: ['finishedAt'],
        message: 'must not be before startedAt',
      });
    }
    if (log.status === 'COMPLETED' && log.exercises.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['exercises'],
        message: 'a COMPLETED workout has at least one exercise',
      });
    }
  });
export type WorkoutLog = z.infer<typeof WorkoutLog>;
