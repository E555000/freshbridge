import { Router, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { ConfirmAgentRunSchema, StartAgentRunSchema } from '@freshbridge/contracts';
import type { ApiEnv } from '../../config/env.js';
import type { JwtConfig } from '../../infrastructure/jwt/tokens.js';
import { requireAuth } from '../../middleware/auth.js';
import { DomainError } from '../organizations/organizations.service.js';
import { createAgentService } from './agent.service.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createAgentRouter(deps: {
  pool: Pool;
  env: ApiEnv;
  jwtConfig: JwtConfig;
}): Router {
  const router = Router();
  const service = createAgentService(deps);
  router.use(requireAuth(deps));

  router.post('/runs', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const parsed = StartAgentRunSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid Agent run payload',
          requestId,
          details: parsed.error.flatten(),
        },
      });
      return;
    }

    try {
      const run = await service.startRun(req.auth!, parsed.data);
      res.status(201).json(run);
    } catch (err) {
      if (err instanceof DomainError) {
        res.status(err.status).json({ error: { code: err.code, message: err.message, requestId } });
        return;
      }
      throw err;
    }
  });

  router.get('/runs/:id', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const runId = String(req.params['id'] ?? '');
    if (!UUID_REGEX.test(runId)) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid Agent run ID', requestId } });
      return;
    }

    try {
      const run = await service.getRun(req.auth!, runId);
      res.status(200).json(run);
    } catch (err) {
      if (err instanceof DomainError) {
        res.status(err.status).json({ error: { code: err.code, message: err.message, requestId } });
        return;
      }
      throw err;
    }
  });

  router.post('/confirmations', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const parsed = ConfirmAgentRunSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid Agent confirmation payload',
          requestId,
          details: parsed.error.flatten(),
        },
      });
      return;
    }

    try {
      const result = await service.confirmRun(req.auth!, parsed.data);
      res.status(201).json(result);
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
