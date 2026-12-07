import type { Pool, PoolClient } from 'pg';
import {
  isValidQuantityForUnit,
  type CreateListing,
  type ListingDetail,
  type ListingMediaItem,
  type ListingStatus,
  type ListingSummary,
  type QuantityUnit,
  type StorageType,
  type UpdateListing,
} from '@freshbridge/contracts';
import type { AuthenticatedContext } from '../../middleware/auth.js';
import { recordAuditEvent } from '../audit/audit.service.js';
import { DomainError } from '../organizations/organizations.service.js';

interface ListingRow {
  id: string;
  donor_org_id: string;
  donor_org_name: string;
  category_id: string;
  category_code: string;
  category_name: string;
  service_area_id: string;
  service_area_code: string;
  service_area_name: string;
  title: string;
  description: string;
  storage_type: StorageType;
  unit: QuantityUnit;
  total_quantity: string | number;
  available_quantity: string | number;
  pickup_window_start: Date;
  pickup_window_end: Date;
  expires_at: Date;
  pickup_instructions_private: string;
  status: ListingStatus;
  created_at: Date;
  updated_at: Date;
}

function toSummary(row: ListingRow): ListingSummary {
  return {
    id: row.id,
    donorOrgId: row.donor_org_id,
    donorOrgName: row.donor_org_name,
    categoryId: row.category_id,
    categoryCode: row.category_code,
    categoryName: row.category_name,
    serviceAreaId: row.service_area_id,
    serviceAreaCode: row.service_area_code,
    serviceAreaName: row.service_area_name,
    title: row.title,
    description: row.description,
    storageType: row.storage_type,
    unit: row.unit,
    totalQuantity: Number(row.total_quantity),
    availableQuantity: Number(row.available_quantity),
    pickupWindowStart: row.pickup_window_start.toISOString(),
    pickupWindowEnd: row.pickup_window_end.toISOString(),
    expiresAt: row.expires_at.toISOString(),
    status: row.status,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

async function fetchListingRowById(client: Pool | PoolClient, listingId: string): Promise<ListingRow | null> {
  const res = await client.query<ListingRow>(
    `SELECT l.id, l.donor_org_id, o.name AS donor_org_name,
            l.category_id, fc.code AS category_code, fc.name AS category_name,
            l.service_area_id, sa.code AS service_area_code, sa.name AS service_area_name,
            l.title, l.description, l.storage_type, l.unit,
            l.total_quantity, l.available_quantity,
            l.pickup_window_start, l.pickup_window_end, l.expires_at,
            l.pickup_instructions_private, l.status, l.created_at, l.updated_at
     FROM listings l
     JOIN organizations o ON o.id = l.donor_org_id
     JOIN food_categories fc ON fc.id = l.category_id
     JOIN service_areas sa ON sa.id = l.service_area_id
     WHERE l.id = $1
     LIMIT 1`,
    [listingId],
  );
  return res.rows[0] ?? null;
}

async function fetchListingMedia(client: Pool | PoolClient, listingId: string): Promise<ListingMediaItem[]> {
  const res = await client.query<{
    id: string;
    media_object_id: string;
    mime_type: string;
    size_bytes: number;
    display_order: number;
  }>(
    `SELECT lm.id, lm.media_object_id, mo.mime_type, mo.size_bytes, lm.display_order
     FROM listing_media lm
     JOIN media_objects mo ON mo.id = lm.media_object_id
     WHERE lm.listing_id = $1
     ORDER BY lm.display_order ASC`,
    [listingId],
  );
  return res.rows.map((r) => ({
    id: r.id,
    mediaObjectId: r.media_object_id,
    mimeType: r.mime_type,
    sizeBytes: r.size_bytes,
    displayOrder: r.display_order,
  }));
}

export interface SearchListingsFilters {
  categoryId?: string;
  serviceAreaId?: string;
  unit?: QuantityUnit;
  storageType?: StorageType;
  status?: ListingStatus;
}

export function createListingsService(pool: Pool) {
  return {
    async listListings(
      auth: AuthenticatedContext,
      filters: SearchListingsFilters,
    ): Promise<ListingSummary[]> {
      const org = auth.activeOrganization;
      if (!org) {
        throw new DomainError(403, 'NO_ACTIVE_ORGANIZATION', 'Active organization membership is required');
      }

      const conditions: string[] = [];
      const params: unknown[] = [];

      if (org.orgType === 'NGO') {
        if (org.verificationStatus !== 'VERIFIED' || org.status !== 'ACTIVE') {
          throw new DomainError(403, 'NGO_NOT_VERIFIED', 'Verified NGO status is required to browse listings');
        }
        conditions.push(`l.status = 'PUBLISHED'`, `l.available_quantity > 0`, `l.expires_at > NOW()`);
      } else {
        // BUSINESS sees its own listings across statuses
        params.push(org.id);
        conditions.push(`l.donor_org_id = $${params.length}`);
        if (filters.status) {
          params.push(filters.status);
          conditions.push(`l.status = $${params.length}`);
        }
      }

      if (filters.categoryId) {
        params.push(filters.categoryId);
        conditions.push(`l.category_id = $${params.length}`);
      }
      if (filters.serviceAreaId) {
        params.push(filters.serviceAreaId);
        conditions.push(`l.service_area_id = $${params.length}`);
      }
      if (filters.unit) {
        params.push(filters.unit);
        conditions.push(`l.unit = $${params.length}`);
      }
      if (filters.storageType) {
        params.push(filters.storageType);
        conditions.push(`l.storage_type = $${params.length}`);
      }

      const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const res = await pool.query<ListingRow>(
        `SELECT l.id, l.donor_org_id, o.name AS donor_org_name,
                l.category_id, fc.code AS category_code, fc.name AS category_name,
                l.service_area_id, sa.code AS service_area_code, sa.name AS service_area_name,
                l.title, l.description, l.storage_type, l.unit,
                l.total_quantity, l.available_quantity,
                l.pickup_window_start, l.pickup_window_end, l.expires_at,
                l.pickup_instructions_private, l.status, l.created_at, l.updated_at
         FROM listings l
         JOIN organizations o ON o.id = l.donor_org_id
         JOIN food_categories fc ON fc.id = l.category_id
         JOIN service_areas sa ON sa.id = l.service_area_id
         ${whereSql}
         ORDER BY l.created_at DESC
         LIMIT 100`,
        params,
      );

      // Search/list never discloses pickupInstructionsPrivate
      return res.rows.map(toSummary);
    },

    async getListingById(auth: AuthenticatedContext, listingId: string): Promise<ListingDetail> {
      const org = auth.activeOrganization;
      if (!org) {
        throw new DomainError(403, 'NO_ACTIVE_ORGANIZATION', 'Active organization membership is required');
      }

      const row = await fetchListingRowById(pool, listingId);
      if (!row) {
        throw new DomainError(404, 'LISTING_NOT_FOUND', 'Listing not found');
      }

      const isOwner = row.donor_org_id === org.id;
      if (!isOwner) {
        if (org.orgType === 'NGO' && (org.verificationStatus !== 'VERIFIED' || org.status !== 'ACTIVE')) {
          throw new DomainError(403, 'NGO_NOT_VERIFIED', 'Verified NGO status is required');
        }
        if (row.status !== 'PUBLISHED' || row.expires_at <= new Date()) {
          // Never disclose another organization's DRAFT/CANCELLED listing, and do not
          // expose a listing merely because the 60-second expiry sweep has not run yet.
          throw new DomainError(404, 'LISTING_NOT_FOUND', 'Listing not found');
        }
      }

      const media = await fetchListingMedia(pool, listingId);
      const summary = toSummary(row);

      return {
        ...summary,
        ...(isOwner ? { pickupInstructionsPrivate: row.pickup_instructions_private } : {}),
        media,
      };
    },

    async createListing(auth: AuthenticatedContext, input: CreateListing): Promise<ListingDetail> {
      const org = auth.activeOrganization;
      if (!org) {
        throw new DomainError(403, 'NO_ACTIVE_ORGANIZATION', 'Active organization membership is required');
      }
      if (org.orgType !== 'BUSINESS') {
        throw new DomainError(403, 'DONOR_ORG_REQUIRED', 'Only Business organizations can create listings');
      }
      if (org.role !== 'OWNER' && org.role !== 'OPERATOR') {
        throw new DomainError(403, 'FORBIDDEN', 'Only OWNER or OPERATOR may create listings');
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const catRes = await client.query<{
          id: string;
          storage_requirement: StorageType;
          is_permitted: boolean;
        }>(
          `SELECT id, storage_requirement, is_permitted
           FROM food_categories WHERE id = $1 LIMIT 1`,
          [input.categoryId],
        );
        const cat = catRes.rows[0];
        if (!cat) {
          throw new DomainError(400, 'INVALID_CATEGORY', 'Food category does not exist');
        }
        if (!cat.is_permitted) {
          throw new DomainError(422, 'CATEGORY_NOT_PERMITTED', 'Food category is excluded by food policy');
        }
        if (input.storageType !== cat.storage_requirement) {
          throw new DomainError(
            422,
            'STORAGE_MISMATCH',
            `Category requires ${cat.storage_requirement} storage`,
          );
        }

        let serviceAreaId = input.serviceAreaId;
        if (serviceAreaId) {
          const areaRes = await client.query<{ id: string }>(
            `SELECT id FROM service_areas WHERE id = $1 LIMIT 1`,
            [serviceAreaId],
          );
          if (!areaRes.rows[0]) {
            throw new DomainError(400, 'INVALID_SERVICE_AREA', 'Service area does not exist');
          }
        } else {
          const orgRes = await client.query<{ service_area_id: string }>(
            `SELECT service_area_id FROM organizations WHERE id = $1 LIMIT 1`,
            [org.id],
          );
          serviceAreaId = orgRes.rows[0]!.service_area_id;
        }

        const insertRes = await client.query<{ id: string }>(
          `INSERT INTO listings (
             donor_org_id, created_by_user_id, category_id, service_area_id,
             title, description, storage_type, unit, total_quantity, available_quantity,
             pickup_window_start, pickup_window_end, expires_at,
             pickup_instructions_private, status
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, $10, $11, $12, $13, 'DRAFT')
           RETURNING id`,
          [
            org.id,
            auth.user.id,
            input.categoryId,
            serviceAreaId,
            input.title,
            input.description,
            input.storageType,
            input.unit,
            input.totalQuantity,
            input.pickupWindowStart,
            input.pickupWindowEnd,
            input.expiresAt,
            input.pickupInstructionsPrivate,
          ],
        );
        const listingId = insertRes.rows[0]!.id;

        await recordAuditEvent(client, {
          entityType: 'listing',
          entityId: listingId,
          organizationId: org.id,
          actorUserId: auth.user.id,
          eventType: 'LISTING_CREATED',
          payload: { unit: input.unit, totalQuantity: input.totalQuantity },
        });

        const detailRow = await fetchListingRowById(client, listingId);
        await client.query('COMMIT');

        return {
          ...toSummary(detailRow!),
          pickupInstructionsPrivate: detailRow!.pickup_instructions_private,
          media: [],
        };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async updateListing(
      auth: AuthenticatedContext,
      listingId: string,
      input: UpdateListing,
    ): Promise<ListingDetail> {
      const org = auth.activeOrganization;
      if (!org) {
        throw new DomainError(403, 'NO_ACTIVE_ORGANIZATION', 'Active organization membership is required');
      }
      if (org.orgType !== 'BUSINESS') {
        throw new DomainError(403, 'DONOR_ORG_REQUIRED', 'Only Business organizations can edit listings');
      }
      if (org.role !== 'OWNER' && org.role !== 'OPERATOR') {
        throw new DomainError(403, 'FORBIDDEN', 'Only OWNER or OPERATOR may edit listings');
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const existingRes = await client.query<{
          id: string;
          donor_org_id: string;
          category_id: string;
          service_area_id: string;
          title: string;
          description: string;
          storage_type: StorageType;
          unit: QuantityUnit;
          total_quantity: string | number;
          pickup_window_start: Date;
          pickup_window_end: Date;
          expires_at: Date;
          pickup_instructions_private: string;
          status: ListingStatus;
        }>(
          `SELECT id, donor_org_id, category_id, service_area_id, title, description,
                  storage_type, unit, total_quantity, pickup_window_start, pickup_window_end,
                  expires_at, pickup_instructions_private, status
           FROM listings
           WHERE id = $1
           FOR UPDATE`,
          [listingId],
        );

        const existing = existingRes.rows[0];
        if (!existing || existing.donor_org_id !== org.id) {
          // Return 404 to prevent cross-organization disclosure (FB-10)
          throw new DomainError(404, 'LISTING_NOT_FOUND', 'Listing not found');
        }
        if (existing.status !== 'DRAFT') {
          throw new DomainError(409, 'LISTING_NOT_EDITABLE', 'Only DRAFT listings can be edited');
        }

        const nextUnit = input.unit ?? existing.unit;
        const nextQty = input.totalQuantity ?? Number(existing.total_quantity);
        if (!isValidQuantityForUnit(nextQty, nextUnit)) {
          throw new DomainError(
            400,
            'INVALID_QUANTITY_UNIT',
            nextUnit === 'UNIT'
              ? 'UNIT quantity must be a positive integer'
              : 'KG quantity must be positive with at most 3 decimal places',
          );
        }

        const nextStart = input.pickupWindowStart
          ? new Date(input.pickupWindowStart)
          : existing.pickup_window_start;
        const nextEnd = input.pickupWindowEnd
          ? new Date(input.pickupWindowEnd)
          : existing.pickup_window_end;
        const nextExpires = input.expiresAt ? new Date(input.expiresAt) : existing.expires_at;

        if (nextEnd <= nextStart) {
          throw new DomainError(400, 'INVALID_WINDOW', 'pickupWindowEnd must be after pickupWindowStart');
        }
        if (nextExpires <= nextStart) {
          throw new DomainError(400, 'INVALID_EXPIRY', 'expiresAt must be after pickupWindowStart');
        }

        const nextCategoryId = input.categoryId ?? existing.category_id;
        const nextStorageType = input.storageType ?? existing.storage_type;

        if (input.serviceAreaId) {
          const areaCheck = await client.query<{ id: string }>(
            `SELECT id FROM service_areas WHERE id = $1 LIMIT 1`,
            [input.serviceAreaId],
          );
          if (!areaCheck.rows[0]) {
            throw new DomainError(400, 'INVALID_SERVICE_AREA', 'Service area does not exist');
          }
        }

        const catRes = await client.query<{
          id: string;
          storage_requirement: StorageType;
          is_permitted: boolean;
        }>(
          `SELECT id, storage_requirement, is_permitted FROM food_categories WHERE id = $1 LIMIT 1`,
          [nextCategoryId],
        );
        const cat = catRes.rows[0];
        if (!cat) {
          throw new DomainError(400, 'INVALID_CATEGORY', 'Food category does not exist');
        }
        if (!cat.is_permitted) {
          throw new DomainError(422, 'CATEGORY_NOT_PERMITTED', 'Food category is excluded by food policy');
        }
        if (nextStorageType !== cat.storage_requirement) {
          throw new DomainError(422, 'STORAGE_MISMATCH', `Category requires ${cat.storage_requirement} storage`);
        }

        await client.query(
          `UPDATE listings
           SET category_id = $2,
               service_area_id = COALESCE($3, service_area_id),
               title = COALESCE($4, title),
               description = COALESCE($5, description),
               storage_type = $6,
               unit = $7,
               total_quantity = $8,
               available_quantity = $8,
               pickup_window_start = $9,
               pickup_window_end = $10,
               expires_at = $11,
               pickup_instructions_private = COALESCE($12, pickup_instructions_private),
               updated_at = NOW()
           WHERE id = $1`,
          [
            listingId,
            nextCategoryId,
            input.serviceAreaId ?? null,
            input.title ?? null,
            input.description ?? null,
            nextStorageType,
            nextUnit,
            nextQty,
            nextStart.toISOString(),
            nextEnd.toISOString(),
            nextExpires.toISOString(),
            input.pickupInstructionsPrivate ?? null,
          ],
        );

        await recordAuditEvent(client, {
          entityType: 'listing',
          entityId: listingId,
          organizationId: org.id,
          actorUserId: auth.user.id,
          eventType: 'LISTING_UPDATED',
        });

        const detailRow = await fetchListingRowById(client, listingId);
        const media = await fetchListingMedia(client, listingId);
        await client.query('COMMIT');

        return {
          ...toSummary(detailRow!),
          pickupInstructionsPrivate: detailRow!.pickup_instructions_private,
          media,
        };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async publishListing(auth: AuthenticatedContext, listingId: string): Promise<ListingDetail> {
      const org = auth.activeOrganization;
      if (!org) {
        throw new DomainError(403, 'NO_ACTIVE_ORGANIZATION', 'Active organization membership is required');
      }
      if (org.orgType !== 'BUSINESS') {
        throw new DomainError(403, 'DONOR_ORG_REQUIRED', 'Only Business organizations can publish listings');
      }
      if (org.role !== 'OWNER' && org.role !== 'OPERATOR') {
        throw new DomainError(403, 'FORBIDDEN', 'Only OWNER or OPERATOR may publish listings');
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        // Re-check authoritative organization verification state in DB
        const orgRes = await client.query<{
          status: string;
          verification_status: string;
        }>(`SELECT status, verification_status FROM organizations WHERE id = $1 LIMIT 1`, [org.id]);
        const orgDb = orgRes.rows[0];
        if (!orgDb || orgDb.status !== 'ACTIVE' || orgDb.verification_status !== 'VERIFIED') {
          throw new DomainError(
            403,
            'ORG_NOT_VERIFIED',
            'Unverified Business cannot publish listings (FB-01)',
          );
        }

        const listingRes = await client.query<{
          id: string;
          donor_org_id: string;
          category_id: string;
          storage_type: StorageType;
          status: ListingStatus;
          expires_at: Date;
        }>(
          `SELECT id, donor_org_id, category_id, storage_type, status, expires_at
           FROM listings
           WHERE id = $1
           FOR UPDATE`,
          [listingId],
        );

        const listing = listingRes.rows[0];
        if (!listing || listing.donor_org_id !== org.id) {
          throw new DomainError(404, 'LISTING_NOT_FOUND', 'Listing not found');
        }

        if (listing.status !== 'DRAFT') {
          throw new DomainError(409, 'INVALID_STATE_TRANSITION', 'Only DRAFT listings can be published');
        }

        const catRes = await client.query<{
          is_permitted: boolean;
          storage_requirement: StorageType;
        }>(
          `SELECT is_permitted, storage_requirement FROM food_categories WHERE id = $1 LIMIT 1`,
          [listing.category_id],
        );
        const cat = catRes.rows[0];
        if (!cat || !cat.is_permitted) {
          throw new DomainError(
            422,
            'CATEGORY_NOT_PERMITTED',
            'Excluded food category cannot be published (FB-02)',
          );
        }
        if (listing.storage_type !== cat.storage_requirement) {
          throw new DomainError(422, 'STORAGE_MISMATCH', 'Storage type does not match category policy');
        }

        if (listing.expires_at <= new Date()) {
          throw new DomainError(422, 'LISTING_EXPIRED', 'Cannot publish an expired listing');
        }

        await client.query(
          `UPDATE listings SET status = 'PUBLISHED', updated_at = NOW() WHERE id = $1`,
          [listingId],
        );

        await recordAuditEvent(client, {
          entityType: 'listing',
          entityId: listingId,
          organizationId: org.id,
          actorUserId: auth.user.id,
          eventType: 'LISTING_PUBLISHED',
        });

        const detailRow = await fetchListingRowById(client, listingId);
        const media = await fetchListingMedia(client, listingId);
        await client.query('COMMIT');

        return {
          ...toSummary(detailRow!),
          pickupInstructionsPrivate: detailRow!.pickup_instructions_private,
          media,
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
