# Phase 9 Test Record — MCP Server & Credential Validation

**Date:** 2026-12-07  
**Environment:** Local Node 24 / Vitest 5.1.2, official MCP TypeScript SDK `1.32.2`  
**Status:** **PASS — 53 API tests, 7 MCP tests, 3 web tests**

## 1. Implemented Components

- **MCP service:** `apps/mcp/src/app.ts`
- **MCP token service:** `apps/api/src/modules/mcp/mcp-token.service.ts`
- **MCP API bridge:** `apps/api/src/modules/mcp/mcp.routes.ts`
- **API app wiring:** `apps/api/src/app.ts`
- **Reservation confirmation hook:** `apps/api/src/modules/reservations/reservations.service.ts`

## 2. MCP Protocol Surface

- Official MCP TypeScript SDK `@modelcontextprotocol/sdk` `1.32.2`
- Streamable HTTP transport at `POST /mcp`
- Stateless JSON response mode (`enableJsonResponse: true`)
- Supported methods:
  - `initialize`
  - `tools/list`
  - `tools/call`
- Missing `Accept: application/json, text/event-stream` or `Content-Type: application/json` is rejected by the SDK transport.

## 3. Tools

| Tool | Scope | Type |
|---|---|---|
| `search_listings` | `listings:read` | Read |
| `get_match_recommendations` | `matches:read` | Read |
| `get_recipient_capacity` | `capacity:read` | Read |
| `propose_split_plan` | `allocations:propose` | Read / analysis |
| `create_reservation_request` | `reservation:create` | Create |

All tool handlers call the API bridge under `/api/v1/mcp/tools/*`; the MCP service itself has **no database connection string** and no PostgreSQL network access.

## 4. Authentication and Authorization

- **External Claude/Codex tokens:**
  - Opaque `fbmcp_…` personal-access tokens.
  - HMAC-SHA-256 hashed with `MCP_TOKEN_HASH_PEPPER`.
  - Stored only as a hash in `mcp_access_tokens`.
  - Support scopes, expiry, and immediate revocation.
- **Internal Agent tokens:**
  - RS256 JWTs with `aud=freshbridge-mcp`.
  - Strict `alg=RS256`, issuer, audience, `kid`, `jti`, and expiry validation.
  - Principal/session/membership status is rechecked against the database before any tool call.
- **Per-call checks:**
  - Missing/invalid Bearer → 401.
  - Insufficient scope → 403.
  - Organization context is always derived from the verified credential; tool input can never override `organization_id` or `user_id`.
  - A read-only external token cannot call `create_reservation_request`.
- **Origin validation:**
  - `MCP_ALLOWED_ORIGINS` is enforced; no wildcard CORS is used.
- **Audit logging:**
  - Every tool call records tool name, principal ID, organization ID, SHA-256 input digest, outcome, duration, and correlation ID in `mcp_tool_invocations`.
  - Raw tokens and confirmation references are never logged.

## 5. Automated Tests

```bash
npm run test --workspace=@freshbridge/api
npm run test --workspace=@freshbridge/mcp
npm run test --workspace=@freshbridge/web
npm run lint
npm run typecheck
npm run build
docker compose -f infra/compose.yaml config --quiet
```

Observed results:

```text
API:    53/53 tests passed
MCP:     7/7 tests passed
Web:     3/3 tests passed
Lint:    0 errors
Typecheck: success
Build:   success
Compose config: valid
```

## 6. Covered Acceptance Criteria

- MCP-01: Official SDK Streamable HTTP server.
- MCP-02: External opaque token issuance, HMAC hashing, scopes, expiry, revocation.
- MCP-03: Internal Agent RS256 JWT verification with distinct MCP audience.
- MCP-04: Five real-data tools with typed input schemas and structured output.
- MCP-05: Per-call auth, scope, and organization isolation.
- MCP-06: Missing/invalid Bearer → 401; insufficient scope → 403.
- MCP-07: Read-only external token cannot invoke the create tool.
- MCP-08: Tool-call audit records are persisted without logging secrets.

## 7. Notes and Next Steps

- `create_reservation_request` is implemented and scope-gated, but the full human-confirmed UI flow and Agent orchestration are Phase 10 work.
- Cross-organization access is structurally denied because organization context is always taken from the verified credential and the underlying domain services enforce ownership.
- No AWS resources were created or modified.
