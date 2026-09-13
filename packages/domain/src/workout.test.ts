import { describe, expect, it } from 'vitest';
import { ResolvedSession, SetLog } from './workout.js';

describe('SetLog', () => {
  it('parses a logged set with weight, reps and RPE in 0.5 steps', () => {
    const s = SetLog.parse({
      setIndex: 1,
      plannedReps: 6,
      plannedKg: 67.5,
      actualReps: 6,
      actualKg: 67.5,
      rpe: 5.5,
      completed: true,
    });
    expect(s.rpe).toBe(5.5);
  });

  it('rejects RPE that is not a 0.5 step', () => {
    expect(
      SetLog.safeParse({
        setIndex: 1,
        plannedReps: 6,
        plannedKg: 60,
        actualReps: 6,
        actualKg: 60,
        rpe: 6.3,
        completed: true,
      }).success,
    ).toBe(false);
  });
});

describe('ResolvedSession (document 15 §6)', () => {
  it('parses a resolved session with loads derived per slot', () => {
    const session = ResolvedSession.parse({
      date: '2026-09-14',
      template: { program: 'hybrid_return_foundation_v1', block: 'block_1', week: 1, session: 'A' },
      phase: 'CALIBRATION',
      sections: [
        {
          type: 'MAIN_STRENGTH',
          slots: [
            {
              exerciseId: 'back_squat',
              variant: 'heels_elevated',
              sets: 3,
              reps: 6,
              loadKg: 67.5,
              rpeTarget: { max: 5 },
              restSec: 150,
              source: 'e1RM 103 × 0.739 × 0.90',
              aclNote: 'kontrolisano poslednjih 30°',
            },
          ],
        },
        { type: 'ZONE_2', slots: [{ exerciseId: 'bike', minutes: 10, hr: [110, 125] }] },
      ],
    });
    expect(session.sections[0]?.slots[0]?.loadKg).toBe(67.5);
  });
});
