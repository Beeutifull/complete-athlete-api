import { z } from 'zod';
import { Assessment, ParameterValues, ProgramAssignment } from './athlete.js';
import { Exercise } from './exercise.js';
import { ProgramTemplate } from './program.js';
import { SkillLadder } from './skill.js';
import { ResolvedSession, WorkoutLog } from './workout.js';

export type JsonSchema = Record<string, unknown> & { $schema?: string; $id?: string };

const PUBLIC_SCHEMAS = {
  Exercise,
  SkillLadder,
  ProgramTemplate,
  ProgramAssignment,
  ParameterValues,
  Assessment,
  ResolvedSession,
  WorkoutLog,
} as const;

export type PublicSchemaName = keyof typeof PUBLIC_SCHEMAS;

/**
 * JSON Schema (draft 2020-12) for every public entity, generated from the zod
 * schemas so the two can never disagree (ADR 0005). Refinements (superRefine,
 * cross-field rules) are not expressible in JSON Schema; those live in
 * `validateProgramTemplate` and in the zod schemas themselves.
 */
export function generateJsonSchemas(): Record<PublicSchemaName, JsonSchema> {
  const out = {} as Record<PublicSchemaName, JsonSchema>;
  for (const [name, schema] of Object.entries(PUBLIC_SCHEMAS) as [PublicSchemaName, z.ZodType][]) {
    const json = z.toJSONSchema(schema, {
      target: 'draft-2020-12',
      io: 'input',
      unrepresentable: 'any',
    }) as JsonSchema;
    out[name] = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      $id: `https://complete-athlete.dev/schema/${name}.schema.json`,
      title: name,
      ...json,
    };
  }
  return out;
}
