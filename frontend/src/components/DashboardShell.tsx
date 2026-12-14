'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useApp } from './AppProvider';
import {
  LayoutDashboard,
  QrCode,
  Users,
  FileText,
  Send,
  ListOrdered,
  Bot,
  ShieldCheck,
  Sun,
  Moon,
  LogOut,
  Menu,
  X,
  AlertTriangle,
  MessageCircle
} from 'lucide-react';

const NAV_ITEMS = [
  { href: '/', label: 'Dashboard', icon: LayoutDashboard },
  { href: '/connection', label: 'QR & Connection', icon: QrCode },
  { href: '/contacts', label: 'Contacts & Groups', icon: Users },
  { href: '/templates', label: 'Templates', icon: FileText },
  { href: '/campaigns', label: 'Campaigns & Send', icon: Send },
  { href: '/queue', label: 'Queue & History', icon: ListOrdered },
  { href: '/automations', label: 'Automations', icon: Bot },
  { href: '/ai', label: 'AI Customer Chat', icon: MessageCircle },
  { href: '/safety', label: 'Safety & Settings', icon: ShieldCheck }
];

export function DashboardShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { user, theme, toggleTheme, logout, whatsappStatus, safetyState } = useApp();
  const [mobileOpen, setMobileOpen] = useState(false);

  const waBadge = (() => {
    const st = whatsappStatus?.status || 'disconnected';
    if (st === 'ready') return { label: 'Connected', cls: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30' };
    if (st === 'qr_required') return { label: 'Scan QR', cls: 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30' };
    if (st === 'initializing' || st === 'authenticated') return { label: 'Connecting...', cls: 'bg-sky-500/15 text-sky-600 dark:text-sky-400 border-sky-500/30' };
    return { label: 'Disconnected', cls: 'bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/30' };
  })();

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-slate-950">
      {/* Mobile Sidebar Overlay */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 lg:hidden"
          onClick={() => setMobileOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 w-64 bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 flex flex-col transition-transform lg:static lg:translate-x-0 ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-16 px-5 flex items-center justify-between border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-emerald-600 text-white flex items-center justify-center font-bold text-sm">
              WA
            </div>
            <div>
              <div className="font-bold text-sm leading-tight">WA Auto Console</div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">Safety-First Engine</div>
            </div>
          </div>
          <button className="lg:hidden p-1" onClick={() => setMobileOpen(false)}>
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = pathname === item.href;
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setMobileOpen(false)}
                className={`flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition ${
                  active
                    ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
                {item.href === '/safety' && safetyState?.is_halted === 1 && (
                  <span className="ml-auto w-2 h-2 rounded-full bg-rose-500 animate-pulse" />
                )}
              </Link>
            );
          })}
        </nav>

        <div className="p-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
          <div className="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800/70 flex items-center justify-between text-xs">
            <span className="font-medium truncate">{user?.username}</span>
            <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 uppercase text-[10px] font-semibold">
              {user?.role}
            </span>
          </div>
          <button
            onClick={logout}
            className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 transition cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 px-4 lg:px-6 bg-white/80 dark:bg-slate-900/80 backdrop-blur border-b border-slate-200 dark:border-slate-800 flex items-center justify-between sticky top-0 z-30">
          <div className="flex items-center gap-3">
            <button
              className="lg:hidden p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              onClick={() => setMobileOpen(true)}
            >
              <Menu className="w-5 h-5" />
            </button>
            <h2 className="font-semibold text-sm sm:text-base">
              {NAV_ITEMS.find((n) => n.href === pathname)?.label || 'Dashboard'}
            </h2>
          </div>

          <div className="flex items-center gap-3">
            <Link
              href="/connection"
              className={`px-3 py-1.5 rounded-full text-xs font-semibold border flex items-center gap-1.5 ${waBadge.cls}`}
            >
              <span className="w-2 h-2 rounded-full bg-current" />
              WhatsApp: {waBadge.label}
            </Link>

            <button
              onClick={toggleTheme}
              className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
              title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            >
              {theme === 'dark' ? (
                <Sun className="w-4 h-4 text-amber-400" />
              ) : (
                <Moon className="w-4 h-4 text-slate-700" />
              )}
            </button>
          </div>
        </header>

        {/* Global Safety Halt Banner */}
        {safetyState?.is_halted === 1 && (
          <div className="bg-rose-600 text-white px-4 lg:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-sm">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <div>
                <span className="font-bold">SAFETY HALT ACTIVE: </span>
                <span>{safetyState.halt_reason || 'Outgoing messages paused pending administrator review.'}</span>
              </div>
            </div>
            <Link
              href="/safety"
              className="px-3 py-1.5 rounded-lg bg-white text-rose-700 font-semibold text-xs hover:bg-rose-50 transition"
            >
              Review & Resolve
            </Link>
          </div>
        )}

        <main className="flex-1 p-4 lg:p-6 max-w-7xl w-full mx-auto space-y-6">
          {children}
        </main>
      </div>
    </div>
  );
}
