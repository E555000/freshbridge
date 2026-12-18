import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
vi.mock('../../lib/auth/authContext.js', () => ({
  ApiClientError: class ApiClientError extends Error {},
  useAuth: () => ({ apiFetch }),
}));
vi.mock('../organizations/OrganizationProfileCard.js', () => ({ OrganizationProfileCard: () => null }));
vi.mock('../reports/ImpactSummaryCard.js', () => ({ ImpactSummaryCard: () => null }));

const { NgoBrowseDashboard } = await import('./NgoBrowseDashboard.js');

function renderDashboard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NgoBrowseDashboard />
    </QueryClientProvider>,
  );
}

describe('Agent request box', () => {
  afterEach(() => {
    cleanup();
    apiFetch.mockReset();
  });

  it('sends the question the user typed', async () => {
    apiFetch.mockImplementation(async (path: string) => {
      if (path === '/api/v1/agent/runs') return { id: 'run-1', status: 'COMPLETED', toolCalls: [], preview: null };
      return { matches: [], listings: [], reservations: [], capacities: [] };
    });
    renderDashboard();

    const box = screen.getByLabelText('Your request');
    fireEvent.change(box, { target: { value: '  Find 50 units of bread for my NGO.  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask Agent' }));

    await waitFor(() => {
      const call = apiFetch.mock.calls.find(([path]) => path === '/api/v1/agent/runs');
      expect(call && JSON.parse(call[1].body)).toEqual({ prompt: 'Find 50 units of bread for my NGO.' });
    });
  });

  it('does not send a request that is too short', () => {
    apiFetch.mockResolvedValue({ matches: [], listings: [], reservations: [], capacities: [] });
    renderDashboard();

    fireEvent.change(screen.getByLabelText('Your request'), { target: { value: ' a ' } });
    expect((screen.getByRole('button', { name: 'Ask Agent' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
