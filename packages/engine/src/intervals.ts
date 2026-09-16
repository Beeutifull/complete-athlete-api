/**
 * VO2max intervals (document 08 §4.2). Document 06 §13 leaves the progression to document 08, and
 * this module is that progression: which protocol the week runs, how much of the week it may take,
 * and when it must give way to plain Zone 2.
 *
 * Everything here is arithmetic over the plan and the athlete's own numbers. Whether intervals are
 * allowed at all is a gate decision (document 08 §4), made before any of this runs.
 */

export type IntervalStage = 'SHORT' | 'LONG';

export interface StageSpec {
  reps: number;
  workMinutes: number;
  recoverMinutes: number;
  /** Work intensity as a share of HRmax. */
  workPct: readonly [number, number];
  /** Recovery intensity for the long protocol; the short one recovers easy, without a target. */
  recoverPct?: number | undefined;
}

/**
 * The two protocols, verbatim from document 08 §4.2. SHORT recovers "lagano" with no target, so it
 * has no `recoverPct`: prescribing a number for easy spinning invites the athlete to chase it.
 */
export const INTERVAL_STAGES: Readonly<Record<IntervalStage, StageSpec>> = {
  SHORT: { reps: 6, workMinutes: 1, recoverMinutes: 2, workPct: [0.9, 1] },
  LONG: { reps: 4, workMinutes: 4, recoverMinutes: 3, workPct: [0.9, 0.95], recoverPct: 0.7 },
};

/** Fewer than this many work intervals is no longer an interval session (assumption). */
export const MIN_INTERVAL_REPS = 2;
/** The plan week that ends the SHORT block; the stage is decided when the next week opens. */
export const INTERVAL_STAGE_WEEK = 10;
/** Below this check-in score the session is Zone 2 of the same length (document 08 §4.2). */
export const INTERVAL_MIN_CHECKIN = 18;
/** A session RPE above this keeps the athlete on SHORT (document 08 §4.2). */
export const INTERVAL_MAX_SESSION_RPE = 8;
/** Joints that make a hard bike effort a bad idea today. */
export const LOWER_BODY_JOINTS = ['knee', 'hip', 'ankle', 'low_back'] as const;

/** Total minutes an interval block takes, recovery included: what the 20% cap measures. */
export function intervalMinutes(spec: StageSpec, reps: number): number {
  return reps * (spec.workMinutes + spec.recoverMinutes);
}

export interface IntervalPlan {
  stage: IntervalStage;
  reps: number;
  workMinutes: number;
  recoverMinutes: number;
  /** Heart rate band for the work intervals, in bpm. */
  workHr: [number, number];
  /** Band for the recovery of the long protocol; absent when recovery is simply easy. */
  recoverHr?: [number, number] | undefined;
  /** Work plus recovery. */
  minutes: number;
  /** Zone 2 minutes left in the session around the interval block. */
  easyMinutes: number;
  /** One sentence for the athlete, and the record of what the cap did. */
  reason: string;
}

export interface IntervalInput {
  stage: IntervalStage;
  hrMax: number;
  /** Total aerobic minutes this session (document 08 §7.2: 35–45 in session C). */
  sessionMinutes: number;
  /** Everything the plan asks the athlete to do aerobically this week. */
  weeklyAerobicMinutes: number;
  /** Share of the weekly aerobic time interval work may take (document 08 §4.2). */
  maxSharePct: number;
}

/**
 * The dose for today, or nothing when the cap leaves too little to be an interval session.
 *
 * The cap is the reason this is not a constant: document 08 §4.2 limits interval time to a share
 * of the **week**, so a light week shortens the session instead of letting the hard part grow to
 * half the athlete's aerobic work. Cutting reps is the only variable — the protocol's own work and
 * recovery lengths are what make it a VO2max session.
 */
export function planIntervals(input: IntervalInput): IntervalPlan | null {
  const spec = INTERVAL_STAGES[input.stage];
  const perRep = spec.workMinutes + spec.recoverMinutes;
  const weeklyCap = Math.floor((input.weeklyAerobicMinutes * input.maxSharePct) / 100);
  const room = Math.min(weeklyCap, input.sessionMinutes);
  const reps = Math.min(spec.reps, Math.floor(room / perRep));
  if (reps < MIN_INTERVAL_REPS) return null;

  const minutes = intervalMinutes(spec, reps);
  const workHr: [number, number] = [
    Math.round(input.hrMax * spec.workPct[0]),
    Math.round(input.hrMax * spec.workPct[1]),
  ];
  const trimmed = reps < spec.reps;
  return {
    stage: input.stage,
    reps,
    workMinutes: spec.workMinutes,
    recoverMinutes: spec.recoverMinutes,
    workHr,
    ...(spec.recoverPct !== undefined
      ? {
          recoverHr: [
            Math.round(input.hrMax * spec.recoverPct * 0.95),
            Math.round(input.hrMax * spec.recoverPct),
          ] as [number, number],
        }
      : {}),
    minutes,
    easyMinutes: Math.max(input.sessionMinutes - minutes, 0),
    reason: trimmed
      ? `${reps} × ${spec.workMinutes} min umesto ${spec.reps}: intervali smeju najviše ${input.maxSharePct}% nedeljnog aerobnog vremena (${weeklyCap} min ove nedelje).`
      : `${reps} × ${spec.workMinutes} min @ ${workHr[0]}–${workHr[1]} bpm / ${spec.recoverMinutes} min oporavka; ostatak sesije je Zone 2.`,
  };
}

export interface IntervalReadiness {
  /** Today's check-in, when the athlete has already started the session. */
  checkInScore?: number | undefined;
  /** Joints with a standing pain flag. */
  painJoints: readonly string[];
  /** A red flag on the knee (spike COM-8). */
  kneeRedFlag: boolean;
}

/**
 * Whether today is a day for intervals (document 08 §4.2). The fallback is never "no cardio": it
 * is Zone 2 of the same length, so the aerobic week stays intact while the hard part waits.
 */
export function intervalsToday(input: IntervalReadiness): { ok: boolean; reason: string } {
  if (input.kneeRedFlag) {
    return {
      ok: false,
      reason: 'Crvena zastavica na kolenu: danas Zone 2 iste dužine, bez intervala.',
    };
  }
  const lower = input.painJoints.filter((joint) =>
    LOWER_BODY_JOINTS.some((part) => joint.startsWith(part)),
  );
  if (lower.length > 0) {
    return {
      ok: false,
      reason: `Aktivan bol (${lower.join(', ')}): danas Zone 2 iste dužine, bez intervala.`,
    };
  }
  if (input.checkInScore !== undefined && input.checkInScore < INTERVAL_MIN_CHECKIN) {
    return {
      ok: false,
      reason: `Check-in ${input.checkInScore} ispod ${INTERVAL_MIN_CHECKIN}: danas Zone 2 iste dužine, bez intervala.`,
    };
  }
  return { ok: true, reason: 'Intervalna sesija po planu.' };
}

export interface StageInput {
  stage: IntervalStage;
  /** Interval sessions of the SHORT block, one entry per session that was planned. */
  sessions: readonly { completed: boolean; rpe: number | null }[];
  /** How many of them the plan asked for (document 08 §4.2: one per week, weeks 9 and 10). */
  planned: number;
  kneeFlag: boolean;
}

/**
 * SHORT → LONG at the end of week 10 (document 08 §4.2). Three conditions, all of them: both
 * sessions done, neither above RPE 8, and no knee flag. A session nobody logged an RPE for is not
 * evidence that it was easy, so it does not promote either.
 */
export function decideStage(input: StageInput): { stage: IntervalStage; reason: string } {
  if (input.stage === 'LONG') {
    return { stage: 'LONG', reason: 'Duži intervali su već u planu.' };
  }
  if (input.kneeFlag) {
    return { stage: 'SHORT', reason: 'Koleno je pod flagom: kratki intervali ostaju.' };
  }
  const done = input.sessions.filter((s) => s.completed);
  if (done.length < input.planned) {
    return {
      stage: 'SHORT',
      reason: `Urađeno ${done.length} od ${input.planned} kratkih intervalnih sesija: ostajemo na kratkim.`,
    };
  }
  const hard = done.filter((s) => s.rpe === null || s.rpe > INTERVAL_MAX_SESSION_RPE);
  if (hard.length > 0) {
    return {
      stage: 'SHORT',
      reason: hard.some((s) => s.rpe === null)
        ? 'Nema zabeleženog RPE za svaku intervalnu sesiju: kratki intervali ostaju dok ne znamo kako su prošle.'
        : `RPE sesije iznad ${INTERVAL_MAX_SESSION_RPE}: kratki intervali ostaju.`,
    };
  }
  return {
    stage: 'LONG',
    reason: `Obe kratke sesije završene na RPE ≤ ${INTERVAL_MAX_SESSION_RPE}: prelazimo na 4 × 4 min.`,
  };
}
