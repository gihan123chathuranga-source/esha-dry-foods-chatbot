'use client';

import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { io, Socket } from 'socket.io-client';
import { REALTIME_BASE, apiFetch, getStoredToken, setStoredToken } from '@/lib/api';
import { ShieldAlert, Lock, UserPlus, LogIn, Sun, Moon } from 'lucide-react';

export interface UserInfo {
  id: number;
  username: string;
  email: string;
  role: string;
}

export interface WhatsAppStatus {
  provider: string;
  isUnofficial: boolean;
  status: string;
  qrDataUrl: string | null;
  account: { pushname?: string; phone?: string; platform?: string; cached?: boolean } | null;
  lastError: string;
  reconnectAttempts: number;
  compatibilityNotice: string;
}

export interface SafetyState {
  is_halted: number;
  halt_reason: string;
  halted_at: string | null;
  consecutive_failures: number;
  queue_paused: number;
  last_sent_at: string | null;
}

export interface ActivityEntry {
  id: number;
  level: 'info' | 'warn' | 'error' | 'safety';
  category: string;
  message: string;
  meta: Record<string, any>;
  created_at: string;
}

interface AppContextValue {
  user: UserInfo | null;
  theme: 'light' | 'dark';
  toggleTheme: () => void;
  logout: () => void;
  whatsappStatus: WhatsAppStatus | null;
  safetyState: SafetyState | null;
  activities: ActivityEntry[];
  refreshTick: number;
  triggerRefresh: () => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [theme, setTheme] = useState<'light' | 'dark'>('dark');
  const [loading, setLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [user, setUser] = useState<UserInfo | null>(null);

  const [whatsappStatus, setWhatsappStatus] = useState<WhatsAppStatus | null>(null);
  const [safetyState, setSafetyState] = useState<SafetyState | null>(null);
  const [activities, setActivities] = useState<ActivityEntry[]>([]);
  const [refreshTick, setRefreshTick] = useState(0);

  // Auth form states
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const triggerRefresh = useCallback(() => {
    setRefreshTick((t) => t + 1);
  }, []);

  useEffect(() => {
    const saved = localStorage.getItem('wa_theme');
    const initial: 'light' | 'dark' = saved === 'light' || saved === 'dark' ? saved : 'dark';
    setTheme(initial);
    document.documentElement.classList.toggle('dark', initial === 'dark');
  }, []);

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    localStorage.setItem('wa_theme', next);
    document.documentElement.classList.toggle('dark', next === 'dark');
  };

  const checkSession = useCallback(async () => {
    try {
      const status = await apiFetch<{ needsSetup: boolean }>('/api/auth/status');
      setNeedsSetup(status.needsSetup);
      if (status.needsSetup) {
        setUser(null);
        setLoading(false);
        return;
      }
      const token = getStoredToken();
      if (!token) {
        setUser(null);
        setLoading(false);
        return;
      }
      const me = await apiFetch<{ user: UserInfo }>('/api/auth/me');
      setUser(me.user);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    checkSession();
    const onUnauthorized = () => setUser(null);
    window.addEventListener('wa:unauthorized', onUnauthorized);
    return () => window.removeEventListener('wa:unauthorized', onUnauthorized);
  }, [checkSession]);

  // Load initial data + wire Socket.IO when authenticated
  useEffect(() => {
    if (!user) return;
    const token = getStoredToken();
    if (!token) return;

    apiFetch<{ activities: ActivityEntry[] }>('/api/safety/activities?limit=50')
      .then((res) => setActivities(res.activities))
      .catch(() => {});

    apiFetch<WhatsAppStatus>('/api/whatsapp/status')
      .then((res) => setWhatsappStatus(res))
      .catch(() => {});

    apiFetch<{ state: SafetyState }>('/api/safety/overview')
      .then((res) => setSafetyState(res.state))
      .catch(() => {});

    const socket: Socket = io(REALTIME_BASE, {
      auth: { token },
      transports: ['websocket', 'polling']
    });

    socket.on('whatsapp:status', (st: WhatsAppStatus) => {
      setWhatsappStatus(st);
    });

    socket.on('safety:state', (st: SafetyState) => {
      setSafetyState(st);
      triggerRefresh();
    });

    socket.on('safety:incident', () => {
      triggerRefresh();
    });

    socket.on('activity:new', (entry: ActivityEntry) => {
      setActivities((prev) => [entry, ...prev].slice(0, 80));
    });

    socket.on('queue:refresh', () => {
      triggerRefresh();
    });

    socket.on('stats:refresh', () => {
      triggerRefresh();
    });

    return () => {
      socket.disconnect();
    };
  }, [user, triggerRefresh]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setSubmitting(true);
    try {
      if (needsSetup) {
        const res = await apiFetch<{ user: UserInfo; token: string }>('/api/auth/setup', {
          method: 'POST',
          body: JSON.stringify({ username, email, password })
        });
        setStoredToken(res.token);
        setNeedsSetup(false);
        setUser(res.user);
      } else {
        const res = await apiFetch<{ user: UserInfo; token: string }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ username, password })
        });
        setStoredToken(res.token);
        setUser(res.user);
      }
      setPassword('');
    } catch (err: any) {
      setAuthError(err.message || 'Authentication failed');
    } finally {
      setSubmitting(false);
    }
  };

  const logout = () => {
    setStoredToken('');
    setUser(null);
    setWhatsappStatus(null);
    setActivities([]);
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950">
        <div className="flex flex-col items-center gap-3">
          <div className="w-10 h-10 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin" />
          <p className="text-sm text-slate-500 dark:text-slate-400">Loading WhatsApp Safety Console...</p>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-gradient-to-br from-slate-100 via-white to-emerald-50 dark:from-slate-950 dark:via-slate-900 dark:to-emerald-950/30">
        <button
          onClick={toggleTheme}
          className="fixed top-4 right-4 p-2.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 shadow-sm hover:scale-105 transition"
          title="Toggle Dark / Light Mode"
        >
          {theme === 'dark' ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4 text-slate-700" />}
        </button>

        <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl p-7">
          <div className="flex items-center gap-3 mb-5">
            <div className="w-11 h-11 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
              <Lock className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight">
                {needsSetup ? 'Initial Admin Setup' : 'WhatsApp Safety Console'}
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {needsSetup
                  ? 'Create the first administrator account to secure your system'
                  : 'Sign in to manage contacts, queues, and account safety'}
              </p>
            </div>
          </div>

          <div className="mb-5 p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs text-amber-800 dark:text-amber-300 flex gap-2.5">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              Built-in consent & rate protection reduces risk, but WhatsApp Web.js is unofficial and cannot guarantee immunity from bans.
            </span>
          </div>

          {authError && (
            <div className="mb-4 p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 text-sm text-rose-600 dark:text-rose-400">
              {authError}
            </div>
          )}

          <form onSubmit={handleAuthSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                {needsSetup ? 'Admin Username' : 'Username or Email'}
              </label>
              <input
                type="text"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="admin"
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            {needsSetup && (
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Admin Email
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="admin@company.com"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Password {needsSetup && <span className="text-slate-400">(min 8 chars)</span>}
              </label>
              <input
                type="password"
                required
                minLength={needsSetup ? 8 : 1}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white font-semibold text-sm flex items-center justify-center gap-2 transition cursor-pointer"
            >
              {needsSetup ? <UserPlus className="w-4 h-4" /> : <LogIn className="w-4 h-4" />}
              {submitting ? 'Processing...' : needsSetup ? 'Create Administrator' : 'Sign In'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <AppContext.Provider
      value={{
        user,
        theme,
        toggleTheme,
        logout,
        whatsappStatus,
        safetyState,
        activities,
        refreshTick,
        triggerRefresh
      }}
    >
      {children}
    </AppContext.Provider>
  );
}
