import { Assessment, ParameterValues } from '@complete-athlete/domain';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { ErrorResponse } from '../../lib/errors.js';
import type { AssessmentService } from './service.js';

const AssessmentResponse = z.object({
  id: z.uuid(),
  athleteId: z.uuid(),
  assessedOn: z.iso.date(),
  derived: ParameterValues,
  /** Only on create: movement tests that ended in PAIN (go to the pain flow) and the reasons behind headline values. */
  painFindings: z.array(z.string()).optional(),
  reasons: z.array(z.string()).optional(),
  createdAt: z.iso.datetime(),
});

const Params = z.object({ id: z.uuid() });

export async function assessmentRoutes(
  app: FastifyInstance,
  service: AssessmentService,
): Promise<void> {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.post(
    '/athletes/:id/assessments',
    {
      schema: {
        tags: ['assessments'],
        summary: 'Save an assessment (document 05) and derive the plan parameters (§4)',
        params: Params,
        body: Assessment,
        response: {
          201: AssessmentResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
        },
      },
    },
    async (request, reply) => {
      const { row, derived } = await service.create(
        request.user.id,
        request.params.id,
        request.body,
      );
      return reply.code(201).send({
        id: row.id,
        athleteId: row.athleteId,
        assessedOn: row.assessedOn,
        derived: derived.parameterValues,
        painFindings: derived.painFindings,
        reasons: derived.reasons,
        createdAt: row.createdAt.toISOString(),
      });
    },
  );

  typed.get(
    '/athletes/:id/assessments/latest',
    {
      schema: {
        tags: ['assessments'],
        summary: 'The most recent assessment and its derived parameters',
        params: Params,
        response: {
          200: AssessmentResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
        },
      },
    },
    async (request) => {
      const row = await service.latest(request.user.id, request.params.id);
      return {
        id: row.id,
        athleteId: row.athleteId,
        assessedOn: row.assessedOn,
        derived: ParameterValues.parse(row.derived ?? {}),
        createdAt: row.createdAt.toISOString(),
      };
    },
  );
}
