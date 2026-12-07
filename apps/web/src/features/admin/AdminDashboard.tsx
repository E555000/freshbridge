import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createApiClient } from '../../lib/api/client.js';
import { useAuth } from '../../lib/auth/authContext.js';

export function AdminDashboard() {
  const { apiFetch } = useAuth();
  const api = createApiClient(apiFetch);
  const queryClient = useQueryClient();

  const orgsQuery = useQuery({
    queryKey: ['admin', 'organizations'],
    queryFn: () => api.listAdminOrganizations(),
  });

  const reviewMutation = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: 'VERIFIED' | 'REJECTED' }) =>
      api.reviewVerification(id, { decision }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['admin', 'organizations'] });
    },
  });

  return (
    <section aria-labelledby="admin-heading">
      <h2 id="admin-heading">Platform Admin — Organization Verification Review</h2>
      {orgsQuery.isLoading && <p>Loading organizations...</p>}
      {orgsQuery.data && (
        <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: '0.75rem' }}>
          {orgsQuery.data.organizations.map((org) => (
            <li key={org.id} style={{ border: '1px solid #d4d4d8', borderRadius: 8, padding: '0.75rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <strong>{org.name}</strong> ({org.orgType}) — {org.serviceAreaName}
                  <div>
                    Verification: <strong>{org.verificationStatus}</strong>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <button
                    type="button"
                    onClick={() => reviewMutation.mutate({ id: org.id, decision: 'VERIFIED' })}
                    disabled={reviewMutation.isPending}
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    onClick={() => reviewMutation.mutate({ id: org.id, decision: 'REJECTED' })}
                    disabled={reviewMutation.isPending}
                  >
                    Reject
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
