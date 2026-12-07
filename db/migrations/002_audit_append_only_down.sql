-- Rollback FreshBridge Migration 002
DROP TRIGGER IF EXISTS traceability_events_append_only ON traceability_events;
DROP FUNCTION IF EXISTS freshbridge_prevent_traceability_mutation();
