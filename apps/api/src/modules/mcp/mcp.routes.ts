import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { ApiEnv } from '../../config/env.js';
import type { JwtConfig } from '../../infrastructure/jwt/tokens.js';
import { requireAuth, type AuthenticatedContext } from '../../middleware/auth.js';
import { createListingsService, type SearchListingsFilters } from '../listings/listings.service.js';
import { createMatchingService } from '../matching/matching.service.js';
import { createOrganizationsService, DomainError } from '../organizations/organizations.service.js';
import { createReservationsService } from '../reservations/reservations.service.js';
import { buildSplitPlan } from './split-plan.js';
import {
  issueMcpToken,
  createConfirmationReference,
  revokeMcpToken,
  verifyMcpCredential,
  type McpScope,
  type McpTokenPrincipal,
} from './mcp-token.service.js';

declare module 'express-serve-static-core' {
  interface Request {
    mcpPrincipal?: McpTokenPrincipal;
  }
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const IssueMcpTokenSchema = z.object({
  userId: z.string().uuid(),
  organizationId: z.string().uuid(),
  scopes: z.array(z.string()).min(1).max(5),
  label: z.string().min(1).max(128),
  ttlSeconds: z.coerce.number().int().positive().max(31536000).optional(),
});

const CreateConfirmationSchema = z.object({
  listingId: z.string().uuid(),
  requestedQuantity: z.coerce.number().positive().max(1000000),
  confirmed: z.literal(true),
});

export function createMcpRouter(deps: {
  pool: Pool;
  env: ApiEnv;
  jwtConfig: JwtConfig;
}): Router {
  const router = Router();
  const listingsService = createListingsService(deps.pool);
  const matchingService = createMatchingService(deps.pool);
  const organizationsService = createOrganizationsService(deps.pool);
  const reservationsService = createReservationsService(deps.pool);

  const requireMcpToken: RequestHandler = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const authHeader = req.header('authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'MCP Bearer token is required', requestId },
      });
      return;
    }
    const rawToken = authHeader.slice('Bearer '.length).trim();
    try {
      const principal = await verifyMcpCredential(deps.pool, deps.env, rawToken, deps.jwtConfig.keyRing);
      req.mcpPrincipal = principal;
      next();
    } catch (err) {
      if (err instanceof DomainError) {
        res.status(err.status).json({ error: { code: err.code, message: err.message, requestId } });
        return;
      }
      next(err);
    }
  };

  const requireScope = (scope: McpScope): RequestHandler => {
    return (req: Request, res: Response, next: NextFunction) => {
      const requestId = String(res.locals['requestId'] ?? 'unknown');
      const principal = req.mcpPrincipal;
      if (!principal) {
        res.status(401).json({
          error: { code: 'UNAUTHORIZED', message: 'MCP principal missing', requestId },
        });
        return;
      }
      if (!principal.scopes.includes(scope)) {
        res.status(403).json({
          error: { code: 'MCP_SCOPE_FORBIDDEN', message: `MCP scope ${scope} is required`, requestId },
        });
        return;
      }
      next();
    };
  };

  const principalToAuthContext = (principal: McpTokenPrincipal): AuthenticatedContext => ({
    user: principal.user,
    activeOrganization: principal.activeOrganization,
    sessionId: principal.tokenId,
  });

  router.post('/verify', requireMcpToken, (req: Request, res: Response) => {
    const principal = req.mcpPrincipal!;
    res.status(200).json({ principal });
  });

  router.post('/tokens', requireAuth(deps), async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    if (!req.auth!.user.isPlatformAdmin) {
      res.status(403).json({
        error: { code: 'ADMIN_REQUIRED', message: 'Platform admin permission is required', requestId },
      });
      return;
    }
    const parsed = IssueMcpTokenSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid MCP token issuance payload',
          requestId,
          details: parsed.error.flatten(),
        },
      });
      return;
    }
    try {
      const token = await issueMcpToken(deps.pool, deps.env, parsed.data);
      res.status(201).json(token);
    } catch (err) {
      if (err instanceof DomainError) {
        res.status(err.status).json({ error: { code: err.code, message: err.message, requestId } });
        return;
      }
      throw err;
    }
  });

  router.post('/tokens/:id/revoke', requireAuth(deps), async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    if (!req.auth!.user.isPlatformAdmin) {
      res.status(403).json({
        error: { code: 'ADMIN_REQUIRED', message: 'Platform admin permission is required', requestId },
      });
      return;
    }
    const tokenId = String(req.params['id'] ?? '');
    if (!UUID_REGEX.test(tokenId)) {
      res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'Invalid MCP token ID', requestId },
      });
      return;
    }
    try {
      await revokeMcpToken(deps.pool, tokenId);
      res.status(204).end();
    } catch (err) {
      if (err instanceof DomainError) {
        res.status(err.status).json({ error: { code: err.code, message: err.message, requestId } });
        return;
      }
      throw err;
    }
  });

  router.use('/tools', requireMcpToken);

  router.use('/tools', (req: Request, res: Response, next: NextFunction) => {
    const startedAt = Date.now();
    res.locals['mcpStartedAt'] = startedAt;

    res.on('finish', () => {
      const principal = req.mcpPrincipal;
      if (!principal) {
        return;
      }
      const toolName = req.path.replace(/^\//, '') || 'unknown';
      const inputDigest = crypto
        .createHash('sha256')
        .update(JSON.stringify(req.body ?? {}))
        .digest('hex');
      const outcome = res.statusCode < 400 ? 'SUCCESS' : 'ERROR';
      const durationMs = Date.now() - startedAt;
      const correlationId = String(res.locals['requestId'] ?? crypto.randomUUID());

      deps.pool
        .query(
          `INSERT INTO mcp_tool_invocations (
             principal_type, principal_id, organization_id, tool_name,
             input_digest, outcome, duration_ms, correlation_id
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            'MCP_TOKEN',
            principal.tokenId,
            principal.activeOrganization.id,
            toolName,
            inputDigest,
            outcome,
            durationMs,
            correlationId,
          ],
        )
        .catch(() => {
          // Audit persistence must never break the tool response.
        });
    });

    next();
  });

  router.post('/tools/search_listings', requireScope('listings:read'), async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const principal = req.mcpPrincipal!;
    const parsed = z
      .object({
        categoryId: z.string().uuid().optional(),
        serviceAreaId: z.string().uuid().optional(),
        unit: z.enum(['KG', 'UNIT']).optional(),
        storageType: z.enum(['AMBIENT', 'CHILLED', 'FROZEN']).optional(),
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(50).default(20),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid search_listings input',
          requestId,
          details: parsed.error.flatten(),
        },
      });
      return;
    }

    const filters: SearchListingsFilters = {
      categoryId: parsed.data.categoryId,
      serviceAreaId: parsed.data.serviceAreaId,
      unit: parsed.data.unit,
      storageType: parsed.data.storageType,
    };

    try {
      // A model can invent a well-formed UUID. Say so explicitly instead of returning a misleading empty list.
      const known = await deps.pool.query<{ category_ok: boolean; area_ok: boolean }>(
        `SELECT ($1::uuid IS NULL OR EXISTS (SELECT 1 FROM food_categories WHERE id = $1::uuid)) AS category_ok,
                ($2::uuid IS NULL OR EXISTS (SELECT 1 FROM service_areas WHERE id = $2::uuid)) AS area_ok`,
        [filters.categoryId ?? null, filters.serviceAreaId ?? null],
      );
      const unknown = [
        known.rows[0]?.category_ok === false ? 'categoryId' : null,
        known.rows[0]?.area_ok === false ? 'serviceAreaId' : null,
      ].filter((field) => field !== null);
      if (unknown.length > 0) {
        throw new DomainError(
          400,
          'UNKNOWN_FILTER_ID',
          `${unknown.join(' and ')} does not exist. Call search_listings again without ${unknown.join(' and ')}.`,
        );
      }

      const auth = principalToAuthContext(principal);
      const listings = await listingsService.listListings(auth, filters);
      const { page, pageSize } = parsed.data;
      const offset = (page - 1) * pageSize;
      res.status(200).json({
        listings: listings.slice(offset, offset + pageSize),
        page,
        pageSize,
        total: listings.length,
      });
    } catch (err) {
      if (err instanceof DomainError) {
        res.status(err.status).json({ error: { code: err.code, message: err.message, requestId } });
        return;
      }
      throw err;
    }
  });

  router.post('/tools/get_match_recommendations', requireScope('matches:read'), async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const principal = req.mcpPrincipal!;
    const parsed = z
      .object({
        listingId: z.string().uuid().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid get_match_recommendations input',
          requestId,
          details: parsed.error.flatten(),
        },
      });
      return;
    }

    try {
      const auth = principalToAuthContext(principal);
      const org = principal.activeOrganization!;
      let result;
      if (parsed.data.listingId) {
        result = await matchingService.getMatchesForListing(auth, parsed.data.listingId);
        res.status(200).json(result);
        return;
      }
      if (org.orgType !== 'NGO') {
        res.status(400).json({
          error: {
            code: 'VALIDATION_ERROR',
            message: 'listingId is required for Business organizations',
            requestId,
          },
        });
        return;
      }
      result = await matchingService.getMatchesForNgo(auth);
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof DomainError) {
        res.status(err.status).json({ error: { code: err.code, message: err.message, requestId } });
        return;
      }
      throw err;
    }
  });


  router.post('/tools/get_recipient_capacity', requireScope('capacity:read'), async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const principal = req.mcpPrincipal!;
    const org = principal.activeOrganization!;
    if (org.orgType !== 'NGO') {
      res.status(403).json({
        error: { code: 'NGO_ORG_REQUIRED', message: 'Only NGO organizations have recipient capacity', requestId },
      });
      return;
    }

    try {
      const capabilities = await organizationsService.getMyCapabilities(org.id);
      res.status(200).json(capabilities);
    } catch (err) {
      if (err instanceof DomainError) {
        res.status(err.status).json({ error: { code: err.code, message: err.message, requestId } });
        return;
      }
      throw err;
    }
  });

  router.post('/tools/propose_split_plan', requireScope('allocations:propose'), async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const principal = req.mcpPrincipal!;
    const org = principal.activeOrganization!;
    const parsed = z
      .object({
        requestedQuantity: z.coerce.number().positive(),
        maxItems: z.coerce.number().int().min(1).max(10).default(3),
        listingId: z.string().uuid().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid propose_split_plan input',
          requestId,
          details: parsed.error.flatten(),
        },
      });
      return;
    }

    try {
      const auth = principalToAuthContext(principal);
      const { listingId, requestedQuantity, maxItems } = parsed.data;
      if (org.orgType !== 'NGO' && !listingId) {
        throw new DomainError(400, 'VALIDATION_ERROR', 'listingId is required for Business organizations');
      }
      const { matches } =
        org.orgType === 'NGO'
          ? await matchingService.getMatchesForNgo(auth)
          : await matchingService.getMatchesForListing(auth, listingId!);
      const eligible = matches.filter((match) => match.isEligible);
      if (listingId && !eligible.some((match) => match.listingId === listingId)) {
        throw new DomainError(
          422,
          'LISTING_NOT_ELIGIBLE',
          'This listing is not eligible. Choose a listing returned by get_match_recommendations.',
        );
      }

      const { plan, unallocatedQuantity } = buildSplitPlan(eligible, {
        requestedQuantity,
        maxItems,
        preferredListingId: listingId,
      });
      res.status(200).json({
        plan,
        requestedQuantity,
        unallocatedQuantity,
        advisory: true,
        note: 'Advisory allocation only; no hold or reservation write was performed',
      });
    } catch (err) {
      if (err instanceof DomainError) {
        res.status(err.status).json({ error: { code: err.code, message: err.message, requestId } });
        return;
      }
      throw err;
    }
  });


  router.post('/tools/create_reservation_request', requireScope('reservation:create'), async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const principal = req.mcpPrincipal!;
    const org = principal.activeOrganization!;
    const parsed = z
      .object({
        listingId: z.string().uuid(),
        requestedQuantity: z.coerce.number().positive(),
        unit: z.enum(['KG', 'UNIT']),
        confirmationReference: z.string().min(1).max(256),
        idempotencyKey: z.string().min(1).max(256),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid create_reservation_request input',
          requestId,
          details: parsed.error.flatten(),
        },
      });
      return;
    }
    if (org.orgType !== 'NGO') {
      res.status(403).json({
        error: { code: 'NGO_ORG_REQUIRED', message: 'Only NGO organizations can request reservations', requestId },
      });
      return;
    }

    try {
      const auth = principalToAuthContext(principal);
      const result = await reservationsService.createReservation(
        auth,
        {
          listingId: parsed.data.listingId,
          unit: parsed.data.unit,
          requestedQuantity: parsed.data.requestedQuantity,
        },
        parsed.data.idempotencyKey,
        { rawReference: parsed.data.confirmationReference, env: deps.env },
      );
      res.status(201).json({
        reservation: result.reservation,
        replayed: result.replayed,
        status: 'PENDING_DONOR_DECISION',
      });
    } catch (err) {
      if (err instanceof DomainError) {
        res.status(err.status).json({ error: { code: err.code, message: err.message, requestId } });
        return;
      }
      throw err;
    }
  });

  router.post('/confirmations', requireAuth(deps), async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const org = req.auth!.activeOrganization;
    if (!org || org.orgType !== 'NGO') {
      res.status(403).json({
        error: { code: 'NGO_ORG_REQUIRED', message: 'Active NGO membership is required', requestId },
      });
      return;
    }
    if (org.role !== 'OWNER' && org.role !== 'OPERATOR') {
      res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'Only OWNER or OPERATOR may confirm requests', requestId },
      });
      return;
    }

    const parsed = CreateConfirmationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid confirmation payload',
          requestId,
          details: parsed.error.flatten(),
        },
      });
      return;
    }

    try {
      const confirmation = await createConfirmationReference(deps.pool, deps.env, {
        userId: req.auth!.user.id,
        organizationId: org.id,
        listingId: parsed.data.listingId,
        requestedQuantity: parsed.data.requestedQuantity,
      });
      res.status(201).json(confirmation);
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

