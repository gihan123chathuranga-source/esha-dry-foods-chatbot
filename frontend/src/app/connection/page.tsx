'use client';

import React from 'react';
import { DashboardShell } from '@/components/DashboardShell';
import { useApp } from '@/components/AppProvider';
import { CheckCircle2, Lock, QrCode, ShieldAlert } from 'lucide-react';

export default function ConnectionPage() {
  const { whatsappStatus } = useApp();
  const status = whatsappStatus?.status || 'disconnected';
  const ready = status === 'ready';

  return (
    <DashboardShell>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-5">
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-lg font-bold">WhatsApp Web.js (QR only)</h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Connect through a QR code using the separate persistent service.
              </p>
            </div>
            <span className="px-3 py-1 rounded-full text-xs font-semibold capitalize bg-slate-100 dark:bg-slate-800">
              {status.replace('_', ' ')}
            </span>
          </div>

          {ready ? (
            <div className="p-6 rounded-2xl bg-emerald-500/10 border border-emerald-500/25 flex items-center gap-4">
              <CheckCircle2 className="w-10 h-10 text-emerald-500 shrink-0" />
              <div>
                <div className="font-bold text-emerald-700 dark:text-emerald-300">
                  WhatsApp connected
                </div>
                <div className="text-sm text-slate-700 dark:text-slate-200 mt-0.5">
                  Outbound messages are restricted to the configured test-recipient allowlist.
                </div>
              </div>
            </div>
          ) : (
            <div className="p-8 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-dashed border-slate-300 dark:border-slate-700 text-center space-y-2">
              <QrCode className="w-10 h-10 mx-auto text-slate-400" />
              <div className="text-sm font-semibold">QR service is not available</div>
              {whatsappStatus?.lastError && (
                <p className="text-xs text-rose-500">{whatsappStatus.lastError}</p>
              )}
            </div>
          )}

          <div className="p-4 rounded-xl bg-sky-500/10 border border-sky-500/25 text-xs text-sky-800 dark:text-sky-200">
            The QR-only adapter is not configured. Sending, receiving, and QR pairing remain
            disabled; the app will not use Meta Cloud API.
          </div>
        </div>

        <div className="space-y-5">
          <div className="p-6 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
            <h2 className="font-bold text-base flex items-center gap-2">
              <Lock className="w-4 h-4 text-emerald-500" />
              Existing WhatsApp Web Session
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              The existing WhatsApp Web.js provider and local session remain separate and
              untouched. This app does not load, unlink, or modify that session.
            </p>
          </div>

          <div className="p-6 rounded-2xl bg-amber-500/10 border border-amber-500/25 space-y-3">
            <h2 className="font-bold text-base text-amber-800 dark:text-amber-300 flex items-center gap-2">
              <ShieldAlert className="w-5 h-5" />
              QR pairing safety
            </h2>
            <p className="text-xs text-amber-900/90 dark:text-amber-200/90 leading-relaxed">
              Pair only a newly provisioned test account after explicit approval. Production
              accounts and existing session files must not be used by this adapter.
            </p>
          </div>
        </div>
      </div>
    </DashboardShell>
  );
}
