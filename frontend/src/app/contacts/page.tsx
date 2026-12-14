'use client';

import React, { useEffect, useState, useCallback } from 'react';
import { DashboardShell } from '@/components/DashboardShell';
import { apiFetch } from '@/lib/api';
import {
  UserPlus,
  Upload,
  Search,
  Ban,
  CheckCircle2,
  Trash2,
  FolderPlus,
  Users
} from 'lucide-react';

interface Contact {
  id: number;
  name: string;
  phone: string;
  email: string;
  tags: string[];
  custom_fields: Record<string, string>;
  opt_in_status: 'opted_in' | 'pending' | 'opted_out';
  opt_in_source: string;
  blacklisted: boolean;
  blacklist_reason: string;
  notes: string;
}

interface Group {
  id: number;
  name: string;
  description: string;
  member_count: number;
  eligible_count: number;
}

export default function ContactsPage() {
  const [tab, setTab] = useState<'contacts' | 'groups'>('contacts');
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');

  // Add Contact modal
  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [optInStatus, setOptInStatus] = useState<'opted_in' | 'pending' | 'opted_out'>('opted_in');
  const [optInSource, setOptInSource] = useState('website_form');
  const [notes, setNotes] = useState('');

  // CSV Import modal
  const [showCsv, setShowCsv] = useState(false);
  const [csvFile, setCsvFile] = useState<File | null>(null);
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [csvDefaultOptIn, setCsvDefaultOptIn] = useState<'opted_in' | 'pending'>('opted_in');
  const [csvGroupId, setCsvGroupId] = useState('');

  // Add Group modal
  const [showGroupModal, setShowGroupModal] = useState(false);
  const [groupName, setGroupName] = useState('');
  const [groupDesc, setGroupDesc] = useState('');
  const [selectedContactIds, setSelectedContactIds] = useState<number[]>([]);

  const loadData = useCallback(async () => {
    try {
      const [cRes, gRes] = await Promise.all([
        apiFetch<{ contacts: Contact[] }>(
          `/api/contacts?search=${encodeURIComponent(search)}&status=${encodeURIComponent(statusFilter)}`
        ),
        apiFetch<{ groups: Group[] }>('/api/contacts/groups/list')
      ]);
      setContacts(cRes.contacts);
      setGroups(gRes.groups);
    } catch (err: any) {
      setError(err.message);
    }
  }, [search, statusFilter]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleCreateContact = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setFeedback('');
    try {
      await apiFetch('/api/contacts', {
        method: 'POST',
        body: JSON.stringify({
          name,
          phone,
          email,
          opt_in_status: optInStatus,
          opt_in_source: optInSource,
          notes
        })
      });
      setShowAdd(false);
      setName('');
      setPhone('');
      setEmail('');
      setNotes('');
      setFeedback('Contact added successfully.');
      loadData();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleCsvImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!csvFile) return;
    setError('');
    setFeedback('');
    const fd = new FormData();
    fd.append('file', csvFile);
    fd.append('consentConfirmed', String(consentConfirmed));
    fd.append('defaultOptInStatus', csvDefaultOptIn);
    if (csvGroupId) fd.append('groupId', csvGroupId);

    try {
      const res = await apiFetch<{
        imported: number;
        skippedDuplicate: number;
        skippedInvalid: number;
      }>('/api/contacts/import-csv', {
        method: 'POST',
        body: fd
      });
      setShowCsv(false);
      setCsvFile(null);
      setConsentConfirmed(false);
      setFeedback(
        `CSV imported: ${res.imported} added, ${res.skippedDuplicate} duplicate(s) skipped, ${res.skippedInvalid} invalid.`
      );
      loadData();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const toggleBlacklist = async (c: Contact) => {
    setError('');
    try {
      await apiFetch(`/api/contacts/${c.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          blacklisted: !c.blacklisted,
          opt_in_status: !c.blacklisted ? 'opted_out' : 'opted_in',
          blacklist_reason: !c.blacklisted ? 'Blacklisted by administrator' : ''
        })
      });
      loadData();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const deleteContact = async (id: number) => {
    try {
      await apiFetch(`/api/contacts/${id}`, { method: 'DELETE' });
      loadData();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await apiFetch('/api/contacts/groups', {
        method: 'POST',
        body: JSON.stringify({
          name: groupName,
          description: groupDesc,
          contactIds: selectedContactIds
        })
      });
      setShowGroupModal(false);
      setGroupName('');
      setGroupDesc('');
      setSelectedContactIds([]);
      setFeedback('Contact group created.');
      loadData();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const deleteGroup = async (id: number) => {
    try {
      await apiFetch(`/api/contacts/groups/${id}`, { method: 'DELETE' });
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
            onClick={() => setTab('contacts')}
            className={`px-4 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition ${
              tab === 'contacts'
                ? 'bg-emerald-600 text-white'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            Contacts ({contacts.length})
          </button>
          <button
            onClick={() => setTab('groups')}
            className={`px-4 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition ${
              tab === 'groups'
                ? 'bg-emerald-600 text-white'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            Groups ({groups.length})
          </button>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => setShowCsv(true)}
            className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" /> Import CSV
          </button>
          {tab === 'contacts' ? (
            <button
              onClick={() => setShowAdd(true)}
              className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <UserPlus className="w-3.5 h-3.5" /> Add Contact
            </button>
          ) : (
            <button
              onClick={() => setShowGroupModal(true)}
              className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <FolderPlus className="w-3.5 h-3.5" /> New Group
            </button>
          )}
        </div>
      </div>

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

      {tab === 'contacts' ? (
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap gap-3 items-center justify-between">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name, phone, or email..."
                className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
            >
              <option value="all">All Statuses</option>
              <option value="opted_in">Opted In Only</option>
              <option value="pending">Pending Consent</option>
              <option value="opted_out">Opted Out</option>
              <option value="blacklisted">Blacklisted</option>
            </select>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-3 font-semibold">Name</th>
                  <th className="px-4 py-3 font-semibold">Phone</th>
                  <th className="px-4 py-3 font-semibold">Consent Status</th>
                  <th className="px-4 py-3 font-semibold">Source</th>
                  <th className="px-4 py-3 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {contacts.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                      No contacts found. Add opted-in contacts or import a consented CSV list.
                    </td>
                  </tr>
                ) : (
                  contacts.map((c) => (
                    <tr key={c.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-3 font-medium">
                        <div>{c.name}</div>
                        {c.email && <div className="text-[11px] text-slate-400">{c.email}</div>}
                      </td>
                      <td className="px-4 py-3 font-mono">+{c.phone}</td>
                      <td className="px-4 py-3">
                        {c.blacklisted ? (
                          <span className="px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-400 font-semibold">
                            Blacklisted
                          </span>
                        ) : c.opt_in_status === 'opted_in' ? (
                          <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-semibold">
                            Opted In
                          </span>
                        ) : c.opt_in_status === 'opted_out' ? (
                          <span className="px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-400 font-semibold">
                            Opted Out
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 font-semibold">
                            Pending
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-slate-500">{c.opt_in_source || '—'}</td>
                      <td className="px-4 py-3 text-right space-x-2">
                        <button
                          onClick={() => toggleBlacklist(c)}
                          className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1 cursor-pointer"
                          title={c.blacklisted ? 'Restore Opt-In' : 'Blacklist / Opt-Out'}
                        >
                          {c.blacklisted ? (
                            <>
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" /> Unblock
                            </>
                          ) : (
                            <>
                              <Ban className="w-3.5 h-3.5 text-amber-500" /> Blacklist
                            </>
                          )}
                        </button>
                        <button
                          onClick={() => deleteContact(c.id)}
                          className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-500/10 inline-flex cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {groups.length === 0 ? (
            <div className="col-span-full p-8 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center text-xs text-slate-500">
              No CRM groups yet. Create a group from your opted-in contacts (no WhatsApp group scraping is ever performed).
            </div>
          ) : (
            groups.map((g) => (
              <div
                key={g.id}
                className="p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col justify-between gap-3"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <h3 className="font-bold text-sm flex items-center gap-2">
                      <Users className="w-4 h-4 text-emerald-500" />
                      {g.name}
                    </h3>
                    <button
                      onClick={() => deleteGroup(g.id)}
                      className="text-rose-500 hover:bg-rose-500/10 p-1 rounded-lg cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <p className="text-xs text-slate-500 mt-1">{g.description || 'No description'}</p>
                </div>
                <div className="text-xs pt-2 border-t border-slate-100 dark:border-slate-800 flex justify-between">
                  <span>{g.member_count} total member(s)</span>
                  <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                    {g.eligible_count || 0} opted-in
                  </span>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* Add Contact Modal */}
      {showAdd && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateContact}
            className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4"
          >
            <h3 className="font-bold text-base">Add Consented Contact</h3>
            <input
              required
              placeholder="Full Name *"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
            />
            <input
              required
              placeholder="Phone with country code (e.g. 15551234567) *"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
            />
            <input
              type="email"
              placeholder="Email (optional)"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
            />
            <div className="grid grid-cols-2 gap-3">
              <select
                value={optInStatus}
                onChange={(e) => setOptInStatus(e.target.value as any)}
                className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
              >
                <option value="opted_in">Explicitly Opted In</option>
                <option value="pending">Pending Consent</option>
                <option value="opted_out">Opted Out</option>
              </select>
              <input
                placeholder="Consent Source"
                value={optInSource}
                onChange={(e) => setOptInSource(e.target.value)}
                className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
              />
            </div>
            <textarea
              placeholder="Notes (optional)"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAdd(false)}
                className="px-4 py-2 rounded-xl text-xs bg-slate-100 dark:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl text-xs bg-emerald-600 text-white font-semibold cursor-pointer"
              >
                Save Contact
              </button>
            </div>
          </form>
        </div>
      )}

      {/* CSV Import Modal */}
      {showCsv && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleCsvImport}
            className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4"
          >
            <h3 className="font-bold text-base">Import Contacts via CSV</h3>
            <p className="text-xs text-slate-500">
              CSV columns supported: <code>name</code>, <code>phone</code>, <code>email</code>, <code>tags</code>, plus any custom columns for <code>{'{{variable}}'}</code> templates.
            </p>
            <input
              type="file"
              accept=".csv,text/csv"
              required
              onChange={(e) => setCsvFile(e.target.files?.[0] || null)}
              className="w-full text-xs"
            />
            <div className="grid grid-cols-2 gap-3">
              <select
                value={csvDefaultOptIn}
                onChange={(e) => setCsvDefaultOptIn(e.target.value as any)}
                className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
              >
                <option value="opted_in">Opted In (Consented)</option>
                <option value="pending">Pending Consent</option>
              </select>
              <select
                value={csvGroupId}
                onChange={(e) => setCsvGroupId(e.target.value)}
                className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
              >
                <option value="">No Group</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </div>
            <label className="flex items-start gap-2 text-xs text-amber-700 dark:text-amber-300 bg-amber-500/10 p-3 rounded-xl border border-amber-500/20">
              <input
                type="checkbox"
                checked={consentConfirmed}
                onChange={(e) => setConsentConfirmed(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                I confirm these contacts explicitly opted in to receive WhatsApp messages from us and were NOT purchased, scraped, or harvested.
              </span>
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCsv(false)}
                className="px-4 py-2 rounded-xl text-xs bg-slate-100 dark:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!consentConfirmed || !csvFile}
                className="px-4 py-2 rounded-xl text-xs bg-emerald-600 disabled:opacity-50 text-white font-semibold cursor-pointer"
              >
                Import CSV
              </button>
            </div>
          </form>
        </div>
      )}

      {/* New Group Modal */}
      {showGroupModal && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateGroup}
            className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-4"
          >
            <h3 className="font-bold text-base">Create Contact Group</h3>
            <input
              required
              placeholder="Group Name *"
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
            />
            <input
              placeholder="Description"
              value={groupDesc}
              onChange={(e) => setGroupDesc(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
            />
            <div>
              <div className="text-xs font-medium mb-1.5">Select Opted-In Contacts</div>
              <div className="max-h-44 overflow-y-auto border border-slate-200 dark:border-slate-700 rounded-xl p-2 space-y-1">
                {contacts
                  .filter((c) => c.opt_in_status === 'opted_in' && !c.blacklisted)
                  .map((c) => (
                    <label key={c.id} className="flex items-center gap-2 text-xs py-1">
                      <input
                        type="checkbox"
                        checked={selectedContactIds.includes(c.id)}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedContactIds((prev) => [...prev, c.id]);
                          } else {
                            setSelectedContactIds((prev) => prev.filter((id) => id !== c.id));
                          }
                        }}
                      />
                      <span>
                        {c.name} (+{c.phone})
                      </span>
                    </label>
                  ))}
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowGroupModal(false)}
                className="px-4 py-2 rounded-xl text-xs bg-slate-100 dark:bg-slate-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl text-xs bg-emerald-600 text-white font-semibold cursor-pointer"
              >
                Create Group
              </button>
            </div>
          </form>
        </div>
      )}
    </DashboardShell>
  );
}
