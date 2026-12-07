import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type {
  AllowedMediaMimeType,
  MediaObjectSummary,
  MediaVersion,
  ReplaceMedia,
  UploadMedia,
} from '@freshbridge/contracts';
import type { ApiEnv } from '../../config/env.js';
import type {
  ObjectStorage,
  ObjectStorageGetResult,
  ObjectVersionSummary,
} from '../../infrastructure/s3/object-storage.js';
import type { AuthenticatedContext } from '../../middleware/auth.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import { DomainError } from '../organizations/organizations.service.js';

interface MediaObjectRow {
  id: string;
  organization_id: string;
  s3_bucket: string;
  s3_key: string;
  mime_type: AllowedMediaMimeType;
  size_bytes: number;
  sha256_digest: string;
  created_at: Date;
  listing_media_id: string | null;
  display_order: number | null;
}

const MIME_EXTENSIONS: Record<AllowedMediaMimeType, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

function decodeBase64(contentBase64: string): Buffer {
  const normalized = contentBase64.replace(/\s/g, '');
  try {
    return Buffer.from(normalized, 'base64');
  } catch {
    throw new DomainError(400, 'INVALID_MEDIA_ENCODING', 'Media content must be valid base64');
  }
}

function detectMimeType(body: Buffer, expected: AllowedMediaMimeType): boolean {
  if (expected === 'image/png') {
    return (
      body.length >= 8 &&
      body[0] === 0x89 &&
      body[1] === 0x50 &&
      body[2] === 0x4e &&
      body[3] === 0x47 &&
      body[4] === 0x0d &&
      body[5] === 0x0a &&
      body[6] === 0x1a &&
      body[7] === 0x0a
    );
  }

  if (expected === 'image/jpeg') {
    return body.length >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff;
  }

  if (expected === 'image/webp') {
    return (
      body.length >= 12 &&
      body.subarray(0, 4).toString('ascii') === 'RIFF' &&
      body.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }

  if (expected === 'application/pdf') {
    return body.length >= 5 && body.subarray(0, 5).toString('ascii') === '%PDF-';
  }

  return false;
}

function assertValidMedia(body: Buffer, mimeType: AllowedMediaMimeType, maxBytes: number): void {
  if (body.byteLength === 0) {
    throw new DomainError(422, 'MEDIA_EMPTY', 'Media file is empty');
  }
  if (body.byteLength > maxBytes) {
    throw new DomainError(413, 'MEDIA_TOO_LARGE', `Media file exceeds the ${maxBytes}-byte limit`);
  }
  if (!detectMimeType(body, mimeType)) {
    throw new DomainError(422, 'MEDIA_SIGNATURE_MISMATCH', 'Media content does not match its MIME type');
  }
}

function toMediaVersion(version: ObjectVersionSummary): MediaVersion {
  return {
    versionId: version.versionId,
    sizeBytes: version.sizeBytes,
    lastModified: version.lastModified.toISOString(),
    isLatest: version.isLatest,
  };
}

async function fetchMediaObjectRow(
  client: Pool | PoolClient,
  mediaObjectId: string,
): Promise<MediaObjectRow | null> {
  const result = await client.query<MediaObjectRow>(
    `SELECT mo.id, mo.organization_id, mo.s3_bucket, mo.s3_key,
            mo.mime_type, mo.size_bytes, mo.sha256_digest, mo.created_at,
            lm.id AS listing_media_id, lm.display_order
     FROM media_objects mo
     LEFT JOIN listing_media lm ON lm.media_object_id = mo.id
     WHERE mo.id = $1
     LIMIT 1`,
    [mediaObjectId],
  );
  return result.rows[0] ?? null;
}

export interface MediaServiceDeps {
  pool: Pool;
  env: ApiEnv;
  storage: ObjectStorage;
}

export function createMediaService({ pool, env, storage }: MediaServiceDeps) {
  return {
    async upload(auth: AuthenticatedContext, input: UploadMedia): Promise<MediaObjectSummary> {
      const org = auth.activeOrganization;
      if (!org) {
        throw new DomainError(403, 'NO_ACTIVE_ORGANIZATION', 'Active organization membership is required');
      }
      if (org.orgType !== 'BUSINESS') {
        throw new DomainError(403, 'DONOR_ORG_REQUIRED', 'Only Business organizations may upload listing media');
      }
      if (org.role !== 'OWNER' && org.role !== 'OPERATOR') {
        throw new DomainError(403, 'FORBIDDEN', 'Only OWNER or OPERATOR may upload media');
      }
      if (!input.listingId) {
        throw new DomainError(400, 'LISTING_REQUIRED', 'A listingId is required for media upload');
      }

      const body = decodeBase64(input.contentBase64);
      assertValidMedia(body, input.mimeType, env.MEDIA_MAX_BYTES);

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const listingResult = await client.query<{ id: string; donor_org_id: string; status: string }>(
          `SELECT id, donor_org_id, status
           FROM listings
           WHERE id = $1
           LIMIT 1`,
          [input.listingId],
        );
        const listing = listingResult.rows[0];
        if (!listing || listing.donor_org_id !== org.id) {
          throw new DomainError(404, 'LISTING_NOT_FOUND', 'Listing not found');
        }
        if (listing.status === 'EXPIRED' || listing.status === 'CANCELLED') {
          throw new DomainError(
            409,
            'LISTING_NOT_EDITABLE',
            'Media cannot be uploaded to an expired or cancelled listing',
          );
        }

        const extension = MIME_EXTENSIONS[input.mimeType];
        const objectKey = `${env.S3_OBJECT_PREFIX}${org.id}/${crypto.randomUUID()}.${extension}`;

        const putResult = await storage.put({
          bucket: env.S3_BUCKET,
          key: objectKey,
          body,
          contentType: input.mimeType,
        });

        const digest = crypto.createHash('sha256').update(body).digest('hex');
        const insertResult = await client.query<{ id: string; created_at: Date }>(
          `INSERT INTO media_objects (
             organization_id, s3_bucket, s3_key, mime_type, size_bytes, sha256_digest
           )
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id, created_at`,
          [org.id, env.S3_BUCKET, objectKey, input.mimeType, body.byteLength, digest],
        );
        const mediaObjectId = insertResult.rows[0]!.id;

        const listingMediaResult = await client.query<{ id: string; display_order: number }>(
          `INSERT INTO listing_media (listing_id, media_object_id, display_order)
           VALUES ($1, $2, $3)
           RETURNING id, display_order`,
          [input.listingId, mediaObjectId, input.displayOrder ?? 0],
        );

        await recordAuditEvent(client, {
          entityType: 'media_object',
          entityId: mediaObjectId,
          organizationId: org.id,
          actorUserId: auth.user.id,
          eventType: 'MEDIA_UPLOADED',
          payload: {
            listingId: input.listingId,
            mimeType: input.mimeType,
            sizeBytes: body.byteLength,
          },
        });

        await client.query('COMMIT');

        return {
          id: mediaObjectId,
          organizationId: org.id,
          listingMediaId: listingMediaResult.rows[0]!.id,
          mimeType: input.mimeType,
          sizeBytes: body.byteLength,
          displayOrder: listingMediaResult.rows[0]!.display_order,
          currentVersionId: putResult.versionId,
          createdAt: insertResult.rows[0]!.created_at.toISOString(),
        };
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },

    async replace(
      auth: AuthenticatedContext,
      mediaObjectId: string,
      input: ReplaceMedia,
    ): Promise<MediaObjectSummary> {
      const org = auth.activeOrganization;
      if (!org) {
        throw new DomainError(403, 'NO_ACTIVE_ORGANIZATION', 'Active organization membership is required');
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const row = await fetchMediaObjectRow(client, mediaObjectId);
        if (!row || row.organization_id !== org.id) {
          throw new DomainError(404, 'MEDIA_NOT_FOUND', 'Media object not found');
        }

        const body = decodeBase64(input.contentBase64);
        const mimeType = input.mimeType ?? row.mime_type;
        assertValidMedia(body, mimeType, env.MEDIA_MAX_BYTES);

        const putResult = await storage.put({
          bucket: row.s3_bucket,
          key: row.s3_key,
          body,
          contentType: mimeType,
        });

        const digest = crypto.createHash('sha256').update(body).digest('hex');
        const updateResult = await client.query<{ created_at: Date }>(
          `UPDATE media_objects
           SET mime_type = $2,
               size_bytes = $3,
               sha256_digest = $4
           WHERE id = $1
           RETURNING created_at`,
          [mediaObjectId, mimeType, body.byteLength, digest],
        );

        await recordAuditEvent(client, {
          entityType: 'media_object',
          entityId: mediaObjectId,
          organizationId: org.id,
          actorUserId: auth.user.id,
          eventType: 'MEDIA_REPLACED',
          payload: {
            mimeType,
            sizeBytes: body.byteLength,
            versionId: putResult.versionId,
          },
        });

        await client.query('COMMIT');

        return {
          id: row.id,
          organizationId: row.organization_id,
          listingMediaId: row.listing_media_id,
          mimeType,
          sizeBytes: body.byteLength,
          displayOrder: row.display_order,
          currentVersionId: putResult.versionId,
          createdAt: updateResult.rows[0]!.created_at.toISOString(),
        };
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },

    async download(
      auth: AuthenticatedContext,
      mediaObjectId: string,
      versionId?: string,
    ): Promise<ObjectStorageGetResult & { mimeType: AllowedMediaMimeType }> {
      const org = auth.activeOrganization;
      if (!org) {
        throw new DomainError(403, 'NO_ACTIVE_ORGANIZATION', 'Active organization membership is required');
      }

      const row = await fetchMediaObjectRow(pool, mediaObjectId);
      if (!row || row.organization_id !== org.id) {
        throw new DomainError(404, 'MEDIA_NOT_FOUND', 'Media object not found');
      }

      const object = await storage.get({
        bucket: row.s3_bucket,
        key: row.s3_key,
        versionId: versionId ?? null,
      });

      return {
        ...object,
        mimeType: row.mime_type,
      };
    },

    async listVersions(auth: AuthenticatedContext, mediaObjectId: string): Promise<MediaVersion[]> {
      const org = auth.activeOrganization;
      if (!org) {
        throw new DomainError(403, 'NO_ACTIVE_ORGANIZATION', 'Active organization membership is required');
      }

      const row = await fetchMediaObjectRow(pool, mediaObjectId);
      if (!row || row.organization_id !== org.id) {
        throw new DomainError(404, 'MEDIA_NOT_FOUND', 'Media object not found');
      }

      const versions = await storage.listVersions({
        bucket: row.s3_bucket,
        key: row.s3_key,
      });
      return versions.map(toMediaVersion);
    },

    async createPresignedDownloadUrl(
      auth: AuthenticatedContext,
      mediaObjectId: string,
      versionId?: string,
    ): Promise<string> {
      const org = auth.activeOrganization;
      if (!org) {
        throw new DomainError(403, 'NO_ACTIVE_ORGANIZATION', 'Active organization membership is required');
      }

      const row = await fetchMediaObjectRow(pool, mediaObjectId);
      if (!row || row.organization_id !== org.id) {
        throw new DomainError(404, 'MEDIA_NOT_FOUND', 'Media object not found');
      }

      return storage.createPresignedGet({
        bucket: row.s3_bucket,
        key: row.s3_key,
        versionId: versionId ?? null,
        expiresIn: env.S3_PRESIGN_TTL_SECONDS,
      });
    },
  };
}
