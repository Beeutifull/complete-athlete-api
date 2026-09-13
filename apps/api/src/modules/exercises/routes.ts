import {
  AclClass,
  Equipment,
  Exercise,
  Pattern,
  ProgressionType,
  Quality,
  SnakeId,
} from '@complete-athlete/domain';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { ErrorResponse } from '../../lib/errors.js';
import type { ExerciseService } from './service.js';

/** Query strings arrive as text; `z.stringbool()` accepts true/false/1/0/yes/no. */
const ExerciseListQuery = z.object({
  pattern: Pattern.optional(),
  aclClassification: AclClass.optional(),
  available: z.stringbool().optional(),
  drill: z.stringbool().optional(),
  isolation: z.stringbool().optional(),
});

/**
 * List rows carry what a picker needs; the full document (cues, mistakes, why) is per id.
 * Built from the same field schemas as `Exercise` (pick() is unavailable on a refined object).
 */
export const ExerciseSummary = z.object({
  id: SnakeId,
  name: z.string(),
  nameSr: z.string(),
  pattern: Pattern,
  qualities: z.array(Quality),
  equipment: z.array(Equipment),
  aclClassification: AclClass,
  available: z.boolean(),
  drill: z.boolean(),
  isolation: z.boolean(),
  progressionType: ProgressionType,
});
export type ExerciseSummary = z.infer<typeof ExerciseSummary>;

export async function exerciseRoutes(
  app: FastifyInstance,
  service: ExerciseService,
): Promise<void> {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    '/exercises',
    {
      schema: {
        tags: ['exercises'],
        summary:
          'List exercises, optionally filtered by pattern, ACL class, availability, drill, isolation',
        querystring: ExerciseListQuery,
        response: { 200: z.array(ExerciseSummary), 400: ErrorResponse },
      },
    },
    async (request) => {
      const all = await service.list(request.query);
      return all.map((e) => ExerciseSummary.parse(e));
    },
  );

  typed.get(
    '/exercises/:id',
    {
      schema: {
        tags: ['exercises'],
        summary: 'One exercise with cues, mistakes, ACL note and progression defaults',
        params: z.object({ id: SnakeId }),
        response: { 200: Exercise, 400: ErrorResponse, 404: ErrorResponse },
      },
    },
    async (request) => service.get(request.params.id),
  );
}
