import { describe, expect, it } from 'vitest';
import { incrementFor, roundDirectional, roundLoad, stepSizeFor } from './rounding.js';

describe('roundLoad (document 05 §8)', () => {
  it.each([
    [68.5, 2.5, 67.5],
    [72.3, 2.5, 72.5],
    [76.1, 2.5, 75],
    [66.6, 2.5, 67.5],
    [50.8, 2.5, 50],
    [53.6, 2.5, 52.5],
    [56.4, 2.5, 57.5],
    [43.5, 5, 45],
    [45.9, 5, 45],
    [48.3, 5, 50],
    [74.2, 2.5, 75],
  ])('%s → %s (step %s)', (kg, increment, expected) => {
    expect(roundLoad(kg, increment)).toBe(expected);
  });

  it('keeps a decrease below and an increase above the current load', () => {
    expect(roundDirectional(70 * 0.96, 70, 2.5, 'down')).toBe(67.5);
    expect(roundDirectional(69.9, 70, 2.5, 'down')).toBe(67.5);
    expect(roundDirectional(70.1, 70, 2.5, 'up')).toBe(72.5);
    expect(roundDirectional(1, 2.5, 2.5, 'down')).toBe(0);
  });

  it('knows the increment and step per equipment', () => {
    expect(incrementFor({ mode: 'kg', kg: 5 })).toBe(2.5);
    expect(stepSizeFor({ mode: 'kg', kg: 5 })).toBe(5);
    expect(incrementFor({ mode: 'pin' })).toBe(5);
    expect(incrementFor({ mode: 'pin' }, { pinKg: 2.5 })).toBe(2.5);
    expect(incrementFor({ mode: 'pair' })).toBe(2);
    expect(incrementFor({ mode: 'none' })).toBeNull();
    expect(stepSizeFor({ mode: 'none' })).toBeNull();
    expect(() => roundLoad(10, 0)).toThrow(RangeError);
  });
});
