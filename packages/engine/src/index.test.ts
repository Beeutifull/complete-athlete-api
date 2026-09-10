import { describe, expect, it } from 'vitest';
import { roundToIncrement } from './index.js';

describe('roundToIncrement', () => {
  it('rounds to 2.5 kg by default (document 05 §4.2)', () => {
    expect(roundToIncrement(68.5)).toBe(67.5);
    expect(roundToIncrement(72.3)).toBe(72.5);
    expect(roundToIncrement(76.1)).toBe(75);
  });

  it('supports other increments', () => {
    expect(roundToIncrement(43.5, 5)).toBe(45);
  });

  it('rejects non-positive increments', () => {
    expect(() => roundToIncrement(10, 0)).toThrow(RangeError);
  });
});
