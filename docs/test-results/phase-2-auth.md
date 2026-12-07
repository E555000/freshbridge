# Phase 2 Test Record — Database Migrations, Seeds & JWT Authentication

**Date:** 2026-12-07  
**Environment:** Windows / Docker Engine `29.1.3`, Node `v24.13.0`, PostgreSQL `18-alpine` in Compose  
**Status:** PASS

---

## 1. Schema Migration
- Files:
  - [`db/migrations/001_initial_schema.sql`](../../db/migrations/001_initial_schema.sql)
  - [`db/migrations/002_audit_append_only.sql`](../../db/migrations/002_audit_append_only.sql)
- Applied via: `docker compose cp` + `psql` with `ON_ERROR_STOP=1`
- **27 tables created** (all core domain + Agent/MCP tables, including `handover_confirmations`):
  `service_areas`, `service_area_adjacencies`, `food_policy_versions`, `food_categories`,
  `users`, `organizations`, `memberships`, `organization_verifications`,
  `auth_sessions`, `refresh_tokens`, `recipient_capabilities`, `category_capacity`,
  `listings`, `media_objects`, `listing_media`, `match_recommendations`, `match_factors`,
  `reservations`, `handover_confirmations`, `receipt_confirmations`, `traceability_events`,
  `ai_agent_runs`, `allocation_plans`, `allocation_plan_items`, `confirmation_references`,
  `mcp_access_tokens`, `mcp_tool_invocations`
- All constraints, indexes, FK relationships, and the append-only audit trigger were verified in the DB container.

## 2. Synthetic Seed Data
- File: [`db/seeds/seed.sql`](../../db/seeds/seed.sql)
- **5 synthetic users** seeded (never use real personal data in development):
  - `donor@freshmart.example` — OWNER of verified BUSINESS org
  - `unverified@bakery.example` — OWNER of UNVERIFIED BUSINESS org
  - `ngo@hopekitchen.example` — OPERATOR of verified NGO org
  - `ngo@northside.example` — OWNER of verified NGO org
  - `admin@freshbridge.example` — platform admin (no org)
- **4 organizations**, **3 service areas**, **5 food categories**, **recipient capabilities & capacities** seeded.
- Password for all: `FreshBridge!Demo2026` (Argon2id m=19456,t=2,p=1; never commit real credentials).

## 3. Unit Tests (in-memory, no DB)
Current `npm test` totals:

- API: 42 tests
- MCP: 2 tests
- Web: 3 tests
- **Total: 47 tests, 0 failures**

Security tests covered:
- Argon2id hash/verify
- Minimal JWT claims (no PII/pickup data in payload)
- Valid JWT → 200 on `/api/v1/auth/me`
- Tampered signature → 401
- Expired JWT → 401 (rejected at verification)
- Wrong audience (`freshbridge-mcp`) → 401
- `alg=none` → 401 (`Invalid JWT algorithm`)
- Unknown `kid` → 401 (`Unknown JWT kid`)
- Revoked session → 401
- Disabled user → 401
- Removed membership → 403
- Missing CSRF cookie on `/refresh` → 403 (`CSRF_INVALID`)
- Forbidden `Origin` on `/logout` → 403 (`ORIGIN_FORBIDDEN`)
- Missing access JWT on `/logout` → 401
- Authenticated logout with valid CSRF + access JWT → 204
- Repeated failed logins from one IP → 429 after the configured limit

## 4. Live Integration Tests (against running Compose stack)

### Login
- `POST /api/v1/auth/login` with correct credentials → `HTTP 200`, RS256 access JWT returned, CSRF token set.
- Access JWT payload contains only: `sid`, `org_id`, `authz_ver`, `iss`, `aud`, `sub`, `jti`, `iat`, `exp` — **no email, no password, no PII**.
- Refresh cookie: `HttpOnly; SameSite=Lax; Path=/`.

### Wrong credentials
- Wrong password → `HTTP 401`, code `INVALID_CREDENTIALS`, same generic message (account enumeration safe).
- Non-existent user → `HTTP 401`, code `INVALID_CREDENTIALS`, same generic message.

### Auth middleware
- `GET /api/v1/auth/me` with valid token → `HTTP 200`, user + org + sessionId returned.
- `GET /api/v1/auth/me` with no token → `HTTP 401`, `UNAUTHORIZED`.
- `GET /api/v1/auth/me` with `alg=none` token → `HTTP 401`, `INVALID_TOKEN`.

### CSRF / Origin guards
- `POST /api/v1/auth/logout` without CSRF cookie/header → `HTTP 403`, `CSRF_INVALID`.
- `POST /api/v1/auth/refresh` without CSRF → `HTTP 403`, `CSRF_INVALID`.
- Request from `https://evil.example` with valid CSRF cookie → `HTTP 403`, `ORIGIN_FORBIDDEN`.

## 5. Refresh tokens
- Stored only as SHA-256 hash in `refresh_tokens` table; raw token only sent in `HttpOnly` cookie.
- Reuse detection: consuming an already-consumed token revokes entire family + session, returning `HTTP 401`.
- Rotation: each `/refresh` call issues a new token and marks the old one `consumed_at`.
