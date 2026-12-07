import type { Pool } from 'pg';
import type { ImpactSummary } from '@freshbridge/contracts';
import type { AuthenticatedContext } from '../../middleware/auth.js';
import { DomainError } from '../organizations/organizations.service.js';

export function createReportsService(pool: Pool) {
  return {
    async getImpactSummary(auth: AuthenticatedContext): Promise<ImpactSummary> {
      const org = auth.activeOrganization;
      let scope: ImpactSummary['scope'];
      let whereClause = `WHERE r.status IN ('COMPLETED', 'DISPUTED')`;
      const params: unknown[] = [];

      if (auth.user.isPlatformAdmin && !org) {
        scope = 'PLATFORM_ADMIN';
      } else if (org?.orgType === 'BUSINESS') {
        scope = 'DONOR';
        params.push(org.id);
        whereClause += ` AND l.donor_org_id = $1`;
      } else if (org?.orgType === 'NGO') {
        scope = 'NGO';
        params.push(org.id);
        whereClause += ` AND r.recipient_org_id = $1`;
      } else {
        throw new DomainError(
          403,
          'NO_ACTIVE_ORGANIZATION',
          'Active organization membership or admin permission is required',
        );
      }

      const res = await pool.query<{
        confirmed_kg: string | number;
        confirmed_units: string | number;
        completed_count: string | number;
        disputed_count: string | number;
      }>(
        `SELECT
           COALESCE(SUM(rc.received_quantity) FILTER (WHERE r.unit = 'KG'), 0) AS confirmed_kg,
           COALESCE(SUM(rc.received_quantity) FILTER (WHERE r.unit = 'UNIT'), 0) AS confirmed_units,
           COUNT(*) FILTER (WHERE r.status = 'COMPLETED') AS completed_count,
           COUNT(*) FILTER (WHERE r.status = 'DISPUTED') AS disputed_count
         FROM receipt_confirmations rc
         JOIN reservations r ON r.id = rc.reservation_id
         JOIN listings l ON l.id = r.listing_id
         ${whereClause}`,
        params,
      );

      const row = res.rows[0];
      return {
        scope,
        organizationId: org?.id ?? null,
        confirmedKg: Number(row?.confirmed_kg ?? 0),
        confirmedUnits: Number(row?.confirmed_units ?? 0),
        completedReservations: Number(row?.completed_count ?? 0),
        disputedReservations: Number(row?.disputed_count ?? 0),
        generatedAt: new Date().toISOString(),
      };
    },
  };
}
