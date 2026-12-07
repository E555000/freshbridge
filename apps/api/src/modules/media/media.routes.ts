import { Router, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { ReplaceMediaSchema, UploadMediaSchema } from '@freshbridge/contracts';
import type { ApiEnv } from '../../config/env.js';
import type { JwtConfig } from '../../infrastructure/jwt/tokens.js';
import type { ObjectStorage } from '../../infrastructure/s3/object-storage.js';
import { requireAuth } from '../../middleware/auth.js';
import { DomainError } from '../organizations/organizations.service.js';
import { createMediaService } from './media.service.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createMediaRouter(deps: {
  pool: Pool;
  env: ApiEnv;
  jwtConfig: JwtConfig;
  storage: ObjectStorage;
}): Router {
  const router = Router();
  const service = createMediaService({
    pool: deps.pool,
    env: deps.env,
    storage: deps.storage,
  });
  router.use(requireAuth({ pool: deps.pool, jwtConfig: deps.jwtConfig }));

  router.post('/upload', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const parsed = UploadMediaSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid media upload payload',
          requestId,
          details: parsed.error.flatten(),
        },
      });
      return;
    }

    try {
      const media = await service.upload(req.auth!, parsed.data);
      res.status(201).json(media);
    } catch (error) {
      if (error instanceof DomainError) {
        res.status(error.status).json({ error: { code: error.code, message: error.message, requestId } });
        return;
      }
      throw error;
    }
  });

  router.get('/:id/versions', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const mediaObjectId = String(req.params['id'] ?? '');
    if (!UUID_REGEX.test(mediaObjectId)) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid media ID', requestId } });
      return;
    }

    try {
      const versions = await service.listVersions(req.auth!, mediaObjectId);
      res.status(200).json({ versions });
    } catch (error) {
      if (error instanceof DomainError) {
        res.status(error.status).json({ error: { code: error.code, message: error.message, requestId } });
        return;
      }
      throw error;
    }
  });

  router.get('/:id/presigned-url', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const mediaObjectId = String(req.params['id'] ?? '');
    const versionId = typeof req.query['versionId'] === 'string' ? req.query['versionId'] : undefined;
    if (!UUID_REGEX.test(mediaObjectId)) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid media ID', requestId } });
      return;
    }

    try {
      const url = await service.createPresignedDownloadUrl(req.auth!, mediaObjectId, versionId);
      res.status(200).json({ url, expiresIn: deps.env.S3_PRESIGN_TTL_SECONDS });
    } catch (error) {
      if (error instanceof DomainError) {
        res.status(error.status).json({ error: { code: error.code, message: error.message, requestId } });
        return;
      }
      throw error;
    }
  });

  router.get('/:id/download', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const mediaObjectId = String(req.params['id'] ?? '');
    const versionId = typeof req.query['versionId'] === 'string' ? req.query['versionId'] : undefined;
    if (!UUID_REGEX.test(mediaObjectId)) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid media ID', requestId } });
      return;
    }

    try {
      const object = await service.download(req.auth!, mediaObjectId, versionId);
      res.setHeader('content-type', object.mimeType);
      res.setHeader('content-length', object.body.byteLength);
      res.status(200).send(object.body);
    } catch (error) {
      if (error instanceof DomainError) {
        res.status(error.status).json({ error: { code: error.code, message: error.message, requestId } });
        return;
      }
      throw error;
    }
  });

  router.put('/:id', async (req: Request, res: Response) => {
    const requestId = String(res.locals['requestId'] ?? 'unknown');
    const mediaObjectId = String(req.params['id'] ?? '');
    if (!UUID_REGEX.test(mediaObjectId)) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid media ID', requestId } });
      return;
    }

    const parsed = ReplaceMediaSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid media replacement payload',
          requestId,
          details: parsed.error.flatten(),
        },
      });
      return;
    }

    try {
      const media = await service.replace(req.auth!, mediaObjectId, parsed.data);
      res.status(200).json(media);
    } catch (error) {
      if (error instanceof DomainError) {
        res.status(error.status).json({ error: { code: error.code, message: error.message, requestId } });
        return;
      }
      throw error;
    }
  });

  return router;
}
