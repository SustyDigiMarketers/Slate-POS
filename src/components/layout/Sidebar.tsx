/**
 * Whalecy — Navigation Sidebar
 * Official Whalecy Palette: Deep Emerald (#0F3D36), Secure Forest (#0B1D17) footer,
 * Rich Green (#056958) active item with Fresh Mint (#7FE0C7) icons.
 * Grouped strictly into: MAIN, SALES, PURCHASE, ACCOUNTS, SETTING
 *
 * - Independently scrollable navigation items (min-h-0 flex-1 overflow-y-auto)
 * - Role-based navigation filtering via canAccessView()
 * - Responsive desktop collapse/expand & mobile slide-over drawer
 */

import React, { useState, useEffect, useRef } from 'react';
import { offlineStore } from '../../lib/offlineStore';
import {
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Check,
  X,
  Building2,
  Lock,
} from 'lucide-react';
import { canAccessView, subscribeToRoleNavigation } from '../../lib/roleNavigation';
import { isViewEnabledByFeatures } from '../../lib/featureConfig';
import { canSwitchOrgBranches } from '../../lib/permissions';
import { SIDEBAR_NAVIGATION_GROUPS } from '../../lib/navigationRoutes';
import { getViewIcon } from './viewIcons';
import { Button } from '../common/Button';
import type { ActiveView } from '../../types';

export type { ActiveView };

export interface SidebarProps {
  activeView: ActiveView;
  onSelectView: (view: ActiveView) => void;
  isMobileOpen?: boolean;
  onCloseMobile?: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  activeView,
  onSelectView,
  isMobileOpen = false,
  onCloseMobile,
}) => {
  const [collapsed, setCollapsed] = useState(false);
  const [activeUser, setActiveUser] = useState(offlineStore.getActiveUser());
  const [activeBranchId, setActiveBranchId] = useState(offlineStore.getActiveBranchId());
  const [isSubscriptionBlocked, setIsSubscriptionBlocked] = useState(
    offlineStore.isSubscriptionBlocked()
  );
  const [featureConfig, setFeatureConfig] = useState(() => offlineStore.getFeatureConfig());
  const [isMobileBuildingOpen, setIsMobileBuildingOpen] = useState(false);

  const mobileBuildingDropdownRef = useRef<HTMLDivElement>(null);

  const [, setNavRevision] = useState(0);

  useEffect(() => {
    const unsubStore = offlineStore.subscribe(() => {
      setActiveUser(offlineStore.getActiveUser());
      setActiveBranchId(offlineStore.getActiveBranchId());
      setIsSubscriptionBlocked(offlineStore.isSubscriptionBlocked());
      setFeatureConfig(offlineStore.getFeatureConfig());
    });
    const unsubNav = subscribeToRoleNavigation(() => {
      setNavRevision((r) => r + 1);
    });
    return () => {
      unsubStore();
      unsubNav();
    };
  }, []);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (mobileBuildingDropdownRef.current && !mobileBuildingDropdownRef.current.contains(target)) {
        setIsMobileBuildingOpen(false);
      }
    };

    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsMobileBuildingOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, []);

  const branches = offlineStore.getBranches();
  const activeBranch = branches.find((b) => b.id === activeBranchId) || branches[0];
  const canSwitchBranch = branches.length > 1 && canSwitchOrgBranches(activeUser);

  const handleItemClick = (id: ActiveView) => {
    onSelectView(id);
    if (onCloseMobile) {
      onCloseMobile();
    }
  };

  const renderNavContent = (isMobile: boolean = false) => {
    if (isSubscriptionBlocked) {
      const isActive = activeView === 'SUBSCRIPTIONS';
      return (
        <nav className="space-y-4" aria-label="Subscription Billing Navigation">
          <div className="space-y-1">
            {(!collapsed || isMobile) && (
              <div className="px-3 pt-1 pb-0.5 text-[10px] font-semibold text-[#7FE0C7]/75 uppercase tracking-wider">
                SUBSCRIPTION LOCKED
              </div>
            )}
            <button
              type="button"
              onClick={() => handleItemClick('SUBSCRIPTIONS')}
              className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs transition-colors cursor-pointer ${
                isMobile ? 'min-h-[42px]' : ''
              } ${
                collapsed && !isMobile ? 'justify-center px-2' : ''
              } ${
                isActive
                  ? 'bg-[#056958] text-white shadow-xs font-semibold border border-[#1CA88A]/45'
                  : 'text-[#E7F3EF] hover:bg-[#CFF5EA]/10 hover:text-white'
              }`}
              title={collapsed && !isMobile ? 'Subscription & Billing' : undefined}
              aria-label="Subscription & Billing"
              aria-current={isActive ? 'page' : undefined}
            >
              <div className={`flex items-center gap-3 min-w-0 ${collapsed && !isMobile ? 'justify-center' : 'truncate'}`}>
                <span className={isActive ? 'text-[#7FE0C7]' : 'text-[#7FE0C7]/80'}>
                  {getViewIcon('SUBSCRIPTIONS', 'w-4 h-4 shrink-0')}
                </span>
                {(!collapsed || isMobile) && <span className="truncate">Subscription &amp; Plans</span>}
              </div>
            </button>
          </div>
        </nav>
      );
    }

    return (
      <nav className="space-y-4" aria-label="Workspace Modules">
        {SIDEBAR_NAVIGATION_GROUPS.map((group) => {
          const visibleItems = group.items.filter(
            (item) =>
              canAccessView(activeUser.role, item.id) &&
              isViewEnabledByFeatures(item.id, featureConfig)
          );

          if (visibleItems.length === 0) return null;

          return (
            <div key={group.title} className="space-y-0.5">
              {(!collapsed || isMobile) && (
                <div className="px-3 pt-1.5 pb-1 text-[10px] font-semibold text-[#7FE0C7]/70 uppercase tracking-wider">
                  {group.title}
                </div>
              )}
              {visibleItems.map((item, idx) => {
                const isActive = activeView === item.id;
                return (
                  <div
                    key={item.id}
                    className={`relative group ${item.spacerBefore && idx > 0 ? 'mt-4 pt-1' : ''}`}
                  >
                    <button
                      type="button"
                      onClick={() => handleItemClick(item.id)}
                      className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs transition-colors cursor-pointer ${
                        isMobile ? 'min-h-[42px]' : ''
                      } ${
                        collapsed && !isMobile ? 'justify-center px-2' : ''
                      } ${
                        isActive
                          ? 'bg-[#056958] text-white shadow-xs font-semibold border border-[#1CA88A]/40'
                          : 'text-[#DCECE6] hover:bg-[#CFF5EA]/10 hover:text-white border border-transparent'
                      }`}
                      title={collapsed && !isMobile ? item.label : undefined}
                      aria-label={item.label}
                      aria-current={isActive ? 'page' : undefined}
                    >
                      <div className={`flex items-center gap-3 min-w-0 ${collapsed && !isMobile ? 'justify-center' : 'truncate'}`}>
                        <span className={isActive ? 'text-[#7FE0C7]' : 'text-[#7FE0C7]/75 group-hover:text-[#7FE0C7]'}>
                          {getViewIcon(item.id, 'w-4 h-4 shrink-0')}
                        </span>
                        {(!collapsed || isMobile) && <span className="truncate">{item.label}</span>}
                      </div>

                      {(!collapsed || isMobile) && item.shortcut && (
                        <div className="flex items-center gap-1.5 ml-2 shrink-0">
                          <kbd
                            className={`text-[10px] tabular-nums px-1.5 py-0.2 rounded ${
                              isActive
                                ? 'bg-[#0B1D17]/40 text-[#CFF5EA] border border-[#7FE0C7]/30'
                                : 'bg-[#0B1D17]/45 text-[#B8DDD3] border border-[#1CA88A]/20'
                            }`}
                          >
                            {item.shortcut}
                          </kbd>
                        </div>
                      )}
                    </button>

                    {/* Desktop Tooltip for collapsed mode */}
                    {collapsed && !isMobile && (
                      <div className="hidden group-hover:flex absolute left-full top-1/2 -translate-y-1/2 ml-2 px-2.5 py-1.5 bg-[#0B1D17] text-white border border-[#1CA88A]/30 text-xs font-medium rounded-md shadow-lg whitespace-nowrap z-50 pointer-events-none items-center gap-1.5">
                        <span>{item.label}</span>
                        {item.shortcut && (
                          <kbd className="text-[9px] tabular-nums px-1 py-0.2 bg-[#0F3D36] text-[#7FE0C7] rounded">
                            {item.shortcut}
                          </kbd>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
      </nav>
    );
  };

  return (
    <>
      {/* 1. DESKTOP & TABLET PERMANENT SIDEBAR */}
      <aside
        className={`hidden md:flex bg-[#0F3D36] text-white flex-col h-full border-r border-[#0B1D17] select-none shrink-0 transition-[width] duration-200 ease-in-out relative ${
          collapsed ? 'w-16' : 'w-56 lg:w-60'
        }`}
      >
        {/* SCROLLABLE NAVIGATION CONTAINER */}
        <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden no-scrollbar px-2.5 pt-3.5 pb-2 space-y-4">
          {renderNavContent(false)}
        </div>

        {/* SLIM FOOTER: Collapse / Expand Toggle Only */}
        <div className="border-t border-[#1CA88A]/20 bg-[#0B1D17] shrink-0 pb-[env(safe-area-inset-bottom,0px)]">
          <div className="p-2.5 flex items-center justify-center">
            {!collapsed ? (
              <button
                type="button"
                onClick={() => setCollapsed(true)}
                className="w-full py-1.5 px-2.5 rounded-lg bg-[#0F3D36] hover:bg-[#056958] text-[#E7F3EF] hover:text-white text-xs font-medium transition-colors cursor-pointer flex items-center justify-between border border-[#1CA88A]/25"
                title="Collapse sidebar"
                aria-label="Collapse sidebar"
              >
                <span className="truncate">Collapse Menu</span>
                <ChevronLeft className="w-4 h-4 text-[#7FE0C7] shrink-0" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setCollapsed(false)}
                className="p-1.5 rounded-lg bg-[#0F3D36] hover:bg-[#056958] text-white transition-colors cursor-pointer border border-[#1CA88A]/25"
                title="Expand sidebar"
                aria-label="Expand sidebar"
              >
                <ChevronRight className="w-4 h-4 text-[#7FE0C7]" />
              </button>
            )}
          </div>
        </div>
      </aside>

      {/* 2. MOBILE DRAWER NAVIGATION (< 768px) */}
      {isMobileOpen && (
        <div className="md:hidden fixed inset-0 z-50 flex">
          {/* Backdrop Overlay */}
          <div
            onClick={onCloseMobile}
            className="fixed inset-0 bg-[#0B1D17]/75 backdrop-blur-2xs transition-opacity animate-in fade-in duration-150"
          />

          {/* Slide-over Drawer Panel */}
          <div className="relative w-72 max-w-[85vw] bg-[#0F3D36] text-white h-full flex flex-col shadow-2xl z-10 animate-in slide-in-from-left duration-200 pb-[env(safe-area-inset-bottom,0px)]">
            {/* Slim Drawer Top Close Strip */}
            <div className="h-12 px-3 flex items-center justify-end border-b border-[#1CA88A]/20 shrink-0 bg-[#0B1D17]">
              <Button
                variant="icon-dark"
                size="icon-sm"
                onClick={onCloseMobile}
                aria-label="Close drawer"
              >
                <X className="w-5 h-5" />
              </Button>
            </div>

            {/* SCROLLABLE NAV ITEMS */}
            <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden no-scrollbar p-3 space-y-4">
              {renderNavContent(true)}
            </div>

            {/* FIXED DRAWER FOOTER: Branch Switcher & Close */}
            <div
              className="border-t border-[#1CA88A]/20 bg-[#0B1D17] shrink-0 flex flex-col relative"
              ref={mobileBuildingDropdownRef}
            >
              <div className="p-2.5 flex items-center gap-2">
                <div className="relative flex-1 min-w-0">
                  {canSwitchBranch ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setIsMobileBuildingOpen(!isMobileBuildingOpen)}
                        className="w-full flex items-center justify-between gap-1.5 py-2 px-2.5 rounded-lg bg-[#0F3D36] hover:bg-[#056958] text-white text-xs font-semibold transition-colors cursor-pointer border border-[#1CA88A]/30 truncate"
                        aria-label="Select building or retail branch"
                      >
                        <div className="flex items-center gap-1.5 min-w-0 truncate">
                          <Building2 className="w-3.5 h-3.5 text-[#7FE0C7] shrink-0" />
                          <span className="truncate text-left text-xs">{activeBranch?.name || 'Assigned Branch'}</span>
                        </div>
                        <ChevronDown
                          className={`w-3.5 h-3.5 text-[#CFF5EA] shrink-0 transition-transform ${
                            isMobileBuildingOpen ? 'rotate-180' : ''
                          }`}
                        />
                      </button>

                      {isMobileBuildingOpen && (
                        <div className="absolute left-0 bottom-full mb-1.5 w-full bg-[#0B1D17] border border-[#1CA88A]/35 rounded-lg shadow-2xl py-1.5 z-50">
                          <div className="px-3 py-1 text-[10px] font-bold text-[#7FE0C7] uppercase tracking-wider border-b border-[#0F3D36]">
                            Retail Buildings &amp; Branches
                          </div>
                          <div className="max-h-48 overflow-y-auto py-1">
                            {branches.map((b) => (
                              <button
                                key={b.id}
                                type="button"
                                onClick={() => {
                                  offlineStore.setActiveBranch(b.id);
                                  setIsMobileBuildingOpen(false);
                                }}
                                className={`w-full text-left px-3 py-2 text-xs flex items-center justify-between hover:bg-[#0F3D36] cursor-pointer ${
                                  b.id === activeBranchId
                                    ? 'bg-[#056958] text-white font-bold'
                                    : 'text-[#E7F3EF]'
                                }`}
                              >
                                <div className="min-w-0 pr-2">
                                  <div className="truncate font-medium">{b.name}</div>
                                  <div className="text-[10px] text-[#7FE0C7] truncate">
                                    {b.code} · {b.city}
                                  </div>
                                </div>
                                {b.id === activeBranchId && (
                                  <Check className="w-3.5 h-3.5 text-[#7FE0C7]" />
                                )}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <div
                      className="w-full flex items-center justify-between gap-1.5 py-2 px-2.5 rounded-lg bg-[#0F3D36] text-white text-xs font-semibold border border-[#1CA88A]/25 truncate"
                      title="Assigned branch"
                    >
                      <div className="flex items-center gap-1.5 min-w-0 truncate">
                        <Building2 className="w-3.5 h-3.5 text-[#7FE0C7] shrink-0" />
                        <span className="truncate text-left text-xs">{activeBranch?.name || 'Assigned Branch'}</span>
                      </div>
                      <Lock className="w-3 h-3 text-[#B8DDD3] shrink-0" />
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={onCloseMobile}
                  className="shrink-0 flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-[#0F3D36] hover:bg-[#056958] text-white text-xs font-semibold transition-colors cursor-pointer border border-[#1CA88A]/30"
                  aria-label="Collapse Drawer"
                >
                  <ChevronLeft className="w-4 h-4 text-[#7FE0C7]" />
                  <span>Collapse</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
