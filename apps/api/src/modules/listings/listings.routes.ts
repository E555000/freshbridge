import { Router, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import {
  CreateListingSchema,
  ListingStatusSchema,
  QuantityUnitSchema,
  StorageTypeSchema,
  UpdateListingSchema,
} from '@freshbridge/contracts';
import type { JwtConfig } from '../../infrastructure/jwt/tokens.js';
import { requireAuth } from '../../middleware/auth.js';
import { DomainError } from '../organizations/organizations.service.js';
import { createListingsService, type SearchListingsFilters } from './listings.service.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createListingsRouter(deps: { pool: Pool; jwtConfig: JwtConfig }): Router {
  const router = Router();
  const service = createListingsService(deps.pool);
  router.use(requireAuth(deps));

  router.get('/', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const filters: SearchListingsFilters = {};

    if (typeof req.query['categoryId'] === 'string' && UUID_REGEX.test(req.query['categoryId'])) {
      filters.categoryId = req.query['categoryId'];
    }
    if (typeof req.query['serviceAreaId'] === 'string' && UUID_REGEX.test(req.query['serviceAreaId'])) {
      filters.serviceAreaId = req.query['serviceAreaId'];
    }
    if (typeof req.query['unit'] === 'string') {
      const parsedUnit = QuantityUnitSchema.safeParse(req.query['unit']);
      if (parsedUnit.success) filters.unit = parsedUnit.data;
    }
    if (typeof req.query['storageType'] === 'string') {
      const parsedStorage = StorageTypeSchema.safeParse(req.query['storageType']);
      if (parsedStorage.success) filters.storageType = parsedStorage.data;
    }
    if (typeof req.query['status'] === 'string') {
      const parsedStatus = ListingStatusSchema.safeParse(req.query['status']);
      if (parsedStatus.success) filters.status = parsedStatus.data;
    }

    try {
      const listings = await service.listListings(req.auth!, filters);
      res.status(200).json({ listings });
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
    const parsed = CreateListingSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid listing creation payload',
          requestId,
          details: parsed.error.flatten(),
        },
      });
      return;
    }

    try {
      const created = await service.createListing(req.auth!, parsed.data);
      res.status(201).json(created);
    } catch (err) {
      if (err instanceof DomainError) {
        res.status(err.status).json({ error: { code: err.code, message: err.message, requestId } });
        return;
      }
      throw err;
    }
  });

  router.get('/:id', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const id = String(req.params['id'] ?? '');
    if (!UUID_REGEX.test(id)) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid listing ID', requestId } });
      return;
    }

    try {
      const detail = await service.getListingById(req.auth!, id);
      res.status(200).json(detail);
    } catch (err) {
      if (err instanceof DomainError) {
        res.status(err.status).json({ error: { code: err.code, message: err.message, requestId } });
        return;
      }
      throw err;
    }
  });

  router.patch('/:id', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const id = String(req.params['id'] ?? '');
    if (!UUID_REGEX.test(id)) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid listing ID', requestId } });
      return;
    }

    const parsed = UpdateListingSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid listing update payload',
          requestId,
          details: parsed.error.flatten(),
        },
      });
      return;
    }

    try {
      const updated = await service.updateListing(req.auth!, id, parsed.data);
      res.status(200).json(updated);
    } catch (err) {
      if (err instanceof DomainError) {
        res.status(err.status).json({ error: { code: err.code, message: err.message, requestId } });
        return;
      }
      throw err;
    }
  });

  router.post('/:id/publish', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const id = String(req.params['id'] ?? '');
    if (!UUID_REGEX.test(id)) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid listing ID', requestId } });
      return;
    }

    try {
      const published = await service.publishListing(req.auth!, id);
      res.status(200).json(published);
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
