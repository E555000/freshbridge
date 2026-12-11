# Phase 11 Evidence — Docker Hardening & Measured Experiment

**Date:** 2026-12-07  
**Status:** **BLOCKED — hardening implemented; measured experiment not completed on this machine**

## Summary

The Docker hardening work is implemented:

- Multi-stage Dockerfiles for API, MCP, and Nginx.
- Production-only runtime dependencies.
- API and MCP runtime containers run as the non-root `node` user.
- API and MCP images include health checks.
- API and MCP Compose services are configured as read-only with writable `/tmp`.
- CPU and memory limits are set for all services.
- JSON-file logging is bounded with `max-size` and `max-file`.
- The database and API/MCP ports are not host-published.
- `.dockerignore` excludes development artifacts and secrets.

## Implemented Files

- `infra/docker/api.Dockerfile`
- `infra/docker/mcp.Dockerfile`
- `infra/docker/nginx.Dockerfile`
- `infra/docker/experiments/api-b0-single-stage.Dockerfile`
- `infra/docker/experiments/api-b1-multistage.Dockerfile`
- `infra/docker/experiments/api-b2-multistage-cache.Dockerfile`
- `scripts/measure-docker.mjs`
- `infra/compose.yaml`
- `.dockerignore`

## Observed Image Sizes

The normal production images built on this machine were:

| Image | Size |
|---|---:|
| `infra-api:latest` | 278 MB |
| `infra-mcp:latest` | 249 MB |
| `infra-nginx:latest` | 73.7 MB |

## Measured Experiment Blocker

The B0/B1/B2 comparison was implemented and attempted, but the required cold and warm builds did **not** complete successfully on the local Docker Desktop environment.

Observed behavior:

- B0 cold build remained in the `npm ci` stage for more than 20 minutes.
- B1 warm build reached the TypeScript build and runtime dependency stages but did not complete.
- B2 cache-mounted build began, but was interrupted before reaching the application build stage.
- The measurement script exited without producing a complete `summary.json`.

Because the plan requires actual measured results and forbids claiming an unmeasured win, the B0/B1/B2 comparison is **not recorded as complete**.

## Acceptance Status

The following Phase 11 acceptance criteria are not yet satisfied:

- Measured B0/B1/B2 cold and warm build durations.
- Measured final image sizes for all three experiment variants.
- Measured final UID/GID for all three experiment variants.
- Measured health state for all three experiment variants.

## Next Step

Run `npm run docker:experiment` on a Linux machine or EC2 instance with sufficient resources and a stable Docker build cache. The required output is:

- `docs/evidence/phase-11-docker-experiment/summary.json`
- `docs/evidence/phase-11-docker-experiment/README.md`
- Raw B0/B1/B2 cold and warm build logs

No AWS resources were created during this local Phase 11 work.
