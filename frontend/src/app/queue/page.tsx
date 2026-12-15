'use client';

import React, { useEffect, useState, useCallback } from 'react';
import { DashboardShell } from '@/components/DashboardShell';
import { useApp } from '@/components/AppProvider';
import { apiFetch, downloadProtectedFile } from '@/lib/api';
import { Pause, Play, XCircle, RotateCcw, Search, Download } from 'lucide-react';

interface QueueItem {
  id: number;
  recipient_phone: string;
  recipient_name: string;
  message_type: string;
  body: string;
  media_type: string;
  media_asset_id: number | null;
  media_filename: string;
  status: string;
  attempts: number;
  scheduled_at: string;
  error_message: string;
}

interface HistoryItem {
  id: number;
  direction: 'inbound' | 'outbound';
  phone: string;
  contact_name: string;
  message_type: string;
  body: string;
  media_type: string;
  media_asset_id: number | null;
  media_filename: string;
  status: string;
  error_message: string;
  created_at: string;
}

export default function QueuePage() {
  const { refreshTick, safetyState } = useApp();
  const [tab, setTab] = useState<'queue' | 'history'>('queue');
  const [items, setItems] = useState<QueueItem[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [statusFilter, setStatusFilter] = useState('all');
  const [historySearch, setHistorySearch] = useState('');
  const [error, setError] = useState('');

  const loadData = useCallback(async () => {
    try {
      const [qRes, hRes] = await Promise.all([
        apiFetch<{ items: QueueItem[]; counts: Record<string, number> }>(
          `/api/queue?status=${encodeURIComponent(statusFilter)}`
        ),
        apiFetch<{ history: HistoryItem[] }>(
          `/api/queue/history?search=${encodeURIComponent(historySearch)}`
        )
      ]);
      setItems(qRes.items);
      setCounts(qRes.counts || {});
      setHistory(hRes.history);
    } catch (err: any) {
      setError(err.message);
    }
  }, [statusFilter, historySearch]);

  useEffect(() => {
    loadData();
  }, [loadData, refreshTick]);

  const queueCommand = async (path: string) => {
    setError('');
    try {
      await apiFetch(path, { method: 'POST' });
      loadData();
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <DashboardShell>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-2 bg-white dark:bg-slate-900 p-1 rounded-xl border border-slate-200 dark:border-slate-800">
          <button
            onClick={() => setTab('queue')}
            className={`px-4 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
              tab === 'queue' ? 'bg-emerald-600 text-white' : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            Live Queue ({(counts.pending || 0) + (counts.paused || 0) + (counts.processing || 0)})
          </button>
          <button
            onClick={() => setTab('history')}
            className={`px-4 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
              tab === 'history' ? 'bg-emerald-600 text-white' : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            Message History ({history.length})
          </button>
        </div>

        {tab === 'queue' && (
          <div className="flex gap-2">
            <button
              onClick={() => queueCommand('/api/queue/pause-all')}
              className="px-3.5 py-2 rounded-xl bg-amber-500/15 text-amber-700 dark:text-amber-300 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Pause className="w-3.5 h-3.5" /> Pause All
            </button>
            <button
              disabled={safetyState?.is_halted === 1}
              onClick={() => queueCommand('/api/queue/resume-all')}
              className="px-3.5 py-2 rounded-xl bg-emerald-600 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" /> Resume All
            </button>
          </div>
        )}
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-500">
          {error}
        </div>
      )}

      {tab === 'queue' ? (
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-3 text-xs text-slate-500">
              <span>Pending: <strong>{counts.pending || 0}</strong></span>
              <span>Paused: <strong>{counts.paused || 0}</strong></span>
              <span>Sent: <strong className="text-emerald-500">{counts.sent || 0}</strong></span>
              <span>Failed: <strong className="text-rose-500">{counts.failed || 0}</strong></span>
              <span>Skipped: <strong>{counts.skipped || 0}</strong></span>
            </div>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
            >
              <option value="all">All Statuses</option>
              <option value="pending">Pending</option>
              <option value="paused">Paused</option>
              <option value="sent">Sent</option>
              <option value="failed">Failed</option>
              <option value="skipped">Skipped</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500">
                <tr>
                  <th className="px-4 py-3">Recipient</th>
                  <th className="px-4 py-3">Type</th>
                  <th className="px-4 py-3">Message</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Scheduled</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {items.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                      Queue is empty.
                    </td>
                  </tr>
                ) : (
                  items.map((item) => (
                    <tr key={item.id}>
                      <td className="px-4 py-3">
                        <div className="font-medium">{item.recipient_name || 'Contact'}</div>
                        <div className="font-mono text-[11px] text-slate-400">+{item.recipient_phone}</div>
                      </td>
                      <td className="px-4 py-3 capitalize">{item.message_type.replace('_', ' ')}</td>
                      <td className="px-4 py-3 max-w-xs">
                        <div className="truncate">{item.body}</div>
                        {item.error_message && (
                          <div className="text-[11px] text-rose-500 truncate">{item.error_message}</div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 capitalize font-semibold">
                          {item.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-slate-500">{item.scheduled_at}</td>
                      <td className="px-4 py-3 text-right space-x-1">
                        {item.status === 'pending' && (
                          <button
                            onClick={() => queueCommand(`/api/queue/${item.id}/pause`)}
                            className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            title="Pause"
                          >
                            <Pause className="w-3.5 h-3.5 text-amber-500" />
                          </button>
                        )}
                        {item.status === 'paused' && (
                          <button
                            onClick={() => queueCommand(`/api/queue/${item.id}/resume`)}
                            className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            title="Resume"
                          >
                            <Play className="w-3.5 h-3.5 text-emerald-500" />
                          </button>
                        )}
                        {item.status === 'failed' && (
                          <button
                            onClick={() => queueCommand(`/api/queue/${item.id}/retry`)}
                            className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            title="Retry"
                          >
                            <RotateCcw className="w-3.5 h-3.5 text-sky-500" />
                          </button>
                        )}
                        {['pending', 'paused'].includes(item.status) && (
                          <button
                            onClick={() => queueCommand(`/api/queue/${item.id}/cancel`)}
                            className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            title="Cancel"
                          >
                            <XCircle className="w-3.5 h-3.5 text-rose-500" />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="p-4 border-b border-slate-200 dark:border-slate-800">
            <div className="relative max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                placeholder="Search phone, contact name, or message body..."
                className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500">
                <tr>
                  <th className="px-4 py-3">Direction</th>
                  <th className="px-4 py-3">Contact</th>
                  <th className="px-4 py-3">Type</th>
                  <th className="px-4 py-3">Message</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {history.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                      No message history yet.
                    </td>
                  </tr>
                ) : (
                  history.map((h) => (
                    <tr key={h.id}>
                      <td className="px-4 py-3">
                        <span
                          className={`px-2 py-0.5 rounded-full font-semibold uppercase text-[10px] ${
                            h.direction === 'inbound'
                              ? 'bg-sky-500/15 text-sky-600 dark:text-sky-400'
                              : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                          }`}
                        >
                          {h.direction}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium">{h.contact_name || 'Unknown'}</div>
                        <div className="font-mono text-[11px] text-slate-400">+{h.phone}</div>
                      </td>
                      <td className="px-4 py-3 capitalize">{h.message_type.replace('_', ' ')}</td>
                      <td className="px-4 py-3 max-w-sm">
                        <div className="line-clamp-2">{h.body}</div>
                        {h.media_asset_id && (
                          <button
                            type="button"
                            onClick={() => downloadProtectedFile(
                              `/api/media/${h.media_asset_id}/download`,
                              h.media_filename || 'whatsapp-attachment'
                            ).catch((err) => setError(err.message))}
                            className="mt-1 inline-flex items-center gap-1 text-sky-600 hover:underline dark:text-sky-400"
                          >
                            <Download className="h-3 w-3" />
                            {h.media_filename || 'Download attachment'}
                          </button>
                        )}
                        {h.error_message && (
                          <div className="text-[11px] text-rose-500">{h.error_message}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 capitalize">{h.status}</td>
                      <td className="px-4 py-3 text-slate-500">{h.created_at}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </DashboardShell>
  );
}
