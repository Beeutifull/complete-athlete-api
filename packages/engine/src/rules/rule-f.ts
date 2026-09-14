import { roundLoad } from '../rounding.js';

export interface RetrainingInput {
  /** Working weight before the break, for this exercise (document 05 §3.1 questionnaire). */
  oldWorkingKg: number;
  /** Working weight at the end of calibration (week 2). */
  week2Kg: number;
  /** clamp(round(break weeks / 2), 4, 12) from document 05 §4.1. */
  retrainingWeeks: number;
  /** Default step of the rule (5 barbell lower body, 2.5 upper). */
  stepKg: number;
  /** Rounding increment for the step (2.5 for barbells). */
  increment?: number | undefined;
  /** How many consecutive weekly steps landed above the target RPE range. */
  consecutiveWeeksOverTarget?: number | undefined;
}

export interface RetrainingStep {
  /** Weekly step Rule A should use when it says INCREASE; equals stepKg when Rule F is inactive. */
  stepKg: number;
  /** False once three consecutive weekly steps overshot the target: retraining is over. */
  active: boolean;
  /** Unrounded weekly gap the old weight implies. */
  weeklyGapKg: number;
}

export const RULE_F_STOP_AFTER_WEEKS_OVER_TARGET = 3;

/**
 * Rule F (document 06 §9): during retraining the plan knows the old working weight, so the
 * weekly programmed step closes the gap linearly over the retraining window instead of
 * crawling at the default step. Only applies when Rule A already decided INCREASE; ends after
 * three consecutive weekly steps that landed above the target RPE.
 */
export function retrainingStep(input: RetrainingInput): RetrainingStep {
  const increment = input.increment ?? 2.5;
  const weeksLeft = Math.max(input.retrainingWeeks - 1, 1);
  const weeklyGapKg = (input.oldWorkingKg - input.week2Kg) / weeksLeft;
  const over = input.consecutiveWeeksOverTarget ?? 0;
  const active = over < RULE_F_STOP_AFTER_WEEKS_OVER_TARGET && weeklyGapKg > 0;
  if (!active) return { stepKg: input.stepKg, active: false, weeklyGapKg };
  const rounded = roundLoad(weeklyGapKg, increment);
  return { stepKg: Math.max(input.stepKg, rounded), active: true, weeklyGapKg };
}
