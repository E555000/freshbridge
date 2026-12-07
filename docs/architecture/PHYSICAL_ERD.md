# FreshBridge — Physical Entity Relationship Diagram (ERD)

**Authority:** `IMPLEMENTATION_PLAN.md` Section 5.1 & Section 7.1  
**Database:** PostgreSQL 18.7 (`pg` + `node-pg-migrate`, explicit SQL, no ORM)

## 1. Domain & Table Groups

### 1.1 Identity & Organization
- **`users`**: `id (UUID PK)`, `email (UNIQUE)`, `password_hash` (Argon2id), `full_name`, `status` (`ACTIVE` | `DISABLED`), `is_platform_admin`, `authz_version` (INT, incremented on privilege/membership change), `created_at`, `updated_at`.
- **`organizations`**: `id (UUID PK)`, `name`, `org_type` (`BUSINESS` | `NGO`), `status` (`PENDING` | `ACTIVE` | `SUSPENDED`), `verification_status` (`UNVERIFIED` | `PENDING_REVIEW` | `VERIFIED` | `REJECTED`), `service_area_id (FK -> service_areas)`, `created_at`, `updated_at`.
- **`memberships`**: `id (UUID PK)`, `user_id (FK -> users)`, `organization_id (FK -> organizations)`, `role` (`OWNER` | `OPERATOR` | `VIEWER`), `status` (`ACTIVE` | `REVOKED`), `created_at`, `updated_at`. Unique `(user_id, organization_id)`.
- **`organization_verifications`**: `id (UUID PK)`, `organization_id (FK -> organizations)`, `submitted_by_user_id (FK -> users)`, `evidence_summary`, `status`, `reviewed_by_user_id (FK -> users)`, `reviewed_at`, `notes`, `created_at`.
- **`auth_sessions`**: `id (UUID PK)`, `user_id (FK -> users)`, `active_organization_id (FK -> organizations)`, `created_at`, `last_seen_at`, `idle_expires_at`, `absolute_expires_at`, `revoked_at`, `revocation_reason`, `authz_version_at_issue`, `user_agent_hash`.
- **`refresh_tokens`**: `id (UUID PK)`, `session_id (FK -> auth_sessions)`, `family_id (UUID)`, `token_hash (UNIQUE)`, `parent_token_id (FK -> refresh_tokens)`, `replaced_by_token_id (FK -> refresh_tokens)`, `issued_at`, `expires_at`, `consumed_at`, `revoked_at`.

### 1.2 Food Policy & Geography
- **`food_policy_versions`**: `id (UUID PK)`, `version_code (UNIQUE)`, `description`, `is_active`, `created_at`.
- **`food_categories`**: `id (UUID PK)`, `policy_version_id (FK -> food_policy_versions)`, `code (UNIQUE)`, `name`, `storage_requirement` (`AMBIENT` | `CHILLED` | `FROZEN`), `is_permitted` (BOOLEAN).
- **`service_areas`**: `id (UUID PK)`, `code (UNIQUE)`, `name`.
- **`service_area_adjacencies`**: `(area_id, adjacent_area_id)` composite PK, both FK -> `service_areas`, `CHECK (area_id <> adjacent_area_id)`.
- **`recipient_capabilities`**: `id (UUID PK)`, `organization_id (UNIQUE FK -> organizations)`, `supports_ambient`, `supports_chilled`, `supports_frozen`, `pickup_window_start`, `pickup_window_end`, `updated_at`.
- **`category_capacity`**: `id (UUID PK)`, `organization_id (FK -> organizations)`, `category_id (FK -> food_categories)`, `unit` (`KG` | `UNIT`), `max_capacity (NUMERIC(12,3))`, `CHECK (unit <> 'UNIT' OR max_capacity = trunc(max_capacity))`. Unique `(organization_id, category_id, unit)`.

### 1.3 Core Donor / Recipient Workflow
- **`listings`**: `id (UUID PK)`, `donor_org_id (FK -> organizations)`, `created_by_user_id (FK -> users)`, `category_id (FK -> food_categories)`, `service_area_id (FK -> service_areas)`, `title`, `description`, `storage_type`, `unit` (`KG` | `UNIT`), `total_quantity (NUMERIC(12,3))`, `available_quantity (NUMERIC(12,3))`, `pickup_window_start`, `pickup_window_end`, `expires_at`, `pickup_instructions_private`, `status` (`DRAFT` | `PUBLISHED` | `FULLY_ALLOCATED` | `EXPIRED` | `CANCELLED`), `created_at`, `updated_at`.
  - Invariants: `total_quantity > 0`, `available_quantity >= 0`, `available_quantity <= total_quantity`, integer check when `unit = 'UNIT'`.
- **`media_objects`**: `id (UUID PK)`, `organization_id (FK -> organizations)`, `s3_bucket`, `s3_key (UNIQUE)`, `mime_type`, `size_bytes`, `sha256_digest`, `created_at`.
- **`listing_media`**: `id (UUID PK)`, `listing_id (FK -> listings)`, `media_object_id (FK -> media_objects)`, `display_order`.
- **`match_recommendations`**: `id (UUID PK)`, `listing_id (FK -> listings)`, `recipient_org_id (FK -> organizations)`, `scoring_version`, `is_eligible`, `exclusion_reason`, `total_score (NUMERIC(5,2))`, `computed_at`.
- **`match_factors`**: `id (UUID PK)`, `recommendation_id (FK -> match_recommendations)`, `factor_name`, `weight`, `raw_score (NUMERIC(5,2))`, `weighted_score (NUMERIC(5,2))`.
- **`reservations`**: `id (UUID PK)`, `listing_id (FK -> listings)`, `recipient_org_id (FK -> organizations)`, `requested_by_user_id (FK -> users)`, `idempotency_key`, `request_payload_hash`, `unit` (`KG` | `UNIT`), `requested_quantity (NUMERIC(12,3))`, `held_quantity (NUMERIC(12,3))`, `status` (`PENDING_DONOR_DECISION` | `APPROVED` | `REJECTED` | `EXPIRED` | `COMPLETED` | `DISPUTED`), `decided_by_user_id (FK -> users)`, `decided_at`, `decision_note`, `created_at`, `updated_at`. Unique `(recipient_org_id, idempotency_key)`.
- **`handover_confirmations`**: `id (UUID PK)`, `reservation_id (UNIQUE FK -> reservations)`, `confirmed_by_user_id (FK -> users)`, `handover_quantity (NUMERIC(12,3))`, `notes`, `confirmed_at`. One donor-confirmed handover per approved reservation.
- **`receipt_confirmations`**: `id (UUID PK)`, `reservation_id (UNIQUE FK -> reservations)`, `confirmed_by_user_id (FK -> users)`, `handover_quantity (NUMERIC(12,3))`, `received_quantity (NUMERIC(12,3))`, `discrepancy_flag (BOOLEAN)`, `notes`, `confirmed_at`.
- **`traceability_events`**: `id (UUID PK)`, `entity_type`, `entity_id`, `organization_id (FK -> organizations)`, `actor_user_id (FK -> users)`, `event_type`, `payload_json (JSONB)`, `created_at`. (Append-only; PostgreSQL trigger rejects UPDATE and DELETE.)

### 1.4 AI Agent & MCP
- **`ai_agent_runs`**: `id (UUID PK)`, `user_id (FK -> users)`, `organization_id (FK -> organizations)`, `prompt_summary`, `status`, `tool_calls_count`, `created_at`, `completed_at`.
- **`allocation_plans`**: `id (UUID PK)`, `agent_run_id (FK -> ai_agent_runs)`, `recipient_org_id (FK -> organizations)`, `plan_hash`, `created_at`.
- **`allocation_plan_items`**: `id (UUID PK)`, `plan_id (FK -> allocation_plans)`, `listing_id (FK -> listings)`, `proposed_quantity (NUMERIC(12,3))`, `unit`.
- **`confirmation_references`**: `id (UUID PK)`, `reference_hash (UNIQUE)`, `user_id (FK -> users)`, `organization_id (FK -> organizations)`, `plan_id (FK -> allocation_plans)`, `listing_id (FK -> listings)`, `proposed_quantity (NUMERIC(12,3))`, `unit`, `expires_at`, `used_at`, `created_at`.
- **`mcp_access_tokens`**: `id (UUID PK)`, `user_id (FK -> users)`, `organization_id (FK -> organizations)`, `token_hash (UNIQUE)`, `label`, `scopes (TEXT[])`, `expires_at`, `revoked_at`, `created_at`.
- **`mcp_tool_invocations`**: `id (UUID PK)`, `principal_type`, `principal_id`, `organization_id (FK -> organizations)`, `tool_name`, `input_digest`, `outcome`, `duration_ms`, `correlation_id`, `created_at`.
