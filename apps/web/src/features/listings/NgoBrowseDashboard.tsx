import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AgentRunResponse } from '@freshbridge/contracts';
import { createApiClient } from '../../lib/api/client.js';
import { ApiClientError, useAuth } from '../../lib/auth/authContext.js';
import { OrganizationProfileCard } from '../organizations/OrganizationProfileCard.js';
import { ImpactSummaryCard } from '../reports/ImpactSummaryCard.js';

// Same limits as the API contract (AgentRunRequest.prompt).
const AGENT_PROMPT_MIN_LENGTH = 3;
const AGENT_PROMPT_MAX_LENGTH = 2000;
const DEFAULT_AGENT_PROMPT = 'Find 20 KG of fresh produce for my NGO and propose a plan.';

export function NgoBrowseDashboard() {
  const { apiFetch } = useAuth();
  const api = createApiClient(apiFetch);
  const queryClient = useQueryClient();
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [receiptInputs, setReceiptInputs] = useState<
    Record<string, { received: string; notes: string }>
  >({});
  const [feedback, setFeedback] = useState<string | null>(null);
  const [agentRun, setAgentRun] = useState<AgentRunResponse | null>(null);
  const [agentPrompt, setAgentPrompt] = useState(DEFAULT_AGENT_PROMPT);
  const trimmedAgentPrompt = agentPrompt.trim();

  const capabilitiesQuery = useQuery({
    queryKey: ['organizations', 'me', 'capabilities'],
    queryFn: () => api.getMyCapabilities(),
  });

  const matchesQuery = useQuery({
    queryKey: ['matches'],
    queryFn: () => api.getMatches(),
  });

  const listingsQuery = useQuery({
    queryKey: ['listings'],
    queryFn: () => api.listListings(),
  });

  const reservationsQuery = useQuery({
    queryKey: ['reservations'],
    queryFn: () => api.listReservations(),
  });

  const reserveMutation = useMutation({
    mutationFn: ({ listingId, unit, requestedQuantity }: { listingId: string; unit: 'KG' | 'UNIT'; requestedQuantity: number }) =>
      api.createReservation({
        listingId,
        unit,
        requestedQuantity,
        idempotencyKey: crypto.randomUUID(),
      }),
    onSuccess: async (res) => {
      setFeedback(`Reservation hold created (${res.status}). Awaiting independent donor decision.`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['reservations'] }),
        queryClient.invalidateQueries({ queryKey: ['matches'] }),
        queryClient.invalidateQueries({ queryKey: ['listings'] }),
      ]);
    },
    onError: (err) => {
      setFeedback(err instanceof ApiClientError ? err.message : 'Unable to request reservation');
    },
  });

  const receiptMutation = useMutation({
    mutationFn: ({
      reservationId,
      receivedQuantity,
      notes,
    }: {
      reservationId: string;
      receivedQuantity: number;
      notes?: string;
    }) => api.confirmReceipt(reservationId, { receivedQuantity, notes }),
    onSuccess: async (res) => {
      setFeedback(
        res.discrepancyFlag
          ? `Receipt recorded with discrepancy (${res.reservationStatus}). Unreceived remainder (${res.unreceivedRemainder} ${res.unit}) stays unavailable.`
          : `Final receipt confirmed (${res.reservationStatus}): ${res.receivedQuantity} ${res.unit}.`,
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['reservations'] }),
        queryClient.invalidateQueries({ queryKey: ['reports', 'impact'] }),
      ]);
    },
    onError: (err) => {
      setFeedback(err instanceof ApiClientError ? err.message : 'Unable to confirm receipt');
    },
  });

  const agentRunMutation = useMutation({
    mutationFn: () =>
      api.startAgentRun({ prompt: trimmedAgentPrompt }),
    onSuccess: (run) => {
      setAgentRun(run);
      setFeedback(
        run.status === 'AWAITING_CONFIRMATION'
          ? 'Agent completed its advisory plan. Review the preview and explicitly confirm before any write.'
          : `Agent run status: ${run.status}`,
      );
    },
    onError: (err) => {
      setFeedback(err instanceof ApiClientError ? err.message : 'Unable to start the Agent');
    },
  });

  const agentConfirmMutation = useMutation({
    mutationFn: ({
      runId,
      listingId,
      requestedQuantity,
      unit,
    }: {
      runId: string;
      listingId: string;
      requestedQuantity: number;
      unit: 'KG' | 'UNIT';
    }) =>
      api.confirmAgentRun({
        runId,
        listingId,
        requestedQuantity,
        unit,
        idempotencyKey: crypto.randomUUID(),
        confirmed: true,
      }),
    onSuccess: async (result) => {
      setAgentRun(result.run);
      setFeedback(
        `Reservation request created with status ${result.status}. The donor still has to approve or reject independently.`,
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['reservations'] }),
        queryClient.invalidateQueries({ queryKey: ['matches'] }),
        queryClient.invalidateQueries({ queryKey: ['listings'] }),
      ]);
    },
    onError: (err) => {
      setFeedback(err instanceof ApiClientError ? err.message : 'Unable to confirm the Agent plan');
    },
  });

  return (
    <div>
      <OrganizationProfileCard />
      <ImpactSummaryCard />

      {feedback && (
        <div role="status" style={{ padding: '0.75rem', background: '#f0fdf4', border: '1px solid #86efac', borderRadius: 6, marginBottom: '1rem' }}>
          {feedback}
        </div>
      )}

      <section
        aria-labelledby="ngo-capabilities-heading"
        style={{ border: '1px solid #d4d4d8', borderRadius: 8, padding: '1rem', marginBottom: '1.5rem' }}
      >
        <h3 id="ngo-capabilities-heading">Recipient Capabilities &amp; Capacities</h3>
        {capabilitiesQuery.isLoading && <p>Loading capabilities...</p>}
        {capabilitiesQuery.data && (
          <div>
            <p style={{ margin: '0.25rem 0' }}>
              Storage supported:{' '}
              {[
                capabilitiesQuery.data.supportsAmbient ? 'AMBIENT' : null,
                capabilitiesQuery.data.supportsChilled ? 'CHILLED' : null,
                capabilitiesQuery.data.supportsFrozen ? 'FROZEN' : null,
              ]
                .filter(Boolean)
                .join(', ') || 'None'}
            </p>
            {capabilitiesQuery.data.capacities.length > 0 ? (
              <ul>
                {capabilitiesQuery.data.capacities.map((c) => (
                  <li key={`${c.categoryId}-${c.unit}`}>
                    {c.categoryName ?? c.categoryCode ?? c.categoryId}: max {c.maxCapacity} {c.unit}
                  </li>
                ))}
              </ul>
            ) : (
              <p>No category capacities configured yet.</p>
            )}
          </div>
        )}
      </section>

      <section
        aria-labelledby="agent-preview-heading"
        style={{ border: '1px dashed #a1a1aa', borderRadius: 8, padding: '1rem', marginBottom: '1.5rem' }}
      >
        <h3 id="agent-preview-heading">Agent Preview &amp; Human Confirmation</h3>
        <p style={{ margin: '0.25rem 0', fontSize: '0.9rem' }}>
          The Agent discovers MCP tools at runtime, reviews eligible surplus, checks capacity, and prepares an
          advisory split. No reservation is created until you explicitly click Confirm.
        </p>
        <label htmlFor="agent-prompt" style={{ display: 'block', fontWeight: 600, margin: '0.75rem 0 0.25rem' }}>
          Your request
        </label>
        <textarea
          id="agent-prompt"
          value={agentPrompt}
          onChange={(event) => setAgentPrompt(event.target.value)}
          maxLength={AGENT_PROMPT_MAX_LENGTH}
          rows={3}
          disabled={agentRunMutation.isPending}
          style={{ width: '100%', boxSizing: 'border-box', font: 'inherit', padding: '0.5rem' }}
        />
        <p style={{ margin: '0.25rem 0 0.5rem', fontSize: '0.85rem', color: '#52525b' }}>
          For example: “Find 50 units of bread for my NGO and propose a plan.” The Agent runs on a small model, so
          one request can take several minutes.
        </p>
        <button
          type="button"
          onClick={() => agentRunMutation.mutate()}
          disabled={
            agentRunMutation.isPending ||
            agentConfirmMutation.isPending ||
            trimmedAgentPrompt.length < AGENT_PROMPT_MIN_LENGTH
          }
        >
          Ask Agent
        </button>
        {agentRunMutation.isPending && <p>Agent is working through its bounded tool-calling loop...</p>}

        {agentRun && (
          <div style={{ marginTop: '1rem' }}>
            <p style={{ margin: '0.25rem 0' }}>
              Run status: <strong>{agentRun.status}</strong>
            </p>

            <details>
              <summary>Show Agent tool trace</summary>
              <ol style={{ fontSize: '0.85rem' }}>
                {agentRun.toolCalls.map((call, index) => (
                  <li key={`${call.toolName}-${index}`}>
                    <strong>{call.toolName}</strong> — {call.resultSummary}
                  </li>
                ))}
              </ol>
            </details>

            {agentRun.preview && (
              <div style={{ marginTop: '0.75rem' }}>
                <p role="alert" style={{ background: '#fef2f2', border: '1px solid #fca5a5', padding: '0.5rem', borderRadius: 6 }}>
                  {agentRun.preview.warning}
                </p>
                <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: '0.5rem' }}>
                  {agentRun.preview.items.map((item) => (
                    <li
                      key={item.listingId}
                      style={{ border: '1px solid #a1a1aa', borderRadius: 6, padding: '0.5rem' }}
                    >
                      <strong>{item.listingTitle}</strong> — {item.proposedQuantity} {item.unit}
                      <div style={{ fontSize: '0.85rem' }}>
                        Donor: {item.donorOrgName} • Available: {item.availableQuantity} {item.unit} • Deadline:{' '}
                        {new Date(item.expiresAt).toLocaleString()}
                      </div>
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  onClick={() => {
                    const item = agentRun.preview?.items[0];
                    if (!item) return;
                    agentConfirmMutation.mutate({
                      runId: agentRun.id,
                      listingId: item.listingId,
                      requestedQuantity: item.proposedQuantity,
                      unit: item.unit,
                    });
                  }}
                  disabled={
                    agentConfirmMutation.isPending ||
                    agentRun.status !== 'AWAITING_CONFIRMATION'
                  }
                >
                  Confirm Reservation Request
                </button>
              </div>
            )}

            {agentRun.reservation && (
              <p style={{ marginTop: '0.5rem' }}>
                Reservation request created for <strong>{agentRun.reservation.listingTitle}</strong> with status{' '}
                <strong>{agentRun.reservation.status}</strong>. The donor still has to approve or reject it
                independently.
              </p>
            )}
          </div>
        )}
      </section>

      <section aria-labelledby="ngo-matches-heading" style={{ marginBottom: '1.5rem' }}>
        <h3 id="ngo-matches-heading">Deterministic Ranked Matches</h3>
        {matchesQuery.isLoading && <p>Computing deterministic matches...</p>}
        {matchesQuery.isError && (
          <p role="alert">
            {matchesQuery.error instanceof ApiClientError
              ? matchesQuery.error.message
              : 'Unable to load match recommendations'}
          </p>
        )}
        {matchesQuery.data && matchesQuery.data.matches.length === 0 && (
          <p>
            No eligible matched listings right now ({matchesQuery.data.excludedCount} excluded by hard eligibility gates).
          </p>
        )}
        {matchesQuery.data && matchesQuery.data.matches.length > 0 && (
          <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: '0.75rem' }}>
            {matchesQuery.data.matches.map((m) => {
              const defaultQty = String(
                Math.min(m.availableQuantity, m.recipientMaxCapacity ?? m.availableQuantity),
              );
              const qtyVal = quantities[m.listingId] ?? defaultQty;
              return (
                <li key={m.listingId} style={{ border: '1px solid #86efac', borderRadius: 8, padding: '0.75rem' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <strong>{m.listingTitle}</strong>
                    <span>
                      Score: <strong>{m.totalScore}</strong> / 100 ({m.scoringVersion})
                    </span>
                  </div>
                  <p style={{ margin: '0.25rem 0', fontSize: '0.9rem' }}>
                    Donor: {m.donorOrgName} • Available: {m.availableQuantity} {m.unit} • Area: {m.serviceAreaName}
                  </p>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', fontSize: '0.8rem', color: '#3f3f46', marginBottom: '0.5rem' }}>
                    {m.factors.map((f) => (
                      <span key={f.factorName} style={{ background: '#f4f4f5', padding: '0.15rem 0.4rem', borderRadius: 4 }}>
                        {f.factorName}: {f.rawScore} ({f.weight}%)
                      </span>
                    ))}
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                    <input
                      type="number"
                      step={m.unit === 'UNIT' ? '1' : '0.001'}
                      value={qtyVal}
                      onChange={(e) => setQuantities((prev) => ({ ...prev, [m.listingId]: e.target.value }))}
                      aria-label={`Requested ${m.unit} for ${m.listingTitle}`}
                      style={{ width: 110 }}
                    />
                    <span>{m.unit}</span>
                    <button
                      type="button"
                      disabled={reserveMutation.isPending}
                      onClick={() =>
                        reserveMutation.mutate({
                          listingId: m.listingId,
                          unit: m.unit,
                          requestedQuantity: Number(qtyVal),
                        })
                      }
                    >
                      Request Reservation Hold
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-labelledby="ngo-reservations-heading" style={{ marginBottom: '1.5rem' }}>
        <h3 id="ngo-reservations-heading">My Reservations</h3>
        {reservationsQuery.isLoading && <p>Loading reservations...</p>}
        {reservationsQuery.data && reservationsQuery.data.reservations.length === 0 && (
          <p>No reservation requests yet.</p>
        )}
        {reservationsQuery.data && reservationsQuery.data.reservations.length > 0 && (
          <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: '0.75rem' }}>
            {reservationsQuery.data.reservations.map((r) => (
              <li key={r.id} style={{ border: '1px solid #d4d4d8', borderRadius: 8, padding: '0.75rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <strong>{r.listingTitle}</strong>
                  <strong>{r.status}</strong>
                </div>
                <p style={{ margin: '0.25rem 0', fontSize: '0.9rem' }}>
                  Donor: {r.donorOrgName} • Requested: {r.requestedQuantity} {r.unit} • Held: {r.heldQuantity} {r.unit}
                </p>
                {r.pickupInstructionsPrivate && (
                  <p style={{ margin: '0.25rem 0', color: '#166534' }}>
                    Pickup Instructions: {r.pickupInstructionsPrivate}
                  </p>
                )}
                {r.status === 'APPROVED' && (
                  <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center', marginTop: '0.5rem' }}>
                    <label style={{ fontSize: '0.85rem' }}>
                      Actual received ({r.unit}):{' '}
                      <input
                        type="number"
                        step={r.unit === 'UNIT' ? '1' : '0.001'}
                        value={receiptInputs[r.id]?.received ?? String(r.heldQuantity)}
                        onChange={(e) =>
                          setReceiptInputs((prev) => ({
                            ...prev,
                            [r.id]: {
                              received: e.target.value,
                              notes: prev[r.id]?.notes ?? '',
                            },
                          }))
                        }
                        style={{ width: 95 }}
                      />
                    </label>
                    <input
                      type="text"
                      placeholder="Receipt notes (optional)"
                      value={receiptInputs[r.id]?.notes ?? ''}
                      onChange={(e) =>
                        setReceiptInputs((prev) => ({
                          ...prev,
                          [r.id]: {
                            received: prev[r.id]?.received ?? String(r.heldQuantity),
                            notes: e.target.value,
                          },
                        }))
                      }
                    />
                    <button
                      type="button"
                      disabled={receiptMutation.isPending}
                      onClick={() => {
                        const entry = receiptInputs[r.id];
                        receiptMutation.mutate({
                          reservationId: r.id,
                          receivedQuantity: Number(entry?.received ?? r.heldQuantity),
                          notes: entry?.notes || undefined,
                        });
                      }}
                    >
                      Confirm Final Receipt
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="ngo-listings-heading">
        <h3 id="ngo-listings-heading">All Published Surplus Listings</h3>
        {listingsQuery.isLoading && <p>Loading listings...</p>}
        {listingsQuery.isError && (
          <p role="alert">
            {listingsQuery.error instanceof ApiClientError
              ? listingsQuery.error.message
              : 'Unable to load listings'}
          </p>
        )}
        {listingsQuery.data && listingsQuery.data.listings.length === 0 && (
          <p>No published surplus listings currently available.</p>
        )}
        {listingsQuery.data && listingsQuery.data.listings.length > 0 && (
          <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: '0.75rem' }}>
            {listingsQuery.data.listings.map((item) => (
              <li key={item.id} style={{ border: '1px solid #e4e4e7', borderRadius: 8, padding: '0.75rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <strong>{item.title}</strong>
                  <span>
                    {item.availableQuantity} {item.unit}
                  </span>
                </div>
                <p style={{ margin: '0.25rem 0', fontSize: '0.9rem' }}>
                  Donor: {item.donorOrgName} • Category: {item.categoryName} ({item.storageType}) • Area:{' '}
                  {item.serviceAreaName}
                </p>
                <small style={{ color: '#52525b' }}>
                  Pickup Window: {new Date(item.pickupWindowStart).toLocaleString()} –{' '}
                  {new Date(item.pickupWindowEnd).toLocaleString()}
                </small>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
