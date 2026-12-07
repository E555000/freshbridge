import type { Pool } from 'pg';
import {
  isValidNonNegativeQuantityForUnit,
  type ConfirmHandover,
  type HandoverConfirmation,
  type QuantityUnit,
  type ReservationStatus,
} from '@freshbridge/contracts';
import type { AuthenticatedContext } from '../../middleware/auth.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import { DomainError } from '../organizations/organizations.service.js';

export function createHandoverService(pool: Pool) {
  return {
    async confirmHandover(
      auth: AuthenticatedContext,
      reservationId: string,
      input: ConfirmHandover,
    ): Promise<HandoverConfirmation> {
      const org = auth.activeOrganization;
      if (!org) {
        throw new DomainError(403, 'NO_ACTIVE_ORGANIZATION', 'Active organization membership is required');
      }
      if (org.orgType !== 'BUSINESS') {
        throw new DomainError(
          403,
          'DONOR_HANDOVER_ONLY',
          'Only the donor Business organization may confirm handover',
        );
      }
      if (org.role !== 'OWNER' && org.role !== 'OPERATOR') {
        throw new DomainError(403, 'FORBIDDEN', 'Only donor OWNER or OPERATOR may confirm handover');
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const resRow = await client.query<{
          id: string;
          donor_org_id: string;
          listing_id: string;
          recipient_org_id: string;
          unit: QuantityUnit;
          held_quantity: string | number;
          status: ReservationStatus;
        }>(
          `SELECT r.id, l.donor_org_id, r.listing_id, r.recipient_org_id,
                  r.unit, r.held_quantity, r.status
           FROM reservations r
           JOIN listings l ON l.id = r.listing_id
           WHERE r.id = $1
           FOR UPDATE OF r`,
          [reservationId],
        );

        const reservation = resRow.rows[0];
        if (!reservation || reservation.donor_org_id !== org.id) {
          throw new DomainError(404, 'RESERVATION_NOT_FOUND', 'Reservation not found');
        }
        if (reservation.status !== 'APPROVED') {
          throw new DomainError(
            409,
            'INVALID_STATE_TRANSITION',
            `Handover can only be confirmed while reservation is APPROVED (current: ${reservation.status})`,
          );
        }

        const existing = await client.query<{ id: string }>(
          `SELECT id FROM handover_confirmations WHERE reservation_id = $1 LIMIT 1`,
          [reservationId],
        );
        if (existing.rows[0]) {
          throw new DomainError(409, 'DUPLICATE_HANDOVER', 'Handover has already been confirmed');
        }

        const heldQuantity = Number(reservation.held_quantity);
        if (!isValidNonNegativeQuantityForUnit(input.handoverQuantity, reservation.unit)) {
          throw new DomainError(
            400,
            'INVALID_QUANTITY_UNIT',
            reservation.unit === 'UNIT'
              ? 'UNIT handover quantity must be a non-negative integer'
              : 'KG handover quantity must be non-negative with at most 3 decimal places',
          );
        }
        if (input.handoverQuantity > heldQuantity) {
          throw new DomainError(
            422,
            'HANDOVER_EXCEEDS_HELD',
            `Handover (${input.handoverQuantity}) cannot exceed held quantity (${heldQuantity})`,
          );
        }

        const insRes = await client.query<{ id: string; confirmed_at: Date }>(
          `INSERT INTO handover_confirmations (
             reservation_id, confirmed_by_user_id, handover_quantity, notes
           )
           VALUES ($1, $2, $3, $4)
           RETURNING id, confirmed_at`,
          [reservationId, auth.user.id, input.handoverQuantity, input.notes ?? null],
        );

        await recordAuditEvent(client, {
          entityType: 'reservation',
          entityId: reservationId,
          organizationId: org.id,
          actorUserId: auth.user.id,
          eventType: 'HANDOVER_CONFIRMED',
          payload: {
            listingId: reservation.listing_id,
            recipientOrgId: reservation.recipient_org_id,
            unit: reservation.unit,
            heldQuantity,
            handoverQuantity: input.handoverQuantity,
          },
        });

        await client.query('COMMIT');

        return {
          id: insRes.rows[0]!.id,
          reservationId,
          reservationStatus: reservation.status,
          unit: reservation.unit,
          heldQuantity,
          handoverQuantity: input.handoverQuantity,
          confirmedAt: insRes.rows[0]!.confirmed_at.toISOString(),
        };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
  };
}
