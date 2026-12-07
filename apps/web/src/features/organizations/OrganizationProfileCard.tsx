import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  SubmitVerificationSchema,
  type SubmitVerification,
} from '@freshbridge/contracts';
import { createApiClient } from '../../lib/api/client.js';
import { ApiClientError, useAuth } from '../../lib/auth/authContext.js';

export function OrganizationProfileCard() {
  const { apiFetch } = useAuth();
  const api = createApiClient(apiFetch);
  const queryClient = useQueryClient();
  const [feedback, setFeedback] = useState<string | null>(null);

  const orgQuery = useQuery({
    queryKey: ['organizations', 'me'],
    queryFn: () => api.getMyOrganization(),
  });

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<SubmitVerification>({
    resolver: zodResolver(SubmitVerificationSchema),
    defaultValues: { evidenceSummary: '' },
  });

  const submitMutation = useMutation({
    mutationFn: (body: SubmitVerification) => api.submitVerification(body),
    onSuccess: async () => {
      setFeedback('Verification submitted for admin review.');
      reset();
      await queryClient.invalidateQueries({ queryKey: ['organizations', 'me'] });
    },
    onError: (err) => {
      setFeedback(err instanceof ApiClientError ? err.message : 'Failed to submit verification');
    },
  });

  if (orgQuery.isLoading) return <p>Loading organization profile...</p>;
  if (orgQuery.isError || !orgQuery.data) return <p role="alert">Unable to load organization profile.</p>;

  const org = orgQuery.data;

  return (
    <section aria-labelledby="org-heading" style={{ border: '1px solid #d4d4d8', borderRadius: 8, padding: '1rem', marginBottom: '1.5rem' }}>
      <h2 id="org-heading">{org.name}</h2>
      <p>
        Type: <strong>{org.orgType}</strong> | Status: <strong>{org.status}</strong> | Verification:{' '}
        <strong>{org.verificationStatus}</strong> | Service Area: <strong>{org.serviceAreaName}</strong> ({org.serviceAreaCode})
      </p>

      {feedback && <p role="status">{feedback}</p>}

      {org.verificationStatus !== 'VERIFIED' && (
        <form
          onSubmit={handleSubmit((vals) => submitMutation.mutate(vals))}
          style={{ display: 'grid', gap: '0.5rem', marginTop: '0.75rem' }}
        >
          <label style={{ display: 'grid', gap: '0.25rem' }}>
            <span>Submit Synthetic Verification Evidence</span>
            <textarea
              rows={2}
              placeholder="e.g. Synthetic municipal food safety license #FB-2026"
              {...register('evidenceSummary')}
            />
            {errors.evidenceSummary && (
              <small style={{ color: '#b91c1c' }}>{errors.evidenceSummary.message}</small>
            )}
          </label>
          <button type="submit" disabled={submitMutation.isPending}>
            {submitMutation.isPending ? 'Submitting...' : 'Submit for Verification'}
          </button>
        </form>
      )}
    </section>
  );
}
