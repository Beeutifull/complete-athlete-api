export type DecisionAction =
  | 'INCREASE'
  | 'HOLD'
  | 'DECREASE'
  | 'CALIBRATE'
  | 'DELOAD'
  | 'PAIN_FLOW'
  | 'DEFER';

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
}
