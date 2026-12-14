'use client';

import React, { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Bot, LoaderCircle, MessageCircle, Plus, Send, Sparkles } from 'lucide-react';
import { DashboardShell } from '@/components/DashboardShell';
import { apiFetch } from '@/lib/api';

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

interface ChatStatus {
  configured: boolean;
  model: string;
}

const SESSION_STORAGE_KEY = 'wa_ai_chat_session_v1';

function createSessionId() {
  return crypto.randomUUID();
}

export default function AiChatPage() {
  const [sessionId, setSessionId] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [status, setStatus] = useState<ChatStatus | null>(null);
  const [draft, setDraft] = useState('');
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const bottomRef = useRef<HTMLDivElement>(null);

  const loadConversation = useCallback(async (id: string) => {
    setLoadingHistory(true);
    setError('');
    try {
      const response = await apiFetch<{ messages: ChatMessage[] }>(
        `/api/ai/conversations/${encodeURIComponent(id)}`
      );
      setMessages(response.messages);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load this conversation.');
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  useEffect(() => {
    const savedId = localStorage.getItem(SESSION_STORAGE_KEY);
    const id = savedId || createSessionId();
    localStorage.setItem(SESSION_STORAGE_KEY, id);
    setSessionId(id);
    loadConversation(id);

    apiFetch<ChatStatus>('/api/ai/status')
      .then(setStatus)
      .catch(() => setStatus(null));
  }, [loadConversation]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  const startNewConversation = () => {
    if (sending) return;
    const id = createSessionId();
    localStorage.setItem(SESSION_STORAGE_KEY, id);
    setSessionId(id);
    setMessages([]);
    setError('');
    setDraft('');
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const message = draft.trim();
    if (!sessionId || !message || sending || message.length > 2000) return;

    setError('');
    setSending(true);
    setDraft('');
    setMessages((current) => [...current, { role: 'user', content: message }]);

    try {
      const response = await apiFetch<{ reply: string }>('/api/ai/chat', {
        method: 'POST',
        body: JSON.stringify({ sessionId, message })
      });
      setMessages((current) => [...current, { role: 'assistant', content: response.reply }]);
    } catch (sendError) {
      setMessages((current) => current.slice(0, -1));
      setDraft(message);
      setError(sendError instanceof Error ? sendError.message : 'The assistant could not respond. Please try again.');
    } finally {
      setSending(false);
    }
  };

  return (
    <DashboardShell>
      <section className="mx-auto flex min-h-[min(74vh,760px)] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-4 dark:border-slate-800 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
              <Bot className="h-5 w-5" />
            </div>
            <div>
              <h1 className="font-semibold">Esha AI Customer Service</h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Answers grounded in your saved support and product information
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {status && (
              <span className={`hidden rounded-full px-2.5 py-1 text-[11px] font-medium sm:inline-flex ${
                status.configured
                  ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                  : 'bg-amber-500/10 text-amber-700 dark:text-amber-400'
              }`}>
                {status.configured ? status.model : 'Gemini not configured'}
              </span>
            )}
            <button
              type="button"
              onClick={startNewConversation}
              disabled={sending}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              <Plus className="h-3.5 w-3.5" />
              New chat
            </button>
          </div>
        </header>

        <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-6" aria-live="polite">
          {loadingHistory ? (
            <div className="flex h-40 items-center justify-center gap-2 text-sm text-slate-500">
              <LoaderCircle className="h-4 w-4 animate-spin" />
              Loading conversation…
            </div>
          ) : messages.length === 0 ? (
            <div className="mx-auto flex max-w-md flex-col items-center py-12 text-center">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                <Sparkles className="h-6 w-6" />
              </div>
              <h2 className="text-lg font-semibold">How can I help?</h2>
              <p className="mt-2 text-sm leading-6 text-slate-500 dark:text-slate-400">
                Ask about saved product prices, ordering, delivery, or support. The assistant will ask for confirmation when business information isn’t available.
              </p>
            </div>
          ) : (
            messages.map((message, index) => (
              <div key={`${index}-${message.role}`} className={`flex ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div className={`max-w-[88%] whitespace-pre-wrap break-words rounded-2xl px-4 py-3 text-sm leading-6 sm:max-w-[75%] ${
                  message.role === 'user'
                    ? 'rounded-br-md bg-emerald-600 text-white'
                    : 'rounded-bl-md bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-100'
                }`}>
                  {message.content}
                </div>
              </div>
            ))
          )}

          {sending && (
            <div className="flex justify-start">
              <div className="flex items-center gap-2 rounded-2xl rounded-bl-md bg-slate-100 px-4 py-3 text-sm text-slate-500 dark:bg-slate-800 dark:text-slate-300">
                <span className="flex gap-1" aria-hidden="true">
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-current [animation-delay:-0.2s]" />
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-current [animation-delay:-0.1s]" />
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-current" />
                </span>
                Thinking…
              </div>
            </div>
          )}
          <div ref={bottomRef} />
        </div>

        <div className="border-t border-slate-200 p-3 dark:border-slate-800 sm:p-4">
          {!status?.configured && status && (
            <p className="mb-3 rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
              Add GEMINI_API_KEY to backend/.env and restart the backend to enable AI replies.
            </p>
          )}
          {error && (
            <p role="alert" className="mb-3 rounded-lg bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              {error}
            </p>
          )}
          <form onSubmit={handleSubmit} className="flex items-end gap-2">
            <label htmlFor="ai-chat-message" className="sr-only">Message</label>
            <textarea
              id="ai-chat-message"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
              }}
              maxLength={2000}
              rows={1}
              placeholder="Type a message…"
              disabled={sending || loadingHistory || !status?.configured}
              className="max-h-32 min-h-11 flex-1 resize-y rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-sm outline-none transition focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800"
            />
            <button
              type="submit"
              aria-label="Send message"
              disabled={sending || loadingHistory || !draft.trim() || !status?.configured}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {sending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            </button>
          </form>
          <div className="mt-2 flex items-center justify-between px-1 text-[10px] text-slate-400">
            <span className="inline-flex items-center gap-1"><MessageCircle className="h-3 w-3" /> Sinhala, Singlish, or English</span>
            <span>{draft.length}/2000</span>
          </div>
        </div>
      </section>
    </DashboardShell>
  );
}
