'use client';

import React, { useEffect, useState, useCallback } from 'react';
import { DashboardShell } from '@/components/DashboardShell';
import { useApp } from '@/components/AppProvider';
import { apiFetch, uploadMediaAsset } from '@/lib/api';
import { Send, Pause, Play, XCircle, ShieldAlert, CalendarClock } from 'lucide-react';

interface Contact {
  id: number;
  name: string;
  phone: string;
  opt_in_status: string;
  blacklisted: boolean;
}

interface Group {
  id: number;
  name: string;
  eligible_count: number;
}

interface Template {
  id: number;
  name: string;
  content: string;
  media_type: string;
  media_filename: string;
}

interface Campaign {
  id: number;
  name: string;
  message_body: string;
  media_type: string;
  media_filename: string;
  status: string;
  scheduled_at: string | null;
  total_recipients: number;
  sent_count: number;
  failed_count: number;
  skipped_count: number;
  created_at: string;
}

export default function CampaignsPage() {
  const { refreshTick } = useApp();
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [maxCampaignSize, setMaxCampaignSize] = useState(50);

  // Campaign form
  const [name, setName] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [messageBody, setMessageBody] = useState('Hello {{name}}, ');
  const [targetType, setTargetType] = useState<'contacts' | 'group'>('contacts');
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [scheduledAt, setScheduledAt] = useState('');
  const [mediaFile, setMediaFile] = useState<File | null>(null);

  // Quick single send
  const [singleContactId, setSingleContactId] = useState('');
  const [singleBody, setSingleBody] = useState('Hi {{name}}, ');
  const [singleMedia, setSingleMedia] = useState<File | null>(null);

  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');

  const loadAll = useCallback(async () => {
    try {
      const [campRes, cRes, gRes, tRes, sRes] = await Promise.all([
        apiFetch<{ campaigns: Campaign[] }>('/api/campaigns'),
        apiFetch<{ contacts: Contact[] }>('/api/contacts?status=opted_in&limit=250'),
        apiFetch<{ groups: Group[] }>('/api/contacts/groups/list'),
        apiFetch<{ templates: Template[] }>('/api/templates'),
        apiFetch<{ limits: { max_campaign_size: number } }>('/api/safety/overview')
      ]);
      setCampaigns(campRes.campaigns);
      setContacts(cRes.contacts.filter((c) => !c.blacklisted));
      setGroups(gRes.groups);
      setTemplates(tRes.templates);
      setMaxCampaignSize(sRes.limits.max_campaign_size);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll, refreshTick]);

  const handleTemplateSelect = (id: string) => {
    setTemplateId(id);
    const tpl = templates.find((t) => String(t.id) === id);
    if (tpl) setMessageBody(tpl.content);
  };

  const handleCreateCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setFeedback('');

    if (selectedIds.length === 0) {
      setError('Please select at least one opted-in contact or group.');
      return;
    }

    try {
      const mediaAsset = mediaFile ? await uploadMediaAsset(mediaFile) : null;
      const res = await apiFetch<{ enqueueResult?: { queuedCount: number; skippedCount: number } }>(
        '/api/campaigns',
        {
          method: 'POST',
          body: JSON.stringify({
            name,
            templateId: templateId ? Number(templateId) : null,
            mediaAssetId: mediaAsset?.id ?? null,
            messageBody,
            targetType,
            targetIds: selectedIds,
            startImmediately: true,
            scheduledAt: scheduledAt || null
          })
        }
      );
      setName('');
      setSelectedIds([]);
      setScheduledAt('');
      setMediaFile(null);
      setFeedback(
        `Campaign queued: ${res.enqueueResult?.queuedCount ?? 0} queued, ${
          res.enqueueResult?.skippedCount ?? 0
        } skipped.`
      );
      loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleSingleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setFeedback('');
    try {
      const mediaAsset = singleMedia ? await uploadMediaAsset(singleMedia) : null;
      await apiFetch('/api/queue/send-single', {
        method: 'POST',
        body: JSON.stringify({
          contactId: Number(singleContactId),
          body: singleBody,
          mediaAssetId: mediaAsset?.id ?? null
        })
      });
      setSingleBody('Hi {{name}}, ');
      setSingleMedia(null);
      setFeedback('Single message added to persistent safety queue.');
      loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const campaignAction = async (id: number, action: 'pause' | 'resume' | 'cancel') => {
    setError('');
    try {
      await apiFetch(`/api/campaigns/${id}/${action}`, { method: 'POST' });
      loadAll();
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
        <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-600 dark:text-rose-400">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Create Campaign */}
        <form
          onSubmit={handleCreateCampaign}
          className="lg:col-span-2 p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="font-bold text-base flex items-center gap-2">
              <Send className="w-4 h-4 text-emerald-500" />
              Create Safe Campaign
            </h2>
            <span className="text-xs px-2.5 py-1 rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-300 font-medium">
              Max {maxCampaignSize} recipients · 1 active campaign at a time
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium mb-1">Campaign Name</label>
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Monthly Service Reminder"
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
              />
            </div>

            <div>
              <label className="block text-xs font-medium mb-1">Load Template (Optional)</label>
              <select
                value={templateId}
                onChange={(e) => handleTemplateSelect(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
              >
                <option value="">Custom Message</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.media_type !== 'none' ? t.media_type : 'text'})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium mb-1">
              Message Body (supports <code>{'{{name}}'}</code> and custom variables)
            </label>
            <textarea
              required
              rows={4}
              value={messageBody}
              onChange={(e) => setMessageBody(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium mb-1">
                Schedule Send Time (optional, UTC/local)
              </label>
              <div className="relative">
                <CalendarClock className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                <input
                  type="datetime-local"
                  value={scheduledAt}
                  onChange={(e) => setScheduledAt(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium mb-1">
                Override Attachment (Image / PDF / Doc)
              </label>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,application/pdf,.doc,.docx,.xlsx,.txt"
                onChange={(e) => setMediaFile(e.target.files?.[0] || null)}
                className="w-full text-xs pt-1"
              />
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-medium">Target Opted-In Recipients</label>
              <div className="flex gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setTargetType('contacts');
                    setSelectedIds([]);
                  }}
                  className={`px-2.5 py-1 rounded-lg cursor-pointer ${
                    targetType === 'contacts'
                      ? 'bg-emerald-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-800'
                  }`}
                >
                  Individual Contacts
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTargetType('group');
                    setSelectedIds([]);
                  }}
                  className={`px-2.5 py-1 rounded-lg cursor-pointer ${
                    targetType === 'group'
                      ? 'bg-emerald-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-800'
                  }`}
                >
                  Contact Groups
                </button>
              </div>
            </div>

            <div className="max-h-40 overflow-y-auto border border-slate-200 dark:border-slate-700 rounded-xl p-2.5 space-y-1 bg-slate-50/50 dark:bg-slate-800/40">
              {targetType === 'contacts' ? (
                contacts.length === 0 ? (
                  <div className="text-xs text-slate-500 p-2">
                    No opted-in contacts available. Add opted-in contacts first.
                  </div>
                ) : (
                  contacts.map((c) => (
                    <label key={c.id} className="flex items-center gap-2 text-xs py-0.5">
                      <input
                        type="checkbox"
                        checked={selectedIds.includes(c.id)}
                        onChange={(e) => {
                          if (e.target.checked) setSelectedIds((p) => [...p, c.id]);
                          else setSelectedIds((p) => p.filter((x) => x !== c.id));
                        }}
                      />
                      <span>
                        {c.name} (+{c.phone})
                      </span>
                    </label>
                  ))
                )
              ) : groups.length === 0 ? (
                <div className="text-xs text-slate-500 p-2">No contact groups created yet.</div>
              ) : (
                groups.map((g) => (
                  <label key={g.id} className="flex items-center gap-2 text-xs py-0.5">
                    <input
                      type="checkbox"
                      checked={selectedIds.includes(g.id)}
                      onChange={(e) => {
                        if (e.target.checked) setSelectedIds((p) => [...p, g.id]);
                        else setSelectedIds((p) => p.filter((x) => x !== g.id));
                      }}
                    />
                    <span>
                      {g.name} ({g.eligible_count || 0} opted-in)
                    </span>
                  </label>
                ))
              )}
            </div>
          </div>

          <button
            type="submit"
            className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer"
          >
            Queue & Start Campaign
          </button>
        </form>

        {/* Quick Single Opted-In Message */}
        <form
          onSubmit={handleSingleSend}
          className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4 h-fit"
        >
          <h2 className="font-bold text-base">Quick Single Message</h2>
          <p className="text-xs text-slate-500">
            Sends through the protected queue with consent & interval enforcement.
          </p>

          <div>
            <label className="block text-xs font-medium mb-1">Opted-In Contact</label>
            <select
              required
              value={singleContactId}
              onChange={(e) => setSingleContactId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
            >
              <option value="">Select contact...</option>
              {contacts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} (+{c.phone})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium mb-1">Message</label>
            <textarea
              required
              rows={4}
              value={singleBody}
              onChange={(e) => setSingleBody(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
            />
          </div>

          <div>
            <label className="block text-xs font-medium mb-1">Attachment (optional)</label>
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,application/pdf,.doc,.docx,.xlsx,.txt"
              onChange={(e) => setSingleMedia(e.target.files?.[0] || null)}
              className="w-full text-xs"
            />
          </div>

          <button
            type="submit"
            className="w-full py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold cursor-pointer"
          >
            Enqueue Single Message
          </button>
        </form>
      </div>

      {/* Campaign History & Controls */}
      <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 font-semibold text-sm">
          Campaigns
        </div>
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {campaigns.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">No campaigns created yet.</div>
          ) : (
            campaigns.map((c) => (
              <div key={c.id} className="p-4 flex flex-wrap items-center justify-between gap-4 text-xs">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-sm">{c.name}</span>
                    <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 capitalize font-semibold">
                      {c.status.replace('_', ' ')}
                    </span>
                    {c.media_type !== 'none' && (
                      <span className="px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-600 dark:text-sky-400">
                        {c.media_type}
                      </span>
                    )}
                  </div>
                  <div className="text-slate-500">
                    Total: {c.total_recipients} · Sent: {c.sent_count} · Failed: {c.failed_count} · Skipped: {c.skipped_count}
                  </div>
                </div>

                <div className="flex gap-2">
                  {(c.status === 'running' || c.status === 'scheduled') && (
                    <button
                      onClick={() => campaignAction(c.id, 'pause')}
                      className="px-3 py-1.5 rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400 font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Pause className="w-3.5 h-3.5" /> Pause
                    </button>
                  )}
                  {c.status === 'paused' && (
                    <button
                      onClick={() => campaignAction(c.id, 'resume')}
                      className="px-3 py-1.5 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5" /> Resume
                    </button>
                  )}
                  {c.status === 'halted_safety' && (
                    <span className="px-3 py-1.5 rounded-lg bg-rose-500/15 text-rose-600 inline-flex items-center gap-1 font-semibold">
                      <ShieldAlert className="w-3.5 h-3.5" /> Review Required
                    </span>
                  )}
                  {['draft', 'scheduled', 'running', 'paused', 'halted_safety'].includes(c.status) && (
                    <button
                      onClick={() => campaignAction(c.id, 'cancel')}
                      className="px-3 py-1.5 rounded-lg bg-rose-500/15 text-rose-600 dark:text-rose-400 font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <XCircle className="w-3.5 h-3.5" /> Cancel
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </DashboardShell>
  );
}
