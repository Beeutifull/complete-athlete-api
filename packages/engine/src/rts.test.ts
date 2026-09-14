import { describe, expect, it } from 'vitest';
import { e1rm, pct, pctInfo } from './rts.js';

describe('RTS table (document 05 §3.4)', () => {
  it.each([
    [6, 8, 0.786],
    [6, 7.5, 0.774],
    [6, 7, 0.762],
    [6, 6, 0.739],
    [8, 6, 0.68],
    [10, 7, 0.653],
    [10, 10, 0.739],
    [11, 10, 70.7 / 100],
    [12, 10, 0.68],
    [13, 10, 0.653],
    [1, 10, 1],
    [5, 8, 0.811],
  ])('%i reps @ RPE %s = %s', (reps, rpe, expected) => {
    expect(pct(reps, rpe)).toBeCloseTo(expected, 3);
  });

  it('one whole RPE shifts one repetition: 5 @ 8 = 6 @ 9 = 7 @ 10', () => {
    expect(pct(5, 8)).toBe(pct(6, 9));
    expect(pct(6, 9)).toBe(pct(7, 10));
  });

  it('flags values past the table as extrapolated (working loads only)', () => {
    expect(pctInfo(13, 10)).toMatchObject({ extrapolated: false });
    expect(pctInfo(15, 8)).toMatchObject({ extrapolated: true });
    expect(pctInfo(15, 8).pct).toBeLessThan(pctInfo(14, 8).pct);
    expect(pctInfo(12, 8.5).extrapolated).toBe(false);
  });

  it('rejects impossible inputs', () => {
    expect(() => pct(0, 8)).toThrow(RangeError);
    expect(() => pct(6, 8.3)).toThrow(RangeError);
    expect(() => pct(6, 11)).toThrow(RangeError);
    expect(pctInfo(30, 4).extrapolated).toBe(true);
    expect(() => pct(31, 4)).toThrow(RangeError);
  });
});

describe('e1rm (document 05 §3.4, §8)', () => {
  it.each([
    [80, 6, 7.5, 103],
    [75, 6, 7, 98],
    [65, 6, 8, 83],
    [57.5, 6, 7.5, 74],
  ])('%s kg × %i @ %s → %i', (kg, reps, rpe, expected) => {
    expect(e1rm(kg, reps, rpe)).toBe(expected);
  });

  it('is null below RPE 7, above 8 reps, or on extrapolated values', () => {
    expect(e1rm(70, 6, 6.5)).toBeNull();
    expect(e1rm(70, 9, 8)).toBeNull();
    expect(e1rm(70, 8, 7)).not.toBeNull();
    expect(() => e1rm(0, 6, 8)).toThrow(RangeError);
  });
});
