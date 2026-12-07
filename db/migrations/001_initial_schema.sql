-- FreshBridge Initial Schema Migration
-- Authority: IMPLEMENTATION_PLAN.md Section 5.1
-- Run via: docker compose exec db psql -U freshbridge freshbridge -f /tmp/001_initial_schema.sql

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Geography & Food Policy
CREATE TABLE service_areas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code VARCHAR(64) NOT NULL UNIQUE,
  name VARCHAR(128) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE service_area_adjacencies (
  area_id UUID NOT NULL REFERENCES service_areas(id) ON DELETE CASCADE,
  adjacent_area_id UUID NOT NULL REFERENCES service_areas(id) ON DELETE CASCADE,
  PRIMARY KEY (area_id, adjacent_area_id),
  CHECK (area_id <> adjacent_area_id)
);

CREATE TABLE food_policy_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  version_code VARCHAR(32) NOT NULL UNIQUE,
  description TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE food_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  policy_version_id UUID NOT NULL REFERENCES food_policy_versions(id) ON DELETE RESTRICT,
  code VARCHAR(64) NOT NULL UNIQUE,
  name VARCHAR(128) NOT NULL,
  storage_requirement VARCHAR(16) NOT NULL CHECK (storage_requirement IN ('AMBIENT', 'CHILLED', 'FROZEN')),
  is_permitted BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Identity & Organization
CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email VARCHAR(255) NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name VARCHAR(255) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISABLED')),
  is_platform_admin BOOLEAN NOT NULL DEFAULT FALSE,
  authz_version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(255) NOT NULL,
  org_type VARCHAR(16) NOT NULL CHECK (org_type IN ('BUSINESS', 'NGO')),
  status VARCHAR(16) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('PENDING', 'ACTIVE', 'SUSPENDED')),
  verification_status VARCHAR(24) NOT NULL DEFAULT 'UNVERIFIED'
    CHECK (verification_status IN ('UNVERIFIED', 'PENDING_REVIEW', 'VERIFIED', 'REJECTED')),
  service_area_id UUID NOT NULL REFERENCES service_areas(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  role VARCHAR(16) NOT NULL CHECK (role IN ('OWNER', 'OPERATOR', 'VIEWER')),
  status VARCHAR(16) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVOKED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, organization_id)
);
CREATE INDEX idx_memberships_user_org ON memberships(user_id, organization_id, status);

CREATE TABLE organization_verifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  submitted_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  evidence_summary TEXT NOT NULL,
  status VARCHAR(24) NOT NULL CHECK (status IN ('PENDING_REVIEW', 'VERIFIED', 'REJECTED')),
  reviewed_by_user_id UUID REFERENCES users(id) ON DELETE RESTRICT,
  reviewed_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE auth_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  active_organization_id UUID REFERENCES organizations(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  idle_expires_at TIMESTAMPTZ NOT NULL,
  absolute_expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  revocation_reason VARCHAR(64),
  authz_version_at_issue INTEGER NOT NULL,
  user_agent_hash VARCHAR(64)
);
CREATE INDEX idx_auth_sessions_user ON auth_sessions(user_id, revoked_at);

CREATE TABLE refresh_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES auth_sessions(id) ON DELETE CASCADE,
  family_id UUID NOT NULL,
  token_hash VARCHAR(128) NOT NULL UNIQUE,
  parent_token_id UUID REFERENCES refresh_tokens(id) ON DELETE SET NULL,
  replaced_by_token_id UUID REFERENCES refresh_tokens(id) ON DELETE SET NULL,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
);
CREATE INDEX idx_refresh_tokens_family ON refresh_tokens(family_id);
CREATE INDEX idx_refresh_tokens_session ON refresh_tokens(session_id);

-- 3. Recipient Capabilities & Capacities
CREATE TABLE recipient_capabilities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL UNIQUE REFERENCES organizations(id) ON DELETE CASCADE,
  supports_ambient BOOLEAN NOT NULL DEFAULT TRUE,
  supports_chilled BOOLEAN NOT NULL DEFAULT FALSE,
  supports_frozen BOOLEAN NOT NULL DEFAULT FALSE,
  pickup_window_start TIMESTAMPTZ NOT NULL,
  pickup_window_end TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (pickup_window_end > pickup_window_start)
);

CREATE TABLE category_capacity (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  category_id UUID NOT NULL REFERENCES food_categories(id) ON DELETE RESTRICT,
  unit VARCHAR(8) NOT NULL CHECK (unit IN ('KG', 'UNIT')),
  max_capacity NUMERIC(12, 3) NOT NULL CHECK (max_capacity > 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, category_id, unit),
  CHECK (unit <> 'UNIT' OR max_capacity = TRUNC(max_capacity))
);

-- 4. Core Donor / Recipient Workflow
CREATE TABLE listings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  donor_org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  created_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  category_id UUID NOT NULL REFERENCES food_categories(id) ON DELETE RESTRICT,
  service_area_id UUID NOT NULL REFERENCES service_areas(id) ON DELETE RESTRICT,
  title VARCHAR(255) NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  storage_type VARCHAR(16) NOT NULL CHECK (storage_type IN ('AMBIENT', 'CHILLED', 'FROZEN')),
  unit VARCHAR(8) NOT NULL CHECK (unit IN ('KG', 'UNIT')),
  total_quantity NUMERIC(12, 3) NOT NULL CHECK (total_quantity > 0),
  available_quantity NUMERIC(12, 3) NOT NULL CHECK (available_quantity >= 0 AND available_quantity <= total_quantity),
  pickup_window_start TIMESTAMPTZ NOT NULL,
  pickup_window_end TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  pickup_instructions_private TEXT NOT NULL DEFAULT '',
  status VARCHAR(24) NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'PUBLISHED', 'FULLY_ALLOCATED', 'EXPIRED', 'CANCELLED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (pickup_window_end > pickup_window_start),
  CHECK (unit <> 'UNIT' OR (total_quantity = TRUNC(total_quantity) AND available_quantity = TRUNC(available_quantity)))
);
CREATE INDEX idx_listings_status_area ON listings(status, service_area_id, expires_at);

CREATE TABLE media_objects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  s3_bucket VARCHAR(128) NOT NULL,
  s3_key VARCHAR(512) NOT NULL UNIQUE,
  mime_type VARCHAR(128) NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  sha256_digest VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE listing_media (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id UUID NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  media_object_id UUID NOT NULL REFERENCES media_objects(id) ON DELETE CASCADE,
  display_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE (listing_id, media_object_id)
);

CREATE TABLE match_recommendations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id UUID NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  recipient_org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  scoring_version VARCHAR(32) NOT NULL,
  is_eligible BOOLEAN NOT NULL,
  exclusion_reason TEXT,
  total_score NUMERIC(5, 2) NOT NULL CHECK (total_score >= 0 AND total_score <= 100),
  computed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (listing_id, recipient_org_id)
);

CREATE TABLE match_factors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recommendation_id UUID NOT NULL REFERENCES match_recommendations(id) ON DELETE CASCADE,
  factor_name VARCHAR(64) NOT NULL,
  weight NUMERIC(5, 2) NOT NULL,
  raw_score NUMERIC(5, 2) NOT NULL,
  weighted_score NUMERIC(5, 2) NOT NULL
);

CREATE TABLE reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id UUID NOT NULL REFERENCES listings(id) ON DELETE RESTRICT,
  recipient_org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  requested_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  idempotency_key VARCHAR(128) NOT NULL,
  request_payload_hash VARCHAR(64) NOT NULL,
  unit VARCHAR(8) NOT NULL CHECK (unit IN ('KG', 'UNIT')),
  requested_quantity NUMERIC(12, 3) NOT NULL CHECK (requested_quantity > 0),
  held_quantity NUMERIC(12, 3) NOT NULL CHECK (held_quantity >= 0),
  status VARCHAR(32) NOT NULL DEFAULT 'PENDING_DONOR_DECISION'
    CHECK (status IN ('PENDING_DONOR_DECISION', 'APPROVED', 'REJECTED', 'EXPIRED', 'COMPLETED', 'DISPUTED')),
  decided_by_user_id UUID REFERENCES users(id) ON DELETE RESTRICT,
  decided_at TIMESTAMPTZ,
  decision_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (recipient_org_id, idempotency_key),
  CHECK (unit <> 'UNIT' OR (requested_quantity = TRUNC(requested_quantity) AND held_quantity = TRUNC(held_quantity)))
);
CREATE INDEX idx_reservations_listing ON reservations(listing_id, status);
CREATE INDEX idx_reservations_recipient ON reservations(recipient_org_id, status);

CREATE TABLE handover_confirmations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id UUID NOT NULL UNIQUE REFERENCES reservations(id) ON DELETE RESTRICT,
  confirmed_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  handover_quantity NUMERIC(12, 3) NOT NULL CHECK (handover_quantity >= 0),
  notes TEXT,
  confirmed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE receipt_confirmations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id UUID NOT NULL UNIQUE REFERENCES reservations(id) ON DELETE RESTRICT,
  confirmed_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  handover_quantity NUMERIC(12, 3) NOT NULL CHECK (handover_quantity >= 0),
  received_quantity NUMERIC(12, 3) NOT NULL CHECK (received_quantity >= 0),
  discrepancy_flag BOOLEAN NOT NULL DEFAULT FALSE,
  notes TEXT,
  confirmed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE traceability_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type VARCHAR(64) NOT NULL,
  entity_id UUID NOT NULL,
  organization_id UUID REFERENCES organizations(id) ON DELETE RESTRICT,
  actor_user_id UUID REFERENCES users(id) ON DELETE RESTRICT,
  event_type VARCHAR(64) NOT NULL,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_traceability_entity ON traceability_events(entity_type, entity_id, created_at);

-- 5. Agent & MCP
CREATE TABLE ai_agent_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  prompt_summary TEXT NOT NULL,
  status VARCHAR(24) NOT NULL,
  tool_calls_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE TABLE allocation_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_run_id UUID NOT NULL REFERENCES ai_agent_runs(id) ON DELETE CASCADE,
  recipient_org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  plan_hash VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE allocation_plan_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id UUID NOT NULL REFERENCES allocation_plans(id) ON DELETE CASCADE,
  listing_id UUID NOT NULL REFERENCES listings(id) ON DELETE RESTRICT,
  proposed_quantity NUMERIC(12, 3) NOT NULL CHECK (proposed_quantity > 0),
  unit VARCHAR(8) NOT NULL CHECK (unit IN ('KG', 'UNIT'))
);

CREATE TABLE confirmation_references (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference_hash VARCHAR(128) NOT NULL UNIQUE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  plan_id UUID REFERENCES allocation_plans(id) ON DELETE SET NULL,
  listing_id UUID NOT NULL REFERENCES listings(id) ON DELETE RESTRICT,
  proposed_quantity NUMERIC(12, 3) NOT NULL CHECK (proposed_quantity > 0),
  unit VARCHAR(8) NOT NULL CHECK (unit IN ('KG', 'UNIT')),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE mcp_access_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  token_hash VARCHAR(128) NOT NULL UNIQUE,
  label VARCHAR(128) NOT NULL,
  scopes TEXT[] NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE mcp_tool_invocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  principal_type VARCHAR(32) NOT NULL,
  principal_id UUID NOT NULL,
  organization_id UUID REFERENCES organizations(id) ON DELETE SET NULL,
  tool_name VARCHAR(64) NOT NULL,
  input_digest VARCHAR(64) NOT NULL,
  outcome VARCHAR(32) NOT NULL,
  duration_ms INTEGER NOT NULL,
  correlation_id VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
