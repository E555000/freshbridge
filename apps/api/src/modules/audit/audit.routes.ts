import { Router, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import type { TraceabilityEvent } from '@freshbridge/contracts';
import type { JwtConfig } from '../../infrastructure/jwt/tokens.js';
import { requireAuth } from '../../middleware/auth.js';

export function createAuditRouter(deps: { pool: Pool; jwtConfig: JwtConfig }): Router {
  const router = Router();
  router.use(requireAuth(deps));

  router.get('/events', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const org = req.auth!.activeOrganization;
    const isAdmin = req.auth!.user.isPlatformAdmin;

    if (!isAdmin && !org) {
      res.status(403).json({
        error: {
          code: 'NO_ACTIVE_ORGANIZATION',
          message: 'Active organization membership is required',
          requestId,
        },
      });
      return;
    }

    const resDb = await deps.pool.query<{
      id: string;
      entity_type: string;
      entity_id: string;
      organization_id: string | null;
      actor_user_id: string | null;
      event_type: string;
      payload_json: Record<string, unknown>;
      created_at: Date;
    }>(
      isAdmin && !org
        ? `SELECT id, entity_type, entity_id, organization_id, actor_user_id, event_type, payload_json, created_at
           FROM traceability_events
           ORDER BY created_at DESC
           LIMIT 100`
        : `SELECT id, entity_type, entity_id, organization_id, actor_user_id, event_type, payload_json, created_at
           FROM traceability_events
           WHERE organization_id = $1
           ORDER BY created_at DESC
           LIMIT 100`,
      isAdmin && !org ? [] : [org!.id],
    );

    const events: TraceabilityEvent[] = resDb.rows.map((r) => ({
      id: r.id,
      entityType: r.entity_type,
      entityId: r.entity_id,
      organizationId: r.organization_id,
      actorUserId: r.actor_user_id,
      eventType: r.event_type,
      payload: r.payload_json ?? {},
      createdAt: r.created_at.toISOString(),
    }));

    res.status(200).json({ events });
  });

  return router;
}
