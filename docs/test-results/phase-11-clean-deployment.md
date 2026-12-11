# Phase 11 Test Record — Clean Deployment Verification

**Date:** 2026-12-11  
**Scope:** Clean no-cache build, runtime hardening, persistence, MCP through Nginx  
**Status:** Runtime checks **PASSED**; Phase 11 remains **BLOCKED** only for the B0/B1/B2 measured experiment

## 1. Clean No-Cache Build

| Check | Command | Expected | Actual | Status |
|---|---|---|---|---|
| Build API, MCP, and Nginx from a clean source copy with no cache | `docker compose -p freshbridge_phase11 --env-file infra/test-config.env -f infra/compose.yaml build --no-cache --progress=plain` | All three images build successfully | All three images built successfully | PASS |
| Clean-build image size — API | `docker image ls` | Production image exists | `freshbridge_phase11-api:latest` = 300 MB | PASS |
| Clean-build image size — MCP | `docker image ls` | Production image exists | `freshbridge_phase11-mcp:latest` = 270 MB | PASS |
| Clean-build image size — Nginx | `docker image ls` | Production image exists | `freshbridge_phase11-nginx:latest` = 73.7 MB | PASS |

## 2. Service Health

| Check | Command | Expected | Actual | Status |
|---|---|---|---|---|
| Database healthy | `docker compose -p freshbridge_phase11 ... ps` | `db` reports healthy | `db` reported healthy | PASS |
| API healthy | `docker compose -p freshbridge_phase11 ... ps` | `api` reports healthy | `api` reported healthy | PASS |
| MCP healthy | `docker compose -p freshbridge_phase11 ... ps` | `mcp` reports healthy | `mcp` reported healthy | PASS |
| Nginx healthy | `docker compose -p freshbridge_phase11 ... ps` | `nginx` reports healthy | `nginx` reported healthy | PASS |

## 3. Runtime Hardening

| Check | Command | Expected | Actual | Status |
|---|---|---|---|---|
| API runs as non-root | `docker exec freshbridge_phase11-api-1 id` | UID is not 0 | `uid=1000(node)` | PASS |
| MCP runs as non-root | `docker exec freshbridge_phase11-mcp-1 id` | UID is not 0 | `uid=1000(node)` | PASS |
| API root filesystem is read-only | `docker exec freshbridge_phase11-api-1 sh -c "touch /app/phase11-should-fail"` | Write is rejected | `Read-only file system` | PASS |
| MCP root filesystem is read-only | `docker exec freshbridge_phase11-mcp-1 sh -c "touch /app/phase11-should-fail"` | Write is rejected | `Read-only file system` | PASS |
| API `/tmp` is writable | `docker exec freshbridge_phase11-api-1 sh -c "touch /tmp/phase11-ok"` | Write succeeds | Write succeeded | PASS |
| MCP `/tmp` is writable | `docker exec freshbridge_phase11-mcp-1 sh -c "touch /tmp/phase11-ok"` | Write succeeds | Write succeeded | PASS |
| API restart policy configured | `docker inspect --format "{{.HostConfig.RestartPolicy.Name}}" freshbridge_phase11-api-1` | `unless-stopped` or stronger | `unless-stopped` | PASS |
| MCP restart policy configured | `docker inspect --format "{{.HostConfig.RestartPolicy.Name}}" freshbridge_phase11-mcp-1` | `unless-stopped` or stronger | `unless-stopped` | PASS |
| API healthy after restart-cycle validation | `docker compose ... ps` | Health is `healthy` | `healthy` | PASS |
| MCP healthy after restart-cycle validation | `docker compose ... ps` | Health is `healthy` | `healthy` | PASS |


## 4. PostgreSQL Persistence

| Check | Command | Expected | Actual | Status |
|---|---|---|---|---|
| Insert persistence probe row | `docker compose ... exec -T db psql ... -c "CREATE TABLE ...; INSERT ..."` | Row inserted | `INSERT 0 1` | PASS |
| Read probe before recreation | `SELECT value FROM phase11_persistence_probe LIMIT 1` | Probe value returned | `phase11-persistence-manual-20261211` | PASS |
| Recreate DB container without volume deletion | `docker compose ... rm -sf db` then `docker compose ... up -d db` | Container is recreated; volume remains | Container recreated; volume remained | PASS |
| Read probe after recreation | `SELECT value FROM phase11_persistence_probe LIMIT 1` | Same probe value returned | `phase11-persistence-manual-20261211` | PASS |

## 5. MCP Through Nginx

| Check | Command | Expected | Actual | Status |
|---|---|---|---|---|
| Admin login | `POST /api/v1/auth/login` | HTTP 200 + access token | HTTP 200 + access token | PASS |
| Donor login | `POST /api/v1/auth/login` | HTTP 200 + access token | HTTP 200 + access token | PASS |
| Create and publish synthetic listing | `POST /api/v1/listings` + `POST /api/v1/listings/{id}/publish` | HTTP 201 + HTTP 200 | Listing created and published | PASS |
| Issue Phase 11 MCP token | `POST /api/v1/mcp/tokens` | HTTP 201 + token | HTTP 201 + token | PASS |
| MCP missing token rejected | `POST /mcp` without Authorization | HTTP 401 | HTTP 401 | PASS |
| MCP invalid token rejected | `POST /mcp` with invalid Bearer token | HTTP 401 | HTTP 401 | PASS |
| MCP initialize with valid token | Real MCP SDK client through Nginx | Connection succeeds | Connection succeeded | PASS |
| MCP tools/list | `client.listTools()` | `search_listings` is present | `search_listings` present | PASS |
| MCP tools/call search_listings | `client.callTool()` | Synthetic listing returned | Synthetic listing returned | PASS |

## 6. Automated Runtime Verifier Coverage

The automated verifier recorded the following successful checks:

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

## 7. Remaining Phase 11 Blocker

The following measured experiment results are still required before Phase 11 can be marked **PASS**:

- B0 cold and warm build durations.
- B1 cold and warm build durations.
- B2 cold and warm build durations.
- B0/B1/B2 final image sizes.
- B0/B1/B2 final UID/GID.
- B0/B1/B2 health state.

These measurements must be collected on the same machine and commit, preferably on Linux or EC2, and stored under:

```text
docs/evidence/phase-11-docker-experiment/
```
