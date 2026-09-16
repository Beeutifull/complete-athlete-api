/**
 * Integration tests against a real Postgres 18 (testcontainers). No mocks: the point is to
 * prove the SQL, the CHECK constraints and the indexes, not the TypeScript around them.
 */
import { join } from 'node:path';
import { checkSeed } from '@complete-athlete/seed';
import { readSeedDir } from '@complete-athlete/seed/fs';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { and, desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { drizzleAssignmentRepo } from '../modules/assignments/repo.js';
import { drizzleExerciseRepo } from '../modules/exercises/repo.js';
import { createDb, type DbHandle } from './client.js';
import { databaseStatus, runMigrations } from './migrate.js';
import * as s from './schema.js';
import { contentCounts, loadSeed } from './seed-load.js';

let container: StartedPostgreSqlContainer;
let handle: DbHandle;

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:18-alpine').start();
  handle = createDb(container.getConnectionUri(), { max: 3 });
  await runMigrations(handle.db);
});

afterAll(async () => {
  await handle?.close();
  await container?.stop();
});

const seedDir = join(import.meta.dirname, '..', '..', '..', '..', 'seed');
/**
 * Drizzle wraps driver errors (message "Failed query: …", details in `cause`). Postgres names the
 * violated constraint in `constraint_name`; that is what we assert on, not the wrapper text.
 */
async function violates(promise: Promise<unknown>, constraint: string): Promise<void> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error, `expected a database error naming ${constraint}`).toBeDefined();
  const cause = (error as { cause?: unknown }).cause ?? error;
  const named = (cause as { constraint_name?: string }).constraint_name ?? (cause as Error).message;
  expect(named).toContain(constraint);
}

describe('migrations', () => {
  it('apply on an empty database and report through databaseStatus', async () => {
    const status = await databaseStatus(handle.db);
    expect(status.database).toBe('ok');
    expect(status.migrations?.applied).toBeGreaterThanOrEqual(1);
    expect(status.migrations?.lastAppliedAt).toMatch(/^\d{4}-/);
  });

  it('are idempotent', async () => {
    await expect(runMigrations(handle.db)).resolves.toBeUndefined();
  });
});

describe('seed:load', () => {
  it('writes the repository seed and is a no-op the second time', async () => {
    const { seed } = checkSeed(readSeedDir(seedDir));
    if (!seed) throw new Error('seed invalid');
    const first = await loadSeed(handle.db, seed);
    expect(first.exercises.inserted).toBe(seed.exercises.length);
    expect(first.programTemplates.inserted).toBe(1);
    const second = await loadSeed(handle.db, seed);
    expect(second.exercises).toEqual({
      inserted: 0,
      updated: 0,
      unchanged: seed.exercises.length,
      deleted: 0,
    });
    expect(second.programTemplates).toEqual({ inserted: 0, unchanged: 1 });
    expect(await contentCounts(handle.db)).toEqual({
      exercises: seed.exercises.length,
      skillLadders: seed.skills.length,
      programTemplates: 1,
    });
  });

  it('refuses a republished template version with different content (document 15 §7)', async () => {
    const { seed } = checkSeed(readSeedDir(seedDir));
    if (!seed) throw new Error('seed invalid');
    const program = seed.programs[0];
    if (!program) throw new Error('no program');
    const tampered = {
      ...seed,
      programs: [{ ...program, meta: { ...program.meta, description: 'changed' } }],
    };
    await expect(loadSeed(handle.db, tampered)).rejects.toThrow(/bump meta.version/);
  });
});

describe('athlete, assignment and history', () => {
  let athleteId: string;
  let assignmentId: string;

  it('creates a user with an athlete; email is unique case-insensitively', async () => {
    const [user] = await handle.db
      .insert(s.users)
      .values({ email: 'Nemanja@example.com', passwordHash: 'x' })
      .returning({ id: s.users.id });
    if (!user) throw new Error('insert failed');
    await violates(
      handle.db.insert(s.users).values({ email: 'nemanja@EXAMPLE.com', passwordHash: 'y' }),
      'users_email_lower_idx',
    );
    const [athlete] = await handle.db
      .insert(s.athletes)
      .values({
        userId: user.id,
        displayName: 'Nemanja',
        timezone: 'Europe/Belgrade',
        trainingStatus: 'RETURNING_AFTER_BREAK',
      })
      .returning({ id: s.athletes.id });
    if (!athlete) throw new Error('insert failed');
    athleteId = athlete.id;
    // uuidv7: version nibble is 7
    expect(athleteId[14]).toBe('7');
  });

  it('allows one ACTIVE assignment per athlete', async () => {
    const values = {
      athleteId,
      templateId: 'hybrid_return_foundation_v1',
      templateVersion: '1.0.0',
      startDate: '2026-09-14',
      parameterValues: {
        e1rm: { back_squat: 103 },
        flags: { mobility: ['ankle_l'], restrictions: ['acl_left'], clinicianClearance: [] },
        skillLevels: {},
        trainingStatus: 'RETURNING_AFTER_BREAK' as const,
      },
      dayMapping: { A: 'MON', Z: 'TUE', B: 'THU', R: 'FRI', C: 'SAT' },
    };
    const [a] = await handle.db
      .insert(s.programAssignments)
      .values(values)
      .returning({ id: s.programAssignments.id });
    if (!a) throw new Error('insert failed');
    assignmentId = a.id;
    await violates(
      handle.db.insert(s.programAssignments).values(values),
      'program_assignments_one_active_idx',
    );
    await expect(
      handle.db.insert(s.programAssignments).values({ ...values, status: 'PAUSED' }),
    ).resolves.toBeDefined();
  });

  it('refuses a state write that would overwrite a change made since the read (COM-55)', async () => {
    const repo = drizzleAssignmentRepo(handle.db);
    const before = await repo.findById(assignmentId);
    if (!before) throw new Error('assignment missing');

    // dva zahteva koja su pročitala isto stanje: prijava bola i finish u istoj sekundi
    const first = await repo.saveState(assignmentId, { pain: 'flag' }, 2, before.stateRevision);
    expect(first).toBe(before.stateRevision + 1);
    const second = await repo.saveState(assignmentId, { decisions: 'x' }, 2, before.stateRevision);
    expect(second).toBeNull();

    // stanje je ostalo ono koje je stiglo prvo; drugi zahtev mora da ponovi posao
    const after = await repo.findById(assignmentId);
    expect(after?.state).toEqual({ pain: 'flag' });
    expect(after?.stateRevision).toBe(before.stateRevision + 1);

    // ko pročita ponovo, prolazi
    const retried = await repo.saveState(
      assignmentId,
      { decisions: 'x' },
      2,
      after?.stateRevision ?? 0,
    );
    expect(retried).toBe(before.stateRevision + 2);
  });

  it('rejects an assignment of an unpublished template version', async () => {
    await expect(
      handle.db.insert(s.programAssignments).values({
        athleteId,
        templateId: 'hybrid_return_foundation_v1',
        templateVersion: '9.9.9',
        startDate: '2026-09-14',
        status: 'COMPLETED',
        parameterValues: {
          e1rm: {},
          flags: { mobility: [], restrictions: [], clinicianClearance: [] },
          skillLevels: {},
          trainingStatus: 'CONSISTENT',
        },
        dayMapping: {},
      }),
      'program_assignments_template_fk',
    );
  });

  it('logs a workout with three sets and reads them back as exercise history', async () => {
    const [w] = await handle.db
      .insert(s.workouts)
      .values({
        athleteId,
        assignmentId,
        sessionId: 'A',
        blockId: 'block_1',
        weekIndex: 1,
        phase: 'CALIBRATION',
        plannedOn: '2026-09-14',
        startedAt: new Date('2026-09-14T18:00:00+02:00'),
        finishedAt: new Date('2026-09-14T19:10:00+02:00'),
        status: 'COMPLETED',
        checkIn: { sleep: 4, energy: 4, soreness: 2, stress: 2, motivation: 5, pain: false },
      })
      .returning({ id: s.workouts.id });
    if (!w) throw new Error('insert failed');
    await handle.db.insert(s.exerciseSets).values(
      [1, 2, 3].map((setIndex) => ({
        workoutId: w.id,
        sectionIndex: 1,
        slotIndex: 0,
        setIndex,
        sectionType: 'MAIN_STRENGTH',
        exerciseId: 'back_squat',
        plannedReps: 6,
        plannedKg: 67.5,
        actualReps: 6,
        actualKg: 67.5,
        rpe: setIndex === 3 ? 5.5 : 5,
        completed: true,
        loggedAt: new Date(),
      })),
    );
    const history = await handle.db
      .select({
        setIndex: s.exerciseSets.setIndex,
        kg: s.exerciseSets.actualKg,
        rpe: s.exerciseSets.rpe,
        finishedAt: s.workouts.finishedAt,
      })
      .from(s.exerciseSets)
      .innerJoin(s.workouts, eq(s.exerciseSets.workoutId, s.workouts.id))
      .where(and(eq(s.workouts.athleteId, athleteId), eq(s.exerciseSets.exerciseId, 'back_squat')))
      .orderBy(desc(s.workouts.finishedAt), s.exerciseSets.setIndex);
    expect(history).toHaveLength(3);
    expect(history[0]?.kg).toBe(67.5);
    expect(history[2]?.rpe).toBe(5.5);
  });

  it('rejects RPE that is not a 0.5 step and a duplicate set position', async () => {
    const [w] = await handle.db
      .select({ id: s.workouts.id })
      .from(s.workouts)
      .where(eq(s.workouts.athleteId, athleteId));
    if (!w) throw new Error('no workout');
    const base = {
      workoutId: w.id,
      sectionIndex: 1,
      slotIndex: 0,
      sectionType: 'MAIN_STRENGTH',
      exerciseId: 'back_squat',
    };
    await violates(
      handle.db.insert(s.exerciseSets).values({ ...base, setIndex: 4, rpe: 6.3 }),
      'exercise_sets_rpe_check',
    );
    await violates(
      handle.db.insert(s.exerciseSets).values({ ...base, setIndex: 1 }),
      'exercise_sets_position_idx',
    );
  });

  it('rejects a workout that finishes before it starts', async () => {
    await expect(
      handle.db.insert(s.workouts).values({
        athleteId,
        assignmentId,
        sessionId: 'Z',
        blockId: 'block_1',
        weekIndex: 1,
        phase: 'CALIBRATION',
        plannedOn: '2026-09-15',
        startedAt: new Date('2026-09-15T18:00:00Z'),
        finishedAt: new Date('2026-09-15T17:00:00Z'),
      }),
      'workouts_finished_after_started_check',
    );
  });

  it('stores cardio and body logs with their constraints', async () => {
    await handle.db.insert(s.cardioLogs).values({
      athleteId,
      exerciseId: 'bike',
      performedOn: '2026-09-15',
      minutes: 30,
      avgHr: 118,
      rpe: 3,
    });
    await violates(
      handle.db
        .insert(s.cardioLogs)
        .values({ athleteId, exerciseId: 'bike', performedOn: '2026-09-15', minutes: 0 }),
      'cardio_logs_minutes_check',
    );
    await handle.db
      .insert(s.bodyLogs)
      .values({ athleteId, measuredOn: '2026-09-14', weightKg: 100.4 });
    await violates(
      handle.db.insert(s.bodyLogs).values({ athleteId, measuredOn: '2026-09-15' }),
      'body_logs_one_measurement_check',
    );
    await violates(
      handle.db.insert(s.bodyLogs).values({ athleteId, measuredOn: '2026-09-14', waistCm: 96 }),
      'body_logs_athlete_date_idx',
    );
  });

  it('refuses to delete a seeded exercise that history references', async () => {
    const { seed } = checkSeed(readSeedDir(seedDir));
    if (!seed) throw new Error('seed invalid');
    const withoutSquat = {
      ...seed,
      exercises: seed.exercises.filter((e) => e.id !== 'back_squat'),
    };
    await expect(loadSeed(handle.db, withoutSquat)).rejects.toThrow(/back_squat/);
  });
});

describe('exercise repo (Drizzle) against the seeded database', () => {
  it('lists with filters and finds by id, same results as the in-memory repo', async () => {
    const repo = drizzleExerciseRepo(handle.db);
    const { seed } = checkSeed(readSeedDir(seedDir));
    if (!seed) throw new Error('seed invalid');
    const squats = await repo.list({ pattern: 'SQUAT', drill: false });
    expect(squats.map((e) => e.id)).toEqual(
      seed.exercises
        .filter((e) => e.pattern === 'SQUAT' && !e.drill)
        .map((e) => e.id)
        .sort(),
    );
    const gated = await repo.list({ aclClassification: 'GATED' });
    expect(gated.map((e) => e.id).sort()).toEqual([
      'box_jump',
      'broad_jump',
      'pogo_hop',
      'sled_push',
      'sprint',
    ]);
    expect((await repo.findById('back_squat'))?.nameSr).toBe('Zadnji čučanj');
    expect(await repo.findById('nope')).toBeUndefined();
    expect((await repo.list({})).length).toBe(seed.exercises.length);
  });
});
