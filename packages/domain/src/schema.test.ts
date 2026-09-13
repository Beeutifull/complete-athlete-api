import { describe, expect, it } from 'vitest';
import { generateJsonSchemas } from './schema.js';

describe('generateJsonSchemas (document 15 §1, §4)', () => {
  const schemas = generateJsonSchemas();

  it('produces one JSON Schema per public entity', () => {
    expect(Object.keys(schemas).sort()).toEqual(
      [
        'Assessment',
        'Exercise',
        'ParameterValues',
        'ProgramAssignment',
        'ProgramTemplate',
        'ResolvedSession',
        'SkillLadder',
        'WorkoutLog',
      ].sort(),
    );
  });

  it('emits draft 2020-12 documents with an $id per entity', () => {
    for (const [name, schema] of Object.entries(schemas)) {
      expect(schema.$schema, name).toBe('https://json-schema.org/draft/2020-12/schema');
      expect(schema.$id, name).toBe(`https://complete-athlete.dev/schema/${name}.schema.json`);
    }
  });

  it('keeps the exercise id pattern in the generated schema', () => {
    const exercise = schemas.Exercise as { properties: { id: { pattern?: string } } };
    expect(exercise.properties.id.pattern).toContain('[a-z]');
  });
});
