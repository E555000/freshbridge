import { Router, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import type { JwtConfig } from '../../infrastructure/jwt/tokens.js';
import { requireAuth } from '../../middleware/auth.js';
import { DomainError } from '../organizations/organizations.service.js';
import { createReportsService } from './reports.service.js';

export function createReportsRouter(deps: { pool: Pool; jwtConfig: JwtConfig }): Router {
  const router = Router();
  const service = createReportsService(deps.pool);
  router.use(requireAuth(deps));

  router.get('/impact', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    try {
      const summary = await service.getImpactSummary(req.auth!);
      res.status(200).json(summary);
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
