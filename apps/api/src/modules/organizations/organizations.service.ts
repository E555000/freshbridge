import type { Pool } from 'pg';
import type {
  AdminReviewVerification,
  OrganizationProfile,
  QuantityUnit,
  RecipientCapabilities,
  SubmitVerification,
  UpdateOrganizationProfile,
  UpdateRecipientCapabilities,
  VerificationRecord,
} from '@freshbridge/contracts';
import { recordAuditEvent } from '../audit/audit.service.js';

export class DomainError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

interface OrgRow {
  id: string;
  name: string;
  org_type: 'BUSINESS' | 'NGO';
  status: 'PENDING' | 'ACTIVE' | 'SUSPENDED';
  verification_status: 'UNVERIFIED' | 'PENDING_REVIEW' | 'VERIFIED' | 'REJECTED';
  service_area_id: string;
  service_area_code: string;
  service_area_name: string;
  created_at: Date;
  updated_at: Date;
}

function mapOrgRow(
  row: OrgRow,
  role: 'OWNER' | 'OPERATOR' | 'VIEWER',
): OrganizationProfile {
  return {
    id: row.id,
    name: row.name,
    orgType: row.org_type,
    status: row.status,
    verificationStatus: row.verification_status,
    serviceAreaId: row.service_area_id,
    serviceAreaCode: row.service_area_code,
    serviceAreaName: row.service_area_name,
    role,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export function createOrganizationsService(pool: Pool) {
  return {
    async getMyOrganization(
      organizationId: string,
      role: 'OWNER' | 'OPERATOR' | 'VIEWER',
    ): Promise<OrganizationProfile> {
      const res = await pool.query<OrgRow>(
        `SELECT o.id, o.name, o.org_type, o.status, o.verification_status,
                o.service_area_id, sa.code AS service_area_code, sa.name AS service_area_name,
                o.created_at, o.updated_at
         FROM organizations o
         JOIN service_areas sa ON sa.id = o.service_area_id
         WHERE o.id = $1
         LIMIT 1`,
        [organizationId],
      );
      const row = res.rows[0];
      if (!row) {
        throw new DomainError(404, 'ORG_NOT_FOUND', 'Organization not found');
      }
      return mapOrgRow(row, role);
    },

    async updateMyOrganization(
      organizationId: string,
      actorUserId: string,
      role: 'OWNER' | 'OPERATOR' | 'VIEWER',
      input: UpdateOrganizationProfile,
    ): Promise<OrganizationProfile> {
      if (role !== 'OWNER' && role !== 'OPERATOR') {
        throw new DomainError(403, 'FORBIDDEN', 'Only organization OWNER or OPERATOR may update profile');
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        if (input.serviceAreaId) {
          const areaCheck = await client.query<{ id: string }>(
            `SELECT id FROM service_areas WHERE id = $1 LIMIT 1`,
            [input.serviceAreaId],
          );
          if (!areaCheck.rows[0]) {
            throw new DomainError(400, 'INVALID_SERVICE_AREA', 'Service area does not exist');
          }
        }

        const updateRes = await client.query<{ id: string }>(
          `UPDATE organizations
           SET name = COALESCE($2, name),
               service_area_id = COALESCE($3, service_area_id),
               updated_at = NOW()
           WHERE id = $1
           RETURNING id`,
          [organizationId, input.name ?? null, input.serviceAreaId ?? null],
        );

        if (!updateRes.rows[0]) {
          throw new DomainError(404, 'ORG_NOT_FOUND', 'Organization not found');
        }

        await recordAuditEvent(client, {
          entityType: 'organization',
          entityId: organizationId,
          organizationId,
          actorUserId,
          eventType: 'ORG_PROFILE_UPDATED',
          payload: {
            updatedName: input.name !== undefined,
            updatedServiceArea: input.serviceAreaId !== undefined,
          },
        });

        await client.query('COMMIT');
        return this.getMyOrganization(organizationId, role);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async submitVerification(
      organizationId: string,
      actorUserId: string,
      role: 'OWNER' | 'OPERATOR' | 'VIEWER',
      input: SubmitVerification,
    ): Promise<VerificationRecord> {
      if (role !== 'OWNER' && role !== 'OPERATOR') {
        throw new DomainError(403, 'FORBIDDEN', 'Only organization OWNER or OPERATOR may submit verification');
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const orgRes = await client.query<{ verification_status: string }>(
          `SELECT verification_status FROM organizations WHERE id = $1 FOR UPDATE`,
          [organizationId],
        );
        const org = orgRes.rows[0];
        if (!org) {
          throw new DomainError(404, 'ORG_NOT_FOUND', 'Organization not found');
        }
        if (org.verification_status === 'VERIFIED') {
          throw new DomainError(409, 'ALREADY_VERIFIED', 'Organization is already verified');
        }

        const verRes = await client.query<{
          id: string;
          organization_id: string;
          status: 'PENDING_REVIEW' | 'VERIFIED' | 'REJECTED';
          evidence_summary: string;
          notes: string | null;
          reviewed_at: Date | null;
          created_at: Date;
        }>(
          `INSERT INTO organization_verifications (organization_id, submitted_by_user_id, evidence_summary, status)
           VALUES ($1, $2, $3, 'PENDING_REVIEW')
           RETURNING id, organization_id, status, evidence_summary, notes, reviewed_at, created_at`,
          [organizationId, actorUserId, input.evidenceSummary],
        );

        await client.query(
          `UPDATE organizations
           SET verification_status = 'PENDING_REVIEW', updated_at = NOW()
           WHERE id = $1`,
          [organizationId],
        );

        await recordAuditEvent(client, {
          entityType: 'organization',
          entityId: organizationId,
          organizationId,
          actorUserId,
          eventType: 'ORG_VERIFICATION_SUBMITTED',
          payload: { verificationId: verRes.rows[0]!.id },
        });

        await client.query('COMMIT');
        const row = verRes.rows[0]!;
        return {
          id: row.id,
          organizationId: row.organization_id,
          status: row.status,
          evidenceSummary: row.evidence_summary,
          notes: row.notes,
          reviewedAt: row.reviewed_at ? row.reviewed_at.toISOString() : null,
          createdAt: row.created_at.toISOString(),
        };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async listOrganizationsForAdmin() {
      const res = await pool.query<{
        id: string;
        name: string;
        org_type: 'BUSINESS' | 'NGO';
        status: string;
        verification_status: string;
        service_area_code: string;
        service_area_name: string;
      }>(
        `SELECT o.id, o.name, o.org_type, o.status, o.verification_status,
                sa.code AS service_area_code, sa.name AS service_area_name
         FROM organizations o
         JOIN service_areas sa ON sa.id = o.service_area_id
         ORDER BY o.created_at ASC`,
      );
      return res.rows.map((r) => ({
        id: r.id,
        name: r.name,
        orgType: r.org_type,
        status: r.status,
        verificationStatus: r.verification_status,
        serviceAreaCode: r.service_area_code,
        serviceAreaName: r.service_area_name,
      }));
    },

    async reviewVerification(
      targetOrgId: string,
      adminUserId: string,
      input: AdminReviewVerification,
    ): Promise<VerificationRecord> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const orgRes = await client.query<{ id: string }>(
          `SELECT id FROM organizations WHERE id = $1 FOR UPDATE`,
          [targetOrgId],
        );
        if (!orgRes.rows[0]) {
          throw new DomainError(404, 'ORG_NOT_FOUND', 'Organization not found');
        }

        await client.query(
          `UPDATE organizations
           SET verification_status = $2, updated_at = NOW()
           WHERE id = $1`,
          [targetOrgId, input.decision],
        );

        const existingPending = await client.query<{ id: string }>(
          `SELECT id FROM organization_verifications
           WHERE organization_id = $1 AND status = 'PENDING_REVIEW'
           ORDER BY created_at DESC
           LIMIT 1`,
          [targetOrgId],
        );

        let row;
        if (existingPending.rows[0]) {
          const upd = await client.query<{
            id: string;
            organization_id: string;
            status: 'PENDING_REVIEW' | 'VERIFIED' | 'REJECTED';
            evidence_summary: string;
            notes: string | null;
            reviewed_at: Date | null;
            created_at: Date;
          }>(
            `UPDATE organization_verifications
             SET status = $2, reviewed_by_user_id = $3, reviewed_at = NOW(), notes = $4
             WHERE id = $1
             RETURNING id, organization_id, status, evidence_summary, notes, reviewed_at, created_at`,
            [existingPending.rows[0].id, input.decision, adminUserId, input.notes ?? null],
          );
          row = upd.rows[0]!;
        } else {
          const ins = await client.query<{
            id: string;
            organization_id: string;
            status: 'PENDING_REVIEW' | 'VERIFIED' | 'REJECTED';
            evidence_summary: string;
            notes: string | null;
            reviewed_at: Date | null;
            created_at: Date;
          }>(
            `INSERT INTO organization_verifications (
               organization_id, submitted_by_user_id, evidence_summary, status,
               reviewed_by_user_id, reviewed_at, notes
             )
             VALUES ($1, $2, 'Direct admin verification review', $3, $2, NOW(), $4)
             RETURNING id, organization_id, status, evidence_summary, notes, reviewed_at, created_at`,
            [targetOrgId, adminUserId, input.decision, input.notes ?? null],
          );
          row = ins.rows[0]!;
        }

        await recordAuditEvent(client, {
          entityType: 'organization',
          entityId: targetOrgId,
          organizationId: targetOrgId,
          actorUserId: adminUserId,
          eventType: 'ORG_VERIFICATION_REVIEWED',
          payload: { decision: input.decision, verificationId: row.id },
        });

        await client.query('COMMIT');
        return {
          id: row.id,
          organizationId: row.organization_id,
          status: row.status,
          evidenceSummary: row.evidence_summary,
          notes: row.notes,
          reviewedAt: row.reviewed_at ? row.reviewed_at.toISOString() : null,
          createdAt: row.created_at.toISOString(),
        };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async getMyCapabilities(organizationId: string): Promise<RecipientCapabilities> {
      const capRes = await pool.query<{
        supports_ambient: boolean;
        supports_chilled: boolean;
        supports_frozen: boolean;
        pickup_window_start: Date;
        pickup_window_end: Date;
      }>(
        `SELECT supports_ambient, supports_chilled, supports_frozen,
                pickup_window_start, pickup_window_end
         FROM recipient_capabilities
         WHERE organization_id = $1
         LIMIT 1`,
        [organizationId],
      );

      const catRes = await pool.query<{
        category_id: string;
        category_code: string;
        category_name: string;
        unit: QuantityUnit;
        max_capacity: string | number;
      }>(
        `SELECT cc.category_id, fc.code AS category_code, fc.name AS category_name,
                cc.unit, cc.max_capacity
         FROM category_capacity cc
         JOIN food_categories fc ON fc.id = cc.category_id
         WHERE cc.organization_id = $1
         ORDER BY fc.name ASC`,
        [organizationId],
      );

      const row = capRes.rows[0];
      const now = new Date();
      return {
        organizationId,
        supportsAmbient: row?.supports_ambient ?? true,
        supportsChilled: row?.supports_chilled ?? false,
        supportsFrozen: row?.supports_frozen ?? false,
        pickupWindowStart: (row?.pickup_window_start ?? now).toISOString(),
        pickupWindowEnd: (
          row?.pickup_window_end ?? new Date(now.getTime() + 8 * 3600_000)
        ).toISOString(),
        capacities: catRes.rows.map((c) => ({
          categoryId: c.category_id,
          categoryCode: c.category_code,
          categoryName: c.category_name,
          unit: c.unit,
          maxCapacity: Number(c.max_capacity),
        })),
      };
    },

    async updateMyCapabilities(
      organizationId: string,
      orgType: 'BUSINESS' | 'NGO',
      actorUserId: string,
      role: 'OWNER' | 'OPERATOR' | 'VIEWER',
      input: UpdateRecipientCapabilities,
    ): Promise<RecipientCapabilities> {
      if (orgType !== 'NGO') {
        throw new DomainError(403, 'NGO_ORG_REQUIRED', 'Only NGO organizations have recipient capabilities');
      }
      if (role !== 'OWNER' && role !== 'OPERATOR') {
        throw new DomainError(403, 'FORBIDDEN', 'Only OWNER or OPERATOR may update capabilities');
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        if (input.capacities.length > 0) {
          const categoryIds = [...new Set(input.capacities.map((item) => item.categoryId))];
          const categoryCheck = await client.query<{ id: string }>(
            `SELECT id FROM food_categories WHERE id = ANY($1::uuid[])`,
            [categoryIds],
          );
          const foundIds = new Set(categoryCheck.rows.map((row) => row.id));
          const missing = categoryIds.filter((id) => !foundIds.has(id));
          if (missing.length > 0) {
            throw new DomainError(
              400,
              'INVALID_CATEGORY_CAPACITY',
              'One or more capacity categories do not exist',
            );
          }
        }

        await client.query(
          `INSERT INTO recipient_capabilities (
             organization_id, supports_ambient, supports_chilled, supports_frozen,
             pickup_window_start, pickup_window_end, updated_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, NOW())
           ON CONFLICT (organization_id) DO UPDATE SET
             supports_ambient = EXCLUDED.supports_ambient,
             supports_chilled = EXCLUDED.supports_chilled,
             supports_frozen = EXCLUDED.supports_frozen,
             pickup_window_start = EXCLUDED.pickup_window_start,
             pickup_window_end = EXCLUDED.pickup_window_end,
             updated_at = NOW()`,
          [
            organizationId,
            input.supportsAmbient,
            input.supportsChilled,
            input.supportsFrozen,
            input.pickupWindowStart,
            input.pickupWindowEnd,
          ],
        );

        await client.query(`DELETE FROM category_capacity WHERE organization_id = $1`, [
          organizationId,
        ]);

        for (const item of input.capacities) {
          await client.query(
            `INSERT INTO category_capacity (organization_id, category_id, unit, max_capacity)
             VALUES ($1, $2, $3, $4)`,
            [organizationId, item.categoryId, item.unit, item.maxCapacity],
          );
        }

        await recordAuditEvent(client, {
          entityType: 'organization',
          entityId: organizationId,
          organizationId,
          actorUserId,
          eventType: 'NGO_CAPABILITIES_UPDATED',
          payload: { capacityCount: input.capacities.length },
        });

        await client.query('COMMIT');
        return this.getMyCapabilities(organizationId);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
  };
}
