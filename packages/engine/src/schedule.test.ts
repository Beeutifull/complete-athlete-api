import { describe, expect, it } from 'vitest';
import { scheduleWeek } from './schedule.js';

/** Block 1 defaults (document 07 §2): A Mon, Z Tue, B Thu, R Fri, C Sat; strength = A, B, C. */
const base = {
  order: ['A', 'Z', 'B', 'R', 'C'],
  dayMapping: { A: 'MON', Z: 'TUE', B: 'THU', R: 'FRI', C: 'SAT' } as const,
  strengthSessions: ['A', 'B', 'C'],
  carryOverMax: 1,
  dropPriority: ['C', 'Z', 'R'],
};

describe('scheduleWeek (document 07 §2)', () => {
  it('on track from Monday: every session on its own day', () => {
    const s = scheduleWeek({ ...base, today: 'MON', done: [] });
    expect(s.planned).toEqual([
      { sessionId: 'A', day: 'MON' },
      { sessionId: 'Z', day: 'TUE' },
      { sessionId: 'B', day: 'THU' },
      { sessionId: 'R', day: 'FRI' },
      { sessionId: 'C', day: 'SAT' },
    ]);
    expect(s.next).toBe('A');
    expect(s.carryOver).toEqual([]);
    expect(s.dropped).toEqual([]);
  });

  it('missed session: Thursday B skipped → Friday takes B, R and C shift, 48 h kept', () => {
    const s = scheduleWeek({ ...base, today: 'FRI', done: ['A', 'Z'], lastStrengthDay: 'MON' });
    expect(s.planned).toEqual([
      { sessionId: 'B', day: 'FRI' },
      { sessionId: 'R', day: 'SAT' },
      { sessionId: 'C', day: 'SUN' },
    ]);
    expect(s.next).toBe('B');
  });

  it('changed days: user trains Tue/Wed/Fri/Sat/Sun → mapping drives the plan, gaps respected', () => {
    const s = scheduleWeek({
      ...base,
      dayMapping: { A: 'TUE', Z: 'WED', B: 'FRI', R: 'SAT', C: 'SUN' },
      today: 'TUE',
      done: [],
    });
    expect(s.planned.map((p) => `${p.sessionId}:${p.day}`)).toEqual([
      'A:TUE',
      'Z:WED',
      'B:FRI',
      'R:SAT',
      'C:SUN',
    ]);
  });

  it('only two strength sessions fit: C carries over as next week’s first session', () => {
    const s = scheduleWeek({ ...base, today: 'SAT', done: ['A', 'Z'], lastStrengthDay: 'MON' });
    expect(s.planned).toEqual([
      { sessionId: 'B', day: 'SAT' },
      { sessionId: 'R', day: 'SUN' },
    ]);
    expect(s.carryOver).toEqual(['C']);
    expect(s.dropped).toEqual([]);
  });

  it('Zone 2 / mobility double up on a strength day when that is the only way to fit them', () => {
    const s = scheduleWeek({ ...base, today: 'SUN', done: ['A', 'Z'], lastStrengthDay: 'MON' });
    expect(s.planned).toEqual([
      { sessionId: 'B', day: 'SUN' },
      { sessionId: 'R', day: 'SUN' },
    ]);
    expect(s.carryOver).toEqual(['C']);
  });

  it('strength beyond the carry-over cap is dropped by priority, others too', () => {
    const s = scheduleWeek({ ...base, today: 'SUN', done: [], lastStrengthDay: undefined });
    // Sunday: A (strength) + Z double up; B and C cannot (48 h); R cannot (only one non-strength per day)
    expect(s.planned).toEqual([
      { sessionId: 'A', day: 'SUN' },
      { sessionId: 'Z', day: 'SUN' },
    ]);
    expect(s.carryOver).toEqual(['B']);
    expect(s.dropped).toEqual(['C', 'R']);
  });

  it('a strength session too soon after the last one waits for the gap', () => {
    const s = scheduleWeek({ ...base, today: 'TUE', done: ['A'], lastStrengthDay: 'MON' });
    expect(s.planned.find((p) => p.sessionId === 'B')?.day).toBe('THU');
    expect(s.next).toBe('Z');
  });

  it('nothing left → empty plan', () => {
    expect(scheduleWeek({ ...base, today: 'SUN', done: ['A', 'Z', 'B', 'R', 'C'] })).toEqual({
      next: null,
      planned: [],
      carryOver: [],
      dropped: [],
    });
  });
});
