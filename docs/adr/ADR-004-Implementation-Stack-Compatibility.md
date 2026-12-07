# ADR-004 — Phase 0–6 Implementation Stack Compatibility

- **Status:** Adopted for local implementation; final team sign-off pending
- **Date:** 7 December 2026
- **Authority:** `IMPLEMENTATION_PLAN.md` Section 2 and observed local toolchain

## Context

`IMPLEMENTATION_PLAN.md` lists a target contemporary stack. The development machine and local Docker builds use slightly different but compatible versions. These deviations must be explicit rather than silently diverging from the plan.

## Decision

Use the following versions for the completed Phase 0–6 implementation:

| Component | Plan target | Implemented version | Notes |
|---|---|---|---|
| Node.js | 26.13.1 LTS | 24.13.0 | Local and Docker image runtime; Node 24 remains supported in the local toolchain. |
| TypeScript | 6.x | 5.9.3 | Strict mode and all current type checks pass. |
| Vite | 8.4 | 6.4.6 | Production SPA build succeeds. |
| React | 19.3 | 19.3.1 | Matches the intended React 19 line. |
| Express | 5.3.x | 5.3.0 | Matches the plan. |
| Zod | 4.x | 4.6.7 | Upgraded to the patched 4.x release; runtime audit is clean. |
| PostgreSQL | 18.7 | `postgres:18-alpine` | Exact patch/digest pinning is deferred to Phase 11 hardening. |
| Vitest | Current supported line | 5.1.2 | All 45 tests pass with the patched release. |

## Consequences

- The implementation is internally consistent and all current checks pass.
- The team must either accept these versions for deployment or schedule a controlled upgrade before Phase 12.
- Docker image digests and exact PostgreSQL patch tags must be recorded during Phase 11/12.
- Opportunistic dependency upgrades remain prohibited during feature work.
