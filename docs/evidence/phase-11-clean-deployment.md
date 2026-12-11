# Phase 11 Evidence — Clean Deployment Verification

**Date:** 2026-12-11  
**Scope:** Clean no-cache build, runtime hardening, persistence, MCP through Nginx  
**Status:** Runtime checks **PASSED**; Phase 11 remains **BLOCKED** only for the B0/B1/B2 measured experiment

## 1. Clean Build

- Source: clean copy used for this verification (`Cloud_Project_phase11_clean`; merged back into this repository and removed after verification)
- Compose project: `freshbridge_phase11`
- Build command:

```bash
docker compose -p freshbridge_phase11 \
  --env-file infra/test-config.env \
  -f infra/compose.yaml \
  build --no-cache --progress=plain
```

All three services completed the no-cache build successfully.

## 2. Clean-Build Image Sizes

Command:

```bash
docker image ls --format "{{.Repository}}:{{.Tag}} {{.Size}}" | findstr /i freshbridge_phase11
```

Observed:

```text
freshbridge_phase11-nginx:latest 73.7MB
freshbridge_phase11-mcp:latest 270MB
freshbridge_phase11-api:latest 300MB
```

## 3. Service Health

Command:

```bash
docker compose -p freshbridge_phase11 \
  --env-file infra/test-config.env \
  -f infra/compose.yaml \
  ps
```

Observed:

| Service | Status |
|---|---|
| `db` | healthy |
| `api` | healthy |
| `mcp` | healthy |
| `nginx` | healthy |

## 4. Non-Root Runtime User

Commands:

```bash
docker exec freshbridge_phase11-api-1 id
docker exec freshbridge_phase11-mcp-1 id
```

Observed:

```text
api id:
uid=1000(node) gid=1000(node) groups=1000(node)

mcp id:
uid=1000(node) gid=1000(node) groups=1000(node)
```

## 5. Read-Only Root Filesystem

Command pattern:

```bash
docker exec <container> sh -c "touch /app/phase11-should-fail"
docker exec <container> sh -c "touch /tmp/phase11-ok && rm /tmp/phase11-ok"
```

Observed for API and MCP:

```text
touch: /app/phase11-should-fail: Read-only file system
```

- Write to `/app` failed as expected.
- Write to `/tmp` succeeded and was cleaned up.

## 6. Restart Policy Configuration

Command:

```bash
docker inspect --format "{{.HostConfig.RestartPolicy.Name}}" freshbridge_phase11-api-1
docker inspect --format "{{.HostConfig.RestartPolicy.Name}}" freshbridge_phase11-mcp-1
```

Observed:

| Service | Restart policy |
|---|---|
| `api` | `unless-stopped` |
| `mcp` | `unless-stopped` |

## 7. PostgreSQL Persistence Across Container Recreation

Probe insertion:

```bash
docker compose -p freshbridge_phase11 \
  --env-file infra/test-config.env \
  -f infra/compose.yaml \
  exec -T db psql -U freshbridge -d freshbridge_phase11_test \
  -v ON_ERROR_STOP=1 \
  -c "CREATE TABLE IF NOT EXISTS phase11_persistence_probe (value TEXT NOT NULL); TRUNCATE phase11_persistence_probe; INSERT INTO phase11_persistence_probe VALUES ('phase11-persistence-manual-20261211');"
```

Observed:

```text
NOTICE:  relation "phase11_persistence_probe" already exists, skipping
CREATE TABLE
TRUNCATE TABLE
INSERT 0 1
```

Probe read before recreation:

```bash
docker compose -p freshbridge_phase11 \
  --env-file infra/test-config.env \
  -f infra/compose.yaml \
  exec -T db psql -U freshbridge -d freshbridge_phase11_test \
  -t -A \
  -c "SELECT value FROM phase11_persistence_probe LIMIT 1;"
```

Observed:

```text
phase11-persistence-manual-20261211
```

Container recreation without deleting the volume:

```bash
docker compose -p freshbridge_phase11 \
  --env-file infra/test-config.env \
  -f infra/compose.yaml \
  rm -sf db

docker compose -p freshbridge_phase11 \
  --env-file infra/test-config.env \
  -f infra/compose.yaml \
  up -d db
```

Probe read after recreation:

```text
phase11-persistence-manual-20261211
```

Result: **PASS — the probe row survived container recreation without volume deletion.**

## 8. MCP Through Nginx Using the Real MCP SDK Client

Script:

```text
scripts/verify-phase11-mcp-manual.mjs
```

Observed output:

```text
PASS login admin@freshbridge.example
PASS login donor@freshmart.example
PASS create and publish listing 30f84016-7d81-46b6-b06f-d5dead4b07fa
PASS issue MCP token
PASS MCP missing token rejected
PASS MCP invalid token rejected
PASS MCP initialize with valid token
PASS MCP tools/list -> search_listings, get_match_recommendations, get_recipient_capacity, propose_split_plan, create_reservation_request
PASS MCP tools/call search_listings returned the synthetic listing
MCP manual verification complete.
```

Result: **PASS — all MCP checks completed through the real MCP SDK client and Nginx.**

## 9. Automated Runtime Verifier Result

The automated verifier (`scripts/verify-phase11.mjs`) completed the following checks successfully before the remaining steps were completed manually:

| # | Check | Result |
|---:|---|---|
| 1 | all services healthy | PASS |
| 2 | frontend index through Nginx | PASS |
| 3 | frontend asset reference | PASS |
| 4 | frontend static asset through Nginx | PASS |
| 5 | Nginx health endpoint | PASS |
| 6 | API liveness through Nginx | PASS |
| 7 | API readiness through Nginx | PASS |
| 8 | API v1 readiness through Nginx | PASS |
| 9 | api runs as non-root | PASS |
| 10 | mcp runs as non-root | PASS |
| 11 | api root filesystem is read-only | PASS |
| 12 | api writable tmpfs path | PASS |
| 13 | mcp root filesystem is read-only | PASS |
| 14 | mcp writable tmpfs path | PASS |
| 15 | api restart policy configured | PASS |
| 16 | api healthy | PASS |
| 17 | mcp restart policy configured | PASS |
| 18 | mcp healthy | PASS |
| 19 | PostgreSQL data volume exists | PASS |
| 20 | PostgreSQL container healthy | PASS |

The remaining persistence and MCP acceptance checks were completed manually and are recorded above.

## 10. Still Missing for Phase 11 PASS

The B0/B1/B2 measured experiment remains incomplete:

- Cold and warm build durations for B0, B1, and B2.
- Final image sizes for B0, B1, and B2.
- Final UID/GID for B0, B1, and B2.
- Health state for B0, B1, and B2.

Because these measurements are still missing, Phase 11 remains **BLOCKED** even though the clean deployment and runtime hardening checks are now evidenced.
