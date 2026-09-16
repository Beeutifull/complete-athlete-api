import type { Assessment } from '@complete-athlete/domain';
import { describe, expect, it } from 'vitest';
import { deriveParameterValues } from './derive.js';

import { referenceAssessment } from './derive-fixture.js';

describe('deriveParameterValues: reference athlete (document 05 §8)', () => {
  const d = deriveParameterValues({
    assessment: referenceAssessment,
    restrictions: ['acl_left'],
    birthDate: '1992-03-15',
  });

  it('e1RM 103 / 98 / 83 / 74', () => {
    expect(d.parameterValues.e1rm).toEqual({
      back_squat: 103,
      romanian_deadlift: 98,
      bench_press: 83,
      lat_pulldown: 74,
    });
  });

  it('RETURNING with 11 retraining weeks', () => {
    expect(d.parameterValues.trainingStatus).toBe('RETURNING_AFTER_BREAK');
    expect(d.retrainingWeeks).toBe(11);
    expect(d.parameterValues.retrainingWeeks).toBe(11);
  });

  it('Zone 2 110–129, HRmax 184, resting 60, wearable', () => {
    expect(d.parameterValues.zone2).toEqual({
      hrFloor: 110,
      hrCeiling: 129,
      hrMax: 184,
      restingHr: 60,
      hrSource: 'wearable',
    });
  });

  it('flags: ankle L limited + asymmetry, step-down L; ACL restriction; strength clearance', () => {
    expect(d.parameterValues.flags).toEqual({
      mobility: ['ankle_l', 'ankle_asym', 'step_down_l'],
      restrictions: ['acl_left'],
      clinicianClearance: ['strength'],
    });
    expect(d.painFindings).toEqual([]);
  });

  it('skill levels: pull-up 5, hang 2, L-sit 2, dip 1, push-up 3 (document 11 §9)', () => {
    expect(d.parameterValues.skillLevels).toEqual({
      pull_up: 5,
      hang: 2,
      l_sit: 2,
      dip: 1,
      push_up: 3,
    });
  });

  it('carries old working loads for Rule F and explains itself', () => {
    expect(d.parameterValues.oldWorkingLoads).toEqual({
      bench_press: { kg: 90, reps: 5 },
      back_squat: { kg: 110, reps: 5 },
    });
    expect(d.reasons.join(' ')).toMatch(/RETURNING/);
  });
});

describe('deriveParameterValues: other branches', () => {
  const base = referenceAssessment;
  const history = referenceAssessment.history;
  if (!history) throw new Error('fixture: history missing');

  it('injury without strength clearance → REHAB_TRANSITION', () => {
    const d = deriveParameterValues({
      assessment: { ...base, history: { ...history, clinicianClearance: [] } },
      restrictions: ['acl_left'],
    });
    expect(d.parameterValues.trainingStatus).toBe('REHAB_TRANSITION');
  });

  it('under a year of training → BEGINNER; no history → BEGINNER', () => {
    expect(
      deriveParameterValues({
        assessment: { ...base, history: { ...history, yearsTraining: '<1' } },
      }).parameterValues.trainingStatus,
    ).toBe('BEGINNER');
    expect(
      deriveParameterValues({ assessment: { ...base, history: undefined } }).parameterValues
        .trainingStatus,
    ).toBe('BEGINNER');
  });

  it('≥ 2 sessions/week without a break → CONSISTENT; with elite ratios → ADVANCED', () => {
    const consistent = {
      ...base,
      history: { ...history, breakWeeks: 0, sessionsPerWeekLast12: 3 },
    };
    expect(deriveParameterValues({ assessment: consistent }).parameterValues.trainingStatus).toBe(
      'CONSISTENT',
    );
    const strong: Assessment = {
      ...consistent,
      body: { ...base.body, weightKg: 80 },
      strength: [
        { exerciseId: 'back_squat', kg: 120, reps: 5, rpe: 8 }, // 148
        { exerciseId: 'romanian_deadlift', kg: 120, reps: 5, rpe: 8 },
        { exerciseId: 'bench_press', kg: 70, reps: 5, rpe: 8 }, // 86
      ],
      relative: { ...base.relative, pullUps: 10 },
    };
    expect(deriveParameterValues({ assessment: strong }).parameterValues.trainingStatus).toBe(
      'ADVANCED',
    );
  });

  it('short break and few sessions → RETURNING without retraining weeks', () => {
    const d = deriveParameterValues({
      assessment: {
        ...base,
        history: { ...history, breakWeeks: 5, sessionsPerWeekLast12: 1 },
      },
    });
    expect(d.parameterValues.trainingStatus).toBe('RETURNING_AFTER_BREAK');
    expect(d.retrainingWeeks).toBeUndefined();
  });

  it('retraining weeks clamp to 4–12', () => {
    expect(
      deriveParameterValues({
        assessment: { ...base, history: { ...history, breakWeeks: 8 } },
      }).retrainingWeeks,
    ).toBe(4);
    expect(
      deriveParameterValues({
        assessment: { ...base, history: { ...history, breakWeeks: 60 } },
      }).retrainingWeeks,
    ).toBe(12);
  });

  it('a ramp below RPE 7 yields no e1RM and a reason; PAIN tests are findings, not flags', () => {
    const d = deriveParameterValues({
      assessment: {
        ...base,
        strength: [{ exerciseId: 'back_squat', kg: 70, reps: 6, rpe: 6.5 }],
        movement: {
          ...base.movement,
          hipHinge: 'PAIN',
          shoulderFlexion: { left: 'LIMITED', right: 'PASS' },
        },
      },
      restrictions: ['acl_left'],
    });
    expect(d.parameterValues.e1rm).toEqual({});
    expect(d.reasons.some((r) => r.includes('back_squat') && r.includes('nedelji 2'))).toBe(true);
    expect(d.painFindings).toEqual(['hinge']);
    expect(d.parameterValues.flags.mobility).toContain('shoulder');
    expect(d.parameterValues.flags.mobility).not.toContain('hinge');
  });

  it('without a birth date there is no Zone 2 window', () => {
    const d = deriveParameterValues({ assessment: base });
    expect(d.parameterValues.zone2).toBeUndefined();
    expect(d.reasons.join(' ')).toMatch(/RPE 3–4/);
  });

  it('skill mapping edges: 0 pull-ups with/without assistance, hang and L-sit caps', () => {
    const rel = (o: Partial<Assessment['relative']>) =>
      deriveParameterValues({ assessment: { ...base, relative: { ...base.relative, ...o } } })
        .parameterValues.skillLevels;
    expect(rel({ pullUps: 0 }).pull_up).toBe(3);
    expect(rel({ pullUps: 0, pullUpAssistance: 'green band' }).pull_up).toBe(4);
    expect(rel({ pullUps: 15 }).pull_up).toBe(8);
    expect(rel({ deadHangSeconds: 60 }).hang).toBe(3);
    expect(rel({ tuckLSitSeconds: 30 }).l_sit).toBe(3);
    expect(rel({ tuckLSitSeconds: 30, oneLegLSitSeconds: 20 }).l_sit).toBe(4);
    expect(rel({ pushUps: 4 }).push_up).toBe(1);
    expect(rel({ pushUps: 30 }).push_up).toBe(4);
  });
});

describe('ponovna procena čita ono što je nedelja procene već izmerila (COM-66)', () => {
  const withoutRamps: Assessment = { ...referenceAssessment, strength: [], aerobic: undefined };
  const measured = {
    e1rm: { back_squat: 116, bench_press: 88 },
    zone2: { floor: 110, ceiling: 134 },
  };

  it('e1RM dolazi iz stanja plana kad formular nema rampe', () => {
    const d = deriveParameterValues({
      assessment: withoutRamps,
      restrictions: ['acl_left'],
      birthDate: '1992-03-15',
      measured,
    });
    expect(d.parameterValues.e1rm).toEqual({ back_squat: 116, bench_press: 88 });
    expect(d.reasons.some((r) => r.includes('iz rampe u nedelji procene'))).toBe(true);
  });

  it('rampa upisana u formular pobeđuje izmereno: urađena je namerno, u proceni', () => {
    const d = deriveParameterValues({
      assessment: {
        ...withoutRamps,
        strength: [{ exerciseId: 'back_squat', kg: 90, reps: 6, rpe: 7.5 }],
      },
      restrictions: ['acl_left'],
      birthDate: '1992-03-15',
      measured,
    });
    // 90 / 0,774 = 116,3 → estimator zaokružuje na ceo broj; bench ostaje iz stanja
    expect(d.parameterValues.e1rm.back_squat).toBe(116);
    expect(d.parameterValues.e1rm.bench_press).toBe(88);
  });

  it('bez aerobnog testa u formularu, ispravljen plafon iz nedelje procene je novi prozor', () => {
    const d = deriveParameterValues({
      assessment: withoutRamps,
      restrictions: ['acl_left'],
      birthDate: '1992-03-15',
      measured,
    });
    expect(d.parameterValues.zone2?.hrCeiling).toBe(134);
    expect(d.parameterValues.zone2?.hrFloor).toBe(110);
    // HRmax i dalje dolazi iz formule, on se ne meri drift testom
    expect(d.parameterValues.zone2?.hrMax).toBe(184);
  });

  it('aerobni test u formularu pobeđuje izmereni prozor', () => {
    const d = deriveParameterValues({
      assessment: referenceAssessment,
      restrictions: ['acl_left'],
      birthDate: '1992-03-15',
      measured,
    });
    expect(d.parameterValues.zone2?.hrCeiling).toBe(129);
  });
});
