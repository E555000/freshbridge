import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type {
  CreateReservation,
  QuantityUnit,
  Reservation,
  ReservationDecision,
  ReservationStatus,
  StorageType,
} from '@freshbridge/contracts';
import type { AuthenticatedContext } from '../../middleware/auth.js';
import type { ApiEnv } from '../../config/env.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import { evaluateMatchCandidate } from '../matching/matching.engine.js';
import { consumeConfirmationReference } from '../mcp/mcp-token.service.js';
import { DomainError } from '../organizations/organizations.service.js';

interface ReservationRow {
  id: string;
  listing_id: string;
  listing_title: string;
  donor_org_id: string;
  donor_org_name: string;
  recipient_org_id: string;
  recipient_org_name: string;
  unit: QuantityUnit;
  requested_quantity: string | number;
  held_quantity: string | number;
  status: ReservationStatus;
  pickup_instructions_private: string;
  decided_at: Date | null;
  decision_note: string | null;
  created_at: Date;
  updated_at: Date;
}

function mapReservationRow(row: ReservationRow, viewerOrgId: string): Reservation {
  const isDonor = row.donor_org_id === viewerOrgId;
  const isApprovedOrDone = row.status === 'APPROVED' || row.status === 'COMPLETED';
  const canSeePickup = isDonor || isApprovedOrDone;

  return {
    id: row.id,
    listingId: row.listing_id,
    listingTitle: row.listing_title,
    donorOrgId: row.donor_org_id,
    donorOrgName: row.donor_org_name,
    recipientOrgId: row.recipient_org_id,
    recipientOrgName: row.recipient_org_name,
    unit: row.unit,
    requestedQuantity: Number(row.requested_quantity),
    heldQuantity: Number(row.held_quantity),
    status: row.status,
    ...(canSeePickup ? { pickupInstructionsPrivate: row.pickup_instructions_private } : {}),
    decidedAt: row.decided_at ? row.decided_at.toISOString() : null,
    decisionNote: row.decision_note,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

async function fetchReservationById(
  client: Pool | PoolClient,
  reservationId: string,
): Promise<ReservationRow | null> {
  const res = await client.query<ReservationRow>(
    `SELECT r.id, r.listing_id, l.title AS listing_title,
            l.donor_org_id, d_org.name AS donor_org_name,
            r.recipient_org_id, r_org.name AS recipient_org_name,
            r.unit, r.requested_quantity, r.held_quantity, r.status,
            l.pickup_instructions_private,
            r.decided_at, r.decision_note, r.created_at, r.updated_at
     FROM reservations r
     JOIN listings l ON l.id = r.listing_id
     JOIN organizations d_org ON d_org.id = l.donor_org_id
     JOIN organizations r_org ON r_org.id = r.recipient_org_id
     WHERE r.id = $1
     LIMIT 1`,
    [reservationId],
  );
  return res.rows[0] ?? null;
}

export function computePayloadHash(input: {
  listingId: string;
  unit: QuantityUnit;
  requestedQuantity: number;
}): string {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        listingId: input.listingId,
        unit: input.unit,
        requestedQuantity: input.requestedQuantity,
      }),
    )
    .digest('hex');
}

export function createReservationsService(pool: Pool) {
  return {
    async listReservations(auth: AuthenticatedContext): Promise<Reservation[]> {
      const org = auth.activeOrganization;
      if (!org) {
        throw new DomainError(403, 'NO_ACTIVE_ORGANIZATION', 'Active organization membership is required');
      }

      const whereCol = org.orgType === 'NGO' ? 'r.recipient_org_id' : 'l.donor_org_id';
      const res = await pool.query<ReservationRow>(
        `SELECT r.id, r.listing_id, l.title AS listing_title,
                l.donor_org_id, d_org.name AS donor_org_name,
                r.recipient_org_id, r_org.name AS recipient_org_name,
                r.unit, r.requested_quantity, r.held_quantity, r.status,
                l.pickup_instructions_private,
                r.decided_at, r.decision_note, r.created_at, r.updated_at
         FROM reservations r
         JOIN listings l ON l.id = r.listing_id
         JOIN organizations d_org ON d_org.id = l.donor_org_id
         JOIN organizations r_org ON r_org.id = r.recipient_org_id
         WHERE ${whereCol} = $1
         ORDER BY r.created_at DESC
         LIMIT 100`,
        [org.id],
      );

      return res.rows.map((row) => mapReservationRow(row, org.id));
    },

    async createReservation(
      auth: AuthenticatedContext,
      input: CreateReservation,
      idempotencyKey: string,
      confirmation?: {
        rawReference: string;
        env: ApiEnv;
      },
    ): Promise<{ reservation: Reservation; replayed: boolean }> {
      const org = auth.activeOrganization;
      if (!org) {
        throw new DomainError(403, 'NO_ACTIVE_ORGANIZATION', 'Active organization membership is required');
      }
      if (org.orgType !== 'NGO') {
        throw new DomainError(403, 'NGO_ORG_REQUIRED', 'Only NGO organizations can request reservations');
      }
      if (org.verificationStatus !== 'VERIFIED' || org.status !== 'ACTIVE') {
        throw new DomainError(403, 'NGO_NOT_VERIFIED', 'Verified active NGO status is required');
      }
      if (org.role !== 'OWNER' && org.role !== 'OPERATOR') {
        throw new DomainError(403, 'FORBIDDEN', 'Only OWNER or OPERATOR may request reservations');
      }

      const payloadHash = computePayloadHash({
        listingId: input.listingId,
        unit: input.unit,
        requestedQuantity: input.requestedQuantity,
      });

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        // 0. Serialize requests that use the same recipient + idempotency key. This makes
        // replay/conflict handling deterministic even when the requests target different listings.
        await client.query(
          `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
          [`${org.id}:${idempotencyKey}`],
        );

        // 1. Idempotency check (rechecked after the advisory lock)
        const existingRes = await client.query<{
          id: string;
          request_payload_hash: string;
        }>(
          `SELECT id, request_payload_hash
           FROM reservations
           WHERE recipient_org_id = $1 AND idempotency_key = $2
           LIMIT 1`,
          [org.id, idempotencyKey],
        );

        const existing = existingRes.rows[0];
        if (existing) {
          if (existing.request_payload_hash !== payloadHash) {
            throw new DomainError(
              409,
              'IDEMPOTENCY_CONFLICT',
              'Idempotency key already used with a different payload',
            );
          }
          const full = await fetchReservationById(client, existing.id);
          await client.query('COMMIT');
          return { reservation: mapReservationRow(full!, org.id), replayed: true };
        }

        if (confirmation) {
          await consumeConfirmationReference(client, confirmation.env, {
            rawReference: confirmation.rawReference,
            userId: auth.user.id,
            organizationId: org.id,
            listingId: input.listingId,
            requestedQuantity: input.requestedQuantity,
            unit: input.unit,
            expectedOperation: 'create_reservation_request',
          });
        }

        // 2. Lock listing row FOR UPDATE to prevent concurrent over-allocation
        const listingRes = await client.query<{
          id: string;
          title: string;
          donor_org_id: string;
          donor_org_name: string;
          category_id: string;
          category_code: string;
          category_name: string;
          category_is_permitted: boolean;
          service_area_id: string;
          service_area_code: string;
          service_area_name: string;
          storage_type: StorageType;
          unit: QuantityUnit;
          available_quantity: string | number;
          pickup_window_start: Date;
          pickup_window_end: Date;
          expires_at: Date;
          status: string;
        }>(
          `SELECT l.id, l.title, l.donor_org_id, o.name AS donor_org_name,
                  l.category_id, fc.code AS category_code, fc.name AS category_name,
                  fc.is_permitted AS category_is_permitted,
                  l.service_area_id, sa.code AS service_area_code, sa.name AS service_area_name,
                  l.storage_type, l.unit, l.available_quantity,
                  l.pickup_window_start, l.pickup_window_end, l.expires_at, l.status
           FROM listings l
           JOIN organizations o ON o.id = l.donor_org_id
           JOIN food_categories fc ON fc.id = l.category_id
           JOIN service_areas sa ON sa.id = l.service_area_id
           WHERE l.id = $1
           FOR UPDATE OF l`,
          [input.listingId],
        );

        const listing = listingRes.rows[0];
        if (!listing) {
          throw new DomainError(404, 'LISTING_NOT_FOUND', 'Listing not found');
        }

        if (listing.unit !== input.unit) {
          throw new DomainError(
            422,
            'UNIT_MISMATCH',
            `Listing uses ${listing.unit}; requested ${input.unit} is incompatible`,
          );
        }

        const available = Number(listing.available_quantity);
        if (listing.status !== 'PUBLISHED' || available <= 0 || new Date(listing.expires_at) <= new Date()) {
          throw new DomainError(409, 'LISTING_UNAVAILABLE', 'Listing is no longer available for reservation');
        }

        // 3. Load NGO capabilities, area adjacency, and capacity to enforce hard eligibility gates
        const ngoRes = await client.query<{
          service_area_id: string;
          supports_ambient: boolean | null;
          supports_chilled: boolean | null;
          supports_frozen: boolean | null;
          pickup_window_start: Date | null;
          pickup_window_end: Date | null;
        }>(
          `SELECT o.service_area_id, rc.supports_ambient, rc.supports_chilled, rc.supports_frozen,
                  rc.pickup_window_start, rc.pickup_window_end
           FROM organizations o
           LEFT JOIN recipient_capabilities rc ON rc.organization_id = o.id
           WHERE o.id = $1
           LIMIT 1`,
          [org.id],
        );
        const ngoRow = ngoRes.rows[0]!;

        const adjRes = await client.query<{ area_id: string }>(
          `SELECT area_id FROM service_area_adjacencies
           WHERE area_id = $1 AND adjacent_area_id = $2
           LIMIT 1`,
          [listing.service_area_id, ngoRow.service_area_id],
        );

        const capRes = await client.query<{ unit: QuantityUnit; max_capacity: string | number }>(
          `SELECT unit, max_capacity FROM category_capacity
           WHERE organization_id = $1 AND category_id = $2 AND unit = $3
           LIMIT 1`,
          [org.id, listing.category_id, listing.unit],
        );
        const capRow = capRes.rows[0];

        const evalResult = evaluateMatchCandidate(
          {
            id: listing.id,
            title: listing.title,
            donorOrgId: listing.donor_org_id,
            donorOrgName: listing.donor_org_name,
            categoryId: listing.category_id,
            categoryCode: listing.category_code,
            categoryName: listing.category_name,
            categoryIsPermitted: listing.category_is_permitted,
            serviceAreaId: listing.service_area_id,
            serviceAreaCode: listing.service_area_code,
            serviceAreaName: listing.service_area_name,
            storageType: listing.storage_type,
            unit: listing.unit,
            availableQuantity: available,
            pickupWindowStart: new Date(listing.pickup_window_start),
            pickupWindowEnd: new Date(listing.pickup_window_end),
            expiresAt: new Date(listing.expires_at),
            status: listing.status,
          },
          {
            organizationId: org.id,
            organizationName: org.name,
            orgType: 'NGO',
            orgStatus: org.status,
            verificationStatus: org.verificationStatus,
            serviceAreaId: ngoRow.service_area_id,
            isAdjacentArea: adjRes.rows.length > 0,
            supportsAmbient: Boolean(ngoRow.supports_ambient),
            supportsChilled: Boolean(ngoRow.supports_chilled),
            supportsFrozen: Boolean(ngoRow.supports_frozen),
            pickupWindowStart: ngoRow.pickup_window_start
              ? new Date(ngoRow.pickup_window_start)
              : new Date(0),
            pickupWindowEnd: ngoRow.pickup_window_end
              ? new Date(ngoRow.pickup_window_end)
              : new Date(0),
            matchingCapacity: capRow
              ? { unit: capRow.unit, maxCapacity: Number(capRow.max_capacity) }
              : null,
            completedReservations: 0,
            failedPostApprovalReservations: 0,
          },
        );

        if (!evalResult.isEligible) {
          throw new DomainError(
            422,
            'ELIGIBILITY_FAILED',
            `Listing is not eligible: ${evalResult.exclusionReasons.join(', ')}`,
          );
        }

        // 4. Atomic quantity & NGO capacity invariant checks
        if (input.requestedQuantity > available) {
          throw new DomainError(
            409,
            'INSUFFICIENT_QUANTITY',
            `Requested ${input.requestedQuantity} ${listing.unit} exceeds available ${available} ${listing.unit}`,
          );
        }

        const committedRes = await client.query<{ committed: string | number }>(
          `SELECT COALESCE(SUM(r.held_quantity), 0) AS committed
           FROM reservations r
           JOIN listings l ON l.id = r.listing_id
           WHERE r.recipient_org_id = $1
             AND l.category_id = $2
             AND r.unit = $3
             AND r.status IN ('PENDING_DONOR_DECISION', 'APPROVED')`,
          [org.id, listing.category_id, listing.unit],
        );
        const alreadyCommitted = Number(committedRes.rows[0]?.committed ?? 0);
        const maxCapacity = Number(capRow!.max_capacity);
        if (alreadyCommitted + input.requestedQuantity > maxCapacity) {
          throw new DomainError(
            409,
            'CAPACITY_EXCEEDED',
            `NGO capacity exceeded: committed (${alreadyCommitted}) + requested (${input.requestedQuantity}) > max (${maxCapacity})`,
          );
        }

        // 5. Hold quantity atomically on listing and create PENDING_DONOR_DECISION reservation
        const remaining = Math.round((available - input.requestedQuantity) * 1000) / 1000;
        const nextListingStatus = remaining === 0 ? 'FULLY_ALLOCATED' : 'PUBLISHED';

        await client.query(
          `UPDATE listings
           SET available_quantity = $2,
               status = $3,
               updated_at = NOW()
           WHERE id = $1`,
          [listing.id, remaining, nextListingStatus],
        );

        const insRes = await client.query<{ id: string }>(
          `INSERT INTO reservations (
             listing_id, recipient_org_id, requested_by_user_id,
             idempotency_key, request_payload_hash,
             unit, requested_quantity, held_quantity, status
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $7, 'PENDING_DONOR_DECISION')
           RETURNING id`,
          [
            listing.id,
            org.id,
            auth.user.id,
            idempotencyKey,
            payloadHash,
            listing.unit,
            input.requestedQuantity,
          ],
        );
        const reservationId = insRes.rows[0]!.id;

        await recordAuditEvent(client, {
          entityType: 'reservation',
          entityId: reservationId,
          organizationId: org.id,
          actorUserId: auth.user.id,
          eventType: 'RESERVATION_REQUESTED',
          payload: {
            listingId: listing.id,
            unit: listing.unit,
            requestedQuantity: input.requestedQuantity,
            remainingAvailable: remaining,
          },
        });

        const full = await fetchReservationById(client, reservationId);
        await client.query('COMMIT');
        return { reservation: mapReservationRow(full!, org.id), replayed: false };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async decideReservation(
      auth: AuthenticatedContext,
      reservationId: string,
      input: ReservationDecision,
    ): Promise<Reservation> {
      const org = auth.activeOrganization;
      if (!org) {
        throw new DomainError(403, 'NO_ACTIVE_ORGANIZATION', 'Active organization membership is required');
      }
      if (org.orgType !== 'BUSINESS') {
        throw new DomainError(
          403,
          'DONOR_DECISION_ONLY',
          'Only the donor Business organization may approve or reject reservations (FB-07)',
        );
      }
      if (org.role !== 'OWNER' && org.role !== 'OPERATOR') {
        throw new DomainError(403, 'FORBIDDEN', 'Only donor OWNER or OPERATOR may decide reservations');
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const resRow = await client.query<{
          id: string;
          listing_id: string;
          donor_org_id: string;
          recipient_org_id: string;
          held_quantity: string | number;
          status: ReservationStatus;
          listing_available: string | number;
          listing_status: string;
          listing_expires_at: Date;
        }>(
          `SELECT r.id, r.listing_id, l.donor_org_id, r.recipient_org_id,
                  r.held_quantity, r.status,
                  l.available_quantity AS listing_available,
                  l.status AS listing_status,
                  l.expires_at AS listing_expires_at
           FROM reservations r
           JOIN listings l ON l.id = r.listing_id
           WHERE r.id = $1
           FOR UPDATE OF r, l`,
          [reservationId],
        );

        const row = resRow.rows[0];
        if (!row || row.donor_org_id !== org.id) {
          throw new DomainError(404, 'RESERVATION_NOT_FOUND', 'Reservation not found');
        }

        if (row.status !== 'PENDING_DONOR_DECISION') {
          throw new DomainError(
            409,
            'INVALID_STATE_TRANSITION',
            `Reservation is already ${row.status}`,
          );
        }

        if (input.decision === 'APPROVED' && new Date(row.listing_expires_at) <= new Date()) {
          throw new DomainError(
            409,
            'LISTING_EXPIRED',
            'Listing deadline has passed; reservation can no longer be approved',
          );
        }

        if (input.decision === 'APPROVED') {
          await client.query(
            `UPDATE reservations
             SET status = 'APPROVED',
                 decided_by_user_id = $2,
                 decided_at = NOW(),
                 decision_note = $3,
                 updated_at = NOW()
             WHERE id = $1`,
            [reservationId, auth.user.id, input.decisionNote ?? null],
          );

          await recordAuditEvent(client, {
            entityType: 'reservation',
            entityId: reservationId,
            organizationId: org.id,
            actorUserId: auth.user.id,
            eventType: 'RESERVATION_APPROVED',
            payload: { listingId: row.listing_id, recipientOrgId: row.recipient_org_id },
          });
        } else {
          // REJECTED: release held quantity back to listing exactly once
          const held = Number(row.held_quantity);
          const nextAvailable = Math.round((Number(row.listing_available) + held) * 1000) / 1000;
          const nextListingStatus =
            row.listing_status === 'FULLY_ALLOCATED' && new Date(row.listing_expires_at) > new Date()
              ? 'PUBLISHED'
              : row.listing_status;

          await client.query(
            `UPDATE reservations
             SET status = 'REJECTED',
                 held_quantity = 0,
                 decided_by_user_id = $2,
                 decided_at = NOW(),
                 decision_note = $3,
                 updated_at = NOW()
             WHERE id = $1`,
            [reservationId, auth.user.id, input.decisionNote ?? null],
          );

          await client.query(
            `UPDATE listings
             SET available_quantity = $2,
                 status = $3,
                 updated_at = NOW()
             WHERE id = $1`,
            [row.listing_id, nextAvailable, nextListingStatus],
          );

          await recordAuditEvent(client, {
            entityType: 'reservation',
            entityId: reservationId,
            organizationId: org.id,
            actorUserId: auth.user.id,
            eventType: 'RESERVATION_REJECTED',
            payload: {
              listingId: row.listing_id,
              releasedQuantity: held,
              newAvailableQuantity: nextAvailable,
            },
          });
        }

        const full = await fetchReservationById(client, reservationId);
        await client.query('COMMIT');
        return mapReservationRow(full!, org.id);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
  };
}
