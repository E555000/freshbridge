# FreshBridge — Cross-Phase Quality Audit (Phases 0–6)

**Audit Date:** 2026-12-06  
**Scope:** Phases 0 through 6 (`@freshbridge/config`, `@freshbridge/contracts`, `@freshbridge/api`, `@freshbridge/mcp` skeleton, `@freshbridge/web`, `db/`, `infra/`, `docs/`)  
**Authority Checked Against:** [CLAUDE.md](../../CLAUDE.md), [IMPLEMENTATION_PLAN.md](../../IMPLEMENTATION_PLAN.md), [ADR-001](../adr/ADR-001-JWT-Authentication.md), [ADR-002](../adr/ADR-002-Deterministic-Matching-Formula.md)

---

## 1. Automated Verification Snapshot

| Check | Command | Outcome | Scope / Notes |
|---|---|---|---|
| Workspace build | `npm run build` | PASS (exit 0) | Built `config`, `contracts`, `api`, `mcp`, `web` (Vite bundle 393.75 kB) |
| TypeScript strict check | `npm run typecheck` | PASS (exit 0) | `strict: true`, `noUncheckedIndexedAccess: true` |
| ESLint | `npm run lint` | PASS (exit 0) | 0 errors, 0 warnings across `apps` and `packages` |
| Unit & API security/domain tests | `npm test` | PASS (38/38) | `api`: 35/35 (6 suites); `mcp`: 2/2; `web`: 1/1 |
| Secret & prohibited pattern scan | PowerShell `Select-String` | PASS (0 hits) | Zero leaked keys/tokens, zero ORM imports, zero PostGIS/geocoding, zero browser persistent token storage |
| Live Docker Compose + PostgreSQL 18 | `docker compose ps` | DEFERRED / OFFLINE | Verified live in Phases 1 & 2; Docker Desktop engine offline during Phases 3–6 |

---

## 2. Security & Architecture Invariants Audit

| Control | Implementation Evidence | Status |
|---|---|---|
| **RS256 JWT + `jose` (not encryption)** | [tokens.ts](../../apps/api/src/infrastructure/jwt/tokens.ts) enforces `algorithms: ['RS256']`, `typ: 'JWT'`, explicit `kid` lookup, `iss`, `aud = 'freshbridge-api'`, TTL `<= 600s`. | PASS |
| **Minimal JWT claims (no PII/secrets)** | Claims restricted to `iss`, `aud`, `sub`, `iat`, `exp`, `jti`, `sid`, `org_id`, `authz_ver`; asserted in [auth.security.test.ts](../../apps/api/src/modules/auth/auth.security.test.ts). | PASS |
| **Memory-only access JWT in SPA** | [authContext.tsx](../../apps/web/src/lib/auth/authContext.tsx) stores access JWT in React state/ref only; verified `localStorage.length === 0` and `sessionStorage.length === 0` in [App.test.tsx](../../apps/web/src/App.test.tsx). | PASS |
| **Refresh rotation & reuse detection** | [auth.service.ts](../../apps/api/src/modules/auth/auth.service.ts) stores SHA-256 refresh hashes, rotates single-use tokens `FOR UPDATE`, revokes family + session on replay, enforces `Origin` + CSRF checks via [auth.ts](../../apps/api/src/middleware/auth.ts). | PASS |
| **Server-side session & org checks** | `requireAuth` queries `auth_sessions`, `users.status`, `users.authz_version`, `memberships.status`, and `organizations.status` on every protected request. | PASS |
| **Argon2id password hashing** | Configured at `m=19456` (19 MiB), `t=2`, `p=1` in [auth.service.ts](../../apps/api/src/modules/auth/auth.service.ts). | PASS |
| **MCP DB & network isolation** | [apps/mcp](../../apps/mcp) has zero `pg` or `DATABASE_URL` references; [compose.yaml](../../infra/compose.yaml) isolates `db` on `internal: true` `db_net` with no host port mapping. | PASS |
| **Donor-only reservation decision** | [reservations.service.ts](../../apps/api/src/modules/reservations/reservations.service.ts) enforces `orgType === 'BUSINESS'`, owning `donor_org_id`, and `OWNER`/`OPERATOR` role; NGOs get `403 DONOR_DECISION_ONLY`. | PASS |
| **Private pickup masking** | Listing search (`GET /api/v1/listings`) and NGO `GET /api/v1/listings/:id` omit `pickupInstructionsPrivate`; NGO sees it only on `APPROVED`/`COMPLETED` reservations. | PASS |

---

## 3. Domain & Transaction Integrity Audit (FB-01 through FB-10)

| Rule ID | Description | Verification Source | Status |
|---|---|---|---|
| **FB-01** | Unverified Business cannot publish | [listings.test.ts](../../apps/api/src/modules/listings/listings.test.ts) (`403 ORG_NOT_VERIFIED`) | PASS |
| **FB-02** | Prohibited food category rejected | [listings.test.ts](../../apps/api/src/modules/listings/listings.test.ts) (`422 CATEGORY_NOT_PERMITTED` on create & publish) | PASS |
| **FB-03** | Service area proximity (100/70/excluded) | [matching.test.ts](../../apps/api/src/modules/matching/matching.test.ts) | PASS |
| **FB-04** | `KG`/`UNIT` mismatch & missing capacity rejected | [matching.test.ts](../../apps/api/src/modules/matching/matching.test.ts) & [listings.test.ts](../../apps/api/src/modules/listings/listings.test.ts) | PASS |
| **FB-05** | Split allocations stay within bounds | [reservations.test.ts](../../apps/api/src/modules/reservations/reservations.test.ts) | PASS |
| **FB-06** | Concurrent oversubscription rejected atomically | [reservations.test.ts](../../apps/api/src/modules/reservations/reservations.test.ts) (`Promise.all` race -> 201 + 409) | PASS |
| **FB-07** | Only owning donor approves/rejects | [reservations.test.ts](../../apps/api/src/modules/reservations/reservations.test.ts) | PASS |
| **FB-08** | Receipt discrepancy retains unreceived remainder | [receipts.test.ts](../../apps/api/src/modules/receipts/receipts.test.ts) (`DISPUTED`, no auto-release) | PASS |
| **FB-09** | Manual workflow works without LLM/MCP | Confirmed across all UI & API flows (Agent/MCP not yet wired) | PASS |
| **FB-10** | Tenant/organization isolation | Cross-org draft/edit/decision/receipt return `404`; org-scoped queries verified | PASS |

---

## 4. Findings & Actionable Follow-Ups (Before Phase 8 E2E / Phase 12 AWS)

1. **Medium — Live PostgreSQL 18 re-verification for Phases 3–6:**  
   Docker Desktop was offline during Phases 3–6, so tests in `listings.test.ts`, `matching.test.ts`, `reservations.test.ts`, and `receipts.test.ts` executed against deterministic in-memory `Pool` mocks (with simulated `ROLLBACK` snapshots and mutex `FOR UPDATE` locking). Before Phase 8 Playwright E2E, rebuild the Compose stack and run live integration checks against real PostgreSQL 18 (`SELECT ... FOR UPDATE`, constraints, and `node-pg-migrate` up/down).
2. **Low — Duplicate migration/seed artifacts in `db/`:**  
   Both [1700000000001_initial_schema.cjs](../../db/migrations/1700000000001_initial_schema.cjs) and [001_initial_schema.sql](../../db/migrations/001_initial_schema.sql) (and `seed.mjs` + `seed.sql`) exist. Consolidate or document which runner is authoritative in CI/Compose so schema changes never drift between files.
3. **Low — Request-time expiry check on `GET /api/v1/listings/:id`:**  
   `GET /api/v1/listings` and `createReservation` explicitly check `expires_at > NOW()`, whereas `GET /api/v1/listings/:id` relies on `status === 'PUBLISHED'` until the 60s `startExpiryWorker` sweep marks expired rows `EXPIRED`. Adding `expires_at <= NOW()` check in `getListingById` for non-owners closes the 60-second window.
4. **Low — Local HTTP vs HTTPS `__Host-` cookie behavior:**  
   [env.ts](../../apps/api/src/config/env.ts) defaults `COOKIE_SECURE` to `false` when `NODE_ENV !== 'production'`, while `REFRESH_COOKIE_NAME` defaults to `__Host-fb.refresh`. Browser cookie acceptance of `__Host-` on `http://localhost` vs `https://` should be validated explicitly in Phase 8 Playwright E2E and Phase 12 TLS deployment.
## 5. Remediation Re-Verification (2026-12-07)

1. **Live PostgreSQL 18 re-verification — RESOLVED:**  
   The full four-service Compose stack was rebuilt with a clean PostgreSQL volume. Migration up, seed, live donor/NGO workflow, same-key idempotency replay, donor handover, receipt discrepancy, impact, audit, refresh rotation, and refresh-token reuse revocation now pass through Nginx against PostgreSQL 18. Evidence: [phase-0-6-live-integration.md](../test-results/phase-0-6-live-integration.md).
2. **Duplicate migration/seed artifacts — RESOLVED:**  
   [ADR-003](../adr/ADR-003-Database-Migration-Execution.md) makes the SQL migration and SQL seed authoritative. Duplicate `node-pg-migrate` and Node.js seed artifacts were removed. A rollback SQL file and `npm run db:rollback` command were added.
3. **Request-time expiry check — RESOLVED:**  
   Non-owner listing detail now rejects an expired listing immediately, and donor approval rejects an already-expired listing with `409 LISTING_EXPIRED`.
4. **Local HTTP cookie behavior — RESOLVED:**  
   Development now uses `fb.refresh` / `fb.csrf` cookies over HTTP; secure HTTPS deployments automatically use `__Host-fb.refresh` / `__Host-fb.csrf`. Live refresh rotation and reuse revocation were verified through the local Nginx ingress.
5. **Additional Phase 0–6 defects fixed:**  
   Concurrent browser refreshes are single-flight, React Query cache is cleared on principal changes, reservation idempotency is serialized with a transaction advisory lock, NGO capacity/category validation was strengthened, donor handover is now a distinct donor-only workflow, and operational reliability counts only recipient-caused post-approval failures.
6. **Authentication hardening and production startup — RESOLVED:**  
   Logout now requires both a valid access JWT and CSRF/Origin validation, repeated failed logins are rate-limited with a `429` response, and the API was smoke-tested in `NODE_ENV=production` with RSA key files mounted from the ignored `secrets/` directory. Secure `__Host-fb.*` cookie names were observed in production mode; development mode was restored afterward with `fb.*` cookie names.

