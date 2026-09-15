export type DecisionAction =
  | 'INCREASE'
  | 'HOLD'
  | 'DECREASE'
  | 'CALIBRATE'
  | 'DELOAD'
  | 'PAIN_FLOW'
  | 'DEFER'
  /** Rule C at its ceiling, or Rule E moving up a skill ladder (documents 06 §6, §8). */
  | 'PROGRESS_LEVEL'
  /** Rule E: the level's entry criterion was missed in two consecutive tests. */
  | 'REGRESS_LEVEL';

/** What the engine tells the app after a session, for one exercise (document 06 §2, §11). */
export interface Decision {
  action: DecisionAction;
  /** Rounded load for the next session; absent for bodyweight work or when the load is unchanged and unknown. */
  nextKg?: number | undefined;
  /** Double progression: reps to aim for per set next time. */
  targetReps?: number[] | undefined;
  /** Rule A: skip the programmed weekly step for this many weeks. */
  freezeProgrammedStepWeeks?: number | undefined;
  /** Readiness REDUCED / deload: multiply today's working sets by this. */
  volumeFactorToday?: number | undefined;
  /** What happened → what we do → why; ≤ 20 words, with numbers (document 06 §11). */
  reason: string;
  /** Set when the check-in turned an earned INCREASE into HOLD, so the UI shows both facts. */
  readinessOverrode?: 'INCREASE' | 'DECREASE' | undefined;
  /** Average RPE of the working sets, when any was rated. */
  avgRpe?: number | undefined;
  /** True when that average landed above the target range; the Rule F stop counter reads it. */
  aboveTarget?: boolean | undefined;
  /** Calibration only: average actual RPE − planned RPE (document 05 §5). */
  calibrationDelta?: number | undefined;
  /** Rule C: seconds or metres to aim for next time. */
  targetDuration?: number | undefined;
  /** Rule E: the level to train at next time (document 06 §8). */
  nextSkillLevel?: number | undefined;
  /** Rule E: the ladder the decision belongs to. */
  skillId?: string | undefined;
  /** Rule E: what the test set showed, so `recordDecision` can move the two counters. */
  skillTest?: { tested: boolean; value: number; exitMet: boolean; entryMet: boolean } | undefined;
  /** Rule D: Zone 2 minutes per session id for the coming week (document 06 §7). */
  nextZone2Minutes?: Record<string, number> | undefined;
}
