import crypto from 'node:crypto';
import type { Pool } from 'pg';
import type {
  AgentPlanPreview,
  AgentReservationResult,
  AgentRunResponse,
  AgentToolCall,
  ConfirmAgentRun,
  QuantityUnit,
  Reservation,
  StartAgentRun,
} from '@freshbridge/contracts';
import type { ApiEnv } from '../../config/env.js';
import type { JwtConfig } from '../../infrastructure/jwt/tokens.js';
import type { AuthenticatedContext } from '../../middleware/auth.js';
import { DomainError } from '../organizations/organizations.service.js';
import { createConfirmationReference, signAgentMcpToken } from '../mcp/mcp-token.service.js';
import { toContractToolCall, type AgentStep, type LLMProvider } from './llm-provider.js';
import { createLLMProvider } from './provider.factory.js';
import { createAgentMcpClient, type AgentMcpClient } from './mcp-client.js';

const READ_ONLY_AGENT_SCOPES = [
  'listings:read',
  'matches:read',
  'capacity:read',
  'allocations:propose',
] as const;

const WRITE_AGENT_SCOPES = ['reservation:create'] as const;

interface AgentRunRow {
  id: string;
  user_id: string;
  organization_id: string;
  prompt_summary: string;
  status: 'RUNNING' | 'AWAITING_CONFIRMATION' | 'COMPLETED' | 'FAILED';
  tool_calls_count: number;
  steps_json: AgentToolCall[];
  preview_json: AgentPlanPreview | null;
  created_at: Date;
  completed_at: Date | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function findStep(history: AgentStep[], toolName: string): AgentStep | undefined {
  return history.find((step) => step.toolName === toolName && step.status === 'SUCCESS');
}

function findListingInfo(history: AgentStep[], listingId: string): Record<string, unknown> | null {
  const searchStep = findStep(history, 'search_listings');
  const searchResult = asRecord(searchStep?.result);
  const listings = asArray(searchResult?.['listings']);
  const matchStep = findStep(history, 'get_match_recommendations');
  const matchResult = asRecord(matchStep?.result);
  const matches = asArray(matchResult?.['matches']);

  const fromSearch = listings.find((item) => {
    const record = asRecord(item);
    return record?.['id'] === listingId || record?.['listingId'] === listingId;
  });
  if (fromSearch) {
    return asRecord(fromSearch);
  }

  const fromMatches = matches.find((item) => {
    const record = asRecord(item);
    return record?.['listingId'] === listingId;
  });
  if (fromMatches) {
    return asRecord(fromMatches);
  }

  return null;
}

function buildPreview(
  history: AgentStep[],
  planId: string,
  recipientOrgId: string,
  recipientOrgName: string,
): AgentPlanPreview | null {
  const planStep = findStep(history, 'propose_split_plan');
  const planResult = asRecord(planStep?.result);
  const rawItems = asArray(planResult?.['plan']);
  if (rawItems.length === 0) {
    return null;
  }

  const items = rawItems
    .map((rawItem) => {
      const item = asRecord(rawItem);
      if (!item) return null;
      const listingId = typeof item['listingId'] === 'string' ? item['listingId'] : null;
      const unit = item['unit'] === 'KG' || item['unit'] === 'UNIT' ? (item['unit'] as QuantityUnit) : null;
      const proposedQuantity =
        typeof item['proposedQuantity'] === 'number' && item['proposedQuantity'] > 0
          ? item['proposedQuantity']
          : null;
      if (!listingId || !unit || proposedQuantity === null) {
        return null;
      }

      const listingInfo = findListingInfo(history, listingId);
      const availableQuantity =
        typeof listingInfo?.['availableQuantity'] === 'number' && listingInfo['availableQuantity'] > 0
          ? listingInfo['availableQuantity']
          : proposedQuantity;

      return {
        listingId,
        listingTitle:
          typeof listingInfo?.['title'] === 'string'
            ? listingInfo['title']
            : typeof listingInfo?.['listingTitle'] === 'string'
              ? (listingInfo['listingTitle'] as string)
              : 'Selected listing',
        donorOrgName:
          typeof listingInfo?.['donorOrgName'] === 'string' ? listingInfo['donorOrgName'] : 'Donor organization',
        unit,
        proposedQuantity,
        availableQuantity,
        expiresAt:
          typeof listingInfo?.['expiresAt'] === 'string'
            ? listingInfo['expiresAt']
            : new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  if (items.length === 0) {
    return null;
  }

  return {
    planId,
    recipientOrgId,
    recipientOrgName,
    items,
    requiresConfirmation: true,
    warning:
      'This is an advisory plan only. Confirming will create a reservation request that still requires an independent donor decision.',
  };
}

function mapRunRow(row: AgentRunRow): AgentRunResponse {
  return {
    id: row.id,
    status: row.status,
    promptSummary: row.prompt_summary,
    toolCalls: row.steps_json ?? [],
    preview: row.preview_json ?? null,
    reservation: null,
    createdAt: row.created_at.toISOString(),
    completedAt: row.completed_at ? row.completed_at.toISOString() : null,
  };
}

function assertNgoOperator(auth: AuthenticatedContext): void {
  const org = auth.activeOrganization;
  if (!org) {
    throw new DomainError(403, 'NO_ACTIVE_ORGANIZATION', 'Active organization membership is required');
  }
  if (org.orgType !== 'NGO') {
    throw new DomainError(403, 'NGO_ORG_REQUIRED', 'Only NGO organizations can use the Agent');
  }
  if (org.verificationStatus !== 'VERIFIED' || org.status !== 'ACTIVE') {
    throw new DomainError(403, 'NGO_NOT_VERIFIED', 'Verified active NGO status is required');
  }
  if (org.role !== 'OWNER' && org.role !== 'OPERATOR') {
    throw new DomainError(403, 'FORBIDDEN', 'Only OWNER or OPERATOR may use the Agent');
  }
}


export function createAgentService(deps: {
  pool: Pool;
  env: ApiEnv;
  jwtConfig: JwtConfig;
  mcpClientFactory?: (mcpUrl: string, agentToken: string, timeoutMs: number) => AgentMcpClient;
  llmProvider?: LLMProvider;
}) {
  const pool = deps.pool;
  const env = deps.env;
  const provider = deps.llmProvider ?? createLLMProvider(env);
  const mcpClientFactory = deps.mcpClientFactory ?? createAgentMcpClient;

  const persistRunTrace = async (
    runId: string,
    history: AgentStep[],
    status: AgentRunRow['status'],
    preview: AgentPlanPreview | null,
  ) => {
    const toolCalls = history
      .filter((step) => step.toolName !== 'tools/list')
      .map((step) => toContractToolCall(step));

    await pool.query(
      `UPDATE ai_agent_runs
       SET steps_json = $2,
           preview_json = $3,
           status = $4::varchar,
           tool_calls_count = $5,
           completed_at = CASE WHEN $4::varchar IN ('COMPLETED', 'FAILED') THEN NOW() ELSE completed_at END
       WHERE id = $1`,
      [runId, JSON.stringify(toolCalls), preview ? JSON.stringify(preview) : null, status, toolCalls.length],
    );
  };

  const persistAllocationPlan = async (
    runId: string,
    recipientOrgId: string,
    history: AgentStep[],
  ): Promise<string> => {
    const planStep = findStep(history, 'propose_split_plan');
    const planResult = asRecord(planStep?.result);
    const rawItems = asArray(planResult?.['plan']);
    if (rawItems.length === 0) {
      throw new DomainError(422, 'AGENT_PLAN_EMPTY', 'The Agent did not produce an advisory plan');
    }

    const planHash = crypto.createHash('sha256').update(JSON.stringify(rawItems)).digest('hex');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const planResultRow = await client.query<{ id: string }>(
        `INSERT INTO allocation_plans (agent_run_id, recipient_org_id, plan_hash)
         VALUES ($1, $2, $3)
         RETURNING id`,
        [runId, recipientOrgId, planHash],
      );
      const planId = planResultRow.rows[0]!.id;

      for (const rawItem of rawItems) {
        const item = asRecord(rawItem);
        const listingId = typeof item?.['listingId'] === 'string' ? item['listingId'] : null;
        const unit = item?.['unit'] === 'KG' || item?.['unit'] === 'UNIT' ? (item['unit'] as QuantityUnit) : null;
        const proposedQuantity =
          typeof item?.['proposedQuantity'] === 'number' && item['proposedQuantity'] > 0
            ? item['proposedQuantity']
            : null;
        if (!listingId || !unit || proposedQuantity === null) {
          throw new DomainError(422, 'AGENT_PLAN_INVALID', 'Advisory plan item is invalid');
        }

        await client.query(
          `INSERT INTO allocation_plan_items (plan_id, listing_id, proposed_quantity, unit)
           VALUES ($1, $2, $3, $4)`,
          [planId, listingId, proposedQuantity, unit],
        );
      }

      await client.query('COMMIT');
      return planId;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  };


  return {
    async startRun(auth: AuthenticatedContext, input: StartAgentRun): Promise<AgentRunResponse> {
      assertNgoOperator(auth);
      const org = auth.activeOrganization!;

      const inserted = await pool.query<{ id: string; created_at: Date }>(
        `INSERT INTO ai_agent_runs (user_id, organization_id, prompt_summary, status, steps_json)
         VALUES ($1, $2, $3, 'RUNNING', '[]'::jsonb)
         RETURNING id, created_at`,
        [auth.user.id, org.id, input.prompt],
      );
      const runId = inserted.rows[0]!.id;
      const createdAt = inserted.rows[0]!.created_at;

      const agentTokenResult = await signAgentMcpToken(
        {
          userId: auth.user.id,
          sessionId: auth.sessionId,
          organizationId: org.id,
          scopes: [...READ_ONLY_AGENT_SCOPES],
          agentRunId: runId,
        },
        env,
        deps.jwtConfig.keyRing,
      );

      const mcpClient = mcpClientFactory(env.MCP_INTERNAL_URL, agentTokenResult.token, env.LLM_TIMEOUT_MS);
      const history: AgentStep[] = [];

      try {
        const discoveredTools = await mcpClient.listTools();
        history.push({
          toolName: 'tools/list',
          arguments: {},
          result: { tools: discoveredTools.map((tool) => tool.name) },
          summary: `Discovered ${discoveredTools.length} MCP tools at runtime: ${discoveredTools
            .map((tool) => tool.name)
            .sort()
            .join(', ')}`,
          status: 'SUCCESS',
          durationMs: 0,
        });

        const allowedTools = discoveredTools.filter((tool) => tool.name !== 'create_reservation_request');

        for (let step = 0; step < env.AGENT_MAX_STEPS; step += 1) {
          const action = await provider.decideNextAction({
            prompt: input.prompt,
            tools: allowedTools,
            history,
            step,
          });

          if (action.kind === 'call_tool') {
            const tool = allowedTools.find((candidate) => candidate.name === action.toolName);
            if (!tool) {
              throw new DomainError(
                422,
                'AGENT_TOOL_NOT_AVAILABLE',
                `Agent requested unavailable tool: ${action.toolName}`,
              );
            }

            const signature = JSON.stringify([action.toolName, action.arguments]);
            const repeated = history.some(
              (entry) =>
                entry.status === 'SUCCESS' && JSON.stringify([entry.toolName, entry.arguments]) === signature,
            );
            if (repeated) {
              // A small model can get stuck on one call. Tell it so, instead of spending the step limit on identical reads.
              history.push({
                toolName: action.toolName,
                arguments: action.arguments,
                result: {
                  error: 'This exact call already succeeded and its result is listed above. Choose a different next action.',
                },
                summary: `Skipped a repeated call (${action.toolName})`,
                status: 'ERROR',
                durationMs: 0,
              });
              continue;
            }

            const startedAt = Date.now();
            const result = await mcpClient.callTool(action.toolName, action.arguments);
            if (asRecord(result)?.['isError'] === true) {
              // Let the model read the tool error and correct itself within the bounded step limit.
              history.push({
                toolName: action.toolName,
                arguments: action.arguments,
                result,
                summary: `Tool returned an error (${action.toolName})`,
                status: 'ERROR',
                durationMs: Date.now() - startedAt,
              });
              await persistRunTrace(runId, history, 'RUNNING', null);
              continue;
            }
            history.push({
              toolName: action.toolName,
              arguments: action.arguments,
              result,
              summary: `${action.reason} (${action.toolName})`,
              status: 'SUCCESS',
              durationMs: Date.now() - startedAt,
            });

            if (action.toolName === 'propose_split_plan') {
              const planId = await persistAllocationPlan(runId, org.id, history);
              const preview = buildPreview(history, planId, org.id, org.name);
              if (!preview) {
                throw new DomainError(422, 'AGENT_PREVIEW_INVALID', 'The Agent could not build a valid preview');
              }
              await persistRunTrace(runId, history, 'AWAITING_CONFIRMATION', preview);
              return {
                id: runId,
                status: 'AWAITING_CONFIRMATION',
                promptSummary: input.prompt,
                toolCalls: history
                  .filter((entry) => entry.toolName !== 'tools/list')
                  .map((entry) => toContractToolCall(entry)),
                preview,
                reservation: null,
                createdAt: createdAt.toISOString(),
                completedAt: null,
              };
            }

            await persistRunTrace(runId, history, 'RUNNING', null);
            continue;
          }

          if (action.kind === 'await_confirmation') {
            const planId = await persistAllocationPlan(runId, org.id, history);
            const preview = buildPreview(history, planId, org.id, org.name);
            if (!preview) {
              throw new DomainError(422, 'AGENT_PREVIEW_INVALID', 'The Agent could not build a valid preview');
            }
            await persistRunTrace(runId, history, 'AWAITING_CONFIRMATION', preview);
            return {
              id: runId,
              status: 'AWAITING_CONFIRMATION',
              promptSummary: input.prompt,
              toolCalls: history
                .filter((entry) => entry.toolName !== 'tools/list')
                .map((entry) => toContractToolCall(entry)),
              preview,
              reservation: null,
              createdAt: createdAt.toISOString(),
              completedAt: null,
            };
          }

          await persistRunTrace(runId, history, 'COMPLETED', null);
          return {
            id: runId,
            status: 'COMPLETED',
            promptSummary: input.prompt,
            toolCalls: history
              .filter((entry) => entry.toolName !== 'tools/list')
              .map((entry) => toContractToolCall(entry)),
            preview: null,
            reservation: null,
            createdAt: createdAt.toISOString(),
            completedAt: new Date().toISOString(),
          };
        }

        throw new DomainError(409, 'AGENT_STEP_LIMIT', 'The Agent exceeded its bounded step limit');
      } catch (err) {
        await persistRunTrace(runId, history, 'FAILED', null).catch(() => {});
        throw err;
      } finally {
        await mcpClient.close().catch(() => {});
      }
    },

    async getRun(auth: AuthenticatedContext, runId: string): Promise<AgentRunResponse> {
      assertNgoOperator(auth);
      const org = auth.activeOrganization!;

      const result = await pool.query<AgentRunRow>(
        `SELECT id, user_id, organization_id, prompt_summary, status, tool_calls_count,
                steps_json, preview_json, created_at, completed_at
         FROM ai_agent_runs
         WHERE id = $1
           AND user_id = $2
           AND organization_id = $3
         LIMIT 1`,
        [runId, auth.user.id, org.id],
      );

      const row = result.rows[0];
      if (!row) {
        throw new DomainError(404, 'AGENT_RUN_NOT_FOUND', 'Agent run not found');
      }
      return mapRunRow(row);
    },

    async confirmRun(auth: AuthenticatedContext, input: ConfirmAgentRun): Promise<AgentReservationResult> {
      assertNgoOperator(auth);
      const org = auth.activeOrganization!;

      const runResult = await pool.query<AgentRunRow>(
        `SELECT id, user_id, organization_id, prompt_summary, status, tool_calls_count,
                steps_json, preview_json, created_at, completed_at
         FROM ai_agent_runs
         WHERE id = $1
           AND user_id = $2
           AND organization_id = $3
         LIMIT 1`,
        [input.runId, auth.user.id, org.id],
      );

      const run = runResult.rows[0];
      if (!run) {
        throw new DomainError(404, 'AGENT_RUN_NOT_FOUND', 'Agent run not found');
      }
      if (run.status !== 'AWAITING_CONFIRMATION' || !run.preview_json) {
        throw new DomainError(409, 'AGENT_RUN_NOT_CONFIRMABLE', 'Agent run is not awaiting confirmation');
      }

      const previewItem = run.preview_json.items.find(
        (item) => item.listingId === input.listingId && item.unit === input.unit,
      );
      if (!previewItem) {
        throw new DomainError(404, 'AGENT_PLAN_ITEM_NOT_FOUND', 'Confirmed listing is not part of the Agent plan');
      }
      if (previewItem.proposedQuantity !== input.requestedQuantity) {
        throw new DomainError(409, 'AGENT_QUANTITY_MISMATCH', 'Confirmed quantity does not match the Agent plan');
      }

      const confirmation = await createConfirmationReference(pool, env, {
        userId: auth.user.id,
        organizationId: org.id,
        listingId: input.listingId,
        requestedQuantity: input.requestedQuantity,
        planId: run.preview_json.planId,
        operation: 'create_reservation_request',
      });

      const agentTokenResult = await signAgentMcpToken(
        {
          userId: auth.user.id,
          sessionId: auth.sessionId,
          organizationId: org.id,
          scopes: [...WRITE_AGENT_SCOPES],
          agentRunId: run.id,
          planId: run.preview_json.planId,
        },
        env,
        deps.jwtConfig.keyRing,
      );

      const mcpClient = mcpClientFactory(env.MCP_INTERNAL_URL, agentTokenResult.token, env.LLM_TIMEOUT_MS);
      const startedAt = Date.now();
      let writeResult: unknown;
      try {
        writeResult = await mcpClient.callTool('create_reservation_request', {
          listingId: input.listingId,
          requestedQuantity: input.requestedQuantity,
          unit: input.unit,
          confirmationReference: confirmation.reference,
          idempotencyKey: input.idempotencyKey,
        });
      } catch (err) {
        const historicalSteps: AgentStep[] = (run.steps_json ?? []).map((step) => ({
          toolName: step.toolName,
          arguments: step.arguments,
          result: step.resultSummary,
          summary: step.resultSummary,
          status: step.status,
          durationMs: step.durationMs,
        }));
        await persistRunTrace(run.id, historicalSteps, 'FAILED', run.preview_json).catch(() => {});
        throw err;
      } finally {
        await mcpClient.close().catch(() => {});
      }

      const writeRecord = asRecord(writeResult);
      const status = writeRecord?.['status'];
      const reservation = writeRecord?.['reservation'];
      if (status !== 'PENDING_DONOR_DECISION' || !reservation) {
        throw new DomainError(502, 'AGENT_WRITE_FAILED', 'The Agent did not receive a pending donor decision');
      }

      const writeStep: AgentStep = {
        toolName: 'create_reservation_request',
        arguments: {
          listingId: input.listingId,
          requestedQuantity: input.requestedQuantity,
          unit: input.unit,
          idempotencyKey: input.idempotencyKey,
        },
        result: writeResult,
        summary: 'Created reservation request after explicit human confirmation',
        status: 'SUCCESS',
        durationMs: Date.now() - startedAt,
      };

      const finalHistory: AgentStep[] = [
        ...(run.steps_json ?? []).map((step) => ({
          toolName: step.toolName,
          arguments: step.arguments,
          result: step.resultSummary,
          summary: step.resultSummary,
          status: step.status,
          durationMs: step.durationMs,
        })),
        writeStep,
      ];

      await persistRunTrace(run.id, finalHistory, 'COMPLETED', run.preview_json);

      return {
        run: {
          id: run.id,
          status: 'COMPLETED',
          promptSummary: run.prompt_summary,
          toolCalls: finalHistory
            .filter((entry) => entry.toolName !== 'tools/list')
            .map((entry) => toContractToolCall(entry)),
          preview: run.preview_json,
          reservation: reservation as Reservation,
          createdAt: run.created_at.toISOString(),
          completedAt: new Date().toISOString(),
        },
        status: 'PENDING_DONOR_DECISION',
      };
    },
  };
}
