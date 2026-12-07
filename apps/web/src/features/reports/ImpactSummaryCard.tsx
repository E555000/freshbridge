import { useQuery } from '@tanstack/react-query';
import { createApiClient } from '../../lib/api/client.js';
import { useAuth } from '../../lib/auth/authContext.js';

export function ImpactSummaryCard() {
  const { apiFetch } = useAuth();
  const api = createApiClient(apiFetch);

  const impactQuery = useQuery({
    queryKey: ['reports', 'impact'],
    queryFn: () => api.getImpactSummary(),
  });

  return (
    <section
      aria-labelledby="impact-summary-heading"
      style={{ border: '1px solid #d4d4d8', borderRadius: 8, padding: '1rem', marginBottom: '1.5rem' }}
    >
      <h3 id="impact-summary-heading" style={{ marginTop: 0 }}>
        Confirmed Impact Summary (Recipient-Confirmed Actuals Only)
      </h3>
      {impactQuery.isLoading && <p>Loading impact summary...</p>}
      {impactQuery.data && (
        <div style={{ display: 'flex', gap: '1.5rem', flexWrap: 'wrap' }}>
          <div>
            <strong>{impactQuery.data.confirmedKg} KG</strong>
            <div style={{ fontSize: '0.85rem', color: '#52525b' }}>Confirmed Weight</div>
          </div>
          <div>
            <strong>{impactQuery.data.confirmedUnits} UNIT</strong>
            <div style={{ fontSize: '0.85rem', color: '#52525b' }}>Confirmed Units</div>
          </div>
          <div>
            <strong>{impactQuery.data.completedReservations}</strong>
            <div style={{ fontSize: '0.85rem', color: '#52525b' }}>Completed</div>
          </div>
          <div>
            <strong>{impactQuery.data.disputedReservations}</strong>
            <div style={{ fontSize: '0.85rem', color: '#52525b' }}>Disputed</div>
          </div>
        </div>
      )}
    </section>
  );
}
