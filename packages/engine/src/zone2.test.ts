import { describe, expect, it } from 'vitest';
import { applyDrift, driftAdjustment, hrDriftPct, zone2Range } from './zone2.js';

describe('zone2Range (document 05 §4.3, §8)', () => {
  it('reference athlete: 34 y, resting 60 → HRmax 184, HRR 124, 110–129, test at 124', () => {
    expect(zone2Range({ age: 34, restingHr: 60 })).toEqual({
      hrMax: 184,
      hrr: 124,
      floor: 110,
      ceiling: 129,
      testTargetHr: 124,
    });
  });

  it('a wearable max above Tanaka raises HRmax', () => {
    expect(zone2Range({ age: 34, restingHr: 60, observedMaxHr: 190 }).hrMax).toBe(190);
    expect(zone2Range({ age: 34, restingHr: 60, observedMaxHr: 170 }).hrMax).toBe(184);
  });

  it('a high resting HR makes the Karvonen bound the binding one', () => {
    // HRmax 184, resting 85: 85 + 0.65 × 99 = 149.4 vs 128.8 → 129 still; resting 30: 30 + 0.65 × 154 = 130.1 → 129
    expect(zone2Range({ age: 34, restingHr: 85 }).ceiling).toBe(129);
    // resting 20 (extreme): 20 + 0.65 × 164 = 126.6 → 127 < 129
    expect(zone2Range({ age: 34, restingHr: 20 }).ceiling).toBe(127);
  });

  it('without a resting HR the ceiling is 70% of HRmax', () => {
    expect(zone2Range({ age: 34 })).toMatchObject({ hrr: null, ceiling: 129, floor: 110 });
    expect(() => zone2Range({ age: 0 })).toThrow(RangeError);
  });
});

describe('drift', () => {
  it('reference test: 123 → 127 = 3.3% → ceiling +5 next time', () => {
    expect(hrDriftPct(123, 127)).toBe(3.3);
    expect(driftAdjustment(3.3)).toBe(5);
    expect(applyDrift(zone2Range({ age: 34, restingHr: 60 }), 3.3)).toMatchObject({
      ceiling: 134,
      testTargetHr: 129,
      floor: 110,
    });
  });

  it('3.5–5% keeps, > 5% lowers, and no rise without a passed talk test', () => {
    expect(driftAdjustment(3.5)).toBe(0);
    expect(driftAdjustment(5)).toBe(0);
    expect(driftAdjustment(5.1)).toBe(-5);
    expect(driftAdjustment(2, false)).toBe(0);
    expect(() => hrDriftPct(0, 120)).toThrow(RangeError);
  });
});
