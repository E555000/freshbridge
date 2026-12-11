import type {
  AdminReviewVerification,
  AgentReservationResult,
  AgentRunResponse,
  ConfirmAgentRun,
  StartAgentRun,
  ConfirmHandover,
  ConfirmReceipt,
  CreateListing,
  CreateReservation,
  FoodCategory,
  HandoverConfirmation,
  ImpactSummary,
  ListingDetail,
  ListingSummary,
  MatchCandidate,
  MediaObjectSummary,
  MediaVersion,
  OrganizationProfile,
  ReceiptConfirmation,
  RecipientCapabilities,
  ReplaceMedia,
  Reservation,
  ReservationDecision,
  ServiceArea,
  SubmitVerification,
  UpdateOrganizationProfile,
  UpdateRecipientCapabilities,
  UploadMedia,
  VerificationRecord,
} from '@freshbridge/contracts';

export type ApiFetch = <T>(path: string, init?: RequestInit) => Promise<T>;

export interface AdminOrgItem {
  id: string;
  name: string;
  orgType: 'BUSINESS' | 'NGO';
  status: string;
  verificationStatus: string;
  serviceAreaCode: string;
  serviceAreaName: string;
}

export function createApiClient(apiFetch: ApiFetch) {
  return {
    getCategories: () => apiFetch<{ categories: FoodCategory[] }>('/api/v1/catalog/categories'),
    getServiceAreas: () => apiFetch<{ serviceAreas: ServiceArea[] }>('/api/v1/catalog/service-areas'),

    getMyOrganization: () => apiFetch<OrganizationProfile>('/api/v1/organizations/me'),
    updateMyOrganization: (body: UpdateOrganizationProfile) =>
      apiFetch<OrganizationProfile>('/api/v1/organizations/me', {
        method: 'PATCH',
        body: JSON.stringify(body),
      }),
    submitVerification: (body: SubmitVerification) =>
      apiFetch<VerificationRecord>('/api/v1/organizations/me/verification', {
        method: 'POST',
        body: JSON.stringify(body),
      }),

    listAdminOrganizations: () =>
      apiFetch<{ organizations: AdminOrgItem[] }>('/api/v1/admin/organizations'),
    reviewVerification: (orgId: string, body: AdminReviewVerification) =>
      apiFetch<VerificationRecord>(`/api/v1/admin/organizations/${orgId}/verification`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),

    listListings: () => apiFetch<{ listings: ListingSummary[] }>('/api/v1/listings'),
    getListing: (id: string) => apiFetch<ListingDetail>(`/api/v1/listings/${id}`),
    createListing: (body: CreateListing) =>
      apiFetch<ListingDetail>('/api/v1/listings', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    publishListing: (id: string) =>
      apiFetch<ListingDetail>(`/api/v1/listings/${id}/publish`, {
        method: 'POST',
      }),

    getMyCapabilities: () =>
      apiFetch<RecipientCapabilities>('/api/v1/organizations/me/capabilities'),
    updateMyCapabilities: (body: UpdateRecipientCapabilities) =>
      apiFetch<RecipientCapabilities>('/api/v1/organizations/me/capabilities', {
        method: 'PUT',
        body: JSON.stringify(body),
      }),

    getMatches: () =>
      apiFetch<{ matches: MatchCandidate[]; excludedCount: number }>('/api/v1/matches'),
    getListingMatches: (listingId: string) =>
      apiFetch<{ matches: MatchCandidate[]; excluded: MatchCandidate[] }>(
        `/api/v1/listings/${listingId}/matches`,
      ),

    listReservations: () =>
      apiFetch<{ reservations: Reservation[] }>('/api/v1/reservations'),
    createReservation: (body: CreateReservation) =>
      apiFetch<Reservation>('/api/v1/reservations', {
        method: 'POST',
        headers: body.idempotencyKey ? { 'Idempotency-Key': body.idempotencyKey } : undefined,
        body: JSON.stringify(body),
      }),
    decideReservation: (reservationId: string, body: ReservationDecision) =>
      apiFetch<Reservation>(`/api/v1/reservations/${reservationId}/decision`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    confirmHandover: (reservationId: string, body: ConfirmHandover) =>
      apiFetch<HandoverConfirmation>(`/api/v1/reservations/${reservationId}/handover`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    confirmReceipt: (reservationId: string, body: ConfirmReceipt) =>
      apiFetch<ReceiptConfirmation>(`/api/v1/reservations/${reservationId}/receipt`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    getImpactSummary: () => apiFetch<ImpactSummary>('/api/v1/reports/impact'),
    uploadMedia: (body: UploadMedia) =>
      apiFetch<MediaObjectSummary>('/api/v1/media/upload', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    replaceMedia: (mediaObjectId: string, body: ReplaceMedia) =>
      apiFetch<MediaObjectSummary>(`/api/v1/media/${mediaObjectId}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      }),
    listMediaVersions: (mediaObjectId: string) =>
      apiFetch<{ versions: MediaVersion[] }>(`/api/v1/media/${mediaObjectId}/versions`),
    getMediaPresignedUrl: (mediaObjectId: string, versionId?: string) =>
      apiFetch<{ url: string; expiresIn: number }>(
        `/api/v1/media/${mediaObjectId}/presigned-url${versionId ? `?versionId=${encodeURIComponent(versionId)}` : ''}`,
      ),

    startAgentRun: (body: StartAgentRun) =>
      apiFetch<AgentRunResponse>('/api/v1/agent/runs', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    getAgentRun: (runId: string) => apiFetch<AgentRunResponse>(`/api/v1/agent/runs/${runId}`),
    confirmAgentRun: (body: ConfirmAgentRun) =>
      apiFetch<AgentReservationResult>('/api/v1/agent/confirmations', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
  };
}
