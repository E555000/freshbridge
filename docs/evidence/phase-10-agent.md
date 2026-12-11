# Phase 10 Evidence — In-app Agent & Human-Confirmed Write

**Date:** 2026-12-07  
**Status:** **PASS**

## Summary

- The in-app Agent now lives in the API process under `apps/api/src/modules/agent`.
- It uses the official MCP TypeScript SDK client to call the separate MCP service.
- It performs runtime `tools/list` discovery and does not hard-code the tool catalogue.
- It executes a bounded chain of result-dependent tool calls:
  - `search_listings`
  - `get_match_recommendations`
  - `get_recipient_capacity`
  - `propose_split_plan`
- It presents an advisory plan in the UI and waits for explicit human confirmation.
- Only after confirmation does it mint:
  - a one-use, plan-bound confirmation reference
  - a short-lived delegated Agent JWT scoped to `reservation:create`
- It then calls `create_reservation_request` and returns `PENDING_DONOR_DECISION`.
- The donor still independently approves or rejects the resulting request.

## Validation Record

| Check | Result |
|---|---|
| `npm run test --workspace=@freshbridge/api` | 57/57 PASS |
| `npm run test --workspace=@freshbridge/mcp` | 7/7 PASS |
| `npm run test --workspace=@freshbridge/web` | 3/3 PASS |
| `npm run lint` | PASS |
| `npm run typecheck` | PASS |
| `npm run build` | PASS |
| `docker compose -f infra/compose.yaml config --quiet` | PASS |
| `npm audit --omit=dev` | 0 vulnerabilities |

## Key Files

- `apps/api/src/modules/agent/agent.service.ts`
- `apps/api/src/modules/agent/agent.service.test.ts`
- `apps/api/src/modules/agent/agent.routes.ts`
- `apps/api/src/modules/agent/llm-provider.ts`
- `apps/api/src/modules/agent/openai-compatible.provider.ts`
- `apps/api/src/modules/agent/openai-compatible.provider.test.ts`
- `apps/api/src/modules/agent/provider.factory.ts`
- `apps/api/src/modules/agent/mcp-client.ts`
- `apps/api/src/modules/reservations/reservations.service.ts`
- `apps/web/src/features/listings/NgoBrowseDashboard.tsx`
- `apps/web/src/lib/api/client.ts`
- `packages/contracts/src/index.ts`
- `db/migrations/003_agent_run_state.sql`
- `db/migrations/003_agent_run_state_down.sql`
- `infra/compose.yaml`
- `.env.example`

## Safety Properties

- No write occurs before an explicit confirmation click.
- The delegated Agent JWT contains only the scope required for the confirmed operation.
- The confirmation reference is bound to the exact:
  - user
  - organization
  - allocation plan
  - listing
  - quantity
  - unit
  - operation
- The Agent cannot perform donor approval or rejection.
- Tool outputs and user-provided content are treated as untrusted data.
- The donor decision remains an independent donor action.
- The Agent can be disabled without breaking the manual NGO or donor workflows.

## Limitations

- The OpenAI-compatible provider is integration-tested against a local live HTTP endpoint; the team has not yet supplied a real external provider endpoint or API key.
- No AWS resources were created or modified.
