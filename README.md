# FreshBridge

FreshBridge is a Business-to-Verified-NGO surplus food redistribution platform for the CSE363 Cloud Computing project.

Repository: <https://github.com/Mustafa700aa/freshbridge>

This repository contains:

- a React 19 + Vite single-page application (`apps/web`);
- an Express 5 modular-monolith API (`apps/api`);
- an MCP server built on the official MCP TypeScript SDK Streamable HTTP transport (`apps/mcp`);
- a PostgreSQL 18 database;
- Nginx as the only public ingress;
- Docker Compose orchestration.

The API owns all business rules and database access. The React application never talks to PostgreSQL, and the MCP service has no database connection; it reaches the API exclusively through authenticated HTTP and MCP tool calls.

## Architecture

```text
Browser ──► Nginx (only public ingress)
              ├── /        ──► React SPA (static)
              ├── /api/... ──► Express API ──► PostgreSQL
              └── /mcp/... ──► MCP server ──► Express API (delegated JWTs)
```

- **API** — modular monolith: auth, organizations, listings, matching, reservations, receipts/impact, audit, media, and the in-app Agent.
- **MCP** — five real-data tools over Streamable HTTP with per-call authentication, scopes, and organization isolation.
- **Web** — donor and NGO workflows plus the human-confirmed Agent surface.
- **DB** — PostgreSQL 18 with an append-only audit trail.
- **Nginx** — reverse proxy and static SPA host; the only container with published ports.

## Current status

**Phases 0–11 are implemented and verified — all PASS.** See the full ledger with evidence links in [`docs/IMPLEMENTATION_STATUS.md`](docs/IMPLEMENTATION_STATUS.md).

- repository scaffolding, health vertical slice, and live four-service Compose verification;
- migrations, synthetic seeds, Argon2id login, RS256 access JWTs, refresh rotation and reuse detection;
- organizations, verification review, listings, and private pickup masking;
- hard eligibility gates and deterministic five-factor matching;
- atomic reservation holds, idempotency, donor decisions, and expiry;
- donor handover, recipient receipt confirmation, dispute handling, impact summaries, and audit events;
- backend-mediated, versioned listing media with organization-scoped access control;
- Playwright E2E coverage for donor and NGO workflows;
- **Phase 9** — official MCP TypeScript SDK server with opaque external tokens (HMAC-hashed, scoped, expiring, revocable) and internal Agent RS256 JWTs (`aud=freshbridge-mcp`), five real-data tools, per-call authorization and tool-call audit records;
- **Phase 10** — in-app Agent with runtime `tools/list` discovery, a bounded result-dependent tool loop, a provider-neutral LLM adapter (mock and OpenAI-compatible), advisory plan preview, explicit human confirmation, a one-use plan-bound confirmation reference, and a short-lived delegated `reservation:create` JWT;
- **Phase 11** — Docker hardening (non-root uid 1000, read-only root filesystems, CPU/memory limits, health checks, restart policies, PostgreSQL persistence) plus a measured B0/B1/B2 build experiment on linux/amd64.

Phases 12–14 remain: AWS deployment, operations, interoperability, and final submission.

## Requirements

- Node.js 24 or later
- npm 11
- Docker Desktop or Docker Engine with Compose v2

The local toolchain intentionally uses Node 24 even though the plan describes Node 26 as the target baseline. This is a documented compatibility deviation.

## Local development setup

Install dependencies:

```bash
npm ci
```

Start PostgreSQL, API, MCP, and Nginx:

```bash
docker compose -f infra/compose.yaml up --build -d
```

Apply the authoritative schema and synthetic seed:

```bash
npm run db:migrate
npm run db:seed
```

Check service health:

```bash
curl http://localhost/health/ready
```

The SPA is served at:

```text
http://localhost/
```

The API is reverse-proxied at `/api`, and the MCP endpoint is reverse-proxied at `/mcp`.

## Synthetic accounts

All data is synthetic. The password for every seeded account is:

```text
FreshBridge!Demo2026
```

| Account | Email | Role |
|---|---|---|
| FreshMart Grocer | `donor@freshmart.example` | Verified Business owner |
| Unverified Bakery | `unverified@bakery.example` | Unverified Business owner |
| Hope Kitchen NGO | `ngo@hopekitchen.example` | Verified NGO operator |
| Northside Relief NGO | `ngo@northside.example` | Verified NGO owner |
| Platform admin | `admin@freshbridge.example` | Platform administrator |

Never add real personal data, real credentials, AWS keys, LLM keys, or MCP tokens to this repository.

## Common commands

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run test:e2e
npm run db:migrate
npm run db:rollback
npm run db:seed
npm run verify:local
npm run verify:phase11
npm run docker:experiment
```

- `db:rollback` is destructive and must only be used on a dedicated development database.
- `verify:local` runs the complete live donor/NGO workflow against the running Compose stack.
- `verify:phase11` checks the hardening invariants (non-root uid, read-only filesystem, health checks, restart policies, persistence) of a running stack.
- `docker:experiment` measures the B0/B1/B2 API image variants (size and cold/warm build times).

## MCP service and the in-app Agent

The MCP service (`apps/mcp`) exposes five real-data tools over Streamable HTTP, always behind Nginx at `/mcp`:

- `search_listings`
- `get_match_recommendations`
- `get_recipient_capacity`
- `propose_split_plan`
- `create_reservation_request`

Two client types are supported:

- **External agents** authenticate with opaque MCP tokens that are HMAC-hashed at rest and carry scopes, expiry, and revocation. Every tool call is authorized per scope and organization, and every call is recorded as an audit event.
- **The in-app Agent** authenticates with short-lived internal RS256 JWTs (`aud=freshbridge-mcp`).

The in-app Agent (Phase 10) discovers the tool catalogue dynamically via `tools/list` on every run, then performs a bounded, result-dependent loop (`search_listings` → `get_match_recommendations` → `get_recipient_capacity` → `propose_split_plan`). The resulting plan is **advisory only**: no write occurs until the user explicitly confirms it in the UI. Confirmation consumes a one-use, plan-bound reference and mints a short-lived delegated JWT scoped to `reservation:create` only; the reservation is created as `PENDING_DONOR_DECISION`, leaving the donor as the sole approver. The LLM is provider-neutral (deterministic mock or any OpenAI-compatible endpoint) and the full tool-call trace is persisted in `ai_agent_runs.steps_json`.

## Docker hardening and measured experiment (Phase 11)

All application images are hardened: they run as non-root (uid/gid 1000), use read-only root filesystems with a writable `/tmp`, have CPU/memory limits, health checks, and restart policies; PostgreSQL data persists across container recreation, and MCP access through Nginx was verified with a real SDK client.

Measured on linux/amd64 (Docker 29.10.2), commit `43e56e8`:

| Variant | Description | Cold build | Warm build | Image size | UID:GID | Health |
|---|---|---:|---:|---:|---|---|
| B0 | Single-stage API baseline | 20.32s | 0.39s | 454.87 MiB | 1000:1000 | healthy |
| B1 | Multi-stage build | 13.13s | 0.41s | 285.74 MiB | 1000:1000 | healthy |
| B2 | Multi-stage + cache mounts | 14.44s | 0.77s | 285.64 MiB | 1000:1000 | healthy |

The multi-stage variants (B1/B2) reduce image size by **37%** versus the single-stage baseline (B0) while keeping identical runtime hardening. Full raw data: [`docs/evidence/phase-11-docker-experiment/`](docs/evidence/phase-11-docker-experiment/README.md); VPS reproduction steps: [`docs/runbooks/phase-11-vps-experiment.md`](docs/runbooks/phase-11-vps-experiment.md).

## JWT keys

In development, the API can create an ephemeral RSA key pair when no key files are configured.

For production or persistent local testing, generate protected key files:

```bash
mkdir -p secrets
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out secrets/jwt-private.pem
openssl pkey -in secrets/jwt-private.pem -pubout -out secrets/jwt-public.pem
```

Then set the following environment values for the API:

```dotenv
NODE_ENV=production
COOKIE_SECURE=true
JWT_PRIVATE_KEY_PATH=/run/secrets/jwt-private.pem
JWT_PUBLIC_KEY_PATH=/run/secrets/jwt-public.pem
```

The `secrets/` directory and `*.pem` files are ignored by Git and Docker images. `infra/compose.yaml` mounts the repository-root `secrets/` directory into `/run/secrets` by default; override `JWT_KEYS_DIR` only if your keys live elsewhere.

## Security notes

- Access JWTs are RS256-signed, include minimal claims, and have a maximum lifetime of 10 minutes.
- The browser stores the access JWT only in memory.
- Refresh tokens are opaque, hashed in PostgreSQL, rotated on every use, and transported in an HttpOnly cookie.
- Refresh/logout requests require CSRF and Origin validation.
- Password hashes use Argon2id.
- Cross-organization resources return `404` rather than revealing their existence.
- Private pickup instructions are exposed only to the donor or after reservation approval.

## Listing media and S3-compatible storage

FreshBridge now stores listing media through a backend-mediated object-storage interface.

Local development uses an in-memory, versioned S3-compatible adapter:

```dotenv
S3_STORAGE_MODE=memory
```

This adapter supports:

- opaque object keys;
- upload and replacement;
- version history;
- retrieval of prior versions;
- short-lived presigned-style download URLs;
- organization-scoped access checks.

For a real AWS S3 deployment, set:

```dotenv
S3_STORAGE_MODE=aws
S3_BUCKET=<private-bucket-name>
S3_OBJECT_PREFIX=freshbridge/
AWS_REGION=<actual-region>
```

The AWS adapter uses the official AWS SDK v3 `S3Client`, requests SSE-S3 (`AES256`), and never embeds static credentials. In the deployed environment it should use the EC2 instance profile.

Supported media types:

- `image/png`
- `image/jpeg`
- `image/webp`
- `application/pdf`

The API validates:

- organization ownership;
- listing ownership;
- file signature;
- MIME type;
- file size;
- opaque object-key generation;
- same-transaction audit logging.

The same key can be replaced with a new version, and previous versions remain retrievable through `GET /api/v1/media/:id/versions`.

## Documentation

- Implementation plan: [`IMPLEMENTATION_PLAN.md`](IMPLEMENTATION_PLAN.md)
- Status ledger: [`docs/IMPLEMENTATION_STATUS.md`](docs/IMPLEMENTATION_STATUS.md)
- JWT decision: [`docs/adr/ADR-001-JWT-Authentication.md`](docs/adr/ADR-001-JWT-Authentication.md)
- Matching formula: [`docs/adr/ADR-002-Deterministic-Matching-Formula.md`](docs/adr/ADR-002-Deterministic-Matching-Formula.md)
- Migration authority: [`docs/adr/ADR-003-Database-Migration-Execution.md`](docs/adr/ADR-003-Database-Migration-Execution.md)
- Stack compatibility: [`docs/adr/ADR-004-Implementation-Stack-Compatibility.md`](docs/adr/ADR-004-Implementation-Stack-Compatibility.md)
- REST contract: [`docs/openapi.yaml`](docs/openapi.yaml)
- Phase test evidence: [`docs/test-results/`](docs/test-results/)
- Phase runbooks: [`docs/runbooks/`](docs/runbooks/)
- Docker experiment evidence: [`docs/evidence/phase-11-docker-experiment/README.md`](docs/evidence/phase-11-docker-experiment/README.md)
