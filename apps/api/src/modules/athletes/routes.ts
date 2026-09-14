import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { ErrorResponse } from '../../lib/errors.js';
import type { AthleteService } from './service.js';

export const AthleteResponse = z.object({
  id: z.uuid(),
  displayName: z.string(),
  sex: z.string().nullable(),
  birthDate: z.string().nullable(),
  heightCm: z.number().int().nullable(),
  timezone: z.string(),
  trainingStatus: z.string().nullable(),
  createdAt: z.iso.datetime(),
});

/** Read-only for now; POST /athletes and the assessment/assignment flow arrive with COM-34. */
export async function athleteRoutes(app: FastifyInstance, service: AthleteService): Promise<void> {
  app.withTypeProvider<ZodTypeProvider>().get(
    '/athletes/:id',
    {
      schema: {
        tags: ['athletes'],
        summary: 'One athlete owned by the signed-in user',
        params: z.object({ id: z.uuid() }),
        response: {
          200: AthleteResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
        },
      },
    },
    async (request) => {
      const { userId: _owner, ...athlete } = await service.get(request.user.id, request.params.id);
      return { ...athlete, createdAt: athlete.createdAt.toISOString() };
    },
  );
}
