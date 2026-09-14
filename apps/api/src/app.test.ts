import { join } from 'node:path';
import { checkSeed } from '@complete-athlete/seed';
import { readSeedDir } from '@complete-athlete/seed/fs';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { DEV_JWT_SECRET } from './config.js';
import { tokenService } from './modules/auth/tokens.js';

const seed = checkSeed(readSeedDir(join(import.meta.dirname, '..', '..', '..', 'seed'))).seed;
if (!seed) throw new Error('seed invalid');

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp({ logger: false, env: { GIT_SHA: 'abc1234' }, exercises: seed.exercises });
});
afterAll(() => app.close());

describe('GET /health', () => {
  it('reports ok, build info, format version and not_configured database', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      status: 'ok',
      name: 'complete-athlete-api',
      gitSha: 'abc1234',
      formatVersion: '0.1.0',
      database: 'not_configured',
    });
  });
});

describe('request ids', () => {
  it('generates one and echoes it in x-request-id', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('honours an upstream x-request-id', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { 'x-request-id': 'traefik-42' },
    });
    expect(res.headers['x-request-id']).toBe('traefik-42');
    expect(res.json().status).toBe('ok');
  });
});

describe('error shape', () => {
  it('unknown route without a token → 401 (no route enumeration for anonymous callers)', async () => {
    const res = await app.inject({ method: 'GET', url: '/nope' });
    expect(res.statusCode).toBe(401);
    expect(res.json().code).toBe('UNAUTHORIZED');
  });

  it('unknown route → 404 in the common error format with the request id', async () => {
    const token = await tokenService({
      secret: DEV_JWT_SECRET,
      issuer: 'complete-athlete-api',
      accessTtlSec: 60,
      refreshTtlDays: 1,
    }).signAccess('u');
    const res = await app.inject({
      method: 'GET',
      url: '/nope',
      headers: { 'x-request-id': 'r1', authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({
      statusCode: 404,
      code: 'NOT_FOUND',
      message: 'route GET /nope not found',
      requestId: 'r1',
    });
  });
});

describe('OpenAPI', () => {
  it('serves the document with the exercises and health routes and their schemas', async () => {
    const res = await app.inject({ method: 'GET', url: '/docs/json' });
    expect(res.statusCode).toBe(200);
    const doc = res.json();
    expect(doc.openapi).toBe('3.1.0');
    expect(Object.keys(doc.paths)).toEqual(
      expect.arrayContaining(['/health', '/exercises', '/exercises/{id}']),
    );
    const list = doc.paths['/exercises'].get;
    expect(list.parameters.map((p: { name: string }) => p.name)).toEqual(
      expect.arrayContaining(['pattern', 'aclClassification', 'available', 'drill', 'isolation']),
    );
    expect(list.responses['200'].content['application/json'].schema.type).toBe('array');
    expect(list.responses['400']).toBeDefined();
    expect(doc.paths['/docs/json']).toBeUndefined();
  });

  it('serves the interactive UI', async () => {
    const res = await app.inject({ method: 'GET', url: '/docs' });
    expect([200, 302]).toContain(res.statusCode);
  });
});
