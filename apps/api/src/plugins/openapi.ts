import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import type { FastifyInstance } from 'fastify';
import { createJsonSchemaTransform, jsonSchemaTransformObject } from 'fastify-type-provider-zod';
import type { BuildInfo } from '../build-info.js';

/**
 * OpenAPI 3.1 generated from the zod schemas on each route (ADR 0005, ADR 0006).
 * Interactive docs at /docs, the document itself at /docs/json (input for the RN client generator).
 */
export async function registerOpenApi(app: FastifyInstance, info: BuildInfo): Promise<void> {
  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'Complete Athlete API',
        version: info.version,
        description: `Backend for the Complete Athlete training app. Build ${info.gitSha}.`,
      },
      tags: [
        { name: 'health', description: 'Liveness and build information' },
        { name: 'auth', description: 'Accounts, tokens, sign-in methods' },
        { name: 'athletes', description: 'Athletes owned by the signed-in user' },
        {
          name: 'assessments',
          description: 'Assessments (document 05) and derived plan parameters',
        },
        { name: 'assignments', description: 'Program template assigned to an athlete' },
        { name: 'workouts', description: 'Resolved sessions and training history' },
        { name: 'exercises', description: 'Exercise library (document 10), read-only' },
      ],
      components: {
        securitySchemes: {
          bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
        },
      },
      // every route needs a token unless it says `security: []`
      security: [{ bearerAuth: [] }],
    },
    transform: createJsonSchemaTransform({ skipList: ['/docs', '/docs/json', '/docs/yaml'] }),
    transformObject: jsonSchemaTransformObject,
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });
}
