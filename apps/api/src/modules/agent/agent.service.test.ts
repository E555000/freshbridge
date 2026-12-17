import { beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import type { AgentPlanPreview, AgentToolCall, Reservation } from '@freshbridge/contracts';
import { loadEnv } from '../../config/env.js';
import { loadJwtKeyRing } from '../../infrastructure/jwt/keys.js';
import type { JwtConfig } from '../../infrastructure/jwt/tokens.js';
import type { AuthenticatedContext } from '../../middleware/auth.js';
import { createAgentService } from './agent.service.js';
import { MockLLMProvider, type AgentAction, type AgentDecisionContext } from './llm-provider.js';
import type { AgentMcpClient } from './mcp-client.js';

const ORG_NGO = '10000000-0000-4000-8000-000000000003';
const USER_NGO = '20000000-0000-4000-8000-000000000003';
const SESSION_ID = '30000000-0000-4000-8000-000000000001';
const LISTING_ID = '50000000-0000-4000-8000-000000000001';
const PLAN_ID = '70000000-0000-4000-8000-000000000001';
const RUN_ID = '80000000-0000-4000-8000-000000000001';
const CONFIRMATION_ID = '90000000-0000-4000-8000-000000000001';
const RESERVATION_ID = 'a0000000-0000-4000-8000-000000000001';

const auth: AuthenticatedContext = {
  user: {
    id: USER_NGO,
    email: 'ngo@hopekitchen.example',
    fullName: 'NGO Operator',
    isPlatformAdmin: false,
  },
  activeOrganization: {
    id: ORG_NGO,
    name: 'Hope Kitchen',
    orgType: 'NGO',
    status: 'ACTIVE',
    verificationStatus: 'VERIFIED',
    role: 'OPERATOR',
  },
  sessionId: SESSION_ID,
};

const preview: AgentPlanPreview = {
  planId: PLAN_ID,
  recipientOrgId: ORG_NGO,
  recipientOrgName: 'Hope Kitchen',
  items: [
    {
      listingId: LISTING_ID,
      listingTitle: 'Fresh bread',
      donorOrgName: 'Fresh Mart',
      unit: 'KG',
      proposedQuantity: 10,
      availableQuantity: 20,
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    },
  ],
  requiresConfirmation: true,
  warning: 'Advisory only; confirm before write.',
};

const reservation: Reservation = {
  id: RESERVATION_ID,
  listingId: LISTING_ID,
  listingTitle: 'Fresh bread',
  donorOrgId: '10000000-0000-4000-8000-000000000001',
  donorOrgName: 'Fresh Mart',
  recipientOrgId: ORG_NGO,
  recipientOrgName: 'Hope Kitchen',
  unit: 'KG',
  requestedQuantity: 10,
  heldQuantity: 10,
  status: 'PENDING_DONOR_DECISION',
  decidedAt: null,
  decisionNote: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};


function createFakePool() {
  const runRow = {
    id: RUN_ID,
    user_id: USER_NGO,
    organization_id: ORG_NGO,
    prompt_summary: 'Find suitable surplus',
    status: 'AWAITING_CONFIRMATION',
    tool_calls_count: 4,
    steps_json: [] as AgentToolCall[],
    preview_json: preview,
    created_at: new Date(),
    completed_at: null,
  };

  const pool = {
    query: async (sql: string, params: unknown[] = []) => {
      if (sql.includes('INSERT INTO ai_agent_runs')) {
        return { rows: [{ id: RUN_ID, created_at: new Date() }], rowCount: 1 };
      }
      if (sql.includes('UPDATE ai_agent_runs')) {
        const steps = params[1] ? (JSON.parse(String(params[1])) as AgentToolCall[]) : runRow.steps_json;
        const nextPreview = params[2] ? (JSON.parse(String(params[2])) as AgentPlanPreview | null) : null;
        const status = String(params[3]);
        runRow.steps_json = steps;
        runRow.preview_json = nextPreview;
        runRow.status = status as typeof runRow.status;
        runRow.tool_calls_count = steps.length;
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('FROM ai_agent_runs')) {
        return { rows: [runRow], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO allocation_plans')) {
        return { rows: [{ id: PLAN_ID }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO allocation_plan_items')) {
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('FROM listings')) {
        return { rows: [{ unit: 'KG' }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO confirmation_references')) {
        return { rows: [{ id: CONFIRMATION_ID, expires_at: new Date(Date.now() + 180_000) }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    connect: async () => ({
      query: async (sql: string, params: unknown[] = []) => pool.query(sql, params),
      release: () => undefined,
    }),
  } as unknown as Pool;

  return { pool, runRow };
}

function createFakeMcpClient(): AgentMcpClient & { calledTools: string[] } {
  const calledTools: string[] = [];
  return {
    calledTools,
    async listTools() {
      return [
        { name: 'search_listings', description: 'Search listings', inputSchema: {} },
        { name: 'get_match_recommendations', description: 'Get matches', inputSchema: {} },
        { name: 'get_recipient_capacity', description: 'Get capacity', inputSchema: {} },
        { name: 'propose_split_plan', description: 'Propose plan', inputSchema: {} },
        { name: 'create_reservation_request', description: 'Create reservation', inputSchema: {} },
      ];
    },
    async callTool(toolName: string, args: Record<string, unknown>) {
      calledTools.push(toolName);
      if (toolName === 'search_listings') {
        return {
          listings: [
            {
              id: LISTING_ID,
              title: 'Fresh bread',
              donorOrgName: 'Fresh Mart',
              availableQuantity: 20,
              expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
            },
          ],
        };
      }
      if (toolName === 'get_match_recommendations') {
        return {
          matches: [
            {
              listingId: args['listingId'],
              listingTitle: 'Fresh bread',
              donorOrgName: 'Fresh Mart',
              availableQuantity: 20,
              expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
              totalScore: 80,
            },
          ],
        };
      }
      if (toolName === 'get_recipient_capacity') {
        return {
          organizationId: ORG_NGO,
          supportsAmbient: true,
          supportsChilled: true,
          supportsFrozen: false,
          pickupWindowStart: new Date().toISOString(),
          pickupWindowEnd: new Date(Date.now() + 3_600_000).toISOString(),
          capacities: [],
        };
      }
      if (toolName === 'propose_split_plan') {
        return {
          plan: [
            {
              listingId: LISTING_ID,
              recipientOrgId: ORG_NGO,
              unit: 'KG',
              proposedQuantity: 10,
            },
          ],
          advisory: true,
          note: 'Advisory only',
        };
      }
      if (toolName === 'create_reservation_request') {
        return {
          reservation,
          replayed: false,
          status: 'PENDING_DONOR_DECISION',
        };
      }
      throw new Error(`Unexpected tool: ${toolName}`);
    },
    async close() {
      return;
    },
  };
}

describe('Phase 10 — Agent orchestration and human-confirmed write', () => {
  const env = loadEnv({
    NODE_ENV: 'test',
    APP_ORIGIN: 'http://localhost:5173',
    PUBLIC_BASE_URL: 'http://localhost',
    JWT_ISSUER: 'http://localhost',
    JWT_API_AUDIENCE: 'freshbridge-api',
    JWT_KEY_ID: 'key-test-p10',
    COOKIE_SECURE: 'false',
    MCP_INTERNAL_URL: 'http://localhost:4000/mcp',
    LLM_PROVIDER: 'mock',
    LLM_MODEL: 'mock-model',
    LLM_TIMEOUT_MS: '15000',
    AGENT_MAX_STEPS: '6',
    MCP_TOKEN_HASH_PEPPER: 'test-pepper-p10',
    MCP_CONFIRMATION_TTL_SECONDS: '180',
  });

  let jwtConfig: JwtConfig;

  beforeAll(async () => {
    const keyRing = await loadJwtKeyRing(env);
    jwtConfig = {
      issuer: env.JWT_ISSUER,
      apiAudience: env.JWT_API_AUDIENCE,
      accessTtlSeconds: 600,
      keyRing,
    };
  });

  it('starts a run, discovers tools dynamically, and does not write before confirmation', async () => {
    const { pool } = createFakePool();
    const mcpClient = createFakeMcpClient();
    const service = createAgentService({
      pool,
      env,
      jwtConfig,
      mcpClientFactory: () => mcpClient,
      llmProvider: new MockLLMProvider(),
    });

    const run = await service.startRun(auth, {
      prompt: 'Find suitable surplus and prepare a reservation request.',
    });

    expect(run.status).toBe('AWAITING_CONFIRMATION');
    expect(run.preview?.items[0]?.listingId).toBe(LISTING_ID);
    expect(mcpClient.calledTools).toEqual([
      'search_listings',
      'get_match_recommendations',
      'get_recipient_capacity',
      'propose_split_plan',
    ]);
    expect(mcpClient.calledTools).not.toContain('create_reservation_request');
  });

  it('lets the model recover from a tool error and never re-runs an identical successful call', async () => {
    const { pool } = createFakePool();
    const mcpClient = createFakeMcpClient();
    const callTool = mcpClient.callTool.bind(mcpClient);
    mcpClient.callTool = async (toolName, args) => {
      if (args['categoryId']) {
        mcpClient.calledTools.push(toolName);
        return { isError: true, content: [{ type: 'text', text: 'categoryId does not exist' }] };
      }
      return callTool(toolName, args);
    };

    const call = (toolName: string, args: Record<string, unknown>): AgentAction => ({
      kind: 'call_tool',
      toolName,
      arguments: args,
      reason: 'scripted',
    });
    const script = [
      call('search_listings', { categoryId: '00000000-0000-0000-0000-000000000000' }),
      call('search_listings', {}),
      call('search_listings', {}),
      call('propose_split_plan', { requestedQuantity: 10 }),
    ];
    const seen: AgentDecisionContext[] = [];
    const service = createAgentService({
      pool,
      env,
      jwtConfig,
      mcpClientFactory: () => mcpClient,
      llmProvider: {
        name: 'scripted',
        decideNextAction: async (context) => {
          seen.push({ ...context, history: [...context.history] });
          return script[context.step]!;
        },
      },
    });

    const run = await service.startRun(auth, { prompt: 'Find suitable surplus.' });

    expect(run.status).toBe('AWAITING_CONFIRMATION');
    expect(run.toolCalls.map((step) => step.status)).toEqual(['ERROR', 'SUCCESS', 'ERROR', 'SUCCESS']);
    expect(mcpClient.calledTools).toEqual(['search_listings', 'search_listings', 'propose_split_plan']);
    expect(JSON.stringify(seen[1]!.history)).toContain('categoryId does not exist');
    expect(JSON.stringify(seen[3]!.history)).toContain('already succeeded');
  });

  it('creates the reservation request only after explicit human confirmation', async () => {
    const { pool, runRow } = createFakePool();
    const mcpClient = createFakeMcpClient();
    const service = createAgentService({
      pool,
      env,
      jwtConfig,
      mcpClientFactory: () => mcpClient,
      llmProvider: new MockLLMProvider(),
    });

    const result = await service.confirmRun(auth, {
      runId: RUN_ID,
      listingId: LISTING_ID,
      requestedQuantity: 10,
      unit: 'KG',
      idempotencyKey: 'test-idempotency-key',
      confirmed: true,
    });

    expect(result.status).toBe('PENDING_DONOR_DECISION');
    expect(result.run.reservation?.id).toBe(RESERVATION_ID);
    expect(result.run.status).toBe('COMPLETED');
    expect(mcpClient.calledTools).toContain('create_reservation_request');
    expect(runRow.status).toBe('COMPLETED');
  });
});
