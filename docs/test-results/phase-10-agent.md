# Phase 10 Test Record — In-app Agent & Human-Confirmed Write

**Date:** 2026-12-07  
**Environment:** Local Node 24 / Vitest 5.1.2, official MCP TypeScript SDK `1.32.2`, React Query 5  
**Status:** **PASS — 57 API tests, 7 MCP tests, 3 web tests**

## 1. Implemented Components

- **Agent service:** `apps/api/src/modules/agent/agent.service.ts`
- **Agent routes:** `apps/api/src/modules/agent/agent.routes.ts`
- **LLM provider interface:** `apps/api/src/modules/agent/llm-provider.ts`
- **Mock LLM provider:** `apps/api/src/modules/agent/llm-provider.ts`
- **OpenAI-compatible LLM provider:** `apps/api/src/modules/agent/openai-compatible.provider.ts`
- **Provider factory:** `apps/api/src/modules/agent/provider.factory.ts`
- **MCP client wrapper:** `apps/api/src/modules/agent/mcp-client.ts`
- **Agent UI:** `apps/web/src/features/listings/NgoBrowseDashboard.tsx`
- **Agent run trace schema:** `db/migrations/003_agent_run_state.sql`
- **Confirmation operation binding:** `db/migrations/003_agent_run_state.sql`
- **Reservation confirmation hook:** `apps/api/src/modules/reservations/reservations.service.ts`

## 2. Agent Loop

The in-app Agent now performs a bounded, result-dependent tool-calling sequence:

1. Connects to the MCP service with a short-lived delegated Agent JWT.
2. Discovers the runtime MCP tool catalogue via `tools/list`.
3. Calls `search_listings`.
4. Reads the first result and calls `get_match_recommendations` for that listing.
5. Reads the match result and calls `get_recipient_capacity`.
6. Calls `propose_split_plan`.
7. Persists the advisory plan and returns `AWAITING_CONFIRMATION`.
8. Presents the exact plan in the UI.
9. Requires an explicit confirmation click.
10. Only then mints:
    - a one-use confirmation reference
    - a short-lived Agent JWT with only `reservation:create`
11. Calls `create_reservation_request`.
12. Returns `PENDING_DONOR_DECISION`.

## 3. Dynamic Tool Discovery

- The Agent does not hard-code the MCP tool catalogue.
- It calls runtime `tools/list` on every run.
- Only tools returned by MCP are eligible for execution.
- The write tool is excluded from the read-only discovery phase.
- A runtime trace of every tool call is persisted in `ai_agent_runs.steps_json`.

## 4. Provider Adapters

- **Provider-neutral interface:** `LLMProvider`
- **Deterministic mock provider:** `MockLLMProvider`
- **Concrete OpenAI-compatible provider:** `OpenAICompatibleLLMProvider`
- **Factory:** `createLLMProvider(env)`
- Configuration:
  - `LLM_PROVIDER`
  - `LLM_MODEL`
  - `LLM_BASE_URL`
  - `LLM_API_KEY`
  - `LLM_TIMEOUT_MS`
  - `AGENT_MAX_STEPS`

## 5. Human-Confirmed Write Path

- The UI shows:
  - the exact listing
  - donor organization
  - recipient organization
  - proposed quantity
  - unit
  - deadline
  - explicit warning text
- No reservation is created before the user clicks **Confirm Reservation Request**.
- On confirmation, the API creates a short-lived one-use reference bound to:
  - user
  - organization
  - allocation plan
  - listing
  - quantity
  - unit
  - operation
- The reference is consumed in the same transaction as the reservation hold and audit event.
- The delegated Agent JWT is scoped to `reservation:create` only.
- The donor still independently approves or rejects the request.

## 6. Automated Tests

```bash
npm run test --workspace=@freshbridge/api
npm run test --workspace=@freshbridge/mcp
npm run test --workspace=@freshbridge/web
npm run lint
npm run typecheck
npm run build
docker compose -f infra/compose.yaml config --quiet
npm audit --omit=dev
```

Observed results:

```text
API:    57/57 tests passed
MCP:     7/7 tests passed
Web:     3/3 tests passed
Lint:    0 errors
Typecheck: success
Build:   success
Compose config: valid
npm audit: 0 vulnerabilities
```

## 7. Covered Acceptance Criteria

- MCP-09: `tools/list` is discovered dynamically at runtime.
- MCP-10: at least two chained tool calls occur, with the first result influencing the next call.
- MCP-11: no write occurs before the confirmation click.
- MCP-12: the confirmation reference is one-use and plan-bound.
- MCP-13: the create request returns `PENDING_DONOR_DECISION`, not approval.
- FB-09: the Agent performs the full discovery, planning, and human-confirmed write workflow.
- The donor remains the only principal who may approve or reject the request.

## 8. Notes

- The Agent uses the official MCP TypeScript SDK client.
- The MCP service remains the only tool interface used by the Agent.
- The Agent does not call domain services directly for tool tasks.
- Manual NGO and donor workflows remain usable if the Agent is unavailable.
- No AWS resources were created or modified.
