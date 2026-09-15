import { ParameterValues, SnakeId } from '@complete-athlete/domain';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { ErrorResponse } from '../../lib/errors.js';
import type { AssignmentRow } from './repo.js';
import type { AssignmentService } from './service.js';

const Weekday = z.enum(['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN']);

export const AssignmentResponse = z.object({
  id: z.uuid(),
  athleteId: z.uuid(),
  templateId: SnakeId,
  templateVersion: z.string(),
  startDate: z.iso.date(),
  currentWeekIndex: z.number().int(),
  status: z.enum(['ACTIVE', 'PAUSED', 'COMPLETED']),
  parameterValues: ParameterValues,
  dayMapping: z.record(z.string(), Weekday),
  stateVersion: z.number().int(),
  createdAt: z.iso.datetime(),
});

const CreateAssignmentBody = z.object({
  templateId: SnakeId,
  /** Defaults to the latest published version. */
  templateVersion: z
    .string()
    .regex(/^\d+\.\d+\.\d+$/)
    .optional(),
  /** Day 1 of the plan; weeks run from this date in 7-day steps. Monday recommended. */
  startDate: z.iso.date(),
  dayMapping: z.record(z.string(), Weekday).optional(),
});

const Params = z.object({ id: z.uuid() });

export const toAssignmentResponse = (a: AssignmentRow) => ({
  id: a.id,
  athleteId: a.athleteId,
  templateId: a.templateId,
  templateVersion: a.templateVersion,
  startDate: a.startDate,
  currentWeekIndex: a.currentWeekIndex,
  status: a.status as 'ACTIVE' | 'PAUSED' | 'COMPLETED',
  parameterValues: ParameterValues.parse(a.parameterValues),
  dayMapping: z.record(z.string(), Weekday).parse(a.dayMapping),
  stateVersion: a.stateVersion,
  createdAt: a.createdAt.toISOString(),
});

export async function assignmentRoutes(
  app: FastifyInstance,
  service: AssignmentService,
): Promise<void> {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.post(
    '/athletes/:id/assignments',
    {
      schema: {
        tags: ['assignments'],
        summary: 'Assign a program template to the athlete using the latest assessment',
        params: Params,
        body: CreateAssignmentBody,
        response: {
          201: AssignmentResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          409: ErrorResponse,
        },
      },
    },
    async (request, reply) =>
      reply
        .code(201)
        .send(
          toAssignmentResponse(
            await service.create(request.user.id, request.params.id, request.body),
          ),
        ),
  );

  typed.post(
    '/athletes/:id/assignments/active/reparameterize',
    {
      schema: {
        tags: ['assignments'],
        summary:
          'Take the latest assessment’s parameters into the active assignment (needs confirm)',
        params: Params,
        body: z.object({ confirm: z.boolean().default(false) }),
        response: {
          200: z.object({
            applied: z.boolean(),
            assessedOn: z.iso.date(),
            changes: z.array(
              z.object({
                field: z.string(),
                from: z.string().nullable(),
                to: z.string().nullable(),
              }),
            ),
          }),
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          409: ErrorResponse,
        },
      },
    },
    async (request) =>
      service.reparameterize(request.user.id, request.params.id, request.body.confirm),
  );

  typed.get(
    '/athletes/:id/assignments/active',
    {
      schema: {
        tags: ['assignments'],
        summary: 'The athlete’s ACTIVE assignment',
        params: Params,
        response: {
          200: AssignmentResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
        },
      },
    },
    async (request) =>
      toAssignmentResponse(await service.active(request.user.id, request.params.id)),
  );
}
