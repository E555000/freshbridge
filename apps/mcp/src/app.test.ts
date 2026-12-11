import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createMcpApp } from './app.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('MCP Streamable HTTP service', () => {
  it('GET /health/live returns 200 ok', async () => {
    const app = createMcpApp();
    const res = await request(app).get('/health/live');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.service).toBe('freshbridge-mcp');
  });

  it('POST /mcp without a Bearer token fails closed with 401', async () => {
    const app = createMcpApp();
    const res = await request(app).post('/mcp').send({});

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('POST /mcp with an invalid Bearer token returns 401', async () => {
    const app = createMcpApp({
      fetchImpl: async () => jsonResponse({ error: { code: 'MCP_TOKEN_INVALID' } }, 401),
    });

    const res = await request(app)
      .post('/mcp')
      .set('authorization', 'Bearer invalid-token')
      .send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'test-client', version: '1.0.0' },
        },
      });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('initialize returns the FreshBridge MCP server metadata', async () => {
    const app = createMcpApp({
      fetchImpl: async () => jsonResponse({ principal: { scopes: [] } }, 200),
    });

    const res = await request(app)
      .post('/mcp')
      .set('authorization', 'Bearer valid-token')
      .set('accept', 'application/json, text/event-stream')
      .send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'test-client', version: '1.0.0' },
        },
      });

    expect(res.status).toBe(200);
    expect(res.body.result.serverInfo.name).toBe('freshbridge-mcp');
  });

  it('tools/list exposes exactly the five required tools', async () => {
    const app = createMcpApp({
      fetchImpl: async () => jsonResponse({ principal: { scopes: [] } }, 200),
    });

    const res = await request(app)
      .post('/mcp')
      .set('authorization', 'Bearer valid-token')
      .set('accept', 'application/json, text/event-stream')
      .send({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: {},
      });

    expect(res.status).toBe(200);
    const names = res.body.result.tools.map((tool: { name: string }) => tool.name);
    expect(names).toEqual([
      'search_listings',
      'get_match_recommendations',
      'get_recipient_capacity',
      'propose_split_plan',
      'create_reservation_request',
    ]);
  });

  it('tools/call search_listings proxies the API bridge and returns structured content', async () => {
    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/mcp/verify')) {
        return jsonResponse({ principal: { scopes: ['listings:read'] } }, 200);
      }
      if (url.endsWith('/api/v1/mcp/tools/search_listings')) {
        return jsonResponse({
          listings: [
            {
              id: '00000000-0000-0000-0000-000000000001',
              title: 'Fresh bread',
              unit: 'KG',
              availableQuantity: 20,
            },
          ],
        });
      }
      return jsonResponse({ error: { code: 'NOT_FOUND' } }, 404);
    };

    const app = createMcpApp({ fetchImpl });

    const res = await request(app)
      .post('/mcp')
      .set('authorization', 'Bearer valid-token')
      .set('accept', 'application/json, text/event-stream')
      .send({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'search_listings',
          arguments: { page: 1, pageSize: 20 },
        },
      });

    expect(res.status).toBe(200);
    expect(res.body.result.structuredContent.listings[0].title).toBe('Fresh bread');
  });

  it('tools/call create_reservation_request returns PENDING_DONOR_DECISION', async () => {
    const fetchImpl: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/mcp/verify')) {
        return jsonResponse({ principal: { scopes: ['reservation:create'] } }, 200);
      }
      if (url.endsWith('/api/v1/mcp/tools/create_reservation_request')) {
        return jsonResponse({
          reservation: {
            id: '60000000-0000-4000-8000-000000000001',
            listingId: '50000000-0000-4000-8000-000000000001',
            status: 'PENDING_DONOR_DECISION',
          },
          replayed: false,
          status: 'PENDING_DONOR_DECISION',
        });
      }
      return jsonResponse({ error: { code: 'NOT_FOUND' } }, 404);
    };

    const app = createMcpApp({ fetchImpl });

    const res = await request(app)
      .post('/mcp')
      .set('authorization', 'Bearer valid-token')
      .set('accept', 'application/json, text/event-stream')
      .send({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'create_reservation_request',
          arguments: {
            listingId: '50000000-0000-4000-8000-000000000001',
            requestedQuantity: 1,
            unit: 'KG',
            confirmationReference: 'fbconfirm_test',
            idempotencyKey: 'idem-1',
          },
        },
      });

    expect(res.status).toBe(200);
    expect(res.body.result.structuredContent.status).toBe('PENDING_DONOR_DECISION');
  });
});
