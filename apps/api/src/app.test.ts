import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';

describe('API health endpoints', () => {
  it('GET /health/live returns 200 ok', async () => {
    const app = createApp({ checkDb: async () => true });
    const res = await request(app).get('/health/live');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.service).toBe('freshbridge-api');
    expect(res.headers['x-request-id']).toBeDefined();
  });

  it('GET /health/ready returns 200 when database is reachable', async () => {
    const app = createApp({ checkDb: async () => true });
    const res = await request(app).get('/health/ready');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.checks.database).toBe('up');
  });

  it('GET /health/ready returns 503 when database is unreachable', async () => {
    const app = createApp({ checkDb: async () => false });
    const res = await request(app).get('/health/ready');

    expect(res.status).toBe(503);
    expect(res.body.status).toBe('unavailable');
    expect(res.body.checks.database).toBe('down');
  });

  it('returns safe ErrorEnvelope on unknown routes', async () => {
    const app = createApp({ checkDb: async () => true });
    const res = await request(app).get('/api/v1/does-not-exist');

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
    expect(res.body.error.requestId).toBeDefined();
  });
});
