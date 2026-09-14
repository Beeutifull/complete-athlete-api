import { z } from 'zod';
import {
  Equipment,
  Phase,
  SectionType,
  SessionType,
  SnakeId,
  SubstitutionGrade,
  TrainingStatus,
} from './enums.js';
import { ProgressionRule, RepRange, Rpe, RpeRange } from './progression.js';

export const SemVerString = z
  .string()
  .regex(/^\d+\.\d+\.\d+$/, 'expected semver MAJOR.MINOR.PATCH');
export type SemVerString = z.infer<typeof SemVerString>;

/** Session ids are short uppercase letters (A, Z, B, R, C, W). */
export const SessionId = z.string().regex(/^[A-Z]{1,3}$/);
export type SessionId = z.infer<typeof SessionId>;

export const Weekday = z.enum(['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN']);
export type Weekday = z.infer<typeof Weekday>;

/**
 * What one slot prescribes (document 15 §3.5). Exactly one dose kind
 * (reps | seconds | meters | minutes); either an rpe range or a maxRpe.
 */
export const Prescription = z
  .object({
    sets: z.number().int().positive(),
    reps: z.union([z.number().int().positive(), RepRange]).optional(),
    seconds: z.number().positive().optional(),
    meters: z.number().positive().optional(),
    minutes: z.union([z.number().positive(), z.object({ fromWeek: z.string() })]).optional(),
    rpe: RpeRange.optional(),
    maxRpe: Rpe.optional(),
    restSec: z.number().int().nonnegative().optional(),
    tempo: z
      .string()
      .regex(/^\d+-\d+-\d+(-\d+)?$/)
      .optional(),
    perSide: z.boolean().default(false),
    hr: z.object({ param: z.literal('zone2') }).optional(),
    why: z.string().min(1),
  })
  .superRefine((p, ctx) => {
    const doses = [p.reps, p.seconds, p.meters, p.minutes].filter((d) => d !== undefined).length;
    if (doses !== 1) {
      ctx.addIssue({
        code: 'custom',
        message: 'exactly one of reps, seconds, meters, minutes is required',
      });
    }
    if (p.rpe !== undefined && p.maxRpe !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['maxRpe'],
        message: 'use either rpe range or maxRpe, not both',
      });
    }
  });
export type Prescription = z.infer<typeof Prescription>;

export const Alternative = z.object({ exerciseId: SnakeId, grade: SubstitutionGrade });
export type Alternative = z.infer<typeof Alternative>;

/** The six allowed override conditions (document 15 §3.5). */
export const OverrideCondition = z
  .object({
    flag: z.string().min(1).optional(),
    weekLte: z.number().int().positive().optional(),
    weekGte: z.number().int().positive().optional(),
    status: TrainingStatus.optional(),
    skillLevelGte: z.record(SnakeId, z.number().int().positive()).optional(),
    gateOpen: SnakeId.optional(),
    equipmentMissing: Equipment.optional(),
  })
  .strict()
  .refine((c) => Object.values(c).some((v) => v !== undefined), {
    message: 'condition must set at least one key',
  });
export type OverrideCondition = z.infer<typeof OverrideCondition>;

/**
 * What an override may change (document 15 §3.5). Strict: a misspelled key is a schema
 * error at validation time, not a silent no-op in the gym. The validator checks the merged
 * slot (original + patch) with the same rules as any other slot.
 */
export const SlotPatch = z
  .object({
    exerciseId: SnakeId.optional(),
    variant: z.string().min(1).optional(),
    prescription: Prescription.optional(),
    progression: ProgressionRule.optional(),
    alternatives: z.array(Alternative).optional(),
  })
  .strict()
  .refine((patch) => Object.values(patch).some((v) => v !== undefined), {
    message: 'patch must change at least one field',
  });
export type SlotPatch = z.infer<typeof SlotPatch>;

export const SlotOverride = z.object({
  when: OverrideCondition,
  set: SlotPatch,
});
export type SlotOverride = z.infer<typeof SlotOverride>;

export const ExerciseSlot = z.object({
  exerciseId: SnakeId,
  variant: z.string().min(1).optional(),
  prescription: Prescription,
  progression: ProgressionRule,
  alternatives: z.array(Alternative).default([]),
  overrides: z.array(SlotOverride).default([]),
});
export type ExerciseSlot = z.infer<typeof ExerciseSlot>;

/**
 * Minimal slot inside a shared section (document 15 §3.7): warmup, cooldown and
 * mobility items are logged, never progressed, so they carry a dose and cues only.
 */
export const SharedSlot = z
  .object({
    exerciseId: SnakeId,
    variant: z.string().min(1).optional(),
    sets: z.number().int().positive().default(1),
    reps: z.union([z.number().int().positive(), RepRange]).optional(),
    seconds: z
      .union([z.number().positive(), z.tuple([z.number().positive(), z.number().positive()])])
      .optional(),
    minutes: z.number().positive().optional(),
    perSide: z.boolean().default(false),
    tempo: z
      .string()
      .regex(/^\d+-\d+-\d+(-\d+)?$/)
      .optional(),
    rpe: RpeRange.optional(),
    why: z.string().min(1).optional(),
  })
  .superRefine((slot, ctx) => {
    const doses = [slot.reps, slot.seconds, slot.minutes].filter((d) => d !== undefined).length;
    if (doses !== 1) {
      ctx.addIssue({
        code: 'custom',
        message: 'exactly one of reps, seconds, minutes is required',
      });
    }
  });
export type SharedSlot = z.infer<typeof SharedSlot>;

/**
 * A reusable section body (document 15 §3.7): `general` is the aerobic part of a
 * warmup, `slots` the fixed items, `conditional` items appear only for the listed
 * flags (document 12 §4.4). `flag` accepts alternatives separated by `|`.
 */
export const SharedSection = z.object({
  type: SectionType,
  general: SharedSlot.optional(),
  slots: z.array(SharedSlot).min(1),
  conditional: z
    .array(z.object({ flag: z.string().min(1), slots: z.array(SharedSlot).min(1) }))
    .default([]),
});
export type SharedSection = z.infer<typeof SharedSection>;

/**
 * A section either lists slots inline or references a shared definition.
 * `refEvenWeeks` swaps the shared definition on even block weeks (document 12 §6:
 * mobility variant A in odd weeks, B in even weeks).
 */
export const Section = z
  .object({
    type: SectionType,
    slots: z.array(ExerciseSlot).optional(),
    ref: SnakeId.optional(),
    refEvenWeeks: SnakeId.optional(),
    addIf: z.array(z.object({ flag: z.string().min(1), slot: SharedSlot })).default([]),
  })
  .refine((s) => (s.slots === undefined) !== (s.ref === undefined), {
    message: 'section needs either slots or ref',
  })
  .refine((s) => s.refEvenWeeks === undefined || s.ref !== undefined, {
    message: 'refEvenWeeks requires ref',
    path: ['refEvenWeeks'],
  });
export type Section = z.infer<typeof Section>;

export const SessionTemplate = z.object({
  meta: z.object({
    id: SessionId,
    name: z.string().min(1),
    primaryType: SessionType,
    secondaryTypes: z.array(SessionType).default([]),
    targetMinutes: z.number().int().positive(),
  }),
  sections: z.array(Section).min(1),
});
export type SessionTemplate = z.infer<typeof SessionTemplate>;

/** Only what changes in a given week (document 15 §3.4). */
export const WeekOverride = z.object({
  index: z.number().int().positive(),
  phase: Phase,
  loadFactor: z.number().gt(0).max(1).optional(),
  /** Caps the target RPE of rpe_based slots this week (document 15 §3.4). */
  rpeCap: Rpe.optional(),
  /** Caps maxRpe of accessory (double/duration progression) slots this week (document 08 §2: 7 in weeks 1–2). */
  accessoryRpeCap: Rpe.optional(),
  lastSetRpeCap: Rpe.optional(),
  setsDelta: z.partialRecord(SectionType, z.number().int()).optional(),
  skillSets: z.number().int().positive().optional(),
  zone2Minutes: z.record(SessionId, z.number().int().nonnegative()).optional(),
  /** Exercise/test ids from the library to re-test this week (document 07 §5). */
  retest: z.array(SnakeId).optional(),
});
export type WeekOverride = z.infer<typeof WeekOverride>;

/**
 * Registry of metrics a plan may reference in block entry/exit criteria and gates
 * (documents 08 §3–§4, 15 §3.8, §9.4). The engine implements every entry; a plan
 * cannot ask for a metric that does not exist.
 */
export const CriterionMetric = z.enum([
  'completion',
  'checkin7dAvg',
  'newLimitedFlags',
  'painFlagsActive',
  'painFlag',
  'assessmentCompleted',
  'phaseTransition',
  'weekIndex',
  'deadHangSeconds',
  'zone2MinutesLast2Weeks',
  'hrDriftPct',
  'lsiQuad',
  'lsiHamstring',
  'bilateralLandingPainFree',
  'kosAdls',
  'grs',
  'clinicianClearance',
  'givingWayLast12mo',
  'singleLegSquatControl',
  'effusion',
]);
export type CriterionMetric = z.infer<typeof CriterionMetric>;

export const Criterion = z.object({
  metric: CriterionMetric,
  op: z.enum(['>=', '>', '<=', '<', '==', '!=']).optional(),
  value: z.union([z.number(), z.string(), z.boolean()]).optional(),
  field: z.string().optional(),
  joint: z.array(z.string()).optional(),
  sessions: z.number().int().positive().optional(),
  minMinutes: z.number().positive().optional(),
});
export type Criterion = z.infer<typeof Criterion>;

export const Block = z.object({
  meta: z.object({
    id: SnakeId,
    name: z.string().min(1),
    weeks: z.number().int().positive(),
    goals: z.array(z.string()).default([]),
    notDoing: z.array(z.string()).default([]),
  }),
  type: z.enum(['TRAINING', 'ASSESSMENT']).default('TRAINING'),
  entryCriteria: z.array(Criterion).default([]),
  exitCriteria: z.array(Criterion).default([]),
  weeks: z.array(WeekOverride).default([]),
  sessions: z.array(SessionTemplate).default([]),
});
export type Block = z.infer<typeof Block>;

export const Scheduling = z.object({
  order: z.array(SessionId).min(1),
  minHoursBetweenStrength: z.number().int().positive().default(48),
  weekEnds: Weekday.default('SUN'),
  carryOverMax: z.number().int().nonnegative().default(1),
  dropPriority: z.array(SessionId).default([]),
  defaultDayMapping: z.record(SessionId, Weekday),
  optionalSessions: z
    .array(
      z.object({
        id: SessionId,
        from: z.object({ block: SnakeId, week: z.number().int().positive() }),
        type: SessionType,
        minutes: z.number().int().positive(),
        day: Weekday,
      }),
    )
    .default([]),
});
export type Scheduling = z.infer<typeof Scheduling>;

/** A slot a gate inserts into a session (document 08 §4.3). */
export const GateAddition = z.object({
  session: SessionId,
  section: SectionType,
  afterSection: SectionType.optional(),
  slot: ExerciseSlot,
});
export type GateAddition = z.infer<typeof GateAddition>;

/** A section slot a gate swaps out, e.g. Zone 2 → VO2 intervals (document 08 §4.2). */
export const GateReplacement = z.object({
  session: SessionId,
  section: SectionType,
  with: ExerciseSlot,
});
export type GateReplacement = z.infer<typeof GateReplacement>;

/** What happens when a gate is open (`unlocks`) or stays closed (`ifClosed`). */
export const GateEffect = z
  .object({
    description: z.string().min(1).optional(),
    add: z.array(GateAddition).default([]),
    replace: GateReplacement.optional(),
    remind: z.object({ week: z.number().int().positive(), message: SnakeId }).optional(),
  })
  .strict();
export type GateEffect = z.infer<typeof GateEffect>;

export const Gate = z.object({
  id: SnakeId,
  notBeforeWeek: z.number().int().positive(),
  criteria: z.array(Criterion).min(1),
  unlocks: GateEffect.optional(),
  ifClosed: GateEffect.optional(),
});
export type Gate = z.infer<typeof Gate>;

export const SkillUsage = z.object({
  skillId: SnakeId,
  ladderRef: z.string().min(1),
  sessions: z.array(SessionId).min(1),
  setsByWeek: z.record(z.string(), z.number().int().positive()).optional(),
  notBeforeWeek: z.number().int().positive().optional(),
  unassistedLevelMin: z.number().int().positive().optional(),
});
export type SkillUsage = z.infer<typeof SkillUsage>;

export const ProgramTemplate = z.object({
  meta: z.object({
    id: SnakeId,
    name: z.string().min(1),
    version: SemVerString,
    formatVersion: SemVerString,
    author: z.string().min(1),
    description: z.string().default(''),
    tags: z.array(z.string()).default([]),
  }),
  requirements: z.object({
    targetStatuses: z.array(TrainingStatus).min(1),
    requiredEquipment: z.array(Equipment).default([]),
    optionalEquipment: z.array(Equipment).default([]),
    minDaysPerWeek: z.number().int().min(1).max(7),
    sessionMinutes: z.object({
      min: z.number().int().positive(),
      typical: z.number().int().positive(),
      max: z.number().int().positive(),
    }),
  }),
  parameters: z.object({
    e1rm: z.object({ required: z.array(SnakeId), optional: z.array(SnakeId).default([]) }),
    zone2: z.object({ fields: z.array(z.string()) }).optional(),
    flags: z
      .object({
        mobility: z.array(z.string()).default([]),
        restrictions: z.array(z.string()).default([]),
        clinicianClearance: z.array(z.string()).default([]),
      })
      .optional(),
    skillLevels: z.object({ ladders: z.array(SnakeId) }).optional(),
  }),
  scheduling: Scheduling,
  shared: z.record(SnakeId, SharedSection).default({}),
  skills: z.array(SkillUsage).default([]),
  assessment: z.object({
    protocolRef: z.string().min(1),
    initial: z.boolean().default(true),
    reassessEveryWeeks: z.tuple([z.number().int().positive(), z.number().int().positive()]),
  }),
  blocks: z.array(Block).min(1),
  gates: z.array(Gate).default([]),
});
export type ProgramTemplate = z.infer<typeof ProgramTemplate>;
export type ProgramTemplateInput = z.input<typeof ProgramTemplate>;
