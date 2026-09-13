import type { FastifyInstance } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  isResponseSerializationError,
} from 'fastify-type-provider-zod';
import { AppError, type ErrorResponse } from '../lib/errors.js';

/**
 * Global error handler (COM-32):
 *   zod request validation  → 400 VALIDATION with one issue per field, path included
 *   AppError from a service → its status and code
 *   response serialization  → 500, logged as a bug (the handler returned something off-schema)
 *   Fastify/other           → status if it has one (e.g. 415), otherwise 500 without details
 * Nothing but AppError messages reaches the client for 5xx; the stack goes to the log with the request id.
 */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    const requestId = request.id;

    if (hasZodFastifySchemaValidationErrors(error)) {
      const body: ErrorResponse = {
        statusCode: 400,
        code: 'VALIDATION',
        message: 'request does not match the schema',
        issues: error.validation.map((v) => ({
          path: [error.validationContext, ...v.instancePath.split('/').filter(Boolean)].join('.'),
          message: v.message ?? 'invalid',
        })),
        requestId,
      };
      return reply.code(400).send(body);
    }

    if (isResponseSerializationError(error)) {
      request.log.error(
        { err: error, issues: error.cause.issues },
        'response does not match its schema',
      );
      const body: ErrorResponse = {
        statusCode: 500,
        code: 'INTERNAL',
        message: 'unexpected error',
        requestId,
      };
      return reply.code(500).send(body);
    }

    if (error instanceof AppError) {
      const body: ErrorResponse = {
        statusCode: error.statusCode,
        code: error.code,
        message: error.message,
        ...(error.issues ? { issues: error.issues } : {}),
        requestId,
      };
      return reply.code(error.statusCode).send(body);
    }

    // After the guards above TypeScript has narrowed `error` away; treat it as a generic Fastify error.
    const generic = error as { statusCode?: number; code?: string; message?: string };
    const statusCode =
      typeof generic.statusCode === 'number' && generic.statusCode >= 400
        ? generic.statusCode
        : 500;
    if (statusCode >= 500) request.log.error({ err: error }, 'unhandled error');
    else request.log.info({ err: error }, 'request rejected');
    const body: ErrorResponse = {
      statusCode,
      code: statusCode >= 500 ? 'INTERNAL' : (generic.code ?? 'REQUEST_ERROR'),
      message: statusCode >= 500 ? 'unexpected error' : (generic.message ?? 'request rejected'),
      requestId,
    };
    return reply.code(statusCode).send(body);
  });

  app.setNotFoundHandler((request, reply) => {
    const body: ErrorResponse = {
      statusCode: 404,
      code: 'NOT_FOUND',
      message: `route ${request.method} ${request.url} not found`,
      requestId: request.id,
    };
    return reply.code(404).send(body);
  });
}
