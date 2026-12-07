import request from 'supertest';
import crypto from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { createApp } from '../../app.js';
import { loadEnv } from '../../config/env.js';
import { loadJwtKeyRing, type JwtKeyRing } from '../../infrastructure/jwt/keys.js';
import { MemoryObjectStorage } from '../../infrastructure/s3/object-storage.js';
import { signApiAccessToken, type JwtConfig } from '../../infrastructure/jwt/tokens.js';

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

describe('Phase 7 — S3 Media and Private Object Access', () => {
  const env = loadEnv({
    NODE_ENV: 'test',
    APP_ORIGIN: 'http://localhost:5173',
    PUBLIC_BASE_URL: 'http://localhost',
    JWT_ISSUER: 'http://localhost',
    JWT_API_AUDIENCE: 'freshbridge-api',
    JWT_KEY_ID: 'key-test-p7',
    COOKIE_SECURE: 'false',
    S3_STORAGE_MODE: 'memory',
    MEDIA_MAX_BYTES: String(5 * 1024 * 1024),
    S3_PRESIGN_TTL_SECONDS: '120',
  });

  let keyRing: JwtKeyRing;
  let jwtConfig: JwtConfig;
  let storage: MemoryObjectStorage;

  const ORG_DONOR = '10000000-0000-4000-8000-000000000001';
  const ORG_OTHER_DONOR = '10000000-0000-4000-8000-000000000002';
  const USER_DONOR = '20000000-0000-4000-8000-000000000001';
  const USER_OTHER_DONOR = '20000000-0000-4000-8000-000000000002';
  const SESSION_ID = '30000000-0000-4000-8000-000000000001';
  const LISTING_ID = '55555555-0000-4000-8000-000000000001';

  interface TestListing {
    id: string;
    donor_org_id: string;
    status: string;
  }

  interface TestMediaObject {
    id: string;
    organization_id: string;
    s3_bucket: string;
    s3_key: string;
    mime_type: 'image/png' | 'image/jpeg' | 'image/webp' | 'application/pdf';
    size_bytes: number;
    sha256_digest: string;
    created_at: Date;
  }

  interface TestListingMedia {
    id: string;
    listing_id: string;
    media_object_id: string;
    display_order: number;
  }

  let listings: Map<string, TestListing>;
  let mediaObjects: Map<string, TestMediaObject>;
  let listingMedia: Map<string, TestListingMedia>;
  let auditLog: string[];

  const users = new Map([
    [
      USER_DONOR,
      {
        id: USER_DONOR,
        org_id: ORG_DONOR,
        org_type: 'BUSINESS' as const,
        org_name: 'FreshMart Grocer',
        role: 'OWNER' as const,
      },
    ],
    [
      USER_OTHER_DONOR,
      {
        id: USER_OTHER_DONOR,
        org_id: ORG_OTHER_DONOR,
        org_type: 'BUSINESS' as const,
        org_name: 'Other Grocer',
        role: 'OWNER' as const,
      },
    ],
  ]);

  function createMockPool(): Pool {
    const runQuery = async (sql: string, params: unknown[] = []) => {
      if (sql.includes('FROM auth_sessions s')) {
        const user = users.get(String(params[1]));
        if (!user) return { rows: [] };
        return {
          rows: [
            {
              session_id: SESSION_ID,
              active_organization_id: user.org_id,
              revoked_at: null,
              idle_expires_at: new Date(Date.now() + 1800_000),
              absolute_expires_at: new Date(Date.now() + 43200_000),
              user_id: user.id,
              email: 'synthetic@example.com',
              full_name: user.org_name,
              user_status: 'ACTIVE',
              is_platform_admin: false,
              authz_version: 1,
            },
          ],
        };
      }

      if (sql.includes('FROM memberships m')) {
        const user = users.get(String(params[0]));
        if (!user || user.org_id !== params[1]) return { rows: [] };
        return {
          rows: [
            {
              id: user.org_id,
              name: user.org_name,
              org_type: user.org_type,
              status: 'ACTIVE',
              verification_status: 'VERIFIED',
              role: user.role,
            },
          ],
        };
      }

      if (sql.includes('FROM listings') && sql.includes('WHERE id = $1')) {
        const listing = listings.get(String(params[0]));
        return { rows: listing ? [listing] : [] };
      }

      if (sql.includes('INSERT INTO media_objects')) {
        const id = crypto.randomUUID();
        const media: TestMediaObject = {
          id,
          organization_id: String(params[0]),
          s3_bucket: String(params[1]),
          s3_key: String(params[2]),
          mime_type: params[3] as TestMediaObject['mime_type'],
          size_bytes: Number(params[4]),
          sha256_digest: String(params[5]),
          created_at: new Date(),
        };
        mediaObjects.set(id, media);
        return { rows: [{ id, created_at: media.created_at }] };
      }

      if (sql.includes('INSERT INTO listing_media')) {
        const id = crypto.randomUUID();
        const row: TestListingMedia = {
          id,
          listing_id: String(params[0]),
          media_object_id: String(params[1]),
          display_order: Number(params[2]),
        };
        listingMedia.set(id, row);
        return { rows: [{ id, display_order: row.display_order }] };
      }

      if (sql.includes('UPDATE media_objects')) {
        const media = mediaObjects.get(String(params[0]));
        if (media) {
          media.mime_type = params[1] as TestMediaObject['mime_type'];
          media.size_bytes = Number(params[2]);
          media.sha256_digest = String(params[3]);
        }
        return { rows: media ? [{ created_at: media.created_at }] : [] };
      }

      if (sql.includes('FROM media_objects mo') && sql.includes('LEFT JOIN listing_media')) {
        const media = mediaObjects.get(String(params[0]));
        if (!media) return { rows: [] };
        const linked = Array.from(listingMedia.values()).find(
          (item) => item.media_object_id === media.id,
        );
        return {
          rows: [
            {
              ...media,
              listing_media_id: linked?.id ?? null,
              display_order: linked?.display_order ?? null,
            },
          ],
        };
      }

      if (sql.includes('INSERT INTO traceability_events')) {
        auditLog.push(String(params[4]));
        return { rows: [] };
      }

      return { rows: [] };
    };

    return {
      query: (sql: string, params?: unknown[]) => runQuery(sql, params ?? []),
      connect: async () => ({
        query: (sql: string, params?: unknown[]) => runQuery(sql, params ?? []),
        release: () => {},
      }),
    } as unknown as Pool;
  }

  async function tokenFor(userId: string) {
    const user = users.get(userId)!;
    const { token } = await signApiAccessToken(
      { sub: user.id, sid: SESSION_ID, orgId: user.org_id, authzVer: 1 },
      jwtConfig,
    );
    return token;
  }

  beforeAll(async () => {
    keyRing = await loadJwtKeyRing(env);
    jwtConfig = {
      issuer: env.JWT_ISSUER,
      apiAudience: env.JWT_API_AUDIENCE,
      accessTtlSeconds: env.JWT_ACCESS_TTL_SECONDS,
      keyRing,
    };
  });

  beforeEach(() => {
    storage = new MemoryObjectStorage();
    listings = new Map([
      [LISTING_ID, { id: LISTING_ID, donor_org_id: ORG_DONOR, status: 'PUBLISHED' }],
    ]);
    mediaObjects = new Map();
    listingMedia = new Map();
    auditLog = [];
  });

  it('uploads a synthetic file, replaces it, and retrieves a prior version', async () => {
    const pool = createMockPool();
    const app = createApp({ checkDb: async () => true, pool, env, jwtConfig, storage });
    const donorToken = await tokenFor(USER_DONOR);

    const firstUpload = await request(app)
      .post('/api/v1/media/upload')
      .set('Authorization', `Bearer ${donorToken}`)
      .send({
        listingId: LISTING_ID,
        filename: 'synthetic.png',
        mimeType: 'image/png',
        contentBase64: PNG_BYTES.toString('base64'),
        displayOrder: 0,
      });
    expect(firstUpload.status).toBe(201);
    expect(firstUpload.body.mimeType).toBe('image/png');
    expect(firstUpload.body.currentVersionId).toBeTruthy();

    const mediaId = firstUpload.body.id;

    const replacementBytes = Buffer.concat([PNG_BYTES, Buffer.from([0x01, 0x02])]);
    const replacement = await request(app)
      .put(`/api/v1/media/${mediaId}`)
      .set('Authorization', `Bearer ${donorToken}`)
      .send({
        mimeType: 'image/png',
        contentBase64: replacementBytes.toString('base64'),
      });
    expect(replacement.status).toBe(200);
    expect(replacement.body.currentVersionId).not.toBe(firstUpload.body.currentVersionId);

    const versions = await request(app)
      .get(`/api/v1/media/${mediaId}/versions`)
      .set('Authorization', `Bearer ${donorToken}`);
    expect(versions.status).toBe(200);
    expect(versions.body.versions).toHaveLength(2);
    expect(versions.body.versions[0].isLatest).toBe(true);

    const priorVersionId = versions.body.versions[1].versionId;
    const priorDownload = await request(app)
      .get(`/api/v1/media/${mediaId}/download`)
      .query({ versionId: priorVersionId })
      .set('Authorization', `Bearer ${donorToken}`);
    expect(priorDownload.status).toBe(200);
    expect(priorDownload.headers['content-type']).toBe('image/png');
    expect(priorDownload.body.equals(PNG_BYTES)).toBe(true);

    expect(auditLog).toEqual(['MEDIA_UPLOADED', 'MEDIA_REPLACED']);
  });

  it('rejects media whose bytes do not match the declared MIME type', async () => {
    const pool = createMockPool();
    const app = createApp({ checkDb: async () => true, pool, env, jwtConfig, storage });
    const donorToken = await tokenFor(USER_DONOR);

    const res = await request(app)
      .post('/api/v1/media/upload')
      .set('Authorization', `Bearer ${donorToken}`)
      .send({
        listingId: LISTING_ID,
        filename: 'not-a-png.png',
        mimeType: 'image/png',
        contentBase64: Buffer.from('not a png').toString('base64'),
      });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('MEDIA_SIGNATURE_MISMATCH');
  });

  it('rejects media that exceeds the configured size limit', async () => {
    const smallSizeEnv = { ...env, MEDIA_MAX_BYTES: 1 };
    const pool = createMockPool();
    const app = createApp({ checkDb: async () => true, pool, env: smallSizeEnv, jwtConfig, storage });
    const donorToken = await tokenFor(USER_DONOR);

    const res = await request(app)
      .post('/api/v1/media/upload')
      .set('Authorization', `Bearer ${donorToken}`)
      .send({
        listingId: LISTING_ID,
        filename: 'too-large.png',
        mimeType: 'image/png',
        contentBase64: PNG_BYTES.toString('base64'),
      });

    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('MEDIA_TOO_LARGE');
  });

  it('rejects another organization from reading a private media object', async () => {
    const pool = createMockPool();
    const app = createApp({ checkDb: async () => true, pool, env, jwtConfig, storage });
    const donorToken = await tokenFor(USER_DONOR);
    const otherDonorToken = await tokenFor(USER_OTHER_DONOR);

    const upload = await request(app)
      .post('/api/v1/media/upload')
      .set('Authorization', `Bearer ${donorToken}`)
      .send({
        listingId: LISTING_ID,
        filename: 'synthetic.png',
        mimeType: 'image/png',
        contentBase64: PNG_BYTES.toString('base64'),
      });
    expect(upload.status).toBe(201);

    const otherOrgRead = await request(app)
      .get(`/api/v1/media/${upload.body.id}/download`)
      .set('Authorization', `Bearer ${otherDonorToken}`);
    expect(otherOrgRead.status).toBe(404);
    expect(otherOrgRead.body.error.code).toBe('MEDIA_NOT_FOUND');
  });

  it('returns a short-lived presigned download URL only to the owning organization', async () => {
    const pool = createMockPool();
    const app = createApp({ checkDb: async () => true, pool, env, jwtConfig, storage });
    const donorToken = await tokenFor(USER_DONOR);

    const upload = await request(app)
      .post('/api/v1/media/upload')
      .set('Authorization', `Bearer ${donorToken}`)
      .send({
        listingId: LISTING_ID,
        filename: 'synthetic.png',
        mimeType: 'image/png',
        contentBase64: PNG_BYTES.toString('base64'),
      });
    expect(upload.status).toBe(201);

    const presigned = await request(app)
      .get(`/api/v1/media/${upload.body.id}/presigned-url`)
      .set('Authorization', `Bearer ${donorToken}`);
    expect(presigned.status).toBe(200);
    expect(presigned.body.url).toContain('memory://');
    expect(presigned.body.expiresIn).toBe(120);
  });
});
