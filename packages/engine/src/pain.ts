/**
 * Pain state that outlives a single session (document 09 §3.2, §4, §5). The raw reports live in
 * `pain_reports`; this is the derived flag the plan reacts to, stored on the assignment.
 *
 * What is implemented here: the escalation counter, the four statuses, the seven-day review and
 * the knee red flags. What is not: choosing a substitute exercise and the in-session ROM/load
 * ladder (document 09 §3), which need `loadedJoints` in the library and arrive with engine phase 2.
 */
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
}

const RAISES_FLAG: ReadonlySet<PainClass> = new Set(['BOL_U_ZGLOBU', 'OSTAR_ILI_NEOBICAN']);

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
  if (!RAISES_FLAG.has(report.class)) return current;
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
    class: report.class,
    setAt: current?.setAt ?? report.on,
    lastReportAt: report.on,
    exerciseIds,
    severity: Math.max(current?.severity ?? 0, report.severity),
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
