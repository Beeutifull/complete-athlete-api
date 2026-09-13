import { describe, expect, it } from 'vitest';
import { buildServer } from './server.js';

describe('GET /health', () => {
  it('reports ok, build info, format version and database state', async () => {
    const app = buildServer({ logger: false, env: { GIT_SHA: 'abc1234', APP_VERSION: '0.1.0' } });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      status: 'ok',
      name: 'complete-athlete-api',
      version: '0.1.0',
      gitSha: 'abc1234',
      formatVersion: '0.1.0',
      database: 'not_configured',
    });
    expect(typeof res.json().uptimeSec).toBe('number');
    await app.close();
  });

  it('returns 404 for unknown routes', async () => {
    const app = buildServer({ logger: false });
    const res = await app.inject({ method: 'GET', url: '/nope' });
    expect(res.statusCode).toBe(404);
    await app.close();
  });
});
