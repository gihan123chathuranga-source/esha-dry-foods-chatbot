'use client';

import React, { useEffect, useState, useCallback } from 'react';
import { DashboardShell } from '@/components/DashboardShell';
import { useApp } from '@/components/AppProvider';
import { apiFetch, downloadProtectedFile } from '@/lib/api';
import { ShieldAlert, ShieldCheck, Database, Download, KeyRound, Save, RotateCcw } from 'lucide-react';

interface SafetyOverview {
  state: {
    is_halted: number;
    halt_reason: string;
    halted_at: string | null;
    consecutive_failures: number;
    queue_paused: number;
  };
  limits: {
    daily_limit: number;
    hourly_limit: number;
    min_interval_seconds: number;
    max_campaign_size: number;
    consecutive_failure_threshold: number;
    dedupe_window_minutes: number;
  };
  bounds: Record<string, { min: number; max: number; default: number }>;
  incidents: Array<{
    id: number;
    severity: string;
    code: string;
    message: string;
    details: string;
    resolved: number;
    resolution_notes: string;
    created_at: string;
  }>;
  notice: string;
}

interface BackupEntry {
  filename: string;
  sizeBytes: number;
  createdAt: string;
}

interface BackupSchedule {
  enabled: boolean;
  hour_utc: number;
  retention_count: number;
}

export default function SafetyPage() {
  const { refreshTick } = useApp();
  const [overview, setOverview] = useState<SafetyOverview | null>(null);
  const [limitsForm, setLimitsForm] = useState({
    daily_limit: 50,
    hourly_limit: 15,
    min_interval_seconds: 15,
    max_campaign_size: 50,
    consecutive_failure_threshold: 3,
    dedupe_window_minutes: 60
  });
  const [resolutionNotes, setResolutionNotes] = useState('');
  const [resumeQueue, setResumeQueue] = useState(false);

  const [backups, setBackups] = useState<BackupEntry[]>([]);
  const [backupSchedule, setBackupSchedule] = useState<BackupSchedule>({
    enabled: false,
    hour_utc: 2,
    retention_count: 10
  });
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');

  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');

  const loadAll = useCallback(async () => {
    try {
      const [ov, bk, schedule] = await Promise.all([
        apiFetch<SafetyOverview>('/api/safety/overview'),
        apiFetch<{ backups: BackupEntry[] }>('/api/safety/backups'),
        apiFetch<{ schedule: BackupSchedule }>('/api/safety/backups/config')
      ]);
      setOverview(ov);
      setLimitsForm(ov.limits);
      setBackups(bk.backups);
      setBackupSchedule(schedule.schedule);
    } catch (err: any) {
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll, refreshTick]);

  const handleSaveLimits = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setFeedback('');
    try {
      const res = await apiFetch<{ limits: typeof limitsForm }>('/api/safety/limits', {
        method: 'PUT',
        body: JSON.stringify(limitsForm)
      });
      setLimitsForm(res.limits);
      setFeedback('Protective limits updated within hard safety boundaries.');
      loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleResolveHalt = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setFeedback('');
    try {
      await apiFetch('/api/safety/resolve', {
        method: 'POST',
        body: JSON.stringify({ resolutionNotes, resumeQueue })
      });
      setResolutionNotes('');
      setFeedback('Safety halt reviewed and cleared.');
      loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleCreateBackup = async () => {
    setError('');
    setFeedback('');
    try {
      const res = await apiFetch<{ backup: BackupEntry; backups: BackupEntry[] }>(
        '/api/safety/backups',
        { method: 'POST' }
      );
      setBackups(res.backups);
      setFeedback(`Encrypted MySQL backup created: ${res.backup.filename}`);
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleSaveBackupSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setFeedback('');
    try {
      const result = await apiFetch<{ schedule: BackupSchedule }>('/api/safety/backups/config', {
        method: 'PUT',
        body: JSON.stringify(backupSchedule)
      });
      setBackupSchedule(result.schedule);
      setFeedback(result.schedule.enabled
        ? `Daily backup scheduled for ${String(result.schedule.hour_utc).padStart(2, '0')}:00 UTC.`
        : 'Scheduled backups are disabled.');
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleVerifyBackup = async (filename: string) => {
    setError('');
    setFeedback('');
    try {
      const result = await apiFetch<{
        valid: boolean;
        verification: { rowCount: number; tableCounts: Record<string, number> };
      }>(`/api/safety/backups/${encodeURIComponent(filename)}/verify`, { method: 'POST' });
      setFeedback(`Backup verified: ${result.verification.rowCount} rows across ${Object.keys(result.verification.tableCounts).length} tables.`);
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleRestoreBackup = async (filename: string) => {
    if (!window.confirm(
      'Restore is restricted to an explicitly enabled loopback MySQL test database. It replaces that test database and creates a pre-restore backup first. Continue?'
    )) return;
    setError('');
    setFeedback('');
    try {
      const result = await apiFetch<{
        restored: boolean;
        preRestoreBackup: string;
        restoredRowCount: number;
      }>(`/api/safety/backups/${encodeURIComponent(filename)}/restore`, {
        method: 'POST',
        body: JSON.stringify({ confirmation: 'REPLACE_DISPOSABLE_TEST_DATABASE' })
      });
      setFeedback(`Test database restored (${result.restoredRowCount} rows). Pre-restore backup: ${result.preRestoreBackup}`);
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setFeedback('');
    try {
      await apiFetch('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword })
      });
      setCurrentPassword('');
      setNewPassword('');
      setFeedback('Administrator password updated.');
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <DashboardShell>
      {feedback && (
        <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-xs text-emerald-700 dark:text-emerald-300">
          {feedback}
        </div>
      )}
      {error && (
        <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-500">
          {error}
        </div>
      )}

      {/* Critical Notice */}
      <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-800 dark:text-amber-200 flex gap-3">
        <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
        <div>
          <strong className="block mb-1">Important Account Safety & Compliance Notice</strong>
          {overview?.notice}
        </div>
      </div>

      {/* Safety Halt Resolution Panel */}
      {overview?.state.is_halted === 1 && (
        <form
          onSubmit={handleResolveHalt}
          className="p-6 rounded-2xl bg-rose-500/10 border border-rose-500/30 space-y-4"
        >
          <div className="flex items-center gap-2 text-rose-600 dark:text-rose-400 font-bold text-base">
            <ShieldAlert className="w-5 h-5" />
            Administrator Safety Review Required
          </div>
          <p className="text-xs text-slate-700 dark:text-slate-200">
            <strong>Halt Reason:</strong> {overview.state.halt_reason}
          </p>
          <textarea
            required
            minLength={5}
            rows={3}
            value={resolutionNotes}
            onChange={(e) => setResolutionNotes(e.target.value)}
            placeholder="Describe what you checked (e.g. verified WhatsApp account status, removed invalid numbers, confirmed recipient consent)..."
            className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-rose-500/30 text-xs"
          />
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={resumeQueue}
              onChange={(e) => setResumeQueue(e.target.checked)}
            />
            <span>Also resume paused queue messages immediately after clearing</span>
          </label>
          <button
            type="submit"
            className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer"
          >
            Acknowledge & Clear Safety Halt
          </button>
        </form>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Bounded Sending Limits */}
        <form
          onSubmit={handleSaveLimits}
          className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4"
        >
          <h2 className="font-bold text-sm flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-500" />
            Protective Sending Limits (Hard-Bounded)
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div>
              <label className="block font-medium mb-1">
                Daily Limit (max {overview?.bounds.daily_limit?.max ?? 250})
              </label>
              <input
                type="number"
                min={overview?.bounds.daily_limit?.min ?? 1}
                max={overview?.bounds.daily_limit?.max ?? 250}
                value={limitsForm.daily_limit}
                onChange={(e) => setLimitsForm({ ...limitsForm, daily_limit: Number(e.target.value) })}
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
              />
            </div>

            <div>
              <label className="block font-medium mb-1">
                Hourly Limit (max {overview?.bounds.hourly_limit?.max ?? 40})
              </label>
              <input
                type="number"
                min={overview?.bounds.hourly_limit?.min ?? 1}
                max={overview?.bounds.hourly_limit?.max ?? 40}
                value={limitsForm.hourly_limit}
                onChange={(e) => setLimitsForm({ ...limitsForm, hourly_limit: Number(e.target.value) })}
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
              />
            </div>

            <div>
              <label className="block font-medium mb-1">
                Min Interval (sec, min {overview?.bounds.min_interval_seconds?.min ?? 10}s)
              </label>
              <input
                type="number"
                min={overview?.bounds.min_interval_seconds?.min ?? 10}
                max={overview?.bounds.min_interval_seconds?.max ?? 300}
                value={limitsForm.min_interval_seconds}
                onChange={(e) =>
                  setLimitsForm({ ...limitsForm, min_interval_seconds: Number(e.target.value) })
                }
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
              />
            </div>

            <div>
              <label className="block font-medium mb-1">
                Max Campaign Size (max {overview?.bounds.max_campaign_size?.max ?? 200})
              </label>
              <input
                type="number"
                min={overview?.bounds.max_campaign_size?.min ?? 1}
                max={overview?.bounds.max_campaign_size?.max ?? 200}
                value={limitsForm.max_campaign_size}
                onChange={(e) =>
                  setLimitsForm({ ...limitsForm, max_campaign_size: Number(e.target.value) })
                }
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
              />
            </div>

            <div>
              <label className="block font-medium mb-1">
                Auto-Halt Failure Threshold (2–10)
              </label>
              <input
                type="number"
                min={2}
                max={10}
                value={limitsForm.consecutive_failure_threshold}
                onChange={(e) =>
                  setLimitsForm({
                    ...limitsForm,
                    consecutive_failure_threshold: Number(e.target.value)
                  })
                }
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
              />
            </div>

            <div>
              <label className="block font-medium mb-1">
                Duplicate Window (minutes)
              </label>
              <input
                type="number"
                min={5}
                max={1440}
                value={limitsForm.dedupe_window_minutes}
                onChange={(e) =>
                  setLimitsForm({ ...limitsForm, dedupe_window_minutes: Number(e.target.value) })
                }
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
              />
            </div>
          </div>

          <button
            type="submit"
            className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer"
          >
            <Save className="w-4 h-4" /> Save Protective Limits
          </button>
        </form>

        {/* Backups & Password */}
        <div className="space-y-6">
          <div className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-bold text-sm flex items-center gap-2">
                <Database className="w-4 h-4 text-sky-500" />
                Encrypted MySQL Backups
              </h2>
              <button
                onClick={handleCreateBackup}
                className="px-3 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold cursor-pointer"
              >
                Create Backup Now
              </button>
            </div>
            <div className="max-h-44 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {backups.length === 0 ? (
                <div className="py-4 text-slate-500 text-center">No backups created yet.</div>
              ) : (
                backups.map((b) => (
                  <div key={b.filename} className="py-2.5 flex items-center justify-between">
                    <div>
                      <div className="font-mono text-[11px]">{b.filename}</div>
                      <div className="text-[11px] text-slate-400">
                        {(b.sizeBytes / 1024).toFixed(1)} KB · {new Date(b.createdAt).toLocaleString()}
                      </div>
                    </div>
                    <div className="flex gap-2">
                      <button
                        onClick={() => handleVerifyBackup(b.filename)}
                        className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs cursor-pointer"
                      >
                        Verify
                      </button>
                      <button
                        onClick={() => handleRestoreBackup(b.filename)}
                        className="px-2.5 py-1 rounded-lg border border-amber-500/40 text-amber-700 dark:text-amber-300 hover:bg-amber-500/10 flex items-center gap-1 text-xs cursor-pointer"
                        title="Only works on an explicitly enabled loopback MySQL test database"
                      >
                        <RotateCcw className="w-3 h-3" /> Restore (test)
                      </button>
                      <button
                        onClick={() =>
                          downloadProtectedFile(`/api/safety/backups/${encodeURIComponent(b.filename)}`, b.filename)
                            .catch((err) => setError(err.message))
                        }
                        className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" /> Download
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
            <form onSubmit={handleSaveBackupSchedule} className="border-t border-slate-200 dark:border-slate-800 pt-3 space-y-3">
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={backupSchedule.enabled}
                  onChange={(e) => setBackupSchedule({ ...backupSchedule, enabled: e.target.checked })}
                />
                Enable daily encrypted backup
              </label>
              <div className="grid grid-cols-2 gap-3 text-xs">
                <label>
                  UTC hour
                  <input
                    type="number"
                    min={0}
                    max={23}
                    value={backupSchedule.hour_utc}
                    onChange={(e) => setBackupSchedule({ ...backupSchedule, hour_utc: Number(e.target.value) })}
                    className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
                  />
                </label>
                <label>
                  Retain newest backups
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={backupSchedule.retention_count}
                    onChange={(e) => setBackupSchedule({ ...backupSchedule, retention_count: Number(e.target.value) })}
                    className="mt-1 w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
                  />
                </label>
              </div>
              <button
                type="submit"
                className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                Save Backup Schedule
              </button>
              <p className="text-[11px] text-slate-500">
                The hourly Vercel cron invokes the protected route; scheduled backups remain disabled until enabled here.
              </p>
            </form>
          </div>

          <form
            onSubmit={handleChangePassword}
            className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3"
          >
            <h2 className="font-bold text-sm flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-amber-500" />
              Change Administrator Password
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                type="password"
                required
                placeholder="Current Password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
              />
              <input
                type="password"
                required
                minLength={8}
                placeholder="New Password (min 8 chars)"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
              />
            </div>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold cursor-pointer"
            >
              Update Password
            </button>
          </form>
        </div>
      </div>

      {/* Safety Incidents Table */}
      <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 font-semibold text-sm">
          Safety Incidents Audit Log
        </div>
        <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
          {!overview?.incidents?.length ? (
            <div className="p-6 text-center text-slate-500">No safety incidents recorded.</div>
          ) : (
            overview.incidents.map((inc) => (
              <div key={inc.id} className="p-4 flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span
                      className={`px-2 py-0.5 rounded-full uppercase text-[10px] font-semibold ${
                        inc.severity === 'critical'
                          ? 'bg-rose-500/15 text-rose-600'
                          : 'bg-amber-500/15 text-amber-600'
                      }`}
                    >
                      {inc.severity}
                    </span>
                    <span className="font-mono font-semibold">{inc.code}</span>
                    <span className="text-slate-400">{inc.created_at}</span>
                  </div>
                  <div className="text-slate-700 dark:text-slate-200">{inc.message}</div>
                  {inc.resolution_notes && (
                    <div className="text-emerald-600 dark:text-emerald-400">
                      Resolution: {inc.resolution_notes}
                    </div>
                  )}
                </div>
                <span
                  className={`px-2.5 py-1 rounded-full font-semibold ${
                    inc.resolved
                      ? 'bg-emerald-500/15 text-emerald-600'
                      : 'bg-rose-500/15 text-rose-600'
                  }`}
                >
                  {inc.resolved ? 'Resolved' : 'Open'}
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    </DashboardShell>
  );
}
