import crypto from 'node:crypto';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import type { Pool } from 'pg';
import type { ErrorEnvelope, HealthResponse } from '@freshbridge/contracts';
import type { ApiEnv } from './config/env.js';
import type { JwtConfig } from './infrastructure/jwt/tokens.js';
import { logger } from './infrastructure/logging/logger.js';
import { createAuditRouter } from './modules/audit/audit.routes.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { createCatalogRouter } from './modules/catalog/catalog.routes.js';
import { createListingsRouter } from './modules/listings/listings.routes.js';
import { createMatchingRouter } from './modules/matching/matching.routes.js';
import { createOrganizationsRouter } from './modules/organizations/organizations.routes.js';
import { createReceiptsRouter } from './modules/receipts/receipts.routes.js';
import { createReportsRouter } from './modules/reports/reports.routes.js';
import { createMediaRouter } from './modules/media/media.routes.js';
import { createMcpRouter } from './modules/mcp/mcp.routes.js';
import { createAgentRouter } from './modules/agent/agent.routes.js';
import { createHandoverRouter } from './modules/reservations/handover.routes.js';
import { createReservationsRouter } from './modules/reservations/reservations.routes.js';
import {
  createObjectStorage,
  type ObjectStorage,
} from './infrastructure/s3/object-storage.js';

export interface AppDependencies {
  checkDb: () => Promise<boolean>;
  pool?: Pool;
  env?: ApiEnv;
  jwtConfig?: JwtConfig;
  storage?: ObjectStorage;
}

export function createApp({ checkDb, pool, env, jwtConfig, storage }: AppDependencies): express.Express {
  const app = express();

  // Nginx is the only public ingress; trust exactly one proxy hop for correct client IPs.
  app.set('trust proxy', 1);

  app.use((req: Request, res: Response, next: NextFunction) => {
    const requestId = req.header('x-request-id') ?? crypto.randomUUID();
    res.locals['requestId'] = requestId;
    res.setHeader('x-request-id', requestId);
    next();
  });

  app.use(helmet());
  app.use(express.json({ limit: '10mb' }));
  app.use(cookieParser());

  app.get('/health/live', (_req: Request, res: Response) => {
    const body: HealthResponse = {
      status: 'ok',
      service: 'freshbridge-api',
      timestamp: new Date().toISOString(),
    };
    res.status(200).json(body);
  });

  const handleReadiness = async (_req: Request, res: Response) => {
    const dbUp = await checkDb();
    const body: HealthResponse = {
      status: dbUp ? 'ok' : 'unavailable',
      service: 'freshbridge-api',
      timestamp: new Date().toISOString(),
      checks: {
        database: dbUp ? 'up' : 'down',
      },
    };
    res.status(dbUp ? 200 : 503).json(body);
  };

  app.get('/health/ready', handleReadiness);
  app.get('/api/v1/health/ready', handleReadiness);

  if (pool && env && jwtConfig) {
    app.use('/api/v1/auth', createAuthRouter({ pool, env, jwtConfig }));
    const { orgRouter, adminOrgRouter } = createOrganizationsRouter({ pool, jwtConfig });
    app.use('/api/v1/organizations', orgRouter);
    app.use('/api/v1/admin/organizations', adminOrgRouter);
    app.use('/api/v1/catalog', createCatalogRouter({ pool, jwtConfig }));
    const { matchesRouter, listingMatchesHandler } = createMatchingRouter({ pool, jwtConfig });
    app.use('/api/v1/listings', listingMatchesHandler);
    app.use('/api/v1/listings', createListingsRouter({ pool, jwtConfig }));
    app.use('/api/v1/matches', matchesRouter);
    app.use('/api/v1/reservations', createHandoverRouter({ pool, jwtConfig }));
    app.use('/api/v1/reservations', createReceiptsRouter({ pool, jwtConfig }));
    app.use('/api/v1/reservations', createReservationsRouter({ pool, jwtConfig }));
    const objectStorage = storage ?? createObjectStorage(env);
    app.use('/api/v1/media', createMediaRouter({ pool, env, jwtConfig, storage: objectStorage }));
    app.use('/api/v1/mcp', createMcpRouter({ pool, env, jwtConfig }));
    app.use('/api/v1/agent', createAgentRouter({ pool, env, jwtConfig }));
    app.use('/api/v1/reports', createReportsRouter({ pool, jwtConfig }));
    app.use('/api/v1/audit', createAuditRouter({ pool, jwtConfig }));
  }

  app.use((_req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const envelope: ErrorEnvelope = {
      error: {
        code: 'NOT_FOUND',
        message: 'Resource not found',
        requestId,
      },
    };
    res.status(404).json(envelope);
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    logger.error({ err, requestId }, 'Unhandled API error');
    const envelope: ErrorEnvelope = {
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred',
        requestId,
      },
    };
    res.status(500).json(envelope);
  });

  return app;
}
