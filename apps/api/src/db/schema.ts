/**
 * Database schema (docs/design/database.md, ADR 0012).
 * History tables are relational with CHECK constraints; content and assessments are
 * jsonb documents typed by @complete-athlete/domain and validated with zod before insert.
 * Column names are derived from property names via `casing: 'snake_case'` (client.ts, drizzle.config.ts).
 */
import type {
  Assessment,
  CheckIn,
  Exercise,
  ParameterValues,
  ProgramTemplate,
  SkillLadder,
} from '@complete-athlete/domain';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/** Postgres 18 ships uuidv7(): time-ordered, so new rows append at the end of every index. */
const uuidv7 = () => uuid().primaryKey().default(sql`uuidv7()`);
const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();
/** Kilograms in 0.25 steps and below; numeric so 67.5 stays 67.5. */
const kg = () => numeric({ precision: 6, scale: 2, mode: 'number' });
/** RPE 1–10 in 0.5 steps (checked per table). */
const rpe = () => numeric({ precision: 3, scale: 1, mode: 'number' });

// ---------------------------------------------------------------- identity (ADR 0007: User ≠ Athlete)

export const users = pgTable(
  'users',
  {
    id: uuidv7(),
    email: text().notNull(),
    /** Null for accounts that only sign in through a provider (COM-33, Google/Apple later). */
    passwordHash: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('users_email_lower_idx').on(sql`lower(${t.email})`)],
);

export const AUTH_PROVIDERS = ['password', 'google', 'apple'] as const;

/**
 * One row per way a user can sign in (COM-33). Password is just the first provider; Google and
 * Apple add rows, never columns. Merging by email happens only when the provider verified it.
 */
export const authIdentities = pgTable(
  'auth_identities',
  {
    id: uuidv7(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text().notNull(),
    /** The subject at the provider (Google `sub`, Apple `sub`); for password: the user id. */
    providerUserId: text().notNull(),
    email: text(),
    emailVerified: boolean().notNull().default(false),
    createdAt: createdAt(),
    lastLoginAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex('auth_identities_provider_subject_idx').on(t.provider, t.providerUserId),
    index('auth_identities_user_idx').on(t.userId),
    check('auth_identities_provider_check', sql`${t.provider} in ('password', 'google', 'apple')`),
  ],
);

/**
 * Refresh tokens are opaque random secrets; only their sha256 is stored. Rotation: each use
 * marks the row used and points to its replacement inside the same family. Presenting a
 * used or revoked token means the family leaked → the whole family is revoked.
 */
export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: uuidv7(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text().notNull(),
    familyId: uuid().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: createdAt(),
    usedAt: timestamp({ withTimezone: true }),
    replacedBy: uuid(),
    revokedAt: timestamp({ withTimezone: true }),
    userAgent: text(),
  },
  (t) => [
    uniqueIndex('refresh_tokens_hash_idx').on(t.tokenHash),
    index('refresh_tokens_user_idx').on(t.userId),
    index('refresh_tokens_family_idx').on(t.familyId),
  ],
);

/**
 * One-time password reset tokens (COM-62). Like refresh tokens, only the sha256 is stored: the
 * plaintext lives in one email and nowhere else. A row is spent on first use and expires on its
 * own; both leave it in place so a replay can be told apart from a token that never existed.
 */
export const passwordResets = pgTable(
  'password_resets',
  {
    id: uuidv7(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    usedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('password_resets_hash_idx').on(t.tokenHash),
    index('password_resets_user_idx').on(t.userId),
  ],
);

export const athletes = pgTable(
  'athletes',
  {
    id: uuidv7(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    displayName: text().notNull(),
    sex: text(),
    birthDate: date(),
    heightCm: smallint(),
    /** IANA zone, e.g. Europe/Belgrade: "today" must mean the same on phone and server. */
    timezone: text().notNull(),
    trainingStatus: text(),
    /** Goals, equipment, restrictions (spec §5); validated with zod on write. */
    profile: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    /**
     * What belongs to the body rather than to a plan (COM-67): pain flags, red flags and skill
     * levels. A new program must not clear a knee that still hurts, nor send the pull-up ladder
     * back to level 1. Shape owned by the engine (`CarryState`).
     */
    state: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    /** Bumped by every state write; the compare-and-set of `program_assignments` (COM-55), here. */
    stateRevision: integer().notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('athletes_user_id_idx').on(t.userId)],
);

// ---------------------------------------------------------------- content (seed, changed by PR)

export const exercises = pgTable('exercises', {
  id: text().primaryKey(),
  pattern: text().notNull(),
  aclClassification: text().notNull(),
  available: boolean().notNull(),
  drill: boolean().notNull(),
  isolation: boolean().notNull(),
  body: jsonb().$type<Exercise>().notNull(),
  /** sha256 of the seed document; seed:load skips unchanged rows. */
  seedHash: text().notNull(),
  updatedAt: updatedAt(),
});

export const skillLadders = pgTable('skill_ladders', {
  skillId: text().primaryKey(),
  body: jsonb().$type<SkillLadder>().notNull(),
  seedHash: text().notNull(),
  updatedAt: updatedAt(),
});

export const programTemplates = pgTable(
  'program_templates',
  {
    id: text().notNull(),
    version: text().notNull(),
    formatVersion: text().notNull(),
    body: jsonb().$type<ProgramTemplate>().notNull(),
    seedHash: text().notNull(),
    publishedAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.id, t.version] })],
);

// ---------------------------------------------------------------- athlete in a plan

export const assessments = pgTable(
  'assessments',
  {
    id: uuidv7(),
    athleteId: uuid()
      .notNull()
      .references(() => athletes.id, { onDelete: 'cascade' }),
    assessedOn: date().notNull(),
    /** Assessment (document 05) as entered. */
    body: jsonb().$type<Assessment>().notNull(),
    /** ParameterValues the engine derived (document 05 §4); kept so derivation changes stay auditable. */
    derived: jsonb().$type<ParameterValues>(),
    createdAt: createdAt(),
  },
  (t) => [index('assessments_athlete_date_idx').on(t.athleteId, t.assessedOn.desc())],
);

export const ASSIGNMENT_STATUSES = ['ACTIVE', 'PAUSED', 'COMPLETED'] as const;

export const programAssignments = pgTable(
  'program_assignments',
  {
    id: uuidv7(),
    athleteId: uuid()
      .notNull()
      .references(() => athletes.id, { onDelete: 'cascade' }),
    templateId: text().notNull(),
    templateVersion: text().notNull(),
    startDate: date().notNull(),
    currentWeekIndex: smallint().notNull().default(1),
    status: text().notNull().default('ACTIVE'),
    parameterValues: jsonb().$type<ParameterValues>().notNull(),
    dayMapping: jsonb().$type<Record<string, string>>().notNull(),
    /** Engine state (phase per exercise, deload, gates, skill levels). Shape owned by the engine. */
    state: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    /** Engine migrates state from older versions on read instead of a data rewrite. */
    stateVersion: smallint().notNull().default(1),
    /**
     * Bumped by every state write. Two requests that read the same state and both write it — a
     * pain report and a finish in the same second — used to overwrite each other silently; this
     * is what they compare against (COM-55). An integer, not `updated_at`: the timestamp carries
     * microseconds the client never sees, so it can never be compared against reliably.
     */
    stateRevision: integer().notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    foreignKey({
      columns: [t.templateId, t.templateVersion],
      foreignColumns: [programTemplates.id, programTemplates.version],
      name: 'program_assignments_template_fk',
    }),
    // at most one ACTIVE assignment per athlete
    uniqueIndex('program_assignments_one_active_idx')
      .on(t.athleteId)
      .where(sql`${t.status} = 'ACTIVE'`),
    check(
      'program_assignments_status_check',
      sql`${t.status} in ('ACTIVE', 'PAUSED', 'COMPLETED')`,
    ),
    check('program_assignments_week_check', sql`${t.currentWeekIndex} >= 1`),
  ],
);

// ---------------------------------------------------------------- training history (relational)

export const WORKOUT_STATUSES = ['PLANNED', 'IN_PROGRESS', 'COMPLETED', 'ABANDONED'] as const;

export const workouts = pgTable(
  'workouts',
  {
    id: uuidv7(),
    /** Denormalized from the assignment: every history query and every authorization is per athlete. */
    athleteId: uuid()
      .notNull()
      .references(() => athletes.id, { onDelete: 'cascade' }),
    assignmentId: uuid()
      .notNull()
      .references(() => programAssignments.id, { onDelete: 'cascade' }),
    sessionId: text().notNull(),
    blockId: text().notNull(),
    weekIndex: smallint().notNull(),
    phase: text().notNull(),
    plannedOn: date().notNull(),
    startedAt: timestamp({ withTimezone: true }),
    finishedAt: timestamp({ withTimezone: true }),
    status: text().notNull().default('PLANNED'),
    checkIn: jsonb().$type<CheckIn>(),
    note: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('workouts_athlete_planned_idx').on(t.athleteId, t.plannedOn.desc()),
    index('workouts_athlete_finished_idx').on(t.athleteId, t.finishedAt.desc()),
    check(
      'workouts_status_check',
      sql`${t.status} in ('PLANNED', 'IN_PROGRESS', 'COMPLETED', 'ABANDONED')`,
    ),
    check(
      'workouts_finished_after_started_check',
      sql`${t.finishedAt} is null or ${t.startedAt} is null or ${t.finishedAt} >= ${t.startedAt}`,
    ),
  ],
);

export const exerciseSets = pgTable(
  'exercise_sets',
  {
    id: uuidv7(),
    workoutId: uuid()
      .notNull()
      .references(() => workouts.id, { onDelete: 'cascade' }),
    sectionIndex: smallint().notNull(),
    slotIndex: smallint().notNull(),
    setIndex: smallint().notNull(),
    sectionType: text().notNull(),
    /** What was performed. */
    exerciseId: text()
      .notNull()
      .references(() => exercises.id),
    /** The slot's original exercise when a substitution happened (document 09). */
    plannedExerciseId: text().references(() => exercises.id),
    variant: text(),
    plannedReps: smallint(),
    plannedKg: kg(),
    plannedSeconds: smallint(),
    plannedMeters: smallint(),
    plannedRpeMax: rpe(),
    actualReps: smallint(),
    actualKg: kg(),
    actualSeconds: smallint(),
    actualMeters: smallint(),
    rpe: rpe(),
    completed: boolean().notNull().default(false),
    /** Skill test set: false marks reps that broke the strict standard (document 11 §8.4). */
    strict: boolean(),
    note: text(),
    loggedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex('exercise_sets_position_idx').on(
      t.workoutId,
      t.sectionIndex,
      t.slotIndex,
      t.setIndex,
    ),
    index('exercise_sets_exercise_workout_idx').on(t.exerciseId, t.workoutId),
    check(
      'exercise_sets_rpe_check',
      sql`${t.rpe} is null or (${t.rpe} between 1 and 10 and ${t.rpe} * 2 = floor(${t.rpe} * 2))`,
    ),
    check(
      'exercise_sets_kg_check',
      sql`coalesce(${t.actualKg}, 0) >= 0 and coalesce(${t.plannedKg}, 0) >= 0`,
    ),
    check(
      'exercise_sets_reps_check',
      sql`coalesce(${t.actualReps}, 0) >= 0 and coalesce(${t.plannedReps}, 1) >= 1`,
    ),
  ],
);

export const cardioLogs = pgTable(
  'cardio_logs',
  {
    id: uuidv7(),
    athleteId: uuid()
      .notNull()
      .references(() => athletes.id, { onDelete: 'cascade' }),
    /** Set when the aerobic block was part of a session; null for standalone (e.g. Wednesday walk). */
    workoutId: uuid().references(() => workouts.id, { onDelete: 'set null' }),
    slotIndex: smallint(),
    exerciseId: text()
      .notNull()
      .references(() => exercises.id),
    performedOn: date().notNull(),
    minutes: smallint().notNull(),
    avgHr: smallint(),
    maxHr: smallint(),
    /** Minutes inside the Zone 2 window, when the wearable reports them (document 06 §7). */
    minutesInZone: smallint(),
    hrFirstHalf: smallint(),
    hrSecondHalf: smallint(),
    distanceM: integer(),
    avgWatts: smallint(),
    rpe: rpe(),
    note: text(),
    createdAt: createdAt(),
  },
  (t) => [
    index('cardio_logs_athlete_date_idx').on(t.athleteId, t.performedOn.desc()),
    check('cardio_logs_minutes_check', sql`${t.minutes} > 0`),
  ],
);

export const painReports = pgTable(
  'pain_reports',
  {
    id: uuidv7(),
    athleteId: uuid()
      .notNull()
      .references(() => athletes.id, { onDelete: 'cascade' }),
    workoutId: uuid().references(() => workouts.id, { onDelete: 'set null' }),
    exerciseSetId: uuid().references(() => exerciseSets.id, { onDelete: 'set null' }),
    exerciseId: text().references(() => exercises.id),
    joint: text().notNull(),
    /** Document 09 §2: NORMALAN_NAPOR, DOMS, NELAGODNOST, BOL_U_ZGLOBU, OSTAR_ILI_NEOBICAN */
    class: text().notNull(),
    severity: smallint().notNull(),
    note: text(),
    reportedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('pain_reports_athlete_time_idx').on(t.athleteId, t.reportedAt.desc()),
    check('pain_reports_severity_check', sql`${t.severity} between 0 and 10`),
  ],
);

export const bodyLogs = pgTable(
  'body_logs',
  {
    id: uuidv7(),
    athleteId: uuid()
      .notNull()
      .references(() => athletes.id, { onDelete: 'cascade' }),
    measuredOn: date().notNull(),
    weightKg: numeric({ precision: 5, scale: 2, mode: 'number' }),
    waistCm: numeric({ precision: 5, scale: 1, mode: 'number' }),
    note: text(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('body_logs_athlete_date_idx').on(t.athleteId, t.measuredOn),
    check(
      'body_logs_one_measurement_check',
      sql`${t.weightKg} is not null or ${t.waistCm} is not null`,
    ),
  ],
);
