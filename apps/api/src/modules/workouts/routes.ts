import { ResolvedSession } from '@complete-athlete/domain';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { ErrorResponse } from '../../lib/errors.js';
import type { WorkoutService } from './service.js';

const Weekday = z.enum(['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN']);

export const TodayResponse = z.object({
  date: z.iso.date(),
  week: z.object({
    index: z.number().int(),
    blockId: z.string(),
    weekInBlock: z.number().int(),
    kind: z.enum(['TRAINING', 'ASSESSMENT', 'COMPLETED']),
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
});

export async function workoutRoutes(app: FastifyInstance, service: WorkoutService): Promise<void> {
  app.withTypeProvider<ZodTypeProvider>().get(
    '/athletes/:id/workouts/today',
    {
      schema: {
        tags: ['workouts'],
        summary:
          'Today’s session resolved for the athlete; creates the planned workout once per date',
        params: z.object({ id: z.uuid() }),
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
      return {
        ...r,
        workout: r.workout
          ? {
              id: r.workout.id,
              status: r.workout.status,
              sessionId: r.workout.sessionId,
              plannedOn: r.workout.plannedOn,
              startedAt: r.workout.startedAt?.toISOString() ?? null,
              finishedAt: r.workout.finishedAt?.toISOString() ?? null,
            }
          : null,
      };
    },
  );
}
