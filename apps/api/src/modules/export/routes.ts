import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { ErrorResponse } from '../../lib/errors.js';
import type { ExportService } from './service.js';

const Rows = z.array(z.record(z.string(), z.unknown()));

export async function exportRoutes(app: FastifyInstance, service: ExportService): Promise<void> {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    '/athletes/:id/export',
    {
      schema: {
        tags: ['athletes'],
        summary:
          'Everything the athlete owns as one JSON document: profile, assessments, plans, sessions, sets, cardio, pain, body',
        params: z.object({ id: z.uuid() }),
        response: {
          200: z.object({
            format: z.literal('complete-athlete-export'),
            version: z.literal(1),
            exportedAt: z.iso.datetime(),
            athlete: z.record(z.string(), z.unknown()).optional(),
            assessments: Rows,
            assignments: Rows,
            workouts: Rows,
            sets: Rows,
            cardio: Rows,
            pain: Rows,
            body: Rows,
          }),
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
        },
      },
    },
    async (request, reply) => {
      const document = await service.everything(request.user.id, request.params.id);
      // A file to keep, not a payload to render: the browser and the app both save it.
      reply.header(
        'content-disposition',
        `attachment; filename="complete-athlete-${request.params.id}.json"`,
      );
      return document;
    },
  );
}
