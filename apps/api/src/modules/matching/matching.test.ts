import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { createApp } from '../../app.js';
import { loadEnv } from '../../config/env.js';
import { loadJwtKeyRing, type JwtKeyRing } from '../../infrastructure/jwt/keys.js';
import { signApiAccessToken, type JwtConfig } from '../../infrastructure/jwt/tokens.js';
import {
  evaluateMatchCandidate,
  SCORING_VERSION,
  type MatchingListingInput,
  type MatchingRecipientInput,
} from './matching.engine.js';

describe('Phase 4 — Hard Eligibility Gates & Deterministic 5-Factor Matching', () => {
  const AREA_CENTRAL = 'aaaaaaaa-0000-4000-8000-000000000001';
  const AREA_NORTH = 'aaaaaaaa-0000-4000-8000-000000000002';
  const AREA_SOUTH = 'aaaaaaaa-0000-4000-8000-000000000003';
  const CAT_PRODUCE = 'bbbbbbbb-0000-4000-8000-000000000001';
  const ORG_DONOR = '10000000-0000-4000-8000-000000000001';
  const ORG_NGO_SAME = '10000000-0000-4000-8000-000000000003';
  const ORG_NGO_ADJ = '10000000-0000-4000-8000-000000000004';
  const LISTING_ID = '55555555-0000-4000-8000-000000000001';

  const fixedNow = new Date('2026-12-02T12:00:00.000Z');

  const baseListing = (overrides: Partial<MatchingListingInput> = {}): MatchingListingInput => ({
    id: LISTING_ID,
    title: 'Fresh Produce Box',
    donorOrgId: ORG_DONOR,
    donorOrgName: 'FreshMart Grocer',
    categoryId: CAT_PRODUCE,
    categoryCode: 'PRODUCE',
    categoryName: 'Fresh Produce',
    categoryIsPermitted: true,
    serviceAreaId: AREA_CENTRAL,
    serviceAreaCode: 'AREA-CENTRAL',
    serviceAreaName: 'Central District',
    storageType: 'AMBIENT',
    unit: 'KG',
    availableQuantity: 50,
    pickupWindowStart: new Date('2026-12-02T14:00:00.000Z'),
    pickupWindowEnd: new Date('2026-12-02T18:00:00.000Z'), // 4h donor window
    expiresAt: new Date('2026-12-03T12:00:00.000Z'), // 24h remaining from fixedNow
    status: 'PUBLISHED',
    ...overrides,
  });

  const baseRecipient = (
    overrides: Partial<MatchingRecipientInput> = {},
  ): MatchingRecipientInput => ({
    organizationId: ORG_NGO_SAME,
    organizationName: 'Hope Kitchen NGO',
    orgType: 'NGO',
    orgStatus: 'ACTIVE',
    verificationStatus: 'VERIFIED',
    serviceAreaId: AREA_CENTRAL,
    isAdjacentArea: false,
    supportsAmbient: true,
    supportsChilled: true,
    supportsFrozen: false,
    pickupWindowStart: new Date('2026-12-02T14:00:00.000Z'),
    pickupWindowEnd: new Date('2026-12-02T18:00:00.000Z'),
    matchingCapacity: { unit: 'KG', maxCapacity: 100 },
    completedReservations: 0,
    failedPostApprovalReservations: 0,
    ...overrides,
  });

  it('FB-03: scores same area = 100, adjacent area = 70, and excludes non-adjacent area', () => {
    const same = evaluateMatchCandidate(baseListing(), baseRecipient(), fixedNow);
    expect(same.isEligible).toBe(true);
    expect(
      same.factors.find((f) => f.factorName === 'service_area_proximity')?.rawScore,
    ).toBe(100);

    const adj = evaluateMatchCandidate(
      baseListing(),
      baseRecipient({
        organizationId: ORG_NGO_ADJ,
        serviceAreaId: AREA_NORTH,
        isAdjacentArea: true,
      }),
      fixedNow,
    );
    expect(adj.isEligible).toBe(true);
    expect(
      adj.factors.find((f) => f.factorName === 'service_area_proximity')?.rawScore,
    ).toBe(70);

    const far = evaluateMatchCandidate(
      baseListing(),
      baseRecipient({
        serviceAreaId: AREA_SOUTH,
        isAdjacentArea: false,
      }),
      fixedNow,
    );
    expect(far.isEligible).toBe(false);
    expect(far.exclusionReasons).toContain('SERVICE_AREA_NON_ADJACENT');
    expect(far.totalScore).toBe(0);
  });

  it('FB-04: rejects KG vs UNIT mismatch and missing category capacity', () => {
    const unitMismatch = evaluateMatchCandidate(
      baseListing({ unit: 'KG' }),
      baseRecipient({ matchingCapacity: { unit: 'UNIT', maxCapacity: 100 } }),
      fixedNow,
    );
    expect(unitMismatch.isEligible).toBe(false);
    expect(unitMismatch.exclusionReasons).toContain('UNIT_MISMATCH');

    const missingCap = evaluateMatchCandidate(
      baseListing(),
      baseRecipient({ matchingCapacity: null }),
      fixedNow,
    );
    expect(missingCap.isEligible).toBe(false);
    expect(missingCap.exclusionReasons).toContain('MISSING_CATEGORY_UNIT_CAPACITY');
  });

  it('tests each remaining hard gate independently', () => {
    const unverifiedNgo = evaluateMatchCandidate(
      baseListing(),
      baseRecipient({ verificationStatus: 'UNVERIFIED' }),
      fixedNow,
    );
    expect(unverifiedNgo.exclusionReasons).toContain('RECIPIENT_NOT_VERIFIED_ACTIVE');

    const draftListing = evaluateMatchCandidate(
      baseListing({ status: 'DRAFT' }),
      baseRecipient(),
      fixedNow,
    );
    expect(draftListing.exclusionReasons).toContain('LISTING_UNAVAILABLE');

    const expiredListing = evaluateMatchCandidate(
      baseListing({ expiresAt: new Date('2026-12-02T11:59:00.000Z') }),
      baseRecipient(),
      fixedNow,
    );
    expect(expiredListing.exclusionReasons).toContain('LISTING_EXPIRED');

    const prohibitedCat = evaluateMatchCandidate(
      baseListing({ categoryIsPermitted: false }),
      baseRecipient(),
      fixedNow,
    );
    expect(prohibitedCat.exclusionReasons).toContain('CATEGORY_NOT_PERMITTED');

    const badStorage = evaluateMatchCandidate(
      baseListing({ storageType: 'FROZEN' }),
      baseRecipient({ supportsFrozen: false }),
      fixedNow,
    );
    expect(badStorage.exclusionReasons).toContain('STORAGE_INCOMPATIBLE');

    const noOverlap = evaluateMatchCandidate(
      baseListing(),
      baseRecipient({
        pickupWindowStart: new Date('2026-12-02T18:00:00.000Z'),
        pickupWindowEnd: new Date('2026-12-02T20:00:00.000Z'),
      }),
      fixedNow,
    );
    expect(noOverlap.exclusionReasons).toContain('NO_PICKUP_WINDOW_OVERLAP');
  });

  it('computes exact deterministic five-factor score and reliability boundary (<3 vs >=3)', () => {
    // Same area (100 * 0.30 = 30)
    // 2h overlap / 4h donor window = 50% (50 * 0.25 = 12.5)
    // min(50, 100) / max(50, 100) = 50% (50 * 0.25 = 12.5)
    // 24h remaining / 48h -> 1 - 0.5 = 50% (50 * 0.10 = 5)
    // <3 resolved -> neutral 50% (50 * 0.10 = 5)
    // Total = 65.00
    const res1 = evaluateMatchCandidate(
      baseListing(),
      baseRecipient({
        pickupWindowStart: new Date('2026-12-02T16:00:00.000Z'),
        pickupWindowEnd: new Date('2026-12-02T20:00:00.000Z'),
        completedReservations: 2,
        failedPostApprovalReservations: 0,
      }),
      fixedNow,
    );
    expect(res1.scoringVersion).toBe(SCORING_VERSION);
    expect(res1.totalScore).toBe(65);

    // Determinism check: identical inputs produce identical result
    const res2 = evaluateMatchCandidate(
      baseListing(),
      baseRecipient({
        pickupWindowStart: new Date('2026-12-02T16:00:00.000Z'),
        pickupWindowEnd: new Date('2026-12-02T20:00:00.000Z'),
        completedReservations: 2,
        failedPostApprovalReservations: 0,
      }),
      fixedNow,
    );
    expect(res1).toEqual(res2);

    // >=3 resolved: 4 completed, 1 failed -> 80 raw (8.00 weighted) -> +3.00 => 68.00
    const res3 = evaluateMatchCandidate(
      baseListing(),
      baseRecipient({
        pickupWindowStart: new Date('2026-12-02T16:00:00.000Z'),
        pickupWindowEnd: new Date('2026-12-02T20:00:00.000Z'),
        completedReservations: 4,
        failedPostApprovalReservations: 1,
      }),
      fixedNow,
    );
    expect(res3.factors.find((f) => f.factorName === 'operational_reliability')?.rawScore).toBe(80);
    expect(res3.totalScore).toBe(68);
  });

  describe('Matching HTTP endpoints & persistence', () => {
    const env = loadEnv({
      NODE_ENV: 'test',
      APP_ORIGIN: 'http://localhost:5173',
      PUBLIC_BASE_URL: 'http://localhost',
      JWT_ISSUER: 'http://localhost',
      JWT_API_AUDIENCE: 'freshbridge-api',
      JWT_KEY_ID: 'key-test-p4',
      COOKIE_SECURE: 'false',
    });

    let keyRing: JwtKeyRing;
    let jwtConfig: JwtConfig;
    const USER_NGO = '20000000-0000-4000-8000-000000000003';
    const USER_DONOR = '20000000-0000-4000-8000-000000000001';
    const SESSION_ID = '30000000-0000-4000-8000-000000000001';
    const LISTING_EXCLUDED = '55555555-0000-4000-8000-000000000002';

    const persistedRecs: Array<{ listingId: string; isEligible: boolean }> = [];
    const persistedFactors: number[] = [];

    const mockPool = {
      query: async (sql: string, params: unknown[] = []) => {
        if (sql.includes('BEGIN') || sql.includes('COMMIT') || sql.includes('ROLLBACK')) {
          return { rows: [] };
        }
        if (sql.includes('FROM auth_sessions s')) {
          const userId = String(params[1]);
          const isDonor = userId === USER_DONOR;
          return {
            rows: [
              {
                session_id: SESSION_ID,
                active_organization_id: isDonor ? ORG_DONOR : ORG_NGO_SAME,
                revoked_at: null,
                idle_expires_at: new Date(Date.now() + 1800_000),
                absolute_expires_at: new Date(Date.now() + 43200_000),
                user_id: userId,
                email: isDonor ? 'donor@freshmart.example' : 'ngo@hopekitchen.example',
                full_name: isDonor ? 'Donor' : 'NGO',
                user_status: 'ACTIVE',
                is_platform_admin: false,
                authz_version: 1,
              },
            ],
          };
        }
        if (sql.includes('FROM memberships m')) {
          const orgId = String(params[1]);
          const isDonor = orgId === ORG_DONOR;
          return {
            rows: [
              {
                id: orgId,
                name: isDonor ? 'FreshMart Grocer' : 'Hope Kitchen NGO',
                org_type: isDonor ? 'BUSINESS' : 'NGO',
                status: 'ACTIVE',
                verification_status: 'VERIFIED',
                role: isDonor ? 'OWNER' : 'OPERATOR',
              },
            ],
          };
        }
        if (sql.includes('LEFT JOIN recipient_capabilities')) {
          return {
            rows: [
              {
                organization_id: ORG_NGO_SAME,
                organization_name: 'Hope Kitchen NGO',
                org_type: 'NGO',
                org_status: 'ACTIVE',
                verification_status: 'VERIFIED',
                service_area_id: AREA_CENTRAL,
                supports_ambient: true,
                supports_chilled: true,
                supports_frozen: false,
                pickup_window_start: new Date(Date.now() - 3600_000),
                pickup_window_end: new Date(Date.now() + 12 * 3600_000),
              },
            ],
          };
        }
        if (sql.includes('FROM listings l')) {
          const eligibleRow = {
            id: LISTING_ID,
            title: 'Fresh Produce Surplus',
            donor_org_id: ORG_DONOR,
            donor_org_name: 'FreshMart Grocer',
            category_id: CAT_PRODUCE,
            category_code: 'PRODUCE',
            category_name: 'Fresh Produce',
            category_is_permitted: true,
            service_area_id: AREA_CENTRAL,
            service_area_code: 'AREA-CENTRAL',
            service_area_name: 'Central District',
            storage_type: 'AMBIENT',
            unit: 'KG',
            available_quantity: 50,
            pickup_window_start: new Date(Date.now() + 1000),
            pickup_window_end: new Date(Date.now() + 4 * 3600_000),
            expires_at: new Date(Date.now() + 12 * 3600_000),
            status: 'PUBLISHED',
          };
          const incompatibleRow = {
            ...eligibleRow,
            id: LISTING_EXCLUDED,
            title: 'Frozen Meals (Incompatible)',
            storage_type: 'FROZEN',
          };
          return {
            rows: sql.includes('WHERE l.id = $1') ? [eligibleRow] : [eligibleRow, incompatibleRow],
          };
        }
        if (sql.includes('FROM service_area_adjacencies')) {
          return { rows: [] };
        }
        if (sql.includes('FROM category_capacity')) {
          return {
            rows: [
              {
                organization_id: ORG_NGO_SAME,
                category_id: CAT_PRODUCE,
                unit: 'KG',
                max_capacity: 100,
              },
            ],
          };
        }
        if (sql.includes('FROM reservations')) {
          return { rows: [] };
        }
        if (sql.includes('INSERT INTO match_recommendations')) {
          persistedRecs.push({
            listingId: String(params[0]),
            isEligible: Boolean(params[3]),
          });
          return { rows: [{ id: `rec-${persistedRecs.length}` }] };
        }
        if (sql.includes('INSERT INTO match_factors')) {
          persistedFactors.push(1);
          return { rows: [] };
        }
        return { rows: [] };
      },
      connect: async function () {
        return { query: this.query, release: () => {} };
      },
    } as unknown as Pool;

    beforeAll(async () => {
      keyRing = await loadJwtKeyRing(env);
      jwtConfig = {
        issuer: env.JWT_ISSUER,
        apiAudience: env.JWT_API_AUDIENCE,
        accessTtlSeconds: env.JWT_ACCESS_TTL_SECONDS,
        keyRing,
      };
    });

    it('GET /api/v1/matches excludes ineligible candidates from ranked results and persists factors', async () => {
      persistedRecs.length = 0;
      persistedFactors.length = 0;

      const app = createApp({ checkDb: async () => true, pool: mockPool, env, jwtConfig });
      const { token } = await signApiAccessToken(
        { sub: USER_NGO, sid: SESSION_ID, orgId: ORG_NGO_SAME, authzVer: 1 },
        jwtConfig,
      );

      const res = await request(app)
        .get('/api/v1/matches')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.matches).toHaveLength(1);
      expect(res.body.matches[0].listingId).toBe(LISTING_ID);
      expect(res.body.matches[0].factors).toHaveLength(5);
      expect(res.body.excludedCount).toBe(1);
      expect(persistedRecs).toHaveLength(2);
      expect(persistedFactors).toHaveLength(5);
    });

    it('GET /api/v1/listings/:id/matches returns ranked NGO candidates for donor owner', async () => {
      const app = createApp({ checkDb: async () => true, pool: mockPool, env, jwtConfig });
      const { token } = await signApiAccessToken(
        { sub: USER_DONOR, sid: SESSION_ID, orgId: ORG_DONOR, authzVer: 1 },
        jwtConfig,
      );

      const res = await request(app)
        .get(`/api/v1/listings/${LISTING_ID}/matches`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.matches).toHaveLength(1);
      expect(res.body.matches[0].recipientOrgId).toBe(ORG_NGO_SAME);
      expect(res.body.matches[0].scoringVersion).toBe('v2.0');
    });
  });
});
