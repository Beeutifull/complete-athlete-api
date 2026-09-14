import type { Assessment } from '@complete-athlete/domain';

/** Document 05 §8, reference athlete, as the app would submit it. Shared by engine and API tests. */
export const referenceAssessment: Assessment = {
  date: '2026-09-07',
  body: { weightKg: 100.4, waistCm: 96, restingHr: 60 },
  movement: {
    deepSquat: 'PASS',
    kneeToWall: { leftCm: 8, rightCm: 11 },
    stepDown: { left: 'LIMITED', right: 'PASS' },
    shoulderFlexion: { left: 'PASS', right: 'PASS' },
    hipHinge: 'PASS',
  },
  strength: [
    { exerciseId: 'back_squat', kg: 80, reps: 6, rpe: 7.5 },
    { exerciseId: 'romanian_deadlift', kg: 75, reps: 6, rpe: 7 },
    { exerciseId: 'bench_press', kg: 65, reps: 6, rpe: 8 },
    { exerciseId: 'lat_pulldown', kg: 57.5, reps: 6, rpe: 7.5 },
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
  history: {
    yearsTraining: '3+',
    sessionsPerWeekLast12: 0,
    breakWeeks: 22,
    clinicianClearance: ['strength'],
    oldWorkingLoads: { bench_press: { kg: 90, reps: 5 }, back_squat: { kg: 110, reps: 5 } },
  },
};
