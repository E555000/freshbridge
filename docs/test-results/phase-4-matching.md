# Phase 4 Test Record — Eligibility & Deterministic Matching

**Date:** 2026-12-02  
**Environment:** Windows, Node `v24.13.0`, npm `11.6.2`  
**Status:** PASS

---

## 1. Decision Record & Contracts
- **ADR-002:** [ADR-002-Deterministic-Matching-Formula.md](../adr/ADR-002-Deterministic-Matching-Formula.md) — formally adopts `scoring_version = "v2.0"` with hard eligibility gates first and canonical 30/25/25/10/10 weights.
- **Contracts:** [packages/contracts/src/index.ts](../../packages/contracts/src/index.ts) — `RecipientCapabilitiesSchema`, `UpdateRecipientCapabilitiesSchema`, `MatchFactorSchema`, `MatchCandidateSchema`.

## 2. Implemented Backend & Frontend Components
- **Matching Engine:** [matching.engine.ts](../../apps/api/src/modules/matching/matching.engine.ts) — pure deterministic `evaluateMatchCandidate()` with 7 hard gates and 5-factor weighted scoring (zero GPS/coordinates/PostGIS).
- **Matching Service & Routes:** [matching.service.ts](../../apps/api/src/modules/matching/matching.service.ts), [matching.routes.ts](../../apps/api/src/modules/matching/matching.routes.ts) — `GET /api/v1/matches` and `GET /api/v1/listings/:id/matches`, persisting `match_recommendations` and `match_factors`.
- **NGO Capabilities:** `GET /api/v1/organizations/me/capabilities` and `PUT /api/v1/organizations/me/capabilities` in [organizations.service.ts](../../apps/api/src/modules/organizations/organizations.service.ts) and [organizations.routes.ts](../../apps/api/src/modules/organizations/organizations.routes.ts).
- **Frontend Views:** [NgoBrowseDashboard.tsx](../../apps/web/src/features/listings/NgoBrowseDashboard.tsx) (capabilities summary + ranked matches with 5-factor breakdown) and [DonorDashboard.tsx](../../apps/web/src/features/listings/DonorDashboard.tsx) (donor candidate inspection per published listing).

## 3. Build, Typecheck, Lint & Automated Tests
Commands executed:
```bash
npm run build
npm run typecheck
npm run lint
npm test
```

Observed results (all exited `0`):
- `@freshbridge/api`: **25/25 tests passed** (`src/app.test.ts` 4, `src/modules/auth/auth.security.test.ts` 9, `src/modules/listings/listings.test.ts` 6, `src/modules/matching/matching.test.ts` 6)
- `@freshbridge/mcp`: **2/2 tests passed** (`src/app.test.ts` 2)
- `@freshbridge/web`: **1/1 test passed** (`src/App.test.tsx` 1, Vite bundle built cleanly)
- **Total:** 28/28 tests passed, 0 lint errors, 0 type errors.

## 4. Acceptance Criteria Verification
- **FB-03 (Service area proximity):** Verified in `matching.test.ts` — same area = `100`, configured adjacent area = `70`, non-adjacent area hard-excluded (`SERVICE_AREA_NON_ADJACENT`).
- **FB-04 (Unit/capacity gate):** Verified — `KG` vs `UNIT` mismatch (`UNIT_MISMATCH`) and missing category capacity (`MISSING_CATEGORY_UNIT_CAPACITY`) hard-excluded.
- **Independent gate tests:** Verified all 7 gates independently (`RECIPIENT_NOT_VERIFIED_ACTIVE`, `LISTING_UNAVAILABLE`, `LISTING_EXPIRED`, `CATEGORY_NOT_PERMITTED`, `STORAGE_INCOMPATIBLE`, `SERVICE_AREA_NON_ADJACENT`, `UNIT_MISMATCH`/`MISSING_CATEGORY_UNIT_CAPACITY`, `NO_PICKUP_WINDOW_OVERLAP`).
- **Determinism & boundary math:** Verified identical outputs for identical inputs (`scoringVersion = "v2.0"`), 50% overlap/capacity/urgency calculation, and reliability neutral `50` when `< 3` resolved reservations vs `80` for `4/5`.
- **Ineligible candidates never in ranked list:** Verified `GET /api/v1/matches` returns only eligible listings (`matches`) while persisting both `match_recommendations` and `match_factors`.
