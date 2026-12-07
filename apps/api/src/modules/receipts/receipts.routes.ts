import { Router, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { ConfirmReceiptSchema } from '@freshbridge/contracts';
import type { JwtConfig } from '../../infrastructure/jwt/tokens.js';
import { requireAuth } from '../../middleware/auth.js';
import { DomainError } from '../organizations/organizations.service.js';
import { createReceiptsService } from './receipts.service.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createReceiptsRouter(deps: { pool: Pool; jwtConfig: JwtConfig }): Router {
  const router = Router();
  const service = createReceiptsService(deps.pool);
  router.use(requireAuth(deps));

  router.post('/:id/receipt', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const reservationId = String(req.params['id'] ?? '');
    if (!UUID_REGEX.test(reservationId)) {
      res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'Invalid reservation ID', requestId },
      });
      return;
    }

    const parsed = ConfirmReceiptSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid receipt confirmation payload',
          requestId,
          details: parsed.error.flatten(),
        },
      });
      return;
    }

    try {
      const receipt = await service.confirmReceipt(req.auth!, reservationId, parsed.data);
      res.status(201).json(receipt);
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
