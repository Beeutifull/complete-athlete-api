import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { ErrorResponse } from '../../lib/errors.js';
import type { BodyService } from './service.js';

const AthleteParams = z.object({ athleteId: z.uuid() });

const BodyLogResponse = z.object({
  id: z.uuid(),
  measuredOn: z.iso.date(),
  weightKg: z.number().nullable(),
  waistCm: z.number().nullable(),
  note: z.string().nullable(),
});

const Direction = z.enum(['STABLE', 'UP_SLIGHT', 'DOWN_SLIGHT', 'UP_CLEAR', 'DOWN_CLEAR']);
/** Dokument 14 §3.2 struku daje samo smer; jačinu ne, jer je šum jednog merenja oko 1 cm. */
const WaistDirection = z.enum(['STABLE', 'UP', 'DOWN']);

const SummaryResponse = z.object({
  weight: z.object({
    /** Sedmodnevni prosek; null dok u prozoru nema bar četiri merenja (dokument 14 §2.2). */
    average: z.number().nullable(),
    entries: z.number().int(),
    delta14: z.number().nullable(),
    delta28: z.number().nullable(),
    direction14: Direction.nullable(),
    direction28: Direction.nullable(),
  }),
  waist: z.object({
    /** Najnovije merenje unutar četvoronedeljnog prozora, sa danom kad je uzeto. */
    latest: z.object({ cm: z.number(), on: z.iso.date() }).nullable(),
    delta4w: z.number().nullable(),
    /** Razmak između dva merenja iz kojih je razlika uzeta. */
    spanDays: z.number().int().nullable(),
    direction: WaistDirection.nullable(),
  }),
  /** Dva trenda jedan pored drugog, bez zaključka o kompoziciji (dokument 14 §3.2). */
  note: z.string(),
});

export async function bodyRoutes(app: FastifyInstance, service: BodyService): Promise<void> {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.post(
    '/athletes/:athleteId/body-logs',
    {
      schema: {
        tags: ['body'],
        summary: "Record one morning's weight and waist (document 14 §2.1, §3.1)",
        params: AthleteParams,
        body: z
          .object({
            /** Podrazumevano danas u vremenskoj zoni atlete. */
            measuredOn: z.iso.date().optional(),
            /** Izostavljeno polje ostavlja ono što je dan već nosio; eksplicitan null ga briše. */
            weightKg: z.number().min(20).max(400).nullable().optional(),
            waistCm: z.number().min(30).max(250).nullable().optional(),
            note: z.string().max(500).nullable().optional(),
          })
          .refine((b) => b.weightKg !== undefined || b.waistCm !== undefined, {
            message: 'unesi bar jedno: weightKg ili waistCm',
          }),
        response: {
          201: BodyLogResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
        },
      },
    },
    async (request, reply) => {
      const row = await service.log(request.user.id, request.params.athleteId, request.body);
      return reply.code(201).send(row);
    },
  );

  typed.get(
    '/athletes/:athleteId/body-logs',
    {
      schema: {
        tags: ['body'],
        summary: 'Measurements in a range, with the seven-day average and the trends (document 14)',
        params: AthleteParams,
        querystring: z.object({ from: z.iso.date().optional(), to: z.iso.date().optional() }),
        response: {
          200: z.object({ entries: z.array(BodyLogResponse), summary: SummaryResponse }),
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
        },
      },
    },
    async (request) => service.history(request.user.id, request.params.athleteId, request.query),
  );
}
