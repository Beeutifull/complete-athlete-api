import { z } from 'zod';

/**
 * One error shape for every response that is not 2xx (COM-32). Clients and the OpenAPI
 * document see the same thing; modules never invent their own format.
 */
export const ErrorResponse = z.object({
  statusCode: z.number().int(),
  /** Machine-readable, stable: NOT_FOUND, VALIDATION, CONFLICT, FORBIDDEN, UNAUTHORIZED, INTERNAL, … */
  code: z.string(),
  message: z.string(),
  /** Validation problems, each with the path of the offending field. */
  issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
  requestId: z.string(),
});
export type ErrorResponse = z.infer<typeof ErrorResponse>;

/**
 * Domain-level errors a service throws on purpose. The error handler maps them 1:1 to
 * HTTP; anything that is not an AppError is a bug and becomes a 500 without details.
 */
export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly issues?: ErrorResponse['issues'],
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export class NotFoundError extends AppError {
  constructor(what: string, id: string) {
    super(404, 'NOT_FOUND', `${what} '${id}' not found`);
  }
}

export class ConflictError extends AppError {
  constructor(message: string) {
    super(409, 'CONFLICT', message);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'authentication required') {
    super(401, 'UNAUTHORIZED', message);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'not allowed') {
    super(403, 'FORBIDDEN', message);
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(message: string) {
    super(503, 'SERVICE_UNAVAILABLE', message);
  }
}
