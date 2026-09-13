import { describe, expect, it } from 'vitest';
import * as domainForShared from './program.js';
import { ExerciseSlot, Prescription, ProgramTemplate, WeekOverride } from './program.js';

const squatSlot = {
  exerciseId: 'back_squat',
  prescription: {
    sets: 3,
    reps: 6,
    rpe: [6, 7],
    restSec: 150,
    why: 'glavni obrazac snage donjeg dela',
  },
  progression: { type: 'rpe_based', targetRpe: [6, 7], stepKg: 5, programmedStep: true },
  alternatives: [
    { exerciseId: 'front_squat', grade: 'full' },
    { exerciseId: 'leg_press', grade: 'partial' },
  ],
  overrides: [{ when: { flag: 'ankle_l', weekLte: 2 }, set: { variant: 'heels_elevated' } }],
};

const template = {
  meta: {
    id: 'hybrid_return_foundation_v1',
    name: 'Hybrid Athlete — Return & Foundation',
    version: '1.0.0',
    formatVersion: '0.1.0',
    author: 'Complete Athlete',
    description: 'Blok 1 + procena + Blok 2',
    tags: ['hybrid'],
  },
  requirements: {
    targetStatuses: ['BEGINNER', 'RETURNING_AFTER_BREAK', 'CONSISTENT'],
    requiredEquipment: ['barbell', 'rack', 'bench'],
    minDaysPerWeek: 4,
    sessionMinutes: { min: 45, typical: 70, max: 85 },
  },
  parameters: {
    e1rm: { required: ['back_squat', 'bench_press'], optional: [] },
  },
  scheduling: {
    order: ['A', 'Z', 'B', 'R', 'C'],
    minHoursBetweenStrength: 48,
    weekEnds: 'SUN',
    carryOverMax: 1,
    dropPriority: ['C', 'Z', 'R'],
    defaultDayMapping: { A: 'MON', Z: 'TUE', B: 'THU', R: 'FRI', C: 'SAT' },
  },
  shared: {},
  skills: [],
  assessment: { protocolRef: 'doc05#protocol_v1', initial: true, reassessEveryWeeks: [8, 12] },
  blocks: [
    {
      meta: {
        id: 'block_1',
        name: 'Return & Foundation',
        weeks: 6,
        goals: ['ritam'],
        notDoing: ['jumps'],
      },
      entryCriteria: [],
      exitCriteria: [{ metric: 'completion', op: '>=', value: 0.8 }],
      weeks: [{ index: 1, phase: 'CALIBRATION', loadFactor: 0.9, rpeCap: 5 }],
      sessions: [
        {
          meta: {
            id: 'A',
            name: 'Snaga A',
            primaryType: 'STRENGTH',
            secondaryTypes: ['ZONE_2'],
            targetMinutes: 70,
          },
          sections: [{ type: 'MAIN_STRENGTH', slots: [squatSlot] }],
        },
      ],
    },
  ],
  gates: [],
};

describe('Prescription', () => {
  it('requires exactly one dose kind', () => {
    expect(Prescription.safeParse({ sets: 3, reps: 6, why: 'x' }).success).toBe(true);
    expect(Prescription.safeParse({ sets: 3, why: 'x' }).success).toBe(false);
    expect(Prescription.safeParse({ sets: 3, reps: 6, seconds: 30, why: 'x' }).success).toBe(false);
  });

  it('accepts a rep range as [min, max] with min < max', () => {
    expect(Prescription.safeParse({ sets: 3, reps: [8, 12], why: 'x' }).success).toBe(true);
    expect(Prescription.safeParse({ sets: 3, reps: [12, 8], why: 'x' }).success).toBe(false);
  });

  it('accepts either an rpe range or a maxRpe, not both', () => {
    expect(Prescription.safeParse({ sets: 3, reps: 6, rpe: [6, 7], why: 'x' }).success).toBe(true);
    expect(Prescription.safeParse({ sets: 3, reps: [8, 12], maxRpe: 8, why: 'x' }).success).toBe(
      true,
    );
    expect(
      Prescription.safeParse({ sets: 3, reps: 6, rpe: [6, 7], maxRpe: 8, why: 'x' }).success,
    ).toBe(false);
  });
});

describe('ExerciseSlot', () => {
  it('parses a slot with alternatives and overrides', () => {
    const slot = ExerciseSlot.parse(squatSlot);
    expect(slot.alternatives).toHaveLength(2);
    expect(slot.overrides[0]?.when).toEqual({ flag: 'ankle_l', weekLte: 2 });
  });

  it('rejects an override condition outside the six allowed keys (document 15 §3.5)', () => {
    const bad = { ...squatSlot, overrides: [{ when: { moonPhase: 'full' }, set: {} }] };
    expect(ExerciseSlot.safeParse(bad).success).toBe(false);
  });
});

describe('WeekOverride', () => {
  it('parses only the fields a week changes', () => {
    const week = WeekOverride.parse({
      index: 5,
      phase: 'CONSOLIDATION',
      setsDelta: { MAIN_STRENGTH: 1 },
      skillSets: 4,
    });
    expect(week.loadFactor).toBeUndefined();
  });

  it('rejects loadFactor outside (0, 1]', () => {
    expect(
      WeekOverride.safeParse({ index: 1, phase: 'CALIBRATION', loadFactor: 1.2 }).success,
    ).toBe(false);
  });
});

describe('ProgramTemplate', () => {
  it('parses the hybrid template skeleton', () => {
    const parsed = ProgramTemplate.parse(template);
    expect(parsed.blocks[0]?.sessions[0]?.sections[0]?.slots[0]?.exerciseId).toBe('back_squat');
  });

  it('rejects a formatVersion that is not semver', () => {
    const bad = { ...template, meta: { ...template.meta, formatVersion: '1' } };
    expect(ProgramTemplate.safeParse(bad).success).toBe(false);
  });

  it('rejects a scheduling.order entry that is not a session id (structural rule lives in validate, so this is accepted)', () => {
    const odd = { ...template, scheduling: { ...template.scheduling, order: ['A', 'X'] } };
    expect(ProgramTemplate.safeParse(odd).success).toBe(true);
  });
});

describe('SharedSection (document 15 §3.7)', () => {
  const { SharedSection, Section } = domainForShared;
  it('parses a warmup with general part, slots and conditional items', () => {
    const w = SharedSection.parse({
      type: 'WARMUP',
      general: { exerciseId: 'bike', minutes: 5, rpe: [2, 3] },
      slots: [
        { exerciseId: 'bodyweight_squat', reps: 10 },
        { exerciseId: 'deep_squat_hold', seconds: [20, 30] },
      ],
      conditional: [
        {
          flag: 'ankle_l|ankle_r',
          slots: [{ exerciseId: 'knee_to_wall', reps: 10, perSide: true }],
        },
      ],
    });
    expect(w.slots[1]?.seconds).toEqual([20, 30]);
    expect(w.slots[0]?.sets).toBe(1);
  });

  it('rejects a shared slot with two doses', () => {
    expect(
      SharedSection.safeParse({
        type: 'WARMUP',
        slots: [{ exerciseId: 'bike', reps: 10, minutes: 5 }],
      }).success,
    ).toBe(false);
  });

  it('rejects refEvenWeeks without ref', () => {
    expect(Section.safeParse({ type: 'MOBILITY', slots: [], refEvenWeeks: 'mob_b' }).success).toBe(
      false,
    );
    expect(
      Section.safeParse({ type: 'MOBILITY', ref: 'mob_a', refEvenWeeks: 'mob_b' }).success,
    ).toBe(true);
  });
});
