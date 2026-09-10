import { describe, expect, it } from 'vitest';
import { buildInfo } from './build-info.js';

describe('buildInfo', () => {
  it('falls back to dev when GIT_SHA is missing', () => {
    expect(buildInfo({})).toEqual({
      name: 'complete-athlete-api',
      version: '0.1.0',
      gitSha: 'dev',
    });
  });

  it('reads the injected sha', () => {
    expect(buildInfo({ GIT_SHA: 'abc123' }).gitSha).toBe('abc123');
  });
});
