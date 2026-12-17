# FreshBridge

FreshBridge is a Business-to-Verified-NGO surplus food redistribution platform for the CSE363 Cloud Computing project.

Repository: <https://github.com/E555000/freshbridge>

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

Phases 0–13 are implemented and verified, including the AWS deployment. Claude and Codex have both been connected to the MCP server. Phase 14 still needs the demo video and the team's own contribution entries. See [`docs/IMPLEMENTATION_STATUS.md`](docs/IMPLEMENTATION_STATUS.md) for evidence links.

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

- **Phase 12** — VPC, EC2, EBS, S3 and LabRole deployment with HTTPS on port 443, scripted from the AWS CLI;
- **Phase 13** — operations report, snapshot restore, failure recovery, cost table and cleanup checklist.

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

This password is for local development only. The AWS deployment replaces it with a random one.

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

## AWS deployment (Phases 12–13)

![AWS architecture](docs/architecture/aws-architecture.svg)

One `t3.medium` EC2 instance in a public subnet runs the whole Compose stack. PostgreSQL files are on a separate EBS volume, listing media is in a private versioned S3 bucket, and the instance uses the pre-provisioned `LabInstanceProfile`. No access key is stored anywhere.

**Prerequisites:** a started AWS Academy Learner Lab session (`us-east-1` or `us-west-2`), AWS CloudShell, and an SSH key pair whose private key stays on your computer.

1. In CloudShell, upload this repository with your public key saved as `freshbridge.pub`, then create the resources:

   ```bash
   cd infra/aws
   export ADMIN_CIDR=<your-public-ip>/32 SSH_PUBLIC_KEY=../../freshbridge.pub
   ./provision.sh all        # network, security group, bucket, instance, data volume
   ./provision.sh summary    # resource IDs and the public IP
   ```

2. Copy the repository to the instance and prepare it once. This installs Docker, formats the data volume only if it is empty, mounts it by UUID and downloads the model:

   ```bash
   sudo infra/server/bootstrap.sh <data-volume-id>
   ```

3. Build and start everything. All secrets are generated on the server in `/opt/freshbridge/app.env`, readable by root only:

   ```bash
   sudo S3_BUCKET=<bucket> infra/server/deploy.sh
   ```

4. Open the printed address, for example `https://203-0-113-10.sslip.io`. The public demo password from this README does **not** work there. Read the generated one with `sudo grep DEMO_PASSWORD /opt/freshbridge/app.env`.

**After a stop/start the public IP changes, and the server adapts by itself.** `freshbridge.service` runs at boot and `freshbridge-endpoint.timer` runs every two minutes: they derive the new `<ip>.sslip.io` name, get a Let's Encrypt certificate and restart what depends on it. At the start of every lab session run this in CloudShell; it starts the server and prints the new links:

```bash
./start-demo.sh
```

The SSH rule allows one `/32`. If your own IP changes, run `./start-demo.sh <your-ip>/32`, or use `./connect.sh`, which needs no SSH.

### Operations

| Command | Where | What it does |
|---|---|---|
| `infra/aws/start-demo.sh` | CloudShell | Starts the server if needed and prints the current address |
| `infra/aws/connect.sh` | CloudShell | Shell on the server through Session Manager, without SSH |
| `infra/aws/show.sh <view>` | CloudShell | Short read-only views that print the real AWS CLI command first |
| `sudo fb <view>` | EC2 | The same idea for the server; run `sudo fb` for the list |
| `infra/aws/ops-report.sh` | CloudShell | Read-only report: EC2 status, volumes, snapshots, CloudWatch CPU, S3 versions |
| `infra/aws/backup-restore.sh snapshot` | CloudShell | Snapshot of the data volume |
| `infra/aws/backup-restore.sh restore <snapshot-id>` | CloudShell | Restores to a new temporary volume |
| `sudo infra/server/verify-restore.sh <volume-id>` | EC2 | Starts a throwaway PostgreSQL on the restored volume and compares records |
| `infra/aws/backup-restore.sh detach` | CloudShell | Deletes the temporary volume only |
| `sudo infra/server/evidence.sh <mode>` | EC2 | Repeats the T1–T8 checks: `workflow`, `stack`, `logs`, `persist`, `boot`, `storage`, `network`, `role`, `failure`, `mcp`, `agent` |

**Before a live Agent demo:** the model runs on the instance CPU. A run takes about 4 to 6 minutes, and the first one after a boot is the slowest. Run `sudo fb agent` once before the demo to warm the model's prompt cache.

### Troubleshooting

| Symptom | Check |
|---|---|
| Site unreachable after a break | The lab session ended and stopped the instance. Start the lab, start the instance, and use the new IP |
| Browser shows a certificate warning | `journalctl -u freshbridge -b`. Port 80 must be open for the ACME check |
| `docker.service` does not start | The EBS volume is missing. Docker requires `/srv/freshbridge` on purpose, so PostgreSQL never starts on an empty folder |
| `/health/ready` returns 503 | The API is up but PostgreSQL is not: `sudo docker logs freshbridge-db-1` |
| Agent returns an error after about 4 minutes | The CPU is throttled. `./show.sh credits` must say `unlimited` |
| `AccessDenied` from S3 | `aws sts get-caller-identity` on the instance must show `LabRole` |

### Teardown

```bash
cd infra/aws
./cleanup.sh             # dry run: lists every chargeable resource
./cleanup.sh --execute   # deletes them after you type the project name; data is lost
```

## Connecting Claude and Codex to the MCP server

The endpoint is `https://<ip-with-dashes>.sslip.io/mcp` (Streamable HTTP, port 443). Every request needs `Authorization: Bearer <token>`; a missing or wrong token returns `401`.

Create a 7-day, read-only token on the server. It is written to a root-only file and not printed:

```bash
sudo infra/server/mcp-token.sh
```

**Claude:** Settings → Connectors → Add custom connector. Enter the full URL with `/mcp` and continue. Under **Sign-in method** choose **API key**, paste the token, and set **Send as** to **Authorization: Bearer** (Claude adds the word `Bearer`). Enable the connector in a chat with **+ → Connectors**, then ask: *"Find current surplus food for my NGO and propose a plan for 20 KG."*

**Codex** (`~/.codex/config.toml`):

```bash
export FRESHBRIDGE_MCP_TOKEN="<token>"
```

```toml
[mcp_servers.freshbridge]
url = "https://<ip-with-dashes>.sslip.io/mcp"
bearer_token_env_var = "FRESHBRIDGE_MCP_TOKEN"
```

Start Codex, run `/mcp` to list the tools, then ask it to use one. Because the address changes after a stop/start, update the URL in both clients.

| Tool | Type | Scope | Main inputs |
|---|---|---|---|
| `search_listings` | read | `listings:read` | `unit`, `storageType`, `categoryId`, `serviceAreaId`, `page`, `pageSize` |
| `get_match_recommendations` | read | `matches:read` | `listingId` |
| `get_recipient_capacity` | read | `capacity:read` | none |
| `propose_split_plan` | read | `allocations:propose` | `requestedQuantity`, `maxItems`, `listingId` |
| `create_reservation_request` | write | `reservation:create` | `listingId`, `requestedQuantity`, `unit`, `confirmationReference`, `idempotencyKey` |

Each token belongs to one user and organization, and the API checks scope and ownership on every call. The write tool also needs a one-use confirmation reference, which only exists after a person confirms a plan.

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
- Research decisions: [`docs/research/DESIGN_DECISIONS.md`](docs/research/DESIGN_DECISIONS.md)
- AWS test record (T1–T8): [`docs/test-results/phase-12-13-aws.md`](docs/test-results/phase-12-13-aws.md)
- Cost and cleanup: [`docs/submission/COST_AND_CLEANUP.md`](docs/submission/COST_AND_CLEANUP.md)
- REST contract: [`docs/openapi.yaml`](docs/openapi.yaml)
- Phase test evidence: [`docs/test-results/`](docs/test-results/)
- Phase runbooks: [`docs/runbooks/`](docs/runbooks/)
- Docker experiment evidence: [`docs/evidence/phase-11-docker-experiment/README.md`](docs/evidence/phase-11-docker-experiment/README.md)
