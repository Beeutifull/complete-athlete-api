import { z } from 'zod';
import { Equipment, SnakeId, TestResult, TrainingStatus } from './enums.js';
import { SemVerString, SessionId, Weekday } from './program.js';
import { Rpe } from './progression.js';

export const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');
export type IsoDate = z.infer<typeof IsoDate>;

const Scale1to5 = z.number().int().min(1).max(5);

/** Pre-workout check-in (document 05 §6): five 1–5 answers plus pain. */
export const CheckIn = z.object({
  sleep: Scale1to5,
  energy: Scale1to5,
  soreness: Scale1to5,
  stress: Scale1to5,
  motivation: Scale1to5,
  pain: z.boolean(),
});
export type CheckIn = z.infer<typeof CheckIn>;

const SideResult = z.object({ left: TestResult, right: TestResult });

/** Movement screen (document 05 §3.3, extended by document 12 §3). */
export const MovementScreen = z.object({
  deepSquat: TestResult,
  kneeToWall: z.object({ leftCm: z.number().nonnegative(), rightCm: z.number().nonnegative() }),
  stepDown: SideResult,
  shoulderFlexion: SideResult,
  hipHinge: TestResult,
  hipRotation90_90: SideResult.optional(),
  activeStraightLegRaise: SideResult.optional(),
});
export type MovementScreen = z.infer<typeof MovementScreen>;

/** Calibration ramp result: the set that stopped at RPE 7–8 (document 05 §3.4). */
export const StrengthCalibration = z.object({
  exerciseId: SnakeId,
  kg: z.number().positive(),
  reps: z.number().int().min(1).max(8),
  rpe: Rpe,
});
export type StrengthCalibration = z.infer<typeof StrengthCalibration>;

export const HrSource = z.enum(['wearable', 'chest_strap', 'manual', 'none']);

/** Submaximal aerobic test (document 05 §3.6). HR fields optional when hrSource is none. */
export const AerobicTest = z
  .object({
    modality: z.enum(['bike', 'incline_walk', 'elliptical', 'rower']),
    targetHr: z.number().int().positive().optional(),
    avgWatts: z.number().positive().optional(),
    avgSpeedKmh: z.number().positive().optional(),
    inclinePct: z.number().nonnegative().optional(),
    hrFirstHalf: z.number().int().positive().optional(),
    hrSecondHalf: z.number().int().positive().optional(),
    rpe: z.number().min(0).max(10),
    hrSource: HrSource,
  })
  .refine(
    (t) =>
      t.hrSource === 'none' ||
      (t.targetHr !== undefined && t.hrFirstHalf !== undefined && t.hrSecondHalf !== undefined),
    { message: 'targetHr, hrFirstHalf and hrSecondHalf are required unless hrSource is none' },
  );
export type AerobicTest = z.infer<typeof AerobicTest>;

/** Full assessment record (document 05). Stored as jsonb, validated on write. */
export const Assessment = z.object({
  date: IsoDate,
  body: z.object({
    weightKg: z.number().positive(),
    waistCm: z.number().positive(),
    circumferences: z.record(z.string(), z.number().positive()).optional(),
    /** Morning resting heart rate; needed for the Karvonen bound of the Zone 2 ceiling (document 05 §4.3). */
    restingHr: z.number().int().min(30).max(120).optional(),
    /** Highest heart rate a wearable has recorded; raises HRmax above the Tanaka estimate. */
    observedMaxHr: z.number().int().min(100).max(230).optional(),
  }),
  movement: MovementScreen,
  /** Empty on a re-assessment whose ramps ran as sessions (COM-66); the engine then reads them from the plan's state. */
  strength: z.array(StrengthCalibration).default([]),
  relative: z.object({
    pullUps: z.number().int().nonnegative(),
    pullUpAssistance: z.string().optional(),
    pushUps: z.number().int().nonnegative(),
    deadHangSeconds: z.number().nonnegative(),
    tuckLSitSeconds: z.number().nonnegative(),
    oneLegLSitSeconds: z.number().nonnegative().optional(),
  }),
  aerobic: AerobicTest.optional(),
  checkIn: CheckIn,
  history: z
    .object({
      yearsTraining: z.enum(['0', '<1', '1-3', '3+']),
      sessionsPerWeekLast12: z.number().int().min(0).max(7),
      breakWeeks: z.number().int().nonnegative(),
      clinicianClearance: z.array(z.string()).default([]),
      /** Working weights before the break, per exercise (document 05 §3.1); feeds Rule F. */
      oldWorkingLoads: z
        .record(SnakeId, z.object({ kg: z.number().positive(), reps: z.number().int().positive() }))
        .optional(),
    })
    .optional(),
});
export type Assessment = z.infer<typeof Assessment>;

/** Parameters a template declares and the assessment fills (document 15 §3.2). */
export const ParameterValues = z.object({
  e1rm: z.record(SnakeId, z.number().positive()),
  zone2: z
    .object({
      hrFloor: z.number().int().positive(),
      hrCeiling: z.number().int().positive(),
      hrMax: z.number().int().positive(),
      restingHr: z.number().int().positive().optional(),
      hrSource: HrSource,
    })
    .refine((zone) => zone.hrFloor < zone.hrCeiling, {
      message: 'hrFloor must be below hrCeiling',
      path: ['hrFloor'],
    })
    .optional(),
  flags: z
    .object({
      mobility: z.array(z.string()).default([]),
      restrictions: z.array(z.string()).default([]),
      clinicianClearance: z.array(z.string()).default([]),
    })
    .default({ mobility: [], restrictions: [], clinicianClearance: [] }),
  skillLevels: z.record(SnakeId, z.number().int().positive()).default({}),
  /**
   * Seconds the assessment measured on a hold, per exercise id (document 11 §9). The work at a
   * level starts here instead of at the ladder's opening dose, so an athlete who already holds
   * 35 s does not spend a week back at 30.
   */
  skillTargets: z.record(SnakeId, z.number().positive()).default({}),
  trainingStatus: TrainingStatus,
  retrainingWeeks: z.number().int().min(0).max(12).optional(),
  oldWorkingLoads: z
    .record(SnakeId, z.object({ kg: z.number().positive(), reps: z.number().int().positive() }))
    .optional(),
});
export type ParameterValues = z.infer<typeof ParameterValues>;

/** Backend-side link between an athlete and a template version (document 15 §2). */
export const ProgramAssignment = z.object({
  athleteId: z.string().min(1),
  templateId: SnakeId,
  templateVersion: SemVerString,
  startDate: IsoDate,
  currentWeekIndex: z.number().int().positive(),
  status: z.enum(['ACTIVE', 'PAUSED', 'COMPLETED']),
  parameterValues: ParameterValues,
  dayMapping: z.record(SessionId, Weekday),
  state: z.record(z.string(), z.unknown()).default({}),
});
export type ProgramAssignment = z.infer<typeof ProgramAssignment>;

/** Athlete profile stored as jsonb on `athletes.profile` (spec §5). Restrictions carry flags like `acl_left`. */
export const AthleteProfile = z.object({
  goals: z.array(z.string()).default([]),
  equipment: z.array(Equipment).default([]),
  /** Flags the plan reacts to (document 15 §3.2 restrictions): acl_left, acl_right, … */
  restrictions: z.array(z.string()).default([]),
  /** Free-text injuries/diagnoses from the questionnaire (document 05 §3.1). */
  injuries: z.array(z.string()).default([]),
  /** What a physiotherapist or doctor has cleared: strength, running, jumping, cutting, landingPrep. */
  clinicianClearance: z.array(z.string()).default([]),
  /**
   * Who wrote each clearance and when. The gates of document 08 §4 exist because they want a
   * professional's opinion, and the API has no clinician role yet: the same token that reads the
   * plan can write `jumping`. Rather than pretend otherwise, every clearance carries its own
   * record, and `SELF` says out loud that the athlete attested it. When a clinician account
   * arrives, the same field carries their name instead.
   */
  clearanceTrail: z
    .record(
      z.string(),
      z.object({
        at: z.iso.datetime({ offset: true }),
        source: z.enum(['SELF', 'CLINICIAN']),
        /** The user who wrote it, so a later account change stays traceable. */
        byUserId: z.uuid().optional(),
        note: z.string().max(500).optional(),
      }),
    )
    .default({}),
  /**
   * Measurements only a clinician or a dedicated test produces, which the gates of document 08 §4
   * read: `lsiQuad`, `lsiHamstring`, `kosAdls`, `grs`, `effusion`, `givingWayLast12mo`,
   * `singleLegSquatControl`, `bilateralLandingPainFree`. A value that is absent stays absent: a
   * gate then reports "not measured" instead of treating the gap as a failure.
   */
  clinicalMeasures: z
    .record(z.string(), z.union([z.number(), z.boolean(), z.string()]))
    .default({}),
});
export type AthleteProfile = z.infer<typeof AthleteProfile>;
export type AthleteProfileInput = z.input<typeof AthleteProfile>;

/**
 * Partial profile for PATCH. Written out instead of `AthleteProfile.partial()` because the
 * defaults on that schema fill missing arrays with `[]`, which would silently wipe fields the
 * caller did not mention (found by a COM-47 test: a patch adding a restriction erased clearance).
 */
export const AthleteProfilePatch = z
  .object({
    goals: z.array(z.string()),
    equipment: z.array(Equipment),
    restrictions: z.array(z.string()),
    injuries: z.array(z.string()),
    clinicianClearance: z.array(z.string()),
    clinicalMeasures: z.record(z.string(), z.union([z.number(), z.boolean(), z.string()])),
  })
  .partial()
  .strict();
export type AthleteProfilePatch = z.infer<typeof AthleteProfilePatch>;
