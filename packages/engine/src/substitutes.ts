import type { Rule } from './decide.js';

/** Grades from document 09 §7: PUNA / DELIMIČNA / U NUŽDI. */
export type SubstitutionGrade = 'full' | 'partial' | 'fallback';

/** What the chooser needs to know about an exercise (structural mirror of domain `Exercise`). */
export interface SubstituteExercise {
  id: string;
  pattern: string;
  loadedJoints: readonly string[];
  equipment: readonly string[];
  aclClassification: 'SAFE' | 'CONDITIONAL' | 'GATED';
  aclNote?: string | undefined;
  progressionType: string;
  /** `"6"`, `"8-12"`, `"30s"`, `"40m"` from the library; the rep range of a changed rule comes from here. */
  defaultReps?: string | undefined;
  stepMode: 'kg' | 'pin' | 'pair' | 'none';
  stepKg?: number | undefined;
  available?: boolean | undefined;
  drill?: boolean | undefined;
}

export interface Alternative {
  exerciseId: string;
  grade: SubstitutionGrade;
}

export type SubstitutionReason = 'PAIN' | 'EQUIPMENT' | 'MOBILITY';

export interface ChooseSubstituteInput {
  originalId: string;
  /** Candidates the plan offers for this slot, in the plan's own order. */
  alternatives: readonly Alternative[];
  exercises: ReadonlyMap<string, SubstituteExercise>;
  reason: SubstitutionReason;
  /** Pain: joints the substitute must not load, side stripped (`knee_l` → `knee`). */
  avoidJoints?: readonly string[] | undefined;
  /** Equipment the gym does not have right now. */
  missingEquipment?: readonly string[] | undefined;
  /** An ACL-restricted athlete is never offered a GATED exercise (document 09 §7). */
  aclRestricted?: boolean | undefined;
  /** The rule the slot ran under; what the substitute inherits (document 09 §7). */
  rule?: Rule | undefined;
  /** Working sets of the slot; a changed rule keeps them. */
  sets?: number | undefined;
  /** Target RPE range of the slot; a pain substitute trains one RPE below its top. */
  targetRpe?: readonly [number, number] | undefined;
  /** True when the substitute was trained in the last four weeks: no ramp, last load stands. */
  hasRecentHistory?: (exerciseId: string) => boolean;
}

export interface SubstituteChoice {
  exerciseId: string;
  grade: SubstitutionGrade;
  /** The rule the substitute runs under; may differ from the original for a partial match. */
  rule: Rule | undefined;
  /** Top of the RPE range for the substitute, one below target when the reason is pain. */
  maxRpe: number | undefined;
  /**
   * Load never carries over: e1RM is not transferable between exercises (document 09 §7).
   * Absent when the athlete has trained the substitute in the last four weeks.
   */
  ramp: { maxRpe: number | undefined; askAboutPainAfterEverySet: boolean } | undefined;
  /** CONDITIONAL substitutes for an ACL athlete keep their note (spike COM-8). */
  aclNote?: string | undefined;
  /** One sentence for the athlete: what we noticed, what we do (document 09 §6). */
  reason: string;
}

/**
 * Preference order (document 09 §7, column "Redosled ponude"). Every reason prefers a full match,
 * then a partial one.
 *
 * Pain reaches a fallback only when nothing better avoids the joint, and that is deliberate: the
 * document's own knee rule (§9.2) names RDL and hip thrust as the substitutes for a painful knee,
 * while its substitution table grades RDL "U NUŽDI" because it is a different pattern. Refusing
 * the fallback would leave a painful squat with no substitute at all, which is worse than
 * training a hinge for a week.
 */
const ORDER: readonly SubstitutionGrade[] = ['full', 'partial', 'fallback'];

/** `knee_l` → `knee`; the library names joints without a side, a pain report with one. */
export function jointKey(joint: string): string {
  return joint.replace(/_(l|r)$/, '');
}

/** True when this exercise loads the joint the flag is on (document 09 §3). */
export function loadsJoint(
  exercise: Pick<SubstituteExercise, 'loadedJoints'>,
  joint: string,
): boolean {
  const key = jointKey(joint);
  return exercise.loadedJoints.some((j) => jointKey(j) === key);
}

/**
 * Picks the substitute for a slot (document 09 §7, §8). The plan lists the candidates and their
 * grade; this only filters and orders them, so the content stays in the seed and the engine stays
 * a rule. Returns undefined when nothing survives the filters, which the caller must show as
 * "no substitute" rather than silently dropping the slot.
 */
export function chooseSubstitute(input: ChooseSubstituteInput): SubstituteChoice | undefined {
  const avoid = (input.avoidJoints ?? []).map(jointKey);
  const missing = new Set(input.missingEquipment ?? []);

  const usable = input.alternatives.filter((alt) => {
    const exercise = input.exercises.get(alt.exerciseId);
    if (!exercise) return false;
    if (exercise.available === false || exercise.drill) return false;
    if (input.aclRestricted && exercise.aclClassification === 'GATED') return false;
    if (avoid.some((joint) => loadsJoint(exercise, joint))) return false;
    if (exercise.equipment.some((item) => missing.has(item))) return false;
    return ORDER.includes(alt.grade);
  });
  if (usable.length === 0) return undefined;

  const best = usable.reduce((a, b) => (ORDER.indexOf(a.grade) <= ORDER.indexOf(b.grade) ? a : b));
  const exercise = input.exercises.get(best.exerciseId) as SubstituteExercise;
  const targetMax = input.targetRpe?.[1];
  const maxRpe = input.reason === 'PAIN' && targetMax !== undefined ? targetMax - 1 : targetMax;
  const recent = input.hasRecentHistory?.(best.exerciseId) ?? false;

  return {
    exerciseId: best.exerciseId,
    grade: best.grade,
    rule: inheritRule(input.rule, best.grade, exercise, input.sets),
    maxRpe,
    ramp: recent ? undefined : { maxRpe, askAboutPainAfterEverySet: input.reason === 'PAIN' },
    ...(input.aclRestricted && exercise.aclClassification === 'CONDITIONAL' && exercise.aclNote
      ? { aclNote: exercise.aclNote }
      : {}),
    reason: explain(input, best, exercise),
  };
}

/**
 * What the substitute inherits (document 09 §7). A full match keeps the rule as it is. A partial
 * match keeps it too, unless the substitute's own load does not scale in the same steps: a goblet
 * squat cannot carry a barbell's +5 kg, so reps take over the progression (document 09 §8). A
 * fallback runs on the rule the library gives it, because only sets and RPE cross over.
 */
function inheritRule(
  rule: Rule | undefined,
  grade: SubstitutionGrade,
  exercise: SubstituteExercise,
  sets: number | undefined,
): Rule | undefined {
  if (!rule) return undefined;
  if (grade === 'full') return rule;
  const own = exercise.progressionType;
  if (own === rule.type) return rule;
  if (grade === 'partial' && own !== 'double_progression') return rule;
  if (own === 'double_progression') {
    const range = repRangeOf(exercise.defaultReps);
    if (!range) return rule;
    return { type: 'double_progression', repRange: range, sets: sets ?? 3 };
  }
  return rule;
}

/** `"8-12"` → `[8, 12]`; anything that is not a rep range (seconds, metres, a single count) → null. */
export function repRangeOf(dose: string | undefined): [number, number] | null {
  const match = dose ? /^(\d+)-(\d+)$/.exec(dose) : null;
  if (!match) return null;
  const min = Number(match[1]);
  const max = Number(match[2]);
  return min < max ? [min, max] : null;
}

function explain(
  input: ChooseSubstituteInput,
  best: Alternative,
  exercise: SubstituteExercise,
): string {
  const grade =
    best.grade === 'full'
      ? 'puna zamena'
      : best.grade === 'partial'
        ? 'delimična zamena'
        : 'zamena u nuždi';
  if (input.reason === 'PAIN') {
    const joint = (input.avoidJoints ?? []).map(jointKey).join(', ');
    return `Bol u ${joint || 'zglobu'}: menjamo vežbu za ${exercise.id} (${grade}), koja taj zglob ne opterećuje. Težina kreće ispočetka.`;
  }
  if (input.reason === 'EQUIPMENT') {
    return `Oprema nije dostupna: danas ide ${exercise.id} (${grade}). Sledeća sesija se vraća na original.`;
  }
  return `Ograničena pokretljivost: ide ${exercise.id} (${grade}) do retesta.`;
}
