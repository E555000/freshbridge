import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { createApp } from '../../app.js';
import { loadEnv } from '../../config/env.js';
import { loadJwtKeyRing, type JwtKeyRing } from '../../infrastructure/jwt/keys.js';
import { signApiAccessToken, type JwtConfig } from '../../infrastructure/jwt/tokens.js';
import { releaseExpiredHolds } from '../../workers/expiry.js';

interface MemListing {
  id: string;
  title: string;
  donor_org_id: string;
  category_id: string;
  service_area_id: string;
  storage_type: 'AMBIENT' | 'CHILLED' | 'FROZEN';
  unit: 'KG' | 'UNIT';
  total_quantity: number;
  available_quantity: number;
  pickup_window_start: Date;
  pickup_window_end: Date;
  expires_at: Date;
  pickup_instructions_private: string;
  status: string;
}

interface MemReservation {
  id: string;
  listing_id: string;
  recipient_org_id: string;
  requested_by_user_id: string;
  idempotency_key: string;
  request_payload_hash: string;
  unit: 'KG' | 'UNIT';
  requested_quantity: number;
  held_quantity: number;
  status: 'PENDING_DONOR_DECISION' | 'APPROVED' | 'REJECTED' | 'EXPIRED' | 'COMPLETED' | 'DISPUTED';
  decided_by_user_id: string | null;
  decided_at: Date | null;
  decision_note: string | null;
  created_at: Date;
  updated_at: Date;
}

describe('Phase 5 — Split Reservations, Atomic Holds, Idempotency & Expiry', () => {
  const env = loadEnv({
    NODE_ENV: 'test',
    APP_ORIGIN: 'http://localhost:5173',
    PUBLIC_BASE_URL: 'http://localhost',
    JWT_ISSUER: 'http://localhost',
    JWT_API_AUDIENCE: 'freshbridge-api',
    JWT_KEY_ID: 'key-test-p5',
    COOKIE_SECURE: 'false',
  });

  let keyRing: JwtKeyRing;
  let jwtConfig: JwtConfig;

  const AREA_CENTRAL = 'aaaaaaaa-0000-4000-8000-000000000001';
  const CAT_PRODUCE = 'bbbbbbbb-0000-4000-8000-000000000001';
  const ORG_DONOR = '10000000-0000-4000-8000-000000000001';
  const ORG_OTHER_DONOR = '10000000-0000-4000-8000-000000000002';
  const ORG_NGO_1 = '10000000-0000-4000-8000-000000000003';
  const ORG_NGO_2 = '10000000-0000-4000-8000-000000000004';

  const USER_DONOR = '20000000-0000-4000-8000-000000000001';
  const USER_OTHER_DONOR = '20000000-0000-4000-8000-000000000002';
  const USER_NGO_1 = '20000000-0000-4000-8000-000000000003';
  const USER_NGO_2 = '20000000-0000-4000-8000-000000000004';
  const SESSION_ID = '30000000-0000-4000-8000-000000000001';
  const LISTING_ID = '55555555-0000-4000-8000-000000000001';

  const users = new Map([
    [USER_DONOR, { id: USER_DONOR, org_id: ORG_DONOR, org_type: 'BUSINESS' as const, org_name: 'FreshMart Grocer', role: 'OWNER' as const }],
    [USER_OTHER_DONOR, { id: USER_OTHER_DONOR, org_id: ORG_OTHER_DONOR, org_type: 'BUSINESS' as const, org_name: 'Other Grocer', role: 'OWNER' as const }],
    [USER_NGO_1, { id: USER_NGO_1, org_id: ORG_NGO_1, org_type: 'NGO' as const, org_name: 'Hope Kitchen NGO', role: 'OPERATOR' as const }],
    [USER_NGO_2, { id: USER_NGO_2, org_id: ORG_NGO_2, org_type: 'NGO' as const, org_name: 'Northside NGO', role: 'OWNER' as const }],
  ]);

  let listings: Map<string, MemListing>;
  let reservations: Map<string, MemReservation>;
  let auditLog: Array<{ eventType: string; entityId: string; payload: unknown }>;
  let ngoMaxCapacity = 50;

  // Mutex chain to simulate PostgreSQL SELECT ... FOR UPDATE row locking across async yields
  let lockChain: Promise<void> = Promise.resolve();
  async function acquireTxLock(): Promise<() => void> {
    let release!: () => void;
    const prev = lockChain;
    lockChain = new Promise<void>((res) => {
      release = res;
    });
    await prev;
    return release;
  }

  function createLockingPool(): Pool {
    const runQuery = async (
      sql: string,
      params: unknown[] = [],
      txState?: { holdLock: (() => void) | null },
    ) => {
      if (sql === 'BEGIN') return { rows: [] };
      if (sql === 'COMMIT' || sql === 'ROLLBACK') {
        txState?.holdLock?.();
        if (txState) txState.holdLock = null;
        return { rows: [] };
      }

      if (sql.includes('pg_advisory_xact_lock')) {
        if (txState && !txState.holdLock) {
          txState.holdLock = await acquireTxLock();
        }
        await new Promise((r) => setTimeout(r, 10));
        return { rows: [] };
      }

      if (sql.includes('FROM auth_sessions s')) {
        const u = users.get(String(params[1]));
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
              email: 'synthetic@example.com',
              full_name: u.org_name,
              user_status: 'ACTIVE',
              is_platform_admin: false,
              authz_version: 1,
            },
          ],
        };
      }
      if (sql.includes('FROM memberships m')) {
        const u = users.get(String(params[0]));
        if (!u || u.org_id !== params[1]) return { rows: [] };
        return {
          rows: [
            {
              id: u.org_id,
              name: u.org_name,
              org_type: u.org_type,
              status: 'ACTIVE',
              verification_status: 'VERIFIED',
              role: u.role,
            },
          ],
        };
      }
      if (sql.includes('FROM reservations') && sql.includes('idempotency_key = $2')) {
        const match = Array.from(reservations.values()).find(
          (r) => r.recipient_org_id === params[0] && r.idempotency_key === params[1],
        );
        return {
          rows: match ? [{ id: match.id, request_payload_hash: match.request_payload_hash }] : [],
        };
      }
      if (sql.includes('FROM listings l') && sql.includes('FOR UPDATE OF l')) {
        if (txState && !txState.holdLock) {
          txState.holdLock = await acquireTxLock();
        }
        // Yield microtask to verify lock prevents concurrent race
        await new Promise((r) => setTimeout(r, 10));
        const l = listings.get(String(params[0]));
        if (!l) return { rows: [] };
        return {
          rows: [
            {
              ...l,
              donor_org_name: 'FreshMart Grocer',
              category_code: 'PRODUCE',
              category_name: 'Fresh Produce',
              category_is_permitted: true,
              service_area_code: 'AREA-CENTRAL',
              service_area_name: 'Central District',
            },
          ],
        };
      }
      if (sql.includes('FROM organizations o') && sql.includes('LEFT JOIN recipient_capabilities')) {
        return {
          rows: [
            {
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
      if (sql.includes('FROM service_area_adjacencies')) {
        return { rows: [] };
      }
      if (sql.includes('FROM category_capacity')) {
        return { rows: [{ unit: 'KG', max_capacity: ngoMaxCapacity }] };
      }
      if (sql.includes('COALESCE(SUM(r.held_quantity), 0) AS committed')) {
        const committed = Array.from(reservations.values())
          .filter(
            (r) =>
              r.recipient_org_id === params[0] &&
              (r.status === 'PENDING_DONOR_DECISION' || r.status === 'APPROVED'),
          )
          .reduce((sum, r) => sum + r.held_quantity, 0);
        return { rows: [{ committed }] };
      }
      if (sql.includes('UPDATE listings') && sql.includes('SET available_quantity = $2')) {
        const l = listings.get(String(params[0]));
        if (l) {
          l.available_quantity = Number(params[1]);
          l.status = String(params[2]);
        }
        return { rows: [] };
      }
      if (sql.includes('INSERT INTO reservations')) {
        const id = `66666666-0000-4000-8000-00000000000${reservations.size + 1}`;
        const now = new Date();
        const rec: MemReservation = {
          id,
          listing_id: String(params[0]),
          recipient_org_id: String(params[1]),
          requested_by_user_id: String(params[2]),
          idempotency_key: String(params[3]),
          request_payload_hash: String(params[4]),
          unit: params[5] as 'KG' | 'UNIT',
          requested_quantity: Number(params[6]),
          held_quantity: Number(params[6]),
          status: 'PENDING_DONOR_DECISION',
          decided_by_user_id: null,
          decided_at: null,
          decision_note: null,
          created_at: now,
          updated_at: now,
        };
        reservations.set(id, rec);
        return { rows: [{ id }] };
      }
      if (sql.includes('FROM reservations r') && sql.includes('WHERE r.id = $1') && sql.includes('FOR UPDATE OF r, l')) {
        if (txState && !txState.holdLock) {
          txState.holdLock = await acquireTxLock();
        }
        const r = reservations.get(String(params[0]));
        if (!r) return { rows: [] };
        const l = listings.get(r.listing_id)!;
        return {
          rows: [
            {
              id: r.id,
              listing_id: r.listing_id,
              donor_org_id: l.donor_org_id,
              recipient_org_id: r.recipient_org_id,
              held_quantity: r.held_quantity,
              status: r.status,
              listing_available: l.available_quantity,
              listing_status: l.status,
              listing_expires_at: l.expires_at,
            },
          ],
        };
      }
      if (sql.includes('FROM reservations r') && sql.includes('WHERE r.id = $1')) {
        const r = reservations.get(String(params[0]));
        if (!r) return { rows: [] };
        const l = listings.get(r.listing_id)!;
        const rOrgName = r.recipient_org_id === ORG_NGO_1 ? 'Hope Kitchen NGO' : 'Northside NGO';
        return {
          rows: [
            {
              ...r,
              listing_title: l.title,
              donor_org_id: l.donor_org_id,
              donor_org_name: 'FreshMart Grocer',
              recipient_org_name: rOrgName,
              pickup_instructions_private: l.pickup_instructions_private,
            },
          ],
        };
      }
      if (sql.includes('FROM reservations r') && sql.includes('ORDER BY r.created_at DESC')) {
        const isNgo = sql.includes('r.recipient_org_id = $1');
        const rows = Array.from(reservations.values())
          .filter((r) => {
            const l = listings.get(r.listing_id)!;
            return isNgo ? r.recipient_org_id === params[0] : l.donor_org_id === params[0];
          })
          .map((r) => {
            const l = listings.get(r.listing_id)!;
            return {
              ...r,
              listing_title: l.title,
              donor_org_id: l.donor_org_id,
              donor_org_name: 'FreshMart Grocer',
              recipient_org_name: r.recipient_org_id === ORG_NGO_1 ? 'Hope Kitchen NGO' : 'Northside NGO',
              pickup_instructions_private: l.pickup_instructions_private,
            };
          });
        return { rows };
      }
      if (sql.includes("UPDATE reservations") && sql.includes("SET status = 'APPROVED'")) {
        const r = reservations.get(String(params[0]));
        if (r) {
          r.status = 'APPROVED';
          r.decided_by_user_id = String(params[1]);
          r.decided_at = new Date();
          r.decision_note = params[2] ? String(params[2]) : null;
        }
        return { rows: [] };
      }
      if (sql.includes("UPDATE reservations") && sql.includes("SET status = 'REJECTED'")) {
        const r = reservations.get(String(params[0]));
        if (r) {
          r.status = 'REJECTED';
          r.held_quantity = 0;
          r.decided_by_user_id = String(params[1]);
          r.decided_at = new Date();
          r.decision_note = params[2] ? String(params[2]) : null;
        }
        return { rows: [] };
      }
      if (sql.includes('FOR UPDATE OF r SKIP LOCKED')) {
        const now = new Date();
        const expired = Array.from(reservations.values())
          .filter((r) => {
            const l = listings.get(r.listing_id)!;
            return r.status === 'PENDING_DONOR_DECISION' && l.expires_at <= now;
          })
          .map((r) => ({
            id: r.id,
            listing_id: r.listing_id,
            recipient_org_id: r.recipient_org_id,
            held_quantity: r.held_quantity,
          }));
        return { rows: expired };
      }
      if (sql.includes("SET status = 'EXPIRED'") && sql.includes('FROM') === false && sql.includes('UPDATE reservations')) {
        const r = reservations.get(String(params[0]));
        if (r && r.status === 'PENDING_DONOR_DECISION') {
          r.status = 'EXPIRED';
          r.held_quantity = 0;
          return { rowCount: 1, rows: [] };
        }
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes('available_quantity = available_quantity + $2')) {
        const l = listings.get(String(params[0]));
        if (l) l.available_quantity += Number(params[1]);
        return { rows: [] };
      }
      if (sql.includes("UPDATE listings") && sql.includes("SET status = 'EXPIRED'")) {
        const now = new Date();
        const updated: Array<{ id: string; donor_org_id: string }> = [];
        for (const l of listings.values()) {
          if ((l.status === 'PUBLISHED' || l.status === 'FULLY_ALLOCATED') && l.expires_at <= now) {
            l.status = 'EXPIRED';
            updated.push({ id: l.id, donor_org_id: l.donor_org_id });
          }
        }
        return { rows: updated };
      }
      if (sql.includes('INSERT INTO traceability_events')) {
        auditLog.push({
          eventType: String(params[4]),
          entityId: String(params[1]),
          payload: JSON.parse(String(params[5])),
        });
        return { rows: [] };
      }
      return { rows: [] };
    };

    return {
      query: (sql: string, params?: unknown[]) => runQuery(sql, params),
      connect: async () => {
        const txState: { holdLock: (() => void) | null } = { holdLock: null };
        return {
          query: (sql: string, params?: unknown[]) => runQuery(sql, params, txState),
          release: () => {
            txState.holdLock?.();
            txState.holdLock = null;
          },
        };
      },
    } as unknown as Pool;
  }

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
    ngoMaxCapacity = 50;
    listings = new Map([
      [
        LISTING_ID,
        {
          id: LISTING_ID,
          title: 'Fresh Produce Surplus',
          donor_org_id: ORG_DONOR,
          category_id: CAT_PRODUCE,
          service_area_id: AREA_CENTRAL,
          storage_type: 'AMBIENT',
          unit: 'KG',
          total_quantity: 60,
          available_quantity: 60,
          pickup_window_start: new Date(Date.now() + 1000),
          pickup_window_end: new Date(Date.now() + 4 * 3600_000),
          expires_at: new Date(Date.now() + 12 * 3600_000),
          pickup_instructions_private: 'Loading dock B, ask for Sam',
          status: 'PUBLISHED',
        },
      ],
    ]);
    reservations = new Map();
    auditLog = [];
  });

  it('FB-05: split allocations create separate holds and stay within listing bounds', async () => {
    const pool = createLockingPool();
    const app = createApp({ checkDb: async () => true, pool, env, jwtConfig });
    const ngo1Token = await tokenFor(USER_NGO_1);
    const ngo2Token = await tokenFor(USER_NGO_2);

    const r1 = await request(app)
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${ngo1Token}`)
      .set('Idempotency-Key', 'idem-split-001')
      .send({ listingId: LISTING_ID, unit: 'KG', requestedQuantity: 35 });
    expect(r1.status).toBe(201);
    expect(r1.body.status).toBe('PENDING_DONOR_DECISION');
    expect(r1.body.heldQuantity).toBe(35);
    expect(r1.body.pickupInstructionsPrivate).toBeUndefined();

    const r2 = await request(app)
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${ngo2Token}`)
      .set('Idempotency-Key', 'idem-split-002')
      .send({ listingId: LISTING_ID, unit: 'KG', requestedQuantity: 25 });
    expect(r2.status).toBe(201);
    expect(r2.body.status).toBe('PENDING_DONOR_DECISION');

    expect(listings.get(LISTING_ID)?.available_quantity).toBe(0);
    expect(listings.get(LISTING_ID)?.status).toBe('FULLY_ALLOCATED');
    expect(reservations.size).toBe(2);
  });

  it('FB-06: concurrent oversubscription race rejects excess with 409 and preserves quantity invariant', async () => {
    listings.get(LISTING_ID)!.total_quantity = 40;
    listings.get(LISTING_ID)!.available_quantity = 40;

    const pool = createLockingPool();
    const app = createApp({ checkDb: async () => true, pool, env, jwtConfig });
    const ngo1Token = await tokenFor(USER_NGO_1);
    const ngo2Token = await tokenFor(USER_NGO_2);

    const [res1, res2] = await Promise.all([
      request(app)
        .post('/api/v1/reservations')
        .set('Authorization', `Bearer ${ngo1Token}`)
        .set('Idempotency-Key', 'idem-race-001')
        .send({ listingId: LISTING_ID, unit: 'KG', requestedQuantity: 30 }),
      request(app)
        .post('/api/v1/reservations')
        .set('Authorization', `Bearer ${ngo2Token}`)
        .set('Idempotency-Key', 'idem-race-002')
        .send({ listingId: LISTING_ID, unit: 'KG', requestedQuantity: 30 }),
    ]);

    const statuses = [res1.status, res2.status].sort();
    expect(statuses).toEqual([201, 409]);
    expect(listings.get(LISTING_ID)?.available_quantity).toBe(10);
    const totalHeld = Array.from(reservations.values()).reduce((s, r) => s + r.held_quantity, 0);
    expect(totalHeld).toBe(30);
  });

  it('concurrent requests with the same idempotency key replay one reservation instead of creating duplicates', async () => {
    const pool = createLockingPool();
    const app = createApp({ checkDb: async () => true, pool, env, jwtConfig });
    const ngo1Token = await tokenFor(USER_NGO_1);

    const [res1, res2] = await Promise.all([
      request(app)
        .post('/api/v1/reservations')
        .set('Authorization', `Bearer ${ngo1Token}`)
        .set('Idempotency-Key', 'idem-same-key-concurrent')
        .send({ listingId: LISTING_ID, unit: 'KG', requestedQuantity: 35 }),
      request(app)
        .post('/api/v1/reservations')
        .set('Authorization', `Bearer ${ngo1Token}`)
        .set('Idempotency-Key', 'idem-same-key-concurrent')
        .send({ listingId: LISTING_ID, unit: 'KG', requestedQuantity: 35 }),
    ]);

    const statuses = [res1.status, res2.status].sort();
    expect(statuses).toEqual([200, 201]);
    expect(res1.body.id).toBe(res2.body.id);
    expect(reservations.size).toBe(1);
    expect(listings.get(LISTING_ID)?.available_quantity).toBe(25);
  });

  it('rejects idempotency keys outside the supported length range', async () => {
    const pool = createLockingPool();
    const app = createApp({ checkDb: async () => true, pool, env, jwtConfig });
    const ngo1Token = await tokenFor(USER_NGO_1);

    const tooShort = await request(app)
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${ngo1Token}`)
      .set('Idempotency-Key', 'short')
      .send({ listingId: LISTING_ID, unit: 'KG', requestedQuantity: 5 });
    expect(tooShort.status).toBe(400);
    expect(tooShort.body.error.code).toBe('MISSING_IDEMPOTENCY_KEY');

    const tooLong = await request(app)
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${ngo1Token}`)
      .set('Idempotency-Key', 'x'.repeat(129))
      .send({ listingId: LISTING_ID, unit: 'KG', requestedQuantity: 5 });
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.error.code).toBe('MISSING_IDEMPOTENCY_KEY');
  });

  it('enforces NGO capacity ceiling and idempotency replay vs payload conflict', async () => {
    const pool = createLockingPool();
    const app = createApp({ checkDb: async () => true, pool, env, jwtConfig });
    const ngo1Token = await tokenFor(USER_NGO_1);

    const first = await request(app)
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${ngo1Token}`)
      .set('Idempotency-Key', 'idem-repeat-001')
      .send({ listingId: LISTING_ID, unit: 'KG', requestedQuantity: 30 });
    expect(first.status).toBe(201);

    // Same key + same payload -> 200 replay, no second hold
    const replay = await request(app)
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${ngo1Token}`)
      .set('Idempotency-Key', 'idem-repeat-001')
      .send({ listingId: LISTING_ID, unit: 'KG', requestedQuantity: 30 });
    expect(replay.status).toBe(200);
    expect(replay.body.id).toBe(first.body.id);
    expect(listings.get(LISTING_ID)?.available_quantity).toBe(30);

    // Same key + different payload -> 409 conflict
    const conflict = await request(app)
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${ngo1Token}`)
      .set('Idempotency-Key', 'idem-repeat-001')
      .send({ listingId: LISTING_ID, unit: 'KG', requestedQuantity: 20 });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('IDEMPOTENCY_CONFLICT');

    // Second request exceeding NGO max_capacity (30 + 25 > 50) -> 409 CAPACITY_EXCEEDED
    const overCap = await request(app)
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${ngo1Token}`)
      .set('Idempotency-Key', 'idem-overcap-002')
      .send({ listingId: LISTING_ID, unit: 'KG', requestedQuantity: 25 });
    expect(overCap.status).toBe(409);
    expect(overCap.body.error.code).toBe('CAPACITY_EXCEEDED');
  });

  it('FB-07: only owning donor can approve/reject; rejection releases hold once and approval reveals pickup instructions', async () => {
    const pool = createLockingPool();
    const app = createApp({ checkDb: async () => true, pool, env, jwtConfig });
    const donorToken = await tokenFor(USER_DONOR);
    const otherDonorToken = await tokenFor(USER_OTHER_DONOR);
    const ngo1Token = await tokenFor(USER_NGO_1);

    const req1 = await request(app)
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${ngo1Token}`)
      .set('Idempotency-Key', 'idem-decide-001')
      .send({ listingId: LISTING_ID, unit: 'KG', requestedQuantity: 40 });
    expect(req1.status).toBe(201);

    // NGO cannot approve its own request
    const ngoApprove = await request(app)
      .post(`/api/v1/reservations/${req1.body.id}/decision`)
      .set('Authorization', `Bearer ${ngo1Token}`)
      .send({ decision: 'APPROVED' });
    expect(ngoApprove.status).toBe(403);
    expect(ngoApprove.body.error.code).toBe('DONOR_DECISION_ONLY');

    // Other donor cannot decide
    const otherApprove = await request(app)
      .post(`/api/v1/reservations/${req1.body.id}/decision`)
      .set('Authorization', `Bearer ${otherDonorToken}`)
      .send({ decision: 'APPROVED' });
    expect(otherApprove.status).toBe(404);

    // Owning donor rejects -> releases 40 KG back to 60 KG
    const rejectRes = await request(app)
      .post(`/api/v1/reservations/${req1.body.id}/decision`)
      .set('Authorization', `Bearer ${donorToken}`)
      .send({ decision: 'REJECTED', decisionNote: 'Schedule conflict' });
    expect(rejectRes.status).toBe(200);
    expect(rejectRes.body.status).toBe('REJECTED');
    expect(rejectRes.body.heldQuantity).toBe(0);
    expect(listings.get(LISTING_ID)?.available_quantity).toBe(60);

    // Second decision attempt fails with 409 (no double release)
    const doubleDecision = await request(app)
      .post(`/api/v1/reservations/${req1.body.id}/decision`)
      .set('Authorization', `Bearer ${donorToken}`)
      .send({ decision: 'REJECTED' });
    expect(doubleDecision.status).toBe(409);

    // New request approved by donor -> NGO sees pickupInstructionsPrivate
    const req2 = await request(app)
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${ngo1Token}`)
      .set('Idempotency-Key', 'idem-decide-002')
      .send({ listingId: LISTING_ID, unit: 'KG', requestedQuantity: 20 });
    expect(req2.status).toBe(201);

    const approveRes = await request(app)
      .post(`/api/v1/reservations/${req2.body.id}/decision`)
      .set('Authorization', `Bearer ${donorToken}`)
      .send({ decision: 'APPROVED' });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.status).toBe('APPROVED');

    const ngoList = await request(app)
      .get('/api/v1/reservations')
      .set('Authorization', `Bearer ${ngo1Token}`);
    expect(ngoList.status).toBe(200);
    const approvedItem = ngoList.body.reservations.find((r: { id: string }) => r.id === req2.body.id);
    expect(approvedItem.pickupInstructionsPrivate).toBe('Loading dock B, ask for Sam');
  });

  it('rejects donor approval after the listing deadline has passed', async () => {
    const pool = createLockingPool();
    const app = createApp({ checkDb: async () => true, pool, env, jwtConfig });
    const donorToken = await tokenFor(USER_DONOR);
    const ngo1Token = await tokenFor(USER_NGO_1);

    const req = await request(app)
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${ngo1Token}`)
      .set('Idempotency-Key', 'idem-approve-expired')
      .send({ listingId: LISTING_ID, unit: 'KG', requestedQuantity: 10 });
    expect(req.status).toBe(201);

    listings.get(LISTING_ID)!.expires_at = new Date(Date.now() - 60_000);

    const approve = await request(app)
      .post(`/api/v1/reservations/${req.body.id}/decision`)
      .set('Authorization', `Bearer ${donorToken}`)
      .send({ decision: 'APPROVED' });
    expect(approve.status).toBe(409);
    expect(approve.body.error.code).toBe('LISTING_EXPIRED');
    expect(reservations.get(req.body.id)?.status).toBe('PENDING_DONOR_DECISION');
  });

  it('expiry worker releases pending holds and expires listings exactly once with audit events', async () => {
    const pool = createLockingPool();
    const app = createApp({ checkDb: async () => true, pool, env, jwtConfig });
    const ngo1Token = await tokenFor(USER_NGO_1);

    const req1 = await request(app)
      .post('/api/v1/reservations')
      .set('Authorization', `Bearer ${ngo1Token}`)
      .set('Idempotency-Key', 'idem-expire-001')
      .send({ listingId: LISTING_ID, unit: 'KG', requestedQuantity: 25 });
    expect(req1.status).toBe(201);
    expect(listings.get(LISTING_ID)?.available_quantity).toBe(35);

    // Simulate listing passing its deadline
    listings.get(LISTING_ID)!.expires_at = new Date(Date.now() - 60_000);

    const firstSweep = await releaseExpiredHolds(pool);
    expect(firstSweep).toEqual({ expiredReservationsCount: 1, expiredListingsCount: 1 });
    expect(reservations.get(req1.body.id)?.status).toBe('EXPIRED');
    expect(reservations.get(req1.body.id)?.held_quantity).toBe(0);
    expect(listings.get(LISTING_ID)?.available_quantity).toBe(60);
    expect(listings.get(LISTING_ID)?.status).toBe('EXPIRED');

    // Second sweep is strictly idempotent (no double release)
    const secondSweep = await releaseExpiredHolds(pool);
    expect(secondSweep).toEqual({ expiredReservationsCount: 0, expiredListingsCount: 0 });
    expect(listings.get(LISTING_ID)?.available_quantity).toBe(60);

    expect(auditLog.map((e) => e.eventType)).toEqual([
      'RESERVATION_REQUESTED',
      'RESERVATION_EXPIRED',
      'LISTING_EXPIRED',
    ]);
  });
});
