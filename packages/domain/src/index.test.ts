import { describe, expect, it } from 'vitest';
import { FORMAT_VERSION, parseSemVer } from './index.js';

describe('parseSemVer', () => {
  it('parses the current format version', () => {
    expect(parseSemVer(FORMAT_VERSION)).toEqual({ major: 0, minor: 1, patch: 0 });
  });

  it('rejects malformed versions', () => {
    expect(parseSemVer('1.2')).toBeNull();
    expect(parseSemVer('a.b.c')).toBeNull();
  });
});
