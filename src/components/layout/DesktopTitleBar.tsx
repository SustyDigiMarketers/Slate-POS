/**
 * Whalecy — Responsive Application Header (Topbar)
 *
 * - Displays centralized 500x500 PNG Company Logo & organization title
 * - Preserves Quick Add, interactive Notifications popover, Settings link, Profile trigger, and desktop window controls
 */

import React, { useState, useEffect, useRef } from 'react';
import { offlineStore } from '../../lib/offlineStore';
import { BRAND_NAME, getActiveBrandLogoUrl } from '../../lib/branding';
import {
  Minus,
  Square,
  Copy,
  X,
  Menu,
  Plus,
  Bell,
  Settings,
  LogOut,
} from 'lucide-react';
import { SaveStatusIndicator } from '../common/SaveStatusIndicator';
import { BrandLogo } from '../common/BrandLogo';
import { ActiveView } from './Sidebar';
import {
  isDesktopRuntime,
  minimizeWindow,
  toggleMaximizeWindow,
  closeWindow,
} from '../../lib/desktopBridge';
import { canAccessView } from '../../lib/roleNavigation';
import { hasAnyPermission, GranularPermission } from '../../lib/permissions';

const QUICK_CREATE_PERMS: readonly GranularPermission[] = [
  'POS_CHECKOUT',
  'JOURNAL_MANAGE',
  'SUPPLIER_BILLS_MANAGE',
  'CREDIT_NOTES_MANAGE',
  'QUOTES_CREATE',
  'EXPENSES_MANAGE',
  'CUSTOMERS_CREATE',
  'SUPPLIERS_MANAGE',
  'PRODUCTS_CREATE',
];

export interface DesktopTitleBarProps {
  onToggleMobileMenu?: () => void;
  onNavigateToView?: (view: ActiveView) => void;
  onOpenProfile?: () => void;
  onOpenQuickCreate?: () => void;
  onSignOut?: () => void;
  unreadCount?: number;
  notifications?: Array<{ id: string; title: string; desc: string; time: string }>;
  onDismissAllNotifications?: () => void;
}

export const DesktopTitleBar: React.FC<DesktopTitleBarProps> = ({
  onToggleMobileMenu,
  onNavigateToView,
  onOpenProfile,
  onOpenQuickCreate,
  onSignOut,
  unreadCount = 0,
  notifications = [],
  onDismissAllNotifications,
}) => {
  const [pendingCount, setPendingCount] = useState(offlineStore.getPendingOutboxCount());
  const [saveStatus, setSaveStatus] = useState(offlineStore.getSaveStatus());
  const [isMaximized, setIsMaximized] = useState(false);
  const [isDesktop, setIsDesktop] = useState(false);
  const [activeUser, setActiveUser] = useState(offlineStore.getActiveUser());
  const [currentOrg, setCurrentOrg] = useState(offlineStore.getOrganization());
  const [isSubscriptionBlocked, setIsSubscriptionBlocked] = useState(
    offlineStore.isSubscriptionBlocked()
  );
  const [isNotificationOpen, setIsNotificationOpen] = useState(false);

  const notificationRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setIsDesktop(isDesktopRuntime());
    const unsub = offlineStore.subscribe(() => {
      setPendingCount(offlineStore.getPendingOutboxCount());
      setSaveStatus(offlineStore.getSaveStatus());
      setActiveUser(offlineStore.getActiveUser());
      setCurrentOrg(offlineStore.getOrganization());
      setIsSubscriptionBlocked(offlineStore.isSubscriptionBlocked());
    });
    return unsub;
  }, []);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (notificationRef.current && !notificationRef.current.contains(e.target as Node)) {
        setIsNotificationOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsNotificationOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, []);

  const canQuickCreate =
    !isSubscriptionBlocked && hasAnyPermission(activeUser, QUICK_CREATE_PERMS);
  const canOpenSettings =
    !isSubscriptionBlocked && canAccessView(activeUser.role, 'SETTINGS');
  const brandLogoUrl = getActiveBrandLogoUrl(currentOrg);

  const handleClose = () => {
    void closeWindow();
  };

  const handleMaximizeRestore = () => {
    void toggleMaximizeWindow().then((nextState) => {
      setIsMaximized(nextState);
    });
  };

  const handleMinimize = () => {
    void minimizeWindow();
  };

  return (
    <header
      data-tauri-drag-region
      className="bg-[#0B1D17] text-white text-xs px-2.5 sm:px-4 h-12 flex items-center justify-between border-b border-[#1CA88A]/20 select-none shrink-0 gap-2 z-30 relative"
      style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
    >
      {/* 1. LEFT SIDE: Centralized Company Logo & Organization Strip */}
      <div
        className="flex items-center gap-2 sm:gap-2.5 shrink-0 min-w-0"
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      >
        {/* Mobile Header Left Side (< 768px) */}
        <div className="md:hidden flex items-center gap-2 shrink-0 select-none min-w-0">
          <BrandLogo
            src={brandLogoUrl}
            alt={BRAND_NAME}
            className="w-7 h-7 rounded-lg object-contain border border-[#7FE0C7]/35 bg-[#0F3D36] shrink-0"
          />
          <div className="min-w-0">
            <div className="font-bold text-white text-xs tracking-tight leading-none">{BRAND_NAME}</div>
            <div className="text-[10px] text-[#7FE0C7] font-medium leading-none mt-0.5 truncate max-w-[110px]">
              {currentOrg.name || 'Workspace'}
            </div>
          </div>
        </div>

        {/* Tablet & Desktop Header Left Side (>= 768px) */}
        <div className="hidden md:flex items-center gap-2.5 shrink-0 select-none">
          <BrandLogo
            src={brandLogoUrl}
            alt={BRAND_NAME}
            className="w-7 h-7 rounded-lg object-contain border border-[#7FE0C7]/35 bg-[#0F3D36]"
          />
          <div className="flex flex-col">
            <div className="flex items-center gap-1.5 leading-none">
              <span className="font-bold text-white text-xs tracking-tight">{BRAND_NAME}</span>
              <span className="text-[#7FE0C7]/60 text-[10px]">·</span>
              <span className="text-[11px] text-[#7FE0C7] font-semibold">{currentOrg.name || 'Workspace'}</span>
            </div>
            <span className="text-[10px] text-[#B8DDD3] font-normal mt-0.5">Finance &amp; Business Management</span>
          </div>
        </div>
      </div>

      {/* 2. CENTER: Clean Draggable Title Strip */}
      <div className="flex-1 h-full min-w-2 flex items-center justify-center">
        <div className="w-12 h-1 rounded-full bg-[#CFF5EA]/15 hidden lg:block" />
      </div>

      {/* 3. RIGHT SIDE: Quick Actions, Notifications, Settings, Profile & Window Controls */}
      <div
        className="flex items-center gap-1.5 sm:gap-2.5 shrink-0"
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      >
        {/* Save Status Telemetry */}
        {!isSubscriptionBlocked && (
          <SaveStatusIndicator
            variant="header"
            state={saveStatus.state}
            error={saveStatus.lastError}
            lastSavedAt={saveStatus.lastSavedAt}
            pendingCount={pendingCount}
            isOnline={saveStatus.isOnline}
            onRetry={() => void offlineStore.retryFailedSync()}
          />
        )}

        {/* Quick Add '+' Button */}
        {onOpenQuickCreate && canQuickCreate && (
          <button
            type="button"
            onClick={onOpenQuickCreate}
            title="Quick Add (Invoice, Product, Customer, Expense)"
            className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[30px] rounded-lg bg-[#056958] hover:bg-[#1CA88A] hover:text-[#0B1D17] text-white border border-[#1CA88A]/45 text-[11px] font-semibold transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden md:inline">Quick Add</span>
          </button>
        )}

        {/* Interactive Notifications Popover */}
        <div className="relative" ref={notificationRef}>
          <button
            type="button"
            onClick={() => setIsNotificationOpen((open) => !open)}
            title="Notifications"
            aria-label="Notifications"
            className="slate-btn-icon-dark p-1.5 relative"
          >
            <Bell className="w-4 h-4" />
            {unreadCount > 0 && (
              <span className="absolute top-0.5 right-0.5 w-2 h-2 bg-[#7FE0C7] rounded-full ring-2 ring-[#0B1D17]" />
            )}
          </button>

          {isNotificationOpen && (
            <div className="absolute right-0 top-full mt-2 w-72 sm:w-80 bg-white border border-[#CBDAD4] rounded-xl shadow-xl py-2 z-50 text-[#0B1D17]">
              <div className="px-3.5 py-2 flex items-center justify-between border-b border-[#DCEAE4]">
                <span className="text-xs font-bold text-[#0F3D36]">Notifications</span>
                {unreadCount > 0 && (
                  <span className="text-[10px] bg-[#CFF5EA] text-[#056958] font-bold px-2 py-0.5 rounded-md">
                    {unreadCount} New
                  </span>
                )}
              </div>
              <div className="max-h-60 overflow-y-auto divide-y divide-[#DCEAE4]">
                {notifications.length === 0 ? (
                  <div className="p-4 text-center text-xs text-[#5B726B]">No notifications</div>
                ) : (
                  notifications.map((n) => (
                    <div key={n.id} className="p-3 hover:bg-[#E6F7F2]/60 transition-colors">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-[#0B1D17]">{n.title}</span>
                        <span className="text-[10px] text-[#5B726B] tabular-nums">{n.time}</span>
                      </div>
                      <p className="text-[11px] text-[#3E564F] mt-0.5">{n.desc}</p>
                    </div>
                  ))
                )}
              </div>
              {notifications.length > 0 && onDismissAllNotifications && (
                <div className="p-2 border-t border-[#DCEAE4] bg-[#F4F8F6] text-center">
                  <button
                    type="button"
                    onClick={() => {
                      onDismissAllNotifications();
                      setIsNotificationOpen(false);
                    }}
                    className="text-[11px] text-[#056958] font-semibold hover:underline cursor-pointer"
                  >
                    Dismiss all notifications
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Settings Gear Icon */}
        {canOpenSettings && (
          <button
            type="button"
            onClick={() => onNavigateToView?.('SETTINGS')}
            title="All Settings & Preferences"
            aria-label="Configure Settings"
            className="slate-btn-icon-dark p-1.5"
          >
            <Settings className="w-4 h-4" />
          </button>
        )}

        {/* Profile Avatar with Authenticated Name & Role */}
        <button
          type="button"
          onClick={onOpenProfile}
          title={`${activeUser.name} (${activeUser.role}) — User Profile & Role Controls`}
          aria-label={`${activeUser.name} (${activeUser.role})`}
          className="flex items-center gap-1.5 sm:gap-2 p-0.5 sm:pl-1 sm:pr-2.5 sm:py-0.5 rounded-lg hover:bg-[#0F3D36] transition-colors cursor-pointer border border-[#1CA88A]/30 min-w-0 sm:max-w-[190px] shrink-0"
        >
          {activeUser.avatarUrl ? (
            <img
              src={activeUser.avatarUrl}
              alt={activeUser.name}
              className="w-6 h-6 rounded-md object-cover border border-[#7FE0C7]/45 shrink-0"
            />
          ) : (
            <div className="w-6 h-6 rounded-md bg-[#CFF5EA] text-[#0B1D17] flex items-center justify-center font-bold text-[11px] shrink-0">
              {activeUser.name ? activeUser.name.charAt(0).toUpperCase() : 'U'}
            </div>
          )}
          <div className="hidden sm:flex flex-col text-left leading-tight min-w-0">
            <span className="font-semibold text-white text-[11px] truncate max-w-[120px]">
              {activeUser.name}
            </span>
            <span className="text-[9px] text-[#7FE0C7] font-semibold uppercase truncate max-w-[120px]">
              {activeUser.role}
            </span>
          </div>
        </button>

        {/* Immediate Icon-Only Sign Out beside Profile */}
        {onSignOut && (
          <button
            type="button"
            onClick={() => {
              setIsNotificationOpen(false);
              onSignOut();
            }}
            title="Sign Out"
            aria-label="Sign Out"
            className="slate-btn-icon-dark p-1.5 rounded-lg hover:bg-[#B91C1C] hover:border-red-300/40 border border-[#1CA88A]/30 text-white shrink-0"
          >
            <LogOut className="w-4 h-4 shrink-0" />
          </button>
        )}

        {/* Desktop Native Window Controls */}
        {isDesktop && (
          <div className="hidden md:flex items-center gap-1 shrink-0 ml-1">
            <button
              type="button"
              onClick={handleMinimize}
              className="slate-btn-icon-dark p-1.5"
              title="Minimize"
              aria-label="Minimize Window"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={handleMaximizeRestore}
              className="slate-btn-icon-dark p-1.5"
              title={isMaximized ? 'Restore Down' : 'Maximize'}
              aria-label={isMaximized ? 'Restore Window' : 'Maximize Window'}
            >
              {isMaximized ? <Copy className="w-3 h-3" /> : <Square className="w-3 h-3" />}
            </button>

            <button
              type="button"
              onClick={handleClose}
              className="slate-btn-icon-dark p-1.5 hover:bg-[#B91C1C] hover:border-red-400/50"
              title="Close"
              aria-label="Close Window"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Mobile Drawer Toggle (< 768px) */}
        {onToggleMobileMenu && (
          <div className="md:hidden flex items-center shrink-0">
            <button
              type="button"
              onClick={onToggleMobileMenu}
              className="slate-btn-icon-dark p-1.5"
              title="Toggle Navigation Menu"
              aria-label="Toggle navigation drawer"
            >
              <Menu className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>
    </header>
  );
};
