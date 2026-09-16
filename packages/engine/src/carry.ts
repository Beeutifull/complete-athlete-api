import type { PainFlag, RedFlag } from './pain.js';
import type { SkillState } from './rules/rule-e.js';
import type { AssignmentState } from './state.js';

/**
 * Some of what the engine reads belongs to the body, not to the plan (COM-67). A knee that hurts
 * keeps hurting when a new program starts, and a pull-up ladder does not fall back to level 1
 * because the last block ended. Those three — pain flags, red flags and skill levels — live in
 * the athlete's own state document; everything else in `AssignmentState` describes this plan and
 * dies with it.
 *
 * The engine keeps working on one merged object, because a decision needs the load and the pain
 * flag in the same place. This module is the seam: `withCarry` merges on read, `carryOf` and
 * `planOf` split on write.
 */
export const ATHLETE_STATE_VERSION = 1;

/**
 * The part of the state that follows the athlete from one plan to the next. A type alias, not an
 * interface, so it can be handed to the repository as the JSON document it is.
 */
export type CarryState = {
  version: number;
  /** Pain flags per joint that outlive a session (document 09 §3.2) — and a plan. */
  pain?: Record<string, PainFlag> | undefined;
  /** Red flags per joint; only a clinician clears them (document 09 §5), never a new program. */
  redFlags?: Record<string, RedFlag> | undefined;
  /** Level and test counters per skill ladder (document 06 §8, document 11 §8). */
  skills?: Record<string, SkillState> | undefined;
};

export function emptyCarry(): CarryState {
  return { version: ATHLETE_STATE_VERSION };
}

/** Reads a stored athlete state of any past version into the current shape. */
export function readCarry(raw: unknown): CarryState {
  if (!raw || typeof raw !== 'object') return emptyCarry();
  const s = raw as Partial<CarryState>;
  return {
    version: ATHLETE_STATE_VERSION,
    ...(s.pain ? { pain: s.pain } : {}),
    ...(s.redFlags ? { redFlags: s.redFlags } : {}),
    ...(s.skills ? { skills: s.skills } : {}),
  };
}

/**
 * The object the engine works on: this plan's state with the athlete's own facts written over it.
 * The three keys are set unconditionally, so a stale copy left in an assignment document written
 * before the split cannot win over what the athlete record says now.
 */
export function withCarry(state: AssignmentState, carry: CarryState): AssignmentState {
  return {
    ...state,
    pain: carry.pain,
    redFlags: carry.redFlags,
    skills: carry.skills,
  };
}

/** What goes back into `athletes.state`. */
export function carryOf(state: AssignmentState): CarryState {
  return {
    version: ATHLETE_STATE_VERSION,
    ...(state.pain ? { pain: state.pain } : {}),
    ...(state.redFlags ? { redFlags: state.redFlags } : {}),
    ...(state.skills ? { skills: state.skills } : {}),
  };
}

/** What goes back into `program_assignments.state`: the plan's own state, and nothing else. */
export function planOf(state: AssignmentState): AssignmentState {
  const { pain: _pain, redFlags: _redFlags, skills: _skills, ...plan } = state;
  return plan;
}

/**
 * Whether two athlete states say the same thing. A write that changes nothing is skipped, so the
 * daily pass does not race a pain report over a document neither of them is moving.
 */
export function sameCarry(a: CarryState, b: CarryState): boolean {
  return stable(a) === stable(b);
}

/** JSON with the keys in a fixed order, so equal states compare equal whatever built them. */
function stable(carry: CarryState): string {
  const sorted = (record: Record<string, unknown> | undefined): unknown => {
    if (!record) return null;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) out[key] = record[key];
    return out;
  };
  return JSON.stringify([sorted(carry.pain), sorted(carry.redFlags), sorted(carry.skills)]);
}
