import { calibrationStep } from './calibration.js';
import type { Decision } from './decision.js';
import { DELOAD_SET_FACTOR, deloadDecision } from './deload.js';
import { incrementFor, type RoundingOptions, type Step } from './rounding.js';
import { ruleA } from './rules/rule-a.js';
import { ruleB } from './rules/rule-b.js';
import { ruleC } from './rules/rule-c.js';
import { ruleE, type SkillLevelSpec, type SkillState } from './rules/rule-e.js';
import { type RetrainingInput, retrainingStep } from './rules/rule-f.js';
import { type ActualSet, fmt } from './session.js';

export type Phase = 'CALIBRATION' | 'PROGRESSION' | 'CONSOLIDATION' | 'DELOAD' | 'ASSESSMENT';
export type Readiness = 'NORMAL' | 'NO_INCREASE' | 'REDUCED';

/** The progression rule of the slot (structural mirror of domain ProgressionRule). */
export type Rule =
  | {
      type: 'rpe_based';
      targetRpe: readonly [number, number];
      stepKg: number;
      decreasePct?: number | undefined;
      maxIncreasePct?: number | undefined;
      programmedStep?: boolean | undefined;
    }
  | {
      type: 'double_progression';
      repRange: readonly [number, number];
      sets: number;
      maxRpe?: number | undefined;
      decreasePct?: number | undefined;
    }
  | {
      type: 'duration_progression';
      targetSeconds?: number | undefined;
      targetMeters?: number | undefined;
      stepSeconds?: number | undefined;
      stepMeters?: number | undefined;
      sets: number;
      maxRpe?: number | undefined;
      maxSeconds?: number | undefined;
      maxMeters?: number | undefined;
      thenStep?: Step | undefined;
    }
  | { type: 'skill_level'; skillId: string; maxRpe?: number | undefined }
  | { type: 'aerobic_zone2' | 'vo2_interval' | 'none' };

export interface DecideInput {
  rule: Rule;
  phase: Phase;
  /** Pain flag on this exercise or a joint it loads (document 09). */
  pain: boolean;
  readiness: Readiness;
  session: {
    currentKg: number;
    /** Fixed count or [min, max]. */
    plannedReps: number | readonly [number, number];
    sets: readonly ActualSet[];
    step: Step;
    rounding?: RoundingOptions | undefined;
    /** Rule C: the running target from the state, when it has moved past the prescription. */
    targetDuration?: number | undefined;
  };
  /** Required in CALIBRATION: the week's planned RPE. */
  calibration?: { plannedRpe: number } | undefined;
  /** Sets kept in a deload week; document 13 §4 fixes it at 0.65, the plan may override. */
  deload?: { setFactor?: number | undefined } | undefined;
  /**
   * Rule F (document 06 §9): present only for RETURNING athletes with a known old working weight.
   * Replaces Rule A's programmed step with the weekly step that closes the gap.
   */
  retraining?: Omit<RetrainingInput, 'stepKg' | 'increment'> | undefined;
  /** Required for `skill_level`: the ladder from the content and the athlete's place on it. */
  skill?:
    | {
        ladder: readonly SkillLevelSpec[];
        state: SkillState;
        /** Plan week of the finished session; the promotion window is two of them. */
        weekIndex: number;
        /** False under REDUCED, in a deload, or with a pain flag (document 11 §8.6). */
        testable?: boolean | undefined;
      }
    | undefined;
}

/** @deprecated document 13 §4 replaced these with the rule-aware response in `deload.ts`. */
export const DELOAD_DEFAULT_VOLUME_PCT = 35;

/**
 * Order of decision (document 06 §3): pain → calibration → deload → rule by type → readiness.
 * Never throws for a valid input: rules not yet in the engine return DEFER.
 */
export function decide(input: DecideInput): Decision {
  const { session } = input;
  const cur = session.currentKg;

  if (input.pain) {
    return {
      action: 'PAIN_FLOW',
      reason: 'Prijavljen bol na ovoj vežbi. Ide u pain flow, progresija se danas ne primenjuje.',
    };
  }

  // Calibration is about load (document 05 §5): it has nothing to say to a bodyweight hold,
  // a skill ladder or an aerobic block, which keep running on their own rules in weeks 1–2.
  const calibratable = input.rule.type === 'rpe_based' || input.rule.type === 'double_progression';
  if (input.phase === 'CALIBRATION' && calibratable) {
    const plannedRpe = input.calibration?.plannedRpe;
    if (plannedRpe === undefined) {
      return {
        action: 'DEFER',
        nextKg: cur,
        reason: 'Kalibracija traži planirani RPE nedelje; bez njega težina ostaje ista.',
      };
    }
    return applyReadiness(
      calibrationStep({
        currentKg: cur,
        plannedRpe,
        sets: session.sets,
        step: session.step,
        rounding: session.rounding,
      }),
      input.readiness,
      cur,
    );
  }

  if (input.phase === 'DELOAD') {
    const decision = deloadDecision({
      rule: input.rule,
      currentKg: cur,
      step: session.step,
      rounding: session.rounding,
    });
    return { ...decision, volumeFactorToday: input.deload?.setFactor ?? DELOAD_SET_FACTOR };
  }

  if (input.phase === 'ASSESSMENT') {
    return {
      action: 'DEFER',
      nextKg: cur,
      reason: 'Nedelja procene: težine postavlja ponovna procena, ne progresija.',
    };
  }

  let decision: Decision;
  switch (input.rule.type) {
    case 'rpe_based': {
      const plannedReps =
        typeof session.plannedReps === 'number' ? session.plannedReps : session.plannedReps[0];
      const stepKg = input.retraining
        ? retrainingStep({
            ...input.retraining,
            stepKg: input.rule.stepKg,
            increment: incrementFor(session.step, session.rounding) ?? 2.5,
          }).stepKg
        : input.rule.stepKg;
      decision = ruleA(
        { ...input.rule, stepKg },
        {
          currentKg: cur,
          plannedReps,
          sets: session.sets,
          step: session.step,
          rounding: session.rounding,
        },
      );
      if (input.retraining && stepKg !== input.rule.stepKg && decision.action === 'INCREASE') {
        decision = {
          ...decision,
          reason: `${decision.reason} Korak je veći jer si pre pauze dizao ${fmt(input.retraining.oldWorkingKg)} kg (Pravilo F).`,
        };
      }
      break;
    }
    case 'double_progression':
      decision = ruleB(input.rule, {
        currentKg: cur,
        sets: session.sets,
        step: session.step,
        rounding: session.rounding,
      });
      break;
    case 'duration_progression': {
      const { type: _type, ...params } = input.rule;
      const isDistance = params.targetMeters !== undefined;
      const target = session.targetDuration;
      decision = ruleC(
        {
          ...params,
          ...(target !== undefined
            ? isDistance
              ? { targetMeters: target }
              : { targetSeconds: target }
            : {}),
        },
        {
          currentKg: cur,
          sets: session.sets,
          step: session.step,
          rounding: session.rounding,
        },
      );
      break;
    }
    case 'skill_level': {
      if (!input.skill) {
        decision = {
          action: 'DEFER',
          reason: `Lestvica ${input.rule.skillId} nije učitana; nivo ostaje isti.`,
        };
        break;
      }
      decision = ruleE(
        {
          skillId: input.rule.skillId,
          ladder: input.skill.ladder,
          state: {
            ...input.skill.state,
            // the target the athlete actually saw today wins over the ladder's opening dose
            targetSeconds: input.skill.state.targetSeconds ?? session.targetDuration,
          },
          weekIndex: input.skill.weekIndex,
          testable: input.skill.testable ?? input.readiness !== 'REDUCED',
          ...(input.rule.maxRpe !== undefined ? { maxRpe: input.rule.maxRpe } : {}),
        },
        {
          currentKg: cur,
          sets: session.sets,
          step: session.step,
          rounding: session.rounding,
        },
      );
      break;
    }
    case 'aerobic_zone2':
      // The decision unit for Zone 2 is the week, not the session (document 06 §7).
      decision = {
        action: 'HOLD',
        reason:
          'Aerobni minuti ulaze u nedeljni zbir. Doza za sledeću nedelju se računa na kraju ove.',
      };
      break;
    case 'vo2_interval':
      // Same for intervals: the protocol changes at the end of the SHORT block, not per session
      // (document 08 §4.2). Nothing about today's sets moves it.
      decision = {
        action: 'HOLD',
        reason: 'Intervalna sesija je odrađena. Protokol se menja na kraju kratkog bloka.',
      };
      break;
    default:
      decision = {
        action: 'DEFER',
        nextKg: cur,
        reason: `Pravilo ${input.rule.type} stiže u sledećoj fazi engine-a; težina ostaje ${fmt(cur)} kg.`,
      };
  }
  return applyReadiness(decision, input.readiness, cur);
}

/**
 * Readiness only lowers (document 05 §6, 06 §3): NO_INCREASE turns an earned INCREASE into HOLD;
 * REDUCED holds the load and cuts today's volume by 30%; a session done under REDUCED is not a miss.
 */
export function applyReadiness(
  decision: Decision,
  readiness: Readiness,
  currentKg: number,
): Decision {
  if (readiness === 'NORMAL') return decision;
  if (readiness === 'NO_INCREASE') {
    if (decision.action !== 'INCREASE') return decision;
    return {
      ...decision,
      action: 'HOLD',
      nextKg: currentKg,
      readinessOverrode: 'INCREASE',
      reason: `Sesija je zaslužila povećanje, ali današnji check-in kaže ne. Ostajemo na ${fmt(currentKg)} kg.`,
    };
  }
  // REDUCED
  const overrode =
    decision.action === 'INCREASE' || decision.action === 'DECREASE' ? decision.action : undefined;
  const reason =
    overrode === 'INCREASE'
      ? `Sesija je zaslužila povećanje, ali check-in je slab: ostajemo na ${fmt(currentKg)} kg, danas −30% serija.`
      : overrode === 'DECREASE'
        ? `Slab check-in, pa se današnji rezultat ne računa kao promašaj. Ostajemo na ${fmt(currentKg)} kg, danas −30% serija.`
        : `${decision.reason} Check-in slab: danas −30% serija.`;
  return {
    ...decision,
    action:
      decision.action === 'INCREASE' || decision.action === 'DECREASE' ? 'HOLD' : decision.action,
    nextKg:
      decision.action === 'INCREASE' || decision.action === 'DECREASE'
        ? currentKg
        : decision.nextKg,
    volumeFactorToday: 0.7,
    ...(overrode ? { readinessOverrode: overrode } : {}),
    reason,
  };
}
