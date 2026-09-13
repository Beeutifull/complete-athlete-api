import { join } from 'node:path';
import { Exercise } from '@complete-athlete/domain';
import { checkSeed } from '@complete-athlete/seed';
import { readSeedDir } from '@complete-athlete/seed/fs';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../app.js';
import { DEV_JWT_SECRET } from '../../config.js';
import { tokenService } from '../auth/tokens.js';

const seed = checkSeed(
  readSeedDir(join(import.meta.dirname, '..', '..', '..', '..', '..', 'seed')),
).seed;
if (!seed) throw new Error('seed invalid');

let app: FastifyInstance;
let auth: { authorization: string };
beforeAll(async () => {
  app = await buildApp({ logger: false, exercises: seed.exercises, openapi: false });
  const token = await tokenService({
    secret: DEV_JWT_SECRET,
    issuer: 'complete-athlete-api',
    accessTtlSec: 60,
    refreshTtlDays: 1,
  }).signAccess('test-user');
  auth = { authorization: `Bearer ${token}` };
});
afterAll(() => app.close());

describe('GET /exercises', () => {
  it('is protected: no token → 401 in the common shape', async () => {
    const res = await app.inject({ method: 'GET', url: '/exercises' });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ statusCode: 401, code: 'UNAUTHORIZED' });
  });

  it('lists every exercise as a summary, ordered by pattern then id', async () => {
    const res = await app.inject({ method: 'GET', url: '/exercises', headers: auth });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { id: string; pattern: string; cues?: unknown }[];
    expect(body).toHaveLength(seed.exercises.length);
    expect(body[0]?.cues).toBeUndefined();
    const keys = body.map((e) => `${e.pattern}:${e.id}`);
    expect(keys).toEqual([...keys].sort());
  });

  it('filters by pattern and booleans given as text', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/exercises?pattern=SQUAT&drill=false&available=true',
      headers: auth,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { id: string; pattern: string; drill: boolean }[];
    expect(body.length).toBeGreaterThan(0);
    expect(body.every((e) => e.pattern === 'SQUAT' && e.drill === false)).toBe(true);
    expect(body.map((e) => e.id)).toContain('back_squat');
    expect(body.map((e) => e.id)).not.toContain('knee_to_wall');
  });

  it('rejects an unknown pattern with 400 and the field path', async () => {
    const res = await app.inject({ method: 'GET', url: '/exercises?pattern=NOPE', headers: auth });
    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.code).toBe('VALIDATION');
    expect(body.issues).toEqual([expect.objectContaining({ path: 'querystring.pattern' })]);
    expect(typeof body.requestId).toBe('string');
  });

  it('rejects a non-boolean drill value', async () => {
    const res = await app.inject({ method: 'GET', url: '/exercises?drill=maybe', headers: auth });
    expect(res.statusCode).toBe(400);
    expect(res.json().issues[0].path).toBe('querystring.drill');
  });
});

describe('GET /exercises/:id', () => {
  it('returns the full document, valid against the domain schema', async () => {
    const res = await app.inject({ method: 'GET', url: '/exercises/back_squat', headers: auth });
    expect(res.statusCode).toBe(200);
    const parsed = Exercise.safeParse(res.json());
    expect(parsed.success).toBe(true);
    expect(res.json().aclNote).toMatch(/30°/);
    expect(res.json().cues.length).toBeGreaterThan(0);
  });

  it('404 in the common shape for an unknown id', async () => {
    const res = await app.inject({ method: 'GET', url: '/exercises/back_sqaut', headers: auth });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({
      statusCode: 404,
      code: 'NOT_FOUND',
      message: "exercise 'back_sqaut' not found",
    });
  });

  it('400 for an id that is not snake_case', async () => {
    const res = await app.inject({ method: 'GET', url: '/exercises/Back-Squat', headers: auth });
    expect(res.statusCode).toBe(400);
    expect(res.json().issues[0].path).toBe('params.id');
  });
});
