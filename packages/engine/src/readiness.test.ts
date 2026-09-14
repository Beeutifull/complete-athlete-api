import { describe, expect, it } from 'vitest';
import { readinessSignal } from './readiness.js';

const ci = (
  sleep: number,
  energy: number,
  soreness: number,
  stress: number,
  motivation: number,
  pain = false,
) => ({
  sleep,
  energy,
  soreness,
  stress,
  motivation,
  pain,
});

describe('readinessSignal (document 05 §6)', () => {
  it('reference athlete baseline 3/4/5/3/5 = 20 → NORMAL', () => {
    expect(readinessSignal(ci(3, 4, 5, 3, 5))).toMatchObject({
      score: 20,
      signal: 'NORMAL',
      volumeFactor: 1,
      rpeDelta: 0,
      pain: false,
    });
  });

  it('13–17 → NO_INCREASE, volume unchanged', () => {
    expect(readinessSignal(ci(3, 3, 3, 3, 3))).toMatchObject({
      score: 15,
      signal: 'NO_INCREASE',
      volumeFactor: 1,
    });
    expect(readinessSignal(ci(3, 3, 3, 4, 4)).signal).toBe('NO_INCREASE'); // 17
    expect(readinessSignal(ci(4, 3, 4, 4, 3)).signal).toBe('NORMAL'); // 18
  });

  it('≤ 12, or sleep ≤ 2, or soreness ≤ 2 → REDUCED: −30% volume, RPE −1', () => {
    expect(readinessSignal(ci(3, 2, 3, 2, 2))).toMatchObject({
      score: 12,
      signal: 'REDUCED',
      volumeFactor: 0.7,
      rpeDelta: -1,
    });
    expect(readinessSignal(ci(2, 5, 5, 5, 5))).toMatchObject({ score: 22, signal: 'REDUCED' });
    expect(readinessSignal(ci(5, 5, 2, 5, 5))).toMatchObject({ signal: 'REDUCED' });
    expect(readinessSignal(ci(5, 5, 2, 5, 5)).reason).toContain('upala');
  });

  it('two REDUCED days in a row suggest swapping strength for Zone 2 + mobility', () => {
    expect(readinessSignal(ci(2, 3, 3, 3, 3)).swapSuggested).toBe(false);
    const second = readinessSignal(ci(2, 3, 3, 3, 3), { previousReduced: true });
    expect(second.swapSuggested).toBe(true);
    expect(second.reason).toMatch(/Zone 2/);
  });

  it('pain is reported alongside the signal and points to the pain flow first', () => {
    const r = readinessSignal(ci(5, 5, 5, 5, 5, true));
    expect(r.pain).toBe(true);
    expect(r.signal).toBe('NORMAL');
    expect(r.reason).toMatch(/pain flow/);
  });

  it('rejects answers outside 1–5', () => {
    expect(() => readinessSignal(ci(0, 3, 3, 3, 3))).toThrow(RangeError);
    expect(() => readinessSignal(ci(3, 3, 3, 3, 6))).toThrow(RangeError);
  });
});
