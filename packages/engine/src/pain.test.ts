import { describe, expect, it } from 'vitest';
import {
  answerFollowUp,
  answerReview,
  applyPainReport,
  clearPain,
  dueForFollowUp,
  dueForReview,
  KNEE_RED_FLAG_QUESTIONS,
  needsProfessional,
  type PainFlag,
  painLadderStep,
  painQuestions,
  raiseRedFlag,
  redFlagBlocks,
} from './pain.js';

const report = (over: Partial<Parameters<typeof applyPainReport>[1]> = {}) => ({
  joint: 'knee_l',
  class: 'BOL_U_ZGLOBU' as const,
  severity: 4,
  exerciseId: 'back_squat',
  on: '2026-09-14',
  ...over,
});

describe('applyPainReport (document 09 §3.2)', () => {
  it('effort and DOMS never raise a flag', () => {
    expect(
      applyPainReport(undefined, report({ class: 'NORMALAN_NAPOR', severity: 2 })),
    ).toBeUndefined();
    expect(applyPainReport(undefined, report({ class: 'DOMS', severity: 5 }))).toBeUndefined();
    expect(applyPainReport(undefined, report({ class: 'DOMS', severity: 9 }))).toBeUndefined();
    expect(
      applyPainReport(undefined, report({ class: 'NELAGODNOST', severity: 2 })),
    ).toBeUndefined();
  });

  it('nelagodnost koja pređe 3 ostavlja trag, jer je lestvica već prekinula vežbu', () => {
    // dokument 09 §3: preko praga se tretira kao bol u zglobu, pa mora i da se pamti kao takav
    const flag = applyPainReport(undefined, report({ class: 'NELAGODNOST', severity: 4 }));
    expect(flag).toMatchObject({
      joint: 'knee_l',
      count: 1,
      status: 'PENDING',
      class: 'BOL_U_ZGLOBU',
    });
  });

  it('first joint pain is PENDING, a second one on the same joint turns it ACTIVE', () => {
    const first = applyPainReport(undefined, report());
    expect(first).toMatchObject({
      joint: 'knee_l',
      count: 1,
      status: 'PENDING',
      exerciseIds: ['back_squat'],
    });
    const second = applyPainReport(first, report({ on: '2026-09-17', exerciseId: 'step_down' }));
    expect(second).toMatchObject({
      count: 2,
      status: 'ACTIVE',
      setAt: '2026-09-14',
      lastReportAt: '2026-09-17',
    });
    expect(second?.exerciseIds).toEqual(['back_squat', 'step_down']);
  });

  it('a sharp or unusual report is ACTIVE at once and asks for a professional', () => {
    const sharp = applyPainReport(undefined, report({ class: 'OSTAR_ILI_NEOBICAN', severity: 7 }));
    expect(sharp).toMatchObject({ count: 1, status: 'ACTIVE', severity: 7 });
    expect(needsProfessional(sharp as PainFlag)).toBe(true);
  });

  it('a third occurrence asks for a professional and keeps the highest severity', () => {
    let flag = applyPainReport(undefined, report({ severity: 3 }));
    flag = applyPainReport(flag, report({ on: '2026-09-17', severity: 6 }));
    flag = applyPainReport(flag, report({ on: '2026-09-21', severity: 4 }));
    expect(flag).toMatchObject({ count: 3, status: 'ACTIVE', severity: 6 });
    expect(needsProfessional(flag as PainFlag)).toBe(true);
  });

  it('review is due seven days after the flag went ACTIVE, and a clean session clears it', () => {
    const flag = applyPainReport(
      applyPainReport(undefined, report()),
      report({ on: '2026-09-15' }),
    ) as PainFlag;
    expect(dueForReview(flag, '2026-09-18')).toBe(false);
    expect(dueForReview(flag, '2026-09-21')).toBe(true);
    expect(dueForReview({ ...flag, status: 'PENDING' }, '2026-10-01')).toBe(false);
    expect(clearPain(flag, '2026-09-22')).toMatchObject({ status: 'CLEARED', count: 0 });
  });
});

describe('knee red flags (document 09 §5)', () => {
  it('asks five questions and raises the flag on any yes', () => {
    expect(KNEE_RED_FLAG_QUESTIONS).toHaveLength(5);
    expect(KNEE_RED_FLAG_QUESTIONS.map((q) => q.id)).toContain('giving_way');
    expect(raiseRedFlag('knee_l', [], '2026-09-14')).toBeUndefined();
    expect(raiseRedFlag('knee_l', ['giving_way'], '2026-09-14')).toMatchObject({
      joint: 'knee_l',
      answers: ['giving_way'],
      status: 'ACTIVE',
    });
  });

  it('stops everything that loads the knee, keeps the bike', () => {
    expect(redFlagBlocks('SQUAT', 'back_squat')).toBe(true);
    expect(redFlagBlocks('HINGE', 'romanian_deadlift')).toBe(true);
    expect(redFlagBlocks('LUNGE', 'split_squat')).toBe(true);
    expect(redFlagBlocks('CARRY', 'farmer_carry')).toBe(true);
    expect(redFlagBlocks('JUMP', 'box_jump')).toBe(true);
    expect(redFlagBlocks('LOCOMOTION', 'incline_walk')).toBe(true);
    expect(redFlagBlocks('LOCOMOTION', 'bike')).toBe(false);
    expect(redFlagBlocks('HORIZONTAL_PUSH', 'bench_press')).toBe(false);
    expect(redFlagBlocks('HANG', 'dead_hang')).toBe(false);
    expect(redFlagBlocks('CORE', 'dead_bug')).toBe(false);
  });
});

describe('painLadderStep — lestvica u sesiji (dokument 09 §3)', () => {
  const squat = {
    joint: 'knee_l',
    currentKg: 75,
    step: { mode: 'kg', kg: 5 } as const,
    pattern: 'SQUAT',
  };

  it('napor u mišiću nije bol i ništa ne menja', () => {
    const s = painLadderStep({ ...squat, class: 'NORMALAN_NAPOR', severity: 2, stepsTaken: 0 });
    expect(s.action).toBe('CONTINUE');
    expect(s.raisesFlag).toBe(false);
  });

  it('laka upala produžava zagrevanje, jaka skida volumen i nikad ne diže flag', () => {
    const light = painLadderStep({ ...squat, class: 'DOMS', severity: 4, stepsTaken: 0 });
    expect(light.action).toBe('CONTINUE');
    expect(light.message).toContain('8 minuta');

    const heavy = painLadderStep({ ...squat, class: 'DOMS', severity: 7, stepsTaken: 0 });
    expect(heavy.action).toBe('REDUCE_VOLUME');
    expect(heavy.volumeFactorToday).toBe(0.9);
    expect(heavy.dropLastWorkingSet).toBe(true);
    expect(heavy.raisesFlag).toBe(false);
  });

  it('korak 1: skraćen opseg i 20% manje težine, ista ponavljanja', () => {
    const s = painLadderStep({ ...squat, class: 'BOL_U_ZGLOBU', severity: 4, stepsTaken: 0 });
    expect(s.action).toBe('REDUCE');
    expect(s.step).toBe(1);
    expect(s.shortenRom).toBe(true);
    expect(s.nextKg).toBe(60); // 75 × 0,80
  });

  it('koleno na čučnju dobija napomenu da kraći opseg ne vraća težinu gore (dokument 09 §9.1)', () => {
    const s = painLadderStep({ ...squat, class: 'BOL_U_ZGLOBU', severity: 4, stepsTaken: 0 });
    expect(s.message).toContain('ne vraća težinu gore');
  });

  it('korak 2: zamena vežbe, jedan RPE lakše', () => {
    const s = painLadderStep({ ...squat, class: 'BOL_U_ZGLOBU', severity: 4, stepsTaken: 1 });
    expect(s.action).toBe('SUBSTITUTE');
    expect(s.step).toBe(2);
    expect(s.rpeDelta).toBe(-1);
  });

  it('korak 3: prekid svega što danas opterećuje taj zglob', () => {
    const s = painLadderStep({ ...squat, class: 'BOL_U_ZGLOBU', severity: 4, stepsTaken: 2 });
    expect(s.action).toBe('STOP_JOINT');
    expect(s.step).toBe(3);
  });

  it('lestvica ne ide preko trećeg koraka', () => {
    const s = painLadderStep({ ...squat, class: 'BOL_U_ZGLOBU', severity: 5, stepsTaken: 9 });
    expect(s.action).toBe('STOP_JOINT');
    expect(s.step).toBe(3);
  });

  it('oštar bol preskače lestvicu i prekida vežbu odmah', () => {
    const s = painLadderStep({ ...squat, class: 'OSTAR_ILI_NEOBICAN', severity: 2, stepsTaken: 0 });
    expect(s.action).toBe('STOP_EXERCISE');
    expect(s.askRedFlags).toBe(true);
    expect(s.message).not.toContain('zamen');
  });

  it('koleno otvara pet pitanja pri svakoj prijavi, ne samo prvoj (dokument 09 §9.6)', () => {
    for (const stepsTaken of [0, 1, 2]) {
      const s = painLadderStep({ ...squat, class: 'BOL_U_ZGLOBU', severity: 4, stepsTaken });
      expect(s.askRedFlags).toBe(true);
    }
    const shoulder = painLadderStep({
      joint: 'shoulder_l',
      class: 'BOL_U_ZGLOBU',
      severity: 4,
      stepsTaken: 0,
      currentKg: 60,
      step: { mode: 'kg', kg: 2.5 },
    });
    expect(shoulder.askRedFlags).toBeUndefined();
  });

  it('nelagodnost ispod 3 se beleži i ne pomera lestvicu', () => {
    const s = painLadderStep({ ...squat, class: 'NELAGODNOST', severity: 2, stepsTaken: 0 });
    expect(s.action).toBe('CONTINUE');
    expect(s.step).toBe(0);
  });

  it('nelagodnost koja pređe 3 ulazi u lestvicu kao bol u zglobu', () => {
    const s = painLadderStep({ ...squat, class: 'NELAGODNOST', severity: 4, stepsTaken: 0 });
    expect(s.action).toBe('REDUCE');
    expect(s.step).toBe(1);
  });

  it('bez težine na šipci korak 1 i dalje skraćuje opseg', () => {
    const s = painLadderStep({
      joint: 'elbow',
      class: 'BOL_U_ZGLOBU',
      severity: 4,
      stepsTaken: 0,
      currentKg: 0,
      step: { mode: 'none' },
    });
    expect(s.action).toBe('REDUCE');
    expect(s.nextKg).toBeUndefined();
    expect(s.shortenRom).toBe(true);
  });
});

describe('pitanja posle sesije i povratak (dokument 09 §3.1, §4.4, §10)', () => {
  const pending: PainFlag = {
    joint: 'knee_l',
    count: 1,
    status: 'PENDING',
    class: 'BOL_U_ZGLOBU',
    setAt: '2026-09-28',
    lastReportAt: '2026-09-28',
    exerciseIds: ['back_squat'],
    severity: 4,
  };
  const active: PainFlag = { ...pending, count: 2, status: 'ACTIVE' };

  it('pitanje o bolu stiže 48 h posle prijave, ne pre', () => {
    expect(dueForFollowUp(pending, '2026-09-29')).toBe(false);
    expect(dueForFollowUp(pending, '2026-09-30')).toBe(true);
  });

  it('aktivan flag ne dobija pitanje 24–48 h nego reviziju posle 7 dana', () => {
    expect(dueForFollowUp(active, '2026-10-05')).toBe(false);
    const questions = painQuestions({ knee_l: active }, '2026-10-05');
    expect(questions).toHaveLength(1);
    expect(questions[0]?.kind).toBe('REVIEW');
  });

  it('svaki flag daje najviše jedno pitanje dnevno', () => {
    const questions = painQuestions({ knee_l: pending, shoulder_l: active }, '2026-10-05');
    expect(questions.map((q) => q.kind)).toEqual(['FOLLOW_UP', 'REVIEW']);
  });

  it('"prošao" skida oznaku i vraća vežbu na 90% bez rampe', () => {
    const result = answerFollowUp(pending, 'GONE', '2026-09-30');
    expect(result.flag.status).toBe('CLEARED');
    expect(result.flag.count).toBe(0);
    expect(result.returnPlan?.loadFactor).toBe(0.9);
    expect(result.returnPlan?.ramp).toBe(false);
    expect(result.professional).toBe(false);
  });

  it('"isti" je druga pojava i diže flag na ACTIVE', () => {
    const result = answerFollowUp(pending, 'SAME', '2026-09-30');
    expect(result.flag.count).toBe(2);
    expect(result.flag.status).toBe('ACTIVE');
    expect(result.returnPlan).toBeUndefined();
    expect(result.message).toContain('do kraja bloka');
  });

  it('revizija sa mirnim zglobom vraća original kroz rampu do 85%', () => {
    const result = answerReview(active, true, '2026-10-05');
    expect(result.flag.status).toBe('CLEARED');
    expect(result.returnPlan).toMatchObject({
      loadFactor: 0.85,
      ramp: true,
      askAboutPainAfterEverySet: true,
    });
  });

  it('treća pojava vodi na stručnjaka, a flag ostaje', () => {
    const result = answerReview(active, false, '2026-10-05');
    expect(result.flag.count).toBe(3);
    expect(result.flag.status).toBe('ACTIVE');
    expect(result.professional).toBe(true);
    expect(result.message).toContain('ne procenjuje uzrok bola');
  });

  it('revizija koja nije prošla pomera i datum, pa sledeća stiže za 7 dana', () => {
    const result = answerReview(active, false, '2026-10-05');
    expect(dueForReview(result.flag, '2026-10-11')).toBe(false);
    expect(dueForReview(result.flag, '2026-10-12')).toBe(true);
  });
});
