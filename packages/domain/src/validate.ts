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

  const checkSlot = (path: string, slot: ExerciseSlot): void => {
    checkExercise(`${path}.exerciseId`, slot.exerciseId, false);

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

    slot.overrides.forEach((override, i) => {
      const replacement = override.set.exerciseId;
      if (typeof replacement === 'string')
        checkExercise(`${path}.overrides[${i}].set.exerciseId`, replacement, false);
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
      c.slots.forEach((slot, j) => {
        checkExercise(`${base}.conditional[${i}].slots[${j}].exerciseId`, slot.exerciseId, false);
      });
    });
  }

  const sessionIds = new Set<string>();
  template.blocks.forEach((block, b) => {
    block.sessions.forEach((session, s) => {
      sessionIds.add(session.meta.id);
      session.sections.forEach((section, c) => {
        const sectionPath = `blocks[${b}].sessions[${s}].sections[${c}]`;
        section.addIf.forEach((item, i) => {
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

  // Gates may reference GATED exercises (that is their purpose); only check that ids exist.
  type GateUnlocks = {
    add?: { slot?: { exerciseId?: string } };
    replace?: { with?: { exerciseId?: string } };
  };
  template.gates.forEach((gate, g) => {
    const unlocks = gate.unlocks as GateUnlocks | undefined;
    const added = unlocks?.add?.slot?.exerciseId;
    if (added) checkExercise(`gates[${g}].unlocks.add.slot.exerciseId`, added, true);
    const replaced = unlocks?.replace?.with?.exerciseId;
    if (replaced) checkExercise(`gates[${g}].unlocks.replace.with.exerciseId`, replaced, true);
    const closed = (gate.ifClosed as GateUnlocks | undefined)?.add?.slot?.exerciseId;
    if (closed) checkExercise(`gates[${g}].ifClosed.add.slot.exerciseId`, closed, false);
  });

  return errors;
}
