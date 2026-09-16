import { describe, expect, it } from 'vitest';
import { carryOf, emptyCarry, planOf, readCarry, sameCarry, withCarry } from './carry.js';
import type { PainFlag } from './pain.js';
import type { AssignmentState } from './state.js';

const flag = (joint: string): PainFlag => ({
  joint,
  count: 1,
  status: 'PENDING',
  class: 'DISCOMFORT',
  setAt: '2026-09-01',
  lastReportAt: '2026-09-01',
  exerciseIds: ['back_squat'],
  severity: 3,
});

const full: AssignmentState = {
  version: 2,
  exercises: { back_squat: { nextKg: 80 } },
  pain: { knee_l: flag('knee_l') },
  redFlags: {
    knee_l: {
      joint: 'knee_l',
      answers: ['giving_way'],
      setAt: '2026-09-02',
      status: 'ACTIVE',
    },
  },
  skills: { pull_up: { level: 4, sessionsOnLevel: 2 } },
  aerobic: { week: 3, minutes: 90 },
  phase: { checks: [] },
};

describe('podela stanja na plan i atletu (COM-67)', () => {
  it('plan i atleta zajedno daju nazad ceo objekat', () => {
    const rebuilt = withCarry(planOf(full), carryOf(full));
    expect(rebuilt).toEqual(full);
    // ništa od plana nije otišlo u atletu, ni obrnuto
    expect(planOf(full)).not.toHaveProperty('pain');
    expect(planOf(full)).not.toHaveProperty('redFlags');
    expect(planOf(full)).not.toHaveProperty('skills');
    expect(carryOf(full)).not.toHaveProperty('exercises');
    expect(carryOf(full)).not.toHaveProperty('aerobic');
  });

  it('zapis atlete nadjačava zastarelu kopiju zaostalu u dodeli', () => {
    // dokument dodele upisan pre podele još nosi staru oznaku
    const stale: AssignmentState = {
      ...full,
      pain: { knee_l: { ...flag('knee_l'), count: 9 } },
    };
    const merged = withCarry(stale, { version: 1, pain: { knee_l: flag('knee_l') } });
    expect(merged.pain?.knee_l?.count).toBe(1);
    // a ono čega u zapisu atlete nema više ne postoji ni posle spajanja
    expect(merged.redFlags).toBeUndefined();
    expect(merged.skills).toBeUndefined();
    // plan ostaje netaknut
    expect(merged.exercises.back_squat?.nextKg).toBe(80);
  });

  it('prazan zapis se čita bez ičega izmišljenog', () => {
    expect(readCarry(null)).toEqual(emptyCarry());
    expect(readCarry({})).toEqual({ version: 1 });
    expect(readCarry({ pain: { knee_l: flag('knee_l') } }).pain?.knee_l?.joint).toBe('knee_l');
  });

  it('jednakost ne zavisi od redosleda kojim su zglobovi upisani', () => {
    const a = carryOf({
      ...full,
      pain: { knee_l: flag('knee_l'), shoulder: flag('shoulder') },
    });
    const b = carryOf({
      ...full,
      pain: { shoulder: flag('shoulder'), knee_l: flag('knee_l') },
    });
    expect(sameCarry(a, b)).toBe(true);
    // a promena koja se stvarno desila se vidi
    const worse = carryOf({
      ...full,
      pain: { knee_l: { ...flag('knee_l'), count: 2 }, shoulder: flag('shoulder') },
    });
    expect(sameCarry(a, worse)).toBe(false);
    // i gašenje oznake je promena
    expect(sameCarry(a, carryOf({ ...full, pain: { shoulder: flag('shoulder') } }))).toBe(false);
  });
});
