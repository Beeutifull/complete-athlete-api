import { CheckIn, ResolvedSession, Rpe, SnakeId } from '@complete-athlete/domain';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { ErrorResponse } from '../../lib/errors.js';
import type { SetRow } from './repo.js';
import type { HistoryResult, WorkoutService } from './service.js';

const Weekday = z.enum(['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN']);

const WorkoutSummary = z.object({
  id: z.uuid(),
  status: z.string(),
  sessionId: z.string(),
  plannedOn: z.iso.date(),
  startedAt: z.iso.datetime().nullable(),
  finishedAt: z.iso.datetime().nullable(),
});

const SetResponse = z.object({
  id: z.uuid(),
  sectionIndex: z.number().int(),
  slotIndex: z.number().int(),
  setIndex: z.number().int(),
  sectionType: z.string(),
  exerciseId: SnakeId,
  plannedExerciseId: SnakeId.nullable(),
  variant: z.string().nullable(),
  plannedReps: z.number().int().nullable(),
  plannedKg: z.number().nullable(),
  plannedSeconds: z.number().int().nullable(),
  plannedMeters: z.number().int().nullable(),
  plannedRpeMax: z.number().nullable(),
  actualReps: z.number().int().nullable(),
  actualKg: z.number().nullable(),
  actualSeconds: z.number().int().nullable(),
  actualMeters: z.number().int().nullable(),
  rpe: z.number().nullable(),
  completed: z.boolean(),
  strict: z.boolean().nullable(),
  note: z.string().nullable(),
  loggedAt: z.iso.datetime().nullable(),
});

const DecisionResponse = z.object({
  exerciseId: SnakeId,
  sectionType: z.string(),
  action: z.enum([
    'INCREASE',
    'HOLD',
    'DECREASE',
    'CALIBRATE',
    'DELOAD',
    'PAIN_FLOW',
    'DEFER',
    'PROGRESS_LEVEL',
    'REGRESS_LEVEL',
  ]),
  nextKg: z.number().optional(),
  targetReps: z.array(z.number().int()).optional(),
  /** Rule C: seconds or metres to aim for next time (document 06 §6). */
  targetDuration: z.number().optional(),
  /** Rule E: ladder and level for the next session (document 06 §8). */
  skillId: SnakeId.optional(),
  nextSkillLevel: z.number().int().optional(),
  reason: z.string(),
  readinessOverrode: z.enum(['INCREASE', 'DECREASE']).optional(),
  avgRpe: z.number().optional(),
  volumeFactorToday: z.number().optional(),
});

const PainLadderResponse = z.object({
  action: z.enum([
    'CONTINUE',
    'REDUCE',
    'SUBSTITUTE',
    'STOP_JOINT',
    'STOP_EXERCISE',
    'REDUCE_VOLUME',
  ]),
  step: z.number().int().min(0).max(3),
  nextKg: z.number().optional(),
  shortenRom: z.boolean().optional(),
  rpeDelta: z.number().optional(),
  volumeFactorToday: z.number().optional(),
  dropLastWorkingSet: z.boolean().optional(),
  askRedFlags: z.boolean().optional(),
  raisesFlag: z.boolean(),
  message: z.string(),
});

const DeloadResponse = z.object({
  level: z.number().int(),
  status: z.enum(['PROPOSED', 'ACTIVE', 'DONE']),
  proposedOn: z.iso.date(),
  startedOn: z.iso.date().optional(),
  deferredTo: z.iso.date().optional(),
  signals: z.array(z.string()),
  reason: z.string(),
});

const PainQuestionResponse = z.object({
  joint: z.string(),
  kind: z.enum(['FOLLOW_UP', 'REVIEW']),
  question: z.string(),
  options: z.array(z.object({ id: z.string(), label: z.string() })),
  since: z.iso.date(),
});

export const TodayResponse = z.object({
  date: z.iso.date(),
  week: z.object({
    index: z.number().int(),
    blockId: z.string(),
    weekInBlock: z.number().int(),
    kind: z.enum(['TRAINING', 'ASSESSMENT', 'COMPLETED']),
    /** Nedelja po kalendaru od početka programa; razlikuje se od `index` posle produžetka faze. */
    calendar: z.number().int(),
    /** Ova nedelja ponavlja prethodnu plansku nedelju jer provera faze nije prošla (dokument 08 §3). */
    repeated: z.boolean(),
  }),
  schedule: z
    .object({
      next: z.string().nullable(),
      planned: z.array(z.object({ sessionId: z.string(), day: Weekday })),
      carryOver: z.array(z.string()),
      dropped: z.array(z.string()),
    })
    .nullable(),
  workout: z
    .object({
      id: z.uuid(),
      status: z.string(),
      sessionId: z.string(),
      plannedOn: z.iso.date(),
      startedAt: z.iso.datetime().nullable(),
      finishedAt: z.iso.datetime().nullable(),
    })
    .nullable(),
  /** The resolved session (document 15 §6); null on rest, assessment and completed weeks. */
  session: ResolvedSession.nullable(),
  plannedSets: z.number().int(),
  /** Nedeljna Zone 2 odluka iza minuta ove nedelje (dokument 06 §7); null dok je pravilo nije donelo. */
  aerobic: z
    .object({
      minutes: z.record(z.string(), z.number().int()),
      action: z.string(),
      reason: z.string(),
    })
    .nullable(),
  /** Pitanja na koja atleta danas duguje odgovor (dokument 09 §3.1, §4.4). */
  painQuestions: z.array(PainQuestionResponse),
  /** Današnje čitanje umora i predlog lake nedelje, ako ga ima (dokument 13 §3, §4). */
  fatigue: z
    .object({
      score: z.number().int(),
      level: z.number().int(),
      signals: z.array(z.string()),
      message: z.string(),
      deload: DeloadResponse.nullable(),
    })
    .nullable(),
  /** Svaki gate sa tim da li stoji otvoren i šta još nedostaje (dokument 08 §4). */
  gates: z.array(z.object({ id: SnakeId, open: z.boolean(), reason: z.string() })),
  /** Šta treba obaviti van sale, npr. zakazati procenu koju gate čeka (dokument 08 §4.3). */
  reminders: z.array(z.object({ gateId: SnakeId, messageId: SnakeId, text: z.string() })),
  /** Zašto danas nema treninga, kad je to slučaj: odrađen plan je rezultat, ne prazan ekran. */
  notice: z
    .object({
      code: z.literal('PLAN_FINISHED'),
      message: z.string(),
      weeksDone: z.number().int(),
      startedOn: z.iso.date(),
    })
    .nullable(),
  /** Poslednja odluka o prelasku faze, kad je plan stigao do granice (dokument 08 §3). */
  phase: z
    .object({
      lastTransition: z.string().nullable(),
      attempting: z.string().nullable(),
      extensions: z.number().int(),
      reason: z.string(),
    })
    .nullable(),
});

const WorkoutParams = z.object({ id: z.uuid() });

const PainFlagResponse = z.object({
  joint: z.string(),
  count: z.number().int(),
  status: z.enum(['PENDING', 'ACTIVE', 'REVIEW', 'CLEARED']),
  class: z.enum(['NORMALAN_NAPOR', 'DOMS', 'NELAGODNOST', 'BOL_U_ZGLOBU', 'OSTAR_ILI_NEOBICAN']),
  setAt: z.iso.date(),
  lastReportAt: z.iso.date(),
  exerciseIds: z.array(SnakeId),
  severity: z.number().int(),
});

export async function workoutRoutes(app: FastifyInstance, service: WorkoutService): Promise<void> {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    '/athletes/:id/workouts/today',
    {
      schema: {
        tags: ['workouts'],
        summary:
          'Today’s session resolved for the athlete; creates the planned workout once per date',
        params: WorkoutParams,
        querystring: z.object({ date: z.iso.date().optional() }),
        response: {
          200: TodayResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          409: ErrorResponse,
        },
      },
    },
    async (request) => {
      const r = await service.today(request.user.id, request.params.id, request.query.date);
      return { ...r, workout: r.workout ? toWorkout(r.workout) : null };
    },
  );

  typed.get(
    '/workouts/:id',
    {
      schema: {
        tags: ['workouts'],
        summary: 'One session as it was trained: sets, aerobic block and the decisions it produced',
        params: WorkoutParams,
        response: {
          200: z.object({
            workout: WorkoutSummary.extend({
              blockId: z.string(),
              weekIndex: z.number().int(),
              phase: z.string(),
              checkIn: CheckIn.nullable(),
            }),
            sets: z.array(SetResponse),
            cardio: z.array(
              z.object({
                minutes: z.number().int(),
                rpe: z.number().nullable(),
                /** Porast pulsa druge polovine u odnosu na prvu, u procentima (dokument 05 §3.6). */
                driftPct: z.number().nullable(),
              }),
            ),
            /** Šta je engine odlučio za svaku vežbu kad je sesija završena (dokument 06 §3). */
            decisions: z.array(DecisionResponse),
          }),
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
        },
      },
    },
    async (request) => {
      const detail = await service.workout(request.user.id, request.params.id);
      return {
        ...detail,
        workout: {
          ...toWorkout(detail.workout),
          blockId: detail.workout.blockId,
          weekIndex: detail.workout.weekIndex,
          phase: detail.workout.phase,
          checkIn: detail.workout.checkIn,
        },
        sets: detail.sets.map(toSet),
      };
    },
  );

  typed.get(
    '/athletes/:id/workouts',
    {
      schema: {
        tags: ['workouts'],
        summary: 'The athlete’s training log, newest first, with a summary per session',
        params: WorkoutParams,
        querystring: z.object({
          from: z.iso.date().optional(),
          to: z.iso.date().optional(),
          limit: z.coerce.number().int().min(1).max(100).optional(),
          /** Vrednost `nextCursor` iz prethodne strane; pozicija, ne broj strane. */
          cursor: z.string().max(200).optional(),
        }),
        response: {
          200: z.object({
            items: z.array(
              WorkoutSummary.extend({
                blockId: z.string(),
                weekIndex: z.number().int(),
                phase: z.string(),
                /** Serije koje je atleta zaista upisao, ne one koje je plan napravio. */
                loggedSets: z.number().int(),
                /** Kilogrami × ponavljanja preko upisanih serija; null kad nijedna nije nosila težinu. */
                tonnageKg: z.number().nullable(),
                cardioMinutes: z.number().int(),
              }),
            ),
            nextCursor: z.string().nullable(),
          }),
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
        },
      },
    },
    async (request) => {
      const page = await service.sessions(request.user.id, request.params.id, request.query);
      return {
        ...page,
        items: page.items.map((row) => ({
          ...toWorkout(row),
          blockId: row.blockId,
          weekIndex: row.weekIndex,
          phase: row.phase,
          loggedSets: row.loggedSets,
          tonnageKg: row.tonnageKg,
          cardioMinutes: row.cardioMinutes,
        })),
      };
    },
  );

  typed.post(
    '/workouts/:id/start',
    {
      schema: {
        tags: ['workouts'],
        summary:
          'Start the session; the optional check-in decides today’s readiness (document 05 §6)',
        params: WorkoutParams,
        body: z.object({ checkIn: CheckIn.optional() }),
        response: {
          200: z.object({
            workout: WorkoutSummary,
            readiness: z
              .object({
                score: z.number().int(),
                signal: z.enum(['NORMAL', 'NO_INCREASE', 'REDUCED']),
                pain: z.boolean(),
                volumeFactor: z.number(),
                rpeDelta: z.number(),
                swapSuggested: z.boolean(),
                reason: z.string(),
              })
              .optional(),
            sets: z.array(SetResponse),
          }),
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          409: ErrorResponse,
        },
      },
    },
    async (request) => {
      const r = await service.start(request.user.id, request.params.id, request.body.checkIn);
      return { workout: toWorkout(r.workout), readiness: r.readiness, sets: r.sets.map(toSet) };
    },
  );

  typed.put(
    '/workouts/:id/sets/:setId',
    {
      schema: {
        tags: ['workouts'],
        summary: 'Log one set; idempotent, so an offline retry is safe',
        params: WorkoutParams.extend({ setId: z.uuid() }),
        body: z.object({
          actualReps: z.number().int().min(0).max(200).nullable().optional(),
          actualKg: z.number().min(0).max(700).nullable().optional(),
          actualSeconds: z.number().int().min(0).max(36_000).nullable().optional(),
          actualMeters: z.number().int().min(0).max(100_000).nullable().optional(),
          rpe: Rpe.nullable().optional(),
          completed: z.boolean().optional(),
          /** Skill test set: false when the reps broke the strict standard (document 11 §8.4). */
          strict: z.boolean().nullable().optional(),
          note: z.string().max(500).nullable().optional(),
          /** Substitution (document 09): the slot keeps its planned exercise for history. */
          exerciseId: SnakeId.optional(),
        }),
        response: {
          200: SetResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          409: ErrorResponse,
        },
      },
    },
    async (request) =>
      toSet(
        await service.logSet(
          request.user.id,
          request.params.id,
          request.params.setId,
          request.body,
        ),
      ),
  );

  typed.post(
    '/workouts/:id/abandon',
    {
      schema: {
        tags: ['workouts'],
        summary: 'Stop a started session; logged sets stay, the engine decides nothing',
        params: WorkoutParams,
        response: {
          200: z.object({ workout: WorkoutSummary }),
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          409: ErrorResponse,
        },
      },
    },
    async (request) => ({
      workout: toWorkout(await service.abandon(request.user.id, request.params.id)),
    }),
  );

  typed.post(
    '/workouts/:id/cardio',
    {
      schema: {
        tags: ['workouts'],
        summary: 'Log the aerobic block of the session (minutes, heart rate, drift inputs)',
        params: WorkoutParams,
        body: z.object({
          exerciseId: SnakeId,
          minutes: z.number().int().min(1).max(600),
          slotIndex: z.number().int().min(0).optional(),
          avgHr: z.number().int().min(30).max(230).optional(),
          maxHr: z.number().int().min(30).max(230).optional(),
          /** Minutes inside the Zone 2 window, when the wearable reports them (document 06 §7). */
          minutesInZone: z.number().int().min(0).max(600).optional(),
          hrFirstHalf: z.number().int().min(30).max(230).optional(),
          hrSecondHalf: z.number().int().min(30).max(230).optional(),
          distanceM: z.number().int().min(0).optional(),
          avgWatts: z.number().int().min(0).max(2000).optional(),
          rpe: z.number().min(0).max(10).optional(),
          note: z.string().max(500).optional(),
        }),
        response: {
          201: z.object({ id: z.uuid() }),
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
        },
      },
    },
    async (request, reply) =>
      reply
        .code(201)
        .send(await service.logCardio(request.user.id, request.params.id, request.body)),
  );

  typed.post(
    '/workouts/:id/pain',
    {
      schema: {
        tags: ['workouts'],
        summary: 'Report pain during the session (document 09 §2); the exercise stops progressing',
        params: WorkoutParams,
        body: z.object({
          joint: z.string().min(1).max(40),
          class: z.enum([
            'NORMALAN_NAPOR',
            'DOMS',
            'NELAGODNOST',
            'BOL_U_ZGLOBU',
            'OSTAR_ILI_NEOBICAN',
          ]),
          severity: z.number().int().min(0).max(10),
          exerciseId: SnakeId.optional(),
          exerciseSetId: z.uuid().optional(),
          /**
           * Id koji klijent sam dodeljuje prijavi. Ponovljena prijava sa istim id-jem je ista
           * prijava: ne pomera lestvicu i ne diže brojač oznake (COM-55).
           */
          reportId: z.uuid().optional(),
          note: z.string().max(500).optional(),
        }),
        response: {
          201: z.object({
            id: z.uuid(),
            flag: PainFlagResponse.optional(),
            /** Šta se radi sa ostatkom današnje sesije za taj zglob (dokument 09 §3). */
            ladder: PainLadderResponse,
            /** Drugi korak lestvice: vežba koja menja onu koja je zabolela (dokument 09 §7). */
            substitute: z.object({ exerciseId: SnakeId, nameSr: z.string() }).nullable().optional(),
            /** Knee reports come back with the five questions that decide a red flag (document 09 §5). */
            redFlagQuestions: z.array(z.object({ id: z.string(), text: z.string() })).optional(),
          }),
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
        },
      },
    },
    async (request, reply) =>
      reply
        .code(201)
        .send(await service.reportPain(request.user.id, request.params.id, request.body)),
  );

  typed.post(
    '/workouts/:id/red-flags',
    {
      schema: {
        tags: ['workouts'],
        summary:
          'Answers to the knee red-flag questions; any yes stops lower-body work (document 09 §5)',
        params: WorkoutParams,
        body: z.object({
          joint: z.string().min(1).max(40),
          /** Ids of the questions answered yes; an empty list means no red flag. */
          answers: z.array(z.string().min(1).max(40)).max(10),
        }),
        response: {
          200: z.object({
            raised: z.boolean(),
            flag: z
              .object({
                joint: z.string(),
                answers: z.array(z.string()),
                setAt: z.iso.date(),
                status: z.enum(['ACTIVE', 'CLEARED']),
              })
              .optional(),
            message: z.string(),
          }),
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
        },
      },
    },
    async (request) =>
      service.answerRedFlags(
        request.user.id,
        request.params.id,
        request.body.joint,
        request.body.answers,
      ),
  );

  typed.post(
    '/athletes/:athleteId/deload',
    {
      schema: {
        tags: ['workouts'],
        summary: 'Accept, defer or end a proposed deload week (document 13 §4)',
        params: z.object({ athleteId: z.uuid() }),
        body: z.object({ action: z.enum(['ACCEPT', 'DEFER', 'END']) }),
        response: {
          200: z.object({ deload: DeloadResponse.nullable(), message: z.string() }),
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
        },
      },
    },
    async (request) =>
      service.answerDeload(request.user.id, request.params.athleteId, request.body.action),
  );

  typed.post(
    '/athletes/:athleteId/pain/:joint/answer',
    {
      schema: {
        tags: ['workouts'],
        summary:
          'Answer the 24–48 h question or the seven-day review for a joint (document 09 §3.1, §4.4)',
        params: z.object({ athleteId: z.uuid(), joint: z.string().min(1).max(40) }),
        /** Dan plana za koji se odgovara; podrazumevano danas u zoni atlete. */
        querystring: z.object({ date: z.iso.date().optional() }),
        body: z.object({
          /** FOLLOW_UP: GONE | BETTER | SAME | WORSE. REVIEW: YES | NO. */
          answer: z.enum(['GONE', 'BETTER', 'SAME', 'WORSE', 'YES', 'NO']),
        }),
        response: {
          200: z.object({
            flag: PainFlagResponse,
            /** Kako se original vraća kad je zglob miran (dokument 09 §10). */
            returnPlan: z
              .object({
                loadFactor: z.number(),
                ramp: z.boolean(),
                rpeDelta: z.number(),
                askAboutPainAfterEverySet: z.boolean(),
                message: z.string(),
              })
              .nullable(),
            /** Vežbe koje se vraćaju sa plafonom težine, i one za koje engine nema zapisanu težinu. */
            returning: z.array(SnakeId),
            withoutCeiling: z.array(SnakeId),
            /** Treća pojava na istom zglobu vodi na pregled, ne na još jednu nedelju zamena. */
            professional: z.boolean(),
            message: z.string(),
          }),
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          /** Za taj zglob trenutno ne stoji nijedno pitanje. */
          409: ErrorResponse,
        },
      },
    },
    async (request) =>
      service.answerPainQuestion(
        request.user.id,
        request.params.athleteId,
        request.params.joint,
        request.body.answer,
        request.query.date,
      ),
  );

  typed.post(
    '/workouts/:id/finish',
    {
      schema: {
        tags: ['workouts'],
        summary:
          'Finish the session; the engine decides the next prescription per exercise (document 06)',
        params: WorkoutParams,
        body: z.object({ note: z.string().max(1000).optional() }),
        response: {
          200: z.object({
            workout: WorkoutSummary,
            decisions: z.array(DecisionResponse),
            alreadyFinished: z.boolean(),
          }),
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
        },
      },
    },
    async (request) => {
      const r = await service.finish(request.user.id, request.params.id, request.body.note);
      return {
        workout: toWorkout(r.workout),
        decisions: r.decisions,
        alreadyFinished: r.alreadyFinished,
      };
    },
  );

  typed.get(
    '/athletes/:id/exercises/:exerciseId/history',
    {
      schema: {
        tags: ['workouts'],
        summary: 'What the athlete did last time for this exercise, with the e1RM trend (spec §27)',
        params: z.object({ id: z.uuid(), exerciseId: SnakeId }),
        querystring: z.object({ limit: z.coerce.number().int().min(1).max(50).default(10) }),
        response: {
          200: HistoryResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
        },
      },
    },
    async (request): Promise<HistoryResult> =>
      service.history(
        request.user.id,
        request.params.id,
        request.params.exerciseId,
        request.query.limit,
      ),
  );
}

const HistorySet = z.object({
  setIndex: z.number().int(),
  reps: z.number().int().nullable(),
  kg: z.number().nullable(),
  rpe: z.number().nullable(),
  completed: z.boolean(),
  e1rm: z.number().nullable(),
});

const HistoryResponse = z.object({
  exerciseId: SnakeId,
  sessions: z.array(
    z.object({
      date: z.iso.date(),
      workoutId: z.uuid(),
      e1rm: z.number().nullable(),
      sets: z.array(HistorySet),
    }),
  ),
  e1rmTrend: z.array(z.object({ date: z.iso.date(), e1rm: z.number() })),
  best: HistorySet.nullable(),
});

const toWorkout = (w: {
  id: string;
  status: string;
  sessionId: string;
  plannedOn: string;
  startedAt: Date | null;
  finishedAt: Date | null;
}) => ({
  id: w.id,
  status: w.status,
  sessionId: w.sessionId,
  plannedOn: w.plannedOn,
  startedAt: w.startedAt?.toISOString() ?? null,
  finishedAt: w.finishedAt?.toISOString() ?? null,
});

const toSet = (s: SetRow) => ({ ...s, loggedAt: s.loggedAt?.toISOString() ?? null });
