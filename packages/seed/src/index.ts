/**
 * @complete-athlete/seed — turns the YAML seed files (exercise library, skill
 * ladders, program templates) into validated domain objects.
 *
 * Two layers, in order (document 15 §4, ADR 0005, ADR 0010):
 *   1. shape: each file is parsed with the zod schema from @complete-athlete/domain
 *   2. relations: ids referenced across files must exist, and the program template
 *      passes `validateProgramTemplate` against the exercise index
 * Every problem is reported with file and path so the author fixes the YAML, not the code.
 */
import {
  Exercise,
  type ExerciseIndex,
  indexExercises,
  ProgramTemplate,
  SkillLadder,
  validateProgramTemplate,
} from '@complete-athlete/domain';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

export interface SeedIssue {
  file: string;
  path: string;
  message: string;
}

/** Raw file contents keyed by a display name (usually the path relative to `seed/`). */
export interface SeedTexts {
  exercises: { file: string; text: string };
  skills: { file: string; text: string };
  programs: { file: string; text: string }[];
}

export interface Seed {
  exercises: Exercise[];
  skills: SkillLadder[];
  programs: ProgramTemplate[];
}

const ExercisesFile = z.object({ exercises: z.array(Exercise).min(1) });
const SkillsFile = z.object({ skills: z.array(SkillLadder).min(1) });

/** `["blocks", 0, "sessions", 2]` → `blocks[0].sessions[2]`. */
export function formatPath(path: readonly PropertyKey[]): string {
  return path.reduce<string>((acc, segment) => {
    if (typeof segment === 'number') return `${acc}[${segment}]`;
    return acc ? `${acc}.${String(segment)}` : String(segment);
  }, '');
}

function parseFile<T extends z.ZodType>(
  file: string,
  text: string,
  schema: T,
): { value?: z.output<T>; issues: SeedIssue[] } {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (error) {
    return { issues: [{ file, path: '', message: `YAML: ${(error as Error).message}` }] };
  }
  const result = schema.safeParse(raw);
  if (result.success) return { value: result.data, issues: [] };
  return {
    issues: result.error.issues.map((issue) => ({
      file,
      path: formatPath(issue.path),
      message: issue.message,
    })),
  };
}

/** Layer 1: shapes. Returns the seed only when every file parsed. */
export function parseSeed(texts: SeedTexts): { seed?: Seed; issues: SeedIssue[] } {
  const issues: SeedIssue[] = [];
  const exercises = parseFile(texts.exercises.file, texts.exercises.text, ExercisesFile);
  const skills = parseFile(texts.skills.file, texts.skills.text, SkillsFile);
  const programs = texts.programs.map((p) => parseFile(p.file, p.text, ProgramTemplate));
  issues.push(...exercises.issues, ...skills.issues, ...programs.flatMap((p) => p.issues));
  if (issues.length > 0 || !exercises.value || !skills.value) return { issues };
  const templates: ProgramTemplate[] = [];
  for (const p of programs) if (p.value) templates.push(p.value);
  return {
    seed: {
      exercises: exercises.value.exercises,
      skills: skills.value.skills,
      programs: templates,
    },
    issues,
  };
}

/** Layer 2: relations between files. `files` names are used in the reported issues. */
export function validateSeed(
  seed: Seed,
  files: { exercises: string; skills: string; programs: string[] },
): SeedIssue[] {
  const issues: SeedIssue[] = [];
  const index: ExerciseIndex = indexExercises(seed.exercises);

  // exercises: unique ids, regressions/progressions point at real exercises
  const seen = new Set<string>();
  seed.exercises.forEach((exercise, i) => {
    if (seen.has(exercise.id)) {
      issues.push({
        file: files.exercises,
        path: `exercises[${i}].id`,
        message: `duplicate id '${exercise.id}'`,
      });
    }
    seen.add(exercise.id);
    for (const [field, ids] of [
      ['regressions', exercise.regressions],
      ['progressions', exercise.progressions],
    ] as const) {
      ids.forEach((id, j) => {
        if (!index.has(id)) {
          issues.push({
            file: files.exercises,
            path: `exercises[${i}].${field}[${j}]`,
            message: `unknown exercise '${id}'`,
          });
        }
      });
    }
  });

  // skills: unique skillId, every level exercise exists
  const ladders = new Map(seed.skills.map((ladder) => [ladder.skillId, ladder]));
  seed.skills.forEach((ladder, i) => {
    ladder.levels.forEach((level, j) => {
      if (!index.has(level.exerciseId)) {
        issues.push({
          file: files.skills,
          path: `skills[${i}].levels[${j}].exerciseId`,
          message: `unknown exercise '${level.exerciseId}'`,
        });
      }
    });
  });
  if (ladders.size !== seed.skills.length) {
    issues.push({ file: files.skills, path: 'skills', message: 'skillId must be unique' });
  }

  // programs: rules above the schema + references to ladders and parameters
  seed.programs.forEach((template, p) => {
    const file = files.programs[p] ?? `programs[${p}]`;
    for (const error of validateProgramTemplate(template, index)) {
      issues.push({ file, path: error.path, message: error.message });
    }
    template.skills.forEach((usage, i) => {
      if (!ladders.has(usage.skillId)) {
        issues.push({
          file,
          path: `skills[${i}].skillId`,
          message: `unknown skill ladder '${usage.skillId}'`,
        });
      }
    });
    template.parameters.skillLevels?.ladders.forEach((skillId, i) => {
      if (!ladders.has(skillId)) {
        issues.push({
          file,
          path: `parameters.skillLevels.ladders[${i}]`,
          message: `unknown skill ladder '${skillId}'`,
        });
      }
    });
    for (const [field, ids] of [
      ['required', template.parameters.e1rm.required],
      ['optional', template.parameters.e1rm.optional],
    ] as const) {
      ids.forEach((id, i) => {
        if (!index.has(id)) {
          issues.push({
            file,
            path: `parameters.e1rm.${field}[${i}]`,
            message: `unknown exercise '${id}'`,
          });
        }
      });
    }
    template.blocks.forEach((block, b) => {
      block.sessions.forEach((session, s) => {
        session.sections.forEach((section, c) => {
          section.slots?.forEach((slot, l) => {
            if (slot.progression.type === 'skill_level' && !ladders.has(slot.progression.skillId)) {
              issues.push({
                file,
                path: `blocks[${b}].sessions[${s}].sections[${c}].slots[${l}].progression.skillId`,
                message: `unknown skill ladder '${slot.progression.skillId}'`,
              });
            }
          });
        });
      });
    });
  });

  return issues;
}

/** Both layers. The seed is returned only when there are no issues at all. */
export function checkSeed(texts: SeedTexts): { seed?: Seed; issues: SeedIssue[] } {
  const parsed = parseSeed(texts);
  if (!parsed.seed) return parsed;
  const issues = validateSeed(parsed.seed, {
    exercises: texts.exercises.file,
    skills: texts.skills.file,
    programs: texts.programs.map((p) => p.file),
  });
  return issues.length > 0 ? { issues } : { seed: parsed.seed, issues };
}
