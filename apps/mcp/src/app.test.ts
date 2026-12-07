import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createMcpApp } from './app.js';

describe('MCP skeleton endpoints', () => {
  it('GET /health/live returns 200 ok', async () => {
    const app = createMcpApp();
    const res = await request(app).get('/health/live');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.service).toBe('freshbridge-mcp');
  });

  it('POST /mcp without Bearer token fails closed with 401', async () => {
    const app = createMcpApp();
    const res = await request(app).post('/mcp').send({});

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });
});
