/**
 * Pain state that outlives a single session (document 09 §3.2, §4, §5). The raw reports live in
 * `pain_reports`; this is the derived flag the plan reacts to, stored on the assignment.
 *
 * What is implemented here: the escalation counter, the four statuses, the seven-day review and
 * the knee red flags. What is not: choosing a substitute exercise and the in-session ROM/load
 * ladder (document 09 §3), which need `loadedJoints` in the library and arrive with engine phase 2.
 */
import { incrementFor, type RoundingOptions, roundDirectional, type Step } from './rounding.js';
import { fmt } from './session.js';

export const PAIN_CLASSES = [
  'NORMALAN_NAPOR',
  'DOMS',
  'NELAGODNOST',
  'BOL_U_ZGLOBU',
  'OSTAR_ILI_NEOBICAN',
] as const;
export type PainClass = (typeof PAIN_CLASSES)[number];

export type PainStatus = 'PENDING' | 'ACTIVE' | 'REVIEW' | 'CLEARED';

export interface PainFlag {
  joint: string;
  /** Escalation counter for this joint (document 09 §3.2). */
  count: number;
  status: PainStatus;
  class: PainClass;
  /** When the flag was raised, ISO date. */
  setAt: string;
  lastReportAt: string;
  /** Exercises the pain was reported on; until the library carries `loadedJoints`, this is the reach of the flag. */
  exerciseIds: string[];
  /** Highest severity seen, 0–10. */
  severity: number;
  /**
   * The report this flag last folded in (COM-55). A client that retries after a timeout sends the
   * same report again; without this the counter would climb twice for one piece of pain, and the
   * counter is what sends the athlete to a physiotherapist.
   */
  lastReportId?: string | undefined;
}

/** The five questions a knee report opens (document 09 §5). Any yes stops lower-body work. */
export const KNEE_RED_FLAG_QUESTIONS = [
  { id: 'giving_way', text: 'Da li je koleno "pobeglo" ili imalo osećaj bežanja, makar bez pada?' },
  { id: 'swelling', text: 'Da li ima otok posle treninga koji ne prolazi 24–48 h?' },
  { id: 'locking', text: 'Da li se koleno blokira, "zaključava" ili zapinje?' },
  {
    id: 'joint_line_pain',
    text: 'Da li je bol nov, u zglobnoj liniji, posebno sa unutrašnje strane?',
  },
  { id: 'range_loss', text: 'Da li koleno ne ide do kraja ni gore ni dole kao ranije?' },
] as const;
export type KneeRedFlagId = (typeof KNEE_RED_FLAG_QUESTIONS)[number]['id'];

export interface RedFlag {
  joint: string;
  /** Which of the five questions were answered yes. */
  answers: string[];
  setAt: string;
  /** Cleared only by a clinician visit plus no symptoms (document 09 §5), never by time. */
  status: 'ACTIVE' | 'CLEARED';
}

export interface PainReportInput {
  joint: string;
  class: PainClass;
  severity: number;
  exerciseId?: string | undefined;
  /** ISO date of the session the report came from. */
  on: string;
  /** The client's id for this report, so a retry folds in once (COM-55). */
  id?: string | undefined;
}

const RAISES_FLAG: ReadonlySet<PainClass> = new Set(['BOL_U_ZGLOBU', 'OSTAR_ILI_NEOBICAN']);

/**
 * Document 09 §3: discomfort that crosses 3 is handled as joint pain, which means it also has to
 * leave a flag behind. Without this the ladder could stop an exercise mid-session and the whole
 * thing would vanish the moment the session ended: no question after 48 h, no review, no
 * substitute next time.
 */
export function raisesFlag(report: { class: PainClass; severity: number }): boolean {
  if (RAISES_FLAG.has(report.class)) return true;
  return report.class === 'NELAGODNOST' && report.severity >= PAIN_LADDER_THRESHOLD;
}

/**
 * Folds one report into the joint's flag (document 09 §3.2):
 *   NORMALAN_NAPOR, DOMS  → nothing; DOMS never sets a flag
 *   NELAGODNOST           → recorded, no flag (the athlete reclassifies it if it grows)
 *   BOL_U_ZGLOBU          → first time PENDING, second time ACTIVE (substitution until the block ends)
 *   OSTAR_ILI_NEOBICAN    → ACTIVE at once
 * A third occurrence keeps ACTIVE and asks for a professional.
 */
export function applyPainReport(
  current: PainFlag | undefined,
  report: PainReportInput,
): PainFlag | undefined {
  if (!raisesFlag(report)) return current;
  // The same report twice is one report: a retry after a timeout must not escalate the joint.
  if (report.id !== undefined && current?.lastReportId === report.id) return current;
  const count = (current?.count ?? 0) + 1;
  const exerciseIds = [
    ...new Set([
      ...(current?.exerciseIds ?? []),
      ...(report.exerciseId ? [report.exerciseId] : []),
    ]),
  ];
  const status: PainStatus =
    report.class === 'OSTAR_ILI_NEOBICAN' || count >= 2 ? 'ACTIVE' : 'PENDING';
  return {
    joint: report.joint,
    count,
    status,
    // Discomfort that crossed the threshold is joint pain from here on (document 09 §3).
    class: report.class === 'NELAGODNOST' ? 'BOL_U_ZGLOBU' : report.class,
    setAt: current?.setAt ?? report.on,
    lastReportAt: report.on,
    exerciseIds,
    severity: Math.max(current?.severity ?? 0, report.severity),
    ...(report.id !== undefined ? { lastReportId: report.id } : {}),
  };
}

/** True once the athlete should be pointed at a physiotherapist or doctor (document 09 §3.2). */
export function needsProfessional(flag: PainFlag): boolean {
  return flag.count >= 3 || flag.class === 'OSTAR_ILI_NEOBICAN';
}

/** Seven days after a flag went ACTIVE the app asks whether the joint is quiet (document 09 §4). */
export function dueForReview(flag: PainFlag, today: string, days = 7): boolean {
  if (flag.status !== 'ACTIVE') return false;
  return daysBetweenIso(flag.setAt, today) >= days;
}

/** A session that loads the joint and passes without pain resets the counter (document 09 §3.2). */
export function clearPain(flag: PainFlag, on: string): PainFlag {
  return { ...flag, status: 'CLEARED', count: 0, lastReportAt: on };
}

export function raiseRedFlag(
  joint: string,
  answers: readonly string[],
  on: string,
): RedFlag | undefined {
  const yes = answers.filter((a) => a.length > 0);
  if (yes.length === 0) return undefined;
  return { joint, answers: [...yes], setAt: on, status: 'ACTIVE' };
}

/**
 * While a knee red flag stands, lower-body work stops entirely (document 09 §5). Upper body,
 * lying/kneeling core, hangs and Zone 2 on the bike continue when they are pain free; the code
 * keeps only the bike out of LOCOMOTION.
 */
const KNEE_STOP_PATTERNS: ReadonlySet<string> = new Set([
  'SQUAT',
  'HINGE',
  'LUNGE',
  'CARRY',
  'LOCOMOTION',
  'JUMP',
  'SPRINT',
]);
export const KNEE_RED_FLAG_ALLOWED_LOCOMOTION = ['bike'];

export function redFlagBlocks(pattern: string, exerciseId: string): boolean {
  if (!KNEE_STOP_PATTERNS.has(pattern)) return false;
  return !KNEE_RED_FLAG_ALLOWED_LOCOMOTION.includes(exerciseId);
}

function daysBetweenIso(from: string, to: string): number {
  const ms = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
  return Math.round(ms / 86_400_000);
}

// ------------------------------------------------------- in-session ladder (document 09 §3)

/** What the app does with the rest of today for this exercise and this joint. */
export type PainAction =
  /** Nothing changes; the report is recorded. */
  | 'CONTINUE'
  /** Step 1: shorten the range to what does not hurt and take 20% off the bar. */
  | 'REDUCE'
  /** Step 2: swap the exercise for one that does not load the joint. */
  | 'SUBSTITUTE'
  /** Step 3: stop everything left today that loads this joint; the rest of the session continues. */
  | 'STOP_JOINT'
  /** Sharp or unusual pain: this exercise ends now, with no second attempt. */
  | 'STOP_EXERCISE'
  /** Heavy DOMS: today's work for this muscle group is trimmed. */
  | 'REDUCE_VOLUME';

export interface PainLadderInput {
  class: PainClass;
  severity: number;
  joint: string;
  /**
   * Reports already made for this joint in this session. The ladder takes one step per set
   * (document 09 §3), so the count decides which step this report lands on.
   */
  stepsTaken: number;
  /** Load the set was performed at, for step 1. */
  currentKg?: number | undefined;
  step?: Step | undefined;
  rounding?: RoundingOptions | undefined;
  /** Movement pattern of the exercise; a knee on SQUAT or LUNGE has extra rules (document 09 §9). */
  pattern?: string | undefined;
}

export interface PainLadderStep {
  action: PainAction;
  /** 0 when the ladder did not move, 1–3 for its steps. */
  step: 0 | 1 | 2 | 3;
  /** Step 1: the load for the remaining sets, 20% below what hurt. */
  nextKg?: number | undefined;
  /** Step 1: cut the range down to the part that does not hurt. */
  shortenRom?: boolean | undefined;
  /** Step 2: the substitute trains one RPE below the slot's target. */
  rpeDelta?: number | undefined;
  /** Heavy DOMS: multiply the remaining work of this group by this. */
  volumeFactorToday?: number | undefined;
  /** Heavy DOMS: the last working set of each exercise in the group comes off. */
  dropLastWorkingSet?: boolean | undefined;
  /** A knee report always opens the five questions, not only the first one (document 09 §9.6). */
  askRedFlags?: boolean | undefined;
  /** Whether this report raises or escalates the joint's flag. */
  raisesFlag: boolean;
  /** What we noticed → what we do → what the athlete decides, ≤ 25 words (document 09 §6). */
  message: string;
}

/** Step 1 takes a fifth off the bar (document 09 §3); question 1 of §12 asks whether that is too much. */
export const PAIN_STEP_1_LOAD_FACTOR = 0.8;
/** Heavy DOMS trims the group instead of stopping it (document 09 §3). */
export const DOMS_HEAVY_THRESHOLD = 5;
export const DOMS_VOLUME_FACTOR = 0.9;
/** Below this the ladder does not move for joint pain (document 09 §3, step 2). */
export const PAIN_LADDER_THRESHOLD = 3;

/**
 * One pain report → what happens with the rest of today (document 09 §3). The ladder is per joint
 * and takes one step per set: shorten and unload, then substitute, then stop everything that loads
 * the joint. Sharp or unusual pain skips all of it, because "one more try" is how people get hurt.
 */
export function painLadderStep(input: PainLadderInput): PainLadderStep {
  const knee = input.joint.startsWith('knee');

  if (input.class === 'NORMALAN_NAPOR') {
    return {
      action: 'CONTINUE',
      step: 0,
      raisesFlag: false,
      message: 'To je napor u mišiću koji radi, ne bol. Nastavljamo, beležimo samo RPE.',
    };
  }

  if (input.class === 'DOMS') {
    if (input.severity <= DOMS_HEAVY_THRESHOLD) {
      return {
        action: 'CONTINUE',
        step: 0,
        raisesFlag: false,
        message: 'Upala mišića posle treninga. Produžavamo zagrevanje na 8 minuta i nastavljamo.',
      };
    }
    return {
      action: 'REDUCE_VOLUME',
      step: 0,
      volumeFactorToday: DOMS_VOLUME_FACTOR,
      dropLastWorkingSet: true,
      raisesFlag: false,
      message: `Jaka upala (${fmt(input.severity)}/10). Danas −10% i poslednja radna serija ispada; sledeći put za tu grupu dan više razmaka.`,
    };
  }

  if (input.class === 'OSTAR_ILI_NEOBICAN') {
    return {
      action: 'STOP_EXERCISE',
      step: 3,
      ...(knee ? { askRedFlags: true } : {}),
      raisesFlag: true,
      message: knee
        ? 'Oštar ili neobičan osećaj u kolenu. Prekidamo vežbu odmah i prolazimo kroz pet pitanja o kolenu.'
        : 'Oštar ili neobičan osećaj. Prekidamo vežbu odmah, danas nema zamene za taj zglob.',
    };
  }

  if (input.class === 'NELAGODNOST' && input.severity < PAIN_LADDER_THRESHOLD) {
    return {
      action: 'CONTINUE',
      step: 0,
      raisesFlag: false,
      message:
        'Nelagodnost bez promene tehnike. Beležimo zglob i vežbu; javi ako pojača ili ostane sutra.',
    };
  }

  // BOL_U_ZGLOBU, and NELAGODNOST that crossed 3 (document 09 §3)
  const step = Math.min(input.stepsTaken + 1, 3) as 1 | 2 | 3;
  if (step === 1) {
    const increment = input.step ? incrementFor(input.step, input.rounding) : null;
    const current = input.currentKg ?? 0;
    const nextKg =
      increment === null || current <= 0
        ? undefined
        : roundDirectional(current * PAIN_STEP_1_LOAD_FACTOR, current, increment, 'down');
    const kneeHinge = knee && (input.pattern === 'SQUAT' || input.pattern === 'LUNGE');
    // With no load to take off (bodyweight, or a set logged without a weight) the only honest
    // instruction is the range; naming "0 kg" would be a number the athlete cannot act on.
    const loadPart =
      nextKg === undefined ? 'i radimo lakšu varijantu' : `i spuštamo težinu na ${fmt(nextKg)} kg`;
    return {
      action: 'REDUCE',
      step: 1,
      ...(nextKg !== undefined ? { nextKg } : {}),
      shortenRom: true,
      ...(knee ? { askRedFlags: true } : {}),
      raisesFlag: true,
      message: kneeHinge
        ? `Bol u kolenu ${fmt(input.severity)}/10. Skraćujemo opseg na deo bez bola ${loadPart}; kraći opseg ne vraća težinu gore. Ti odlučuješ.`
        : `Bol ${fmt(input.severity)}/10 u zglobu. Skraćujemo opseg na deo bez bola ${loadPart}. Ti odlučuješ.`,
    };
  }
  if (step === 2) {
    return {
      action: 'SUBSTITUTE',
      step: 2,
      rpeDelta: -1,
      ...(knee ? { askRedFlags: true } : {}),
      raisesFlag: true,
      message:
        'I dalje boli posle smanjenja. Menjamo vežbu za onu koja taj zglob ne opterećuje, jedan RPE lakše.',
    };
  }
  return {
    action: 'STOP_JOINT',
    step: 3,
    ...(knee ? { askRedFlags: true } : {}),
    raisesFlag: true,
    message:
      'Boli i na zameni. Prekidamo sve što danas opterećuje taj zglob; ostatak sesije ide normalno.',
  };
}

// --------------------------------- 24–48 h rule, 7-day review, return (document 09 §3.1, §4, §10)

export type PainFollowUpAnswer = 'GONE' | 'BETTER' | 'SAME' | 'WORSE';
export type PainQuestionKind = 'FOLLOW_UP' | 'REVIEW';

export interface PainQuestion {
  joint: string;
  kind: PainQuestionKind;
  /** The sentence the athlete reads. */
  question: string;
  options: { id: string; label: string }[];
  /** Date the flag was raised or last reported on, so the question can name the day. */
  since: string;
}

/** How the athlete comes back to the exercise once the joint is quiet (documents 09 §3.1, §10). */
export interface PainReturnPlan {
  /** Fraction of the last pain-free working weight the return starts from. */
  loadFactor: number;
  /** A return from a long substitution is ramped, not walked straight into (document 09 §10). */
  ramp: boolean;
  /** RPE ceiling for the first session back, relative to the slot's target. */
  rpeDelta: number;
  askAboutPainAfterEverySet: boolean;
  message: string;
}

export interface PainAnswerResult {
  flag: PainFlag;
  /** Present when the joint is quiet and the original exercise comes back. */
  returnPlan?: PainReturnPlan | undefined;
  /** True once the athlete should be pointed at a physiotherapist or doctor. */
  professional: boolean;
  message: string;
}

/** Hours after a report before the app asks how the joint is (document 09 §3.1). */
export const PAIN_FOLLOW_UP_DAYS = 2;
/** Days an ACTIVE flag stands before the review question (document 09 §4.4). */
export const PAIN_REVIEW_DAYS = 7;
/** The light return after one report (document 09 §3.1). */
export const PAIN_RETURN_FACTOR_LIGHT = 0.9;
/** The return after a substitution that lasted (document 09 §10); §12 question 4 calls it an engineering number. */
export const PAIN_RETURN_FACTOR_RAMPED = 0.85;

/** A PENDING flag is asked about 48 h later, or at the next check-in, whichever comes first. */
export function dueForFollowUp(flag: PainFlag, today: string, days = PAIN_FOLLOW_UP_DAYS): boolean {
  if (flag.status !== 'PENDING') return false;
  return daysBetweenIso(flag.lastReportAt, today) >= days;
}

/** Every question the athlete owes an answer to today (documents 09 §3.1, §4.4). */
export function painQuestions(
  flags: Readonly<Record<string, PainFlag>> | undefined,
  today: string,
): PainQuestion[] {
  const questions: PainQuestion[] = [];
  for (const flag of Object.values(flags ?? {})) {
    if (dueForFollowUp(flag, today)) {
      questions.push({
        joint: flag.joint,
        kind: 'FOLLOW_UP',
        question: `Bol u zglobu (${flag.joint}) od ${flag.lastReportAt}: prošao, slabiji, isti ili gori?`,
        options: [
          { id: 'GONE', label: 'Prošao' },
          { id: 'BETTER', label: 'Slabiji' },
          { id: 'SAME', label: 'Isti' },
          { id: 'WORSE', label: 'Gori' },
        ],
        since: flag.lastReportAt,
      });
      continue;
    }
    if (dueForReview(flag, today, PAIN_REVIEW_DAYS)) {
      questions.push({
        joint: flag.joint,
        kind: 'REVIEW',
        question: `Prošlo je 7 dana. Da li je ${flag.joint} bez bola u dnevnim aktivnostima i na zamenskim vežbama?`,
        options: [
          { id: 'YES', label: 'Da, bez bola' },
          { id: 'NO', label: 'Ne, još boli' },
        ],
        since: flag.setAt,
      });
    }
  }
  return questions;
}

/**
 * The 24–48 h answer (document 09 §3.1). Gone or weaker clears the joint and brings the exercise
 * back at 90% with a question after the first set; the same or worse is the second occurrence and
 * moves the counter, which at two turns the flag ACTIVE and the substitution into weeks.
 */
export function answerFollowUp(
  flag: PainFlag,
  answer: PainFollowUpAnswer,
  on: string,
): PainAnswerResult {
  if (answer !== 'GONE' && answer !== 'BETTER' && answer !== 'SAME' && answer !== 'WORSE') {
    throw new RangeError(`follow-up expects GONE, BETTER, SAME or WORSE, got ${answer}`);
  }
  if (answer === 'GONE' || answer === 'BETTER') {
    const cleared = clearPain(flag, on);
    return {
      flag: cleared,
      returnPlan: {
        loadFactor: PAIN_RETURN_FACTOR_LIGHT,
        ramp: false,
        rpeDelta: -1,
        askAboutPainAfterEverySet: false,
        message: `Zglob je miran. Vežba se vraća na 90% prethodne težine; pitamo te za bol posle prve serije.`,
      },
      professional: false,
      message: 'Bol je prošao ili je slabiji. Skidamo oznaku i vraćamo vežbu oprezno.',
    };
  }
  const count = flag.count + 1;
  const next: PainFlag = {
    ...flag,
    count,
    status: count >= 2 ? 'ACTIVE' : flag.status,
    lastReportAt: on,
  };
  return {
    flag: next,
    professional: needsProfessional(next),
    message:
      count >= 2
        ? 'Isti zglob, drugi put. Vežbe koje ga opterećuju idu na zamenu do kraja bloka. Pitamo te ponovo za 7 dana.'
        : 'Bol nije popustio. Ostajemo na opreznom režimu i pitamo te ponovo.',
  };
}

/**
 * The seven-day review of an ACTIVE flag (document 09 §4.4). A quiet joint clears and the athlete
 * comes back through the ramp of §10; a joint that still hurts moves the counter, and from the
 * third occurrence the answer is a professional, not another week of substitutes.
 */
export function answerReview(flag: PainFlag, quiet: boolean, on: string): PainAnswerResult {
  if (quiet) {
    const cleared = clearPain(flag, on);
    return {
      flag: cleared,
      returnPlan: {
        loadFactor: PAIN_RETURN_FACTOR_RAMPED,
        ramp: true,
        rpeDelta: -1,
        askAboutPainAfterEverySet: true,
        message:
          'Vraćamo originalnu vežbu kroz rampu, najviše do 85% težine pre bola, uz pitanje o bolu posle svake serije.',
      },
      professional: false,
      message: 'Zglob je miran sedam dana. Original se vraća postepeno, zamena prestaje.',
    };
  }
  const count = flag.count + 1;
  const next: PainFlag = { ...flag, count, status: 'ACTIVE', lastReportAt: on, setAt: on };
  const professional = needsProfessional(next);
  return {
    flag: next,
    professional,
    message: professional
      ? 'Bol traje i posle revizije. Preporučujemo pregled kod fizioterapeuta ili ortopeda. Aplikacija ne procenjuje uzrok bola.'
      : 'Zglob još nije miran. Zamena ostaje, pitamo te ponovo za 7 dana.',
  };
}
