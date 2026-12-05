// Who is logged in, and what they may do. The API is the real gate; this only hides what would be refused.
import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from './api/client.ts';
import type { Me, Permission } from './api/types.ts';

interface AuthValue {
  me: Me | null;
  loading: boolean;
  can: (p: Permission) => boolean;
  refresh: () => Promise<unknown>;
  signOut: () => Promise<void>;
}

const Ctx = createContext<AuthValue | null>(null);

export function useAuth(): AuthValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
}

/** The logged-in user; only call this below the login gate. */
export function useMe(): Me {
  const { me } = useAuth();
  if (!me) throw new Error('useMe without a session');
  return me;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        return await api.get<Me>('/auth/me');
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return null;
        throw err;
      }
    },
    staleTime: 5 * 60_000,
    retry: (n, err) => !(err instanceof ApiError && err.status < 500) && n < 2,
  });

  // any 401 from another call means the session ended (logged out elsewhere, expired): back to login
  useEffect(() => {
    const onOut = () => {
      qc.setQueryData(['me'], null);
      qc.removeQueries({ predicate: (x) => x.queryKey[0] !== 'me' });
    };
    const onPw = () => void qc.invalidateQueries({ queryKey: ['me'] });
    window.addEventListener('el:unauthenticated', onOut);
    window.addEventListener('el:password-required', onPw);
    return () => {
      window.removeEventListener('el:unauthenticated', onOut);
      window.removeEventListener('el:password-required', onPw);
    };
  }, [qc]);

  const me = q.data ?? null;
  const value: AuthValue = {
    me,
    loading: q.isLoading,
    can: (p) => !!me && me.permissions.includes(p),
    refresh: () => qc.invalidateQueries({ queryKey: ['me'] }),
    signOut: async () => {
      try {
        await api.post('/auth/logout');
      } finally {
        qc.clear();
        qc.setQueryData(['me'], null);
      }
    },
  };
  if (q.isError && !me) {
    return (
      <div className="center-screen">
        <div style={{ textAlign: 'center', maxWidth: 420, padding: 20 }}>
          <p style={{ color: 'var(--ink)', fontWeight: 600, marginBottom: 6 }}>Cannot reach the server.</p>
          <p>{(q.error as Error).message}</p>
          <button className="btn btn-secondary" style={{ marginTop: 14 }} onClick={() => void q.refetch()}>
            Try again
          </button>
        </div>
      </div>
    );
  }
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
