'use client';

import React, { useState } from 'react';
import { DashboardShell } from '@/components/DashboardShell';
import { useApp } from '@/components/AppProvider';
import { apiFetch } from '@/lib/api';
import { QrCode, RefreshCw, Unplug, LogOut, ShieldAlert, CheckCircle2, Lock } from 'lucide-react';

export default function ConnectionPage() {
  const { whatsappStatus } = useApp();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');

  const callAction = async (endpoint: string, label: string) => {
    setBusy(true);
    setFeedback('');
    try {
      await apiFetch(endpoint, { method: 'POST' });
      setFeedback(`${label} triggered.`);
    } catch (err: any) {
      setFeedback(err.message || 'Action failed');
    } finally {
      setBusy(false);
    }
  };

  const st = whatsappStatus?.status || 'disconnected';

  return (
    <DashboardShell>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* QR & Live Connection Card */}
        <div className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-5">
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-lg font-bold">WhatsApp Session & QR Code</h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Scan with WhatsApp → Linked Devices to establish a persistent session.
              </p>
            </div>
            <span className="px-3 py-1 rounded-full text-xs font-semibold capitalize bg-slate-100 dark:bg-slate-800">
              {st.replace('_', ' ')}
            </span>
          </div>

          {feedback && (
            <div className="p-3 rounded-xl bg-sky-500/10 border border-sky-500/25 text-xs text-sky-700 dark:text-sky-300">
              {feedback}
            </div>
          )}

          {st === 'qr_required' && whatsappStatus?.qrDataUrl ? (
            <div className="flex flex-col items-center justify-center p-6 rounded-2xl bg-white border border-slate-200">
              <img
                src={whatsappStatus.qrDataUrl}
                alt="WhatsApp QR Code"
                className="w-64 h-64 object-contain"
              />
              <p className="mt-3 text-sm font-semibold text-slate-800">
                Open WhatsApp on your phone → Linked Devices → Link a Device
              </p>
              <p className="text-xs text-slate-500 mt-1">QR refreshes automatically if expired.</p>
            </div>
          ) : st === 'ready' ? (
            <div className="p-6 rounded-2xl bg-emerald-500/10 border border-emerald-500/25 flex items-center gap-4">
              <CheckCircle2 className="w-10 h-10 text-emerald-500 shrink-0" />
              <div>
                <div className="font-bold text-emerald-700 dark:text-emerald-300">
                  Connected & Ready
                </div>
                <div className="text-sm text-slate-700 dark:text-slate-200 mt-0.5">
                  Account: <span className="font-semibold">{whatsappStatus?.account?.pushname}</span> (+
                  {whatsappStatus?.account?.phone})
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Auto-reconnect is active if connection drops unexpectedly.
                </div>
              </div>
            </div>
          ) : (
            <div className="p-8 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-dashed border-slate-300 dark:border-slate-700 text-center space-y-2">
              <QrCode className="w-10 h-10 mx-auto text-slate-400" />
              <div className="text-sm font-semibold">
                {st === 'initializing' || st === 'authenticated'
                  ? 'Starting WhatsApp browser session...'
                  : 'WhatsApp session is currently disconnected'}
              </div>
              {whatsappStatus?.lastError && (
                <p className="text-xs text-rose-500">{whatsappStatus.lastError}</p>
              )}
            </div>
          )}

          <div className="flex flex-wrap gap-3">
            <button
              disabled={busy || st === 'ready'}
              onClick={() => callAction('/api/whatsapp/connect', 'Connect / Generate QR')}
              className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer transition"
            >
              <RefreshCw className="w-4 h-4" />
              Connect / Generate QR
            </button>
            <button
              disabled={busy || st === 'disconnected'}
              onClick={() => callAction('/api/whatsapp/disconnect', 'Disconnect')}
              className="px-4 py-2.5 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 disabled:opacity-50 text-xs font-semibold flex items-center gap-2 cursor-pointer transition"
            >
              <Unplug className="w-4 h-4" />
              Disconnect
            </button>
            <button
              disabled={busy || st === 'disconnected'}
              onClick={() => callAction('/api/whatsapp/logout', 'Logout Session')}
              className="px-4 py-2.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-600 dark:text-rose-400 disabled:opacity-50 text-xs font-semibold flex items-center gap-2 cursor-pointer transition"
            >
              <LogOut className="w-4 h-4" />
              Unlink / Logout
            </button>
          </div>
        </div>

        {/* Modularity & Security Notice */}
        <div className="space-y-5">
          <div className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
            <h2 className="font-bold text-base flex items-center gap-2">
              <Lock className="w-4 h-4 text-emerald-500" />
              Session Security & Persistence
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Session state is persisted locally using <code className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800">LocalAuth</code> and metadata is encrypted with AES-256-GCM in SQLite. Raw WhatsApp session credentials are never exposed via REST APIs or WebSockets.
            </p>
          </div>

          <div className="p-6 rounded-2xl bg-amber-500/10 border border-amber-500/25 space-y-3">
            <h2 className="font-bold text-base text-amber-800 dark:text-amber-300 flex items-center gap-2">
              <ShieldAlert className="w-5 h-5" />
              WhatsApp Compatibility & Cloud API Migration
            </h2>
            <p className="text-xs text-amber-900/90 dark:text-amber-200/90 leading-relaxed">
              <strong>Important:</strong> WhatsApp Web.js is an unofficial integration. No sending interval or delay guarantees that an account will never be restricted or banned.
            </p>
            <p className="text-xs text-amber-900/90 dark:text-amber-200/90 leading-relaxed">
              The backend uses a modular <code className="px-1 py-0.5 rounded bg-amber-500/20">WhatsAppProvider</code> interface (<code className="px-1 py-0.5 rounded bg-amber-500/20">web_js</code> vs <code className="px-1 py-0.5 rounded bg-amber-500/20">cloud_api</code>). For production business messaging at scale, we recommend migrating to the official <strong>WhatsApp Business Platform (Cloud API)</strong>.
            </p>
          </div>
        </div>
      </div>
    </DashboardShell>
  );
}
