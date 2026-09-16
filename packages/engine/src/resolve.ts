import type {
  Exercise,
  ExerciseSlot,
  Gate,
  GateAddition,
  GateReplacement,
  ParameterValues,
  ProgramTemplate,
  ResolvedSection,
  ResolvedSession,
  ResolvedSlot,
  Section,
  SessionTemplate,
  SharedSection,
  SharedSlot,
  SlotOverride,
  WeekOverride,
} from '@complete-athlete/domain';
import { DELOAD_MAX_RPE, deloadLoad, deloadSets, deloadZone2Band } from './deload.js';
import {
  type IntervalPlan,
  type IntervalStage,
  intervalsToday,
  planIntervals,
} from './intervals.js';
import { initialLoad, loadTargets } from './loads.js';
import { redFlagBlocks } from './pain.js';
import { incrementFor, type RoundingOptions } from './rounding.js';
import { levelOf, type SkillLevelSpec } from './rules/rule-e.js';
import {
  type Alternative,
  chooseSubstitute,
  jointKey,
  loadsJoint,
  type SubstituteExercise,
} from './substitutes.js';

/**
 * Safety facts read fresh on every resolve, never frozen into the assignment (COM-47):
 * an injury reported today must shape tomorrow's session.
 */
export interface LiveSafety {
  /** From the athlete profile: acl_left, acl_right, … */
  restrictions?: readonly string[] | undefined;
  clinicianClearance?: readonly string[] | undefined;
  /** Exercises carrying a pain flag right now (document 09 §4). */
  painfulExerciseIds?: readonly string[] | undefined;
  /**
   * Joints whose flag is ACTIVE: every exercise that loads one is swapped for a substitute that
   * does not, in every session where the plan asks for it (document 09 §4.2).
   */
  painJoints?: readonly string[] | undefined;
  /** Joints with a standing red flag; a knee one stops lower-body work (document 09 §5). */
  redFlagJoints?: readonly string[] | undefined;
  /**
   * Today's check-in score, once the athlete has started the session. VO2max intervals give way to
   * Zone 2 below 18 (document 08 §4.2); before the session starts there is nothing to read, and a
   * missing check-in is not a low one.
   */
  checkInScore?: number | undefined;
}

export interface AthleteState {
  /** Last engine decision per exercise (nextKg); wins over the assessment-derived load. */
  loads?: Readonly<Record<string, number>> | undefined;
  /** Rule C: seconds or metres the last decision set, per exercise. */
  durations?: Readonly<Record<string, number>> | undefined;
  /** Coming back from a pain substitution: the ceiling for the load (document 09 §10). */
  returnCaps?: Readonly<Record<string, number>> | undefined;
  /** A deload the athlete accepted is running: the session is drawn lighter (document 13 §4). */
  deloadActive?: boolean | undefined;
  /** Rule E: current level per ladder; wins over the level the assessment derived. */
  skillLevels?: Readonly<Record<string, number>> | undefined;
  /** Rule D: Zone 2 minutes per session id for this week, when the engine capped the plan. */
  zone2Minutes?: Readonly<Record<string, number>> | undefined;
  /** Which interval protocol the plan is on (document 08 §4.2); the plan's own stage is the default. */
  intervalStage?: IntervalStage | undefined;
  /**
   * What a re-assessment mid-plan measured (document 05 §7, document 08 §6): a new e1RM per
   * exercise and, when the aerobic test ran, a corrected Zone 2 band. Both win over the numbers
   * the first assessment froze into the assignment — that is the whole point of measuring again.
   */
  measured?:
    | {
        on: string;
        e1rm?: Readonly<Record<string, number>> | undefined;
        zone2?: { floor: number; ceiling: number } | undefined;
      }
    | undefined;
  openGates?: readonly string[] | undefined;
  missingEquipment?: readonly string[] | undefined;
}

/** One skill ladder as the resolver needs it (structural mirror of domain `SkillLadder`). */
export interface SkillLadderSpec {
  skillId: string;
  levels: readonly SkillLevelSpec[];
}

export interface AthleteContext {
  parameterValues: ParameterValues;
  exercises: ReadonlyMap<string, Exercise>;
  /** Skill ladders by id (document 11); a `skill_level` slot takes its exercise and dose from here. */
  skills?: ReadonlyMap<string, SkillLadderSpec> | undefined;
  state?: AthleteState | undefined;
  /** Overrides the restrictions frozen in `parameterValues`; progression parameters stay frozen. */
  live?: LiveSafety | undefined;
  rounding?: RoundingOptions | undefined;
}

export interface ResolveInput {
  template: ProgramTemplate;
  blockId: string;
  /** Week within the block, 1-based (docs/design/database.md: block-relative). */
  weekIndex: number;
  /**
   * Weeks since day one, which a phase extension never moves (document 08 §3). Gates are decided
   * against it, so their effects have to follow it too: a gate that stands open must not be inert
   * because the plan is repeating a week. Defaults to the plan week for callers that never extend.
   */
  calendarWeek?: number | undefined;
  sessionId: string;
  /** Calendar date the session is planned for (YYYY-MM-DD). */
  date: string;
  athlete: AthleteContext;
}

/**
 * Template + athlete → the session the app shows (document 15 §5–§6). Pure: every input is a
 * value, so the same call runs on the phone. Applies the week override, shared sections
 * (with odd/even variant), the six override conditions, ACL notes, and derives loads from the
 * last engine decision or the assessment (document 05 §4.2).
 */
/** Position of a slot inside a resolved session: which section, which slot in it. */
export interface SlotPosition {
  sectionIndex: number;
  slotIndex: number;
}

/** What `finish` needs to run the rules again: the merged slot behind each resolved position. */
export interface SlotRule extends SlotPosition {
  exerciseId: string;
  sectionType: ResolvedSection['type'];
  prescription: ExerciseSlot['prescription'];
  progression: ExerciseSlot['progression'];
  /** Load the plan prescribed for this session, when it could be derived. */
  plannedKg: number | undefined;
  /** `skill_level` slots: the level the athlete trained at, so `finish` scores the right test. */
  skillLevel?: number | undefined;
}

export interface ResolvedDetail {
  session: ResolvedSession;
  /** Only slots that came from the template (shared warmup/cooldown items have no rule). */
  slotRules: SlotRule[];
}

/**
 * Template + athlete → the session the app shows (document 15 §5–§6). Pure: every input is a
 * value, so the same call runs on the phone.
 */
export function resolveSession(input: ResolveInput): ResolvedSession {
  return resolveDetailed(input).session;
}

/**
 * Same resolution, plus the progression rule behind every resolved slot. `POST /workouts/:id/finish`
 * uses it so the rules run against exactly the slots the athlete saw.
 */
export function resolveDetailed(input: ResolveInput): ResolvedDetail {
  const block = input.template.blocks.find((b) => b.meta.id === input.blockId);
  if (!block)
    throw new RangeError(`block '${input.blockId}' not in template ${input.template.meta.id}`);
  const session = block.sessions.find((s) => s.meta.id === input.sessionId);
  if (!session) throw new RangeError(`session '${input.sessionId}' not in block ${input.blockId}`);
  const week = block.weeks.find((w) => w.index === input.weekIndex);
  const frozen = input.athlete.parameterValues.flags;
  const live = input.athlete.live;
  const restrictions = live?.restrictions ?? frozen.restrictions;
  const clearance = live?.clinicianClearance ?? frozen.clinicianClearance;
  const ctx: Ctx = {
    input,
    week,
    flags: new Set([...frozen.mobility, ...restrictions, ...clearance]),
    aclRestricted: restrictions.some((f) => f.startsWith('acl_')),
    deload: input.athlete.state?.deloadActive === true,
    gateUnlocked: new Set<string>(),
    painful: new Set(live?.painfulExerciseIds ?? []),
    painJoints: (live?.painJoints ?? []).map(jointKey),
    kneeRedFlag: (live?.redFlagJoints ?? []).some((j) => j.startsWith('knee')),
  };

  const slotRules: SlotRule[] = [];
  // Gate effects are applied to the **template**, before anything is resolved, so a slot a gate
  // adds goes through exactly the same path as every other slot: ACL classification, red flags,
  // pain substitutions, skill ladders and load derivation. A gate must not be a side door.
  const open = new Set(input.athlete.state?.openGates ?? []);
  const planWeek = absolutePlanWeek(input.template, input.blockId, input.weekIndex);
  // The interval block is the one gate effect that also has to hold up **today** (document 08
  // §4.2): a low check-in, lower-body pain or a knee red flag replaces it with Zone 2 of the same
  // length. The plan's own Zone 2 slot is that fallback, so the cleanest way to say "not today" is
  // to leave the replacement unapplied — then the athlete gets the band and the RPE the plan wrote.
  const gateWeek = input.calendarWeek ?? planWeek;
  ctx.intervals = intervalDose(input, gateWeek);
  const skip =
    ctx.intervals === undefined ? intervalGates(input.template.gates ?? []) : new Set<string>();
  const gated = applyGateEffects(session, input.template.gates ?? [], open, gateWeek, skip);
  // A GATED exercise never reaches an ACL-restricted athlete on its own (document 10 §1). An open
  // gate **is** that exception, and only for the exercises that gate itself unlocks: everything
  // else stays behind the same wall.
  ctx.gateUnlocked = unlockedExercises(input.template.gates ?? [], open, gateWeek);

  const sections: ResolvedSection[] = gated.sections.map((section, sectionIndex) => {
    if (section.ref !== undefined) {
      const key =
        section.refEvenWeeks !== undefined && input.weekIndex % 2 === 0
          ? section.refEvenWeeks
          : section.ref;
      const shared = input.template.shared[key];
      if (!shared) throw new RangeError(`shared section '${key}' missing`);
      return { type: section.type, slots: resolveShared(shared, ctx) };
    }
    const slots: ResolvedSlot[] = [];
    for (const slot of section.slots ?? []) {
      const merged = applyOverrides(slot, ctx);
      const resolved = resolveMergedSlot(merged, section.type, ctx);
      if (!resolved) continue;
      const level = currentSkillLevel(merged, ctx);
      slotRules.push({
        sectionIndex,
        slotIndex: slots.length,
        exerciseId: resolved.exerciseId,
        sectionType: section.type,
        prescription: merged.prescription,
        progression: merged.progression,
        plannedKg: resolved.loadKg,
        ...(level !== undefined ? { skillLevel: level.levelId } : {}),
      });
      slots.push(resolved);
    }
    for (const item of section.addIf) {
      if (flagMatches(item.flag, ctx.flags)) slots.push(sharedSlotToResolved(item.slot, ctx));
    }
    return { type: section.type, slots };
  });

  mergeSubstitutionDuplicates(sections, slotRules, input.athlete.exercises);

  return {
    session: {
      date: input.date,
      template: {
        program: input.template.meta.id,
        block: block.meta.id,
        week: input.weekIndex,
        session: session.meta.id,
      },
      // A reactive deload overrides whatever phase the template had for this week (document 13 §4).
      phase: ctx.deload ? 'DELOAD' : (week?.phase ?? 'PROGRESSION'),
      sections,
    },
    slotRules,
  };
}

/** Gates whose unlock is an interval block: the ones `intervalDose` can put on hold for a day. */
function intervalGates(gates: readonly Gate[]): Set<string> {
  const ids = new Set<string>();
  for (const gate of gates) {
    if (gate.unlocks?.replace?.with.progression.type === 'vo2_interval') ids.add(gate.id);
  }
  return ids;
}

/**
 * Today's interval dose, or nothing when the session should be plain Zone 2 (document 08 §4.2).
 * Nothing comes back for three different reasons — no interval slot in the plan this week, a day
 * that cannot take it, or a weekly cap that leaves too little — and all three mean the same thing
 * to the caller: leave the plan's Zone 2 alone.
 */
function intervalDose(input: ResolveInput, gateWeek: number): IntervalPlan | undefined {
  const open = new Set(input.athlete.state?.openGates ?? []);
  const slot = (input.template.gates ?? [])
    .filter((gate) => open.has(gate.id) && gateWeek >= gate.notBeforeWeek)
    .map((gate) => gate.unlocks?.replace)
    .find((replace) => replace?.with.progression.type === 'vo2_interval');
  if (!slot || slot.session !== input.sessionId) return undefined;
  const rule = slot.with.progression;
  if (rule.type !== 'vo2_interval') return undefined;

  const zone2 = input.athlete.parameterValues.zone2;
  if (!zone2) return undefined;
  const live = input.athlete.live;
  const today = intervalsToday({
    ...(live?.checkInScore !== undefined ? { checkInScore: live.checkInScore } : {}),
    painJoints: (live?.painJoints ?? []).map(jointKey),
    kneeRedFlag: (live?.redFlagJoints ?? []).some((joint) => joint.startsWith('knee')),
  });
  if (!today.ok) return undefined;

  const block = input.template.blocks.find((b) => b.meta.id === input.blockId);
  const week = block?.weeks.find((w) => w.index === input.weekIndex);
  const planned = input.athlete.state?.zone2Minutes ?? week?.zone2Minutes;
  if (!planned) return undefined;
  const sessionMinutes = planned[input.sessionId];
  if (sessionMinutes === undefined) return undefined;

  return (
    planIntervals({
      stage: input.athlete.state?.intervalStage ?? rule.stage,
      hrMax: zone2.hrMax,
      sessionMinutes,
      weeklyAerobicMinutes: Object.values(planned).reduce((sum, m) => sum + m, 0),
      maxSharePct: rule.maxSharePct,
    }) ?? undefined
  );
}

/** Plan week of a week inside a block: gates count weeks from day one, blocks from their start. */
export function absolutePlanWeek(
  template: ProgramTemplate,
  blockId: string,
  weekInBlock: number,
): number {
  let offset = 0;
  for (const block of template.blocks) {
    if (block.meta.id === blockId) return offset + weekInBlock;
    offset += block.meta.weeks;
  }
  return weekInBlock;
}

/** Exercise ids the open gates put into a session; nothing else may pass the GATED filter. */
export function unlockedExercises(
  gates: readonly Gate[],
  openGates: ReadonlySet<string>,
  week: number,
): Set<string> {
  const ids = new Set<string>();
  for (const gate of gates) {
    // The same floor the effects respect: a gate open today does not unlock anything in a week
    // the athlete has already trained and is only looking back at.
    if (!openGates.has(gate.id) || week < gate.notBeforeWeek) continue;
    for (const addition of gate.unlocks?.add ?? []) ids.add(addition.slot.exerciseId);
    if (gate.unlocks?.replace) ids.add(gate.unlocks.replace.with.exerciseId);
  }
  return ids;
}

/**
 * Rewrites a session template with what the open and closed gates ask for (document 08 §4).
 * `week` counts from day one, like the gate decision itself.
 * `unlocks` applies when the gate stands open, `ifClosed` when it does not; a gate that is open
 * never also applies its closed branch, so the safe alternative disappears the moment the real
 * thing is allowed.
 */
export function applyGateEffects(
  session: SessionTemplate,
  gates: readonly Gate[],
  openGates: ReadonlySet<string>,
  week: number,
  skip: ReadonlySet<string> = new Set(),
): SessionTemplate {
  let result = session;
  for (const gate of gates) {
    // Neither branch: the gate's decision stands, only its effect waits for a better day.
    if (skip.has(gate.id)) continue;
    // Neither branch exists before the gate's earliest week. The closed branch is the alternative
    // to an unlock, not a second plan: without this, week 1 would carry the safe athletics that
    // document 08 §4.3 writes for week 9 — heavier than the week the athlete is actually in.
    if (week < gate.notBeforeWeek) continue;
    const effect = openGates.has(gate.id) ? gate.unlocks : gate.ifClosed;
    if (!effect) continue;
    for (const addition of effect.add) {
      if (addition.session !== session.meta.id) continue;
      result = addSlot(result, addition);
    }
    if (effect.replace && effect.replace.session === session.meta.id) {
      result = replaceSection(result, effect.replace);
    }
  }
  return result;
}

/**
 * Adds a slot to the named section. When the session has no such section, one is created in the
 * place the plan asks for — after `afterSection`, or at the end. A POWER block that landed after
 * the accessories instead of after the skill work would be a different session.
 */
function addSlot(session: SessionTemplate, addition: GateAddition): SessionTemplate {
  const sections = [...session.sections];
  const existing = sections.findIndex((s) => s.type === addition.section && s.ref === undefined);
  if (existing >= 0) {
    const target = sections[existing] as Section;
    sections[existing] = { ...target, slots: [...(target.slots ?? []), addition.slot] };
    return { ...session, sections };
  }
  const created: Section = { type: addition.section, slots: [addition.slot], addIf: [] };
  const after =
    addition.afterSection !== undefined
      ? sections.findIndex((s) => s.type === addition.afterSection)
      : -1;
  if (after >= 0) sections.splice(after + 1, 0, created);
  else sections.push(created);
  return { ...session, sections };
}

/** Swaps what a section prescribes, e.g. the Saturday Zone 2 block for intervals (document 08 §4.2). */
function replaceSection(session: SessionTemplate, replacement: GateReplacement): SessionTemplate {
  const sections = session.sections.map((section) =>
    section.type === replacement.section && section.ref === undefined
      ? { ...section, slots: [replacement.with] }
      : section,
  );
  return { ...session, sections };
}

/**
 * A substitute the session already contains is not a second slot: document 09 §8 prescribes
 * "RDL +1 serija" precisely because session A already trains the RDL. Without this the athlete
 * would see the same exercise twice, ramping in one place and progressing in the other.
 */
function mergeSubstitutionDuplicates(
  sections: ResolvedSection[],
  slotRules: SlotRule[],
  exercises: ReadonlyMap<string, Exercise>,
): void {
  const occurrences = new Map<string, number>();
  for (const section of sections) {
    for (const slot of section.slots) {
      occurrences.set(slot.exerciseId, (occurrences.get(slot.exerciseId) ?? 0) + 1);
    }
  }
  const dropped: { sectionIndex: number; slotIndex: number }[] = [];
  sections.forEach((section, sectionIndex) => {
    section.slots.forEach((slot, slotIndex) => {
      if (slot.substitutedFor === undefined) return;
      if ((occurrences.get(slot.exerciseId) ?? 0) < 2) return;
      const target = findOther(sections, slot.exerciseId, sectionIndex, slotIndex);
      if (!target) return;
      const plannedName = exercises.get(slot.substitutedFor)?.nameSr ?? slot.substitutedFor;
      target.sets = (target.sets ?? 1) + 1;
      target.substitutedFor = slot.substitutedFor;
      target.substitutionNote = `${plannedName} je na zameni zbog bola: ova vežba danas nosi jednu seriju više.`;
      dropped.push({ sectionIndex, slotIndex });
      occurrences.set(slot.exerciseId, (occurrences.get(slot.exerciseId) ?? 0) - 1);
    });
  });
  if (dropped.length === 0) return;

  for (const { sectionIndex, slotIndex } of [...dropped].reverse()) {
    sections[sectionIndex]?.slots.splice(slotIndex, 1);
  }
  const removed = new Set(dropped.map((d) => `${d.sectionIndex}:${d.slotIndex}`));
  const shifted = slotRules.filter((r) => !removed.has(`${r.sectionIndex}:${r.slotIndex}`));
  slotRules.length = 0;
  for (const rule of shifted) {
    const before = dropped.filter(
      (d) => d.sectionIndex === rule.sectionIndex && d.slotIndex < rule.slotIndex,
    ).length;
    slotRules.push({ ...rule, slotIndex: rule.slotIndex - before });
  }
}

function findOther(
  sections: readonly ResolvedSection[],
  exerciseId: string,
  sectionIndex: number,
  slotIndex: number,
): ResolvedSlot | undefined {
  for (const [si, section] of sections.entries()) {
    for (const [li, slot] of section.slots.entries()) {
      if (slot.exerciseId !== exerciseId) continue;
      if (si === sectionIndex && li === slotIndex) continue;
      return slot;
    }
  }
  return undefined;
}

interface Ctx {
  input: ResolveInput;
  week: WeekOverride | undefined;
  flags: ReadonlySet<string>;
  aclRestricted: boolean;
  deload: boolean;
  /** Exercises an open gate unlocked; the only ones allowed past the GATED filter. */
  gateUnlocked: ReadonlySet<string>;
  /** Today's interval dose, when the session has one; the aerobic slot reads it (document 08 §4.2). */
  intervals?: IntervalPlan | undefined;
  painful: ReadonlySet<string>;
  painJoints: readonly string[];
  kneeRedFlag: boolean;
}

/** `a|b` means any of the flags (document 12 §4.4). */
export function flagMatches(flag: string, flags: ReadonlySet<string>): boolean {
  return flag.split('|').some((f) => flags.has(f));
}

function resolveShared(shared: SharedSection, ctx: Ctx): ResolvedSlot[] {
  const out: ResolvedSlot[] = [];
  const add = (slot: SharedSlot) => {
    if (blockedByRedFlag(slot.exerciseId, ctx)) return;
    out.push(sharedSlotToResolved(slot, ctx));
  };
  if (shared.general) add(shared.general);
  for (const slot of shared.slots) add(slot);
  for (const c of shared.conditional) {
    if (flagMatches(c.flag, ctx.flags)) for (const slot of c.slots) add(slot);
  }
  return out;
}

/** Document 09 §5: while a knee red flag stands, nothing that loads the knee is programmed. */
function blockedByRedFlag(exerciseId: string, ctx: Ctx): boolean {
  if (!ctx.kneeRedFlag) return false;
  const exercise = ctx.input.athlete.exercises.get(exerciseId);
  return exercise ? redFlagBlocks(exercise.pattern, exercise.id) : false;
}

function sharedSlotToResolved(slot: SharedSlot, ctx: Ctx): ResolvedSlot {
  const exercise = ctx.input.athlete.exercises.get(slot.exerciseId);
  const seconds = Array.isArray(slot.seconds) ? slot.seconds[1] : slot.seconds;
  return {
    exerciseId: slot.exerciseId,
    ...(slot.variant !== undefined ? { variant: slot.variant } : {}),
    sets: slot.sets,
    ...(slot.reps !== undefined ? { reps: slot.reps } : {}),
    ...(seconds !== undefined ? { seconds } : {}),
    ...(slot.minutes !== undefined ? { minutes: slot.minutes } : {}),
    ...(slot.perSide ? { perSide: true } : {}),
    ...(slot.tempo !== undefined ? { tempo: slot.tempo } : {}),
    ...(slot.rpe !== undefined ? { rpeTarget: { min: slot.rpe[0], max: slot.rpe[1] } } : {}),
    ...(slot.why !== undefined ? { why: slot.why } : {}),
    ...(aclNoteFor(exercise, ctx) ? { aclNote: aclNoteFor(exercise, ctx) as string } : {}),
  };
}

function aclNoteFor(exercise: Exercise | undefined, ctx: Ctx): string | undefined {
  if (!exercise || !ctx.aclRestricted) return undefined;
  return exercise.aclClassification === 'CONDITIONAL' ? exercise.aclNote : undefined;
}

/** Applies every matching override in order; later ones win (document 15 §3.5). */
export function applyOverrides(slot: ExerciseSlot, ctx: Ctx): ExerciseSlot {
  let merged: ExerciseSlot = slot;
  for (const override of slot.overrides) {
    if (!conditionHolds(override, ctx)) continue;
    const set = override.set;
    merged = {
      exerciseId: set.exerciseId ?? merged.exerciseId,
      ...(set.variant !== undefined
        ? { variant: set.variant }
        : merged.variant !== undefined
          ? { variant: merged.variant }
          : {}),
      prescription: set.prescription ?? merged.prescription,
      progression: set.progression ?? merged.progression,
      alternatives: set.alternatives ?? merged.alternatives,
      overrides: [],
    };
  }
  return merged;
}

function conditionHolds(override: SlotOverride, ctx: Ctx): boolean {
  const when = override.when;
  const pv = ctx.input.athlete.parameterValues;
  const state = ctx.input.athlete.state;
  if (when.flag !== undefined && !flagMatches(when.flag, ctx.flags)) return false;
  if (when.weekLte !== undefined && !(ctx.input.weekIndex <= when.weekLte)) return false;
  if (when.weekGte !== undefined && !(ctx.input.weekIndex >= when.weekGte)) return false;
  if (when.status !== undefined && pv.trainingStatus !== when.status) return false;
  if (when.skillLevelGte !== undefined) {
    for (const [skill, level] of Object.entries(when.skillLevelGte)) {
      if ((pv.skillLevels[skill] ?? 0) < level) return false;
    }
  }
  if (when.gateOpen !== undefined && !(state?.openGates ?? []).includes(when.gateOpen))
    return false;
  if (
    when.equipmentMissing !== undefined &&
    !(state?.missingEquipment ?? []).includes(when.equipmentMissing)
  )
    return false;
  return true;
}

/**
 * The level the athlete trains at on a `skill_level` slot: the engine state first, then the
 * level the assessment derived (document 11 §9), then the bottom of the ladder.
 */
function currentSkillLevel(slot: ExerciseSlot, ctx: Ctx): SkillLevelSpec | undefined {
  const rule = slot.progression;
  if (rule.type !== 'skill_level') return undefined;
  const ladder = ctx.input.athlete.skills?.get(rule.skillId);
  if (!ladder) return undefined;
  const state = ctx.input.athlete.state?.skillLevels?.[rule.skillId];
  const derived = ctx.input.athlete.parameterValues.skillLevels[rule.skillId];
  const levelId = state ?? derived ?? ladder.levels[0]?.levelId ?? 1;
  return levelOf(ladder.levels, levelId) ?? ladder.levels[0];
}

function resolveMergedSlot(
  slot: ExerciseSlot,
  sectionType: ResolvedSection['type'],
  ctx: Ctx,
): ResolvedSlot | null {
  const level = currentSkillLevel(slot, ctx);
  // Document 11 §1: the ladder, not the template, names the exercise and the dose of a skill slot.
  const plannedId = level?.exerciseId ?? slot.exerciseId;
  const planned = ctx.input.athlete.exercises.get(plannedId);
  if (!planned) throw new RangeError(`exercise '${plannedId}' missing from the library`);
  // Document 09 §4.2: while the flag stands, the substitute is what the session shows.
  const swap = painSubstitute(plannedId, planned, slot, ctx);
  const exerciseId = swap?.exerciseId ?? plannedId;
  const exercise = swap ? (ctx.input.athlete.exercises.get(exerciseId) as Exercise) : planned;
  // GATED exercises never reach an ACL-restricted athlete outside a gate (document 10 §1, validator rule 6)
  if (
    ctx.aclRestricted &&
    exercise.aclClassification === 'GATED' &&
    !ctx.gateUnlocked.has(exercise.id)
  ) {
    return null;
  }
  if (blockedByRedFlag(exercise.id, ctx)) return null;

  const p = slot.prescription;
  const rule = slot.progression;
  const week = ctx.week;
  const pv = ctx.input.athlete.parameterValues;

  let sets = (level?.work.sets ?? p.sets) + (week?.setsDelta?.[sectionType] ?? 0);
  if (sectionType === 'SKILL' && week?.skillSets !== undefined) sets = week.skillSets;
  if (ctx.deload) sets = deloadSets(sets, exercise.pattern);

  const minutes = typeof p.minutes === 'object' ? weekMinutes(p.minutes.fromWeek, ctx) : p.minutes;

  const rpeTarget = capRpe(resolveRpeTarget(p, rule, week), ctx.deload);

  const { loadKg, source } = resolveLoad(slot, exercise, ctx);

  // The interval block replaced this slot's Zone 2 prescription (document 08 §4.2). Its own band
  // is the work band; the easy minutes around it stay Zone 2 and are described in `intervals`.
  const intervals = rule.type === 'vo2_interval' ? ctx.intervals : undefined;
  // The band a re-assessment corrected wins over the one the assignment froze (document 05 §4.3).
  const band = ctx.input.athlete.state?.measured?.zone2 ?? {
    floor: pv.zone2?.hrFloor,
    ceiling: pv.zone2?.hrCeiling,
  };
  const hr = intervals
    ? intervals.workHr
    : p.hr && band.floor !== undefined && band.ceiling !== undefined
      ? ctx.deload
        ? deloadZone2Band(band.floor)
        : ([band.floor, band.ceiling] as [number, number])
      : undefined;
  const aclNote = aclNoteFor(exercise, ctx);
  const perHand =
    exercise.pattern === 'CARRY' &&
    (exercise.stepMode === 'pair' || exercise.equipment.includes('dumbbell'));

  const dose = resolveDose(p, level, exerciseId, ctx);

  return {
    exerciseId,
    ...(slot.variant !== undefined ? { variant: slot.variant } : {}),
    sets,
    ...(dose.reps !== undefined ? { reps: dose.reps } : {}),
    ...(dose.seconds !== undefined ? { seconds: dose.seconds } : {}),
    ...(dose.meters !== undefined ? { meters: dose.meters } : {}),
    ...(minutes !== undefined ? { minutes } : {}),
    ...(loadKg !== undefined ? { loadKg } : {}),
    ...(p.perSide ? { perSide: true } : {}),
    ...(perHand ? { perHand: true } : {}),
    ...(rpeTarget ? { rpeTarget } : {}),
    ...(p.restSec !== undefined ? { restSec: p.restSec } : {}),
    ...(p.tempo !== undefined ? { tempo: p.tempo } : {}),
    ...(hr ? { hr } : {}),
    ...(intervals
      ? {
          intervals: {
            stage: intervals.stage,
            reps: intervals.reps,
            workMinutes: intervals.workMinutes,
            recoverMinutes: intervals.recoverMinutes,
            workHr: intervals.workHr,
            ...(intervals.recoverHr ? { recoverHr: intervals.recoverHr } : {}),
            minutes: intervals.minutes,
            easyMinutes: intervals.easyMinutes,
          },
        }
      : {}),
    ...(source !== undefined ? { source } : {}),
    ...(aclNote !== undefined ? { aclNote } : {}),
    ...(ctx.painful.has(exercise.id) ? { painFlag: true } : {}),
    ...(swap
      ? {
          substitutedFor: plannedId,
          substitutionNote: swap.reason,
          ...(swap.ramp ? { rampFromScratch: true } : {}),
        }
      : {}),
    ...(slot.alternatives.length > 0 ? { alternatives: slot.alternatives } : {}),
    // The plan's own sentence describes both protocols; the engine knows which one today runs.
    why: intervals ? intervals.reason : p.why,
  };
}

/**
 * The substitute a standing pain flag forces (document 09 §4.2, §7). Returns nothing when the
 * planned exercise does not load a flagged joint, or when the plan offers no candidate that
 * avoids it: an unsubstitutable slot stays visible with its warning rather than disappearing,
 * because the athlete still has to decide what to do with it.
 */
function painSubstitute(
  plannedId: string,
  planned: Exercise,
  slot: ExerciseSlot,
  ctx: Ctx,
): ReturnType<typeof chooseSubstitute> {
  if (ctx.painJoints.length === 0) return undefined;
  const hit = ctx.painJoints.filter((joint) => loadsJoint(planned, joint));
  if (hit.length === 0) return undefined;
  const rpe = slot.prescription.rpe;
  return chooseSubstitute({
    originalId: plannedId,
    alternatives: slot.alternatives as readonly Alternative[],
    exercises: ctx.input.athlete.exercises as ReadonlyMap<string, SubstituteExercise>,
    reason: 'PAIN',
    avoidJoints: hit,
    sets: slot.prescription.sets,
    ...(rpe ? { targetRpe: [rpe[0], rpe[1]] as const } : {}),
    ...(ctx.aclRestricted ? { aclRestricted: true } : {}),
    ...(ctx.input.athlete.state?.missingEquipment
      ? { missingEquipment: ctx.input.athlete.state.missingEquipment }
      : {}),
  });
}

/**
 * Reps, seconds or metres for the coming session: the level's work when the slot is a skill
 * slot, then the running target the last decision left (Rule C, document 06 §6), then the
 * prescription as written.
 */
function resolveDose(
  p: ExerciseSlot['prescription'],
  level: SkillLevelSpec | undefined,
  exerciseId: string,
  ctx: Ctx,
): { reps?: ResolvedSlot['reps']; seconds?: number; meters?: number } {
  const target = ctx.input.athlete.state?.durations?.[exerciseId];
  const measured = ctx.input.athlete.parameterValues.skillTargets?.[exerciseId];
  if (level) {
    const work = level.work;
    if (work.seconds !== undefined) {
      const ceiling = level.exit.kind === 'seconds' ? level.exit.value : undefined;
      const start = Math.max(work.seconds, measured ?? 0);
      return { seconds: target ?? (ceiling !== undefined ? Math.min(start, ceiling) : start) };
    }
    if (work.reps === 'to_rir_2' || work.reps === undefined)
      return p.reps !== undefined ? { reps: p.reps } : {};
    if (typeof work.reps === 'number') return { reps: work.reps };
    return { reps: [work.reps[0] as number, work.reps[1] as number] };
  }
  return {
    ...(p.reps !== undefined ? { reps: p.reps } : {}),
    ...(p.seconds !== undefined ? { seconds: target ?? p.seconds } : {}),
    ...(p.meters !== undefined ? { meters: target ?? p.meters } : {}),
  };
}

function weekMinutes(ref: string, ctx: Ctx): number {
  const [table, sessionId] = ref.split('.');
  if (table !== 'zone2Minutes' || !sessionId)
    throw new RangeError(`unsupported minutes reference '${ref}'`);
  const capped = ctx.input.athlete.state?.zone2Minutes?.[sessionId];
  if (capped !== undefined) return capped;
  const minutes = ctx.week?.zone2Minutes?.[sessionId];
  if (minutes === undefined) {
    throw new RangeError(
      `week ${ctx.input.weekIndex} of ${ctx.input.blockId} has no zone2Minutes for session ${sessionId}`,
    );
  }
  return minutes;
}

/**
 * Target RPE for the slot this week: rpe_based ranges are capped by `rpeCap` (week 1: "≤ 5"),
 * accessory maxRpe by `accessoryRpeCap` (document 08 §2: 7 in weeks 1–2).
 */
export function resolveRpeTarget(
  p: ExerciseSlot['prescription'],
  rule: ExerciseSlot['progression'],
  week: WeekOverride | undefined,
): ResolvedSlot['rpeTarget'] {
  if (rule.type === 'rpe_based') {
    const [min, max] = p.rpe ?? rule.targetRpe;
    if (week?.rpeCap !== undefined && week.rpeCap < max) {
      return week.rpeCap < min ? { max: week.rpeCap } : { min, max: week.rpeCap };
    }
    return { min, max };
  }
  if (rule.type === 'aerobic_zone2' || rule.type === 'vo2_interval') {
    return p.rpe ? { min: p.rpe[0], max: p.rpe[1] } : undefined;
  }
  const maxRpe =
    p.maxRpe ??
    ('maxRpe' in rule && typeof rule.maxRpe === 'number' ? rule.maxRpe : undefined) ??
    (p.rpe ? p.rpe[1] : undefined);
  if (maxRpe === undefined) return p.rpe ? { min: p.rpe[0], max: p.rpe[1] } : undefined;
  const capped =
    week?.accessoryRpeCap !== undefined ? Math.min(maxRpe, week.accessoryRpeCap) : maxRpe;
  return { max: capped };
}

/**
 * Load for the slot. Keyed by the exercise actually performed, never by the one the plan named:
 * a substitute starts from scratch and an e1RM is never transferred between exercises
 * (document 09 §7). Without history of its own, a substitute shows no load and is ramped.
 */
/** Nothing in a deload week is prescribed above RPE 7 (document 13 §4). */
function capRpe(target: ResolvedSlot['rpeTarget'], deload: boolean): ResolvedSlot['rpeTarget'] {
  if (!deload || !target) return target;
  const max = target.max === undefined ? DELOAD_MAX_RPE : Math.min(target.max, DELOAD_MAX_RPE);
  const min = target.min !== undefined ? Math.min(target.min, max) : undefined;
  return { ...(min !== undefined ? { min } : {}), max };
}

function resolveLoad(
  slot: ExerciseSlot,
  exercise: Exercise,
  ctx: Ctx,
): { loadKg: number | undefined; source: string | undefined } {
  const resolved = loadFor(slot, exercise, ctx);
  // Zero is not a prescription. A bodyweight exercise whose state carries a 0 would otherwise show
  // "0 kg" with a source line explaining where the nothing came from (COM-55).
  return resolved.loadKg === 0 ? { loadKg: undefined, source: undefined } : resolved;
}

function loadFor(
  slot: ExerciseSlot,
  exercise: Exercise,
  ctx: Ctx,
): { loadKg: number | undefined; source: string | undefined } {
  const cap = ctx.input.athlete.state?.returnCaps?.[exercise.id];
  const stateLoad = ctx.input.athlete.state?.loads?.[exercise.id];
  // A deload lowers what today shows, never what the athlete has worked up to (document 13 §4).
  if (ctx.deload && stateLoad !== undefined) {
    const lighter = deloadLoad(
      stateLoad,
      {
        mode: exercise.stepMode,
        ...(exercise.stepKg !== undefined ? { kg: exercise.stepKg } : {}),
      },
      ctx.input.athlete.rounding,
    );
    if (lighter !== undefined) return { loadKg: lighter, source: 'laka nedelja, −10%' };
  }
  if (cap !== undefined) {
    // Document 09 §10: the first sessions back never go above a fraction of the pre-pain load.
    // The ceiling is rounded **down** to a weight the equipment can actually make.
    const increment = incrementFor(
      {
        mode: exercise.stepMode,
        ...(exercise.stepKg !== undefined ? { kg: exercise.stepKg } : {}),
      },
      ctx.input.athlete.rounding,
    );
    const ceiling = stateLoad !== undefined ? Math.min(stateLoad, cap) : cap;
    const kg =
      increment === null
        ? ceiling
        : Number((Math.floor(ceiling / increment) * increment).toFixed(2));
    return { loadKg: kg, source: 'povratak posle bola, ograničeno' };
  }
  if (stateLoad !== undefined) return { loadKg: stateLoad, source: 'poslednja odluka engine-a' };
  const rule = slot.progression;
  if (rule.type !== 'rpe_based' && rule.type !== 'double_progression')
    return { loadKg: undefined, source: undefined };
  // A re-assessment measured this lift again; that number is newer than the one the assignment
  // froze at the start (document 05 §7).
  const measured = ctx.input.athlete.state?.measured;
  const remeasured = measured?.e1rm?.[exercise.id];
  const e1rm = remeasured ?? ctx.input.athlete.parameterValues.e1rm[exercise.id];
  if (e1rm === undefined) return { loadKg: undefined, source: undefined };
  const targets = loadTargets(slot.prescription, rule);
  if (!targets) return { loadKg: undefined, source: undefined };
  const load = initialLoad({
    e1rm,
    reps: targets.reps,
    targetRpe: targets.targetRpe,
    status: ctx.input.athlete.parameterValues.trainingStatus,
    week: ctx.input.weekIndex,
    step: { mode: exercise.stepMode, kg: exercise.stepKg },
    loadFactor: ctx.week?.loadFactor,
    ...(remeasured !== undefined ? { afterReassessment: true } : {}),
    rounding: ctx.input.athlete.rounding,
  });
  if (load.kg === null || load.factor === null) return { loadKg: undefined, source: undefined };
  const pctPart = (load.weekFactor !== null ? load.factor / load.weekFactor : load.factor).toFixed(
    3,
  );
  const source =
    load.weekFactor !== null
      ? `e1RM ${e1rm} × ${pctPart} × ${load.weekFactor.toFixed(2)}`
      : `e1RM ${e1rm} × ${pctPart}`;
  return { loadKg: load.kg, source };
}
