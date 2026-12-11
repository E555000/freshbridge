import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { createApp } from '../../app.js';
import { loadEnv } from '../../config/env.js';
import { loadJwtKeyRing } from '../../infrastructure/jwt/keys.js';
import type { JwtConfig } from '../../infrastructure/jwt/tokens.js';
import { generateOpaqueMcpToken, hashMcpToken, signAgentMcpToken } from './mcp-token.service.js';

const ORG_VERIFIED_NGO = '10000000-0000-4000-8000-000000000003';
const ORG_VERIFIED_DONOR = '10000000-0000-4000-8000-000000000001';
const USER_NGO = '20000000-0000-4000-8000-000000000003';
const SESSION_ID = '30000000-0000-4000-8000-000000000001';
const CAT_PRODUCE = 'bbbbbbbb-0000-4000-8000-000000000001';
const AREA_CENTRAL = 'aaaaaaaa-0000-4000-8000-000000000001';

describe('Phase 9 — MCP API bridge authentication and tool access', () => {
  const env = loadEnv({
    NODE_ENV: 'test',
    APP_ORIGIN: 'http://localhost:5173',
    PUBLIC_BASE_URL: 'http://localhost',
    JWT_ISSUER: 'http://localhost',
    JWT_API_AUDIENCE: 'freshbridge-api',
    JWT_KEY_ID: 'key-test-p9',
    COOKIE_SECURE: 'false',
    MCP_TOKEN_HASH_PEPPER: 'test-pepper-p9',
    MCP_TOKEN_TTL_SECONDS: '3600',
    MCP_CONFIRMATION_TTL_SECONDS: '180',
  });

  const rawToken = generateOpaqueMcpToken();
  const tokenHash = hashMcpToken(rawToken, env.MCP_TOKEN_HASH_PEPPER);

  let jwtConfig: JwtConfig;
  let agentToken: string;

  const tokenRow = {
    id: '40000000-0000-4000-8000-000000000001',
    scopes: ['listings:read'],
    user_id: USER_NGO,
    email: 'ngo@hopekitchen.example',
    full_name: 'NGO Operator',
    user_status: 'ACTIVE',
    is_platform_admin: false,
    organization_id: ORG_VERIFIED_NGO,
    org_name: 'Hope Kitchen',
    org_type: 'NGO',
    org_status: 'ACTIVE',
    verification_status: 'VERIFIED',
    role: 'OPERATOR',
    expires_at: new Date(Date.now() + 3600_000),
    revoked_at: null,
  };

  const listingRow = {
    id: '50000000-0000-4000-8000-000000000001',
    donor_org_id: ORG_VERIFIED_DONOR,
    donor_org_name: 'Fresh Mart',
    category_id: CAT_PRODUCE,
    category_code: 'PRODUCE',
    category_name: 'Fresh Produce',
    service_area_id: AREA_CENTRAL,
    service_area_code: 'CENTRAL',
    service_area_name: 'Central',
    title: 'Fresh bread',
    description: 'Fresh bread',
    storage_type: 'AMBIENT',
    unit: 'KG',
    total_quantity: 100,
    available_quantity: 20,
    pickup_window_start: new Date(Date.now() + 3600_000),
    pickup_window_end: new Date(Date.now() + 7200_000),
    expires_at: new Date(Date.now() + 14400_000),
    pickup_instructions_private: 'secret',
    status: 'PUBLISHED',
    created_at: new Date(),
    updated_at: new Date(),
  };

  const pool = {
    query: async (sql: string, params: unknown[] = []) => {
      if (sql.includes('FROM auth_sessions s') && !sql.includes('JOIN mcp_access_tokens t')) {
        if (
          String(params[0]) === SESSION_ID &&
          String(params[1]) === ORG_VERIFIED_NGO &&
          String(params[2]) === USER_NGO
        ) {
          return { rows: [tokenRow] };
        }
        return { rows: [] };
      }
      if (sql.includes('FROM mcp_access_tokens t')) {
        if (String(params[0]) === tokenHash) {
          return { rows: [tokenRow] };
        }
        return { rows: [] };
      }
      if (sql.includes('FROM listings l')) {
        return { rows: [listingRow] };
      }
      return { rows: [] };
    },
    connect: async () => ({
      query: async () => ({ rows: [] }),
      release: () => undefined,
    }),
  } as unknown as Pool;

  beforeAll(async () => {
    const keyRing = await loadJwtKeyRing(env);
    jwtConfig = {
      issuer: env.JWT_ISSUER,
      apiAudience: env.JWT_API_AUDIENCE,
      accessTtlSeconds: 600,
      keyRing,
    };
    const agentTokenResult = await signAgentMcpToken(
      {
        userId: USER_NGO,
        sessionId: SESSION_ID,
        organizationId: ORG_VERIFIED_NGO,
        scopes: ['listings:read'],
      },
      env,
      keyRing,
    );
    agentToken = agentTokenResult.token;
  });

  it('rejects a request without a Bearer token with 401', async () => {
    const app = createApp({
      checkDb: async () => true,
      pool,
      env,
      jwtConfig,
    });

    const res = await request(app)
      .post('/api/v1/mcp/tools/search_listings')
      .send({});

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('rejects an unknown opaque token with 401', async () => {
    const app = createApp({
      checkDb: async () => true,
      pool,
      env,
      jwtConfig,
    });

    const res = await request(app)
      .post('/api/v1/mcp/tools/search_listings')
      .set('authorization', 'Bearer unknown-token')
      .send({});

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('MCP_TOKEN_INVALID');
  });

  it('rejects a valid token that lacks the required scope with 403', async () => {
    const app = createApp({
      checkDb: async () => true,
      pool,
      env,
      jwtConfig,
    });

    const res = await request(app)
      .post('/api/v1/mcp/tools/get_recipient_capacity')
      .set('authorization', `Bearer ${rawToken}`)
      .send({});

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('MCP_SCOPE_FORBIDDEN');
  });

  it('prevents a read-only external token from calling the create tool', async () => {
    const app = createApp({
      checkDb: async () => true,
      pool,
      env,
      jwtConfig,
    });

    const res = await request(app)
      .post('/api/v1/mcp/tools/create_reservation_request')
      .set('authorization', `Bearer ${rawToken}`)
      .send({
        listingId: '50000000-0000-4000-8000-000000000001',
        requestedQuantity: 1,
        unit: 'KG',
        confirmationReference: 'fbconfirm_test',
        idempotencyKey: 'idem-1',
      });

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('MCP_SCOPE_FORBIDDEN');
  });

  it('allows a correctly scoped opaque token to call search_listings', async () => {
    const app = createApp({
      checkDb: async () => true,
      pool,
      env,
      jwtConfig,
    });

    const res = await request(app)
      .post('/api/v1/mcp/tools/search_listings')
      .set('authorization', `Bearer ${rawToken}`)
      .send({ page: 1, pageSize: 20 });

    expect(res.status).toBe(200);
    expect(res.body.listings[0].title).toBe('Fresh bread');
  });

  it('accepts an internal Agent RS256 JWT with the freshbridge-mcp audience', async () => {
    const app = createApp({
      checkDb: async () => true,
      pool,
      env,
      jwtConfig,
    });

    const res = await request(app)
      .post('/api/v1/mcp/tools/search_listings')
      .set('authorization', `Bearer ${agentToken}`)
      .send({ page: 1, pageSize: 20 });

    expect(res.status).toBe(200);
    expect(res.body.listings[0].title).toBe('Fresh bread');
  });
});
