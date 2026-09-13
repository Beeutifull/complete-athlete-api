import { describe, expect, it } from 'vitest';
import { defaultSeedDir, readSeedDir } from './fs.js';
import { checkSeed, formatPath, parseSeed } from './index.js';

const texts = readSeedDir(defaultSeedDir());

describe('formatPath', () => {
  it('renders zod paths the way document 15 §4 shows them', () => {
    expect(formatPath(['blocks', 0, 'sessions', 2, 'sections', 1, 'slots', 0, 'why'])).toBe(
      'blocks[0].sessions[2].sections[1].slots[0].why',
    );
    expect(formatPath([])).toBe('');
  });
});

describe('seed files in the repository', () => {
  const result = checkSeed(texts);

  it('parse and validate without issues', () => {
    expect(result.issues).toEqual([]);
    expect(result.seed).toBeDefined();
  });

  it('cover the 74 base exercises plus the §2.15 supplement (document 10)', () => {
    expect(result.seed?.exercises.length).toBeGreaterThanOrEqual(130);
  });

  it('define the five ladders from document 11', () => {
    expect(result.seed?.skills.map((s) => s.skillId).sort()).toEqual(
      ['dip', 'hang', 'l_sit', 'pull_up', 'push_up'].sort(),
    );
  });

  it('every exercise a ladder or the program references has skill/drill metadata consistent with its role', () => {
    const byId = new Map(result.seed?.exercises.map((e) => [e.id, e]));
    for (const ladder of result.seed?.skills ?? []) {
      for (const level of ladder.levels) {
        const exercise = byId.get(level.exerciseId);
        expect(exercise, `${ladder.skillId} level ${level.levelId}`).toBeDefined();
        expect(exercise?.drill, `${level.exerciseId} is a drill but sits in a ladder`).toBe(false);
      }
    }
  });
});

describe('hybrid_return_foundation_v1, block 1 week 1 session A (document 07 §6)', () => {
  const program = checkSeed(texts).seed?.programs.find(
    (p) => p.meta.id === 'hybrid_return_foundation_v1',
  );
  const block1 = program?.blocks[0];
  const sessionA = block1?.sessions.find((s) => s.meta.id === 'A');

  it('is the first block and protects week 1 (×0.90, RPE ≤ 5)', () => {
    expect(block1?.meta.id).toBe('block_1');
    expect(block1?.weeks[0]).toMatchObject({
      index: 1,
      phase: 'CALIBRATION',
      loadFactor: 0.9,
      rpeCap: 5,
    });
    expect(block1?.weeks[0]?.zone2Minutes).toEqual({ A: 10, Z: 30, C: 20 });
  });

  it('lists the standard warmup then squat, bench, RDL, pulldown, row, carry, zone 2, cooldown in order', () => {
    const sections = sessionA?.sections ?? [];
    expect(sections.map((s) => s.type)).toEqual([
      'WARMUP',
      'MAIN_STRENGTH',
      'ACCESSORY',
      'ZONE_2',
      'COOLDOWN',
    ]);
    expect(sections[0]?.ref).toBe('warmup_standard');
    expect(sections[4]?.ref).toBe('cooldown_standard');
    const slots = sections.flatMap((s) => s.slots ?? []);
    expect(slots.map((s) => s.exerciseId)).toEqual([
      'back_squat',
      'bench_press',
      'romanian_deadlift',
      'lat_pulldown',
      'seated_cable_row',
      'farmer_carry',
      'bike',
    ]);
  });

  it('prescribes the doses from document 07 §4 row by row', () => {
    const slots = sessionA?.sections.flatMap((s) => s.slots ?? []) ?? [];
    const dose = (id: string) => slots.find((s) => s.exerciseId === id)?.prescription;
    expect(dose('back_squat')).toMatchObject({ sets: 3, reps: 6, rpe: [6, 7], restSec: 150 });
    expect(dose('bench_press')).toMatchObject({ sets: 3, reps: 8, rpe: [6, 7], restSec: 120 });
    expect(dose('romanian_deadlift')).toMatchObject({
      sets: 2,
      reps: 8,
      rpe: [6, 7],
      tempo: '1-0-3',
    });
    expect(dose('lat_pulldown')).toMatchObject({ sets: 3, reps: [8, 10], maxRpe: 8 });
    expect(dose('seated_cable_row')).toMatchObject({ sets: 2, reps: [10, 12], maxRpe: 8 });
    expect(dose('farmer_carry')).toMatchObject({ sets: 3, meters: 30, maxRpe: 8 });
    expect(dose('bike')).toMatchObject({
      minutes: { fromWeek: 'zone2Minutes.A' },
      hr: { param: 'zone2' },
    });
  });

  it('warmup_standard matches document 07 §3.1 including the ankle flag item', () => {
    const warmup = program?.shared.warmup_standard;
    expect(warmup?.general).toMatchObject({ exerciseId: 'bike', minutes: 5 });
    expect(warmup?.slots.map((s) => s.exerciseId)).toEqual([
      'bodyweight_squat',
      'reverse_lunge',
      'hip_hinge_drill',
      'arm_circles',
      'band_pull_apart',
      'scapular_pull_up',
      'deep_squat_hold',
    ]);
    expect(warmup?.conditional[0]?.slots[0]?.exerciseId).toBe('knee_to_wall');
  });

  it('back squat carries the ankle override for the first two weeks', () => {
    const squat = sessionA?.sections[1]?.slots?.[0];
    expect(squat?.overrides).toContainEqual({
      when: { flag: 'ankle_l', weekLte: 2 },
      set: { variant: 'heels_elevated' },
    });
  });
});

describe('a wrong exerciseId in the plan is reported with its path', () => {
  it('names blocks[0].sessions[0]... and the misspelled id', () => {
    const broken = {
      ...texts,
      programs: texts.programs.map((p) => ({
        ...p,
        text: p.text.replace('exerciseId: back_squat\n', 'exerciseId: back_sqaut\n'),
      })),
    };
    const { seed, issues } = checkSeed(broken);
    expect(seed).toBeUndefined();
    expect(issues.length).toBeGreaterThan(0);
    expect(issues[0]?.file).toContain('hybrid_return_foundation_v1');
    expect(issues[0]?.path).toMatch(
      /^blocks\[0\]\.sessions\[\d+\]\.sections\[\d+\]\.slots\[\d+\]\.exerciseId$/,
    );
    expect(issues[0]?.message).toContain('back_sqaut');
  });

  it('a shape error carries file and path too', () => {
    const broken = {
      ...texts,
      exercises: {
        ...texts.exercises,
        text: texts.exercises.text.replace('stepKg: 5\n', 'stepKg: -5\n'),
      },
    };
    const { issues } = parseSeed(broken);
    expect(issues[0]?.file).toBe('exercises.yaml');
    expect(issues[0]?.path).toMatch(/^exercises\[\d+\]\.stepKg$/);
  });
});
