import { Router, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import type { JwtConfig } from '../../infrastructure/jwt/tokens.js';
import { requireAuth } from '../../middleware/auth.js';
import { DomainError } from '../organizations/organizations.service.js';
import { createMatchingService } from './matching.service.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createMatchingRouter(deps: { pool: Pool; jwtConfig: JwtConfig }): {
  matchesRouter: Router;
  listingMatchesHandler: ReturnType<typeof Router>;
} {
  const service = createMatchingService(deps.pool);
  const authMiddleware = requireAuth(deps);

  const matchesRouter = Router();
  matchesRouter.use(authMiddleware);

  matchesRouter.get('/', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    try {
      const result = await service.getMatchesForNgo(req.auth!);
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof DomainError) {
        res.status(err.status).json({ error: { code: err.code, message: err.message, requestId } });
        return;
      }
      throw err;
    }
  });

  const listingMatchesHandler = Router({ mergeParams: true });
  listingMatchesHandler.use(authMiddleware);

  listingMatchesHandler.get('/:id/matches', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const listingId = String(req.params['id'] ?? '');
    if (!UUID_REGEX.test(listingId)) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid listing ID', requestId } });
      return;
    }

    try {
      const result = await service.getMatchesForListing(req.auth!, listingId);
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof DomainError) {
        res.status(err.status).json({ error: { code: err.code, message: err.message, requestId } });
        return;
      }
      throw err;
    }
  });

  return { matchesRouter, listingMatchesHandler };
}
