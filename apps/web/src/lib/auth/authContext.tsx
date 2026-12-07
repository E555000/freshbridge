import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type {
  AuthOrgSummary,
  AuthTokenResponse,
  AuthUserSummary,
  ErrorEnvelope,
  LoginRequest,
} from '@freshbridge/contracts';

interface AuthState {
  user: AuthUserSummary | null;
  activeOrganization: AuthOrgSummary | null;
  accessToken: string | null;
  csrfToken: string | null;
  isBootstrapping: boolean;
}

interface AuthContextValue extends AuthState {
  login: (credentials: LoginRequest) => Promise<void>;
  logout: () => Promise<void>;
  refreshSession: () => Promise<string | null>;
  apiFetch: <T>(path: string, init?: RequestInit) => Promise<T>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function readCsrfCookie(): string | null {
  if (typeof document === 'undefined') return null;
  const cookies = document.cookie.split(';').map((c) => c.trim());
  for (const cookie of cookies) {
    if (cookie.startsWith('__Host-fb.csrf=') || cookie.startsWith('fb.csrf=')) {
      const idx = cookie.indexOf('=');
      return decodeURIComponent(cookie.slice(idx + 1));
    }
  }
  return null;
}

export class ApiClientError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  // Access JWT is kept strictly in React memory state (never localStorage/sessionStorage).
  const [state, setState] = useState<AuthState>({
    user: null,
    activeOrganization: null,
    accessToken: null,
    csrfToken: null,
    isBootstrapping: true,
  });

  const tokenRef = useRef<string | null>(null);
  const csrfRef = useRef<string | null>(null);
  const refreshPromiseRef = useRef<Promise<string | null> | null>(null);

  const applyAuth = useCallback((data: AuthTokenResponse | null) => {
    if (!data) {
      tokenRef.current = null;
      csrfRef.current = null;
      setState({
        user: null,
        activeOrganization: null,
        accessToken: null,
        csrfToken: null,
        isBootstrapping: false,
      });
      return;
    }
    tokenRef.current = data.accessToken;
    csrfRef.current = data.csrfToken;
    setState({
      user: data.user,
      activeOrganization: data.activeOrganization,
      accessToken: data.accessToken,
      csrfToken: data.csrfToken,
      isBootstrapping: false,
    });
  }, []);

  const refreshSession = useCallback(async (): Promise<string | null> => {
    // Single-flight refresh: concurrent 401 responses and React Strict Mode effects must
    // share one rotation request. Issuing two refreshes with the same cookie would trigger
    // backend refresh-token reuse detection and revoke the entire session.
    if (refreshPromiseRef.current) {
      return refreshPromiseRef.current;
    }

    const refreshPromise = (async (): Promise<string | null> => {
      const csrf = csrfRef.current ?? readCsrfCookie();
      if (!csrf) {
        applyAuth(null);
        return null;
      }

      try {
        const res = await fetch('/api/v1/auth/refresh', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'x-csrf-token': csrf,
          },
        });
        if (!res.ok) {
          applyAuth(null);
          return null;
        }
        const data = (await res.json()) as AuthTokenResponse;
        applyAuth(data);
        return data.accessToken;
      } catch {
        applyAuth(null);
        return null;
      }
    })();

    refreshPromiseRef.current = refreshPromise;
    try {
      return await refreshPromise;
    } finally {
      if (refreshPromiseRef.current === refreshPromise) {
        refreshPromiseRef.current = null;
      }
    }
  }, [applyAuth]);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  const login = useCallback(
    async (credentials: LoginRequest) => {
      const res = await fetch('/api/v1/auth/login', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(credentials),
      });

      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as ErrorEnvelope | null;
        throw new ApiClientError(
          res.status,
          errBody?.error?.code ?? 'LOGIN_FAILED',
          errBody?.error?.message ?? 'Invalid email or password',
        );
      }

      const data = (await res.json()) as AuthTokenResponse;
      applyAuth(data);
    },
    [applyAuth],
  );

  const logout = useCallback(async () => {
    let accessToken = tokenRef.current;
    if (!accessToken) {
      accessToken = await refreshSession();
    }

    const csrf = csrfRef.current ?? readCsrfCookie();
    if (accessToken && csrf) {
      await fetch('/api/v1/auth/logout', {
        method: 'POST',
        credentials: 'include',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'x-csrf-token': csrf,
        },
      }).catch(() => {});
    }
    applyAuth(null);
  }, [applyAuth, refreshSession]);

  const apiFetch = useCallback(
    async <T,>(path: string, init: RequestInit = {}): Promise<T> => {
      const makeRequest = async (token: string | null) => {
        const headers = new Headers(init.headers);
        if (token) {
          headers.set('Authorization', `Bearer ${token}`);
        }
        if (init.body && !headers.has('Content-Type')) {
          headers.set('Content-Type', 'application/json');
        }
        return fetch(path, {
          ...init,
          credentials: 'include',
          headers,
        });
      };

      let res = await makeRequest(tokenRef.current);
      if (res.status === 401 && tokenRef.current) {
        const refreshed = await refreshSession();
        if (refreshed) {
          res = await makeRequest(refreshed);
        }
      }

      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as ErrorEnvelope | null;
        throw new ApiClientError(
          res.status,
          errBody?.error?.code ?? 'REQUEST_FAILED',
          errBody?.error?.message ?? `Request failed (${res.status})`,
        );
      }

      if (res.status === 204) {
        return undefined as T;
      }
      return (await res.json()) as T;
    },
    [refreshSession],
  );

  return (
    <AuthContext.Provider
      value={{
        ...state,
        login,
        logout,
        refreshSession,
        apiFetch,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
