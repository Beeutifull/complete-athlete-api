import { join } from 'node:path';
import { indexExercises, type ParameterValues, type ResolvedSlot } from '@complete-athlete/domain';
import { checkSeed } from '@complete-athlete/seed';
import { readSeedDir } from '@complete-athlete/seed/fs';
import { describe, expect, it } from 'vitest';
import { flagMatches, resolveSession } from './resolve.js';

const seed = checkSeed(readSeedDir(join(import.meta.dirname, '..', '..', '..', 'seed'))).seed;
if (!seed) throw new Error('seed invalid');
const template = seed.programs[0];
if (!template) throw new Error('no program');
const exercises = indexExercises(seed.exercises);

/** Reference athlete (document 05 §8). */
const reference: ParameterValues = {
  e1rm: { back_squat: 103, romanian_deadlift: 98, bench_press: 83, lat_pulldown: 74 },
  zone2: { hrFloor: 110, hrCeiling: 129, hrMax: 184, restingHr: 60, hrSource: 'wearable' },
  flags: {
    mobility: ['ankle_l', 'ankle_asym', 'step_down_l'],
    restrictions: ['acl_left'],
    clinicianClearance: ['strength'],
  },
  skillLevels: { pull_up: 5, hang: 2, l_sit: 2, dip: 1 },
  trainingStatus: 'RETURNING_AFTER_BREAK',
};

const resolve = (
  week: number,
  sessionId: string,
  pv: ParameterValues = reference,
  state?: Parameters<typeof resolveSession>[0]['athlete']['state'],
) =>
  resolveSession({
    template,
    blockId: 'block_1',
    weekIndex: week,
    sessionId,
    date: '2026-09-14',
    athlete: { parameterValues: pv, exercises, state },
  });

const slot = (session: ReturnType<typeof resolve>, id: string, type?: string): ResolvedSlot => {
  const found = session.sections
    .filter((s) => type === undefined || s.type === type)
    .flatMap((s) => s.slots)
    .find((s) => s.exerciseId === id);
  if (!found) throw new Error(`slot ${id} missing`);
  return found;
};

describe('document 15 §6: block 1, week 1, session A for the reference athlete', () => {
  const a = resolve(1, 'A');

  it('carries the template reference and the CALIBRATION phase', () => {
    expect(a.date).toBe('2026-09-14');
    expect(a.template).toEqual({
      program: 'hybrid_return_foundation_v1',
      block: 'block_1',
      week: 1,
      session: 'A',
    });
    expect(a.phase).toBe('CALIBRATION');
    expect(a.sections.map((s) => s.type)).toEqual([
      'WARMUP',
      'MAIN_STRENGTH',
      'ACCESSORY',
      'ZONE_2',
      'COOLDOWN',
    ]);
  });

  it('warmup: general bike, the standard items, and the ankle-flag items appended', () => {
    const ids = a.sections[0]?.slots.map((s) => s.exerciseId);
    expect(ids).toEqual([
      'bike',
      'bodyweight_squat',
      'reverse_lunge',
      'hip_hinge_drill',
      'arm_circles',
      'band_pull_apart',
      'scapular_pull_up',
      'deep_squat_hold',
      'knee_to_wall',
      'calf_raise',
    ]);
    expect(a.sections[0]?.slots[0]).toMatchObject({
      exerciseId: 'bike',
      minutes: 5,
      rpeTarget: { min: 2, max: 3 },
    });
    expect(a.sections[0]?.slots[2]).toMatchObject({
      exerciseId: 'reverse_lunge',
      reps: 8,
      perSide: true,
    });
    expect(a.sections[0]?.slots[7]).toMatchObject({ exerciseId: 'deep_squat_hold', seconds: 30 });
  });

  it('back squat: heels elevated (ankle flag, week ≤ 2), 3 × 6 at 67.5 kg, RPE ≤ 5, source line, ACL note', () => {
    expect(slot(a, 'back_squat')).toMatchObject({
      variant: 'heels_elevated',
      sets: 3,
      reps: 6,
      loadKg: 67.5,
      rpeTarget: { max: 5 },
      restSec: 150,
      source: 'e1RM 103 × 0.739 × 0.90',
    });
    expect(slot(a, 'back_squat').aclNote).toMatch(/30°/);
  });

  it('bench 3 × 8 at 50, RDL 2 × 8 at 60 with tempo, pulldown 3 × 8–10 at 45 (pin), row without a load', () => {
    expect(slot(a, 'bench_press')).toMatchObject({
      sets: 3,
      reps: 8,
      loadKg: 50,
      rpeTarget: { max: 5 },
      restSec: 120,
      source: 'e1RM 83 × 0.680 × 0.90',
    });
    expect(slot(a, 'bench_press').aclNote).toBeUndefined();
    expect(slot(a, 'romanian_deadlift')).toMatchObject({
      sets: 2,
      reps: 8,
      loadKg: 60,
      tempo: '1-0-3',
    });
    expect(slot(a, 'lat_pulldown')).toMatchObject({
      sets: 3,
      reps: [8, 10],
      loadKg: 45,
      rpeTarget: { max: 7 },
    });
    expect(slot(a, 'seated_cable_row').loadKg).toBeUndefined();
    expect(slot(a, 'seated_cable_row').rpeTarget).toEqual({ max: 7 });
  });

  it('farmer carry per hand in meters; Zone 2 bike 10 min in the athlete’s HR window', () => {
    expect(slot(a, 'farmer_carry')).toMatchObject({ sets: 3, meters: 30, perHand: true });
    expect(slot(a, 'bike', 'ZONE_2')).toMatchObject({
      minutes: 10,
      hr: [110, 129],
      rpeTarget: { min: 3, max: 4 },
    });
  });

  it('cooldown from the shared definition ends with the dead hang', () => {
    const cool = a.sections[4]?.slots ?? [];
    expect(cool.map((s) => s.exerciseId)).toEqual([
      'deep_squat_hold',
      'hip_flexor_stretch',
      'hamstring_stretch',
      'knee_to_wall',
      'dead_hang',
    ]);
    expect(cool[0]).toMatchObject({ sets: 2, seconds: 30 });
    expect(cool[3]).toMatchObject({ variant: 'static', perSide: true, seconds: 45 });
  });
});

describe('weeks 2 and 3', () => {
  it('week 2: × 0.95 loads, RPE ≤ 6, heels still elevated; week 3: full target, no heels, [6, 7]', () => {
    const w2 = slot(resolve(2, 'A'), 'back_squat');
    expect(w2).toMatchObject({
      loadKg: 72.5,
      rpeTarget: { max: 6 },
      variant: 'heels_elevated',
      source: 'e1RM 103 × 0.739 × 0.95',
    });
    const w3 = slot(resolve(3, 'A'), 'back_squat');
    expect(w3).toMatchObject({
      loadKg: 75,
      rpeTarget: { min: 6, max: 7 },
      source: 'e1RM 103 × 0.739',
    });
    expect(w3.variant).toBeUndefined();
    expect(slot(resolve(3, 'A'), 'lat_pulldown').rpeTarget).toEqual({ max: 8 });
    expect(slot(resolve(3, 'A'), 'bike', 'ZONE_2').minutes).toBe(15);
  });

  it('week 5: +1 set on MAIN_STRENGTH, 4 skill sets in B, pull-up replaces pulldown for level ≥ 6', () => {
    expect(slot(resolve(5, 'A'), 'back_squat').sets).toBe(4);
    expect(slot(resolve(5, 'A'), 'romanian_deadlift').sets).toBe(2);
    expect(slot(resolve(5, 'B'), 'pull_up').sets).toBe(4);
    expect(slot(resolve(4, 'B'), 'pull_up').sets).toBe(3);
    const level6 = { ...reference, skillLevels: { ...reference.skillLevels, pull_up: 6 } };
    expect(resolve(5, 'A', level6).sections[2]?.slots.map((s) => s.exerciseId)).toContain(
      'pull_up',
    );
    expect(resolve(4, 'A', level6).sections[2]?.slots.map((s) => s.exerciseId)).not.toContain(
      'pull_up',
    );
  });
});

describe('a different athlete: no ACL flag, squat e1RM 140 (document 15 §6, second example)', () => {
  const other: ParameterValues = {
    e1rm: { back_squat: 140 },
    flags: { mobility: [], restrictions: [], clinicianClearance: [] },
    skillLevels: {},
    trainingStatus: 'RETURNING_AFTER_BREAK',
  };
  it('92.5 kg, no heels_elevated, no aclNote, no ankle items in the warmup', () => {
    const a = resolve(1, 'A', other);
    const squat = slot(a, 'back_squat');
    expect(squat).toMatchObject({ loadKg: 92.5, source: 'e1RM 140 × 0.739 × 0.90' });
    expect(squat.variant).toBeUndefined();
    expect(squat.aclNote).toBeUndefined();
    expect(a.sections[0]?.slots.map((s) => s.exerciseId)).not.toContain('knee_to_wall');
    expect(slot(a, 'bike', 'ZONE_2').hr).toBeUndefined();
  });

  it('deep squat LIMITED swaps the squat for a goblet squat in weeks 1–2 only', () => {
    const limited = { ...other, flags: { ...other.flags, mobility: ['deep_squat'] } };
    const w1 = resolve(1, 'A', limited).sections[1]?.slots[0];
    expect(w1).toMatchObject({
      exerciseId: 'goblet_squat',
      variant: 'heels_elevated',
      reps: [8, 12],
      rpeTarget: { max: 7 },
    });
    expect(resolve(3, 'A', limited).sections[1]?.slots[0]?.exerciseId).toBe('back_squat');
  });

  it('shoulder LIMITED turns the overhead press into a landmine press in B', () => {
    const shoulder = { ...other, flags: { ...other.flags, mobility: ['shoulder'] } };
    const b = resolve(1, 'B', shoulder);
    expect(b.sections[2]?.slots.map((s) => s.exerciseId)).toEqual([
      'split_squat',
      'landmine_press',
    ]);
    expect(slot(b, 'split_squat').perSide).toBe(true);
  });
});

describe('state, mobility variants, gates and equipment', () => {
  it('the last engine decision wins over the assessment load', () => {
    const a = resolve(3, 'A', reference, { loads: { back_squat: 80 } });
    expect(slot(a, 'back_squat')).toMatchObject({
      loadKg: 80,
      source: 'poslednja odluka engine-a',
    });
  });

  it('mobility alternates A (odd weeks) and B (even weeks) via refEvenWeeks', () => {
    expect(resolve(1, 'Z').sections[1]?.slots[0]?.exerciseId).toBe('knee_to_wall');
    expect(resolve(2, 'Z').sections[1]?.slots[0]?.exerciseId).toBe('calf_raise');
    expect(resolve(1, 'Z').sections[0]?.slots[0]).toMatchObject({
      exerciseId: 'bike',
      minutes: 30,
      hr: [110, 129],
    });
  });

  it('block 2: trap-bar deadlift falls back to the RDL when the gym has no trap bar', () => {
    const withBar = resolveSession({
      template,
      blockId: 'block_2',
      weekIndex: 1,
      sessionId: 'A',
      date: '2026-11-02',
      athlete: { parameterValues: reference, exercises },
    });
    expect(withBar.sections[1]?.slots.map((s) => s.exerciseId)).toContain('trap_bar_deadlift');
    const noBar = resolveSession({
      template,
      blockId: 'block_2',
      weekIndex: 1,
      sessionId: 'A',
      date: '2026-11-02',
      athlete: { parameterValues: reference, exercises, state: { missingEquipment: ['trap_bar'] } },
    });
    expect(noBar.sections[1]?.slots.map((s) => s.exerciseId)).toContain('romanian_deadlift');
    expect(noBar.sections[1]?.slots.map((s) => s.exerciseId)).not.toContain('trap_bar_deadlift');
    expect(noBar.sections[1]?.slots[0]).toMatchObject({
      exerciseId: 'back_squat',
      reps: 5,
      rpeTarget: { min: 7, max: 7.5 },
    });
  });

  it('rejects an unknown block or session with a clear error', () => {
    expect(() => resolve(1, 'X')).toThrow(/session 'X'/);
    expect(() =>
      resolveSession({
        template,
        blockId: 'nope',
        weekIndex: 1,
        sessionId: 'A',
        date: '2026-09-14',
        athlete: { parameterValues: reference, exercises },
      }),
    ).toThrow(/block 'nope'/);
  });

  it('flagMatches handles a|b alternatives', () => {
    expect(flagMatches('ankle_l|ankle_r', new Set(['ankle_r']))).toBe(true);
    expect(flagMatches('ankle_l|ankle_r', new Set(['hinge']))).toBe(false);
  });
});

describe('live safety parameters (COM-47)', () => {
  /** The athlete said "no injuries" at the start; the assignment froze that. */
  const healthy: ParameterValues = {
    e1rm: { back_squat: 140 },
    flags: { mobility: [], restrictions: [], clinicianClearance: [] },
    skillLevels: {},
    trainingStatus: 'RETURNING_AFTER_BREAK',
  };
  const live = (over: Parameters<typeof resolveSession>[0]['athlete']['live']) =>
    resolveSession({
      template,
      blockId: 'block_1',
      weekIndex: 5,
      sessionId: 'A',
      date: '2026-10-12',
      athlete: { parameterValues: healthy, exercises, live: over },
    });
  const ids = (session: ReturnType<typeof resolveSession>) =>
    session.sections.flatMap((s) => s.slots).map((s) => s.exerciseId);

  it('an ACL restriction added later applies immediately, without touching the assignment', () => {
    const before = live(undefined);
    expect(
      before.sections.flatMap((s) => s.slots).find((s) => s.exerciseId === 'back_squat')?.aclNote,
    ).toBeUndefined();
    const after = live({ restrictions: ['acl_left'] });
    const squat = after.sections.flatMap((s) => s.slots).find((s) => s.exerciseId === 'back_squat');
    expect(squat?.aclNote).toMatch(/30°/);
  });

  it('a pain flag marks the exercise and offers the plan’s substitutes', () => {
    const session = live({ painfulExerciseIds: ['back_squat'] });
    const squat = session.sections
      .flatMap((s) => s.slots)
      .find((s) => s.exerciseId === 'back_squat');
    expect(squat?.painFlag).toBe(true);
    expect(squat?.alternatives?.map((a) => a.exerciseId)).toContain('front_squat');
    const bench = session.sections
      .flatMap((s) => s.slots)
      .find((s) => s.exerciseId === 'bench_press');
    expect(bench?.painFlag).toBeUndefined();
  });

  it('a knee red flag removes every lower-body item, warmup included, and keeps the bike', () => {
    const session = live({ redFlagJoints: ['knee_l'] });
    const present = ids(session);
    for (const blocked of [
      'back_squat',
      'romanian_deadlift',
      'farmer_carry',
      'bodyweight_squat',
      'reverse_lunge',
      'deep_squat_hold',
    ]) {
      expect(present, blocked).not.toContain(blocked);
    }
    expect(present).toContain('bench_press');
    expect(present).toContain('lat_pulldown');
    expect(present).toContain('bike');
    expect(present).toContain('dead_hang');
  });
});

// ------------------------------------------------- COM-48: lestvice i ciljevi trajanja u planu

const ladders = new Map(seed.skills.map((s) => [s.skillId, s]));

const resolveWithLadders = (
  week: number,
  sessionId: string,
  state?: Parameters<typeof resolveSession>[0]['athlete']['state'],
) =>
  resolveSession({
    template,
    blockId: 'block_1',
    weekIndex: week,
    sessionId,
    date: '2026-09-14',
    athlete: { parameterValues: reference, exercises, skills: ladders, state },
  });

describe('skill slots take their exercise and dose from the ladder (documents 06 §8, 11 §1)', () => {
  it('dip slot on level 1 shows the support hold, not the dip', () => {
    // dokument 11 §3: svi ulaze na nivo 1; referentni atlet ima dip nivo 1
    const c = resolveWithLadders(1, 'C');
    const ids = c.sections.flatMap((s) => s.slots).map((s) => s.exerciseId);
    expect(ids).toContain('dip_support_hold');
    expect(ids).not.toContain('dip');
    const hold = slot(c, 'dip_support_hold');
    expect(hold.sets).toBe(3);
    // dokument 11 §3: support hold kreće od 10–15 s; seed nosi 15
    expect(hold.seconds).toBe(15);
  });

  it('hang slot on level 2 keeps the dead hang and its 30 s start', () => {
    const hang = slot(resolveWithLadders(1, 'C'), 'dead_hang', 'SKILL');
    expect(hang.seconds).toBe(30);
  });

  it('the level in the engine state wins over the level the assessment derived', () => {
    const c = resolveWithLadders(5, 'C', { skillLevels: { dip: 2 } });
    const ids = c.sections.flatMap((s) => s.slots).map((s) => s.exerciseId);
    expect(ids).toContain('band_assisted_dip');
    expect(ids).not.toContain('dip_support_hold');
  });

  it('a duration target the engine set replaces the one the ladder starts from', () => {
    const hang = slot(
      resolveWithLadders(3, 'C', { durations: { dead_hang: 45 } }),
      'dead_hang',
      'SKILL',
    );
    expect(hang.seconds).toBe(45);
  });
});

describe('Rule C and Rule D targets carried by the state (documents 06 §6, §7)', () => {
  it('a carry shows the metres of the last decision, not the prescription', () => {
    const carry = slot(
      resolveWithLadders(3, 'B', { durations: { suitcase_carry: 40 } }),
      'suitcase_carry',
    );
    expect(carry.meters).toBe(40);
  });

  it('Zone 2 minutes capped by the weekly rule replace the plan table', () => {
    const z = slot(resolveWithLadders(3, 'Z', { zone2Minutes: { Z: 35 } }), 'bike', 'ZONE_2');
    expect(z.minutes).toBe(35);
  });

  it('without a weekly decision the plan table still drives the minutes', () => {
    const z = slot(resolveWithLadders(3, 'Z'), 'bike', 'ZONE_2');
    expect(z.minutes).toBe(40);
  });
});

// ------------------------------------------------- COM-56: efekti gate-ova na strukturu sesije

const resolveWithGates = (week: number, sessionId: string, openGates: string[]) =>
  resolveSession({
    template,
    blockId: week > 6 ? 'block_2' : 'block_1',
    weekIndex: week > 6 ? week - 7 : week,
    sessionId,
    date: '2026-11-09',
    athlete: {
      parameterValues: reference,
      exercises,
      skills: ladders,
      state: { openGates },
    },
  });

describe('gate efekti menjaju strukturu sesije (dokument 08 §4)', () => {
  it('zatvoren gate za skok dodaje bezbedne vežbe umesto skoka', () => {
    const b = resolveWithGates(9, 'B', []);
    const ids = b.sections.flatMap((s) => s.slots).map((s) => s.exerciseId);
    expect(ids).not.toContain('box_jump');

    const c = resolveWithGates(9, 'C', []);
    const cIds = c.sections.flatMap((s) => s.slots).map((s) => s.exerciseId);
    expect(cIds).toContain('kettlebell_swing');
    expect(cIds).toContain('medicine_ball_chest_pass');

    const a = resolveWithGates(9, 'A', []);
    expect(a.sections.flatMap((s) => s.slots).map((s) => s.exerciseId)).toContain(
      'front_rack_carry',
    );
  });

  it('otvoren gate dodaje skok i sklanja bezbednu alternativu', () => {
    const b = resolveWithGates(9, 'B', ['jumping']);
    const ids = b.sections.flatMap((s) => s.slots).map((s) => s.exerciseId);
    expect(ids).toContain('box_jump');

    const c = resolveWithGates(9, 'C', ['jumping']);
    const cIds = c.sections.flatMap((s) => s.slots).map((s) => s.exerciseId);
    expect(cIds).not.toContain('kettlebell_swing');
  });

  it('skok ulazi u svoju sekciju, odmah posle skill rada', () => {
    const b = resolveWithGates(9, 'B', ['jumping']);
    const types = b.sections.map((s) => s.type);
    expect(types).toContain('POWER');
    expect(types.indexOf('POWER')).toBe(types.indexOf('SKILL') + 1);
  });

  it('otvoren gate za intervale menja aerobni blok, ne ceo plan', () => {
    const closed = resolveWithGates(9, 'C', []);
    const open = resolveWithGates(9, 'C', ['vo2_intervals']);
    const zone2Of = (s: typeof closed) => s.sections.find((x) => x.type === 'ZONE_2')?.slots ?? [];
    expect(zone2Of(closed)[0]?.rpeTarget?.max).toBeLessThan(5);
    // intervalni recept nosi RPE 8–9
    expect(zone2Of(open)[0]?.rpeTarget?.max).toBe(9);
    // ostatak sesije je nepromenjen
    expect(open.sections.map((s) => s.type)).toEqual(closed.sections.map((s) => s.type));
  });

  it('vežba koju gate doda prolazi kroz iste bezbednosne filtere', () => {
    // crvena zastavica na kolenu briše skok isto kao i svaku drugu vežbu donjeg dela
    const blocked = resolveSession({
      template,
      blockId: 'block_2',
      weekIndex: 2,
      sessionId: 'B',
      date: '2026-11-09',
      athlete: {
        parameterValues: reference,
        exercises,
        skills: ladders,
        state: { openGates: ['jumping'] },
        live: { redFlagJoints: ['knee_l'] },
      },
    });
    expect(blocked.sections.flatMap((s) => s.slots).map((s) => s.exerciseId)).not.toContain(
      'box_jump',
    );
  });

  it('gate koji ne pominje ovu sesiju je ne dira', () => {
    const z = resolveWithGates(9, 'Z', ['jumping']);
    const zClosed = resolveWithGates(9, 'Z', []);
    expect(z.sections.flatMap((s) => s.slots).map((s) => s.exerciseId)).toEqual(
      zClosed.sections.flatMap((s) => s.slots).map((s) => s.exerciseId),
    );
  });

  it('pre najranije nedelje gate-a ne ulazi ni zatvorena grana', () => {
    // zatvoren gate nije drugi plan: „bezbedna atletika" je alternativa skoku od nedelje 9,
    // a ne dodatak nedelji 1. Bez ovoga bi nedelja 1 nosila tri serije više nego što piše u planu.
    const ids = (week: number, sessionId: string) =>
      resolveWithGates(week, sessionId, [])
        .sections.flatMap((s) => s.slots)
        .map((s) => s.exerciseId);
    expect(ids(1, 'A')).not.toContain('front_rack_carry');
    expect(ids(1, 'C')).not.toContain('kettlebell_swing');
    expect(ids(6, 'C')).not.toContain('medicine_ball_chest_pass');
    // a od nedelje 9 ulazi
    expect(ids(9, 'A')).toContain('front_rack_carry');
  });
});

describe('nula kilograma nije recept (COM-55)', () => {
  it('vežba sopstvenom težinom ne dobija „0 kg" ni izvor te nule', () => {
    const session = resolve(1, 'A', reference, { loads: { bodyweight_squat: 0 } });
    const slot = session.sections
      .flatMap((s) => s.slots)
      .find((s) => s.exerciseId === 'bodyweight_squat');
    expect(slot).toBeDefined();
    expect(slot?.loadKg).toBeUndefined();
    expect(slot?.source).toBeUndefined();
  });

  it('prava težina iz stanja i dalje prolazi', () => {
    const session = resolve(1, 'A', reference, { loads: { back_squat: 70 } });
    const slot = session.sections
      .flatMap((s) => s.slots)
      .find((s) => s.exerciseId === 'back_squat');
    expect(slot?.loadKg).toBe(70);
    expect(slot?.source).toBeDefined();
  });
});

// ---------------------------------------------------- COM-57: VO2max intervalni blok

/** Kao `resolveWithGates`, ali sa živim bezbednosnim podacima i fazom intervala iz stanja. */
const resolveIntervals = (
  week: number,
  extra: {
    stage?: 'SHORT' | 'LONG';
    checkInScore?: number;
    painJoints?: string[];
    redFlagJoints?: string[];
    zone2Minutes?: Record<string, number>;
  } = {},
) =>
  resolveSession({
    template,
    blockId: 'block_2',
    weekIndex: week - 7,
    sessionId: 'C',
    date: '2026-11-14',
    athlete: {
      parameterValues: reference,
      exercises,
      skills: ladders,
      state: {
        openGates: ['vo2_intervals'],
        ...(extra.stage ? { intervalStage: extra.stage } : {}),
        ...(extra.zone2Minutes ? { zone2Minutes: extra.zone2Minutes } : {}),
      },
      live: {
        ...(extra.checkInScore !== undefined ? { checkInScore: extra.checkInScore } : {}),
        ...(extra.painJoints ? { painJoints: extra.painJoints } : {}),
        ...(extra.redFlagJoints ? { redFlagJoints: extra.redFlagJoints } : {}),
      },
    },
  });

const zone2SlotOf = (session: ReturnType<typeof resolveIntervals>) =>
  session.sections.find((s) => s.type === 'ZONE_2')?.slots[0];

describe('VO2max intervali u subotnjoj sesiji (dokument 08 §4.2)', () => {
  it('otvoren gate donosi intervalni blok, a ostatak sesije ostaje Zone 2', () => {
    const slot = zone2SlotOf(resolveIntervals(9));
    expect(slot?.intervals).toBeDefined();
    expect(slot?.intervals?.stage).toBe('SHORT');
    expect(slot?.intervals?.reps).toBe(6);
    // 0,90 × 184 = 165,6 → 166; gornja granica je sam HRmax
    expect(slot?.intervals?.workHr).toEqual([166, 184]);
    expect(slot?.hr).toEqual([166, 184]);
    expect((slot?.intervals?.minutes ?? 0) + (slot?.intervals?.easyMinutes ?? 0)).toBe(
      slot?.minutes,
    );
  });

  it('faza iz stanja bira protokol, ne seed', () => {
    const slot = zone2SlotOf(resolveIntervals(11, { stage: 'LONG' }));
    expect(slot?.intervals?.reps).toBe(4);
    expect(slot?.intervals?.workMinutes).toBe(4);
    expect(slot?.intervals?.recoverHr).toBeDefined();
  });

  it('nizak check-in vraća plan na Zone 2 iste dužine, sa svojim pulsom i RPE', () => {
    const intervals = zone2SlotOf(resolveIntervals(9));
    const fallback = zone2SlotOf(resolveIntervals(9, { checkInScore: 14 }));
    expect(fallback?.intervals).toBeUndefined();
    // ista dužina, ali puls i RPE su opet Zone 2 iz plana, ne intervalni
    expect(fallback?.minutes).toBe(intervals?.minutes);
    expect(fallback?.hr).toEqual([reference.zone2?.hrFloor, reference.zone2?.hrCeiling]);
    expect(fallback?.rpeTarget?.max).toBeLessThan(5);
  });

  it('bol u kolenu i crvena zastavica rade isto', () => {
    expect(zone2SlotOf(resolveIntervals(9, { painJoints: ['knee_l'] }))?.intervals).toBeUndefined();
    expect(
      zone2SlotOf(resolveIntervals(9, { redFlagJoints: ['knee_l'] }))?.intervals,
    ).toBeUndefined();
    // bol u ramenu ne dira vožnju bicikla
    expect(
      zone2SlotOf(resolveIntervals(9, { painJoints: ['shoulder_l'] }))?.intervals,
    ).toBeDefined();
  });

  it('laka nedelja skraćuje intervalni blok umesto da pojede aerobnu bazu', () => {
    // Pravilo D je spustilo nedelju na 60 min: 20% je 12 min, dakle 4 × 1 min umesto 6
    const light = { zone2Minutes: { A: 15, Z: 20, W: 10, C: 15 } };
    const short = zone2SlotOf(resolveIntervals(9, light));
    expect(short?.intervals?.reps).toBe(4);
    expect(short?.intervals?.minutes).toBe(12);
    expect(short?.why).toContain('20%');
    // dugi intervali traže 7 min po seriji: ni dve ne staju, pa ostaje čist Zone 2
    const long = zone2SlotOf(resolveIntervals(11, { ...light, stage: 'LONG' }));
    expect(long?.intervals).toBeUndefined();
    expect(long?.rpeTarget?.max).toBeLessThan(5);
  });

  it('zatvoren gate ne donosi nikakav intervalni blok', () => {
    const closed = zone2SlotOf(resolveWithGates(9, 'C', []));
    expect(closed?.intervals).toBeUndefined();
    expect(closed?.rpeTarget?.max).toBeLessThan(5);
  });
});
