import { describe, expect, it } from 'vitest';
import * as domain from './index.js';

describe('domain package surface', () => {
  it('exports the format version and semver parser', () => {
    expect(domain.parseSemVer(domain.FORMAT_VERSION)).toEqual({ major: 0, minor: 1, patch: 0 });
  });

  it('exports every schema the seed validator and API need', () => {
    // Listed explicitly (not `domain[name]`) so a renamed export fails typecheck, not only the test.
    const schemas = {
      Exercise: domain.Exercise,
      SkillLadder: domain.SkillLadder,
      ProgramTemplate: domain.ProgramTemplate,
      ProgressionRule: domain.ProgressionRule,
      Prescription: domain.Prescription,
      Assessment: domain.Assessment,
      CheckIn: domain.CheckIn,
      ParameterValues: domain.ParameterValues,
      ProgramAssignment: domain.ProgramAssignment,
      ResolvedSession: domain.ResolvedSession,
      SetLog: domain.SetLog,
      ExerciseLog: domain.ExerciseLog,
      WorkoutLog: domain.WorkoutLog,
      Pattern: domain.Pattern,
      AclClass: domain.AclClass,
    };
    for (const [name, schema] of Object.entries(schemas)) {
      expect(schema, name).toBeDefined();
      expect(typeof schema.parse, name).toBe('function');
    }
    expect(typeof domain.validateProgramTemplate).toBe('function');
    expect(typeof domain.indexExercises).toBe('function');
  });
});
