# Phase 9 Evidence — MCP Server & Credential Validation

**Date:** 2026-12-07  
**Status:** **PASS**

## Summary

- The MCP service now uses the official `@modelcontextprotocol/sdk` Streamable HTTP transport at `POST /mcp`.
- Five tools are registered and reachable through `initialize`, `tools/list`, and `tools/call`.
- External Claude/Codex tokens are opaque, HMAC-hashed, scope-limited, expiring, and revocable.
- Internal Agent credentials are RS256 JWTs with `aud=freshbridge-mcp`, strict algorithm/issuer/audience/key-ID validation, and database-backed principal/session checks.
- The MCP service has no database credentials and no PostgreSQL network access; all domain work is delegated to the API bridge.
- Read-only external tokens cannot call the create tool.
- Every tool call is audited in `mcp_tool_invocations` with a hashed input digest, outcome, duration, and correlation ID.

## Validation Record

| Check | Result |
|---|---|
| `npm run test --workspace=@freshbridge/api` | 53/53 PASS |
| `npm run test --workspace=@freshbridge/mcp` | 7/7 PASS |
| `npm run test --workspace=@freshbridge/web` | 3/3 PASS |
| `npm run lint` | PASS |
| `npm run typecheck` | PASS |
| `npm run build` | PASS |
| `docker compose -f infra/compose.yaml config --quiet` | PASS |

## Key Files

- `apps/mcp/src/app.ts`
- `apps/mcp/src/server.ts`
- `apps/mcp/src/app.test.ts`
- `apps/api/src/modules/mcp/mcp-token.service.ts`
- `apps/api/src/modules/mcp/mcp.routes.ts`
- `apps/api/src/modules/mcp/mcp.routes.test.ts`
- `apps/api/src/app.ts`
- `infra/compose.yaml`
- `.env.example`

## Limitations

- The full human-confirmed write path and Agent orchestration are intentionally deferred to Phase 10.
- No AWS resources were created or modified.
