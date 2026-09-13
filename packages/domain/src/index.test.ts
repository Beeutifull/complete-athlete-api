import { describe, expect, it } from 'vitest';
import * as domain from './index.js';

describe('domain package surface', () => {
  it('exports the format version and semver parser', () => {
    expect(domain.parseSemVer(domain.FORMAT_VERSION)).toEqual({ major: 0, minor: 1, patch: 0 });
  });

  it('exports every schema the seed validator and API need', () => {
    for (const name of [
      'Exercise',
      'SkillLadder',
      'ProgramTemplate',
      'ProgressionRule',
      'Prescription',
      'Assessment',
      'CheckIn',
      'ParameterValues',
      'ProgramAssignment',
      'ResolvedSession',
      'SetLog',
      'Pattern',
      'AclClass',
    ] as const) {
      expect(domain[name], name).toBeDefined();
      expect(typeof (domain[name] as { parse?: unknown }).parse, name).toBe('function');
    }
    expect(typeof domain.validateProgramTemplate).toBe('function');
    expect(typeof domain.indexExercises).toBe('function');
  });
});
