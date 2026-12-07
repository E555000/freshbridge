# ADR-002 — Canonical Five-Factor Deterministic Matching Formula (v2.0)

- **Status:** Adopted for Phase 4 implementation
- **Date:** 2026-12-02
- **Authority:** `FreshBridge_Final_Implementation_Baseline_v2.0.docx` Section 5.2 & `IMPLEMENTATION_PLAN.md` Section 5.4

## Context

`IMPLEMENTATION_PLAN.md` Section 5.4 instructs the team to either retrieve the v1.1 scoring appendix or formally record approval of the v2.0 operational five-factor formula in an ADR prior to implementation, with explicit boundary-case testing. The v1.1 appendix is not present in the repository; the v2.0 Baseline specifies the canonical weights (30/25/25/10/10) and operational formulas.

## Decision

Adopt `scoring_version = "v2.0"` with strict **hard eligibility gates first**, followed by the deterministic five-factor ranking formula:

1. **Hard Eligibility Gates** (all must pass; any failure sets `isEligible = false` with explicit `exclusionReasons` and excludes the candidate from ranked output):
   - Recipient NGO is `ACTIVE` and `VERIFIED`.
   - Food category `is_permitted = true` and recipient has a matching `category_capacity` entry with identical `unit` (`KG` or `UNIT`; zero cross-unit conversion).
   - Storage compatibility (`AMBIENT`, `CHILLED`, `FROZEN`) matches `recipient_capabilities`.
   - Listing is `PUBLISHED`, `available_quantity > 0`, and `expires_at > now`.
   - Service area is identical or explicitly configured in `service_area_adjacencies` (no GPS/coordinates/PostGIS).
   - Recipient `max_capacity > 0` (and `>= requiredQuantity` when split is disallowed or specific quantity is proposed).
   - Positive pickup window overlap (`min(ends) > max(starts)`).

2. **Five-Factor Weighted Score** (`totalScore = round2(sum(weight * rawScore / 100))`):
   - **Service-area proximity (30%):** Same area = `100`; configured adjacent area = `70`.
   - **Pickup-time fit (25%):** `min(100, 100 * (overlapMs / donorWindowMs))`.
   - **Food and quantity fit (25%):** `100 * min(availableQuantity, recipientMaxCapacity) / max(availableQuantity, recipientMaxCapacity)` within same category and unit.
   - **Urgency (10%):** `clamp(100 * (1 - min(hoursRemaining, 48) / 48), 0, 100)`.
   - **Operational reliability (10%):** `100 * completedConfirmed / (completedConfirmed + failedPostApproval)` when resolved count `>= 3`; neutral `50` when `< 3`.

## Consequences

- Deterministic scores are reproducible for identical inputs and `scoring_version = "v2.0"`, persisted in `match_recommendations` and `match_factors`.
- Any future LLM/Agent advisory layer may explain or reorder only candidates that passed hard gates, never altering eligibility or deterministic totals.
