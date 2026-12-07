# Phase 0–6 Live Integration Test Record

**Date:** 2026-12-07  
**Environment:** Windows local Docker Engine `29.1.3`, Compose project `infra`, PostgreSQL `18-alpine`, Node.js `v24.13.0`, npm `11.6.2`  
**Source code verified:** Commit `4b5c54e` (`Enforce append-only audit events and record live verification`). This evidence file was updated after that source commit.  
**Result:** **PASS — 40/40 live checks**

## 1. Commands executed

```bash
docker compose -f infra/compose.yaml down --volumes --remove-orphans
docker compose -f infra/compose.yaml up --build -d
npm run db:migrate
npm run db:seed
npm run verify:local
npm run lint
npm run typecheck
npm test
npm run build
npm audit
docker compose -f infra/compose.yaml ps
```

Migration rollback was additionally verified on a dedicated disposable database:

```bash
# create freshbridge_migration_test
# apply 001_initial_schema.sql + 002_audit_append_only.sql
# verify 27 public tables and 2 audit-protection trigger events
# apply 002_audit_append_only_down.sql + 001_initial_schema_down.sql
# verify 0 public tables
# drop freshbridge_migration_test
```

Observed rollback result:

```text
tables = 27
audit_triggers = 2
remaining_tables = 0
```

## 2. Automated verification snapshot

| Check | Result |
|---|---|
| ESLint | PASS, 0 errors |
| Strict TypeScript checks, all workspaces | PASS |
| Unit/component tests | PASS, 52/52 (API 47, MCP 2, Web 3) |
| Workspace build | PASS (contracts, config, API, MCP, web) |
| `npm audit` | 0 vulnerabilities |
| Compose configuration | PASS |
| Compose service health | db, api, mcp, nginx all healthy |
| SPA through Nginx | HTTP 200 |
| API readiness through Nginx | HTTP 200, database `up` |
| Production API startup with mounted RSA keys | PASS |
| Secure production cookie names | `__Host-fb.refresh`, `__Host-fb.csrf` |
| Development cookie names after restoration | `fb.refresh`, `fb.csrf` |
| PostgreSQL persistence after DB container recreation | PASS |
| Migration up on clean database | PASS, 27 tables |
| Migration down on dedicated database | PASS, 0 tables |
| Append-only audit enforcement | PASS, UPDATE and DELETE rejected by PostgreSQL trigger |

## 3. Live workflow checks (40/40 PASS)

The reusable verifier is [scripts/verify-phase1-6.mjs](../../scripts/verify-phase1-6.mjs).

```text
PASS health readiness — API and database are reachable
PASS protected route rejects missing JWT — HTTP 401
PASS login donor@freshmart.example — HTTP 200
PASS login unverified@bakery.example — HTTP 200
PASS login ngo@hopekitchen.example — HTTP 200
PASS initial NGO impact summary — HTTP 200
PASS catalog categories — 5 categories
PASS seed categories — PRODUCE and excluded category found
PASS catalog service areas — 3 areas
PASS NGO capabilities refreshed for live test window — HTTP 200
PASS prohibited category rejected — HTTP 422 CATEGORY_NOT_PERMITTED
PASS unverified donor can draft listing — HTTP 201
PASS unverified donor cannot publish — HTTP 403 ORG_NOT_VERIFIED
PASS verified donor creates draft — HTTP 201
PASS verified donor publishes listing — HTTP 200
PASS private pickup instructions hidden from NGO listing detail — field absent
PASS donor uploads synthetic media object — HTTP 201
PASS media replacement creates a second version — HTTP 200
PASS media version history is available — 2 versions
PASS prior media version can be retrieved — HTTP 200
PASS media presigned URL is short-lived — HTTP 200
PASS NGO deterministic matches
PASS created listing is eligible for NGO
PASS NGO creates quantity hold — HTTP 201 PENDING_DONOR_DECISION
PASS concurrent same-key requests replay one reservation — HTTP 200 + HTTP 200
PASS donor sees pending request — reservation visible to donor
PASS NGO cannot approve its own request — HTTP 403 DONOR_DECISION_ONLY
PASS donor approves request — HTTP 200 APPROVED
PASS approval reveals private pickup instructions to recipient — field present
PASS recipient receipt rejected before donor handover — HTTP 409 HANDOVER_NOT_CONFIRMED
PASS donor confirms handover — HTTP 201
PASS duplicate handover rejected — HTTP 409 DUPLICATE_HANDOVER
PASS recipient receipt discrepancy retained without release — HTTP 201 DISPUTED
PASS impact uses recipient-confirmed quantity — confirmedKgDelta=10.5
PASS organization audit trail contains workflow events
PASS login sets refresh and CSRF cookies — HttpOnly refresh cookie present
PASS refresh rotation succeeds once — HTTP 200
PASS refresh-token reuse revokes session — HTTP 401 REFRESH_TOKEN_REUSE
PASS revoked session invalidates previously issued access JWT — HTTP 401
PASS authenticated logout revokes session — HTTP 204
```

## 4. Persistence and container cooperation evidence

- `infra-db-1`, `infra-api-1`, `infra-mcp-1`, and `infra-nginx-1` all reported `healthy`.
- Only Nginx published a host port (`80/tcp`); API, MCP, and PostgreSQL had no host port mappings.
- A synthetic `PERSISTENCE-CHECK` service-area row survived `docker compose up -d --force-recreate db` and was then removed.
- PostgreSQL rejected direct `UPDATE` and `DELETE` statements against `traceability_events` with the append-only trigger error.
- `GET http://localhost/` returned the built SPA.
- `GET http://localhost/health/ready` returned:

```json
{
  "status": "ok",
  "service": "freshbridge-api",
  "checks": { "database": "up" }
}
```

## 5. Production startup smoke test

A local RSA key pair was generated under the Git-ignored `secrets/` directory and mounted read-only into the API container.

The API was then started with:

```dotenv
NODE_ENV=production
COOKIE_SECURE=true
JWT_PRIVATE_KEY_PATH=/run/secrets/jwt-private.pem
JWT_PUBLIC_KEY_PATH=/run/secrets/jwt-public.pem
```

Observed results:

- API container: `healthy`.
- `GET /health/ready` through Nginx: `HTTP 200`, database `up`.
- Login response: `HTTP 200`.
- Secure cookie names returned: `__Host-fb.refresh` and `__Host-fb.csrf`.
- After restoring development mode, cookie names returned: `fb.refresh` and `fb.csrf`.

The default Compose secret bind path was corrected from `./secrets` to `../secrets` so it resolves relative to `infra/compose.yaml` to the repository-root `secrets/` directory.

## 6. Verifier and follow-up

- **Verifier:** Claude Code on behalf of the FreshBridge team.
- **Follow-up:** Phase 0 was subsequently closed as `PASS` by explicit team instruction; individual student names are deferred to final submission. Closure evidence: [phase-0-closure.md](../evidence/phase-0-closure.md).
- No AWS resources were created or modified during this record.
