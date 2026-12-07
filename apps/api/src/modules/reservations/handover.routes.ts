import { Router, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { ConfirmHandoverSchema } from '@freshbridge/contracts';
import type { JwtConfig } from '../../infrastructure/jwt/tokens.js';
import { requireAuth } from '../../middleware/auth.js';
import { DomainError } from '../organizations/organizations.service.js';
import { createHandoverService } from './handover.service.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createHandoverRouter(deps: { pool: Pool; jwtConfig: JwtConfig }): Router {
  const router = Router();
  const service = createHandoverService(deps.pool);
  router.use(requireAuth(deps));

  router.post('/:id/handover', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const reservationId = String(req.params['id'] ?? '');
    if (!UUID_REGEX.test(reservationId)) {
      res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'Invalid reservation ID', requestId },
      });
      return;
    }

    const parsed = ConfirmHandoverSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid handover confirmation payload',
          requestId,
          details: parsed.error.flatten(),
        },
      });
      return;
    }

    try {
      const handover = await service.confirmHandover(req.auth!, reservationId, parsed.data);
      res.status(201).json(handover);
    } catch (err) {
      if (err instanceof DomainError) {
        res.status(err.status).json({ error: { code: err.code, message: err.message, requestId } });
        return;
      }
      throw err;
    }
  });

  return router;
}
