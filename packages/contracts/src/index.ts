import { z } from 'zod';

export const QuantityUnitSchema = z.enum(['KG', 'UNIT']);
export type QuantityUnit = z.infer<typeof QuantityUnitSchema>;

export const StorageTypeSchema = z.enum(['AMBIENT', 'CHILLED', 'FROZEN']);
export type StorageType = z.infer<typeof StorageTypeSchema>;

export const VerificationStatusSchema = z.enum([
  'UNVERIFIED',
  'PENDING_REVIEW',
  'VERIFIED',
  'REJECTED',
]);
export type VerificationStatus = z.infer<typeof VerificationStatusSchema>;

export const ListingStatusSchema = z.enum([
  'DRAFT',
  'PUBLISHED',
  'FULLY_ALLOCATED',
  'EXPIRED',
  'CANCELLED',
]);
export type ListingStatus = z.infer<typeof ListingStatusSchema>;

export const HealthResponseSchema = z.object({
  status: z.enum(['ok', 'degraded', 'unavailable']),
  service: z.string(),
  timestamp: z.string(),
  checks: z
    .object({
      database: z.enum(['up', 'down']),
    })
    .optional(),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const ErrorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    requestId: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ErrorEnvelope = z.infer<typeof ErrorEnvelopeSchema>;

export const LoginRequestSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const AuthUserSummarySchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  fullName: z.string(),
  isPlatformAdmin: z.boolean(),
});
export type AuthUserSummary = z.infer<typeof AuthUserSummarySchema>;

export const AuthOrgSummarySchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  orgType: z.enum(['BUSINESS', 'NGO']),
  status: z.enum(['PENDING', 'ACTIVE', 'SUSPENDED']),
  verificationStatus: VerificationStatusSchema,
  role: z.enum(['OWNER', 'OPERATOR', 'VIEWER']),
});
export type AuthOrgSummary = z.infer<typeof AuthOrgSummarySchema>;

export const AuthTokenResponseSchema = z.object({
  accessToken: z.string(),
  tokenType: z.literal('Bearer'),
  expiresIn: z.number().int().positive(),
  csrfToken: z.string(),
  user: AuthUserSummarySchema,
  activeOrganization: AuthOrgSummarySchema.nullable(),
});
export type AuthTokenResponse = z.infer<typeof AuthTokenResponseSchema>;

export const MeResponseSchema = z.object({
  user: AuthUserSummarySchema,
  activeOrganization: AuthOrgSummarySchema.nullable(),
  sessionId: z.string().uuid(),
});
export type MeResponse = z.infer<typeof MeResponseSchema>;

export const ServiceAreaSchema = z.object({
  id: z.string().uuid(),
  code: z.string(),
  name: z.string(),
});
export type ServiceArea = z.infer<typeof ServiceAreaSchema>;

export const FoodCategorySchema = z.object({
  id: z.string().uuid(),
  code: z.string(),
  name: z.string(),
  storageRequirement: StorageTypeSchema,
  isPermitted: z.boolean(),
});
export type FoodCategory = z.infer<typeof FoodCategorySchema>;

export const OrganizationProfileSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  orgType: z.enum(['BUSINESS', 'NGO']),
  status: z.enum(['PENDING', 'ACTIVE', 'SUSPENDED']),
  verificationStatus: VerificationStatusSchema,
  serviceAreaId: z.string().uuid(),
  serviceAreaCode: z.string(),
  serviceAreaName: z.string(),
  role: z.enum(['OWNER', 'OPERATOR', 'VIEWER']),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type OrganizationProfile = z.infer<typeof OrganizationProfileSchema>;

export const UpdateOrganizationProfileSchema = z
  .object({
    name: z.string().trim().min(2).max(255).optional(),
    serviceAreaId: z.string().uuid().optional(),
  })
  .refine((v) => v.name !== undefined || v.serviceAreaId !== undefined, {
    message: 'At least one field must be provided',
  });
export type UpdateOrganizationProfile = z.infer<typeof UpdateOrganizationProfileSchema>;

export const SubmitVerificationSchema = z.object({
  evidenceSummary: z.string().trim().min(10).max(2000),
});
export type SubmitVerification = z.infer<typeof SubmitVerificationSchema>;

export const AdminReviewVerificationSchema = z.object({
  decision: z.enum(['VERIFIED', 'REJECTED']),
  notes: z.string().trim().max(1000).optional(),
});
export type AdminReviewVerification = z.infer<typeof AdminReviewVerificationSchema>;

export const VerificationRecordSchema = z.object({
  id: z.string().uuid(),
  organizationId: z.string().uuid(),
  status: z.enum(['PENDING_REVIEW', 'VERIFIED', 'REJECTED']),
  evidenceSummary: z.string(),
  notes: z.string().nullable(),
  reviewedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type VerificationRecord = z.infer<typeof VerificationRecordSchema>;

export function isValidQuantityForUnit(quantity: number, unit: QuantityUnit): boolean {
  if (!Number.isFinite(quantity) || quantity <= 0) return false;
  if (unit === 'UNIT') {
    return Number.isInteger(quantity);
  }
  // KG allows at most 3 decimal places
  return Math.round(quantity * 1000) / 1000 === quantity;
}

export const CreateListingSchema = z
  .object({
    categoryId: z.string().uuid(),
    serviceAreaId: z.string().uuid().optional(),
    title: z.string().trim().min(3).max(255),
    description: z.string().trim().max(2000).default(''),
    storageType: StorageTypeSchema,
    unit: QuantityUnitSchema,
    totalQuantity: z.number().positive(),
    pickupWindowStart: z.string().datetime(),
    pickupWindowEnd: z.string().datetime(),
    expiresAt: z.string().datetime(),
    pickupInstructionsPrivate: z.string().trim().max(1000).default(''),
  })
  .superRefine((data, ctx) => {
    if (!isValidQuantityForUnit(data.totalQuantity, data.unit)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['totalQuantity'],
        message:
          data.unit === 'UNIT'
            ? 'UNIT quantity must be a positive integer'
            : 'KG quantity must be positive with at most 3 decimal places',
      });
    }
    if (new Date(data.pickupWindowEnd) <= new Date(data.pickupWindowStart)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['pickupWindowEnd'],
        message: 'pickupWindowEnd must be after pickupWindowStart',
      });
    }
    if (new Date(data.expiresAt) <= new Date(data.pickupWindowStart)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['expiresAt'],
        message: 'expiresAt must be after pickupWindowStart',
      });
    }
  });
export type CreateListing = z.infer<typeof CreateListingSchema>;

export const UpdateListingSchema = z
  .object({
    categoryId: z.string().uuid().optional(),
    serviceAreaId: z.string().uuid().optional(),
    title: z.string().trim().min(3).max(255).optional(),
    description: z.string().trim().max(2000).optional(),
    storageType: StorageTypeSchema.optional(),
    unit: QuantityUnitSchema.optional(),
    totalQuantity: z.number().positive().optional(),
    pickupWindowStart: z.string().datetime().optional(),
    pickupWindowEnd: z.string().datetime().optional(),
    expiresAt: z.string().datetime().optional(),
    pickupInstructionsPrivate: z.string().trim().max(1000).optional(),
  });
export type UpdateListing = z.infer<typeof UpdateListingSchema>;

export const ListingMediaItemSchema = z.object({
  id: z.string().uuid(),
  mediaObjectId: z.string().uuid(),
  mimeType: z.string(),
  sizeBytes: z.number().int().positive(),
  displayOrder: z.number().int().nonnegative(),
});
export type ListingMediaItem = z.infer<typeof ListingMediaItemSchema>;

export const ListingSummarySchema = z.object({
  id: z.string().uuid(),
  donorOrgId: z.string().uuid(),
  donorOrgName: z.string(),
  categoryId: z.string().uuid(),
  categoryCode: z.string(),
  categoryName: z.string(),
  serviceAreaId: z.string().uuid(),
  serviceAreaCode: z.string(),
  serviceAreaName: z.string(),
  title: z.string(),
  description: z.string(),
  storageType: StorageTypeSchema,
  unit: QuantityUnitSchema,
  totalQuantity: z.number(),
  availableQuantity: z.number(),
  pickupWindowStart: z.string(),
  pickupWindowEnd: z.string(),
  expiresAt: z.string(),
  status: ListingStatusSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ListingSummary = z.infer<typeof ListingSummarySchema>;

export const ListingDetailSchema = ListingSummarySchema.extend({
  pickupInstructionsPrivate: z.string().optional(),
  media: z.array(ListingMediaItemSchema),
});
export type ListingDetail = z.infer<typeof ListingDetailSchema>;

export const CategoryCapacityItemSchema = z.object({
  categoryId: z.string().uuid(),
  categoryCode: z.string().optional(),
  categoryName: z.string().optional(),
  unit: QuantityUnitSchema,
  maxCapacity: z.number().positive(),
});
export type CategoryCapacityItem = z.infer<typeof CategoryCapacityItemSchema>;

export const RecipientCapabilitiesSchema = z.object({
  organizationId: z.string().uuid(),
  supportsAmbient: z.boolean(),
  supportsChilled: z.boolean(),
  supportsFrozen: z.boolean(),
  pickupWindowStart: z.string().datetime(),
  pickupWindowEnd: z.string().datetime(),
  capacities: z.array(CategoryCapacityItemSchema),
});
export type RecipientCapabilities = z.infer<typeof RecipientCapabilitiesSchema>;

export const UpdateRecipientCapabilitiesSchema = z
  .object({
    supportsAmbient: z.boolean(),
    supportsChilled: z.boolean(),
    supportsFrozen: z.boolean(),
    pickupWindowStart: z.string().datetime(),
    pickupWindowEnd: z.string().datetime(),
    capacities: z
      .array(
        z
          .object({
            categoryId: z.string().uuid(),
            unit: QuantityUnitSchema,
            maxCapacity: z.number().positive(),
          })
          .superRefine((item, ctx) => {
            if (!isValidQuantityForUnit(item.maxCapacity, item.unit)) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['maxCapacity'],
                message:
                  item.unit === 'UNIT'
                    ? 'UNIT capacity must be a positive integer'
                    : 'KG capacity must be positive with at most 3 decimal places',
              });
            }
          }),
      )
      .superRefine((items, ctx) => {
        const seen = new Set<string>();
        for (const item of items) {
          const key = `${item.categoryId}:${item.unit}`;
          if (seen.has(key)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['capacities'],
              message: 'Duplicate category/unit capacity entries are not allowed',
            });
            return;
          }
          seen.add(key);
        }
      })
      .default([]),
  })
  .superRefine((data, ctx) => {
    if (new Date(data.pickupWindowEnd) <= new Date(data.pickupWindowStart)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['pickupWindowEnd'],
        message: 'pickupWindowEnd must be after pickupWindowStart',
      });
    }
  });
export type UpdateRecipientCapabilities = z.infer<typeof UpdateRecipientCapabilitiesSchema>;

export const MatchFactorNameSchema = z.enum([
  'service_area_proximity',
  'pickup_time_fit',
  'food_quantity_fit',
  'urgency',
  'operational_reliability',
]);
export type MatchFactorName = z.infer<typeof MatchFactorNameSchema>;

export const MatchFactorSchema = z.object({
  factorName: MatchFactorNameSchema,
  weight: z.number(),
  rawScore: z.number(),
  weightedScore: z.number(),
});
export type MatchFactor = z.infer<typeof MatchFactorSchema>;

export const MatchCandidateSchema = z.object({
  listingId: z.string().uuid(),
  listingTitle: z.string(),
  donorOrgId: z.string().uuid(),
  donorOrgName: z.string(),
  recipientOrgId: z.string().uuid(),
  recipientOrgName: z.string(),
  categoryId: z.string().uuid(),
  categoryCode: z.string(),
  categoryName: z.string(),
  serviceAreaId: z.string().uuid(),
  serviceAreaCode: z.string(),
  serviceAreaName: z.string(),
  unit: QuantityUnitSchema,
  availableQuantity: z.number(),
  recipientMaxCapacity: z.number().nullable(),
  scoringVersion: z.string(),
  isEligible: z.boolean(),
  exclusionReasons: z.array(z.string()),
  totalScore: z.number(),
  factors: z.array(MatchFactorSchema),
  computedAt: z.string(),
});
export type MatchCandidate = z.infer<typeof MatchCandidateSchema>;

export const ReservationStatusSchema = z.enum([
  'PENDING_DONOR_DECISION',
  'APPROVED',
  'REJECTED',
  'EXPIRED',
  'COMPLETED',
  'DISPUTED',
]);
export type ReservationStatus = z.infer<typeof ReservationStatusSchema>;

export const CreateReservationSchema = z
  .object({
    listingId: z.string().uuid(),
    unit: QuantityUnitSchema,
    requestedQuantity: z.number().positive(),
    idempotencyKey: z.string().trim().min(8).max(128).optional(),
  })
  .superRefine((data, ctx) => {
    if (!isValidQuantityForUnit(data.requestedQuantity, data.unit)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['requestedQuantity'],
        message:
          data.unit === 'UNIT'
            ? 'UNIT quantity must be a positive integer'
            : 'KG quantity must be positive with at most 3 decimal places',
      });
    }
  });
export type CreateReservation = z.infer<typeof CreateReservationSchema>;

export const ReservationDecisionSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  decisionNote: z.string().trim().max(500).optional(),
});
export type ReservationDecision = z.infer<typeof ReservationDecisionSchema>;

export const ReservationSchema = z.object({
  id: z.string().uuid(),
  listingId: z.string().uuid(),
  listingTitle: z.string(),
  donorOrgId: z.string().uuid(),
  donorOrgName: z.string(),
  recipientOrgId: z.string().uuid(),
  recipientOrgName: z.string(),
  unit: QuantityUnitSchema,
  requestedQuantity: z.number(),
  heldQuantity: z.number(),
  status: ReservationStatusSchema,
  pickupInstructionsPrivate: z.string().optional(),
  decidedAt: z.string().nullable(),
  decisionNote: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Reservation = z.infer<typeof ReservationSchema>;

export function isValidNonNegativeQuantityForUnit(quantity: number, unit: QuantityUnit): boolean {
  if (!Number.isFinite(quantity) || quantity < 0) return false;
  if (unit === 'UNIT') {
    return Number.isInteger(quantity);
  }
  return Math.round(quantity * 1000) / 1000 === quantity;
}

export const ConfirmHandoverSchema = z
  .object({
    handoverQuantity: z.number().nonnegative(),
    notes: z.string().trim().max(1000).optional(),
  })
  .superRefine((data, ctx) => {
    if (
      !Number.isFinite(data.handoverQuantity) ||
      data.handoverQuantity < 0 ||
      Math.round(data.handoverQuantity * 1000) / 1000 !== data.handoverQuantity
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['handoverQuantity'],
        message: 'Handover quantity must be non-negative with at most 3 decimal places',
      });
    }
  });
export type ConfirmHandover = z.infer<typeof ConfirmHandoverSchema>;

export const HandoverConfirmationSchema = z.object({
  id: z.string().uuid(),
  reservationId: z.string().uuid(),
  reservationStatus: ReservationStatusSchema,
  unit: QuantityUnitSchema,
  heldQuantity: z.number(),
  handoverQuantity: z.number(),
  confirmedAt: z.string(),
});
export type HandoverConfirmation = z.infer<typeof HandoverConfirmationSchema>;

export const ConfirmReceiptSchema = z.object({
  receivedQuantity: z.number().nonnegative(),
  notes: z.string().trim().max(1000).optional(),
});
export type ConfirmReceipt = z.infer<typeof ConfirmReceiptSchema>;

export const ReceiptConfirmationSchema = z.object({
  id: z.string().uuid(),
  reservationId: z.string().uuid(),
  reservationStatus: ReservationStatusSchema,
  unit: QuantityUnitSchema,
  requestedQuantity: z.number(),
  heldQuantity: z.number(),
  handoverQuantity: z.number(),
  receivedQuantity: z.number(),
  discrepancyFlag: z.boolean(),
  unreceivedRemainder: z.number(),
  notes: z.string().nullable(),
  confirmedAt: z.string(),
});
export type ReceiptConfirmation = z.infer<typeof ReceiptConfirmationSchema>;

export const ImpactSummarySchema = z.object({
  scope: z.enum(['DONOR', 'NGO', 'PLATFORM_ADMIN']),
  organizationId: z.string().uuid().nullable(),
  confirmedKg: z.number(),
  confirmedUnits: z.number(),
  completedReservations: z.number().int().nonnegative(),
  disputedReservations: z.number().int().nonnegative(),
  generatedAt: z.string(),
});
export type ImpactSummary = z.infer<typeof ImpactSummarySchema>;

export const AllowedMediaMimeTypeSchema = z.enum([
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
]);
export type AllowedMediaMimeType = z.infer<typeof AllowedMediaMimeTypeSchema>;

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

export const UploadMediaSchema = z.object({
  listingId: z.string().uuid().optional(),
  filename: z.string().trim().min(1).max(255),
  mimeType: AllowedMediaMimeTypeSchema,
  contentBase64: z
    .string()
    .trim()
    .min(1)
    .max(20_000_000)
    .refine((value) => BASE64_PATTERN.test(value.replace(/\s/g, '')), {
      message: 'contentBase64 must be valid base64',
    }),
  displayOrder: z.number().int().nonnegative().optional(),
});
export type UploadMedia = z.infer<typeof UploadMediaSchema>;

export const ReplaceMediaSchema = z.object({
  filename: z.string().trim().min(1).max(255).optional(),
  mimeType: AllowedMediaMimeTypeSchema.optional(),
  contentBase64: z
    .string()
    .trim()
    .min(1)
    .max(20_000_000)
    .refine((value) => BASE64_PATTERN.test(value.replace(/\s/g, '')), {
      message: 'contentBase64 must be valid base64',
    }),
});
export type ReplaceMedia = z.infer<typeof ReplaceMediaSchema>;

export const MediaObjectSummarySchema = z.object({
  id: z.string().uuid(),
  organizationId: z.string().uuid(),
  listingMediaId: z.string().uuid().nullable(),
  mimeType: AllowedMediaMimeTypeSchema,
  sizeBytes: z.number().int().positive(),
  displayOrder: z.number().int().nonnegative().nullable(),
  currentVersionId: z.string().nullable(),
  createdAt: z.string(),
});
export type MediaObjectSummary = z.infer<typeof MediaObjectSummarySchema>;

export const MediaVersionSchema = z.object({
  versionId: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  lastModified: z.string(),
  isLatest: z.boolean(),
});
export type MediaVersion = z.infer<typeof MediaVersionSchema>;

export const TraceabilityEventSchema = z.object({
  id: z.string().uuid(),
  entityType: z.string(),
  entityId: z.string().uuid(),
  organizationId: z.string().uuid().nullable(),
  actorUserId: z.string().uuid().nullable(),
  eventType: z.string(),
  payload: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
});
export type TraceabilityEvent = z.infer<typeof TraceabilityEventSchema>;

export const AgentRunStatusSchema = z.enum([
  'RUNNING',
  'AWAITING_CONFIRMATION',
  'COMPLETED',
  'FAILED',
]);
export type AgentRunStatus = z.infer<typeof AgentRunStatusSchema>;

export const AgentToolCallSchema = z.object({
  toolName: z.string(),
  arguments: z.record(z.string(), z.unknown()),
  resultSummary: z.string(),
  status: z.enum(['SUCCESS', 'ERROR']),
  durationMs: z.number().int().nonnegative(),
});
export type AgentToolCall = z.infer<typeof AgentToolCallSchema>;

export const AgentAllocationItemPreviewSchema = z.object({
  listingId: z.string().uuid(),
  listingTitle: z.string(),
  donorOrgName: z.string(),
  unit: QuantityUnitSchema,
  proposedQuantity: z.number().positive(),
  availableQuantity: z.number().positive(),
  expiresAt: z.string(),
});
export type AgentAllocationItemPreview = z.infer<typeof AgentAllocationItemPreviewSchema>;

export const AgentPlanPreviewSchema = z.object({
  planId: z.string().uuid(),
  recipientOrgId: z.string().uuid(),
  recipientOrgName: z.string(),
  items: z.array(AgentAllocationItemPreviewSchema).min(1),
  requiresConfirmation: z.literal(true),
  warning: z.string(),
});
export type AgentPlanPreview = z.infer<typeof AgentPlanPreviewSchema>;

export const AgentRunResponseSchema = z.object({
  id: z.string().uuid(),
  status: AgentRunStatusSchema,
  promptSummary: z.string(),
  toolCalls: z.array(AgentToolCallSchema),
  preview: AgentPlanPreviewSchema.nullable(),
  reservation: ReservationSchema.nullable(),
  createdAt: z.string(),
  completedAt: z.string().nullable(),
});
export type AgentRunResponse = z.infer<typeof AgentRunResponseSchema>;

export const StartAgentRunSchema = z.object({
  prompt: z.string().trim().min(3).max(2000),
});
export type StartAgentRun = z.infer<typeof StartAgentRunSchema>;

export const ConfirmAgentRunSchema = z
  .object({
    runId: z.string().uuid(),
    listingId: z.string().uuid(),
    requestedQuantity: z.number().positive(),
    unit: QuantityUnitSchema,
    idempotencyKey: z.string().trim().min(8).max(128),
    confirmed: z.literal(true),
  })
  .superRefine((data, ctx) => {
    if (!isValidQuantityForUnit(data.requestedQuantity, data.unit)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['requestedQuantity'],
        message:
          data.unit === 'UNIT'
            ? 'UNIT quantity must be a positive integer'
            : 'KG quantity must be positive with at most 3 decimal places',
      });
    }
  });
export type ConfirmAgentRun = z.infer<typeof ConfirmAgentRunSchema>;

export const AgentReservationResultSchema = z.object({
  run: AgentRunResponseSchema,
  status: z.literal('PENDING_DONOR_DECISION'),
});
export type AgentReservationResult = z.infer<typeof AgentReservationResultSchema>;



