import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { createApp } from '../../app.js';
import { loadEnv } from '../../config/env.js';
import { loadJwtKeyRing, type JwtKeyRing } from '../../infrastructure/jwt/keys.js';
import { signApiAccessToken, type JwtConfig } from '../../infrastructure/jwt/tokens.js';

interface MemOrg {
  id: string;
  name: string;
  org_type: 'BUSINESS' | 'NGO';
  status: 'PENDING' | 'ACTIVE' | 'SUSPENDED';
  verification_status: 'UNVERIFIED' | 'PENDING_REVIEW' | 'VERIFIED' | 'REJECTED';
  service_area_id: string;
}

interface MemListing {
  id: string;
  donor_org_id: string;
  created_by_user_id: string;
  category_id: string;
  service_area_id: string;
  title: string;
  description: string;
  storage_type: 'AMBIENT' | 'CHILLED' | 'FROZEN';
  unit: 'KG' | 'UNIT';
  total_quantity: number;
  available_quantity: number;
  pickup_window_start: Date;
  pickup_window_end: Date;
  expires_at: Date;
  pickup_instructions_private: string;
  status: 'DRAFT' | 'PUBLISHED' | 'FULLY_ALLOCATED' | 'EXPIRED' | 'CANCELLED';
  created_at: Date;
  updated_at: Date;
}

describe('Phase 3 — Organizations, Verification & Donor Listings', () => {
  const env = loadEnv({
    NODE_ENV: 'test',
    APP_ORIGIN: 'http://localhost:5173',
    PUBLIC_BASE_URL: 'http://localhost',
    JWT_ISSUER: 'http://localhost',
    JWT_API_AUDIENCE: 'freshbridge-api',
    JWT_KEY_ID: 'key-test-p3',
    COOKIE_SECURE: 'false',
  });

  let keyRing: JwtKeyRing;
  let jwtConfig: JwtConfig;

  const AREA_CENTRAL = 'aaaaaaaa-0000-4000-8000-000000000001';
  const CAT_PRODUCE = 'bbbbbbbb-0000-4000-8000-000000000001';
  const CAT_EXCLUDED = 'bbbbbbbb-0000-4000-8000-000000000002';

  const ORG_VERIFIED_DONOR = '10000000-0000-4000-8000-000000000001';
  const ORG_UNVERIFIED_DONOR = '10000000-0000-4000-8000-000000000002';
  const ORG_VERIFIED_NGO = '10000000-0000-4000-8000-000000000003';
  const ORG_OTHER_DONOR = '10000000-0000-4000-8000-000000000004';

  const USER_VERIFIED_DONOR = '20000000-0000-4000-8000-000000000001';
  const USER_UNVERIFIED_DONOR = '20000000-0000-4000-8000-000000000002';
  const USER_NGO = '20000000-0000-4000-8000-000000000003';
  const USER_OTHER_DONOR = '20000000-0000-4000-8000-000000000004';
  const USER_ADMIN = '20000000-0000-4000-8000-000000000099';

  const SESSION_ID = '30000000-0000-4000-8000-000000000001';

  let orgs: Map<string, MemOrg>;
  let listings: Map<string, MemListing>;
  let auditLog: Array<{ eventType: string; entityId: string }>;

  const users = new Map([
    [
      USER_VERIFIED_DONOR,
      { id: USER_VERIFIED_DONOR, email: 'donor@freshmart.example', full_name: 'Verified Donor', is_platform_admin: false, org_id: ORG_VERIFIED_DONOR, role: 'OWNER' as const },
    ],
    [
      USER_UNVERIFIED_DONOR,
      { id: USER_UNVERIFIED_DONOR, email: 'unverified@bakery.example', full_name: 'Unverified Donor', is_platform_admin: false, org_id: ORG_UNVERIFIED_DONOR, role: 'OWNER' as const },
    ],
    [
      USER_NGO,
      { id: USER_NGO, email: 'ngo@hopekitchen.example', full_name: 'NGO Operator', is_platform_admin: false, org_id: ORG_VERIFIED_NGO, role: 'OPERATOR' as const },
    ],
    [
      USER_OTHER_DONOR,
      { id: USER_OTHER_DONOR, email: 'other@donor.example', full_name: 'Other Donor', is_platform_admin: false, org_id: ORG_OTHER_DONOR, role: 'OWNER' as const },
    ],
    [
      USER_ADMIN,
      { id: USER_ADMIN, email: 'admin@freshbridge.example', full_name: 'Platform Admin', is_platform_admin: true, org_id: null, role: null },
    ],
  ]);

  const categories = new Map([
    [CAT_PRODUCE, { id: CAT_PRODUCE, code: 'PRODUCE', name: 'Fresh Produce', storage_requirement: 'AMBIENT' as const, is_permitted: true }],
    [CAT_EXCLUDED, { id: CAT_EXCLUDED, code: 'EXCLUDED_RAW_POULTRY', name: 'Raw Poultry', storage_requirement: 'CHILLED' as const, is_permitted: false }],
  ]);

  const runQuery = async (sql: string, params: unknown[] = []) => {
    if (sql.includes('BEGIN') || sql.includes('COMMIT') || sql.includes('ROLLBACK')) {
      return { rows: [] };
    }
    if (sql.includes('FROM auth_sessions s')) {
      const userId = String(params[1]);
      const u = users.get(userId);
      if (!u) return { rows: [] };
      return {
        rows: [
          {
            session_id: SESSION_ID,
            active_organization_id: u.org_id,
            revoked_at: null,
            idle_expires_at: new Date(Date.now() + 1800_000),
            absolute_expires_at: new Date(Date.now() + 43200_000),
            user_id: u.id,
            email: u.email,
            full_name: u.full_name,
            user_status: 'ACTIVE',
            is_platform_admin: u.is_platform_admin,
            authz_version: 1,
          },
        ],
      };
    }
    if (sql.includes('FROM memberships m')) {
      const userId = String(params[0]);
      const orgId = String(params[1]);
      const u = users.get(userId);
      const o = orgs.get(orgId);
      if (!u || !o || u.org_id !== orgId) return { rows: [] };
      return {
        rows: [
          {
            id: o.id,
            name: o.name,
            org_type: o.org_type,
            status: o.status,
            verification_status: o.verification_status,
            role: u.role,
          },
        ],
      };
    }
    if (sql.includes('INSERT INTO traceability_events')) {
      auditLog.push({ eventType: String(params[4]), entityId: String(params[1]) });
      return { rows: [] };
    }
    if (sql.includes('SELECT verification_status FROM organizations')) {
      const o = orgs.get(String(params[0]));
      return { rows: o ? [{ verification_status: o.verification_status }] : [] };
    }
    if (sql.includes('SELECT status, verification_status FROM organizations')) {
      const o = orgs.get(String(params[0]));
      return { rows: o ? [{ status: o.status, verification_status: o.verification_status }] : [] };
    }
    if (sql.includes('SELECT id FROM organizations WHERE id')) {
      const o = orgs.get(String(params[0]));
      return { rows: o ? [{ id: o.id }] : [] };
    }
    if (sql.includes('UPDATE organizations') && sql.includes('SET verification_status =')) {
      const o = orgs.get(String(params[0]));
      if (o) {
        const nextStatus = sql.includes("'PENDING_REVIEW'")
          ? 'PENDING_REVIEW'
          : (params[1] as MemOrg['verification_status']);
        o.verification_status = nextStatus;
      }
      return { rows: [] };
    }
    if (sql.includes('INSERT INTO organization_verifications')) {
      return {
        rows: [
          {
            id: '44444444-0000-4000-8000-000000000001',
            organization_id: String(params[0]),
            status: sql.includes("'PENDING_REVIEW'") ? 'PENDING_REVIEW' : String(params[2]),
            evidence_summary: sql.includes('Direct admin') ? 'Direct admin verification review' : String(params[2]),
            notes: sql.includes('Direct admin') ? (params[3] ?? null) : null,
            reviewed_at: sql.includes('Direct admin') ? new Date() : null,
            created_at: new Date(),
          },
        ],
      };
    }
    if (sql.includes('SELECT id FROM organization_verifications')) {
      return { rows: [] };
    }
    if (sql.includes('FROM food_categories WHERE id =')) {
      const cat = categories.get(String(params[0]));
      return { rows: cat ? [cat] : [] };
    }
    if (sql.includes('SELECT id FROM service_areas WHERE id =')) {
      return { rows: params[0] === AREA_CENTRAL ? [{ id: AREA_CENTRAL }] : [] };
    }
    if (sql.includes('SELECT service_area_id FROM organizations')) {
      const o = orgs.get(String(params[0]));
      return { rows: o ? [{ service_area_id: o.service_area_id }] : [] };
    }
    if (sql.includes('INSERT INTO listings')) {
      const id = `55555555-0000-4000-8000-00000000000${listings.size + 1}`;
      const now = new Date();
      const qty = Number(params[8]);
      const item: MemListing = {
        id,
        donor_org_id: String(params[0]),
        created_by_user_id: String(params[1]),
        category_id: String(params[2]),
        service_area_id: String(params[3]),
        title: String(params[4]),
        description: String(params[5]),
        storage_type: params[6] as MemListing['storage_type'],
        unit: params[7] as MemListing['unit'],
        total_quantity: qty,
        available_quantity: qty,
        pickup_window_start: new Date(String(params[9])),
        pickup_window_end: new Date(String(params[10])),
        expires_at: new Date(String(params[11])),
        pickup_instructions_private: String(params[12]),
        status: 'DRAFT',
        created_at: now,
        updated_at: now,
      };
      listings.set(id, item);
      return { rows: [{ id }] };
    }
    if (sql.includes('FROM listings l') && sql.includes('WHERE l.id = $1')) {
      const item = listings.get(String(params[0]));
      if (!item) return { rows: [] };
      const org = orgs.get(item.donor_org_id)!;
      const cat = categories.get(item.category_id)!;
      return {
        rows: [
          {
            ...item,
            donor_org_name: org.name,
            category_code: cat.code,
            category_name: cat.name,
            service_area_code: 'AREA-CENTRAL',
            service_area_name: 'Central District',
          },
        ],
      };
    }
    if (sql.includes('FROM listings l')) {
      const all = Array.from(listings.values())
        .filter((l) => {
          if (sql.includes("l.status = 'PUBLISHED'")) {
            return l.status === 'PUBLISHED' && l.available_quantity > 0 && l.expires_at > new Date();
          }
          return l.donor_org_id === params[0];
        })
        .map((item) => {
          const org = orgs.get(item.donor_org_id)!;
          const cat = categories.get(item.category_id)!;
          return {
            ...item,
            donor_org_name: org.name,
            category_code: cat.code,
            category_name: cat.name,
            service_area_code: 'AREA-CENTRAL',
            service_area_name: 'Central District',
          };
        });
      return { rows: all };
    }
    if (sql.includes('FROM listings') && sql.includes('FOR UPDATE')) {
      const item = listings.get(String(params[0]));
      return { rows: item ? [item] : [] };
    }
    if (sql.includes('UPDATE listings') && sql.includes("status = 'PUBLISHED'")) {
      const item = listings.get(String(params[0]));
      if (item) item.status = 'PUBLISHED';
      return { rows: [] };
    }
    if (sql.includes('UPDATE listings') && sql.includes('SET category_id =')) {
      const item = listings.get(String(params[0]));
      if (item) {
        item.category_id = String(params[1]);
        if (params[3]) item.title = String(params[3]);
        item.total_quantity = Number(params[7]);
        item.available_quantity = Number(params[7]);
      }
      return { rows: [] };
    }
    if (sql.includes('FROM listing_media')) {
      return { rows: [] };
    }
    return { rows: [] };
  };

  const mockPool = {
    query: runQuery,
    connect: async () => ({
      query: runQuery,
      release: () => {},
    }),
  } as unknown as Pool;

  async function tokenFor(userId: string) {
    const u = users.get(userId)!;
    const { token } = await signApiAccessToken(
      { sub: u.id, sid: SESSION_ID, orgId: u.org_id, authzVer: 1 },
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
    orgs = new Map([
      [ORG_VERIFIED_DONOR, { id: ORG_VERIFIED_DONOR, name: 'FreshMart Grocer', org_type: 'BUSINESS', status: 'ACTIVE', verification_status: 'VERIFIED', service_area_id: AREA_CENTRAL }],
      [ORG_UNVERIFIED_DONOR, { id: ORG_UNVERIFIED_DONOR, name: 'Unverified Bakery', org_type: 'BUSINESS', status: 'ACTIVE', verification_status: 'UNVERIFIED', service_area_id: AREA_CENTRAL }],
      [ORG_VERIFIED_NGO, { id: ORG_VERIFIED_NGO, name: 'Hope Kitchen NGO', org_type: 'NGO', status: 'ACTIVE', verification_status: 'VERIFIED', service_area_id: AREA_CENTRAL }],
      [ORG_OTHER_DONOR, { id: ORG_OTHER_DONOR, name: 'Other Grocer', org_type: 'BUSINESS', status: 'ACTIVE', verification_status: 'VERIFIED', service_area_id: AREA_CENTRAL }],
    ]);
    listings = new Map();
    auditLog = [];
  });

  const validPayload = (overrides: Record<string, unknown> = {}) => {
    const start = new Date(Date.now() + 3600_000).toISOString();
    const end = new Date(Date.now() + 7200_000).toISOString();
    const exp = new Date(Date.now() + 10800_000).toISOString();
    return {
      categoryId: CAT_PRODUCE,
      title: 'Organic Apples Surplus',
      description: 'Fresh surplus crates',
      storageType: 'AMBIENT',
      unit: 'KG',
      totalQuantity: 25.5,
      pickupWindowStart: start,
      pickupWindowEnd: end,
      expiresAt: exp,
      pickupInstructionsPrivate: 'Loading dock B, ask for Sam',
      ...overrides,
    };
  };

  it('FB-01: unverified Business cannot publish a listing (403 ORG_NOT_VERIFIED)', async () => {
    const app = createApp({ checkDb: async () => true, pool: mockPool, env, jwtConfig });
    const token = await tokenFor(USER_UNVERIFIED_DONOR);

    const createRes = await request(app)
      .post('/api/v1/listings')
      .set('Authorization', `Bearer ${token}`)
      .send(validPayload());
    expect(createRes.status).toBe(201);

    const pubRes = await request(app)
      .post(`/api/v1/listings/${createRes.body.id}/publish`)
      .set('Authorization', `Bearer ${token}`);
    expect(pubRes.status).toBe(403);
    expect(pubRes.body.error.code).toBe('ORG_NOT_VERIFIED');
  });

  it('FB-02: prohibited food category is rejected on create and publish (422 CATEGORY_NOT_PERMITTED)', async () => {
    const app = createApp({ checkDb: async () => true, pool: mockPool, env, jwtConfig });
    const token = await tokenFor(USER_VERIFIED_DONOR);

    const createRes = await request(app)
      .post('/api/v1/listings')
      .set('Authorization', `Bearer ${token}`)
      .send(validPayload({ categoryId: CAT_EXCLUDED, storageType: 'CHILLED' }));
    expect(createRes.status).toBe(422);
    expect(createRes.body.error.code).toBe('CATEGORY_NOT_PERMITTED');

    // Also test publish guard if a draft row existed with an excluded category
    const draftId = '55555555-0000-4000-8000-000000000099';
    listings.set(draftId, {
      id: draftId,
      donor_org_id: ORG_VERIFIED_DONOR,
      created_by_user_id: USER_VERIFIED_DONOR,
      category_id: CAT_EXCLUDED,
      service_area_id: AREA_CENTRAL,
      title: 'Legacy Draft',
      description: '',
      storage_type: 'CHILLED',
      unit: 'KG',
      total_quantity: 10,
      available_quantity: 10,
      pickup_window_start: new Date(Date.now() + 3600_000),
      pickup_window_end: new Date(Date.now() + 7200_000),
      expires_at: new Date(Date.now() + 10800_000),
      pickup_instructions_private: 'Secret dock',
      status: 'DRAFT',
      created_at: new Date(),
      updated_at: new Date(),
    });

    const pubRes = await request(app)
      .post(`/api/v1/listings/${draftId}/publish`)
      .set('Authorization', `Bearer ${token}`);
    expect(pubRes.status).toBe(422);
    expect(pubRes.body.error.code).toBe('CATEGORY_NOT_PERMITTED');
  });

  it('FB-10: donor cannot edit or read another organization draft listing (404)', async () => {
    const app = createApp({ checkDb: async () => true, pool: mockPool, env, jwtConfig });
    const donor1Token = await tokenFor(USER_VERIFIED_DONOR);
    const donor2Token = await tokenFor(USER_OTHER_DONOR);

    const createRes = await request(app)
      .post('/api/v1/listings')
      .set('Authorization', `Bearer ${donor1Token}`)
      .send(validPayload());
    expect(createRes.status).toBe(201);

    const editRes = await request(app)
      .patch(`/api/v1/listings/${createRes.body.id}`)
      .set('Authorization', `Bearer ${donor2Token}`)
      .send({ title: 'Hijacked Title' });
    expect(editRes.status).toBe(404);

    const readDraftRes = await request(app)
      .get(`/api/v1/listings/${createRes.body.id}`)
      .set('Authorization', `Bearer ${donor2Token}`);
    expect(readDraftRes.status).toBe(404);
  });

  it('enforces UNIT integer vs KG decimal constraints', async () => {
    const app = createApp({ checkDb: async () => true, pool: mockPool, env, jwtConfig });
    const token = await tokenFor(USER_VERIFIED_DONOR);

    const badUnitRes = await request(app)
      .post('/api/v1/listings')
      .set('Authorization', `Bearer ${token}`)
      .send(validPayload({ unit: 'UNIT', totalQuantity: 12.5 }));
    expect(badUnitRes.status).toBe(400);
    expect(badUnitRes.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('donor creates, edits, publishes, and NGO retrieves without private pickup data', async () => {
    const app = createApp({ checkDb: async () => true, pool: mockPool, env, jwtConfig });
    const donorToken = await tokenFor(USER_VERIFIED_DONOR);
    const ngoToken = await tokenFor(USER_NGO);

    const createRes = await request(app)
      .post('/api/v1/listings')
      .set('Authorization', `Bearer ${donorToken}`)
      .send(validPayload());
    expect(createRes.status).toBe(201);
    expect(createRes.body.status).toBe('DRAFT');
    expect(createRes.body.pickupInstructionsPrivate).toBe('Loading dock B, ask for Sam');

    const patchRes = await request(app)
      .patch(`/api/v1/listings/${createRes.body.id}`)
      .set('Authorization', `Bearer ${donorToken}`)
      .send({ title: 'Updated Organic Apples', totalQuantity: 30.25 });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.title).toBe('Updated Organic Apples');
    expect(patchRes.body.availableQuantity).toBe(30.25);

    const pubRes = await request(app)
      .post(`/api/v1/listings/${createRes.body.id}/publish`)
      .set('Authorization', `Bearer ${donorToken}`);
    expect(pubRes.status).toBe(200);
    expect(pubRes.body.status).toBe('PUBLISHED');

    // NGO search must NOT return pickupInstructionsPrivate
    const searchRes = await request(app)
      .get('/api/v1/listings')
      .set('Authorization', `Bearer ${ngoToken}`);
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.listings).toHaveLength(1);
    expect(searchRes.body.listings[0].pickupInstructionsPrivate).toBeUndefined();

    // NGO detail view of PUBLISHED listing must NOT return pickupInstructionsPrivate
    const detailRes = await request(app)
      .get(`/api/v1/listings/${createRes.body.id}`)
      .set('Authorization', `Bearer ${ngoToken}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.pickupInstructionsPrivate).toBeUndefined();

    expect(auditLog.map((e) => e.eventType)).toEqual([
      'LISTING_CREATED',
      'LISTING_UPDATED',
      'LISTING_PUBLISHED',
    ]);
  });

  it('requires platform admin for verification review and allows org submission', async () => {
    const app = createApp({ checkDb: async () => true, pool: mockPool, env, jwtConfig });
    const unverifiedToken = await tokenFor(USER_UNVERIFIED_DONOR);
    const adminToken = await tokenFor(USER_ADMIN);

    const submitRes = await request(app)
      .post('/api/v1/organizations/me/verification')
      .set('Authorization', `Bearer ${unverifiedToken}`)
      .send({ evidenceSummary: 'Synthetic municipal food business license #FB-1002' });
    expect(submitRes.status).toBe(201);
    expect(submitRes.body.status).toBe('PENDING_REVIEW');

    // Non-admin cannot approve
    const forbiddenRes = await request(app)
      .post(`/api/v1/admin/organizations/${ORG_UNVERIFIED_DONOR}/verification`)
      .set('Authorization', `Bearer ${unverifiedToken}`)
      .send({ decision: 'VERIFIED' });
    expect(forbiddenRes.status).toBe(403);
    expect(forbiddenRes.body.error.code).toBe('ADMIN_REQUIRED');

    // Admin approves
    const approveRes = await request(app)
      .post(`/api/v1/admin/organizations/${ORG_UNVERIFIED_DONOR}/verification`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'VERIFIED', notes: 'Synthetic license verified' });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.status).toBe('VERIFIED');
    expect(orgs.get(ORG_UNVERIFIED_DONOR)?.verification_status).toBe('VERIFIED');
  });
});
