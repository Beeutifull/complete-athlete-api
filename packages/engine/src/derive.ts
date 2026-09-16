import type { Assessment, ParameterValues } from '@complete-athlete/domain';
import type { TrainingStatus } from './loads.js';
import { e1rm } from './rts.js';
import { zone2Range } from './zone2.js';

export interface DeriveInput {
  assessment: Assessment;
  /** Restrictions from the athlete profile (acl_left, …); they become `flags.restrictions`. */
  restrictions?: readonly string[] | undefined;
  /** For age (Zone 2); without it Zone 2 is omitted and the app works by RPE. */
  birthDate?: string | undefined;
  /**
   * What the assessment week already measured through its sessions (COM-66): the ramps' e1RM
   * and the aerobic test's corrected band. A re-assessment form then only carries what sessions
   * cannot measure — body, movement, the questionnaire — and the same number never enters twice.
   */
  measured?:
    | {
        e1rm?: Readonly<Record<string, number>> | undefined;
        zone2?: { floor: number; ceiling: number } | undefined;
      }
    | undefined;
}

export interface Derived {
  parameterValues: ParameterValues;
  /** clamp(round(breakWeeks / 2), 4, 12) when RETURNING (document 05 §4.1). */
  retrainingWeeks: number | undefined;
  /** Movement tests that ended in PAIN: go to the pain flow (document 09), never become LIMITED flags. */
  painFindings: string[];
  /** Why each headline value came out the way it did; shown to the athlete/coach. */
  reasons: string[];
}

const ageAt = (birthDate: string, on: string): number => {
  const b = new Date(`${birthDate}T00:00:00Z`);
  const d = new Date(`${on}T00:00:00Z`);
  let age = d.getUTCFullYear() - b.getUTCFullYear();
  if (
    d.getUTCMonth() < b.getUTCMonth() ||
    (d.getUTCMonth() === b.getUTCMonth() && d.getUTCDate() < b.getUTCDate())
  )
    age -= 1;
  return age;
};

/**
 * Assessment → the parameters a plan template declares (document 05 §4). Pure: the same
 * derivation runs on the server when the assessment is saved and on the phone for a preview.
 */
export function deriveParameterValues(input: DeriveInput): Derived {
  const a = input.assessment;
  const reasons: string[] = [];
  const painFindings: string[] = [];

  // §3.4 → e1RM per exercise (null results are not parameters). What the form carries wins over
  // what the sessions measured: a ramp entered here was done on purpose, in the assessment.
  const e1rmMap: Record<string, number> = {};
  for (const [exerciseId, value] of Object.entries(input.measured?.e1rm ?? {})) {
    e1rmMap[exerciseId] = value;
    reasons.push(`${exerciseId}: e1RM ${value} iz rampe u nedelji procene`);
  }
  for (const set of a.strength) {
    const value = e1rm(set.kg, set.reps, set.rpe);
    if (value !== null) e1rmMap[set.exerciseId] = value;
    else
      reasons.push(
        `${set.exerciseId}: rampa je stala na RPE ${set.rpe} (< 7), e1RM se izvodi u nedelji 2`,
      );
  }

  // §4.4 mobility flags
  const mobility: string[] = [];
  const m = a.movement;
  if (m.kneeToWall.leftCm < 10) mobility.push('ankle_l');
  if (m.kneeToWall.rightCm < 10) mobility.push('ankle_r');
  if (Math.abs(m.kneeToWall.leftCm - m.kneeToWall.rightCm) > 2) mobility.push('ankle_asym');
  if (m.deepSquat === 'LIMITED') mobility.push('deep_squat');
  if (m.deepSquat === 'PAIN') painFindings.push('deep_squat');
  if (m.stepDown.left === 'LIMITED') mobility.push('step_down_l');
  if (m.stepDown.right === 'LIMITED') mobility.push('step_down_r');
  if (m.stepDown.left === 'PAIN' || m.stepDown.right === 'PAIN') painFindings.push('step_down');
  if (m.shoulderFlexion.left === 'LIMITED' || m.shoulderFlexion.right === 'LIMITED')
    mobility.push('shoulder');
  if (m.shoulderFlexion.left === 'PAIN' || m.shoulderFlexion.right === 'PAIN')
    painFindings.push('shoulder');
  if (m.hipHinge === 'LIMITED') mobility.push('hinge');
  if (m.hipHinge === 'PAIN') painFindings.push('hinge');
  if (
    m.hipRotation90_90 &&
    (m.hipRotation90_90.left === 'LIMITED' || m.hipRotation90_90.right === 'LIMITED')
  )
    mobility.push('hip_rot');
  if (
    m.activeStraightLegRaise &&
    (m.activeStraightLegRaise.left === 'LIMITED' || m.activeStraightLegRaise.right === 'LIMITED')
  )
    mobility.push('hamstring');

  const restrictions = [...(input.restrictions ?? [])];
  const clinicianClearance = [...(a.history?.clinicianClearance ?? [])];

  // §4.1 trainingStatus, first rule that applies
  const h = a.history;
  const bw = a.body.weightKg;
  let status: TrainingStatus;
  let retrainingWeeks: number | undefined;
  const injured = restrictions.length > 0 || painFindings.length > 0 || a.checkIn.pain;
  if (injured && !clinicianClearance.includes('strength')) {
    status = 'REHAB_TRANSITION';
    reasons.push('povreda/bol bez saglasnosti stručnjaka za snagu → REHAB_TRANSITION');
  } else if (!h || h.yearsTraining === '0' || h.yearsTraining === '<1') {
    status = 'BEGINNER';
    reasons.push('manje od godine treninga → BEGINNER');
  } else if (h.breakWeeks >= 8) {
    status = 'RETURNING_AFTER_BREAK';
    retrainingWeeks = Math.min(12, Math.max(4, Math.round(h.breakWeeks / 2)));
    reasons.push(`pauza ${h.breakWeeks} ned ≥ 8 → RETURNING, retrening ${retrainingWeeks} ned`);
  } else if (h.sessionsPerWeekLast12 >= 2) {
    const advanced =
      (e1rmMap.back_squat ?? 0) >= 1.5 * bw &&
      (e1rmMap.bench_press ?? 0) >= 1.0 * bw &&
      (e1rmMap.romanian_deadlift ?? 0) >= 1.5 * bw &&
      a.relative.pullUps >= 8;
    status = advanced ? 'ADVANCED' : 'CONSISTENT';
    reasons.push(
      advanced
        ? 'CONSISTENT i relativni e1RM iznad pragova → ADVANCED'
        : '≥ 2 treninga nedeljno poslednjih 12 nedelja → CONSISTENT',
    );
  } else {
    status = 'RETURNING_AFTER_BREAK';
    reasons.push('ni jedno pravilo iznad → RETURNING');
  }

  // §4.3 Zone 2
  let zone2: ParameterValues['zone2'];
  if (input.birthDate) {
    const range = zone2Range({
      age: ageAt(input.birthDate, a.date),
      restingHr: a.body.restingHr,
      observedMaxHr: a.body.observedMaxHr,
    });
    // Without an aerobic test in the form, the band the assessment week's drift test corrected
    // is the newest word on the ceiling (document 05 §4.3); the formula is only the fallback.
    const corrected = a.aerobic === undefined ? input.measured?.zone2 : undefined;
    zone2 = {
      hrFloor: corrected?.floor ?? range.floor,
      hrCeiling: corrected?.ceiling ?? range.ceiling,
      hrMax: range.hrMax,
      ...(a.body.restingHr !== undefined ? { restingHr: a.body.restingHr } : {}),
      hrSource: a.aerobic?.hrSource ?? 'none',
    };
    reasons.push(
      corrected
        ? `Zone 2 ${corrected.floor}–${corrected.ceiling} bpm iz drift testa u nedelji procene (HRmax ${range.hrMax})`
        : `Zone 2 ${range.floor}–${range.ceiling} bpm (HRmax ${range.hrMax})`,
    );
  } else {
    reasons.push('bez datuma rođenja nema Zone 2 opsega po pulsu; radi se po RPE 3–4');
  }

  // §4.6 + document 11 §9: starting skill levels
  const r = a.relative;
  const pullUpLevel =
    r.pullUps >= 15
      ? 8
      : r.pullUps >= 10
        ? 7
        : r.pullUps >= 5
          ? 6
          : r.pullUps >= 1
            ? 5
            : r.pullUpAssistance
              ? 4
              : 3;
  const hangLevel = r.deadHangSeconds >= 60 ? 3 : r.deadHangSeconds >= 30 ? 2 : 1;
  const lSitLevel =
    r.tuckLSitSeconds >= 30
      ? (r.oneLegLSitSeconds ?? 0) >= 20
        ? 4
        : 3
      : r.tuckLSitSeconds >= 10
        ? 2
        : 1;
  const pushUpLevel = r.pushUps >= 30 ? 4 : r.pushUps >= 20 ? 3 : r.pushUps >= 5 ? 2 : 1;
  const skillLevels = {
    pull_up: pullUpLevel,
    hang: hangLevel,
    l_sit: lSitLevel,
    dip: 1,
    push_up: pushUpLevel,
  };

  // Document 11 §9: the measured hold is the starting work target on the level it maps to.
  const skillTargets: Record<string, number> = {
    dead_hang: r.deadHangSeconds,
    tuck_l_sit: r.tuckLSitSeconds,
    ...(r.oneLegLSitSeconds !== undefined ? { one_leg_l_sit: r.oneLegLSitSeconds } : {}),
  };

  const parameterValues: ParameterValues = {
    e1rm: e1rmMap,
    ...(zone2 ? { zone2 } : {}),
    flags: { mobility, restrictions, clinicianClearance },
    skillLevels,
    skillTargets,
    trainingStatus: status,
    ...(retrainingWeeks !== undefined ? { retrainingWeeks } : {}),
    ...(h?.oldWorkingLoads ? { oldWorkingLoads: h.oldWorkingLoads } : {}),
  };
  return { parameterValues, retrainingWeeks, painFindings, reasons };
}
