import { describe, expect, it } from 'vitest';
import { initialLoad, loadTargets } from './loads.js';

const returning = 'RETURNING_AFTER_BREAK' as const;

describe('initial loads for the reference athlete (document 05 §8)', () => {
  it.each([
    ['squat 3×6 @ [6,7], e1RM 103', 103, 6, 6, { mode: 'kg', kg: 5 }, undefined, [67.5, 72.5, 75]],
    ['RDL 2×8 @ [6,7], e1RM 98', 98, 8, 6, { mode: 'kg', kg: 5 }, undefined, [60, 62.5, 67.5]],
    ['bench 3×8 @ [6,7], e1RM 83', 83, 8, 6, { mode: 'kg', kg: 2.5 }, undefined, [50, 52.5, 57.5]],
    [
      'pulldown 3×8–10 maxRpe 7, e1RM 74, pin 5',
      74,
      10,
      7,
      { mode: 'pin' },
      { pinKg: 5 },
      [45, 45, 50],
    ],
  ] as const)('%s → weeks 1/2/3', (_label, e1rm, reps, targetRpe, step, rounding, expected) => {
    const weeks = [1, 2, 3].map(
      (week) => initialLoad({ e1rm, reps, targetRpe, status: returning, week, step, rounding }).kg,
    );
    expect(weeks).toEqual(expected);
  });

  it('week 4+ equals week 3 (the rules take over from there)', () => {
    const w3 = initialLoad({
      e1rm: 103,
      reps: 6,
      targetRpe: 6,
      status: returning,
      week: 3,
      step: { mode: 'kg', kg: 5 },
    });
    const w6 = initialLoad({
      e1rm: 103,
      reps: 6,
      targetRpe: 6,
      status: returning,
      week: 6,
      step: { mode: 'kg', kg: 5 },
    });
    expect(w6.kg).toBe(w3.kg);
    expect(w3.factor).toBeCloseTo(0.739, 3);
  });

  it('CONSISTENT starts one RPE under target and closes the gap (no protective week)', () => {
    const load = (week: number) =>
      initialLoad({
        e1rm: 103,
        reps: 6,
        targetRpe: 7,
        status: 'CONSISTENT',
        week,
        step: { mode: 'kg', kg: 5 },
      });
    expect(load(1).factor).toBeCloseTo(0.739, 3); // pct(6, 6)
    expect(load(2).factor).toBeCloseTo(0.751, 3); // pct(6, 6.5)
    expect(load(3).factor).toBeCloseTo(0.762, 3); // pct(6, 7)
    expect(load(1).kg).toBe(75);
  });

  it('without an e1RM: week 1 is the last ramp weight × 0.90, later weeks are undefined here', () => {
    const w1 = initialLoad({
      e1rm: null,
      reps: 6,
      targetRpe: 6,
      status: returning,
      week: 1,
      step: { mode: 'kg', kg: 5 },
      lastRampKg: 60,
    });
    expect(w1).toMatchObject({ kg: 55, basis: 'ramp' });
    expect(
      initialLoad({
        e1rm: null,
        reps: 6,
        targetRpe: 6,
        status: returning,
        week: 2,
        step: { mode: 'kg', kg: 5 },
        lastRampKg: 60,
      }),
    ).toMatchObject({ kg: null, basis: 'none' });
    expect(
      initialLoad({
        e1rm: null,
        reps: 6,
        targetRpe: 6,
        status: returning,
        week: 1,
        step: { mode: 'kg', kg: 5 },
      }).basis,
    ).toBe('none');
  });
});

describe('loadTargets from a slot', () => {
  it('rpe_based: fixed reps and the range minimum; double progression: range max and maxRpe', () => {
    expect(loadTargets({ reps: 6, rpe: [6, 7] }, { type: 'rpe_based', targetRpe: [6, 7] })).toEqual(
      { reps: 6, targetRpe: 6 },
    );
    expect(
      loadTargets({ reps: [8, 10], maxRpe: 8 }, { type: 'double_progression', maxRpe: 7 }),
    ).toEqual({ reps: 10, targetRpe: 7 });
    expect(loadTargets({ reps: [8, 10] }, { type: 'double_progression' })).toBeNull();
    expect(loadTargets({ seconds: 30 } as never, { type: 'duration_progression' })).toBeNull();
  });
});

describe('posle ponovne procene nema zaštitne nedelje (dokument 08 §6)', () => {
  const base = {
    e1rm: 116,
    reps: 5,
    targetRpe: 6.5,
    status: 'RETURNING_AFTER_BREAK' as const,
    step: { mode: 'kg' as const },
  };

  it('prva nedelja bloka ide na pun pct, bez množenja sa 0,90', () => {
    const first = initialLoad({ ...base, week: 1 });
    const after = initialLoad({ ...base, week: 1, afterReassessment: true });
    expect(first.weekFactor).toBe(0.9);
    expect(after.weekFactor).toBeNull();
    expect(after.kg as number).toBeGreaterThan(first.kg as number);
    // ista težina koju bi ta nedelja dobila da je treća: targeti bloka već nose rampu nazad
    expect(after.kg).toBe(initialLoad({ ...base, week: 3 }).kg);
  });

  it('izvor i dalje kaže iz čega je izračunato', () => {
    const after = initialLoad({ ...base, week: 1, afterReassessment: true });
    expect(after.basis).toBe('e1rm');
    expect(after.factor).not.toBeNull();
  });
});
