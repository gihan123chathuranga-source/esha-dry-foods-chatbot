'use client';

import React, { useEffect, useState, useCallback } from 'react';
import Link from 'next/link';
import { DashboardShell } from '@/components/DashboardShell';
import { useApp } from '@/components/AppProvider';
import { apiFetch } from '@/lib/api';
import {
  Users,
  Send,
  AlertCircle,
  Clock,
  ShieldCheck,
  ShieldAlert,
  Wifi,
  WifiOff,
  QrCode,
  Activity,
  Database,
  ArrowRight
} from 'lucide-react';

interface DashboardStats {
  contacts: { total: number; opted_in: number; opted_out: number; pending: number };
  messages: { total_sent: number; total_failed: number; total_inbound: number };
  pendingQueue: number;
  quota: {
    sent_today: number;
    daily_limit: number;
    daily_remaining: number;
    sent_last_hour: number;
    hourly_limit: number;
    hourly_remaining: number;
    min_interval_seconds: number;
  };
  safety: {
    is_halted: number;
    halt_reason: string;
    consecutive_failures: number;
    queue_paused: number;
  };
}

export default function OverviewPage() {
  const { whatsappStatus, activities, refreshTick, safetyState } = useApp();
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [actionMsg, setActionMsg] = useState('');

  const loadStats = useCallback(async () => {
    try {
      const data = await apiFetch<DashboardStats>('/api/safety/dashboard-stats');
      setStats(data);
    } catch {
      // ignore transient error
    }
  }, []);

  useEffect(() => {
    loadStats();
  }, [loadStats, refreshTick]);

  const handleConnect = async () => {
    setActionMsg('');
    try {
      await apiFetch('/api/whatsapp/connect', { method: 'POST' });
      setActionMsg('Initializing WhatsApp session...');
    } catch (err: any) {
      setActionMsg(err.message);
    }
  };

  const handleBackup = async () => {
    setActionMsg('');
    try {
      const res = await apiFetch<{ backup: { filename: string } }>('/api/safety/backups', {
        method: 'POST'
      });
      setActionMsg(`Backup created: ${res.backup.filename}`);
    } catch (err: any) {
      setActionMsg(err.message);
    }
  };

  const dailyPct = stats
    ? Math.min(100, Math.round((stats.quota.sent_today / Math.max(stats.quota.daily_limit, 1)) * 100))
    : 0;
  const hourlyPct = stats
    ? Math.min(100, Math.round((stats.quota.sent_last_hour / Math.max(stats.quota.hourly_limit, 1)) * 100))
    : 0;

  const isHalted = (safetyState?.is_halted ?? stats?.safety.is_halted ?? 0) === 1;

  return (
    <DashboardShell>
      {actionMsg && (
        <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-sm text-emerald-700 dark:text-emerald-300">
          {actionMsg}
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 text-xs font-medium mb-2">
            <span>Total Contacts</span>
            <Users className="w-4 h-4 text-sky-500" />
          </div>
          <div className="text-2xl font-bold">{stats?.contacts.total ?? 0}</div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            <span className="text-emerald-600 dark:text-emerald-400 font-medium">
              {stats?.contacts.opted_in ?? 0} opted-in
            </span>{' '}
            · {stats?.contacts.opted_out ?? 0} opted-out
          </div>
        </div>

        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 text-xs font-medium mb-2">
            <span>Messages Sent</span>
            <Send className="w-4 h-4 text-emerald-500" />
          </div>
          <div className="text-2xl font-bold">{stats?.messages.total_sent ?? 0}</div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {stats?.messages.total_inbound ?? 0} inbound received
          </div>
        </div>

        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 text-xs font-medium mb-2">
            <span>Failed Messages</span>
            <AlertCircle className="w-4 h-4 text-rose-500" />
          </div>
          <div className="text-2xl font-bold">{stats?.messages.total_failed ?? 0}</div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Consecutive errors: {stats?.safety.consecutive_failures ?? 0}
          </div>
        </div>

        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 text-xs font-medium mb-2">
            <span>Pending Queue</span>
            <Clock className="w-4 h-4 text-amber-500" />
          </div>
          <div className="text-2xl font-bold">{stats?.pendingQueue ?? 0}</div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {stats?.safety.queue_paused ? 'Queue currently paused' : 'Worker active'}
          </div>
        </div>
      </div>

      {/* Middle Grid: Connection + Quota + Safety */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* WhatsApp Connection Card */}
        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-semibold text-sm flex items-center gap-2">
                {whatsappStatus?.status === 'ready' ? (
                  <Wifi className="w-4 h-4 text-emerald-500" />
                ) : (
                  <WifiOff className="w-4 h-4 text-slate-400" />
                )}
                WhatsApp Connection
              </h3>
              <span className="text-[11px] px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-medium">
                {whatsappStatus?.provider || 'web_js'}
              </span>
            </div>

            {whatsappStatus?.status === 'qr_required' && whatsappStatus.qrDataUrl ? (
              <div className="flex flex-col items-center p-3 rounded-xl bg-white border border-slate-200 mb-3">
                <img
                  src={whatsappStatus.qrDataUrl}
                  alt="Scan WhatsApp QR Code"
                  className="w-44 h-44 object-contain"
                />
                <span className="text-xs text-slate-600 mt-2 font-medium">
                  Scan with WhatsApp Linked Devices
                </span>
              </div>
            ) : (
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/60 space-y-1.5 mb-4">
                <div className="text-xs text-slate-500 dark:text-slate-400">Status</div>
                <div className="text-base font-bold capitalize">
                  {whatsappStatus?.status?.replace('_', ' ') || 'Disconnected'}
                </div>
                {whatsappStatus?.account && (
                  <div className="text-xs text-slate-600 dark:text-slate-300">
                    {whatsappStatus.account.pushname} (+{whatsappStatus.account.phone})
                  </div>
                )}
                {whatsappStatus?.lastError && (
                  <div className="text-xs text-rose-500 mt-1">{whatsappStatus.lastError}</div>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            {whatsappStatus?.status !== 'ready' && (
              <button
                onClick={handleConnect}
                disabled={
                  !whatsappStatus ||
                  whatsappStatus.status === 'service_unavailable' ||
                  whatsappStatus.status === 'not_configured'
                }
                className="flex-1 py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition"
              >
                <QrCode className="w-3.5 h-3.5" />
                {whatsappStatus?.status === 'service_unavailable' ? 'QR service unavailable' : 'Connect / QR'}
              </button>
            )}
            <Link
              href="/connection"
              className="py-2 px-3 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-medium flex items-center gap-1 transition"
            >
              Manage <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        </div>

        {/* Daily & Hourly Quota Indicator */}
        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col justify-between">
          <div>
            <h3 className="font-semibold text-sm mb-4">Protective Sending Quotas</h3>

            <div className="space-y-4">
              <div>
                <div className="flex justify-between text-xs mb-1.5">
                  <span className="text-slate-500 dark:text-slate-400">Daily Quota</span>
                  <span className="font-semibold">
                    {stats?.quota.sent_today ?? 0} / {stats?.quota.daily_limit ?? 50}
                  </span>
                </div>
                <div className="h-2.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${
                      dailyPct >= 90 ? 'bg-rose-500' : dailyPct >= 70 ? 'bg-amber-500' : 'bg-emerald-500'
                    }`}
                    style={{ width: `${dailyPct}%` }}
                  />
                </div>
              </div>

              <div>
                <div className="flex justify-between text-xs mb-1.5">
                  <span className="text-slate-500 dark:text-slate-400">Hourly Quota</span>
                  <span className="font-semibold">
                    {stats?.quota.sent_last_hour ?? 0} / {stats?.quota.hourly_limit ?? 15}
                  </span>
                </div>
                <div className="h-2.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${
                      hourlyPct >= 90 ? 'bg-rose-500' : hourlyPct >= 70 ? 'bg-amber-500' : 'bg-sky-500'
                    }`}
                    style={{ width: `${hourlyPct}%` }}
                  />
                </div>
              </div>

              <div className="text-xs text-slate-500 dark:text-slate-400 pt-1">
                Minimum interval enforced: <span className="font-semibold text-slate-700 dark:text-slate-200">{stats?.quota.min_interval_seconds ?? 15}s</span> between messages
              </div>
            </div>
          </div>

          <p className="mt-4 text-[11px] text-amber-700 dark:text-amber-400 bg-amber-500/10 border border-amber-500/20 rounded-xl p-2.5">
            Protective app limits reduce risk but are NOT WhatsApp-approved guarantees against restrictions.
          </p>
        </div>

        {/* Safety Monitoring Panel */}
        <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-semibold text-sm">Safety Monitoring</h3>
              {isHalted ? (
                <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-rose-500/15 text-rose-600 dark:text-rose-400 flex items-center gap-1">
                  <ShieldAlert className="w-3.5 h-3.5" /> Halted
                </span>
              ) : (
                <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5" /> Protected
                </span>
              )}
            </div>

            <ul className="space-y-2 text-xs text-slate-600 dark:text-slate-300">
              <li className="flex items-center justify-between py-1 border-b border-slate-100 dark:border-slate-800">
                <span>Explicit Opt-In Gate</span>
                <span className="text-emerald-600 dark:text-emerald-400 font-semibold">Enforced</span>
              </li>
              <li className="flex items-center justify-between py-1 border-b border-slate-100 dark:border-slate-800">
                <span>Opt-Out Keyword Watch</span>
                <span className="text-emerald-600 dark:text-emerald-400 font-semibold">Active</span>
              </li>
              <li className="flex items-center justify-between py-1 border-b border-slate-100 dark:border-slate-800">
                <span>Duplicate Prevention</span>
                <span className="text-emerald-600 dark:text-emerald-400 font-semibold">Active</span>
              </li>
              <li className="flex items-center justify-between py-1">
                <span>Concurrent Campaigns</span>
                <span className="text-slate-500 font-semibold">Blocked</span>
              </li>
            </ul>
          </div>

          <div className="flex gap-2 mt-4">
            <Link
              href="/safety"
              className="flex-1 py-2 px-3 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-semibold text-center transition"
            >
              Safety Console
            </Link>
            <button
              onClick={handleBackup}
              className="py-2 px-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium flex items-center gap-1.5 cursor-pointer transition"
            >
              <Database className="w-3.5 h-3.5" /> Backup
            </button>
          </div>
        </div>
      </div>

      {/* Real-time Activity Logs */}
      <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h3 className="font-semibold text-sm flex items-center gap-2">
            <Activity className="w-4 h-4 text-emerald-500" />
            Real-Time Activity Logs
          </h3>
          <span className="text-xs text-slate-400">Live via Socket.IO</span>
        </div>
        <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70">
          {activities.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">No activity events recorded yet.</div>
          ) : (
            activities.map((act) => {
              const badgeCls =
                act.level === 'safety' || act.level === 'error'
                  ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                  : act.level === 'warn'
                  ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                  : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400';

              return (
                <div key={act.id} className="px-5 py-3 flex items-start gap-3 text-xs">
                  <span className={`px-2 py-0.5 rounded font-semibold uppercase text-[10px] shrink-0 ${badgeCls}`}>
                    {act.level}
                  </span>
                  <span className="font-mono text-slate-400 shrink-0">{act.category}</span>
                  <span className="text-slate-700 dark:text-slate-200 flex-1">{act.message}</span>
                  <span className="text-slate-400 shrink-0">
                    {new Date(act.created_at.replace(' ', 'T') + 'Z').toLocaleTimeString()}
                  </span>
                </div>
              );
            })
          )}
        </div>
      </div>
    </DashboardShell>
  );
}
