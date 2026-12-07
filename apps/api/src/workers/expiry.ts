import type { Pool } from 'pg';
import { logger } from '../infrastructure/logging/logger.js';
import { recordAuditEvent } from '../modules/audit/audit.service.js';

export interface ExpirySweepResult {
  expiredReservationsCount: number;
  expiredListingsCount: number;
}

export async function releaseExpiredHolds(pool: Pool): Promise<ExpirySweepResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Find pending reservations on expired listings (locked FOR UPDATE SKIP LOCKED)
    const pendingRes = await client.query<{
      id: string;
      listing_id: string;
      recipient_org_id: string;
      held_quantity: string | number;
    }>(
      `SELECT r.id, r.listing_id, r.recipient_org_id, r.held_quantity
       FROM reservations r
       JOIN listings l ON l.id = r.listing_id
       WHERE r.status = 'PENDING_DONOR_DECISION'
         AND l.expires_at <= NOW()
       FOR UPDATE OF r SKIP LOCKED`,
    );

    let expiredReservationsCount = 0;
    for (const r of pendingRes.rows) {
      const held = Number(r.held_quantity);
      const updRes = await client.query(
        `UPDATE reservations
         SET status = 'EXPIRED',
             held_quantity = 0,
             updated_at = NOW()
         WHERE id = $1 AND status = 'PENDING_DONOR_DECISION'`,
        [r.id],
      );
      if ((updRes.rowCount ?? 1) > 0) {
        await client.query(
          `UPDATE listings
           SET available_quantity = available_quantity + $2,
               updated_at = NOW()
           WHERE id = $1`,
          [r.listing_id, held],
        );
        await recordAuditEvent(client, {
          entityType: 'reservation',
          entityId: r.id,
          organizationId: r.recipient_org_id,
          actorUserId: null,
          eventType: 'RESERVATION_EXPIRED',
          payload: { listingId: r.listing_id, releasedQuantity: held },
        });
        expiredReservationsCount += 1;
      }
    }

    // 2. Mark expired listings as EXPIRED
    const expiredListingsRes = await client.query<{
      id: string;
      donor_org_id: string;
    }>(
      `UPDATE listings
       SET status = 'EXPIRED', updated_at = NOW()
       WHERE status IN ('PUBLISHED', 'FULLY_ALLOCATED')
         AND expires_at <= NOW()
       RETURNING id, donor_org_id`,
    );

    for (const l of expiredListingsRes.rows) {
      await recordAuditEvent(client, {
        entityType: 'listing',
        entityId: l.id,
        organizationId: l.donor_org_id,
        actorUserId: null,
        eventType: 'LISTING_EXPIRED',
      });
    }

    await client.query('COMMIT');
    return {
      expiredReservationsCount,
      expiredListingsCount: expiredListingsRes.rows.length,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export function startExpiryWorker(pool: Pool, intervalMs = 60_000): () => void {
  const timer = setInterval(() => {
    void releaseExpiredHolds(pool).catch((err) => {
      logger.error({ err }, 'Expiry worker sweep failed');
    });
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
