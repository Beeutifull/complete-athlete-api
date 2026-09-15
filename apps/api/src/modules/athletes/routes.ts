import { AthleteProfile, AthleteProfilePatch } from '@complete-athlete/domain';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { ErrorResponse } from '../../lib/errors.js';
import type { AthleteRow } from './repo.js';
import type { AthleteService } from './service.js';

export const AthleteResponse = z.object({
  id: z.uuid(),
  displayName: z.string(),
  sex: z.string().nullable(),
  birthDate: z.string().nullable(),
  heightCm: z.number().int().nullable(),
  timezone: z.string(),
  trainingStatus: z.string().nullable(),
  profile: AthleteProfile,
  createdAt: z.iso.datetime(),
});

const CreateAthleteBody = z.object({
  displayName: z.string().min(1).max(80),
  sex: z.enum(['M', 'F', 'other']).optional(),
  birthDate: z.iso.date().optional(),
  heightCm: z.number().int().min(100).max(250).optional(),
  /** IANA zone, e.g. Europe/Belgrade; "today" is computed in it. */
  timezone: z.string().min(1),
  profile: AthleteProfile.optional(),
});

export const toAthleteResponse = (a: AthleteRow) => ({
  id: a.id,
  displayName: a.displayName,
  sex: a.sex,
  birthDate: a.birthDate,
  heightCm: a.heightCm,
  timezone: a.timezone,
  trainingStatus: a.trainingStatus,
  profile: AthleteProfile.parse(a.profile),
  createdAt: a.createdAt.toISOString(),
});

const PatchAthleteBody = z
  .object({
    displayName: z.string().min(1).max(80),
    sex: z.enum(['M', 'F', 'other']).nullable(),
    birthDate: z.iso.date().nullable(),
    heightCm: z.number().int().min(100).max(250).nullable(),
    timezone: z.string().min(1),
    /** Merged into the current profile; restrictions and clearance take effect on the next session. */
    profile: AthleteProfilePatch,
  })
  .partial()
  .refine((b) => Object.keys(b).length > 0, { message: 'nothing to update' });

export async function athleteRoutes(app: FastifyInstance, service: AthleteService): Promise<void> {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.get(
    '/athletes',
    {
      schema: {
        tags: ['athletes'],
        summary: 'Athletes owned by the signed-in user',
        response: { 200: z.array(AthleteResponse), 401: ErrorResponse },
      },
    },
    async (request) => (await service.list(request.user.id)).map(toAthleteResponse),
  );

  typed.post(
    '/athletes',
    {
      schema: {
        tags: ['athletes'],
        summary: 'Create an athlete (profile from spec §5) owned by the signed-in user',
        body: CreateAthleteBody,
        response: { 201: AthleteResponse, 400: ErrorResponse, 401: ErrorResponse },
      },
    },
    async (request, reply) =>
      reply.code(201).send(toAthleteResponse(await service.create(request.user.id, request.body))),
  );

  typed.patch(
    '/athletes/:id',
    {
      schema: {
        tags: ['athletes'],
        summary:
          'Update the athlete; restrictions and clearance apply to the next resolved session',
        params: z.object({ id: z.uuid() }),
        body: PatchAthleteBody,
        response: {
          200: AthleteResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
        },
      },
    },
    async (request) =>
      toAthleteResponse(
        await service.update(
          request.user.id,
          request.params.id,
          request.body as Parameters<typeof service.update>[2],
        ),
      ),
  );

  typed.get(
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
    async (request) => toAthleteResponse(await service.get(request.user.id, request.params.id)),
  );
}
