import { z } from 'zod';

/** Movement patterns (spec §8, spike COM-8 classification table). */
export const Pattern = z.enum([
  'SQUAT',
  'HINGE',
  'HORIZONTAL_PUSH',
  'VERTICAL_PUSH',
  'HORIZONTAL_PULL',
  'VERTICAL_PULL',
  'LUNGE',
  'CARRY',
  'ROTATION',
  'ANTI_ROTATION',
  'CORE',
  'LOCOMOTION',
  'SPRINT',
  'JUMP',
  'HANG',
]);
export type Pattern = z.infer<typeof Pattern>;

/** Training qualities an exercise develops (document 01 §3). */
export const Quality = z.enum([
  'MAX_STRENGTH',
  'HYPERTROPHY',
  'RELATIVE_STRENGTH',
  'MOBILITY',
  'POWER',
  'AEROBIC',
  'ANAEROBIC',
  'SKILL',
  'TISSUE_TOLERANCE',
]);
export type Quality = z.infer<typeof Quality>;

export const Equipment = z.enum([
  'barbell',
  'rack',
  'bench',
  'dumbbell',
  'cable',
  'machine',
  'pull_up_bar',
  'dip_station',
  'band',
  'kettlebell',
  'box',
  'bike',
  'treadmill',
  'elliptical',
  'rower',
  'bodyweight',
  'landmine',
  'trap_bar',
  'sled',
  'medicine_ball',
  'rings',
]);
export type Equipment = z.infer<typeof Equipment>;

export const Muscle = z.enum([
  'quads',
  'hamstrings',
  'glutes',
  'adductors',
  'calves',
  'lats',
  'upper_back',
  'rear_delts',
  'side_delts',
  'front_delts',
  'chest_upper',
  'chest',
  'triceps',
  'biceps',
  'forearms',
  'core',
  'obliques',
  'erectors',
  'hip_flexors',
]);
export type Muscle = z.infer<typeof Muscle>;

/**
 * Joints an exercise loads (document 09 §3). Side-less on purpose: the library says a back squat
 * loads the knee, while a pain report says which knee. `jointKey` strips the side when they meet.
 */
export const Joint = z.enum(['knee', 'hip', 'low_back', 'shoulder', 'elbow', 'wrist', 'ankle']);
export type Joint = z.infer<typeof Joint>;

/** ACL classification per exercise (spike COM-8). GATED exercises are unlocked only by a gate. */
export const AclClass = z.enum(['SAFE', 'CONDITIONAL', 'GATED']);
export type AclClass = z.infer<typeof AclClass>;

/** Progression rule types (document 06 §12, document 08 §4.2). */
export const ProgressionType = z.enum([
  'rpe_based',
  'double_progression',
  'duration_progression',
  'aerobic_zone2',
  'skill_level',
  'vo2_interval',
  'none',
]);
export type ProgressionType = z.infer<typeof ProgressionType>;

/** How load increases for an exercise (document 10 §6.3, document 15 §9.2). */
export const StepMode = z.enum(['kg', 'pin', 'pair', 'none']);
export type StepMode = z.infer<typeof StepMode>;

/** Section of a session (spec §9). */
export const SectionType = z.enum([
  'WARMUP',
  'SKILL',
  'POWER',
  'MAIN_STRENGTH',
  'ACCESSORY',
  'CALISTHENICS',
  'CORE',
  'CONDITIONING',
  'ZONE_2',
  'MOBILITY',
  'COOLDOWN',
]);
export type SectionType = z.infer<typeof SectionType>;

/** Session type (spec §7). */
export const SessionType = z.enum([
  'STRENGTH',
  'HYPERTROPHY',
  'CALISTHENICS',
  'ZONE_2',
  'VO2MAX',
  'CONDITIONING',
  'ATHLETIC',
  'MOBILITY',
  'YOGA',
  'PILATES',
  'RECOVERY',
]);
export type SessionType = z.infer<typeof SessionType>;

/** Athlete training status (document 05 §4.1). */
export const TrainingStatus = z.enum([
  'BEGINNER',
  'RETURNING_AFTER_BREAK',
  'CONSISTENT',
  'ADVANCED',
  'REHAB_TRANSITION',
]);
export type TrainingStatus = z.infer<typeof TrainingStatus>;

/** Phase of a week within a block (document 15 §3.4, document 06 §3). */
export const Phase = z.enum([
  'CALIBRATION',
  'PROGRESSION',
  'CONSOLIDATION',
  'DELOAD',
  'ASSESSMENT',
]);
export type Phase = z.infer<typeof Phase>;

/** Substitution compatibility (document 09 §7): PUNA / DELIMIČNA / U NUŽDI. */
export const SubstitutionGrade = z.enum(['full', 'partial', 'fallback']);
export type SubstitutionGrade = z.infer<typeof SubstitutionGrade>;

/** Readiness signal derived from the pre-workout check-in (document 05 §6). */
export const ReadinessSignal = z.enum(['NORMAL', 'NO_INCREASE', 'REDUCED']);
export type ReadinessSignal = z.infer<typeof ReadinessSignal>;

/** Movement test result (document 05 §3.3). */
export const TestResult = z.enum(['PASS', 'LIMITED', 'PAIN']);
export type TestResult = z.infer<typeof TestResult>;

/** Stable identifier: lowercase snake_case, e.g. `back_squat`. */
export const SnakeId = z
  .string()
  .regex(/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/, 'must be lowercase snake_case');
export type SnakeId = z.infer<typeof SnakeId>;

/**
 * Default dose written as a compact string (document 10 §1.2):
 * `6`, `8-12`, `30s`, `40m`, `30min`.
 */
export const DoseString = z
  .string()
  .regex(/^(\d+(-\d+)?|\d+s|\d+m|\d+min)$/, 'expected reps, a range, Ns, Nm or Nmin');
export type DoseString = z.infer<typeof DoseString>;
