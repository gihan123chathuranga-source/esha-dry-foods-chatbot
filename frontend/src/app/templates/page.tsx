'use client';

import React, { useEffect, useState, useCallback } from 'react';
import { DashboardShell } from '@/components/DashboardShell';
import { apiFetch, uploadMediaAsset } from '@/lib/api';
import { FileText, Plus, Trash2, Paperclip, Image as ImageIcon } from 'lucide-react';

interface Template {
  id: number;
  name: string;
  category: string;
  content: string;
  media_type: string;
  media_filename: string;
}

const VARIABLES = ['{{name}}', '{{phone}}', '{{order_id}}', '{{amount}}', '{{date}}', '{{time}}'];

export default function TemplatesPage() {
  const [templates, setTemplates] = useState<Template[]>([]);
  const [name, setName] = useState('');
  const [category, setCategory] = useState('general');
  const [content, setContent] = useState('Hello {{name}}, ');
  const [mediaFile, setMediaFile] = useState<File | null>(null);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');

  const loadTemplates = useCallback(async () => {
    try {
      const res = await apiFetch<{ templates: Template[] }>('/api/templates');
      setTemplates(res.templates);
    } catch (err: any) {
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    loadTemplates();
  }, [loadTemplates]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setFeedback('');
    try {
      const mediaAsset = mediaFile ? await uploadMediaAsset(mediaFile) : null;
      await apiFetch('/api/templates', {
        method: 'POST',
        body: JSON.stringify({
          name,
          category,
          content,
          mediaAssetId: mediaAsset?.id ?? null
        })
      });
      setName('');
      setContent('Hello {{name}}, ');
      setMediaFile(null);
      setFeedback('Template saved.');
      loadTemplates();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleDelete = async (id: number) => {
    try {
      await apiFetch(`/api/templates/${id}`, { method: 'DELETE' });
      loadTemplates();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const previewText = content
    .replace(/\{\{name\}\}/g, 'Sarah')
    .replace(/\{\{phone\}\}/g, '15551234567')
    .replace(/\{\{order_id\}\}/g, 'ORD-1042')
    .replace(/\{\{amount\}\}/g, '$79.00')
    .replace(/\{\{date\}\}/g, '2026-12-20')
    .replace(/\{\{time\}\}/g, '10:30 AM');

  return (
    <DashboardShell>
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        {/* Form */}
        <form
          onSubmit={handleCreate}
          className="lg:col-span-2 p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-4 h-fit"
        >
          <h2 className="font-bold text-base flex items-center gap-2">
            <Plus className="w-4 h-4 text-emerald-500" />
            Create Message Template
          </h2>

          {feedback && (
            <div className="p-2.5 rounded-xl bg-emerald-500/10 text-xs text-emerald-600 dark:text-emerald-400">
              {feedback}
            </div>
          )}
          {error && (
            <div className="p-2.5 rounded-xl bg-rose-500/10 text-xs text-rose-500">{error}</div>
          )}

          <div>
            <label className="block text-xs font-medium mb-1">Template Name</label>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Appointment Reminder"
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
            />
          </div>

          <div>
            <label className="block text-xs font-medium mb-1">Category</label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
            >
              <option value="general">General</option>
              <option value="welcome">Welcome</option>
              <option value="order_confirmation">Order Confirmation</option>
              <option value="appointment_reminder">Appointment Reminder</option>
              <option value="support">Customer Support</option>
              <option value="after_hours">Business Hours / After Hours</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium mb-1">Message Content</label>
            <div className="flex flex-wrap gap-1.5 mb-2">
              {VARIABLES.map((v) => (
                <button
                  type="button"
                  key={v}
                  onClick={() => setContent((c) => `${c}${v}`)}
                  className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 hover:bg-emerald-500/15 text-[11px] font-mono cursor-pointer"
                >
                  {v}
                </button>
              ))}
            </div>
            <textarea
              required
              rows={5}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
            />
          </div>

          <div>
            <label className="block text-xs font-medium mb-1">
              Optional Attachment (Image, PDF, Document)
            </label>
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,application/pdf,.doc,.docx,.xlsx,.txt"
              onChange={(e) => setMediaFile(e.target.files?.[0] || null)}
              className="w-full text-xs"
            />
          </div>

          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
            <div className="text-[11px] font-semibold text-slate-500 mb-1">Live Preview</div>
            <div className="text-xs whitespace-pre-wrap">{previewText}</div>
          </div>

          <button
            type="submit"
            className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer"
          >
            Save Template
          </button>
        </form>

        {/* Template List */}
        <div className="lg:col-span-3 space-y-3">
          {templates.map((t) => (
            <div
              key={t.id}
              className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <FileText className="w-4 h-4 text-emerald-500" />
                  <h3 className="font-bold text-sm">{t.name}</h3>
                  <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-[11px] capitalize">
                    {t.category.replace('_', ' ')}
                  </span>
                </div>
                <button
                  onClick={() => handleDelete(t.id)}
                  className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-500/10 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-300 whitespace-pre-wrap bg-slate-50 dark:bg-slate-800/60 p-3 rounded-xl">
                {t.content}
              </p>
              {t.media_type !== 'none' && (
                <div className="flex items-center gap-1.5 text-xs text-sky-600 dark:text-sky-400">
                  {t.media_type === 'image' ? (
                    <ImageIcon className="w-3.5 h-3.5" />
                  ) : (
                    <Paperclip className="w-3.5 h-3.5" />
                  )}
                  <span>
                    Attached {t.media_type}: {t.media_filename}
                  </span>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </DashboardShell>
  );
}
