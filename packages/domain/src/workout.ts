import { z } from 'zod';
import { IsoDate } from './athlete.js';
import { Phase, SectionType, SnakeId } from './enums.js';
import { SessionId } from './program.js';
import { Rpe } from './progression.js';

/** One logged set. Planned values are copied at resolve time so history is self-contained. */
export const SetLog = z.object({
  setIndex: z.number().int().positive(),
  plannedReps: z.number().int().positive().optional(),
  plannedKg: z.number().nonnegative().optional(),
  plannedSeconds: z.number().positive().optional(),
  actualReps: z.number().int().nonnegative().optional(),
  actualKg: z.number().nonnegative().optional(),
  actualSeconds: z.number().nonnegative().optional(),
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
  perHand: z.boolean().optional(),
  rpeTarget: z.object({ min: Rpe.optional(), max: Rpe.optional() }).optional(),
  restSec: z.number().int().nonnegative().optional(),
  tempo: z.string().optional(),
  hr: z.tuple([z.number().int().positive(), z.number().int().positive()]).optional(),
  cadence: z.tuple([z.number().int().positive(), z.number().int().positive()]).optional(),
  source: z.string().optional(),
  aclNote: z.string().optional(),
  why: z.string().optional(),
});
export type ResolvedSlot = z.infer<typeof ResolvedSlot>;

export const ResolvedSection = z.object({
  type: SectionType,
  slots: z.array(ResolvedSlot),
});
export type ResolvedSection = z.infer<typeof ResolvedSection>;

export const ResolvedSession = z.object({
  date: IsoDate,
  template: z.object({
    program: SnakeId,
    block: SnakeId,
    week: z.number().int().positive(),
    session: SessionId,
  }),
  phase: Phase,
  sections: z.array(ResolvedSection).min(1),
});
export type ResolvedSession = z.infer<typeof ResolvedSession>;
