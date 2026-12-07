import { Router, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import {
  AdminReviewVerificationSchema,
  SubmitVerificationSchema,
  UpdateOrganizationProfileSchema,
  UpdateRecipientCapabilitiesSchema,
} from '@freshbridge/contracts';
import type { JwtConfig } from '../../infrastructure/jwt/tokens.js';
import { requireAuth } from '../../middleware/auth.js';
import { createOrganizationsService, DomainError } from './organizations.service.js';

export function createOrganizationsRouter(deps: { pool: Pool; jwtConfig: JwtConfig }): {
  orgRouter: Router;
  adminOrgRouter: Router;
} {
  const service = createOrganizationsService(deps.pool);
  const authMiddleware = requireAuth(deps);

  const orgRouter = Router();
  orgRouter.use(authMiddleware);

  orgRouter.get('/me', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const activeOrg = req.auth!.activeOrganization;
    if (!activeOrg) {
      res.status(403).json({
        error: {
          code: 'NO_ACTIVE_ORGANIZATION',
          message: 'Authenticated user has no active organization membership',
          requestId,
        },
      });
      return;
    }

    try {
      const profile = await service.getMyOrganization(activeOrg.id, activeOrg.role);
      res.status(200).json(profile);
    } catch (err) {
      if (err instanceof DomainError) {
        res.status(err.status).json({ error: { code: err.code, message: err.message, requestId } });
        return;
      }
      throw err;
    }
  });

  orgRouter.patch('/me', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const activeOrg = req.auth!.activeOrganization;
    if (!activeOrg) {
      res.status(403).json({
        error: {
          code: 'NO_ACTIVE_ORGANIZATION',
          message: 'Authenticated user has no active organization membership',
          requestId,
        },
      });
      return;
    }

    const parsed = UpdateOrganizationProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid organization profile update payload',
          requestId,
          details: parsed.error.flatten(),
        },
      });
      return;
    }

    try {
      const updated = await service.updateMyOrganization(
        activeOrg.id,
        req.auth!.user.id,
        activeOrg.role,
        parsed.data,
      );
      res.status(200).json(updated);
    } catch (err) {
      if (err instanceof DomainError) {
        res.status(err.status).json({ error: { code: err.code, message: err.message, requestId } });
        return;
      }
      throw err;
    }
  });

  orgRouter.post('/me/verification', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const activeOrg = req.auth!.activeOrganization;
    if (!activeOrg) {
      res.status(403).json({
        error: {
          code: 'NO_ACTIVE_ORGANIZATION',
          message: 'Authenticated user has no active organization membership',
          requestId,
        },
      });
      return;
    }

    const parsed = SubmitVerificationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid verification submission payload',
          requestId,
          details: parsed.error.flatten(),
        },
      });
      return;
    }

    try {
      const record = await service.submitVerification(
        activeOrg.id,
        req.auth!.user.id,
        activeOrg.role,
        parsed.data,
      );
      res.status(201).json(record);
    } catch (err) {
      if (err instanceof DomainError) {
        res.status(err.status).json({ error: { code: err.code, message: err.message, requestId } });
        return;
      }
      throw err;
    }
  });

  orgRouter.get('/me/capabilities', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const activeOrg = req.auth!.activeOrganization;
    if (!activeOrg || activeOrg.orgType !== 'NGO') {
      res.status(403).json({
        error: {
          code: 'NGO_ORG_REQUIRED',
          message: 'Active NGO membership is required',
          requestId,
        },
      });
      return;
    }

    const caps = await service.getMyCapabilities(activeOrg.id);
    res.status(200).json(caps);
  });

  orgRouter.put('/me/capabilities', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const activeOrg = req.auth!.activeOrganization;
    if (!activeOrg) {
      res.status(403).json({
        error: {
          code: 'NO_ACTIVE_ORGANIZATION',
          message: 'Authenticated user has no active organization membership',
          requestId,
        },
      });
      return;
    }

    const parsed = UpdateRecipientCapabilitiesSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid capabilities payload',
          requestId,
          details: parsed.error.flatten(),
        },
      });
      return;
    }

    try {
      const updated = await service.updateMyCapabilities(
        activeOrg.id,
        activeOrg.orgType,
        req.auth!.user.id,
        activeOrg.role,
        parsed.data,
      );
      res.status(200).json(updated);
    } catch (err) {
      if (err instanceof DomainError) {
        res.status(err.status).json({ error: { code: err.code, message: err.message, requestId } });
        return;
      }
      throw err;
    }
  });

  const adminOrgRouter = Router();
  adminOrgRouter.use(authMiddleware);

  adminOrgRouter.get('/', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    if (!req.auth!.user.isPlatformAdmin) {
      res.status(403).json({
        error: {
          code: 'ADMIN_REQUIRED',
          message: 'Explicit platform admin permission is required',
          requestId,
        },
      });
      return;
    }
    const orgs = await service.listOrganizationsForAdmin();
    res.status(200).json({ organizations: orgs });
  });

  adminOrgRouter.post('/:id/verification', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    if (!req.auth!.user.isPlatformAdmin) {
      res.status(403).json({
        error: {
          code: 'ADMIN_REQUIRED',
          message: 'Explicit platform admin permission is required',
          requestId,
        },
      });
      return;
    }

    const parsed = AdminReviewVerificationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid admin verification decision payload',
          requestId,
          details: parsed.error.flatten(),
        },
      });
      return;
    }

    const orgId = String(req.params['id'] ?? '');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orgId)) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid organization ID format',
          requestId,
        },
      });
      return;
    }

    try {
      const record = await service.reviewVerification(orgId, req.auth!.user.id, parsed.data);
      res.status(200).json(record);
    } catch (err) {
      if (err instanceof DomainError) {
        res.status(err.status).json({ error: { code: err.code, message: err.message, requestId } });
        return;
      }
      throw err;
    }
  });

  return { orgRouter, adminOrgRouter };
}
