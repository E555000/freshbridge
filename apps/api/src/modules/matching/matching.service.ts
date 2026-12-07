import type { Pool, PoolClient } from 'pg';
import type { MatchCandidate, QuantityUnit, StorageType } from '@freshbridge/contracts';
import type { AuthenticatedContext } from '../../middleware/auth.js';
import { DomainError } from '../organizations/organizations.service.js';
import {
  evaluateMatchCandidate,
  type MatchingListingInput,
  type MatchingRecipientInput,
} from './matching.engine.js';

interface ListingDbRow {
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
}

interface NgoDbRow {
  organization_id: string;
  organization_name: string;
  org_type: 'BUSINESS' | 'NGO';
  org_status: string;
  verification_status: string;
  service_area_id: string;
  supports_ambient: boolean | null;
  supports_chilled: boolean | null;
  supports_frozen: boolean | null;
  pickup_window_start: Date | null;
  pickup_window_end: Date | null;
}

function mapListingRow(row: ListingDbRow): MatchingListingInput {
  return {
    id: row.id,
    title: row.title,
    donorOrgId: row.donor_org_id,
    donorOrgName: row.donor_org_name,
    categoryId: row.category_id,
    categoryCode: row.category_code,
    categoryName: row.category_name,
    categoryIsPermitted: row.category_is_permitted,
    serviceAreaId: row.service_area_id,
    serviceAreaCode: row.service_area_code,
    serviceAreaName: row.service_area_name,
    storageType: row.storage_type,
    unit: row.unit,
    availableQuantity: Number(row.available_quantity),
    pickupWindowStart: new Date(row.pickup_window_start),
    pickupWindowEnd: new Date(row.pickup_window_end),
    expiresAt: new Date(row.expires_at),
    status: row.status,
  };
}

async function persistRecommendations(
  client: PoolClient,
  candidates: MatchCandidate[],
): Promise<void> {
  for (const c of candidates) {
    const recRes = await client.query<{ id: string }>(
      `INSERT INTO match_recommendations (
         listing_id, recipient_org_id, scoring_version, is_eligible, exclusion_reason, total_score, computed_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (listing_id, recipient_org_id)
       DO UPDATE SET
         scoring_version = EXCLUDED.scoring_version,
         is_eligible = EXCLUDED.is_eligible,
         exclusion_reason = EXCLUDED.exclusion_reason,
         total_score = EXCLUDED.total_score,
         computed_at = EXCLUDED.computed_at
       RETURNING id`,
      [
        c.listingId,
        c.recipientOrgId,
        c.scoringVersion,
        c.isEligible,
        c.exclusionReasons.length > 0 ? c.exclusionReasons.join(', ') : null,
        c.totalScore,
        c.computedAt,
      ],
    );

    const recId = recRes.rows[0]?.id;
    if (!recId) continue;

    await client.query(`DELETE FROM match_factors WHERE recommendation_id = $1`, [recId]);
    for (const f of c.factors) {
      await client.query(
        `INSERT INTO match_factors (recommendation_id, factor_name, weight, raw_score, weighted_score)
         VALUES ($1, $2, $3, $4, $5)`,
        [recId, f.factorName, f.weight, f.rawScore, f.weightedScore],
      );
    }
  }
}

async function loadRecipientContext(
  client: PoolClient,
  ngoRows: NgoDbRow[],
): Promise<{
  adjacencies: Set<string>;
  capacitiesByOrgCatUnit: Map<string, { unit: QuantityUnit; maxCapacity: number }>;
  reliabilityByOrg: Map<string, { completed: number; failed: number }>;
}> {
  const adjRes = await client.query<{ area_id: string; adjacent_area_id: string }>(
    `SELECT area_id, adjacent_area_id FROM service_area_adjacencies`,
  );
  const adjacencies = new Set(adjRes.rows.map((r) => `${r.area_id}:${r.adjacent_area_id}`));

  const orgIds = ngoRows.map((r) => r.organization_id);
  const capRes = await client.query<{
    organization_id: string;
    category_id: string;
    unit: QuantityUnit;
    max_capacity: string | number;
  }>(
    `SELECT organization_id, category_id, unit, max_capacity
     FROM category_capacity
     WHERE organization_id = ANY($1::uuid[])`,
    [orgIds],
  );
  const capacitiesByOrgCatUnit = new Map<string, { unit: QuantityUnit; maxCapacity: number }>();
  for (const r of capRes.rows) {
    capacitiesByOrgCatUnit.set(`${r.organization_id}:${r.category_id}:${r.unit}`, {
      unit: r.unit,
      maxCapacity: Number(r.max_capacity),
    });
  }

  const relRes = await client.query<{
    recipient_org_id: string;
    completed_count: string | number;
    failed_count: string | number;
  }>(
    `SELECT r.recipient_org_id,
            COUNT(*) FILTER (WHERE r.status = 'COMPLETED') AS completed_count,
            COUNT(*) FILTER (
              WHERE r.status = 'DISPUTED'
                AND rc.received_quantity < hc.handover_quantity
            ) AS failed_count
     FROM reservations r
     LEFT JOIN receipt_confirmations rc ON rc.reservation_id = r.id
     LEFT JOIN handover_confirmations hc ON hc.reservation_id = r.id
     WHERE r.recipient_org_id = ANY($1::uuid[])
     GROUP BY r.recipient_org_id`,
    [orgIds],
  );
  const reliabilityByOrg = new Map<string, { completed: number; failed: number }>();
  for (const r of relRes.rows) {
    reliabilityByOrg.set(r.recipient_org_id, {
      completed: Number(r.completed_count),
      failed: Number(r.failed_count),
    });
  }

  return { adjacencies, capacitiesByOrgCatUnit, reliabilityByOrg };
}

function buildRecipientInput(
  ngo: NgoDbRow,
  listing: MatchingListingInput,
  ctx: {
    adjacencies: Set<string>;
    capacitiesByOrgCatUnit: Map<string, { unit: QuantityUnit; maxCapacity: number }>;
    reliabilityByOrg: Map<string, { completed: number; failed: number }>;
  },
): MatchingRecipientInput {
  const rel = ctx.reliabilityByOrg.get(ngo.organization_id) ?? { completed: 0, failed: 0 };
  const cap =
    ctx.capacitiesByOrgCatUnit.get(`${ngo.organization_id}:${listing.categoryId}:${listing.unit}`) ??
    null;

  return {
    organizationId: ngo.organization_id,
    organizationName: ngo.organization_name,
    orgType: ngo.org_type,
    orgStatus: ngo.org_status,
    verificationStatus: ngo.verification_status,
    serviceAreaId: ngo.service_area_id,
    isAdjacentArea: ctx.adjacencies.has(`${listing.serviceAreaId}:${ngo.service_area_id}`),
    supportsAmbient: Boolean(ngo.supports_ambient),
    supportsChilled: Boolean(ngo.supports_chilled),
    supportsFrozen: Boolean(ngo.supports_frozen),
    pickupWindowStart: ngo.pickup_window_start ? new Date(ngo.pickup_window_start) : new Date(0),
    pickupWindowEnd: ngo.pickup_window_end ? new Date(ngo.pickup_window_end) : new Date(0),
    matchingCapacity: cap,
    completedReservations: rel.completed,
    failedPostApprovalReservations: rel.failed,
  };
}

export function createMatchingService(pool: Pool) {
  return {
    async getMatchesForNgo(auth: AuthenticatedContext): Promise<{
      matches: MatchCandidate[];
      excludedCount: number;
    }> {
      const org = auth.activeOrganization;
      if (!org) {
        throw new DomainError(403, 'NO_ACTIVE_ORGANIZATION', 'Active organization membership is required');
      }
      if (org.orgType !== 'NGO') {
        throw new DomainError(403, 'NGO_ORG_REQUIRED', 'Only NGO organizations can request NGO match recommendations');
      }
      if (org.verificationStatus !== 'VERIFIED' || org.status !== 'ACTIVE') {
        throw new DomainError(403, 'NGO_NOT_VERIFIED', 'Verified active NGO status is required');
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const ngoRes = await client.query<NgoDbRow>(
          `SELECT o.id AS organization_id, o.name AS organization_name, o.org_type,
                  o.status AS org_status, o.verification_status, o.service_area_id,
                  rc.supports_ambient, rc.supports_chilled, rc.supports_frozen,
                  rc.pickup_window_start, rc.pickup_window_end
           FROM organizations o
           LEFT JOIN recipient_capabilities rc ON rc.organization_id = o.id
           WHERE o.id = $1
           LIMIT 1`,
          [org.id],
        );
        const ngoRow = ngoRes.rows[0];
        if (!ngoRow) {
          throw new DomainError(404, 'ORG_NOT_FOUND', 'Organization not found');
        }

        const listingsRes = await client.query<ListingDbRow>(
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
           WHERE l.status = 'PUBLISHED' AND l.available_quantity > 0 AND l.expires_at > NOW()`,
        );

        const ctx = await loadRecipientContext(client, [ngoRow]);
        const now = new Date();
        const evaluations = listingsRes.rows.map((row) => {
          const listing = mapListingRow(row);
          const recipient = buildRecipientInput(ngoRow, listing, ctx);
          return evaluateMatchCandidate(listing, recipient, now);
        });

        await persistRecommendations(client, evaluations);
        await client.query('COMMIT');

        const eligible = evaluations
          .filter((e) => e.isEligible)
          .sort((a, b) => b.totalScore - a.totalScore || a.listingId.localeCompare(b.listingId));

        return {
          matches: eligible,
          excludedCount: evaluations.length - eligible.length,
        };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async getMatchesForListing(
      auth: AuthenticatedContext,
      listingId: string,
    ): Promise<{
      matches: MatchCandidate[];
      excluded: MatchCandidate[];
    }> {
      const org = auth.activeOrganization;
      if (!org) {
        throw new DomainError(403, 'NO_ACTIVE_ORGANIZATION', 'Active organization membership is required');
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');

        const listingRes = await client.query<ListingDbRow>(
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
           LIMIT 1`,
          [listingId],
        );

        const listingRow = listingRes.rows[0];
        if (!listingRow) {
          throw new DomainError(404, 'LISTING_NOT_FOUND', 'Listing not found');
        }

        const isDonorOwner = listingRow.donor_org_id === org.id;
        if (!isDonorOwner && org.orgType !== 'NGO') {
          throw new DomainError(404, 'LISTING_NOT_FOUND', 'Listing not found');
        }
        if (!isDonorOwner && org.orgType === 'NGO') {
          if (org.verificationStatus !== 'VERIFIED' || org.status !== 'ACTIVE') {
            throw new DomainError(403, 'NGO_NOT_VERIFIED', 'Verified active NGO status is required');
          }
          if (listingRow.status !== 'PUBLISHED') {
            throw new DomainError(404, 'LISTING_NOT_FOUND', 'Listing not found');
          }
        }

        const ngoRes = await client.query<NgoDbRow>(
          `SELECT o.id AS organization_id, o.name AS organization_name, o.org_type,
                  o.status AS org_status, o.verification_status, o.service_area_id,
                  rc.supports_ambient, rc.supports_chilled, rc.supports_frozen,
                  rc.pickup_window_start, rc.pickup_window_end
           FROM organizations o
           LEFT JOIN recipient_capabilities rc ON rc.organization_id = o.id
           WHERE o.org_type = 'NGO' ${isDonorOwner ? '' : 'AND o.id = $1'}`,
          isDonorOwner ? [] : [org.id],
        );

        const listing = mapListingRow(listingRow);
        const ctx = await loadRecipientContext(client, ngoRes.rows);
        const now = new Date();
        const evaluations = ngoRes.rows.map((ngo) =>
          evaluateMatchCandidate(listing, buildRecipientInput(ngo, listing, ctx), now),
        );

        await persistRecommendations(client, evaluations);
        await client.query('COMMIT');

        const matches = evaluations
          .filter((e) => e.isEligible)
          .sort(
            (a, b) => b.totalScore - a.totalScore || a.recipientOrgId.localeCompare(b.recipientOrgId),
          );
        const excluded = isDonorOwner ? evaluations.filter((e) => !e.isEligible) : [];

        return { matches, excluded };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
  };
}
