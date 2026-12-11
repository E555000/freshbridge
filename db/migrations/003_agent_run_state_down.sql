-- Rollback FreshBridge Migration 003
ALTER TABLE confirmation_references
  DROP COLUMN IF EXISTS operation;

ALTER TABLE ai_agent_runs
  DROP COLUMN IF EXISTS preview_json,
  DROP COLUMN IF EXISTS steps_json;
