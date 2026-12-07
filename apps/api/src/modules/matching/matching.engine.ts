import type {
  MatchCandidate,
  MatchFactor,
  QuantityUnit,
  StorageType,
} from '@freshbridge/contracts';

export const SCORING_VERSION = 'v2.0';

export interface MatchingListingInput {
  id: string;
  title: string;
  donorOrgId: string;
  donorOrgName: string;
  categoryId: string;
  categoryCode: string;
  categoryName: string;
  categoryIsPermitted: boolean;
  serviceAreaId: string;
  serviceAreaCode: string;
  serviceAreaName: string;
  storageType: StorageType;
  unit: QuantityUnit;
  availableQuantity: number;
  pickupWindowStart: Date;
  pickupWindowEnd: Date;
  expiresAt: Date;
  status: string;
}

export interface MatchingRecipientInput {
  organizationId: string;
  organizationName: string;
  orgType: 'BUSINESS' | 'NGO';
  orgStatus: string;
  verificationStatus: string;
  serviceAreaId: string;
  isAdjacentArea: boolean;
  supportsAmbient: boolean;
  supportsChilled: boolean;
  supportsFrozen: boolean;
  pickupWindowStart: Date;
  pickupWindowEnd: Date;
  matchingCapacity: {
    unit: QuantityUnit;
    maxCapacity: number;
  } | null;
  completedReservations: number;
  failedPostApprovalReservations: number;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function supportsStorage(recipient: MatchingRecipientInput, storageType: StorageType): boolean {
  if (storageType === 'AMBIENT') return recipient.supportsAmbient;
  if (storageType === 'CHILLED') return recipient.supportsChilled;
  return recipient.supportsFrozen;
}

export function evaluateMatchCandidate(
  listing: MatchingListingInput,
  recipient: MatchingRecipientInput,
  now: Date = new Date(),
): MatchCandidate {
  const exclusionReasons: string[] = [];

  // Hard Gate 1: Recipient organization must be active and verified NGO
  if (
    recipient.orgType !== 'NGO' ||
    recipient.orgStatus !== 'ACTIVE' ||
    recipient.verificationStatus !== 'VERIFIED'
  ) {
    exclusionReasons.push('RECIPIENT_NOT_VERIFIED_ACTIVE');
  }

  // Hard Gate 2: Listing must be published, available, and not past expiry
  if (listing.status !== 'PUBLISHED' || listing.availableQuantity <= 0) {
    exclusionReasons.push('LISTING_UNAVAILABLE');
  }
  if (listing.expiresAt <= now) {
    exclusionReasons.push('LISTING_EXPIRED');
  }

  // Hard Gate 3: Food category must be permitted
  if (!listing.categoryIsPermitted) {
    exclusionReasons.push('CATEGORY_NOT_PERMITTED');
  }

  // Hard Gate 4: Storage / handling declaration compatibility
  if (!supportsStorage(recipient, listing.storageType)) {
    exclusionReasons.push('STORAGE_INCOMPATIBLE');
  }

  // Hard Gate 5: Service area must be same or explicitly adjacent
  const sameArea = listing.serviceAreaId === recipient.serviceAreaId;
  if (!sameArea && !recipient.isAdjacentArea) {
    exclusionReasons.push('SERVICE_AREA_NON_ADJACENT');
  }

  // Hard Gate 6: Category capacity & exact unit compatibility (no KG <-> UNIT conversion)
  if (!recipient.matchingCapacity) {
    exclusionReasons.push('MISSING_CATEGORY_UNIT_CAPACITY');
  } else if (recipient.matchingCapacity.unit !== listing.unit) {
    exclusionReasons.push('UNIT_MISMATCH');
  } else if (recipient.matchingCapacity.maxCapacity <= 0) {
    exclusionReasons.push('INSUFFICIENT_CAPACITY');
  }

  // Hard Gate 7: Pickup windows must have positive overlap
  const overlapStart = Math.max(
    listing.pickupWindowStart.getTime(),
    recipient.pickupWindowStart.getTime(),
  );
  const overlapEnd = Math.min(
    listing.pickupWindowEnd.getTime(),
    recipient.pickupWindowEnd.getTime(),
  );
  const overlapMs = Math.max(0, overlapEnd - overlapStart);
  const donorWindowMs = listing.pickupWindowEnd.getTime() - listing.pickupWindowStart.getTime();
  if (overlapMs <= 0 || donorWindowMs <= 0) {
    exclusionReasons.push('NO_PICKUP_WINDOW_OVERLAP');
  }

  if (exclusionReasons.length > 0) {
    return {
      listingId: listing.id,
      listingTitle: listing.title,
      donorOrgId: listing.donorOrgId,
      donorOrgName: listing.donorOrgName,
      recipientOrgId: recipient.organizationId,
      recipientOrgName: recipient.organizationName,
      categoryId: listing.categoryId,
      categoryCode: listing.categoryCode,
      categoryName: listing.categoryName,
      serviceAreaId: listing.serviceAreaId,
      serviceAreaCode: listing.serviceAreaCode,
      serviceAreaName: listing.serviceAreaName,
      unit: listing.unit,
      availableQuantity: listing.availableQuantity,
      recipientMaxCapacity: recipient.matchingCapacity?.maxCapacity ?? null,
      scoringVersion: SCORING_VERSION,
      isEligible: false,
      exclusionReasons,
      totalScore: 0,
      factors: [],
      computedAt: now.toISOString(),
    };
  }

  // Canonical 5-factor scoring (ADR-002 / Baseline v2.0)
  const proximityRaw = sameArea ? 100 : 70;
  const pickupFitRaw = round2(clamp((overlapMs / donorWindowMs) * 100, 0, 100));

  const maxCap = recipient.matchingCapacity!.maxCapacity;
  const qtyFitRaw = round2(
    (Math.min(listing.availableQuantity, maxCap) / Math.max(listing.availableQuantity, maxCap)) *
      100,
  );

  const hoursRemaining = Math.max(0, (listing.expiresAt.getTime() - now.getTime()) / 3_600_000);
  const urgencyRaw = round2(clamp((1 - Math.min(hoursRemaining, 48) / 48) * 100, 0, 100));

  const resolvedCount =
    recipient.completedReservations + recipient.failedPostApprovalReservations;
  const reliabilityRaw =
    resolvedCount < 3
      ? 50
      : round2((recipient.completedReservations / resolvedCount) * 100);

  const factors: MatchFactor[] = [
    {
      factorName: 'service_area_proximity',
      weight: 30,
      rawScore: proximityRaw,
      weightedScore: round2((30 * proximityRaw) / 100),
    },
    {
      factorName: 'pickup_time_fit',
      weight: 25,
      rawScore: pickupFitRaw,
      weightedScore: round2((25 * pickupFitRaw) / 100),
    },
    {
      factorName: 'food_quantity_fit',
      weight: 25,
      rawScore: qtyFitRaw,
      weightedScore: round2((25 * qtyFitRaw) / 100),
    },
    {
      factorName: 'urgency',
      weight: 10,
      rawScore: urgencyRaw,
      weightedScore: round2((10 * urgencyRaw) / 100),
    },
    {
      factorName: 'operational_reliability',
      weight: 10,
      rawScore: reliabilityRaw,
      weightedScore: round2((10 * reliabilityRaw) / 100),
    },
  ];

  const totalScore = round2(factors.reduce((sum, f) => sum + f.weightedScore, 0));

  return {
    listingId: listing.id,
    listingTitle: listing.title,
    donorOrgId: listing.donorOrgId,
    donorOrgName: listing.donorOrgName,
    recipientOrgId: recipient.organizationId,
    recipientOrgName: recipient.organizationName,
    categoryId: listing.categoryId,
    categoryCode: listing.categoryCode,
    categoryName: listing.categoryName,
    serviceAreaId: listing.serviceAreaId,
    serviceAreaCode: listing.serviceAreaCode,
    serviceAreaName: listing.serviceAreaName,
    unit: listing.unit,
    availableQuantity: listing.availableQuantity,
    recipientMaxCapacity: maxCap,
    scoringVersion: SCORING_VERSION,
    isEligible: true,
    exclusionReasons: [],
    totalScore,
    factors,
    computedAt: now.toISOString(),
  };
}
