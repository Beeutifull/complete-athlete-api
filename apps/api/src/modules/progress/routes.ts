import { SnakeId } from '@complete-athlete/domain';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { ErrorResponse } from '../../lib/errors.js';
import type { ProgressService } from './service.js';

const ProgressResponse = z.object({
  /** Gde plan stoji danas; null bez aktivnog plana. */
  plan: z
    .object({
      week: z.number().int(),
      calendar: z.number().int(),
      blockId: z.string(),
      kind: z.enum(['TRAINING', 'ASSESSMENT', 'COMPLETED']),
      startedOn: z.iso.date(),
    })
    .nullable(),
  /** Po glavnoj vežbi: najbolji e1RM po sesiji i koliko je vredeo naspram telesne mase tog dana. */
  strength: z.array(
    z.object({
      exerciseId: SnakeId,
      points: z.array(
        z.object({
          date: z.iso.date(),
          e1rm: z.number(),
          /** e1RM / sedmodnevni prosek mase na taj dan (dokument 14 §7); null ispod četiri unosa. */
          relative: z.number().nullable(),
        }),
      ),
    }),
  ),
  skills: z.array(
    z.object({ skillId: SnakeId, level: z.number().int(), sessionsOnLevel: z.number().int() }),
  ),
  /** Aerobni minuti unutar prozora po planskoj nedelji, pored onoga što je plan tražio. */
  zone2: z.array(
    z.object({
      week: z.number().int(),
      minutes: z.number().int(),
      planned: z.number().int().nullable(),
    }),
  ),
});

export async function progressRoutes(
  app: FastifyInstance,
  service: ProgressService,
): Promise<void> {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    '/athletes/:id/progress',
    {
      schema: {
        tags: ['progress'],
        summary:
          'Series behind the progress screen: e1RM per lift, relative strength, skill levels, Zone 2 per week',
        params: z.object({ id: z.uuid() }),
        querystring: z.object({ from: z.iso.date().optional(), to: z.iso.date().optional() }),
        response: {
          200: ProgressResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
        },
      },
    },
    async (request) => service.progress(request.user.id, request.params.id, request.query),
  );
}
