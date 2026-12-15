'use client';

import React, { useEffect, useState, useCallback } from 'react';
import { DashboardShell } from '@/components/DashboardShell';
import { apiFetch } from '@/lib/api';
import { Bot, Clock, Plus, Trash2, Sparkles, Send, Upload, Download } from 'lucide-react';

interface AutomationRule {
  id: number;
  name: string;
  trigger_type: 'keyword' | 'order_inquiry' | 'support' | 'appointment';
  keywords: string[];
  match_mode: 'contains' | 'exact' | 'starts_with';
  response_template: string;
  cooldown_minutes: number;
  is_active: boolean;
  hit_count: number;
}

interface Contact {
  id: number;
  name: string;
  phone: string;
}

const DAYS = [
  { id: 0, label: 'Sun' },
  { id: 1, label: 'Mon' },
  { id: 2, label: 'Tue' },
  { id: 3, label: 'Wed' },
  { id: 4, label: 'Thu' },
  { id: 5, label: 'Fri' },
  { id: 6, label: 'Sat' }
];

export default function AutomationsPage() {
  const [welcome, setWelcome] = useState({ enabled: false, message: '' });
  const [bh, setBh] = useState({
    enabled: false,
    timezone: 'UTC',
    start_time: '09:00',
    end_time: '18:00',
    active_days: [1, 2, 3, 4, 5],
    cooldown_minutes: 120,
    after_hours_message: ''
  });
  const [inboundPolicy, setInboundPolicy] = useState({
    reply_to_unregistered_inbound: false
  });
  const [aiSettings, setAiSettings] = useState({ enabled: false });
  const [rules, setRules] = useState<AutomationRule[]>([]);
  const [contacts, setContacts] = useState<Contact[]>([]);

  // New keyword rule form
  const [ruleName, setRuleName] = useState('');
  const [triggerType, setTriggerType] = useState<'keyword' | 'order_inquiry' | 'support' | 'appointment'>('keyword');
  const [keywordsText, setKeywordsText] = useState('');
  const [matchMode, setMatchMode] = useState<'contains' | 'exact' | 'starts_with'>('contains');
  const [responseTemplate, setResponseTemplate] = useState('Hi {{name}}, ');
  const [cooldownMinutes, setCooldownMinutes] = useState(30);
  const [showRuleCsv, setShowRuleCsv] = useState(false);
  const [ruleCsvFile, setRuleCsvFile] = useState<File | null>(null);

  // Transactional trigger form
  const [txType, setTxType] = useState<'order_confirmation' | 'appointment_reminder' | 'support'>('order_confirmation');
  const [txContactId, setTxContactId] = useState('');
  const [txOrderId, setTxOrderId] = useState('ORD-1024');
  const [txAmount, setTxAmount] = useState('$59.00');
  const [txStatus, setTxStatus] = useState('Confirmed');
  const [txDate, setTxDate] = useState('2026-12-20');
  const [txTime, setTxTime] = useState('14:00');
  const [txTicketId, setTxTicketId] = useState('TCK-401');
  const [txSummary, setTxSummary] = useState('Your request is being processed.');
  const [txScheduledAt, setTxScheduledAt] = useState('');

  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');

  const loadAll = useCallback(async () => {
    try {
      const [aRes, cRes] = await Promise.all([
        apiFetch<{ welcome: any; businessHours: any; inboundPolicy: any; ai?: { enabled: boolean }; rules: AutomationRule[] }>('/api/automations'),
        apiFetch<{ contacts: Contact[] }>('/api/contacts?status=opted_in&limit=200')
      ]);
      if (aRes.welcome) setWelcome(aRes.welcome);
      if (aRes.businessHours) setBh(aRes.businessHours);
      if (aRes.inboundPolicy) setInboundPolicy(aRes.inboundPolicy);
      if (aRes.ai) setAiSettings(aRes.ai);
      setRules(aRes.rules);
      setContacts(cRes.contacts);
    } catch (err: any) {
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const saveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setFeedback('');
    try {
      await apiFetch('/api/automations/settings', {
        method: 'PUT',
        body: JSON.stringify({ welcome, businessHours: bh, inboundPolicy, ai: aiSettings })
      });
      setFeedback('Automation settings saved.');
    } catch (err: any) {
      setError(err.message);
    }
  };

  const createRule = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setFeedback('');
    const keywords = keywordsText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      await apiFetch('/api/automations/rules', {
        method: 'POST',
        body: JSON.stringify({
          name: ruleName,
          trigger_type: triggerType,
          keywords,
          match_mode: matchMode,
          response_template: responseTemplate,
          cooldown_minutes: Number(cooldownMinutes),
          is_active: true
        })
      });
      setRuleName('');
      setKeywordsText('');
      setResponseTemplate('Hi {{name}}, ');
      setFeedback('Keyword automation rule added.');
      loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const toggleRule = async (r: AutomationRule) => {
    try {
      await apiFetch(`/api/automations/rules/${r.id}`, {
        method: 'PUT',
        body: JSON.stringify({ is_active: !r.is_active })
      });
      loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const deleteRule = async (id: number) => {
    try {
      await apiFetch(`/api/automations/rules/${id}`, { method: 'DELETE' });
      loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleRuleCsvImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ruleCsvFile) return;
    setError('');
    setFeedback('');
    const fd = new FormData();
    fd.append('file', ruleCsvFile);
    try {
      const res = await apiFetch<{ imported: number; skippedInvalid: number }>(
        '/api/automations/rules/import-csv',
        { method: 'POST', body: fd }
      );
      setShowRuleCsv(false);
      setRuleCsvFile(null);
      setFeedback(`Rules CSV imported: ${res.imported} added, ${res.skippedInvalid} invalid skipped.`);
      loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const downloadSampleRulesCsv = () => {
    const csv = [
      'name,trigger_type,keywords,match_mode,response_template,cooldown_minutes,is_active',
      '"Price List",keyword,"price;cost;how much;mila",contains,"Hi {{name}}, our packages start from Rs. 2,500. Reply ORDER to place an order.",15,true',
      '"Location & Hours",keyword,"location;address;open;koheda",contains,"Hi {{name}}, we are located in Colombo 03 and open Mon-Sat 9AM-6PM.",30,true',
      '"Order Tracking",order_inquiry,"track order;order status",contains,"Hi {{name}}, please send your Order ID and our team will update you shortly.",30,true'
    ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'automation_rules_sample.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const sendTransactional = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setFeedback('');
    try {
      await apiFetch(`/api/automations/trigger/${txType}`, {
        method: 'POST',
        body: JSON.stringify({
          contactId: Number(txContactId),
          scheduledAt: txScheduledAt || null,
          variables: {
            order_id: txOrderId,
            amount: txAmount,
            status: txStatus,
            date: txDate,
            time: txTime,
            ticket_id: txTicketId,
            summary: txSummary
          }
        })
      });
      setFeedback(`Queued ${txType.replace('_', ' ')} notification safely.`);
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

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Welcome & Business Hours */}
        <form
          onSubmit={saveSettings}
          className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-5"
        >
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-bold text-sm flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-emerald-500" />
                Automatic Welcome Message
              </h2>
              <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
                <input
                  type="checkbox"
                  checked={welcome.enabled}
                  onChange={(e) => setWelcome({ ...welcome, enabled: e.target.checked })}
                />
                Enabled
              </label>
            </div>
            <textarea
              rows={3}
              value={welcome.message}
              onChange={(e) => setWelcome({ ...welcome, message: e.target.value })}
              placeholder="Hello {{name}}, welcome! ..."
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
            />
          </div>

          <div className="border-t border-slate-200 dark:border-slate-800 pt-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-bold text-sm flex items-center gap-2">
                <Clock className="w-4 h-4 text-sky-500" />
                Business-Hours Auto-Response
              </h2>
              <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
                <input
                  type="checkbox"
                  checked={bh.enabled}
                  onChange={(e) => setBh({ ...bh, enabled: e.target.checked })}
                />
                Enabled
              </label>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Start</label>
                <input
                  type="time"
                  value={bh.start_time}
                  onChange={(e) => setBh({ ...bh, start_time: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">End</label>
                <input
                  type="time"
                  value={bh.end_time}
                  onChange={(e) => setBh({ ...bh, end_time: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">Timezone</label>
                <input
                  value={bh.timezone}
                  onChange={(e) => setBh({ ...bh, timezone: e.target.value })}
                  placeholder="UTC or Asia/Kolkata"
                  className="w-full px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {DAYS.map((d) => {
                const active = bh.active_days.includes(d.id);
                return (
                  <button
                    type="button"
                    key={d.id}
                    onClick={() => {
                      const next = active
                        ? bh.active_days.filter((x) => x !== d.id)
                        : [...bh.active_days, d.id];
                      setBh({ ...bh, active_days: next });
                    }}
                    className={`px-2.5 py-1 rounded-lg text-xs cursor-pointer ${
                      active ? 'bg-sky-600 text-white' : 'bg-slate-100 dark:bg-slate-800'
                    }`}
                  >
                    {d.label}
                  </button>
                );
              })}
            </div>

            <textarea
              rows={3}
              value={bh.after_hours_message}
              onChange={(e) => setBh({ ...bh, after_hours_message: e.target.value })}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
            />
          </div>

          <div className="border-t border-slate-200 dark:border-slate-800 pt-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-bold text-sm">Inbound Customer Inquiry Auto-Reply</h2>
              <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
                <input
                  type="checkbox"
                  checked={inboundPolicy.reply_to_unregistered_inbound}
                  onChange={(e) =>
                    setInboundPolicy({ reply_to_unregistered_inbound: e.target.checked })
                  }
                />
                Allow New Senders
              </label>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
              When enabled, customers who message you first can receive Welcome, Business Hours, or Keyword auto-replies without being pre-saved in Contacts. They remain <code>pending</code> (never added to outbound campaigns), still respect cooldowns, quotas, and <code>STOP</code> opt-out. QR-only sending is not available until the separate Web.js adapter is implemented.
            </p>
            <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
              <input
                type="checkbox"
                checked={aiSettings.enabled}
                onChange={(e) => setAiSettings({ enabled: e.target.checked })}
              />
              Use Gemini for inbound questions when no automation rule replies
            </label>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
              Requires the Gemini key and a running persistent worker. Replies follow consent, opt-out, and safety checks.
            </p>
          </div>

          <button
            type="submit"
            className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer"
          >
            Save Automation Settings
          </button>
        </form>

        {/* Transactional Notifications Dispatcher */}
        <form
          onSubmit={sendTransactional}
          className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4 h-fit"
        >
          <h2 className="font-bold text-sm flex items-center gap-2">
            <Send className="w-4 h-4 text-sky-500" />
            Order Confirmations, Appointments & Support Notifications
          </h2>
          <p className="text-xs text-slate-500">
            Strictly sends only to explicitly opted-in contacts. Also available via authenticated API webhook <code>POST /api/automations/trigger/:type</code>.
          </p>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium mb-1">Notification Type</label>
              <select
                value={txType}
                onChange={(e) => setTxType(e.target.value as any)}
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
              >
                <option value="order_confirmation">Order Confirmation</option>
                <option value="appointment_reminder">Appointment Reminder</option>
                <option value="support">Support Ticket Update</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Opted-In Contact</label>
              <select
                required
                value={txContactId}
                onChange={(e) => setTxContactId(e.target.value)}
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
          </div>

          {txType === 'order_confirmation' && (
            <div className="grid grid-cols-3 gap-2">
              <input
                value={txOrderId}
                onChange={(e) => setTxOrderId(e.target.value)}
                placeholder="Order ID"
                className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
              />
              <input
                value={txAmount}
                onChange={(e) => setTxAmount(e.target.value)}
                placeholder="Amount"
                className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
              />
              <input
                value={txStatus}
                onChange={(e) => setTxStatus(e.target.value)}
                placeholder="Status"
                className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
              />
            </div>
          )}

          {txType === 'appointment_reminder' && (
            <div className="grid grid-cols-2 gap-2">
              <input
                type="date"
                value={txDate}
                onChange={(e) => setTxDate(e.target.value)}
                className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
              />
              <input
                type="time"
                value={txTime}
                onChange={(e) => setTxTime(e.target.value)}
                className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
              />
            </div>
          )}

          {txType === 'support' && (
            <div className="space-y-2">
              <input
                value={txTicketId}
                onChange={(e) => setTxTicketId(e.target.value)}
                placeholder="Ticket ID"
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
              />
              <input
                value={txSummary}
                onChange={(e) => setTxSummary(e.target.value)}
                placeholder="Summary"
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
              />
            </div>
          )}

          <div>
            <label className="block text-xs font-medium mb-1">Optional Schedule Time</label>
            <input
              type="datetime-local"
              value={txScheduledAt}
              onChange={(e) => setTxScheduledAt(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
            />
          </div>

          <button
            type="submit"
            className="w-full py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold cursor-pointer"
          >
            Trigger Notification
          </button>
        </form>
      </div>

      {/* Keyword Auto-Replies & Support Rules */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        <form
          onSubmit={createRule}
          className="lg:col-span-2 p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3 h-fit"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-bold text-sm flex items-center gap-2">
              <Plus className="w-4 h-4 text-emerald-500" />
              Add Keyword Auto-Reply Rule
            </h2>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={downloadSampleRulesCsv}
                className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
              >
                <Download className="w-3 h-3" /> Sample CSV
              </button>
              <button
                type="button"
                onClick={() => setShowRuleCsv(true)}
                className="px-2.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                <Upload className="w-3 h-3" /> Import CSV
              </button>
            </div>
          </div>
          <input
            required
            placeholder="Rule Name (e.g. Pricing Inquiry)"
            value={ruleName}
            onChange={(e) => setRuleName(e.target.value)}
            className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
          />
          <div className="grid grid-cols-2 gap-2">
            <select
              value={triggerType}
              onChange={(e) => setTriggerType(e.target.value as any)}
              className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
            >
              <option value="keyword">General Keyword</option>
              <option value="order_inquiry">Order Inquiry</option>
              <option value="support">Customer Support</option>
              <option value="appointment">Appointment</option>
            </select>
            <select
              value={matchMode}
              onChange={(e) => setMatchMode(e.target.value as any)}
              className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
            >
              <option value="contains">Contains</option>
              <option value="exact">Exact Match</option>
              <option value="starts_with">Starts With</option>
            </select>
          </div>
          <input
            required
            placeholder="Keywords (comma-separated: help, price, hours)"
            value={keywordsText}
            onChange={(e) => setKeywordsText(e.target.value)}
            className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
          />
          <input
            type="number"
            min={1}
            max={1440}
            value={cooldownMinutes}
            onChange={(e) => setCooldownMinutes(Number(e.target.value))}
            placeholder="Cooldown (minutes)"
            className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
          />
          <textarea
            required
            rows={3}
            value={responseTemplate}
            onChange={(e) => setResponseTemplate(e.target.value)}
            className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
          />
          <button
            type="submit"
            className="w-full py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-semibold cursor-pointer"
          >
            Add Automation Rule
          </button>
        </form>

        <div className="lg:col-span-3 space-y-3">
          {rules.map((r) => (
            <div
              key={r.id}
              className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Bot className="w-4 h-4 text-emerald-500" />
                  <span className="font-bold text-sm">{r.name}</span>
                  <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-[11px]">
                    {r.trigger_type} · {r.match_mode}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => toggleRule(r)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${
                      r.is_active
                        ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                    }`}
                  >
                    {r.is_active ? 'Active' : 'Paused'}
                  </button>
                  <button
                    onClick={() => deleteRule(r.id)}
                    className="p-1 text-rose-500 hover:bg-rose-500/10 rounded-lg cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {r.keywords.map((kw, idx) => (
                  <span
                    key={idx}
                    className="px-2 py-0.5 rounded bg-sky-500/10 text-sky-600 dark:text-sky-400 text-[11px] font-mono"
                  >
                    {kw}
                  </span>
                ))}
                <span className="text-[11px] text-slate-400 ml-auto">
                  Cooldown: {r.cooldown_minutes}m · Hits: {r.hit_count}
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/60 p-2.5 rounded-xl">
                {r.response_template}
              </p>
            </div>
          ))}
        </div>
      </div>

      {/* Rules CSV Import Modal */}
      {showRuleCsv && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleRuleCsvImport}
            className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4"
          >
            <h3 className="font-bold text-base">Import Automation Rules CSV</h3>
            <p className="text-xs text-slate-500 leading-relaxed">
              Required columns: <code>name</code>, <code>keywords</code> (separate multiple keywords with <code>;</code> or <code>|</code>), <code>response_template</code>. Optional: <code>trigger_type</code>, <code>match_mode</code>, <code>cooldown_minutes</code>, <code>is_active</code>.
            </p>
            <input
              type="file"
              accept=".csv,text/csv"
              required
              onChange={(e) => setRuleCsvFile(e.target.files?.[0] || null)}
              className="w-full text-xs"
            />
            <div className="flex justify-between items-center pt-1">
              <button
                type="button"
                onClick={downloadSampleRulesCsv}
                className="text-xs text-sky-600 dark:text-sky-400 underline cursor-pointer"
              >
                Download Sample CSV
              </button>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setShowRuleCsv(false)}
                  className="px-4 py-2 rounded-xl text-xs bg-slate-100 dark:bg-slate-800 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!ruleCsvFile}
                  className="px-4 py-2 rounded-xl text-xs bg-emerald-600 disabled:opacity-50 text-white font-semibold cursor-pointer"
                >
                  Import Rules
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </DashboardShell>
  );
}
