import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { createApp } from '../../app.js';
import { loadEnv } from '../../config/env.js';
import { loadJwtKeyRing, type JwtKeyRing } from '../../infrastructure/jwt/keys.js';
import { signApiAccessToken, type JwtConfig } from '../../infrastructure/jwt/tokens.js';

interface MemListing {
  id: string;
  donor_org_id: string;
  unit: 'KG' | 'UNIT';
  available_quantity: number;
}

interface MemReservation {
  id: string;
  listing_id: string;
  recipient_org_id: string;
  unit: 'KG' | 'UNIT';
  requested_quantity: number;
  held_quantity: number;
  status: 'PENDING_DONOR_DECISION' | 'APPROVED' | 'REJECTED' | 'EXPIRED' | 'COMPLETED' | 'DISPUTED';
}

interface MemReceipt {
  id: string;
  reservation_id: string;
  handover_quantity: number;
  received_quantity: number;
  discrepancy_flag: boolean;
  notes: string | null;
  confirmed_at: Date;
}

interface MemHandover {
  id: string;
  reservation_id: string;
  handover_quantity: number;
  notes: string | null;
  confirmed_at: Date;
}

describe('Phase 6 — Receipt Confirmation, Disputed Remainder, Impact & Audit', () => {
  const env = loadEnv({
    NODE_ENV: 'test',
    APP_ORIGIN: 'http://localhost:5173',
    PUBLIC_BASE_URL: 'http://localhost',
    JWT_ISSUER: 'http://localhost',
    JWT_API_AUDIENCE: 'freshbridge-api',
    JWT_KEY_ID: 'key-test-p6',
    COOKIE_SECURE: 'false',
  });

  let keyRing: JwtKeyRing;
  let jwtConfig: JwtConfig;

  const ORG_DONOR = '10000000-0000-4000-8000-000000000001';
  const ORG_NGO_1 = '10000000-0000-4000-8000-000000000003';
  const ORG_NGO_2 = '10000000-0000-4000-8000-000000000004';

  const USER_DONOR = '20000000-0000-4000-8000-000000000001';
  const USER_NGO_1 = '20000000-0000-4000-8000-000000000003';
  const USER_NGO_2 = '20000000-0000-4000-8000-000000000004';
  const USER_ADMIN = '20000000-0000-4000-8000-000000000099';
  const SESSION_ID = '30000000-0000-4000-8000-000000000001';

  const LISTING_KG = '55555555-0000-4000-8000-000000000001';
  const LISTING_UNIT = '55555555-0000-4000-8000-000000000002';

  const RES_APPROVED_1 = '66666666-0000-4000-8000-000000000001';
  const RES_APPROVED_2 = '66666666-0000-4000-8000-000000000002';
  const RES_PENDING = '66666666-0000-4000-8000-000000000003';
  const RES_UNCONFIRMED_APPROVED = '66666666-0000-4000-8000-000000000004';
  const RES_APPROVED_UNIT = '66666666-0000-4000-8000-000000000005';

  const users = new Map([
    [USER_DONOR, { id: USER_DONOR, org_id: ORG_DONOR, org_type: 'BUSINESS' as const, org_name: 'FreshMart Grocer', is_admin: false, role: 'OWNER' as const }],
    [USER_NGO_1, { id: USER_NGO_1, org_id: ORG_NGO_1, org_type: 'NGO' as const, org_name: 'Hope Kitchen NGO', is_admin: false, role: 'OPERATOR' as const }],
    [USER_NGO_2, { id: USER_NGO_2, org_id: ORG_NGO_2, org_type: 'NGO' as const, org_name: 'Northside NGO', is_admin: false, role: 'OWNER' as const }],
    [USER_ADMIN, { id: USER_ADMIN, org_id: null, org_type: null, org_name: null, is_admin: true, role: null }],
  ]);

  let listings: Map<string, MemListing>;
  let reservations: Map<string, MemReservation>;
  let handovers: Map<string, MemHandover>;
  let receipts: Map<string, MemReceipt>;
  let auditLog: Array<{
    id: string;
    entity_type: string;
    entity_id: string;
    organization_id: string | null;
    actor_user_id: string | null;
    event_type: string;
    payload_json: Record<string, unknown>;
    created_at: Date;
  }>;
  let failAuditInsert = false;

  function createTransactionalMockPool(): Pool {
    // Snapshot state on BEGIN so ROLLBACK accurately reverts uncommitted mutations
    const runQuery = async (
      sql: string,
      params: unknown[] = [],
      txSnap?: {
        active: boolean;
        reservationsSnap?: Map<string, MemReservation>;
        handoversSnap?: Map<string, MemHandover>;
        receiptsSnap?: Map<string, MemReceipt>;
        auditLen?: number;
      },
    ) => {
      if (sql === 'BEGIN') {
        if (txSnap) {
          txSnap.active = true;
          txSnap.reservationsSnap = new Map(
            Array.from(reservations.entries()).map(([k, v]) => [k, { ...v }]),
          );
          txSnap.handoversSnap = new Map(
            Array.from(handovers.entries()).map(([k, v]) => [k, { ...v }]),
          );
          txSnap.receiptsSnap = new Map(
            Array.from(receipts.entries()).map(([k, v]) => [k, { ...v }]),
          );
          txSnap.auditLen = auditLog.length;
        }
        return { rows: [] };
      }
      if (sql === 'COMMIT') {
        if (txSnap) txSnap.active = false;
        return { rows: [] };
      }
      if (sql === 'ROLLBACK') {
        if (txSnap?.active) {
          if (txSnap.reservationsSnap) reservations = txSnap.reservationsSnap;
          if (txSnap.handoversSnap) handovers = txSnap.handoversSnap;
          if (txSnap.receiptsSnap) receipts = txSnap.receiptsSnap;
          if (txSnap.auditLen !== undefined) auditLog.length = txSnap.auditLen;
          txSnap.active = false;
        }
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
              full_name: u.org_name ?? 'Admin',
              user_status: 'ACTIVE',
              is_platform_admin: u.is_admin,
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
      if (sql.includes('FROM reservations r') && sql.includes('FOR UPDATE OF r')) {
        const r = reservations.get(String(params[0]));
        if (!r) return { rows: [] };
        const listing = listings.get(r.listing_id)!;
        return { rows: [{ ...r, donor_org_id: listing.donor_org_id }] };
      }
      if (sql.includes('FROM handover_confirmations')) {
        const match = Array.from(handovers.values()).find((h) => h.reservation_id === params[0]);
        return {
          rows: match ? [{ id: match.id, handover_quantity: match.handover_quantity }] : [],
        };
      }
      if (sql.includes('INSERT INTO handover_confirmations')) {
        const id = `76767676-0000-4000-8000-00000000000${handovers.size + 1}`;
        const now = new Date();
        handovers.set(id, {
          id,
          reservation_id: String(params[0]),
          handover_quantity: Number(params[2]),
          notes: params[3] ? String(params[3]) : null,
          confirmed_at: now,
        });
        return { rows: [{ id, confirmed_at: now }] };
      }
      if (sql.includes('FROM receipt_confirmations WHERE reservation_id = $1')) {
        const match = Array.from(receipts.values()).find((c) => c.reservation_id === params[0]);
        return { rows: match ? [{ id: match.id }] : [] };
      }
      if (sql.includes('INSERT INTO receipt_confirmations')) {
        const id = `77777777-0000-4000-8000-00000000000${receipts.size + 1}`;
        const now = new Date();
        receipts.set(id, {
          id,
          reservation_id: String(params[0]),
          handover_quantity: Number(params[2]),
          received_quantity: Number(params[3]),
          discrepancy_flag: Boolean(params[4]),
          notes: params[5] ? String(params[5]) : null,
          confirmed_at: now,
        });
        return { rows: [{ id, confirmed_at: now }] };
      }
      if (sql.includes('UPDATE reservations') && sql.includes('SET status = $2')) {
        const r = reservations.get(String(params[0]));
        if (r) r.status = params[1] as MemReservation['status'];
        return { rows: [] };
      }
      if (sql.includes('INSERT INTO traceability_events')) {
        if (failAuditInsert) {
          throw new Error('Simulated audit DB failure');
        }
        auditLog.push({
          id: `88888888-0000-4000-8000-00000000000${auditLog.length + 1}`,
          entity_type: String(params[0]),
          entity_id: String(params[1]),
          organization_id: params[2] ? String(params[2]) : null,
          actor_user_id: params[3] ? String(params[3]) : null,
          event_type: String(params[4]),
          payload_json: JSON.parse(String(params[5])),
          created_at: new Date(),
        });
        return { rows: [] };
      }
      if (sql.includes('FROM receipt_confirmations rc')) {
        const isDonorScope = sql.includes('l.donor_org_id = $1');
        const isNgoScope = sql.includes('r.recipient_org_id = $1');

        let confirmedKg = 0;
        let confirmedUnits = 0;
        let completedCount = 0;
        let disputedCount = 0;

        for (const rc of receipts.values()) {
          const r = reservations.get(rc.reservation_id);
          if (!r || (r.status !== 'COMPLETED' && r.status !== 'DISPUTED')) continue;
          const l = listings.get(r.listing_id)!;
          if (isDonorScope && l.donor_org_id !== params[0]) continue;
          if (isNgoScope && r.recipient_org_id !== params[0]) continue;

          if (r.unit === 'KG') confirmedKg += rc.received_quantity;
          if (r.unit === 'UNIT') confirmedUnits += rc.received_quantity;
          if (r.status === 'COMPLETED') completedCount += 1;
          if (r.status === 'DISPUTED') disputedCount += 1;
        }

        return {
          rows: [
            {
              confirmed_kg: confirmedKg,
              confirmed_units: confirmedUnits,
              completed_count: completedCount,
              disputed_count: disputedCount,
            },
          ],
        };
      }
      if (sql.includes('FROM traceability_events')) {
        const rows = sql.includes('WHERE organization_id = $1')
          ? auditLog.filter((e) => e.organization_id === params[0])
          : auditLog;
        return { rows: [...rows].reverse() };
      }
      return { rows: [] };
    };

    return {
      query: (sql: string, params?: unknown[]) => runQuery(sql, params),
      connect: async () => {
        const txSnap = { active: false };
        return {
          query: (sql: string, params?: unknown[]) => runQuery(sql, params, txSnap),
          release: () => {},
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
    failAuditInsert = false;
    listings = new Map([
      [LISTING_KG, { id: LISTING_KG, donor_org_id: ORG_DONOR, unit: 'KG', available_quantity: 10 }],
      [LISTING_UNIT, { id: LISTING_UNIT, donor_org_id: ORG_DONOR, unit: 'UNIT', available_quantity: 5 }],
    ]);
    reservations = new Map([
      [RES_APPROVED_1, { id: RES_APPROVED_1, listing_id: LISTING_KG, recipient_org_id: ORG_NGO_1, unit: 'KG', requested_quantity: 20, held_quantity: 20, status: 'APPROVED' }],
      [RES_APPROVED_2, { id: RES_APPROVED_2, listing_id: LISTING_KG, recipient_org_id: ORG_NGO_1, unit: 'KG', requested_quantity: 20, held_quantity: 20, status: 'APPROVED' }],
      [RES_PENDING, { id: RES_PENDING, listing_id: LISTING_KG, recipient_org_id: ORG_NGO_1, unit: 'KG', requested_quantity: 10, held_quantity: 10, status: 'PENDING_DONOR_DECISION' }],
      [RES_UNCONFIRMED_APPROVED, { id: RES_UNCONFIRMED_APPROVED, listing_id: LISTING_KG, recipient_org_id: ORG_NGO_2, unit: 'KG', requested_quantity: 15, held_quantity: 15, status: 'APPROVED' }],
      [RES_APPROVED_UNIT, { id: RES_APPROVED_UNIT, listing_id: LISTING_UNIT, recipient_org_id: ORG_NGO_2, unit: 'UNIT', requested_quantity: 10, held_quantity: 10, status: 'APPROVED' }],
    ]);
    handovers = new Map([
      [
        '77700000-0000-4000-8000-000000000001',
        {
          id: '77700000-0000-4000-8000-000000000001',
          reservation_id: RES_APPROVED_1,
          handover_quantity: 20,
          notes: null,
          confirmed_at: new Date(),
        },
      ],
      [
        '77700000-0000-4000-8000-000000000002',
        {
          id: '77700000-0000-4000-8000-000000000002',
          reservation_id: RES_APPROVED_2,
          handover_quantity: 20,
          notes: null,
          confirmed_at: new Date(),
        },
      ],
      [
        '77700000-0000-4000-8000-000000000005',
        {
          id: '77700000-0000-4000-8000-000000000005',
          reservation_id: RES_APPROVED_UNIT,
          handover_quantity: 10,
          notes: null,
          confirmed_at: new Date(),
        },
      ],
    ]);
    receipts = new Map();
    auditLog = [];
  });

  it('confirms matching final receipt once and rejects duplicate confirmation', async () => {
    const pool = createTransactionalMockPool();
    const app = createApp({ checkDb: async () => true, pool, env, jwtConfig });
    const ngo1Token = await tokenFor(USER_NGO_1);

    const res = await request(app)
      .post(`/api/v1/reservations/${RES_APPROVED_1}/receipt`)
      .set('Authorization', `Bearer ${ngo1Token}`)
      .send({ receivedQuantity: 20, notes: 'All crates intact' });

    expect(res.status).toBe(201);
    expect(res.body.reservationStatus).toBe('COMPLETED');
    expect(res.body.handoverQuantity).toBe(20);
    expect(res.body.discrepancyFlag).toBe(false);
    expect(res.body.unreceivedRemainder).toBe(0);
    expect(reservations.get(RES_APPROVED_1)?.status).toBe('COMPLETED');
    expect(auditLog.map((e) => e.event_type)).toEqual(['RECEIPT_CONFIRMED']);

    // Duplicate receipt rejected
    const dup = await request(app)
      .post(`/api/v1/reservations/${RES_APPROVED_1}/receipt`)
      .set('Authorization', `Bearer ${ngo1Token}`)
      .send({ receivedQuantity: 20 });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('DUPLICATE_RECEIPT');
  });

  it('rejects recipient receipt before donor-confirmed handover', async () => {
    const pool = createTransactionalMockPool();
    const app = createApp({ checkDb: async () => true, pool, env, jwtConfig });
    const ngo1Token = await tokenFor(USER_NGO_1);

    const noHandover = Array.from(handovers.values()).find(
      (h) => h.reservation_id === RES_APPROVED_1,
    );
    handovers.delete(noHandover!.id);

    const res = await request(app)
      .post(`/api/v1/reservations/${RES_APPROVED_1}/receipt`)
      .set('Authorization', `Bearer ${ngo1Token}`)
      .send({ receivedQuantity: 20 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('HANDOVER_NOT_CONFIRMED');
    expect(receipts.size).toBe(0);
  });

  it('FB-08: discrepancy marks DISPUTED and retains unreceived remainder without auto-release', async () => {
    const pool = createTransactionalMockPool();
    const app = createApp({ checkDb: async () => true, pool, env, jwtConfig });
    const ngo1Token = await tokenFor(USER_NGO_1);

    const availableBefore = listings.get(LISTING_KG)!.available_quantity;

    const res = await request(app)
      .post(`/api/v1/reservations/${RES_APPROVED_2}/receipt`)
      .set('Authorization', `Bearer ${ngo1Token}`)
      .send({ receivedQuantity: 14.5, notes: '5.5 KG damaged in transit' });

    expect(res.status).toBe(201);
    expect(res.body.reservationStatus).toBe('DISPUTED');
    expect(res.body.discrepancyFlag).toBe(true);
    expect(res.body.unreceivedRemainder).toBe(5.5);
    expect(reservations.get(RES_APPROVED_2)?.status).toBe('DISPUTED');
    // Unreceived remainder MUST NOT be released back to listing available_quantity
    expect(listings.get(LISTING_KG)?.available_quantity).toBe(availableBefore);
    expect(auditLog[0]?.event_type).toBe('RECEIPT_DISPUTED');
  });

  it('allows only the owning donor to confirm handover once per approved reservation', async () => {
    const pool = createTransactionalMockPool();
    const app = createApp({ checkDb: async () => true, pool, env, jwtConfig });
    const donorToken = await tokenFor(USER_DONOR);
    const ngo2Token = await tokenFor(USER_NGO_2);

    const ngoAttempt = await request(app)
      .post(`/api/v1/reservations/${RES_UNCONFIRMED_APPROVED}/handover`)
      .set('Authorization', `Bearer ${ngo2Token}`)
      .send({ handoverQuantity: 15 });
    expect(ngoAttempt.status).toBe(403);
    expect(ngoAttempt.body.error.code).toBe('DONOR_HANDOVER_ONLY');

    const handover = await request(app)
      .post(`/api/v1/reservations/${RES_UNCONFIRMED_APPROVED}/handover`)
      .set('Authorization', `Bearer ${donorToken}`)
      .send({ handoverQuantity: 15, notes: 'Crates loaded at dock B' });
    expect(handover.status).toBe(201);
    expect(handover.body.handoverQuantity).toBe(15);
    expect(handover.body.reservationStatus).toBe('APPROVED');
    expect(auditLog[0]?.event_type).toBe('HANDOVER_CONFIRMED');

    const duplicate = await request(app)
      .post(`/api/v1/reservations/${RES_UNCONFIRMED_APPROVED}/handover`)
      .set('Authorization', `Bearer ${donorToken}`)
      .send({ handoverQuantity: 15 });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe('DUPLICATE_HANDOVER');
  });

  it('enforces recipient-only permission, state guard, and UNIT integer constraint', async () => {
    const pool = createTransactionalMockPool();
    const app = createApp({ checkDb: async () => true, pool, env, jwtConfig });
    const donorToken = await tokenFor(USER_DONOR);
    const ngo1Token = await tokenFor(USER_NGO_1);
    const ngo2Token = await tokenFor(USER_NGO_2);

    // Donor cannot confirm NGO receipt
    const donorAttempt = await request(app)
      .post(`/api/v1/reservations/${RES_APPROVED_1}/receipt`)
      .set('Authorization', `Bearer ${donorToken}`)
      .send({ receivedQuantity: 20 });
    expect(donorAttempt.status).toBe(403);
    expect(donorAttempt.body.error.code).toBe('ACCEPTED_RECIPIENT_ONLY');

    // Other NGO cannot confirm NGO 1's reservation
    const otherNgoAttempt = await request(app)
      .post(`/api/v1/reservations/${RES_APPROVED_1}/receipt`)
      .set('Authorization', `Bearer ${ngo2Token}`)
      .send({ receivedQuantity: 20 });
    expect(otherNgoAttempt.status).toBe(404);

    // Cannot confirm PENDING_DONOR_DECISION reservation
    const pendingAttempt = await request(app)
      .post(`/api/v1/reservations/${RES_PENDING}/receipt`)
      .set('Authorization', `Bearer ${ngo1Token}`)
      .send({ receivedQuantity: 10 });
    expect(pendingAttempt.status).toBe(409);

    // UNIT decimal rejected
    const decimalUnit = await request(app)
      .post(`/api/v1/reservations/${RES_APPROVED_UNIT}/receipt`)
      .set('Authorization', `Bearer ${ngo2Token}`)
      .send({ receivedQuantity: 8.5 });
    expect(decimalUnit.status).toBe(400);
    expect(decimalUnit.body.error.code).toBe('INVALID_QUANTITY_UNIT');
  });

  it('rolls back receipt confirmation if same-transaction audit write fails', async () => {
    const pool = createTransactionalMockPool();
    const app = createApp({ checkDb: async () => true, pool, env, jwtConfig });
    const ngo1Token = await tokenFor(USER_NGO_1);

    failAuditInsert = true;
    const res = await request(app)
      .post(`/api/v1/reservations/${RES_APPROVED_1}/receipt`)
      .set('Authorization', `Bearer ${ngo1Token}`)
      .send({ receivedQuantity: 20 });

    expect(res.status).toBe(500);
    expect(receipts.size).toBe(0);
    expect(reservations.get(RES_APPROVED_1)?.status).toBe('APPROVED');
    expect(auditLog).toHaveLength(0);
  });

  it('GET /api/v1/reports/impact sums recipient-confirmed receipts only and keeps KG/UNIT separate', async () => {
    const pool = createTransactionalMockPool();
    const app = createApp({ checkDb: async () => true, pool, env, jwtConfig });
    const donorToken = await tokenFor(USER_DONOR);
    const ngo1Token = await tokenFor(USER_NGO_1);
    const ngo2Token = await tokenFor(USER_NGO_2);
    const adminToken = await tokenFor(USER_ADMIN);

    // Confirm 20 KG (COMPLETED) and 14.5 KG (DISPUTED) for NGO 1, plus 10 UNIT (COMPLETED) for NGO 2.
    // RES_PENDING (10 KG) and RES_UNCONFIRMED_APPROVED (15 KG) have NO receipt confirmation and MUST be excluded.
    await request(app)
      .post(`/api/v1/reservations/${RES_APPROVED_1}/receipt`)
      .set('Authorization', `Bearer ${ngo1Token}`)
      .send({ receivedQuantity: 20 });
    await request(app)
      .post(`/api/v1/reservations/${RES_APPROVED_2}/receipt`)
      .set('Authorization', `Bearer ${ngo1Token}`)
      .send({ receivedQuantity: 14.5 });
    await request(app)
      .post(`/api/v1/reservations/${RES_APPROVED_UNIT}/receipt`)
      .set('Authorization', `Bearer ${ngo2Token}`)
      .send({ receivedQuantity: 10 });

    const ngo1Impact = await request(app)
      .get('/api/v1/reports/impact')
      .set('Authorization', `Bearer ${ngo1Token}`);
    expect(ngo1Impact.status).toBe(200);
    expect(ngo1Impact.body).toMatchObject({
      scope: 'NGO',
      confirmedKg: 34.5,
      confirmedUnits: 0,
      completedReservations: 1,
      disputedReservations: 1,
    });

    const donorImpact = await request(app)
      .get('/api/v1/reports/impact')
      .set('Authorization', `Bearer ${donorToken}`);
    expect(donorImpact.status).toBe(200);
    expect(donorImpact.body).toMatchObject({
      scope: 'DONOR',
      confirmedKg: 34.5,
      confirmedUnits: 10,
      completedReservations: 2,
      disputedReservations: 1,
    });

    const adminImpact = await request(app)
      .get('/api/v1/reports/impact')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminImpact.status).toBe(200);
    expect(adminImpact.body.scope).toBe('PLATFORM_ADMIN');
    expect(adminImpact.body.confirmedKg).toBe(34.5);
    expect(adminImpact.body.confirmedUnits).toBe(10);

    // Org-scoped audit trail check
    const ngo1Audit = await request(app)
      .get('/api/v1/audit/events')
      .set('Authorization', `Bearer ${ngo1Token}`);
    expect(ngo1Audit.status).toBe(200);
    expect(ngo1Audit.body.events).toHaveLength(2);
  });
});
