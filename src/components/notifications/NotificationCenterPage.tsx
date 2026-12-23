/**
 * Whalecy — 3-Column Persistent Notification Center
 *
 * Composition inspired by Reference Image 2, fully integrated into Whalecy's
 * Forest–Emerald–Mint design system with zero unrelated branding or sample names:
 * - Left panel: User summary, Inbox/Unread/Read/Archived buckets, Category filters with unread dots
 * - Middle panel: Search, priority filter, scrollable notification list with unread indicator & highlight
 * - Right panel: Full details, sender/source, timestamp, related document link, Read/Archive/Delete actions
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  Inbox,
  MailOpen,
  Archive,
  CheckCheck,
  Search,
  Trash2,
  ExternalLink,
  Bell,
  ArrowLeft,
  SlidersHorizontal,
  Circle,
  FileText,
  CreditCard,
  FileSpreadsheet,
  ShieldCheck,
  Package,
  Sparkles,
  Info,
} from 'lucide-react';
import { offlineStore } from '../../lib/offlineStore';
import { hasPermission } from '../../lib/permissions';
import type { ActiveView, NotificationCategory, NotificationItem } from '../../types';

type FolderFilter = 'INBOX' | 'UNREAD' | 'READ' | 'ARCHIVED';

const CATEGORY_META: Record<
  NotificationCategory,
  { label: string; dotColor: string; icon: React.ComponentType<{ className?: string }> }
> = {
  INVOICES: { label: 'Invoices', dotColor: 'bg-[#056958]', icon: FileText },
  PAYMENTS: { label: 'Payments', dotColor: 'bg-[#1CA88A]', icon: CreditCard },
  QUOTATIONS: { label: 'Quotations', dotColor: 'bg-[#2563EB]', icon: FileSpreadsheet },
  APPROVALS: { label: 'Approvals', dotColor: 'bg-[#D97706]', icon: ShieldCheck },
  INVENTORY: { label: 'Inventory', dotColor: 'bg-[#DC2626]', icon: Package },
  SUBSCRIPTION: { label: 'Subscription', dotColor: 'bg-[#7C3AED]', icon: Sparkles },
  SYSTEM: { label: 'System', dotColor: 'bg-[#475569]', icon: Info },
};

const CATEGORIES = Object.keys(CATEGORY_META) as NotificationCategory[];

function formatRelativeTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const diffMin = Math.floor((Date.now() - date.getTime()) / 60000);
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHrs = Math.floor(diffMin / 60);
  if (diffHrs < 24) return `${diffHrs}h ago`;
  const diffDays = Math.floor(diffHrs / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  return date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
}

interface NotificationCenterPageProps {
  onNavigate?: (view: ActiveView) => void;
}

export const NotificationCenterPage: React.FC<NotificationCenterPageProps> = ({
  onNavigate,
}) => {
  const [items, setItems] = useState<NotificationItem[]>(() => offlineStore.getNotifications());
  const [activeUser, setActiveUser] = useState(() => offlineStore.getActiveUser());
  const [folder, setFolder] = useState<FolderFilter>('INBOX');
  const [categoryFilter, setCategoryFilter] = useState<NotificationCategory | 'ALL'>('ALL');
  const [priorityFilter, setPriorityFilter] = useState<'ALL' | 'HIGH' | 'URGENT'>('ALL');
  const [search, setSearch] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mobileShowDetail, setMobileShowDetail] = useState(false);

  const canDeleteNotifications =
    hasPermission(activeUser, 'ORG_SETTINGS_MANAGE') ||
    activeUser.role === 'SUPER_ADMIN' ||
    activeUser.role === 'ORG_ADMIN' ||
    activeUser.role === 'MANAGER';

  useEffect(() => {
    void offlineStore.loadNotificationsAsync().then((loaded) => setItems(loaded));
    const unsub = offlineStore.subscribe(() => {
      setItems(offlineStore.getNotifications());
      setActiveUser(offlineStore.getActiveUser());
    });
    return unsub;
  }, []);

  const unreadInboxCount = useMemo(
    () => items.filter((n) => !n.isArchived && !n.isRead).length,
    [items]
  );

  const categoryCounts = useMemo(() => {
    const counts: Record<NotificationCategory, number> = {
      INVOICES: 0,
      PAYMENTS: 0,
      QUOTATIONS: 0,
      APPROVALS: 0,
      INVENTORY: 0,
      SUBSCRIPTION: 0,
      SYSTEM: 0,
    };
    for (const n of items) {
      if (!n.isArchived && !n.isRead) {
        counts[n.category] = (counts[n.category] || 0) + 1;
      }
    }
    return counts;
  }, [items]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((n) => {
      if (folder === 'ARCHIVED' && !n.isArchived) return false;
      if (folder !== 'ARCHIVED' && n.isArchived) return false;
      if (folder === 'UNREAD' && n.isRead) return false;
      if (folder === 'READ' && !n.isRead) return false;
      if (categoryFilter !== 'ALL' && n.category !== categoryFilter) return false;
      if (priorityFilter !== 'ALL' && n.priority !== priorityFilter) return false;
      if (q) {
        const hay = `${n.title} ${n.message} ${n.sourceName} ${n.relatedDocNumber || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, folder, categoryFilter, priorityFilter, search]);

  const selected = useMemo(() => {
    if (selectedId) {
      const match = filtered.find((n) => n.id === selectedId);
      if (match) return match;
    }
    return filtered[0] || null;
  }, [filtered, selectedId]);

  const handleSelect = async (item: NotificationItem) => {
    setSelectedId(item.id);
    setMobileShowDetail(true);
    if (!item.isRead) {
      await offlineStore.markNotificationReadAsync(item.id, true);
    }
  };

  const handleOpenRelated = (item: NotificationItem) => {
    if (item.targetView && onNavigate) {
      onNavigate(item.targetView);
    }
  };

  const folderButtons: Array<{
    id: FolderFilter;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    count?: number;
  }> = [
    { id: 'INBOX', label: 'Inbox', icon: Inbox, count: unreadInboxCount },
    { id: 'UNREAD', label: 'Unread', icon: Circle, count: unreadInboxCount },
    { id: 'READ', label: 'Read', icon: MailOpen },
    { id: 'ARCHIVED', label: 'Archived', icon: Archive },
  ];

  return (
    <div className="bg-white rounded-2xl border border-[#DCEAE4] shadow-sm overflow-hidden flex flex-col lg:flex-row h-[calc(100vh-140px)] min-h-[540px]">
      {/* LEFT PANEL: Profile, Folders & Categories */}
      <aside className="w-full lg:w-[230px] shrink-0 bg-[#F4F8F6] border-b lg:border-b-0 lg:border-r border-[#DCEAE4] flex flex-col overflow-y-auto">
        <div className="p-4 flex items-center gap-3 border-b border-[#DCEAE4]">
          <div className="w-10 h-10 rounded-full bg-[#0F3D36] text-[#CFF5EA] font-bold text-sm flex items-center justify-center shrink-0">
            {activeUser.name ? activeUser.name.charAt(0).toUpperCase() : 'U'}
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-[#0B1D17] truncate">
              {activeUser.name || 'Account'}
            </div>
            <div className="text-[11px] text-[#5B726B] truncate">
              {activeUser.role.replace(/_/g, ' ')}
            </div>
          </div>
        </div>

        <nav className="p-3 space-y-1" aria-label="Notification Folders">
          {folderButtons.map((btn) => {
            const Icon = btn.icon;
            const active = folder === btn.id && categoryFilter === 'ALL';
            return (
              <button
                key={btn.id}
                type="button"
                onClick={() => {
                  setFolder(btn.id);
                  setCategoryFilter('ALL');
                  setMobileShowDetail(false);
                }}
                className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-[13px] transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#CFF5EA]/70 text-[#056958] font-semibold'
                    : 'text-[#3E564F] hover:bg-white/80'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{btn.label}</span>
                </span>
                {typeof btn.count === 'number' && btn.count > 0 && (
                  <span className="text-[11px] font-bold text-[#056958] tabular-nums">
                    {btn.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="px-4 pt-3 pb-1 text-[10px] font-bold uppercase tracking-wider text-[#5B726B]">
          Categories
        </div>
        <nav className="px-3 pb-4 space-y-0.5" aria-label="Notification Categories">
          {CATEGORIES.map((cat) => {
            const meta = CATEGORY_META[cat];
            const active = categoryFilter === cat;
            const count = categoryCounts[cat];
            return (
              <button
                key={cat}
                type="button"
                onClick={() => {
                  setCategoryFilter(active ? 'ALL' : cat);
                  if (folder === 'ARCHIVED') setFolder('INBOX');
                  setMobileShowDetail(false);
                }}
                className={`w-full flex items-center justify-between px-3 py-1.5 rounded-lg text-[12.5px] transition-colors cursor-pointer ${
                  active
                    ? 'bg-white text-[#0B1D17] font-semibold shadow-2xs'
                    : 'text-[#3E564F] hover:bg-white/70'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <span className={`w-2 h-2 rounded-full shrink-0 ${meta.dotColor}`} />
                  <span className="truncate">{meta.label}</span>
                </span>
                {count > 0 && (
                  <span className="text-[10px] font-bold text-[#056958] tabular-nums">
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </aside>

      {/* MIDDLE PANEL: Search & Notification List */}
      <section
        className={`w-full lg:w-[320px] xl:w-[350px] shrink-0 bg-[#EDF4F1]/55 border-r border-[#DCEAE4] flex flex-col min-h-0 ${
          mobileShowDetail ? 'hidden lg:flex' : 'flex'
        }`}
      >
        <div className="p-3 border-b border-[#DCEAE4] space-y-2 bg-[#F8FBFA]">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-[#5B726B] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search notifications..."
                className="w-full h-9 pl-8 pr-3 rounded-lg bg-white border border-[#CBDAD4] text-xs text-[#0B1D17] placeholder:text-[#7D948C] focus:outline-none focus:ring-2 focus:ring-[#1CA88A]/30 focus:border-[#056958]"
              />
            </div>
            <button
              type="button"
              onClick={() => setShowFilters((v) => !v)}
              title="Filter priority"
              aria-label="Filter notifications"
              className={`p-2 rounded-lg border transition-colors cursor-pointer ${
                showFilters || priorityFilter !== 'ALL'
                  ? 'bg-[#056958] text-white border-[#056958]'
                  : 'bg-white text-[#3E564F] border-[#CBDAD4] hover:border-[#056958]'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
            </button>
          </div>

          {showFilters && (
            <div className="flex items-center gap-1.5 pt-1">
              {(['ALL', 'HIGH', 'URGENT'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPriorityFilter(p)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer border ${
                    priorityFilter === p
                      ? 'bg-[#0F3D36] text-white border-[#0F3D36]'
                      : 'bg-white text-[#3E564F] border-[#CBDAD4]'
                  }`}
                >
                  {p === 'ALL' ? 'All Priorities' : p}
                </button>
              ))}
              {unreadInboxCount > 0 && (
                <button
                  type="button"
                  onClick={() => void offlineStore.markAllNotificationsReadAsync()}
                  className="ml-auto text-[11px] font-semibold text-[#056958] hover:underline cursor-pointer"
                >
                  Mark all read
                </button>
              )}
            </div>
          )}
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-[#DCEAE4]">
          {filtered.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <Bell className="w-8 h-8 text-[#9FB8AF] mx-auto" />
              <div className="text-xs font-semibold text-[#0B1D17]">No notifications here</div>
              <p className="text-[11px] text-[#5B726B]">
                {folder === 'ARCHIVED'
                  ? 'Archived updates will appear here.'
                  : 'Invoices, quotations, payments, and alerts will show up automatically.'}
              </p>
            </div>
          ) : (
            filtered.map((item) => {
              const isSelected = selected?.id === item.id;
              const meta = CATEGORY_META[item.category];
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => void handleSelect(item)}
                  className={`w-full text-left px-4 py-3.5 transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-white border-l-4 border-l-[#056958]'
                      : 'hover:bg-white/75 border-l-4 border-l-transparent'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      {!item.isRead && (
                        <span className="w-2 h-2 rounded-full bg-[#1CA88A] shrink-0" aria-label="Unread" />
                      )}
                      <span className="text-[12.5px] font-semibold text-[#0B1D17] truncate">
                        {item.sourceName}
                      </span>
                      {!item.isRead && (
                        <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-[#CFF5EA] text-[#056958] uppercase shrink-0">
                          New
                        </span>
                      )}
                    </div>
                    <span className="text-[10.5px] text-[#5B726B] shrink-0 tabular-nums">
                      {formatRelativeTime(item.createdAt)}
                    </span>
                  </div>
                  <div className="text-[12.5px] font-medium text-[#1F2937] mt-1 line-clamp-1">
                    {item.title}
                  </div>
                  <p className="text-[11.5px] text-[#5B726B] mt-0.5 line-clamp-2 leading-snug">
                    {item.message}
                  </p>
                  <div className="flex items-center gap-1.5 mt-2 flex-wrap">
                    <span className="inline-flex items-center gap-1 text-[10px] font-medium px-2 py-0.5 rounded-full bg-[#F4F8F6] text-[#3E564F] border border-[#DCEAE4]">
                      <span className={`w-1.5 h-1.5 rounded-full ${meta.dotColor}`} />
                      {meta.label}
                    </span>
                    {item.relatedDocNumber && (
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[#EFF6FF] text-[#1D4ED8] border border-[#DBEAFE]">
                        {item.relatedDocNumber}
                      </span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </section>

      {/* RIGHT PANEL: Full Notification Detail & Actions */}
      <main
        className={`flex-1 flex flex-col min-w-0 min-h-0 bg-white ${
          mobileShowDetail ? 'flex' : 'hidden lg:flex'
        }`}
      >
        {!selected ? (
          <div className="flex-1 flex flex-col items-center justify-center p-10 text-center space-y-2">
            <Bell className="w-10 h-10 text-[#CBDAD4]" />
            <h2 className="text-sm font-semibold text-[#0B1D17]">Select a notification</h2>
            <p className="text-xs text-[#5B726B] max-w-xs">
              Choose an item from the list to inspect full details and open the related document.
            </p>
          </div>
        ) : (
          <>
            <header className="px-6 py-4 border-b border-[#DCEAE4] flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <button
                  type="button"
                  onClick={() => setMobileShowDetail(false)}
                  aria-label="Back to notifications list"
                  className="lg:hidden p-1.5 rounded-lg hover:bg-[#F4F8F6] text-[#3E564F] cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <div className="min-w-0">
                  <h2 className="text-base font-bold text-[#0B1D17] truncate">
                    {selected.sourceName}
                  </h2>
                  <p className="text-xs text-[#5B726B] truncate">
                    {CATEGORY_META[selected.category].label} ·{' '}
                    {new Date(selected.createdAt).toLocaleString('en-IN', {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    })}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => void offlineStore.markNotificationReadAsync(selected.id, !selected.isRead)}
                  title={selected.isRead ? 'Mark as Unread' : 'Mark as Read'}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#CBDAD4] text-xs font-medium text-[#3E564F] hover:border-[#056958] hover:text-[#056958] cursor-pointer"
                >
                  <CheckCheck className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">
                    {selected.isRead ? 'Mark Unread' : 'Mark Read'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => void offlineStore.archiveNotificationAsync(selected.id, !selected.isArchived)}
                  title={selected.isArchived ? 'Move to Inbox' : 'Archive'}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#CBDAD4] text-xs font-medium text-[#3E564F] hover:border-[#056958] hover:text-[#056958] cursor-pointer"
                >
                  <Archive className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">
                    {selected.isArchived ? 'Restore' : 'Archive'}
                  </span>
                </button>
                {canDeleteNotifications && (
                  <button
                    type="button"
                    onClick={() => void offlineStore.deleteNotificationAsync(selected.id)}
                    title="Delete notification"
                    aria-label="Delete notification"
                    className="p-1.5 rounded-lg border border-[#FECACA] text-[#B91C1C] hover:bg-[#FEF2F2] cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </header>

            <div className="flex-1 overflow-y-auto p-6 space-y-6">
              <div className="text-center">
                <div className="text-sm font-semibold text-[#056958]">{selected.title}</div>
                <div className="text-[11px] text-[#5B726B] mt-0.5">
                  {new Date(selected.createdAt).toLocaleDateString('en-IN', {
                    day: 'numeric',
                    month: 'long',
                    year: 'numeric',
                  })}
                </div>
              </div>

              <div className="bg-[#F4F8F6] border border-[#DCEAE4] rounded-2xl p-5 max-w-2xl mx-auto">
                <p className="text-[13.5px] text-[#1F2937] leading-relaxed whitespace-pre-wrap">
                  {selected.message}
                </p>
                <div className="text-[11px] text-[#5B726B] mt-4 text-right tabular-nums">
                  {new Date(selected.createdAt).toLocaleTimeString('en-IN', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </div>
              </div>

              {(selected.relatedDocNumber || selected.targetView) && (
                <div className="max-w-2xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl border border-[#CBDAD4] bg-white">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-lg bg-[#CFF5EA]/65 text-[#056958] flex items-center justify-center shrink-0">
                      {React.createElement(CATEGORY_META[selected.category].icon, {
                        className: 'w-5 h-5',
                      })}
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-[#0B1D17] truncate">
                        {selected.relatedDocNumber || CATEGORY_META[selected.category].label}
                      </div>
                      <div className="text-[11px] text-[#5B726B] truncate">
                        {selected.relatedDocType
                          ? `Related ${selected.relatedDocType.toLowerCase()} record`
                          : 'Open associated module in Whalecy'}
                      </div>
                    </div>
                  </div>
                  {selected.targetView && onNavigate && (
                    <button
                      type="button"
                      onClick={() => handleOpenRelated(selected)}
                      className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[#056958] hover:bg-[#0F3D36] text-white text-xs font-semibold transition-colors cursor-pointer shrink-0"
                    >
                      <span>Open Document</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </main>
    </div>
  );
};
