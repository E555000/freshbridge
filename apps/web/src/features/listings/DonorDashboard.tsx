import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { CreateListingSchema, type CreateListing, type MatchCandidate, type UploadMedia } from '@freshbridge/contracts';
import { createApiClient } from '../../lib/api/client.js';
import { ApiClientError, useAuth } from '../../lib/auth/authContext.js';
import { OrganizationProfileCard } from '../organizations/OrganizationProfileCard.js';
import { ImpactSummaryCard } from '../reports/ImpactSummaryCard.js';

function toLocalDateTimeInput(offsetHours: number): string {
  const d = new Date(Date.now() + offsetHours * 3600_000);
  d.setMinutes(0, 0, 0);
  return d.toISOString();
}

export function DonorDashboard() {
  const { apiFetch, activeOrganization } = useAuth();
  const api = createApiClient(apiFetch);
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);
  const [selectedMatchListingId, setSelectedMatchListingId] = useState<string | null>(null);
  const [candidateMatches, setCandidateMatches] = useState<MatchCandidate[] | null>(null);
  const [handoverInputs, setHandoverInputs] = useState<Record<string, string>>({});
  const [mediaFiles, setMediaFiles] = useState<Record<string, File | null>>({});

  const categoriesQuery = useQuery({
    queryKey: ['catalog', 'categories'],
    queryFn: () => api.getCategories(),
  });

  const listingsQuery = useQuery({
    queryKey: ['listings'],
    queryFn: () => api.listListings(),
  });

  const reservationsQuery = useQuery({
    queryKey: ['reservations'],
    queryFn: () => api.listReservations(),
  });

  const decisionMutation = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: 'APPROVED' | 'REJECTED' }) =>
      api.decideReservation(id, { decision }),
    onSuccess: async () => {
      setActionError(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['reservations'] }),
        queryClient.invalidateQueries({ queryKey: ['listings'] }),
      ]);
    },
    onError: (err) => {
      setActionError(err instanceof ApiClientError ? err.message : 'Failed to decide reservation');
    },
  });

  const handoverMutation = useMutation({
    mutationFn: ({ id, handoverQuantity }: { id: string; handoverQuantity: number }) =>
      api.confirmHandover(id, { handoverQuantity }),
    onSuccess: async () => {
      setActionError(null);
      await queryClient.invalidateQueries({ queryKey: ['reservations'] });
    },
    onError: (err) => {
      setActionError(err instanceof ApiClientError ? err.message : 'Failed to confirm handover');
    },
  });

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<CreateListing>({
    resolver: zodResolver(CreateListingSchema),
    defaultValues: {
      categoryId: '',
      title: '',
      description: '',
      storageType: 'AMBIENT',
      unit: 'KG',
      totalQuantity: 10,
      pickupWindowStart: toLocalDateTimeInput(1),
      pickupWindowEnd: toLocalDateTimeInput(4),
      expiresAt: toLocalDateTimeInput(6),
      pickupInstructionsPrivate: '',
    },
  });

  const createMutation = useMutation({
    mutationFn: (body: CreateListing) => api.createListing(body),
    onSuccess: async () => {
      setActionError(null);
      reset();
      await queryClient.invalidateQueries({ queryKey: ['listings'] });
    },
    onError: (err) => {
      setActionError(err instanceof ApiClientError ? err.message : 'Failed to create listing');
    },
  });

  const uploadMediaMutation = useMutation({
    mutationFn: async ({ listingId, file }: { listingId: string; file: File }) => {
      const contentBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result ?? '');
          resolve(result.includes(',') ? result.split(',')[1]! : result);
        };
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });

      const payload: UploadMedia = {
        listingId,
        filename: file.name,
        mimeType: file.type as UploadMedia['mimeType'],
        contentBase64,
        displayOrder: 0,
      };
      return api.uploadMedia(payload);
    },
    onSuccess: async (_data, variables) => {
      setActionError(null);
      setMediaFiles((prev) => ({ ...prev, [variables.listingId]: null }));
      await queryClient.invalidateQueries({ queryKey: ['listings'] });
    },
    onError: (err) => {
      setActionError(err instanceof ApiClientError ? err.message : 'Failed to upload media');
    },
  });

  const publishMutation = useMutation({
    mutationFn: (id: string) => api.publishListing(id),
    onSuccess: async () => {
      setActionError(null);
      await queryClient.invalidateQueries({ queryKey: ['listings'] });
    },
    onError: (err) => {
      setActionError(err instanceof ApiClientError ? err.message : 'Failed to publish listing');
    },
  });

  const permittedCategories = (categoriesQuery.data?.categories ?? []).filter((c) => c.isPermitted);

  return (
    <div>
      <OrganizationProfileCard />
      <ImpactSummaryCard />

      {activeOrganization?.verificationStatus !== 'VERIFIED' && (
        <div role="alert" style={{ padding: '0.75rem', background: '#fffbeb', color: '#92400e', borderRadius: 6, marginBottom: '1rem' }}>
          Your business is currently <strong>{activeOrganization?.verificationStatus}</strong>. You may draft listings, but only verified businesses can publish.
        </div>
      )}

      {actionError && (
        <div role="alert" style={{ padding: '0.75rem', background: '#fef2f2', color: '#991b1b', borderRadius: 6, marginBottom: '1rem' }}>
          {actionError}
        </div>
      )}

      <section aria-labelledby="create-listing-heading" style={{ border: '1px solid #d4d4d8', borderRadius: 8, padding: '1rem', marginBottom: '1.5rem' }}>
        <h3 id="create-listing-heading">Create Surplus Listing (Draft)</h3>
        <form
          onSubmit={handleSubmit((vals) => createMutation.mutate(vals))}
          noValidate
          style={{ display: 'grid', gap: '0.75rem' }}
        >
          <label style={{ display: 'grid', gap: '0.25rem' }}>
            <span>Title</span>
            <input type="text" {...register('title')} placeholder="Fresh Apples Surplus" />
            {errors.title && <small style={{ color: '#b91c1c' }}>{errors.title.message}</small>}
          </label>

          <label style={{ display: 'grid', gap: '0.25rem' }}>
            <span>Category</span>
            <select {...register('categoryId')}>
              <option value="">Select category...</option>
              {permittedCategories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name} ({cat.storageRequirement})
                </option>
              ))}
            </select>
            {errors.categoryId && <small style={{ color: '#b91c1c' }}>{errors.categoryId.message}</small>}
          </label>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0.5rem' }}>
            <label style={{ display: 'grid', gap: '0.25rem' }}>
              <span>Storage</span>
              <select {...register('storageType')}>
                <option value="AMBIENT">AMBIENT</option>
                <option value="CHILLED">CHILLED</option>
                <option value="FROZEN">FROZEN</option>
              </select>
            </label>

            <label style={{ display: 'grid', gap: '0.25rem' }}>
              <span>Unit</span>
              <select {...register('unit')}>
                <option value="KG">KG</option>
                <option value="UNIT">UNIT</option>
              </select>
            </label>

            <label style={{ display: 'grid', gap: '0.25rem' }}>
              <span>Quantity</span>
              <input type="number" step="0.001" {...register('totalQuantity', { valueAsNumber: true })} />
              {errors.totalQuantity && <small style={{ color: '#b91c1c' }}>{errors.totalQuantity.message}</small>}
            </label>
          </div>

          <label style={{ display: 'grid', gap: '0.25rem' }}>
            <span>Description</span>
            <textarea rows={2} {...register('description')} />
          </label>

          <label style={{ display: 'grid', gap: '0.25rem' }}>
            <span>Private Pickup Instructions (never shown in public search)</span>
            <input type="text" {...register('pickupInstructionsPrivate')} placeholder="Loading dock B" />
          </label>

          <button type="submit" disabled={createMutation.isPending}>
            {createMutation.isPending ? 'Saving...' : 'Save Draft Listing'}
          </button>
        </form>
      </section>

      <section aria-labelledby="donor-listings-heading">
        <h3 id="donor-listings-heading">Your Donor Listings</h3>
        {listingsQuery.isLoading && <p>Loading listings...</p>}
        {listingsQuery.data && listingsQuery.data.listings.length === 0 && <p>No listings yet.</p>}
        {listingsQuery.data && listingsQuery.data.listings.length > 0 && (
          <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: '0.75rem' }}>
            {listingsQuery.data.listings.map((item) => (
              <li key={item.id} style={{ border: '1px solid #e4e4e7', borderRadius: 8, padding: '0.75rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <strong>{item.title}</strong>
                  <span>{item.status}</span>
                </div>
                <p style={{ margin: '0.25rem 0', fontSize: '0.9rem' }}>
                  {item.availableQuantity} / {item.totalQuantity} {item.unit} • {item.categoryName} • {item.serviceAreaName}
                </p>
                {(item.status === 'DRAFT' || item.status === 'PUBLISHED') && (
                  <div style={{ marginTop: '0.5rem', display: 'grid', gap: '0.25rem' }}>
                    <label style={{ fontSize: '0.85rem' }}>
                      Listing media
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,application/pdf"
                        onChange={(event) =>
                          setMediaFiles((prev) => ({
                            ...prev,
                            [item.id]: event.target.files?.[0] ?? null,
                          }))
                        }
                      />
                    </label>
                    <button
                      type="button"
                      disabled={!mediaFiles[item.id] || uploadMediaMutation.isPending}
                      onClick={() => {
                        const file = mediaFiles[item.id];
                        if (file) {
                          uploadMediaMutation.mutate({ listingId: item.id, file });
                        }
                      }}
                    >
                      {uploadMediaMutation.isPending ? 'Uploading...' : 'Upload Media'}
                    </button>
                  </div>
                )}
                {item.status === 'DRAFT' && (
                  <button
                    type="button"
                    onClick={() => publishMutation.mutate(item.id)}
                    disabled={publishMutation.isPending}
                  >
                    Publish Listing
                  </button>
                )}
                {item.status === 'PUBLISHED' && (
                  <button
                    type="button"
                    onClick={async () => {
                      const res = await api.getListingMatches(item.id);
                      setSelectedMatchListingId(item.id);
                      setCandidateMatches(res.matches);
                    }}
                  >
                    Inspect Eligible NGO Candidates
                  </button>
                )}
                {selectedMatchListingId === item.id && candidateMatches && (
                  <div style={{ marginTop: '0.5rem', padding: '0.5rem', background: '#f8fafc', borderRadius: 6 }}>
                    <strong>Eligible NGO Candidates ({candidateMatches.length})</strong>
                    {candidateMatches.length === 0 ? (
                      <p style={{ margin: '0.25rem 0' }}>No eligible NGOs matched this listing.</p>
                    ) : (
                      <ul style={{ margin: '0.25rem 0', paddingLeft: '1.25rem' }}>
                        {candidateMatches.map((c) => (
                          <li key={c.recipientOrgId}>
                            {c.recipientOrgName} — Score: <strong>{c.totalScore}</strong>/100 (Cap: {c.recipientMaxCapacity} {c.unit})
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="donor-reservations-heading" style={{ marginTop: '1.5rem' }}>
        <h3 id="donor-reservations-heading">Incoming NGO Reservation Requests</h3>
        {reservationsQuery.isLoading && <p>Loading reservation requests...</p>}
        {reservationsQuery.data && reservationsQuery.data.reservations.length === 0 && (
          <p>No reservation requests received yet.</p>
        )}
        {reservationsQuery.data && reservationsQuery.data.reservations.length > 0 && (
          <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: '0.75rem' }}>
            {reservationsQuery.data.reservations.map((r) => (
              <li key={r.id} style={{ border: '1px solid #d4d4d8', borderRadius: 8, padding: '0.75rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <strong>
                    {r.listingTitle} — {r.recipientOrgName}
                  </strong>
                  <strong>{r.status}</strong>
                </div>
                <p style={{ margin: '0.25rem 0', fontSize: '0.9rem' }}>
                  Requested: {r.requestedQuantity} {r.unit} • Held: {r.heldQuantity} {r.unit}
                </p>
                {r.status === 'PENDING_DONOR_DECISION' && (
                  <div style={{ display: 'flex', gap: '0.5rem' }}>
                    <button
                      type="button"
                      disabled={decisionMutation.isPending}
                      onClick={() => decisionMutation.mutate({ id: r.id, decision: 'APPROVED' })}
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      disabled={decisionMutation.isPending}
                      onClick={() => decisionMutation.mutate({ id: r.id, decision: 'REJECTED' })}
                    >
                      Reject
                    </button>
                  </div>
                )}
                {r.status === 'APPROVED' && (
                  <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginTop: '0.5rem' }}>
                    <label style={{ fontSize: '0.85rem' }}>
                      Actual handover ({r.unit}):{' '}
                      <input
                        type="number"
                        step={r.unit === 'UNIT' ? '1' : '0.001'}
                        value={handoverInputs[r.id] ?? String(r.heldQuantity)}
                        onChange={(e) =>
                          setHandoverInputs((prev) => ({ ...prev, [r.id]: e.target.value }))
                        }
                        style={{ width: 95 }}
                      />
                    </label>
                    <button
                      type="button"
                      disabled={handoverMutation.isPending}
                      onClick={() =>
                        handoverMutation.mutate({
                          id: r.id,
                          handoverQuantity: Number(handoverInputs[r.id] ?? r.heldQuantity),
                        })
                      }
                    >
                      Confirm Handover
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
