import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useMemo } from 'react';
import { LoginPage } from './features/auth/LoginPage.js';
import { AdminDashboard } from './features/admin/AdminDashboard.js';
import { DonorDashboard } from './features/listings/DonorDashboard.js';
import { NgoBrowseDashboard } from './features/listings/NgoBrowseDashboard.js';
import { AuthProvider, useAuth } from './lib/auth/authContext.js';

function WorkspaceRouter({ queryClient }: { queryClient: QueryClient }) {
  const { user, activeOrganization, isBootstrapping, logout } = useAuth();

  const principalKey = user
    ? `${user.id}:${activeOrganization?.id ?? 'platform-admin'}`
    : 'anonymous';

  useEffect(() => {
    // Protected query data must never survive a logout/login boundary or an
    // organization/principal change. React Query keeps its cache outside component state.
    queryClient.clear();
  }, [queryClient, principalKey]);

  if (isBootstrapping) {
    return <p>Restoring secure session...</p>;
  }

  return (
    <div>
      <header
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          borderBottom: '1px solid #e4e4e7',
          paddingBottom: '0.75rem',
          marginBottom: '1.5rem',
        }}
      >
        <div>
          <h1 style={{ margin: 0 }}>FreshBridge</h1>
          <small style={{ color: '#52525b' }}>
            Business-to-Verified-NGO Surplus Food Redistribution
          </small>
        </div>
        {user && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <span>
              {user.fullName} ({activeOrganization ? activeOrganization.orgType : 'ADMIN'})
            </span>
            <button type="button" onClick={() => void logout()}>
              Sign Out
            </button>
          </div>
        )}
      </header>

      {!user && <LoginPage />}
      {user && user.isPlatformAdmin && <AdminDashboard />}
      {user && !user.isPlatformAdmin && activeOrganization?.orgType === 'BUSINESS' && (
        <DonorDashboard />
      )}
      {user && !user.isPlatformAdmin && activeOrganization?.orgType === 'NGO' && (
        <NgoBrowseDashboard />
      )}
    </div>
  );
}

export function App() {
  const queryClient = useMemo(() => new QueryClient(), []);

  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <main style={{ fontFamily: 'system-ui, sans-serif', maxWidth: 880, margin: '2rem auto', padding: '0 1rem' }}>
          <WorkspaceRouter queryClient={queryClient} />
        </main>
      </AuthProvider>
    </QueryClientProvider>
  );
}
