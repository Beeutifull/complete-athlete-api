import { ProgramTemplate, SnakeId } from '@complete-athlete/domain';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { ErrorResponse } from '../../lib/errors.js';
import type { ProgramService } from './service.js';

const ProgramSummaryResponse = z.object({
  id: SnakeId,
  version: z.string(),
  formatVersion: z.string(),
  name: z.string(),
  description: z.string().optional(),
  tags: z.array(z.string()),
  /** Ukupno nedelja kroz sve blokove. */
  weeks: z.number().int(),
  blocks: z.array(
    z.object({
      id: SnakeId,
      name: z.string(),
      weeks: z.number().int(),
      type: z.string(),
    }),
  ),
  requiredEquipment: z.array(z.string()),
  targetStatuses: z.array(z.string()),
  publishedAt: z.iso.datetime(),
});

export async function programRoutes(app: FastifyInstance, service: ProgramService): Promise<void> {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    '/programs',
    {
      schema: {
        tags: ['programs'],
        summary: 'Published program templates, newest version of each (document 15 §2)',
        response: {
          200: z.object({ programs: z.array(ProgramSummaryResponse) }),
          401: ErrorResponse,
        },
      },
    },
    async () => ({ programs: await service.list() }),
  );

  typed.get(
    '/programs/:id',
    {
      schema: {
        tags: ['programs'],
        summary: 'One template; `full` adds the sessions, which are tens of kilobytes',
        params: z.object({ id: SnakeId }),
        querystring: z.object({
          version: z.string().optional(),
          full: z.stringbool().optional(),
        }),
        response: {
          200: ProgramSummaryResponse.extend({ body: ProgramTemplate.optional() }),
          400: ErrorResponse,
          401: ErrorResponse,
          404: ErrorResponse,
        },
      },
    },
    async (request) =>
      service.get(request.params.id, {
        ...(request.query.version !== undefined ? { version: request.query.version } : {}),
        ...(request.query.full !== undefined ? { full: request.query.full } : {}),
      }),
  );
}
