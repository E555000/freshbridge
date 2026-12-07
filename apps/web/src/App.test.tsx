import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useEffect } from 'react';
import { App } from './App.js';
import { AuthProvider, useAuth } from './lib/auth/authContext.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('FreshBridge Web App', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    document.cookie = '';
  });

  it('renders login screen when unauthenticated and keeps access token out of persistent storage', async () => {
    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Sign in to FreshBridge' })).toBeTruthy();
    });
    expect(screen.getByRole('heading', { name: 'FreshBridge' })).toBeTruthy();
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it('coalesces concurrent refresh calls into one rotation request', async () => {
    document.cookie = 'fb.csrf=csrf-bootstrap';
    const refreshMock = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return jsonResponse({
        accessToken: 'access-token-single-flight',
        tokenType: 'Bearer',
        expiresIn: 600,
        csrfToken: 'csrf-rotated',
        user: {
          id: '20000000-0000-4000-8000-000000000001',
          email: 'donor@freshmart.example',
          fullName: 'Synthetic Donor',
          isPlatformAdmin: false,
        },
        activeOrganization: {
          id: '10000000-0000-4000-8000-000000000001',
          name: 'FreshMart Grocer',
          orgType: 'BUSINESS',
          status: 'ACTIVE',
          verificationStatus: 'VERIFIED',
          role: 'OWNER',
        },
      });
    });
    vi.stubGlobal('fetch', refreshMock);

    function ConcurrentRefreshConsumer() {
      const { refreshSession } = useAuth();
      useEffect(() => {
        void Promise.all([refreshSession(), refreshSession(), refreshSession()]);
      }, [refreshSession]);
      return null;
    }

    render(
      <AuthProvider>
        <ConcurrentRefreshConsumer />
      </AuthProvider>,
    );

    await waitFor(() => expect(refreshMock).toHaveBeenCalledTimes(1));
  });

  it('does not expose the previous account’s cached data after account switching', async () => {
    let activeAccount: 'DONOR' | 'NGO' = 'DONOR';
    const donorOrgId = '10000000-0000-4000-8000-000000000001';
    const ngoOrgId = '10000000-0000-4000-8000-000000000003';

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';

      if (url === '/api/v1/auth/login' && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { email: string };
        activeAccount = body.email.includes('hopekitchen') ? 'NGO' : 'DONOR';
        const orgId = activeAccount === 'DONOR' ? donorOrgId : ngoOrgId;
        return jsonResponse({
          accessToken: `access-${activeAccount}`,
          tokenType: 'Bearer',
          expiresIn: 600,
          csrfToken: `csrf-${activeAccount}`,
          user: {
            id: activeAccount === 'DONOR' ? '20000000-0000-4000-8000-000000000001' : '20000000-0000-4000-8000-000000000003',
            email: body.email,
            fullName: activeAccount === 'DONOR' ? 'Synthetic Donor' : 'Synthetic NGO',
            isPlatformAdmin: false,
          },
          activeOrganization: {
            id: orgId,
            name: activeAccount === 'DONOR' ? 'FreshMart Grocer' : 'Hope Kitchen NGO',
            orgType: activeAccount === 'DONOR' ? 'BUSINESS' : 'NGO',
            status: 'ACTIVE',
            verificationStatus: 'VERIFIED',
            role: activeAccount === 'DONOR' ? 'OWNER' : 'OPERATOR',
          },
        });
      }
      if (url === '/api/v1/auth/logout') return jsonResponse({}, 204);
      if (url === '/api/v1/organizations/me') {
        return jsonResponse({
          id: activeAccount === 'DONOR' ? donorOrgId : ngoOrgId,
          name: activeAccount === 'DONOR' ? 'FreshMart Grocer' : 'Hope Kitchen NGO',
          orgType: activeAccount === 'DONOR' ? 'BUSINESS' : 'NGO',
          status: 'ACTIVE',
          verificationStatus: 'VERIFIED',
          serviceAreaId: 'aaaaaaaa-0000-4000-8000-000000000001',
          serviceAreaCode: 'AREA-CENTRAL',
          serviceAreaName: 'Central District',
          role: activeAccount === 'DONOR' ? 'OWNER' : 'OPERATOR',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        });
      }
      if (url === '/api/v1/organizations/me/capabilities') {
        return jsonResponse({
          organizationId: ngoOrgId,
          supportsAmbient: true,
          supportsChilled: true,
          supportsFrozen: false,
          pickupWindowStart: '2026-01-01T00:00:00.000Z',
          pickupWindowEnd: '2026-01-02T00:00:00.000Z',
          capacities: [],
        });
      }
      if (url === '/api/v1/catalog/categories') return jsonResponse({ categories: [] });
      if (url === '/api/v1/matches') return jsonResponse({ matches: [], excludedCount: 0 });
      if (url === '/api/v1/reports/impact') {
        return jsonResponse({
          scope: activeAccount,
          organizationId: activeAccount === 'DONOR' ? donorOrgId : ngoOrgId,
          confirmedKg: 0,
          confirmedUnits: 0,
          completedReservations: 0,
          disputedReservations: 0,
          generatedAt: '2026-01-01T00:00:00.000Z',
        });
      }
      if (url === '/api/v1/listings') {
        if (activeAccount === 'NGO') return jsonResponse({ listings: [] });
        return jsonResponse({
          listings: [
            {
              id: '55555555-0000-4000-8000-000000000001',
              donorOrgId: donorOrgId,
              donorOrgName: 'FreshMart Grocer',
              categoryId: 'bbbbbbbb-0000-4000-8000-000000000001',
              categoryCode: 'PRODUCE',
              categoryName: 'Fresh Produce',
              serviceAreaId: 'aaaaaaaa-0000-4000-8000-000000000001',
              serviceAreaCode: 'AREA-CENTRAL',
              serviceAreaName: 'Central District',
              title: 'DONOR-ONLY-LISTING',
              description: '',
              storageType: 'AMBIENT',
              unit: 'KG',
              totalQuantity: 20,
              availableQuantity: 20,
              pickupWindowStart: '2026-01-01T00:00:00.000Z',
              pickupWindowEnd: '2026-01-02T00:00:00.000Z',
              expiresAt: '2026-01-03T00:00:00.000Z',
              status: 'PUBLISHED',
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            },
          ],
        });
      }
      if (url === '/api/v1/reservations') return jsonResponse({ reservations: [] });
      return jsonResponse({ error: { code: 'NOT_FOUND', message: 'not found', requestId: 'test' } }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sign in to FreshBridge' })).toBeTruthy());

    const signIn = async (email: string) => {
      fireEvent.change(screen.getByLabelText('Email'), { target: { value: email } });
      fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'FreshBridge!Demo2026' } });
      fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
    };

    await signIn('donor@freshmart.example');
    await waitFor(() => expect(screen.getByText('DONOR-ONLY-LISTING')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'Sign Out' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Sign in to FreshBridge' })).toBeTruthy());

    await signIn('ngo@hopekitchen.example');
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Deterministic Ranked Matches' })).toBeTruthy(),
    );
    expect(screen.queryByText('DONOR-ONLY-LISTING')).toBeNull();
  });
});
