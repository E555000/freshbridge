import type { PoolClient } from 'pg';

export interface AuditEventInput {
  entityType: string;
  entityId: string;
  organizationId: string | null;
  actorUserId: string | null;
  eventType: string;
  payload?: Record<string, unknown>;
}

export async function recordAuditEvent(
  client: PoolClient,
  input: AuditEventInput,
): Promise<void> {
  await client.query(
    `INSERT INTO traceability_events (entity_type, entity_id, organization_id, actor_user_id, event_type, payload_json)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [
      input.entityType,
      input.entityId,
      input.organizationId,
      input.actorUserId,
      input.eventType,
      JSON.stringify(input.payload ?? {}),
    ],
  );
}
