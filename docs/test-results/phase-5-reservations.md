# Phase 5 Test Record — Split Reservation Requests & Atomic Quantity Holds

**Date:** 2026-12-06  
**Environment:** Windows, Node `v24.13.0`, npm `11.6.2`  
**Status:** PASS

---

## 1. Implemented Components
- **Contracts** ([packages/contracts/src/index.ts](../../packages/contracts/src/index.ts)): `ReservationStatusSchema`, `CreateReservationSchema`, `ReservationDecisionSchema`, `ReservationSchema`.
- **Reservations Service & Routes:** [reservations.service.ts](../../apps/api/src/modules/reservations/reservations.service.ts), [reservations.routes.ts](../../apps/api/src/modules/reservations/reservations.routes.ts) — `GET /api/v1/reservations`, `POST /api/v1/reservations`, `POST /api/v1/reservations/:id/decision`.
- **Minimal In-Process Expiry Worker:** [expiry.ts](../../apps/api/src/workers/expiry.ts) (`releaseExpiredHolds()` + `startExpiryWorker()` wired in [server.ts](../../apps/api/src/server.ts)).
- **Frontend Views:** [NgoBrowseDashboard.tsx](../../apps/web/src/features/listings/NgoBrowseDashboard.tsx) (split reservation hold request & status view) and [DonorDashboard.tsx](../../apps/web/src/features/listings/DonorDashboard.tsx) (independent donor Approve/Reject controls).

---

## 2. Build, Typecheck, Lint & Automated Tests
Commands executed:
```bash
npm run build
npm run typecheck
npm run lint
npm test
```

Observed results (all exited `0`):
- `@freshbridge/api`: **30/30 tests passed** (`src/app.test.ts` 4, `src/modules/auth/auth.security.test.ts` 9, `src/modules/listings/listings.test.ts` 6, `src/modules/matching/matching.test.ts` 6, `src/modules/reservations/reservations.test.ts` 5)
- `@freshbridge/mcp`: **2/2 tests passed** (`src/app.test.ts` 2)
- `@freshbridge/web`: **1/1 test passed** (`src/App.test.tsx` 1, Vite production bundle built cleanly)
- **Total:** 33/33 tests passed, 0 lint errors, 0 type errors.

## 3. Acceptance Criteria Verification
- **FB-05 (Split allocations):** Verified — two NGOs independently request partial holds (`35 KG` + `25 KG` on `60 KG`), creating two `PENDING_DONOR_DECISION` records and transitioning the listing to `FULLY_ALLOCATED` at `0` available.
- **FB-06 (Concurrent oversubscription race):** Verified — simultaneous `Promise.all` requests (`30 KG` + `30 KG` on `40 KG` available) serialize via transaction lock (`FOR UPDATE`); one succeeds (`201`), one fails (`409 INSUFFICIENT_QUANTITY`), total held stays `30 KG <= 40 KG`.
- **NGO capacity & idempotency:** Verified — same `(recipient_org_id, idempotency_key)` + same payload returns `200` replay with zero double-deduction; mismatched payload returns `409 IDEMPOTENCY_CONFLICT`; exceeding NGO `max_capacity` returns `409 CAPACITY_EXCEEDED`.
- **FB-07 (Donor-only approve/reject & single-release):** Verified — NGO gets `403 DONOR_DECISION_ONLY`, other donor gets `404`, owning donor rejection releases held quantity once (`409` on second decision), and donor approval reveals `pickupInstructionsPrivate` to the NGO.
- **Expiry worker:** Verified — `releaseExpiredHolds()` transitions pending holds on expired listings to `EXPIRED`, restores quantity, marks listings `EXPIRED`, writes same-transaction audit events, and is strictly idempotent on repeat runs.
