import { describe, expect, it } from 'vitest';
import { Assessment, CheckIn, ParameterValues, ProgramAssignment } from './athlete.js';

describe('CheckIn (document 05 §6)', () => {
  it('parses five 1–5 answers plus pain flag', () => {
    const c = CheckIn.parse({
      sleep: 3,
      energy: 4,
      soreness: 5,
      stress: 3,
      motivation: 5,
      pain: false,
    });
    expect(c.sleep).toBe(3);
  });

  it('rejects answers outside 1–5', () => {
    expect(
      CheckIn.safeParse({ sleep: 0, energy: 4, soreness: 5, stress: 3, motivation: 5, pain: false })
        .success,
    ).toBe(false);
    expect(
      CheckIn.safeParse({ sleep: 3, energy: 6, soreness: 5, stress: 3, motivation: 5, pain: false })
        .success,
    ).toBe(false);
  });
});

describe('Assessment (document 05 §3)', () => {
  const assessment = {
    date: '2026-09-14',
    body: { weightKg: 100.4, waistCm: 96 },
    movement: {
      deepSquat: 'PASS',
      kneeToWall: { leftCm: 8, rightCm: 11 },
      stepDown: { left: 'LIMITED', right: 'PASS' },
      shoulderFlexion: { left: 'PASS', right: 'PASS' },
      hipHinge: 'PASS',
    },
    strength: [
      { exerciseId: 'back_squat', kg: 80, reps: 6, rpe: 7.5 },
      { exerciseId: 'bench_press', kg: 65, reps: 6, rpe: 8 },
    ],
    relative: { pullUps: 3, pushUps: 22, deadHangSeconds: 35, tuckLSitSeconds: 12 },
    aerobic: {
      modality: 'bike',
      targetHr: 124,
      avgWatts: 145,
      hrFirstHalf: 123,
      hrSecondHalf: 127,
      rpe: 4,
      hrSource: 'wearable',
    },
    checkIn: { sleep: 3, energy: 4, soreness: 5, stress: 3, motivation: 5, pain: false },
  };

  it('parses the reference athlete assessment', () => {
    const a = Assessment.parse(assessment);
    expect(a.strength).toHaveLength(2);
  });

  it('rejects a strength ramp set above 8 reps (e1RM rule, document 05 §3.4)', () => {
    const bad = {
      ...assessment,
      strength: [{ exerciseId: 'back_squat', kg: 60, reps: 10, rpe: 7 }],
    };
    expect(Assessment.safeParse(bad).success).toBe(false);
  });

  it('allows aerobic test without heart rate when hrSource is none', () => {
    const noHr = {
      ...assessment,
      aerobic: { modality: 'bike', avgWatts: 140, rpe: 4, hrSource: 'none' },
    };
    expect(Assessment.safeParse(noHr).success).toBe(true);
  });
});

describe('ParameterValues and ProgramAssignment (document 15 §2, §3.2)', () => {
  const values = {
    e1rm: { back_squat: 103, bench_press: 83 },
    zone2: { hrFloor: 110, hrCeiling: 129, hrMax: 184, restingHr: 60, hrSource: 'wearable' },
    flags: {
      mobility: ['ankle_l', 'ankle_asym', 'step_down_l'],
      restrictions: ['acl_left'],
      clinicianClearance: ['strength'],
    },
    skillLevels: { pull_up: 5, hang: 2, l_sit: 2, dip: 1 },
    trainingStatus: 'RETURNING_AFTER_BREAK',
    retrainingWeeks: 11,
    oldWorkingLoads: { bench_press: { kg: 90, reps: 5 } },
  };

  it('parses parameter values derived from the assessment', () => {
    expect(ParameterValues.parse(values).retrainingWeeks).toBe(11);
  });

  it('rejects zone2 with floor above ceiling', () => {
    const bad = { ...values, zone2: { ...values.zone2, hrFloor: 130 } };
    expect(ParameterValues.safeParse(bad).success).toBe(false);
  });

  it('parses an assignment with day mapping and state', () => {
    const a = ProgramAssignment.parse({
      athleteId: 'ath_1',
      templateId: 'hybrid_return_foundation_v1',
      templateVersion: '1.0.0',
      startDate: '2026-09-14',
      currentWeekIndex: 1,
      status: 'ACTIVE',
      parameterValues: values,
      dayMapping: { A: 'MON', Z: 'TUE', B: 'THU', R: 'FRI', C: 'SAT' },
    });
    expect(a.state).toEqual({});
  });
});
