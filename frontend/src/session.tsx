import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, configureAuth } from './api/client';
import type { Me } from './api/types';

const KEY = 'gifgooder.token';

const readStored = () => {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
};
const writeStored = (v: string | null) => {
  try {
    if (v) localStorage.setItem(KEY, v);
    else localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable: the session just won't survive a reload */
  }
};

interface Session {
  status: 'checking' | 'anonymous' | 'ready';
  me: Me | null;
  isAdmin: boolean;
  /** Verify a pasted JWT against the server and, if valid, start the session. Throws on failure. */
  login: (token: string) => Promise<void>;
  logout: () => void;
}

const Ctx = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Session['status']>('checking');
  const [me, setMe] = useState<Me | null>(null);

  const logout = useCallback(() => {
    configureAuth(null);
    writeStored(null);
    setMe(null);
    setStatus('anonymous');
  }, []);

  const login = useCallback(
    async (token: string) => {
      configureAuth(token.trim());
      try {
        const who = await api.me();
        writeStored(token.trim());
        configureAuth(token.trim(), logout); // from now on a 401 ends the session
        setMe(who);
        setStatus('ready');
      } catch (err) {
        configureAuth(null);
        throw err;
      }
    },
    [logout],
  );

  useEffect(() => {
    const stored = readStored();
    if (!stored) return setStatus('anonymous');
    login(stored).catch(() => {
      writeStored(null);
      setStatus('anonymous');
    });
  }, [login]);

  const value = useMemo<Session>(
    () => ({ status, me, isAdmin: me?.role === 'admin', login, logout }),
    [status, me, login, logout],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): Session {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useSession outside SessionProvider');
  return ctx;
}
