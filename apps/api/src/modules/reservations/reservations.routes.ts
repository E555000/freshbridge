import { Router, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import {
  CreateReservationSchema,
  ReservationDecisionSchema,
} from '@freshbridge/contracts';
import type { JwtConfig } from '../../infrastructure/jwt/tokens.js';
import { requireAuth } from '../../middleware/auth.js';
import { DomainError } from '../organizations/organizations.service.js';
import { createReservationsService } from './reservations.service.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createReservationsRouter(deps: { pool: Pool; jwtConfig: JwtConfig }): Router {
  const router = Router();
  const service = createReservationsService(deps.pool);
  router.use(requireAuth(deps));

  router.get('/', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    try {
      const reservations = await service.listReservations(req.auth!);
      res.status(200).json({ reservations });
    } catch (err) {
      if (err instanceof DomainError) {
        res.status(err.status).json({ error: { code: err.code, message: err.message, requestId } });
        return;
      }
      throw err;
    }
  });

  router.post('/', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const parsed = CreateReservationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid reservation request payload',
          requestId,
          details: parsed.error.flatten(),
        },
      });
      return;
    }

    const headerKey = req.header('idempotency-key')?.trim();
    const idempotencyKey = headerKey || parsed.data.idempotencyKey;
    if (!idempotencyKey || idempotencyKey.length < 8 || idempotencyKey.length > 128) {
      res.status(400).json({
        error: {
          code: 'MISSING_IDEMPOTENCY_KEY',
          message: 'An Idempotency-Key header or idempotencyKey of 8-128 characters is required',
          requestId,
        },
      });
      return;
    }

    try {
      const { reservation, replayed } = await service.createReservation(
        req.auth!,
        parsed.data,
        idempotencyKey,
      );
      res.status(replayed ? 200 : 201).json(reservation);
    } catch (err) {
      if (err instanceof DomainError) {
        res.status(err.status).json({ error: { code: err.code, message: err.message, requestId } });
        return;
      }
      throw err;
    }
  });

  router.post('/:id/decision', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const reservationId = String(req.params['id'] ?? '');
    if (!UUID_REGEX.test(reservationId)) {
      res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'Invalid reservation ID', requestId },
      });
      return;
    }

    const parsed = ReservationDecisionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid reservation decision payload',
          requestId,
          details: parsed.error.flatten(),
        },
      });
      return;
    }

    try {
      const updated = await service.decideReservation(req.auth!, reservationId, parsed.data);
      res.status(200).json(updated);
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
