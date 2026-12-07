-- FreshBridge Migration 002 — Enforce append-only traceability events
CREATE OR REPLACE FUNCTION freshbridge_prevent_traceability_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'traceability_events is append-only; UPDATE and DELETE are forbidden'
    USING ERRCODE = 'check_violation';
END;
$$;

CREATE TRIGGER traceability_events_append_only
BEFORE UPDATE OR DELETE ON traceability_events
FOR EACH ROW
EXECUTE FUNCTION freshbridge_prevent_traceability_mutation();
