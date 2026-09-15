import { join } from 'node:path';
import { indexExercises } from '@complete-athlete/domain';
import { checkSeed } from '@complete-athlete/seed';
import { readSeedDir } from '@complete-athlete/seed/fs';
import { describe, expect, it } from 'vitest';
import {
  type Alternative,
  chooseSubstitute,
  jointKey,
  loadsJoint,
  repRangeOf,
  type SubstituteExercise,
} from './substitutes.js';

const seed = checkSeed(readSeedDir(join(import.meta.dirname, '..', '..', '..', 'seed'))).seed;
if (!seed) throw new Error('seed invalid');
const exercises = indexExercises(seed.exercises) as ReadonlyMap<string, SubstituteExercise>;
const template = seed.programs[0];
if (!template) throw new Error('no program');

/** Alternatives the plan lists for a slot, found by the exercise the slot names. */
function alternativesOf(exerciseId: string): Alternative[] {
  for (const block of template.blocks) {
    for (const session of block.sessions) {
      for (const section of session.sections) {
        for (const slot of section.slots ?? []) {
          if (slot.exerciseId === exerciseId && slot.alternatives.length > 0) {
            return slot.alternatives as Alternative[];
          }
        }
      }
    }
  }
  throw new Error(`no slot with alternatives for ${exerciseId}`);
}

describe('jointKey i loadsJoint (dokument 09 §3)', () => {
  it('skida stranu, jer biblioteka zna zglob a prijava zna koju stranu', () => {
    expect(jointKey('knee_l')).toBe('knee');
    expect(jointKey('shoulder_r')).toBe('shoulder');
    expect(jointKey('low_back')).toBe('low_back');
  });

  it('back squat opterećuje koleno, RDL ne', () => {
    const squat = exercises.get('back_squat') as SubstituteExercise;
    const rdl = exercises.get('romanian_deadlift') as SubstituteExercise;
    expect(loadsJoint(squat, 'knee_l')).toBe(true);
    expect(loadsJoint(rdl, 'knee_l')).toBe(false);
    expect(loadsJoint(rdl, 'low_back')).toBe(true);
  });

  it('hip thrust i leg curl razdvajaju kuk od kolena, kako dokument 09 §9.2 traži', () => {
    const thrust = exercises.get('hip_thrust') as SubstituteExercise;
    const curl = exercises.get('lying_leg_curl') as SubstituteExercise;
    expect(loadsJoint(thrust, 'knee_r')).toBe(false);
    expect(loadsJoint(curl, 'knee_r')).toBe(true);
  });

  it('svaka vežba koja nije drill ima bar jedan zglob', () => {
    const missing = seed.exercises.filter((e) => !e.drill && e.loadedJoints.length === 0);
    expect(missing.map((e) => e.id)).toEqual([]);
  });
});

describe('chooseSubstitute — bol (dokument 09 §7, §8)', () => {
  const squatRule = {
    type: 'rpe_based',
    targetRpe: [6, 7],
    stepKg: 5,
  } as const;

  it('bol u kolenu na čučnju bira zamenu koja koleno ne opterećuje', () => {
    const choice = chooseSubstitute({
      originalId: 'back_squat',
      alternatives: alternativesOf('back_squat'),
      exercises,
      reason: 'PAIN',
      avoidJoints: ['knee_l'],
      rule: squatRule,
      targetRpe: [6, 7],
      sets: 3,
      aclRestricted: true,
    });
    expect(choice).toBeDefined();
    const substitute = exercises.get(choice?.exerciseId as string) as SubstituteExercise;
    expect(loadsJoint(substitute, 'knee')).toBe(false);
    // dokument 09 §9.2: zamena za bolno koleno je HINGE-dominantna
    expect(choice?.exerciseId).toBe('romanian_deadlift');
  });

  it('zamena zbog bola trenira jedan RPE ispod cilja i kreće od nule', () => {
    const choice = chooseSubstitute({
      originalId: 'back_squat',
      alternatives: alternativesOf('back_squat'),
      exercises,
      reason: 'PAIN',
      avoidJoints: ['knee_l'],
      rule: squatRule,
      targetRpe: [6, 7],
      sets: 3,
    });
    expect(choice?.maxRpe).toBe(6);
    expect(choice?.ramp).toEqual({ maxRpe: 6, askAboutPainAfterEverySet: true });
  });

  it('istorija supstituta u poslednje 4 nedelje preskače rampu', () => {
    const choice = chooseSubstitute({
      originalId: 'back_squat',
      alternatives: alternativesOf('back_squat'),
      exercises,
      reason: 'PAIN',
      avoidJoints: ['knee_l'],
      rule: squatRule,
      targetRpe: [6, 7],
      sets: 3,
      hasRecentHistory: () => true,
    });
    expect(choice?.ramp).toBeUndefined();
  });

  it('bira punu pre delimične i delimičnu pre nužde', () => {
    const choice = chooseSubstitute({
      originalId: 'bench_press',
      alternatives: [
        { exerciseId: 'weighted_push_up', grade: 'fallback' },
        { exerciseId: 'machine_chest_press', grade: 'partial' },
        { exerciseId: 'db_bench_press', grade: 'full' },
      ],
      exercises,
      reason: 'PAIN',
      avoidJoints: ['wrist'],
      rule: { type: 'rpe_based', targetRpe: [6, 7], stepKg: 2.5 },
    });
    expect(choice?.exerciseId).toBe('db_bench_press');
  });

  it('nuždu uzima tek kad ništa bolje ne izbegava zglob (dokument 09 §9.2)', () => {
    // sve pune i delimične zamene za čučanj i dalje opterećuju koleno; RDL je jedini izlaz
    const choice = chooseSubstitute({
      originalId: 'back_squat',
      alternatives: alternativesOf('back_squat'),
      exercises,
      reason: 'PAIN',
      avoidJoints: ['knee_l'],
      rule: squatRule,
    });
    expect(choice?.exerciseId).toBe('romanian_deadlift');
    expect(choice?.grade).toBe('fallback');
  });

  it('kad nijedan kandidat ne izbegava zglob, nema zamene i slot ostaje vidljiv', () => {
    const choice = chooseSubstitute({
      originalId: 'back_squat',
      alternatives: [
        { exerciseId: 'front_squat', grade: 'full' },
        { exerciseId: 'leg_press', grade: 'partial' },
      ],
      exercises,
      reason: 'PAIN',
      avoidJoints: ['knee_l'],
      rule: squatRule,
    });
    expect(choice).toBeUndefined();
  });

  it('puna zamena nasleđuje pravilo originala', () => {
    const choice = chooseSubstitute({
      originalId: 'bench_press',
      alternatives: [{ exerciseId: 'db_bench_press', grade: 'full' }],
      exercises,
      reason: 'PAIN',
      avoidJoints: ['wrist'],
      rule: { type: 'rpe_based', targetRpe: [6, 7], stepKg: 2.5 },
      targetRpe: [6, 7],
      sets: 3,
    });
    expect(choice?.grade).toBe('full');
    expect(choice?.rule).toMatchObject({ type: 'rpe_based', stepKg: 2.5 });
  });

  it('delimična zamena kojoj težina ne skalira prelazi na duplu progresiju', () => {
    // dokument 09 §8: "Goblet squat | DELIMIČNA | bučica ograničava → double_progression"
    const choice = chooseSubstitute({
      originalId: 'back_squat',
      alternatives: [{ exerciseId: 'goblet_squat', grade: 'partial' }],
      exercises,
      reason: 'EQUIPMENT',
      missingEquipment: ['barbell'],
      rule: squatRule,
      sets: 3,
    });
    expect(choice?.exerciseId).toBe('goblet_squat');
    expect(choice?.rule).toEqual({ type: 'double_progression', repRange: [8, 12], sets: 3 });
  });
});

describe('chooseSubstitute — oprema (dokument 09 §7)', () => {
  it('izbacuje kandidate kojima nedostaje oprema i uzima sledeći po redu', () => {
    const choice = chooseSubstitute({
      originalId: 'back_squat',
      alternatives: [
        { exerciseId: 'front_squat', grade: 'full' },
        { exerciseId: 'goblet_squat', grade: 'partial' },
      ],
      exercises,
      reason: 'EQUIPMENT',
      missingEquipment: ['barbell', 'rack'],
    });
    expect(choice?.exerciseId).toBe('goblet_squat');
  });

  it('oprema sme i na zamenu u nuždi, za razliku od bola', () => {
    const choice = chooseSubstitute({
      originalId: 'seated_cable_row',
      alternatives: [{ exerciseId: 'inverted_row', grade: 'fallback' }],
      exercises,
      reason: 'EQUIPMENT',
      missingEquipment: ['cable'],
    });
    expect(choice?.exerciseId).toBe('inverted_row');
  });

  it('atleta sa ACL ograničenjem nikad ne dobija GATED zamenu', () => {
    const gated = seed.exercises.find((e) => e.aclClassification === 'GATED');
    expect(gated).toBeDefined();
    const choice = chooseSubstitute({
      originalId: 'back_squat',
      alternatives: [{ exerciseId: gated?.id as string, grade: 'full' }],
      exercises,
      reason: 'EQUIPMENT',
      aclRestricted: true,
    });
    expect(choice).toBeUndefined();
  });

  it('CONDITIONAL zamena nosi svoju ACL napomenu', () => {
    const choice = chooseSubstitute({
      originalId: 'back_squat',
      alternatives: [{ exerciseId: 'leg_press', grade: 'partial' }],
      exercises,
      reason: 'EQUIPMENT',
      aclRestricted: true,
    });
    expect(choice?.aclNote).toBeTruthy();
  });

  it('nedostupnu vežbu iz sale ne nudi (rings)', () => {
    const choice = chooseSubstitute({
      originalId: 'dip',
      alternatives: [{ exerciseId: 'ring_support', grade: 'full' }],
      exercises,
      reason: 'EQUIPMENT',
    });
    expect(choice).toBeUndefined();
  });
});

describe('repRangeOf', () => {
  it('čita opseg iz biblioteke i odbija sve što nije opseg ponavljanja', () => {
    expect(repRangeOf('8-12')).toEqual([8, 12]);
    expect(repRangeOf('6')).toBeNull();
    expect(repRangeOf('30s')).toBeNull();
    expect(repRangeOf(undefined)).toBeNull();
    expect(repRangeOf('12-8')).toBeNull();
  });
});
