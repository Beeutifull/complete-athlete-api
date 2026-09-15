import { describe, expect, it } from 'vitest';
import { Exercise, indexExercises } from './exercise.js';
import type { ProgramTemplateInput } from './program.js';
import { ProgramTemplate } from './program.js';
import { validateProgramTemplate } from './validate.js';

const ex = (id: string, extra: Partial<Record<string, unknown>> = {}) =>
  Exercise.parse({
    id,
    name: id,
    nameSr: id,
    pattern: 'SQUAT',
    primaryMuscles: ['quads'],
    secondaryMuscles: [],
    qualities: ['MAX_STRENGTH'],
    equipment: ['barbell'],
    unilateral: false,
    bodyweight: false,
    skill: false,
    loadedJoints: ['knee'],
    defaultReps: '6',
    progressionType: 'rpe_based',
    stepMode: 'kg',
    stepKg: 5,
    regressions: [],
    progressions: [],
    aclClassification: 'SAFE',
    cues: [],
    mistakes: [],
    why: 'x',
    ...extra,
  });

const index = indexExercises([
  ex('back_squat'),
  ex('front_squat'),
  ex('bench_press', { pattern: 'HORIZONTAL_PUSH', primaryMuscles: ['chest'] }),
  ex('box_jump', { pattern: 'JUMP', aclClassification: 'GATED', aclNote: 'gate' }),
  ex('sled_push', {
    pattern: 'LOCOMOTION',
    available: false,
    aclClassification: 'GATED',
    aclNote: 'gate',
  }),
]);

function template(overrides: (t: ProgramTemplateInput) => void): ProgramTemplateInput {
  const t: ProgramTemplateInput = {
    meta: { id: 'p', name: 'P', version: '1.0.0', formatVersion: '0.1.0', author: 'a' },
    requirements: {
      targetStatuses: ['RETURNING_AFTER_BREAK'],
      minDaysPerWeek: 3,
      sessionMinutes: { min: 40, typical: 60, max: 80 },
    },
    parameters: {
      e1rm: { required: ['back_squat'] },
      flags: { mobility: ['ankle_l', 'deep_squat'], restrictions: [], clinicianClearance: [] },
    },
    scheduling: { order: ['A'], defaultDayMapping: { A: 'MON' } },
    assessment: { protocolRef: 'doc05', reassessEveryWeeks: [8, 12] },
    blocks: [
      {
        meta: { id: 'block_1', name: 'B1', weeks: 2 },
        weeks: [{ index: 1, phase: 'CALIBRATION', loadFactor: 0.9, rpeCap: 5 }],
        sessions: [
          {
            meta: { id: 'A', name: 'A', primaryType: 'STRENGTH', targetMinutes: 60 },
            sections: [
              {
                type: 'MAIN_STRENGTH',
                slots: [
                  {
                    exerciseId: 'back_squat',
                    prescription: { sets: 3, reps: 6, rpe: [6, 7], why: 'snaga' },
                    progression: { type: 'rpe_based', targetRpe: [6, 7], stepKg: 5 },
                    alternatives: [{ exerciseId: 'front_squat', grade: 'full' }],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
  overrides(t);
  return t;
}

const validate = (t: ProgramTemplateInput) =>
  validateProgramTemplate(ProgramTemplate.parse(t), index);
/** Fixture accessors: fail loudly if the fixture shape changes instead of asserting non-null. */
function firstSlot(t: ProgramTemplateInput) {
  const s = t.blocks[0]?.sessions?.[0]?.sections[0]?.slots?.[0];
  if (!s) throw new Error('fixture: first slot missing');
  return s;
}
function firstWeek(t: ProgramTemplateInput) {
  const w = t.blocks[0]?.weeks?.[0];
  if (!w) throw new Error('fixture: first week override missing');
  return w;
}
const slot = firstSlot;

describe('validateProgramTemplate (document 15 §4)', () => {
  it('returns no errors for a valid template', () => {
    expect(validate(template(() => {}))).toEqual([]);
  });

  it('1: reports an unknown exerciseId with its path', () => {
    const errors = validate(
      template((t) => {
        slot(t).exerciseId = 'hack_sqaut';
      }),
    );
    expect(errors).toEqual([
      {
        path: 'blocks[0].sessions[0].sections[0].slots[0].exerciseId',
        message: "unknown exercise 'hack_sqaut'",
      },
    ]);
  });

  it('1: reports an exercise that is not available in the target gym', () => {
    const errors = validate(
      template((t) => {
        slot(t).exerciseId = 'sled_push';
      }),
    );
    expect(errors.map((e) => e.message)).toContain("exercise 'sled_push' is not available");
  });

  it('2: rpe_based requires a fixed rep count, not a range', () => {
    const errors = validate(
      template((t) => {
        slot(t).prescription.reps = [6, 8];
      }),
    );
    expect(errors[0]?.path).toBe('blocks[0].sessions[0].sections[0].slots[0].progression');
    expect(errors[0]?.message).toMatch(/rpe_based requires a fixed reps/);
  });

  it('2: duration_progression requires seconds or meters', () => {
    const errors = validate(
      template((t) => {
        slot(t).progression = {
          type: 'duration_progression',
          targetSeconds: 30,
          stepSeconds: 5,
          sets: 3,
        };
      }),
    );
    expect(errors[0]?.message).toMatch(/duration_progression requires seconds or meters/);
  });

  it('4: an alternative must share the pattern unless graded fallback', () => {
    const errors = validate(
      template((t) => {
        slot(t).alternatives = [{ exerciseId: 'bench_press', grade: 'full' }];
      }),
    );
    expect(errors[0]?.path).toBe('blocks[0].sessions[0].sections[0].slots[0].alternatives[0]');
    const ok = validate(
      template((t) => {
        slot(t).alternatives = [{ exerciseId: 'bench_press', grade: 'fallback' }];
      }),
    );
    expect(ok).toEqual([]);
  });

  it('5: a returning/beginner template must protect week 1 (loadFactor <= 0.90, rpeCap <= 5)', () => {
    const errors = validate(
      template((t) => {
        firstWeek(t).loadFactor = 0.95;
      }),
    );
    expect(errors[0]?.path).toBe('blocks[0].weeks[0]');
  });

  it('6: GATED exercises may not sit directly in a session', () => {
    const errors = validate(
      template((t) => {
        slot(t).exerciseId = 'box_jump';
      }),
    );
    expect(errors.map((e) => e.message)).toContain(
      "GATED exercise 'box_jump' must be unlocked by a gate, not placed in a session",
    );
  });

  it('7: scheduling.order must contain each session id exactly once', () => {
    const errors = validate(
      template((t) => {
        t.scheduling.order = ['A', 'X'];
      }),
    );
    expect(errors.map((e) => e.path)).toContain('scheduling.order');
  });

  it('9: rejects a template whose formatVersion major differs from the supported one', () => {
    const errors = validate(
      template((t) => {
        t.meta.formatVersion = '1.0.0';
      }),
    );
    expect(errors.map((e) => e.path)).toContain('meta.formatVersion');
  });

  it('9: accepts a newer minor of the same format major', () => {
    expect(
      validate(
        template((t) => {
          t.meta.formatVersion = '0.7.0';
        }),
      ),
    ).toEqual([]);
  });

  it('checks exercise ids inside shared sections with a path', () => {
    const errors = validate(
      template((t) => {
        t.shared = {
          warmup_standard: {
            type: 'WARMUP',
            slots: [{ exerciseId: 'nope_squat', reps: 10 }],
          },
        };
      }),
    );
    expect(errors.map((e) => e.path)).toContain('shared.warmup_standard.slots[0].exerciseId');
  });

  it('rejects a GATED exercise inside a shared section', () => {
    const errors = validate(
      template((t) => {
        t.shared = { power_prep: { type: 'POWER', slots: [{ exerciseId: 'box_jump', reps: 5 }] } };
      }),
    );
    expect(errors.some((e) => e.path.startsWith('shared.power_prep'))).toBe(true);
  });

  it('checks exercise ids in addIf and in override replacements', () => {
    const errors = validate(
      template((t) => {
        const section = t.blocks[0]?.sessions?.[0]?.sections[0];
        if (!section) throw new Error('fixture: section missing');
        section.addIf = [{ flag: 'ankle_l', slot: { exerciseId: 'missing_drill', reps: 10 } }];
        slot(t).overrides = [{ when: { flag: 'deep_squat' }, set: { exerciseId: 'ghost_squat' } }];
      }),
    );
    const paths = errors.map((e) => e.path);
    expect(paths).toContain('blocks[0].sessions[0].sections[0].addIf[0].slot.exerciseId');
    expect(paths).toContain(
      'blocks[0].sessions[0].sections[0].slots[0].overrides[0].set.exerciseId',
    );
  });

  it('requires refEvenWeeks to point at a shared section', () => {
    const errors = validate(
      template((t) => {
        t.shared = { mob_a: { type: 'MOBILITY', slots: [{ exerciseId: 'back_squat', reps: 8 }] } };
        t.blocks[0]?.sessions?.[0]?.sections.push({
          type: 'MOBILITY',
          ref: 'mob_a',
          refEvenWeeks: 'mob_b',
        });
      }),
    );
    expect(errors.map((e) => e.path)).toContain('blocks[0].sessions[0].sections[1].refEvenWeeks');
  });

  it('COM-45: a misspelled override key is a schema error, not a silent no-op', () => {
    const t = template((x) => {
      slot(x).overrides = [
        {
          when: { flag: 'ankle_l' },
          set: { prescripton: { sets: 3, reps: 6, why: 'x' } } as never,
        },
      ];
    });
    const result = ProgramTemplate.safeParse(t);
    expect(result.success).toBe(false);
    expect(result.error?.issues.some((i) => i.path.includes('set'))).toBe(true);
  });

  it('COM-45: the merged override slot must obey dose ↔ progression rules', () => {
    const errors = validate(
      template((t) => {
        // original keeps reps: 6 (fixed); patch switches to double_progression → incompatible
        slot(t).overrides = [
          {
            when: { flag: 'deep_squat' },
            set: {
              exerciseId: 'front_squat',
              progression: {
                type: 'double_progression',
                repRange: [8, 12],
                sets: 3,
                step: { mode: 'pair' },
              },
            },
          },
        ];
      }),
    );
    expect(errors.map((e) => e.path)).toContain(
      'blocks[0].sessions[0].sections[0].slots[0].overrides[0].set.progression',
    );
  });

  it('COM-45: a flag that parameters.flags does not declare is reported where it is used', () => {
    const errors = validate(
      template((t) => {
        slot(t).overrides = [{ when: { flag: 'ankle_left' }, set: { variant: 'heels' } }];
        t.shared = {
          warmup_standard: {
            type: 'WARMUP',
            slots: [{ exerciseId: 'back_squat', reps: 10 }],
            conditional: [
              { flag: 'ankle_l|knee_l', slots: [{ exerciseId: 'back_squat', reps: 5 }] },
            ],
          },
        };
      }),
    );
    const paths = errors.map((e) => e.path);
    expect(paths).toContain('blocks[0].sessions[0].sections[0].slots[0].overrides[0].when.flag');
    expect(paths).toContain('shared.warmup_standard.conditional[0].flag');
    expect(errors.find((e) => e.path.endsWith('conditional[0].flag'))?.message).toContain('knee_l');
  });

  it('COM-45: unknown metric names are rejected by the schema', () => {
    const t = template((x) => {
      x.blocks[0]?.exitCriteria?.push({ metric: 'lsiQuads' as never, op: '>=', value: 0.9 });
    });
    // exitCriteria may be undefined in the fixture; set explicitly
    (t.blocks[0] as { exitCriteria?: unknown[] }).exitCriteria = [
      { metric: 'lsiQuads', op: '>=', value: 0.9 },
    ];
    expect(ProgramTemplate.safeParse(t).success).toBe(false);
  });

  it('COM-45: retest ids must exist in the library', () => {
    const errors = validate(
      template((t) => {
        firstWeek(t).retest = ['knee_to_wal'];
      }),
    );
    expect(errors.map((e) => e.path)).toContain('blocks[0].weeks[0].retest[0]');
  });

  it('COM-45: gate slots are validated; GATED allowed only in unlocks', () => {
    const errors = validate(
      template((t) => {
        t.gates = [
          {
            id: 'jumping',
            notBeforeWeek: 9,
            criteria: [{ metric: 'lsiQuad', op: '>=', value: 0.9 }],
            unlocks: {
              add: [
                {
                  session: 'A',
                  section: 'POWER',
                  slot: {
                    exerciseId: 'box_jump',
                    prescription: { sets: 2, reps: 5, maxRpe: 7, why: 'skok' },
                    progression: { type: 'none' },
                  },
                },
              ],
            },
            ifClosed: {
              add: [
                {
                  session: 'A',
                  section: 'ACCESSORY',
                  slot: {
                    exerciseId: 'box_jump',
                    prescription: { sets: 2, reps: 5, maxRpe: 7, why: 'ne sme' },
                    progression: { type: 'none' },
                  },
                },
              ],
            },
          },
        ];
      }),
    );
    const paths = errors.map((e) => e.path);
    expect(paths).not.toContain('gates[0].unlocks.add[0].slot.exerciseId');
    expect(paths).toContain('gates[0].ifClosed.add[0].slot.exerciseId');
  });

  it('collects several errors instead of stopping at the first', () => {
    const errors = validate(
      template((t) => {
        slot(t).exerciseId = 'nope';
        t.scheduling.order = ['B'];
      }),
    );
    expect(errors.length).toBeGreaterThanOrEqual(2);
  });
});
