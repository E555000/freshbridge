# Phase 1 Test Record — Monorepo Scaffold & Health Vertical Slice

**Date:** 2026-11-30  
**Environment:** Windows local Docker Engine `29.1.3` / Compose `v5.0.1`, Node `v24.13.0`, npm `11.6.2`  
**Status:** PASS

## 1. Workspace Build, Typecheck, Lint, and Unit Tests
Commands executed:
```bash
npm run build
npm run typecheck
npm run lint
npm test
```

Observed results:
- `@freshbridge/config`: `tsc` build passed.
- `@freshbridge/contracts`: `tsc` build passed.
- `@freshbridge/api`: `tsc` build & typecheck passed; Vitest `4/4` tests passed (`src/app.test.ts`).
- `@freshbridge/mcp`: `tsc` build & typecheck passed; Vitest `2/2` tests passed (`src/app.test.ts`).
- `@freshbridge/web`: `tsc --noEmit` & `vite build` passed; Vitest `1/1` test passed (`src/App.test.tsx`).
- `eslint apps packages`: exited 0 with 0 errors.

## 2. Docker Compose Config & Multi-Service Startup
Commands executed:
```bash
docker compose -f infra/compose.yaml config --quiet
docker compose -f infra/compose.yaml up --build -d
docker compose -f infra/compose.yaml ps
```

Observed running services:
- `infra-db-1` (`postgres:18-alpine`): `healthy`, port `5432/tcp` internal only (`db_net`).
- `infra-api-1` (`infra-api`): `healthy`, port `3000/tcp` internal only (`edge`, `db_net`).
- `infra-mcp-1` (`infra-mcp`): `healthy`, port `4000/tcp` internal only (`edge`).
- `infra-nginx-1` (`infra-nginx`): `healthy`, host-published `0.0.0.0:80->80/tcp` (`edge`).

## 3. Live HTTP Verification via Nginx Ingress
- `GET http://localhost/health/live` -> `HTTP 200` (`{"status":"ok","service":"freshbridge-api",...}`)
- `GET http://localhost/health/ready` -> `HTTP 200` (`{"status":"ok","service":"freshbridge-api",...,"checks":{"database":"up"}}`)
- `POST http://localhost/mcp` (unauthenticated) -> `HTTP 401` (`{"error":{"code":"UNAUTHORIZED",...}}`)
- `GET http://localhost/` -> `HTTP 200` (React SPA `index.html`)

## 4. Database Unreachability Readiness Check
- Stopped `db` (`docker compose -f infra/compose.yaml stop db`):
  - `GET http://localhost/health/ready` -> `HTTP 503` (`{"status":"unavailable",...,"checks":{"database":"down"}}`)
- Restarted `db` (`docker compose -f infra/compose.yaml start db`):
  - `GET http://localhost/health/ready` -> `HTTP 200` (`{"status":"ok",...,"checks":{"database":"up"}}`)
