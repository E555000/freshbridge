import type { Pool } from 'pg';
import {
  isValidNonNegativeQuantityForUnit,
  type ConfirmReceipt,
  type QuantityUnit,
  type ReceiptConfirmation,
  type ReservationStatus,
} from '@freshbridge/contracts';
import type { AuthenticatedContext } from '../../middleware/auth.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import { DomainError } from '../organizations/organizations.service.js';

export function createReceiptsService(pool: Pool) {
  return {
    async confirmReceipt(
      auth: AuthenticatedContext,
      reservationId: string,
      input: ConfirmReceipt,
    ): Promise<ReceiptConfirmation> {
      const org = auth.activeOrganization;
      if (!org) {
        throw new DomainError(403, 'NO_ACTIVE_ORGANIZATION', 'Active organization membership is required');
      }
      if (org.orgType !== 'NGO') {
        throw new DomainError(
          403,
          'ACCEPTED_RECIPIENT_ONLY',
          'Only the accepted recipient NGO may confirm final receipt',
        );
      }
      if (org.role !== 'OWNER' && org.role !== 'OPERATOR') {
        throw new DomainError(403, 'FORBIDDEN', 'Only NGO OWNER or OPERATOR may confirm receipt');
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const resRow = await client.query<{
          id: string;
          listing_id: string;
          recipient_org_id: string;
          unit: QuantityUnit;
          requested_quantity: string | number;
          held_quantity: string | number;
          status: ReservationStatus;
        }>(
          `SELECT r.id, r.listing_id, r.recipient_org_id, r.unit,
                  r.requested_quantity, r.held_quantity, r.status
           FROM reservations r
           WHERE r.id = $1
           FOR UPDATE OF r`,
          [reservationId],
        );

        const reservation = resRow.rows[0];
        if (!reservation || reservation.recipient_org_id !== org.id) {
          throw new DomainError(404, 'RESERVATION_NOT_FOUND', 'Reservation not found');
        }

        if (reservation.status === 'COMPLETED' || reservation.status === 'DISPUTED') {
          throw new DomainError(
            409,
            'DUPLICATE_RECEIPT',
            'Final receipt confirmation has already been recorded',
          );
        }
        if (reservation.status !== 'APPROVED') {
          throw new DomainError(
            409,
            'INVALID_STATE_TRANSITION',
            `Cannot confirm receipt while reservation is ${reservation.status}`,
          );
        }

        const handoverRes = await client.query<{
          id: string;
          handover_quantity: string | number;
        }>(
          `SELECT id, handover_quantity FROM handover_confirmations
           WHERE reservation_id = $1
           LIMIT 1`,
          [reservationId],
        );
        const handover = handoverRes.rows[0];
        if (!handover) {
          throw new DomainError(
            409,
            'HANDOVER_NOT_CONFIRMED',
            'Donor handover must be confirmed before the recipient records the final receipt',
          );
        }

        const existingReceipt = await client.query<{ id: string }>(
          `SELECT id FROM receipt_confirmations WHERE reservation_id = $1 LIMIT 1`,
          [reservationId],
        );
        if (existingReceipt.rows[0]) {
          throw new DomainError(
            409,
            'DUPLICATE_RECEIPT',
            'Final receipt confirmation has already been recorded',
          );
        }

        if (!isValidNonNegativeQuantityForUnit(input.receivedQuantity, reservation.unit)) {
          throw new DomainError(
            400,
            'INVALID_QUANTITY_UNIT',
            reservation.unit === 'UNIT'
              ? 'UNIT received quantity must be a non-negative integer'
              : 'KG received quantity must be non-negative with at most 3 decimal places',
          );
        }

        const heldQuantity = Number(reservation.held_quantity);
        const handoverQuantity = Number(handover.handover_quantity);
        if (input.receivedQuantity > handoverQuantity) {
          throw new DomainError(
            422,
            'RECEIVED_EXCEEDS_HANDOVER',
            `Received quantity (${input.receivedQuantity}) cannot exceed donor-confirmed handover (${handoverQuantity})`,
          );
        }

        const discrepancyFlag =
          handoverQuantity !== heldQuantity || input.receivedQuantity !== handoverQuantity;
        const nextStatus: ReservationStatus = discrepancyFlag ? 'DISPUTED' : 'COMPLETED';
        const unreceivedRemainder = Math.round((heldQuantity - input.receivedQuantity) * 1000) / 1000;

        const insRes = await client.query<{
          id: string;
          confirmed_at: Date;
        }>(
          `INSERT INTO receipt_confirmations (
             reservation_id, confirmed_by_user_id, handover_quantity,
             received_quantity, discrepancy_flag, notes
           )
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id, confirmed_at`,
          [
            reservationId,
            auth.user.id,
            handoverQuantity,
            input.receivedQuantity,
            discrepancyFlag,
            input.notes ?? null,
          ],
        );

        // Safety invariant (FB-08): NEVER release unreceived remainder back to listing available_quantity.
        await client.query(
          `UPDATE reservations
           SET status = $2, updated_at = NOW()
           WHERE id = $1`,
          [reservationId, nextStatus],
        );

        await recordAuditEvent(client, {
          entityType: 'reservation',
          entityId: reservationId,
          organizationId: org.id,
          actorUserId: auth.user.id,
          eventType: discrepancyFlag ? 'RECEIPT_DISPUTED' : 'RECEIPT_CONFIRMED',
          payload: {
            listingId: reservation.listing_id,
            unit: reservation.unit,
            requestedQuantity: Number(reservation.requested_quantity),
            heldQuantity,
            handoverQuantity,
            receivedQuantity: input.receivedQuantity,
            unreceivedRemainder,
            discrepancyFlag,
          },
        });

        await client.query('COMMIT');

        return {
          id: insRes.rows[0]!.id,
          reservationId,
          reservationStatus: nextStatus,
          unit: reservation.unit,
          requestedQuantity: Number(reservation.requested_quantity),
          heldQuantity,
          handoverQuantity,
          receivedQuantity: input.receivedQuantity,
          discrepancyFlag,
          unreceivedRemainder,
          notes: input.notes ?? null,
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
