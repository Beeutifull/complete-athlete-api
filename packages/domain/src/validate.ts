import type { ExerciseIndex } from './exercise.js';
import type { ExerciseSlot, ProgramTemplate } from './program.js';
import { FORMAT_VERSION, parseSemVer } from './version.js';

export interface ValidationError {
  /** JSON-ish path into the template, e.g. `blocks[0].sessions[2].sections[1].slots[0].exerciseId`. */
  path: string;
  message: string;
}

const PROTECTED_STATUSES = new Set(['BEGINNER', 'RETURNING_AFTER_BREAK', 'REHAB_TRANSITION']);

/**
 * Rules above the schema (document 15 §4). The zod schema guarantees shapes;
 * this checks relationships between parts and against the exercise library.
 * Returns all errors found, each with a path an author can follow.
 */
export function validateProgramTemplate(
  template: ProgramTemplate,
  exercises: ExerciseIndex,
): ValidationError[] {
  const errors: ValidationError[] = [];
  const add = (path: string, message: string) => errors.push({ path, message });

  // Rule 9: the template's format major must be the one this package supports.
  // Minor/patch differences are forward compatible (document 15 §7).
  const supported = parseSemVer(FORMAT_VERSION);
  const declared = parseSemVer(template.meta.formatVersion);
  if (supported && declared && declared.major !== supported.major) {
    add(
      'meta.formatVersion',
      `format major ${declared.major} is not supported (this package supports ${supported.major}.x)`,
    );
  }

  // Every flag a plan reacts to must be declared in parameters.flags (document 15 §3.2);
  // `a|b` means any of them (document 12 §4.4).
  const declaredFlags = new Set<string>([
    ...(template.parameters.flags?.mobility ?? []),
    ...(template.parameters.flags?.restrictions ?? []),
    ...(template.parameters.flags?.clinicianClearance ?? []),
  ]);
  const checkFlags = (path: string, flag: string | undefined): void => {
    if (flag === undefined) return;
    for (const single of flag.split('|')) {
      if (!declaredFlags.has(single)) {
        add(path, `flag '${single}' is not declared in parameters.flags`);
      }
    }
  };

  const checkExercise = (path: string, exerciseId: string, gatedAllowed: boolean): void => {
    const exercise = exercises.get(exerciseId);
    if (!exercise) {
      add(path, `unknown exercise '${exerciseId}'`);
      return;
    }
    if (!exercise.available) add(path, `exercise '${exerciseId}' is not available`);
    if (!gatedAllowed && exercise.aclClassification === 'GATED') {
      add(
        path,
        `GATED exercise '${exerciseId}' must be unlocked by a gate, not placed in a session`,
      );
    }
  };

  const checkSlot = (path: string, slot: ExerciseSlot, gatedAllowed = false): void => {
    checkExercise(`${path}.exerciseId`, slot.exerciseId, gatedAllowed);

    const { reps, seconds, meters, minutes } = slot.prescription;
    const rule = slot.progression;
    const fixedReps = typeof reps === 'number';
    const rangeReps = Array.isArray(reps);
    switch (rule.type) {
      case 'rpe_based':
        if (!fixedReps)
          add(`${path}.progression`, 'rpe_based requires a fixed reps count in the prescription');
        break;
      case 'double_progression':
        if (!rangeReps)
          add(`${path}.progression`, 'double_progression requires a reps range [min, max]');
        break;
      case 'duration_progression':
        if (seconds === undefined && meters === undefined) {
          add(
            `${path}.progression`,
            'duration_progression requires seconds or meters in the prescription',
          );
        }
        break;
      case 'aerobic_zone2':
      case 'vo2_interval':
        if (minutes === undefined)
          add(`${path}.progression`, `${rule.type} requires minutes in the prescription`);
        break;
      default:
        break;
    }

    const original = exercises.get(slot.exerciseId);
    slot.alternatives.forEach((alternative, i) => {
      const altPath = `${path}.alternatives[${i}]`;
      checkExercise(altPath, alternative.exerciseId, false);
      const alt = exercises.get(alternative.exerciseId);
      if (original && alt && alternative.grade !== 'fallback' && alt.pattern !== original.pattern) {
        add(
          altPath,
          `alternative '${alt.id}' (${alt.pattern}) does not share pattern ${original.pattern} with '${original.id}'; grade it 'fallback' or pick another`,
        );
      }
    });

    // Rule 2 and 1 hold for the slot the athlete actually gets: original merged with the patch.
    slot.overrides.forEach((override, i) => {
      checkFlags(`${path}.overrides[${i}].when.flag`, override.when.flag);
      const variant = override.set.variant ?? slot.variant;
      const merged: ExerciseSlot = {
        exerciseId: override.set.exerciseId ?? slot.exerciseId,
        prescription: override.set.prescription ?? slot.prescription,
        progression: override.set.progression ?? slot.progression,
        alternatives: override.set.alternatives ?? [],
        overrides: [],
        ...(variant === undefined ? {} : { variant }),
      };
      checkSlot(`${path}.overrides[${i}].set`, merged, gatedAllowed);
    });
  };

  // Shared sections (document 15 §3.7): every id must exist; GATED never appears here.
  for (const [key, shared] of Object.entries(template.shared)) {
    const base = `shared.${key}`;
    if (shared.general)
      checkExercise(`${base}.general.exerciseId`, shared.general.exerciseId, false);
    shared.slots.forEach((slot, i) => {
      checkExercise(`${base}.slots[${i}].exerciseId`, slot.exerciseId, false);
    });
    shared.conditional.forEach((c, i) => {
      checkFlags(`${base}.conditional[${i}].flag`, c.flag);
      c.slots.forEach((slot, j) => {
        checkExercise(`${base}.conditional[${i}].slots[${j}].exerciseId`, slot.exerciseId, false);
      });
    });
  }

  const sessionIds = new Set<string>();
  template.blocks.forEach((block, b) => {
    block.weeks.forEach((week, w) => {
      week.retest?.forEach((id, i) => {
        if (!exercises.has(id))
          add(`blocks[${b}].weeks[${w}].retest[${i}]`, `unknown exercise '${id}'`);
      });
    });
    block.sessions.forEach((session, s) => {
      sessionIds.add(session.meta.id);
      session.sections.forEach((section, c) => {
        const sectionPath = `blocks[${b}].sessions[${s}].sections[${c}]`;
        section.addIf.forEach((item, i) => {
          checkFlags(`${sectionPath}.addIf[${i}].flag`, item.flag);
          checkExercise(`${sectionPath}.addIf[${i}].slot.exerciseId`, item.slot.exerciseId, false);
        });
        if (section.refEvenWeeks !== undefined && !(section.refEvenWeeks in template.shared)) {
          add(`${sectionPath}.refEvenWeeks`, `unknown shared section '${section.refEvenWeeks}'`);
        }
        section.slots?.forEach((slot, l) => {
          checkSlot(`${sectionPath}.slots[${l}]`, slot);
        });
        if (section.ref !== undefined && !(section.ref in template.shared)) {
          add(
            `blocks[${b}].sessions[${s}].sections[${c}].ref`,
            `unknown shared section '${section.ref}'`,
          );
        }
      });
    });
  });

  // Rule 5: protected first week for beginners and returners.
  const protectsReturners = template.requirements.targetStatuses.some((s) =>
    PROTECTED_STATUSES.has(s),
  );
  const firstBlock = template.blocks[0];
  if (protectsReturners && firstBlock) {
    const week1 = firstBlock.weeks.find((w) => w.index === 1);
    const i = firstBlock.weeks.findIndex((w) => w.index === 1);
    if (
      !week1 ||
      week1.loadFactor === undefined ||
      week1.loadFactor > 0.9 ||
      week1.rpeCap === undefined ||
      week1.rpeCap > 5
    ) {
      add(
        `blocks[0].weeks[${i < 0 ? 0 : i}]`,
        'templates for BEGINNER/RETURNING athletes must protect week 1: loadFactor <= 0.90 and rpeCap <= 5 (document 05 §4.2)',
      );
    }
  }

  // Rule 7: scheduling.order lists every session id exactly once.
  const order = template.scheduling.order;
  const duplicates = order.filter((id, i) => order.indexOf(id) !== i);
  const unknown = order.filter((id) => !sessionIds.has(id));
  const missing = [...sessionIds].filter((id) => !order.includes(id));
  if (duplicates.length || unknown.length || missing.length) {
    const parts = [
      duplicates.length ? `duplicates: ${duplicates.join(', ')}` : '',
      unknown.length ? `unknown sessions: ${unknown.join(', ')}` : '',
      missing.length ? `missing sessions: ${missing.join(', ')}` : '',
    ].filter(Boolean);
    add('scheduling.order', `must contain each session id exactly once (${parts.join('; ')})`);
  }

  // Gates are the only place a GATED exercise may appear (rule 6), and only when they open.
  template.gates.forEach((gate, g) => {
    gate.unlocks?.add.forEach((addition, i) => {
      checkSlot(`gates[${g}].unlocks.add[${i}].slot`, addition.slot, true);
    });
    if (gate.unlocks?.replace)
      checkSlot(`gates[${g}].unlocks.replace.with`, gate.unlocks.replace.with, true);
    gate.ifClosed?.add.forEach((addition, i) => {
      checkSlot(`gates[${g}].ifClosed.add[${i}].slot`, addition.slot, false);
    });
    if (gate.ifClosed?.replace)
      checkSlot(`gates[${g}].ifClosed.replace.with`, gate.ifClosed.replace.with, false);
  });

  return errors;
}
