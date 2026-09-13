import { describe, expect, it } from 'vitest';
import { ExerciseLog, ResolvedSession, SetLog, WorkoutLog } from './workout.js';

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

describe('WorkoutLog (what the engine reads after a session, document 06)', () => {
  const base = {
    athleteId: 'ath_1',
    date: '2026-09-14',
    template: { program: 'hybrid_return_foundation_v1', block: 'block_1', week: 1, session: 'A' },
    phase: 'CALIBRATION',
    status: 'COMPLETED',
    startedAt: '2026-09-14T18:00:00+02:00',
    finishedAt: '2026-09-14T19:10:00+02:00',
    checkIn: { sleep: 4, energy: 4, soreness: 2, stress: 2, motivation: 5, pain: false },
    exercises: [
      {
        sectionType: 'MAIN_STRENGTH',
        exerciseId: 'back_squat',
        variant: 'heels_elevated',
        sets: [
          {
            setIndex: 1,
            plannedReps: 6,
            plannedKg: 67.5,
            actualReps: 6,
            actualKg: 67.5,
            rpe: 5,
            completed: true,
          },
          {
            setIndex: 2,
            plannedReps: 6,
            plannedKg: 67.5,
            actualReps: 6,
            actualKg: 67.5,
            rpe: 5.5,
            completed: true,
          },
        ],
      },
    ],
  };

  it('parses a completed workout with check-in and logged sets', () => {
    const log = WorkoutLog.parse(base);
    expect(log.exercises[0]?.sets).toHaveLength(2);
    expect(log.checkIn?.motivation).toBe(5);
  });

  it('keeps the planned exercise when a substitution was performed', () => {
    const log = WorkoutLog.parse({
      ...base,
      exercises: [
        { ...base.exercises[0], exerciseId: 'goblet_squat', plannedExerciseId: 'back_squat' },
      ],
    });
    expect(log.exercises[0]?.plannedExerciseId).toBe('back_squat');
  });

  it('requires finishedAt when status is COMPLETED', () => {
    const { finishedAt: _omit, ...withoutFinish } = base;
    const r = WorkoutLog.safeParse(withoutFinish);
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(['finishedAt']);
  });

  it('allows an IN_PROGRESS workout without finishedAt and without exercises', () => {
    const { finishedAt: _omit, ...rest } = base;
    expect(WorkoutLog.safeParse({ ...rest, status: 'IN_PROGRESS', exercises: [] }).success).toBe(
      true,
    );
  });

  it('rejects finishedAt before startedAt', () => {
    const r = WorkoutLog.safeParse({ ...base, finishedAt: '2026-09-14T17:00:00+02:00' });
    expect(r.success).toBe(false);
  });

  it('rejects duplicate setIndex within one exercise', () => {
    const r = ExerciseLog.safeParse({
      ...base.exercises[0],
      sets: [
        { setIndex: 1, completed: true },
        { setIndex: 1, completed: true },
      ],
    });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(['sets', 1, 'setIndex']);
  });

  it('accepts a pain report on an exercise', () => {
    const log = WorkoutLog.parse({
      ...base,
      exercises: [{ ...base.exercises[0], pain: { joint: 'knee_l', severity: 3 } }],
    });
    expect(log.exercises[0]?.pain?.joint).toBe('knee_l');
  });
});
