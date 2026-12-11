# Phase 11 Test Record — Docker Hardening & Measured Experiment

**Date:** 2026-12-07  
**Status:** **BLOCKED — hardening implemented; measured experiment incomplete**

## 1. Completed Hardening

- Multi-stage builds for:
  - API
  - MCP
  - Nginx + web bundle
- Production-only runtime dependencies.
- Non-root runtime user for:
  - API
  - MCP
- Container health checks for:
  - API
  - MCP
  - Nginx
- Compose resource limits for:
  - PostgreSQL
  - API
  - MCP
  - Nginx
- Read-only API and MCP root filesystems with writable `/tmp`.
- Bounded JSON-file logging for all services.
- No host-published database or internal API/MCP ports.
- `.dockerignore` excludes:
  - development dependencies
  - build output
  - secrets
  - documentation
  - source-control metadata
  - logs and coverage

## 2. Experiment Implementation

The following controlled variants were added:

| Variant | Dockerfile |
|---|---|
| B0 — single-stage baseline | `infra/docker/experiments/api-b0-single-stage.Dockerfile` |
| B1 — multi-stage build | `infra/docker/experiments/api-b1-multistage.Dockerfile` |
| B2 — multi-stage + cache/layer optimization | `infra/docker/experiments/api-b2-multistage-cache.Dockerfile` |

A reusable measurement script was added:

```bash
npm run docker:experiment
```

The script is designed to record:

- source commit
- architecture
- Docker version
- Buildx version
- lockfile hash
- cold build duration
- warm build duration
- image size
- configured user
- final UID/GID
- health state
- raw build logs

## 3. Local Measurement Blocker

The required B0/B1/B2 measurements were attempted on this Windows Docker Desktop environment but did not complete.

Observed blockers:

- B0 cold `npm ci` did not finish after more than 20 minutes.
- B1 reached the build/runtime dependency stage but did not finish.
- B2 began the cache-mounted build but was interrupted before completion.
- No complete `summary.json` was produced.

Because the implementation plan forbids claiming a result that was not measured, Phase 11 is **not marked PASS**.

## 4. Next Step

Run the measurement on:

- a Linux development machine, or
- the eventual EC2 instance, before final AWS evidence collection

Then save the generated output under:

```text
docs/evidence/phase-11-docker-experiment/
```

No AWS resources were created or modified.
