# FreshBridge

FreshBridge is a Business-to-Verified-NGO surplus food redistribution platform for the CSE363 Cloud Computing project. This repository contains:

- a React 19 + Vite single-page application;
- an Express 5 modular-monolith API;
- a PostgreSQL 18 database;
- a separate MCP service skeleton (Phase 9 will replace it with the official MCP SDK transport);
- Nginx as the only public ingress;
- Docker Compose orchestration.

The API owns all business rules and database access. The React application never talks to PostgreSQL, and the MCP service has no database connection.

## Current status

Phases 0–7 are implemented, and Phase 8 is in progress with Playwright E2E coverage for donor and NGO workflows.

- repository scaffolding and health endpoints;
- migrations, synthetic seeds, Argon2id login, RS256 access JWTs, refresh rotation and reuse detection;
- organizations, verification review, listings, and private pickup masking;
- hard eligibility gates and deterministic five-factor matching;
- atomic reservation holds, idempotency, donor decisions, and expiry;
- donor handover, recipient receipt confirmation, dispute handling, impact summaries, and audit events;
- backend-mediated, versioned listing media with organization-scoped access control.

Phases 8–14 remain to be completed: final frontend polish and full browser E2E, real MCP/Agent, Docker measurements, AWS deployment, operations, interoperability, and final submission.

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
npm run db:migrate
npm run db:rollback
npm run db:seed
npm run verify:local
```

`db:rollback` is destructive and must only be used on a dedicated development database. `verify:local` runs the complete live donor/NGO workflow against the running Compose stack.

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
