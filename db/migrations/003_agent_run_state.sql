-- FreshBridge Migration 003 — Agent run trace and confirmation operation binding

ALTER TABLE ai_agent_runs
  ADD COLUMN steps_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN preview_json JSONB;

ALTER TABLE confirmation_references
  ADD COLUMN operation VARCHAR(64) NOT NULL DEFAULT 'create_reservation_request';
