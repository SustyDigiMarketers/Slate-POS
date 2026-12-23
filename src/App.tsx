/**
 * SLATE POS — Main Application Shell
 * Windows Desktop + Cloud SaaS POS for Indian SMBs & Multi-Branch Retail Chains
 * Styled with SLATE POS Theme (#056958 / #7FE0C7 / #FFFFFF)
 */

import React, { useState, useEffect, useRef, useCallback, Suspense } from 'react';
import { DesktopTitleBar } from './components/layout/DesktopTitleBar';
import { Sidebar, ActiveView } from './components/layout/Sidebar';
import { DashboardOverview } from './components/dashboard/DashboardOverview';
import { ProfileDrawer } from './components/profile/ProfileDrawer';
import { MobileBottomNav } from './components/layout/MobileBottomNav';
import { LoginPage } from './components/auth/LoginPage';
import { SplashScreen } from './components/auth/SplashScreen';
import { ResetPasswordPage } from './components/auth/ResetPasswordPage';
import { ConfirmDialog } from './components/common/ConfirmDialog';
import { evaluateSectionSwitch, type SectionSwitchDecision } from './lib/sectionNavigationGuard';

// Route-level lazy modules to keep initial entry bundle lean
const BillingDashboard = React.lazy(() => import('./components/dashboard/BillingDashboard').then((m) => ({ default: m.BillingDashboard })));
const InvoiceDashboard = React.lazy(() => import('./components/dashboard/InvoiceDashboard').then((m) => ({ default: m.InvoiceDashboard })));
const GettingStartedChecklist = React.lazy(() => import('./components/dashboard/GettingStartedChecklist').then((m) => ({ default: m.GettingStartedChecklist })));
const PosTerminal = React.lazy(() => import('./components/pos/PosTerminal').then((m) => ({ default: m.PosTerminal })));
const ProductCatalog = React.lazy(() => import('./components/products/ProductCatalog').then((m) => ({ default: m.ProductCatalog })));
const CustomerLedger = React.lazy(() => import('./components/customers/CustomerLedger').then((m) => ({ default: m.CustomerLedger })));
const SuppliersPage = React.lazy(() => import('./components/suppliers/SuppliersPage').then((m) => ({ default: m.SuppliersPage })));
const SalesInvoiceList = React.lazy(() => import('./components/sales/SalesInvoiceList').then((m) => ({ default: m.SalesInvoiceList })));
const SalesReceiptsPage = React.lazy(() => import('./components/sales/SalesReceiptsPage').then((m) => ({ default: m.SalesReceiptsPage })));
const QuotesPage = React.lazy(() => import('./components/quotes/QuotesPage').then((m) => ({ default: m.QuotesPage })));
const ExpenseManager = React.lazy(() => import('./components/expenses/ExpenseManager').then((m) => ({ default: m.ExpenseManager })));
const BankingPage = React.lazy(() => import('./components/banking/BankingPage').then((m) => ({ default: m.BankingPage })));
const CreditNotesPage = React.lazy(() => import('./components/creditNotes/CreditNotesPage').then((m) => ({ default: m.CreditNotesPage })));
const PurchasesPage = React.lazy(() => import('./components/purchases/PurchasesPage').then((m) => ({ default: m.PurchasesPage })));
const SupplierPaymentsPage = React.lazy(() => import('./components/purchases/SupplierPaymentsPage').then((m) => ({ default: m.SupplierPaymentsPage })));
const DebitNotesPage = React.lazy(() => import('./components/purchases/DebitNotesPage').then((m) => ({ default: m.DebitNotesPage })));
const JournalPage = React.lazy(() => import('./components/accounts/JournalPage').then((m) => ({ default: m.JournalPage })));
const BudgetsPage = React.lazy(() => import('./components/accounts/BudgetsPage').then((m) => ({ default: m.BudgetsPage })));
const BulkUpdatesPage = React.lazy(() => import('./components/accounts/BulkUpdatesPage').then((m) => ({ default: m.BulkUpdatesPage })));
const ChartOfAccountsPage = React.lazy(() => import('./components/accounts/ChartOfAccountsPage').then((m) => ({ default: m.ChartOfAccountsPage })));
const TransactionsPage = React.lazy(() => import('./components/accounts/TransactionsPage').then((m) => ({ default: m.TransactionsPage })));
const FinancialReportsPage = React.lazy(() => import('./components/reports/FinancialReportsPage').then((m) => ({ default: m.FinancialReportsPage })));
const SyncDiagnostics = React.lazy(() => import('./components/sync/SyncDiagnostics').then((m) => ({ default: m.SyncDiagnostics })));
const StaffRolesManager = React.lazy(() => import('./components/staff/StaffRolesManager').then((m) => ({ default: m.StaffRolesManager })));
const SubscriptionPlansView = React.lazy(() => import('./components/subscriptions/SubscriptionPlansView').then((m) => ({ default: m.SubscriptionPlansView })));
const AllSettingsPage = React.lazy(() => import('./components/settings/AllSettingsPage').then((m) => ({ default: m.AllSettingsPage })));
const ConfigureFeaturesPage = React.lazy(() => import('./components/settings/ConfigureFeaturesPage').then((m) => ({ default: m.ConfigureFeaturesPage })));
const NotificationCenterPage = React.lazy(() => import('./components/notifications/NotificationCenterPage').then((m) => ({ default: m.NotificationCenterPage })));
const QuickCreateModal = React.lazy(() => import('./components/modals/QuickCreateModal').then((m) => ({ default: m.QuickCreateModal })));
const AddUserModal = React.lazy(() => import('./components/modals/AddUserModal').then((m) => ({ default: m.AddUserModal })));
const ChangePasswordModal = React.lazy(() => import('./components/settings/ChangePasswordModal').then((m) => ({ default: m.ChangePasswordModal })));
import { offlineStore } from './lib/offlineStore';
import {
  isSupabaseConfigured,
  getSupabaseSession,
  subscribeToAuthChanges,
  fetchUserProfile,
  fetchOrganizationSubscriptionEntitlement,
  signOutSupabase,
  onSessionRevoked,
  validateCurrentClientSession,
  revokeCurrentClientSession,
} from './lib/supabaseClient';
import type { SubscriptionEntitlement } from './lib/subscriptionEntitlement';
import { Sale, Expense, UserProfile } from './types';
import {
  Bell,
  X,
  ShieldAlert,
  LayoutDashboard,
  TrendingUp,
  Clock,
  ShoppingCart,
} from 'lucide-react';
import {
  canAccessView,
  getDefaultViewForRole,
  getRoleDisplayName,
  subscribeToRoleNavigation,
} from './lib/roleNavigation';
import {
  canManageUsers,
  hasAnyPermission,
  GranularPermission,
} from './lib/permissions';
import {
  resolveViewFromLocation,
  getRoutePathForView,
  resolveAuthorizedRouteForUser,
} from './lib/navigationRoutes';
import { applyDocumentFavicon, getActiveBrandLogoUrl } from './lib/branding';
import { parseRecoveryUrlState, scrubRecoveryParamsFromUrl } from './lib/authPolicy';
import { subscribeToDesktopDeepLinks } from './lib/desktopBridge';
import { Button } from './components/common/Button';
import { ModuleLoadStatusBanner } from './components/common/ModuleLoadStatusBanner';

const QUICK_CREATE_PERMISSIONS: readonly GranularPermission[] = [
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

function isRecoveryOrAuthHash(): boolean {
  if (typeof window === 'undefined') return false;
  return parseRecoveryUrlState({
    pathname: window.location.pathname,
    search: window.location.search,
    hash: window.location.hash,
  }).isRecoveryContext;
}

function computeInitialRouteForUser(
  user: UserProfile,
  subscriptionEntitled: boolean = true
): {
  activeView: ActiveView;
  deniedView: ActiveView | null;
} {
  if (!subscriptionEntitled) {
    return { activeView: 'SUBSCRIPTIONS', deniedView: null };
  }
  if (typeof window === 'undefined') {
    return { activeView: getDefaultViewForRole(user.role), deniedView: null };
  }

  return resolveAuthorizedRouteForUser(
    user.role,
    window.location.pathname,
    window.location.hash,
    window.location.search,
    { subscriptionEntitled }
  );
}

export default function App() {
  const initialAuth = offlineStore.isAuthenticated();
  const initialUser = offlineStore.getActiveUser();
  const initialEntitlement = offlineStore.getSubscriptionEntitlement();
  const initialEntitled = !(initialEntitlement && initialEntitlement.entitled === false);
  const initialRoute = initialAuth
    ? computeInitialRouteForUser(initialUser, initialEntitled)
    : {
        activeView: getDefaultViewForRole(initialUser.role),
        deniedView: null as ActiveView | null,
      };

  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(initialAuth);
  const [activeUser, setActiveUser] = useState(initialUser);
  const [subscriptionEntitlement, setSubscriptionEntitlement] = useState<SubscriptionEntitlement | null>(initialEntitlement);
  const [activeView, setActiveView] = useState<ActiveView>(initialRoute.activeView);
  const [deniedRouteView, setDeniedRouteView] = useState<ActiveView | null>(initialRoute.deniedView);
  const [previousView, setPreviousView] = useState<ActiveView>(initialRoute.activeView);
  const mainViewportRef = useRef<HTMLElement>(null);
  const [dashboardTab, setDashboardTab] = useState<'OVERVIEW' | 'BILLING' | 'INVOICE' | 'ONBOARDING'>('OVERVIEW');
  const [sales, setSales] = useState<Sale[]>(offlineStore.getSales());
  const [expenses, setExpenses] = useState<Expense[]>(offlineStore.getExpenses());
  const [isQuickCreateOpen, setIsQuickCreateOpen] = useState(false);
  const [selectedAgingBucket, setSelectedAgingBucket] = useState<'CURRENT' | '1_15' | '16_30' | '31_45' | 'ABOVE_45' | null>(null);

  // Navigation & Modals State
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [isAddUserOpen, setIsAddUserOpen] = useState(false);
  const [isChangePasswordOpen, setIsChangePasswordOpen] = useState(false);
  const [isMobileNotificationsOpen, setIsMobileNotificationsOpen] = useState(false);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const [pendingSectionSwitch, setPendingSectionSwitch] = useState<SectionSwitchDecision | null>(null);

  // Notifications State (populated from DB-backed offlineStore notifications)
  const [notifications, setNotifications] = useState<Array<{ id: string; title: string; desc: string; time: string }>>([]);
  const [unreadCount, setUnreadCount] = useState(0);

  const [isResetPasswordMode, setIsResetPasswordMode] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      return parseRecoveryUrlState({
        pathname: window.location.pathname,
        search: window.location.search,
        hash: window.location.hash,
      }).isRecoveryContext;
    }
    return false;
  });

  const [showSplash, setShowSplash] = useState<boolean>(() => {
    if (typeof window !== 'undefined' && (window as any).__SLATE_POS_SKIP_SPLASH__) {
      return false;
    }
    return true;
  });

  const lastSessionKeyRef = useRef<string>(
    initialAuth && initialUser.id ? `${initialUser.id}:${initialUser.organizationId}` : ''
  );
  const lastBranchIdRef = useRef<string>(offlineStore.getActiveBranchId());
  const lastEntitlementCheckAtRef = useRef<number>(0);
  const entitlementCheckInFlightRef = useRef<boolean>(false);

  const syncBrowserHistory = useCallback((view: ActiveView, mode: 'push' | 'replace' = 'push') => {
    if (typeof window === 'undefined' || isRecoveryOrAuthHash()) return;
    const nextPath = getRoutePathForView(view);
    if (window.location.pathname === nextPath && !window.location.hash.startsWith('#/')) {
      return;
    }
    try {
      if (mode === 'replace') {
        window.history.replaceState({ slateView: view }, '', nextPath);
      } else {
        window.history.pushState({ slateView: view }, '', nextPath);
      }
    } catch {
      // Ignore history API errors in restricted sandbox environments
    }
  }, []);

  const handleSplashFinish = () => {
    setShowSplash(false);
  };

  useEffect(() => {
    const handleHashChange = () => {
      if (typeof window !== 'undefined' && isRecoveryOrAuthHash()) {
        setIsResetPasswordMode(true);
      }
    };

    window.addEventListener('hashchange', handleHashChange);

    let unlistenDeepLinks: (() => void) | undefined;
    subscribeToDesktopDeepLinks((deepLinkUrl) => {
      const parsed = parseRecoveryUrlState(deepLinkUrl);
      if (parsed.isRecoveryContext && typeof window !== 'undefined') {
        try {
          const normalized = deepLinkUrl.replace(/^slatepos:\/\/auth\/callback/i, '/');
          window.history.replaceState(null, '', normalized.startsWith('/') ? normalized : '/#reset-password');
        } catch {
          // ignore
        }
        setIsResetPasswordMode(true);
      }
    }).then((unlisten) => {
      unlistenDeepLinks = unlisten;
    }).catch(() => {});

    return () => {
      window.removeEventListener('hashchange', handleHashChange);
      if (unlistenDeepLinks) unlistenDeepLinks();
    };
  }, []);

  useEffect(() => {
    // If Supabase is configured, check active session and subscribe to auth state changes
    if (isSupabaseConfigured()) {
      let lastHydratedUserId = '';

      const applyAuthenticatedSession = async (userObj: any) => {
        const userId = userObj?.id || '';
        const email = userObj?.email;
        if (!userId) return;
        const alreadySyncedSameUser = lastHydratedUserId === userId;
        lastHydratedUserId = userId;

        if (alreadySyncedSameUser && offlineStore.isAuthenticated()) {
          const orgId = offlineStore.getActiveUser().organizationId;
          if (orgId) {
            const refreshed = await fetchOrganizationSubscriptionEntitlement(orgId);
            if (refreshed.lookupStatus !== 'ERROR') {
              const wasBlocked = offlineStore.isSubscriptionBlocked();
              offlineStore.setSubscriptionEntitlement(refreshed.entitlement);
              setSubscriptionEntitlement(refreshed.entitlement);
              if (refreshed.entitlement.entitled && wasBlocked) {
                offlineStore.startAutoSyncLifecycle();
              }
            }
          }
          if (!offlineStore.isSubscriptionBlocked()) {
            offlineStore.hydrateFromSupabase().catch((e) => console.warn('Supabase hydration error:', e));
          } else {
            offlineStore.stopAutoSyncLifecycle();
          }
          return;
        }

        const emailVerified = Boolean(
          userObj?.email_confirmed_at ||
            userObj?.confirmed_at ||
            userObj?.user_metadata?.email_verified
        );
        let diagnosticResult: import('./lib/supabaseClient').ProfileResolutionResult | null = null;
        const profile = await fetchUserProfile(userId, email, {
          emailVerified,
          validateTenant: true,
          onDiagnostic: (diag) => {
            diagnosticResult = diag;
          },
        });
        if (profile && (!diagnosticResult || (diagnosticResult as any).ok)) {
          const subLookup = await fetchOrganizationSubscriptionEntitlement(profile.organizationId);
          offlineStore.setSubscriptionEntitlement(subLookup.entitlement);
          setSubscriptionEntitlement(subLookup.entitlement);

          const activeBranch = offlineStore.getActiveBranch();
          const safeBranchId =
            activeBranch && activeBranch.organizationId === profile.organizationId
              ? activeBranch.id
              : profile.branchId;
          offlineStore.login(profile.id, safeBranchId, profile);
          setIsAuthenticated(true);
          if (subLookup.entitlement.entitled) {
            offlineStore.hydrateFromSupabase().catch((e) => console.warn('Supabase hydration error:', e));
            offlineStore.loadFeatureConfigAsync().catch(() => {});
            offlineStore.loadNotificationsAsync().catch(() => {});
          } else {
            offlineStore.stopAutoSyncLifecycle();
          }
        } else {
          lastHydratedUserId = '';
          const diagMsg = (diagnosticResult as any)?.userMessage;
          const diagStatus = (diagnosticResult as any)?.status;
          if (diagMsg) {
            setSessionNotice(diagMsg);
          }
          if (diagStatus && diagStatus !== 'QUERY_ERROR') {
            signOutSupabase().catch(() => {});
          }
          offlineStore.logout();
          setIsAuthenticated(false);
        }
      };

      getSupabaseSession().then(async ({ session, error }) => {
        if (session?.user) {
          await applyAuthenticatedSession(session.user);
        } else {
          if (offlineStore.isAuthenticated() || error) {
            setSessionNotice('Your previous session expired. Please sign in again.');
          }
          lastHydratedUserId = '';
          offlineStore.logout();
          setIsAuthenticated(false);
        }
      });

      const unsubAuth = subscribeToAuthChanges(async (event, session) => {
        if (event === 'PASSWORD_RECOVERY') {
          setIsResetPasswordMode(true);
          return;
        }

        if (event === 'SIGNED_OUT' || !session) {
          const wasSignedIn = offlineStore.isAuthenticated();
          lastHydratedUserId = '';
          offlineStore.logout();
          setIsAuthenticated(false);
          if (wasSignedIn && event !== 'INITIAL_SESSION') {
            setSessionNotice('Your session has ended. Please sign in to continue.');
          }
        } else if ((event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') && session?.user) {
          setSessionNotice(null);
          await applyAuthenticatedSession(session.user);
        }
      });

      return () => {
        unsubAuth();
      };
    } else {
      // Unconfigured environment: ensure state is cleanly logged out
      if (typeof window !== 'undefined' && process.env.NODE_ENV !== 'test') {
        offlineStore.logout();
        setIsAuthenticated(false);
      }
    }
  }, []);

  const refreshLiveEntitlement = useCallback(async (force: boolean = false) => {
    if (!isSupabaseConfigured() || !offlineStore.isAuthenticated()) return;
    const currentUser = offlineStore.getActiveUser();
    if (!currentUser.organizationId) return;

    const now = Date.now();
    if (!force && now - lastEntitlementCheckAtRef.current < 15_000) return;
    if (entitlementCheckInFlightRef.current) return;

    entitlementCheckInFlightRef.current = true;
    lastEntitlementCheckAtRef.current = now;

    try {
      const lookup = await fetchOrganizationSubscriptionEntitlement(currentUser.organizationId);
      if (!offlineStore.isAuthenticated()) return;

      if (lookup.lookupStatus !== 'ERROR') {
        const wasBlocked = offlineStore.isSubscriptionBlocked();
        offlineStore.setSubscriptionEntitlement(lookup.entitlement);
        setSubscriptionEntitlement(lookup.entitlement);

        if (lookup.entitlement.entitled && wasBlocked) {
          offlineStore.startAutoSyncLifecycle();
          offlineStore.hydrateFromSupabase().catch((e) => console.warn('Supabase hydration error:', e));
        }
      } else if (offlineStore.isSubscriptionBlocked()) {
        offlineStore.stopAutoSyncLifecycle();
      }
    } catch {
      // Keep local UTC expiry enforcement active without unlocking on transient network failure
    } finally {
      entitlementCheckInFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (!isAuthenticated || !isSupabaseConfigured() || typeof window === 'undefined') return;

    const handleOnline = () => {
      refreshLiveEntitlement(true).catch(() => {});
    };
    const handleFocus = () => {
      refreshLiveEntitlement(false).catch(() => {});
    };
    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        refreshLiveEntitlement(false).catch(() => {});
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    // Periodic server-side session revocation verification
    const sessionCheckTimer = window.setInterval(() => {
      if (navigator.onLine && offlineStore.isAuthenticated()) {
        validateCurrentClientSession().catch(() => {});
      }
    }, 60_000);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.clearInterval(sessionCheckTimer);
    };
  }, [isAuthenticated, refreshLiveEntitlement]);

  // Listen for cross-device session revocation (401 SESSION_REVOKED)
  useEffect(() => {
    onSessionRevoked((reason) => {
      lastSessionKeyRef.current = '';
      offlineStore.logout();
      setSubscriptionEntitlement(null);
      setDeniedRouteView(null);
      setIsAuthenticated(false);
      setSessionNotice(
        reason || 'Your session was closed because this account signed in on another device.'
      );
      signOutSupabase({ scope: 'local' }).catch(() => {});
    });
    return () => {
      onSessionRevoked(null);
    };
  }, []);

  const subscriptionLocked = Boolean(
    subscriptionEntitlement && subscriptionEntitlement.entitled === false
  );

  useEffect(() => {
    if (isAuthenticated && !subscriptionLocked) {
      offlineStore.startAutoSyncLifecycle();
    } else {
      offlineStore.stopAutoSyncLifecycle();
    }
    return () => {
      offlineStore.stopAutoSyncLifecycle();
    };
  }, [isAuthenticated, subscriptionLocked]);

  useEffect(() => {
    applyDocumentFavicon(getActiveBrandLogoUrl(offlineStore.getOrganization()));
    const reconcileRouteState = () => {
      applyDocumentFavicon(getActiveBrandLogoUrl(offlineStore.getOrganization()));
      const authed = offlineStore.isAuthenticated();
      setIsAuthenticated(authed);
      setSales(offlineStore.getSales());
      setExpenses(offlineStore.getExpenses());
      const storeNotifs = offlineStore.getNotifications();
      setUnreadCount(offlineStore.getUnreadNotificationsCount());
      setNotifications(
        storeNotifs
          .filter((n) => !n.isArchived)
          .slice(0, 12)
          .map((n) => ({
            id: n.id,
            title: n.title,
            desc: n.message,
            time: new Date(n.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          }))
      );
      const updatedUser = offlineStore.getActiveUser();
      setActiveUser(updatedUser);
      const latestEntitlement = offlineStore.getSubscriptionEntitlement();
      setSubscriptionEntitlement(latestEntitlement);
      const isEntitled = !(latestEntitlement && latestEntitlement.entitled === false);

      if (!authed || !updatedUser.id) {
        lastSessionKeyRef.current = '';
        setDeniedRouteView(null);
        return;
      }

      if (!isEntitled) {
        setDeniedRouteView(null);
        setIsQuickCreateOpen(false);
        setIsAddUserOpen(false);
        setActiveView('SUBSCRIPTIONS');
        syncBrowserHistory('SUBSCRIPTIONS', 'replace');
      }

      const sessionKey = `${updatedUser.id}:${updatedUser.organizationId}`;
      const currentBranchId = offlineStore.getActiveBranchId();
      if (lastSessionKeyRef.current !== sessionKey) {
        lastSessionKeyRef.current = sessionKey;
        lastBranchIdRef.current = currentBranchId;
        const initialized = computeInitialRouteForUser(updatedUser, isEntitled);
        setActiveView(initialized.activeView);
        setPreviousView(initialized.activeView);
        setDeniedRouteView(initialized.deniedView);
        if (!initialized.deniedView) {
          syncBrowserHistory(initialized.activeView, 'replace');
        }
        return;
      }

      if (currentBranchId && lastBranchIdRef.current !== currentBranchId) {
        lastBranchIdRef.current = currentBranchId;
        refreshLiveEntitlement(true).catch(() => {});
      }

      if (!isEntitled) {
        return;
      }

      // Same session: re-enforce RBAC boundaries on the active route
      setActiveView((currentView) => {
        if (canAccessView(updatedUser.role, currentView)) {
          return currentView;
        }
        const fallback = getDefaultViewForRole(updatedUser.role);
        syncBrowserHistory(fallback, 'replace');
        return fallback;
      });
    };

    const unsubStore = offlineStore.subscribe(reconcileRouteState);
    const unsubNav = subscribeToRoleNavigation(reconcileRouteState);
    return () => {
      unsubStore();
      unsubNav();
    };
  }, [syncBrowserHistory, refreshLiveEntitlement]);

  // Browser back / forward navigation support
  useEffect(() => {
    const handlePopState = (e: PopStateEvent) => {
      if (!offlineStore.isAuthenticated()) return;
      const currentUser = offlineStore.getActiveUser();
      if (!currentUser.id) return;

      if (offlineStore.isSubscriptionBlocked()) {
        setDeniedRouteView(null);
        setActiveView('SUBSCRIPTIONS');
        syncBrowserHistory('SUBSCRIPTIONS', 'replace');
        return;
      }

      const stateView = e.state?.slateView as ActiveView | undefined;
      const targetView =
        stateView ||
        resolveViewFromLocation(
          window.location.pathname,
          window.location.hash,
          window.location.search
        ) ||
        getDefaultViewForRole(currentUser.role);

      if (!canAccessView(currentUser.role, targetView)) {
        setDeniedRouteView(targetView);
        return;
      }

      setDeniedRouteView(null);
      setActiveView(targetView);
      mainViewportRef.current?.scrollTo({ top: 0 });
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [syncBrowserHistory]);

  const commitNavigate = useCallback(
    (view: ActiveView) => {
      setDeniedRouteView(null);
      if (view !== 'SALES') {
        setSelectedAgingBucket(null);
      }
      if (
        activeView !== 'SETTINGS' &&
        activeView !== 'SETTINGS_BRANCHES' &&
        activeView !== 'SETTINGS_FISCAL'
      ) {
        setPreviousView(activeView);
      }

      setActiveView(view);
      syncBrowserHistory(view, 'push');
      setIsMobileMenuOpen(false);
      setPendingSectionSwitch(null);
      mainViewportRef.current?.scrollTo({ top: 0 });
    },
    [activeView, syncBrowserHistory]
  );

  const handleNavigate = useCallback(
    (view: ActiveView, options?: { skipConfirmation?: boolean }) => {
      if (offlineStore.isSubscriptionBlocked()) {
        setPendingSectionSwitch(null);
        setDeniedRouteView(null);
        setActiveView('SUBSCRIPTIONS');
        syncBrowserHistory('SUBSCRIPTIONS', 'replace');
        setIsMobileMenuOpen(false);
        return;
      }

      const currentUser = offlineStore.getActiveUser();
      if (!canAccessView(currentUser.role, view)) {
        setPendingSectionSwitch(null);
        setDeniedRouteView(view);
        setIsMobileMenuOpen(false);
        return;
      }

      const decision = evaluateSectionSwitch(activeView, view, {
        subscriptionBlocked: offlineStore.isSubscriptionBlocked(),
        skipConfirmation: options?.skipConfirmation,
      });

      if (decision.requiresConfirmation) {
        setIsMobileMenuOpen(false);
        setPendingSectionSwitch(decision);
        return;
      }

      commitNavigate(view);
    },
    [activeView, commitNavigate, syncBrowserHistory]
  );

  const handleLockTerminal = useCallback(async () => {
    await revokeCurrentClientSession('TERMINAL_LOCK').catch(() => {});
    await signOutSupabase();
    offlineStore.logout();
    lastSessionKeyRef.current = '';
    setDeniedRouteView(null);
    setIsAuthenticated(false);
    setIsProfileOpen(false);
  }, []);

  // Global desktop & POS keyboard shortcuts
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      // Ctrl+L or Cmd+L => Lock Terminal
      if ((e.ctrlKey || e.metaKey) && (e.key === 'l' || e.key === 'L')) {
        e.preventDefault();
        handleLockTerminal();
        return;
      }

      // F1 => Quick Create (only if subscribed and role has at least one creation permission)
      if (e.key === 'F1') {
        e.preventDefault();
        if (offlineStore.isSubscriptionBlocked()) return;
        const currentUser = offlineStore.getActiveUser();
        if (hasAnyPermission(currentUser, QUICK_CREATE_PERMISSIONS)) {
          setIsQuickCreateOpen(true);
        }
        return;
      }

      // F2 => Direct POS Terminal (only if subscribed and role has POS access)
      if (e.key === 'F2') {
        e.preventDefault();
        if (offlineStore.isSubscriptionBlocked()) return;
        const currentUser = offlineStore.getActiveUser();
        if (canAccessView(currentUser.role, 'POS')) {
          handleNavigate('POS');
        }
        return;
      }

      // Escape => Close open overlays
      if (e.key === 'Escape') {
        if (isMobileMenuOpen) {
          setIsMobileMenuOpen(false);
        }
        if (isQuickCreateOpen) {
          setIsQuickCreateOpen(false);
        }
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [isMobileMenuOpen, isQuickCreateOpen, handleNavigate, handleLockTerminal]);

  // When clicking an aging bucket on the Dashboard, open Invoice tab filtered by that bucket
  const handleSelectAgingBucket = (bucket: 'CURRENT' | '1_15' | '16_30' | '31_45' | 'ABOVE_45') => {
    setSelectedAgingBucket(bucket);
    handleNavigate('SALES');
  };

  const handleLoginSuccess = (_userId: string, _branchId: string) => {
    const user = offlineStore.getActiveUser();
    const ent = offlineStore.getSubscriptionEntitlement();
    const isEntitled = !(ent && ent.entitled === false);
    lastSessionKeyRef.current = `${user.id}:${user.organizationId}`;
    setSubscriptionEntitlement(ent);
    const initialized = computeInitialRouteForUser(user, isEntitled);
    setActiveUser(user);
    setActiveView(initialized.activeView);
    setPreviousView(initialized.activeView);
    setDeniedRouteView(initialized.deniedView);
    setIsAuthenticated(true);
    if (!initialized.deniedView) {
      syncBrowserHistory(initialized.activeView, 'replace');
    }
  };

  const handleSignOut = async () => {
    lastSessionKeyRef.current = '';
    await revokeCurrentClientSession('USER_SIGN_OUT').catch(() => {});
    offlineStore.logout();
    setSubscriptionEntitlement(null);
    setDeniedRouteView(null);
    setIsMobileMenuOpen(false);
    setIsQuickCreateOpen(false);
    setIsProfileOpen(false);
    setIsChangePasswordOpen(false);
    setSessionNotice(null);
    setIsAuthenticated(false);
    if (typeof window !== 'undefined' && !isRecoveryOrAuthHash()) {
      try {
        window.history.replaceState({}, '', '/');
      } catch {
        // Ignore
      }
    }
    await signOutSupabase({ scope: 'local' }).catch(() => {});
  };

  // 1. STARTUP SPLASH: Branded video / logo animation with graceful timeout & fallback
  if (showSplash) {
    return <SplashScreen onFinish={handleSplashFinish} />;
  }

  // 2. PASSWORD RECOVERY GUARD: Arriving from Supabase recovery email link
  if (isResetPasswordMode) {
    return (
      <ResetPasswordPage
        onPasswordResetSuccess={async () => {
          scrubRecoveryParamsFromUrl();
          setIsResetPasswordMode(false);
          await signOutSupabase({ scope: 'local' }).catch(() => {});
          offlineStore.logout();
          setIsAuthenticated(false);
          setSessionNotice('Password updated successfully. Please sign in with your new password.');
        }}
        onReturnToLogin={async () => {
          scrubRecoveryParamsFromUrl();
          setIsResetPasswordMode(false);
          await signOutSupabase({ scope: 'local' }).catch(() => {});
          offlineStore.logout();
          setIsAuthenticated(false);
        }}
      />
    );
  }

  // 3. AUTH GUARD: Unauthenticated users cannot view or access protected screens
  if (!isAuthenticated) {
    return (
      <LoginPage
        onLoginSuccess={(uid, bid) => {
          setSessionNotice(null);
          handleLoginSuccess(uid, bid);
        }}
        sessionNotice={sessionNotice}
        onDismissSessionNotice={() => setSessionNotice(null)}
      />
    );
  }

  // Enforce strict subscription gate + RBAC on resolved single-page view
  const resolvedActiveView: ActiveView = subscriptionLocked
    ? 'SUBSCRIPTIONS'
    : canAccessView(activeUser.role, activeView)
    ? activeView
    : getDefaultViewForRole(activeUser.role);

  const isSubscriptionStandaloneView = resolvedActiveView === 'SUBSCRIPTIONS';

  const safeBackTarget =
    previousView !== 'SETTINGS' &&
    previousView !== 'SETTINGS_BRANCHES' &&
    previousView !== 'SETTINGS_FISCAL' &&
    previousView !== 'SUBSCRIPTIONS' &&
    canAccessView(activeUser.role, previousView)
      ? previousView
      : getDefaultViewForRole(activeUser.role);

  const renderActivePage = (view: ActiveView) => {
    switch (view) {
      case 'DASHBOARD':
        return (
          <div className="space-y-4 sm:space-y-6 max-w-7xl mx-auto">
            <div className="flex items-center justify-between gap-2.5 sm:gap-3 border-b border-[#056958]/15 pb-3">
              <div className="flex items-center gap-1 p-1 bg-[#FFFFFF] rounded-lg border border-[#056958]/15 shadow-2xs overflow-x-auto no-scrollbar max-w-full">
                {canAccessView(activeUser.role, 'POS') && (
                  <button
                    onClick={() => handleNavigate('POS')}
                    title="Open POS Sale (F2)"
                    aria-label="Open POS Sale (F2)"
                    className="px-2.5 sm:px-3.5 py-2 text-xs font-bold rounded-md whitespace-nowrap transition-colors cursor-pointer flex items-center justify-center min-h-[40px] shrink-0 text-[#056958] bg-[#7FE0C7]/30 hover:bg-[#7FE0C7]/45 border border-[#056958]/25"
                  >
                    <ShoppingCart className="w-4 h-4 shrink-0 text-[#056958]" />
                    <span className="hidden lg:inline ml-1.5">Open POS Sale (F2)</span>
                  </button>
                )}

                <button
                  onClick={() => setDashboardTab('BILLING')}
                  title="Sales & Cash Flow"
                  aria-label="Sales & Cash Flow"
                  className={`px-2.5 sm:px-3.5 py-2 text-xs font-bold rounded-md whitespace-nowrap transition-colors cursor-pointer flex items-center justify-center min-h-[40px] shrink-0 ${
                    dashboardTab === 'BILLING'
                      ? 'bg-[#056958] text-white shadow-2xs'
                      : 'text-[#3E564F] hover:text-[#056958] hover:bg-[#EDF4F1]'
                  }`}
                >
                  <TrendingUp className="w-4 h-4 shrink-0" />
                  <span className="hidden lg:inline ml-1.5">Sales &amp; Cash Flow</span>
                </button>

                <button
                  onClick={() => setDashboardTab('INVOICE')}
                  title="Receivables Aging"
                  aria-label="Receivables Aging"
                  className={`px-2.5 sm:px-3.5 py-2 text-xs font-bold rounded-md whitespace-nowrap transition-colors cursor-pointer flex items-center justify-center min-h-[40px] shrink-0 ${
                    dashboardTab === 'INVOICE'
                      ? 'bg-[#056958] text-white shadow-2xs'
                      : 'text-[#3E564F] hover:text-[#056958] hover:bg-[#EDF4F1]'
                  }`}
                >
                  <Clock className="w-4 h-4 shrink-0" />
                  <span className="hidden lg:inline ml-1.5">Receivables Aging</span>
                </button>

                <button
                  onClick={() => setDashboardTab('OVERVIEW')}
                  title="Executive Overview"
                  aria-label="Executive Overview"
                  className={`px-2.5 sm:px-3.5 py-2 text-xs font-bold rounded-md whitespace-nowrap transition-colors cursor-pointer flex items-center justify-center min-h-[40px] shrink-0 ${
                    dashboardTab === 'OVERVIEW'
                      ? 'bg-[#056958] text-white shadow-2xs'
                      : 'text-[#3E564F] hover:text-[#056958] hover:bg-[#EDF4F1]'
                  }`}
                >
                  <LayoutDashboard className="w-4 h-4 shrink-0" />
                  <span className="hidden lg:inline ml-1.5">Executive Overview</span>
                </button>
              </div>
            </div>

            {dashboardTab === 'OVERVIEW' && (
              <DashboardOverview
                sales={sales}
                expenses={expenses}
                onOpenPos={() => handleNavigate('POS')}
                onOpenChecklist={() => setDashboardTab('ONBOARDING')}
                onSelectAgingBucket={handleSelectAgingBucket}
              />
            )}

            {dashboardTab === 'BILLING' && (
              <BillingDashboard
                sales={sales}
                expenses={expenses}
                onOpenGettingStarted={() => setDashboardTab('ONBOARDING')}
                onOpenPos={() => handleNavigate('POS')}
              />
            )}

            {dashboardTab === 'INVOICE' && (
              <InvoiceDashboard
                sales={sales}
                expenses={expenses}
                onSelectAgingBucket={handleSelectAgingBucket}
              />
            )}

            {dashboardTab === 'ONBOARDING' && (
              <GettingStartedChecklist onNavigate={handleNavigate} />
            )}
          </div>
        );

      case 'BANKING':
        return <BankingPage onNavigateToView={handleNavigate} />;
      case 'CREDIT_NOTES':
        return <CreditNotesPage mode="CREDIT_NOTES" onNavigateToView={handleNavigate} />;
      case 'SALES_RETURNS':
        return <CreditNotesPage mode="SALES_RETURNS" onNavigateToView={handleNavigate} />;
      case 'PURCHASE_ORDERS':
        return <PurchasesPage initialTab="PO" onNavigateToView={handleNavigate} />;
      case 'PURCHASES':
        return <PurchasesPage initialTab="BILLS" onNavigateToView={handleNavigate} />;
      case 'PURCHASE_PAYMENTS':
        return <SupplierPaymentsPage />;
      case 'DEBIT_NOTES':
        return <DebitNotesPage />;
      case 'POS':
        return <PosTerminal />;
      case 'PRODUCTS':
      case 'INVENTORY':
        return <ProductCatalog />;
      case 'CUSTOMERS':
        return <CustomerLedger />;
      case 'SUPPLIERS':
        return <SuppliersPage />;
      case 'SALES':
        return (
          <SalesInvoiceList
            initialAgingBucket={selectedAgingBucket}
            onClearAgingFilter={() => setSelectedAgingBucket(null)}
            onOpenPos={() => handleNavigate('POS')}
          />
        );
      case 'QUOTES':
        return <QuotesPage />;
      case 'CHALLANS':
        return <SalesInvoiceList mode="CHALLANS" onOpenPos={() => handleNavigate('POS')} />;
      case 'PAYMENTS':
        return <SalesReceiptsPage />;
      case 'EXPENSES':
        return <ExpenseManager />;
      case 'JOURNAL':
        return <JournalPage />;
      case 'BUDGETS':
        return <BudgetsPage />;
      case 'BULK_UPDATES':
        return <BulkUpdatesPage />;
      case 'CHART_OF_ACCOUNTS':
        return <ChartOfAccountsPage />;
      case 'TRANSACTIONS':
        return <TransactionsPage />;
      case 'REPORTS':
        return <FinancialReportsPage initialTab="OVERVIEW" />;
      case 'REPORT_PL':
        return <FinancialReportsPage initialTab="PL" />;
      case 'REPORT_BS':
        return <FinancialReportsPage initialTab="BS" />;
      case 'REPORT_CF':
        return <FinancialReportsPage initialTab="CF" />;
      case 'REPORT_TB':
        return <FinancialReportsPage initialTab="TB" />;
      case 'REPORT_GL':
        return <FinancialReportsPage initialTab="GL" />;
      case 'REPORT_AR':
        return <FinancialReportsPage initialTab="AR" />;
      case 'REPORT_AP':
        return <FinancialReportsPage initialTab="AP" />;
      case 'REPORT_GST':
        return <FinancialReportsPage initialTab="GST" />;
      case 'REPORT_AUDIT':
        return <FinancialReportsPage initialTab="AUDIT" />;
      case 'SYNC':
        return <SyncDiagnostics />;
      case 'STAFF':
        return <StaffRolesManager />;
      case 'SUBSCRIPTIONS':
        return (
          <SubscriptionPlansView
            onSignOut={handleSignOut}
            onBackToApp={!subscriptionLocked ? () => handleNavigate(safeBackTarget) : undefined}
          />
        );
      case 'SETTINGS':
        return (
          <AllSettingsPage
            initialSection="OVERVIEW"
            onClose={() => handleNavigate(safeBackTarget)}
            onNavigateToView={handleNavigate}
          />
        );
      case 'SETTINGS_BRANCHES':
        return (
          <AllSettingsPage
            initialSection="BRANCHES"
            onClose={() => handleNavigate(safeBackTarget)}
            onNavigateToView={handleNavigate}
          />
        );
      case 'SETTINGS_FISCAL':
        return (
          <AllSettingsPage
            initialSection="FISCAL"
            onClose={() => handleNavigate(safeBackTarget)}
            onNavigateToView={handleNavigate}
          />
        );
      case 'CONFIGURE_FEATURES':
        return (
          <ConfigureFeaturesPage
            onCancel={() => handleNavigate(safeBackTarget)}
            onSaved={() => {}}
          />
        );
      case 'NOTIFICATIONS':
        return <NotificationCenterPage onNavigate={handleNavigate} />;
      default:
        return null;
    }
  };

  // 4. AUTHENTICATED DASHBOARD SHELL
  return (
    <div className="flex flex-col h-full h-screen h-[100dvh] max-h-[100dvh] w-full overflow-hidden bg-[#F4F8F6] text-[#0B1D17] antialiased select-none fixed inset-0 min-h-0 min-w-0">
      {/* 1. Compact Application Header (Hidden on standalone Subscription page; preserves branding, quick add, notifications, settings, profile, sign out) */}
      {!isSubscriptionStandaloneView && (
        <DesktopTitleBar
          onToggleMobileMenu={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
          onNavigateToView={handleNavigate}
          onOpenProfile={() => setIsProfileOpen(true)}
          onOpenQuickCreate={() => setIsQuickCreateOpen(true)}
          onSignOut={handleSignOut}
          unreadCount={unreadCount}
          notifications={notifications}
          onDismissAllNotifications={() => {
            void offlineStore.markAllNotificationsReadAsync();
          }}
        />
      )}

      {/* 2. Main Split Body Layout */}
      <div className="flex-1 flex overflow-hidden min-h-0 min-w-0">
        {/* Finalized 5-Group Sidebar (Hidden on standalone Subscription page) */}
        {!isSubscriptionStandaloneView && (
          <Sidebar
            activeView={resolvedActiveView}
            onSelectView={handleNavigate}
            isMobileOpen={isMobileMenuOpen}
            onCloseMobile={() => setIsMobileMenuOpen(false)}
          />
        )}

        {/* Single-Page Route Viewport (No Workspace Tab Bar) */}
        <main
          ref={mainViewportRef}
          className={`flex-1 overflow-y-auto overscroll-contain p-3 sm:p-4 md:p-6 ${
            isSubscriptionStandaloneView
              ? 'pb-6'
              : 'pb-[calc(92px+env(safe-area-inset-bottom,0px))] md:pb-6'
          } bg-[#F4F8F6] min-w-0 min-h-0`}
        >
          {/* ROUTE GUARD: Strict least privilege view protection for direct unauthorized URLs */}
          {deniedRouteView || (!subscriptionLocked && !canAccessView(activeUser.role, resolvedActiveView)) ? (
            <div className="flex flex-col items-center justify-center min-h-[420px] text-center p-6 bg-white rounded-xl border border-[#056958]/15 shadow-xs max-w-md mx-auto my-8">
              <div className="w-12 h-12 rounded-full bg-rose-100 text-rose-600 flex items-center justify-center mb-3">
                <ShieldAlert className="w-6 h-6 stroke-[2.2]" />
              </div>
              <h3 className="text-base font-bold text-[#0B1D17]">Module Access Restricted</h3>
              <p className="text-xs text-[#3E564F] mt-1.5 mb-4 leading-relaxed">
                Your assigned role (<span className="font-semibold text-[#056958]">{getRoleDisplayName(activeUser.role)}</span>) does not have authorization to access the <strong>{deniedRouteView || resolvedActiveView}</strong> module.
              </p>
              <Button
                variant="primary"
                size="md"
                onClick={() => {
                  const fallback = getDefaultViewForRole(activeUser.role);
                  setDeniedRouteView(null);
                  handleNavigate(fallback);
                }}
              >
                Go to Authorized Workspace
              </Button>
            </div>
          ) : (
            <Suspense
              fallback={
                <div className="flex items-center justify-center min-h-[280px] text-xs font-medium text-[#3E564F]">
                  Loading workspace module...
                </div>
              }
            >
              <ModuleLoadStatusBanner scope="global" className="mb-3" />
              {renderActivePage(resolvedActiveView)}
            </Suspense>
          )}
        </main>
      </div>

      {/* MOBILE BOTTOM NAVIGATION BAR (Phone screens only, < 768px; hidden on standalone Subscription page) */}
      {!isSubscriptionStandaloneView && (
        <MobileBottomNav
          activeView={resolvedActiveView}
          onNavigateToView={handleNavigate}
          onOpenProfile={() => setIsProfileOpen(true)}
          onOpenQuickCreate={() => setIsQuickCreateOpen(true)}
          isProfileOpen={isProfileOpen}
          isQuickCreateOpen={isQuickCreateOpen}
          userName={offlineStore.getActiveUser().name}
          avatarUrl={offlineStore.getActiveUser().avatarUrl}
        />
      )}

      {/* PROFILE DRAWER (Slide-over drawer for user details, branch info & actions) */}
      <ProfileDrawer
        isOpen={isProfileOpen}
        onClose={() => setIsProfileOpen(false)}
        onNavigateToView={handleNavigate}
        onOpenChangePassword={() => setIsChangePasswordOpen(true)}
      />

      {/* CHANGE PASSWORD MODAL */}
      {isChangePasswordOpen && (
        <Suspense fallback={null}>
          <ChangePasswordModal
            isOpen={isChangePasswordOpen}
            onClose={() => setIsChangePasswordOpen(false)}
          />
        </Suspense>
      )}

      {/* QUICK CREATE MODAL */}
      {!subscriptionLocked && isQuickCreateOpen && hasAnyPermission(activeUser, QUICK_CREATE_PERMISSIONS) && (
        <Suspense fallback={null}>
          <QuickCreateModal
            onClose={() => setIsQuickCreateOpen(false)}
            onNavigate={handleNavigate}
          />
        </Suspense>
      )}

      {/* ADD USER MODAL */}
      {!subscriptionLocked && isAddUserOpen && canManageUsers(activeUser) && (
        <Suspense fallback={null}>
          <AddUserModal
            isOpen={isAddUserOpen}
            onClose={() => setIsAddUserOpen(false)}
          />
        </Suspense>
      )}

      {/* MOBILE NOTIFICATIONS SHEET / MODAL (< 768px) */}
      {isMobileNotificationsOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex flex-col justify-end bg-[#0F3D36]/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div
            className="w-full bg-white rounded-t-2xl shadow-2xl border-t border-[#056958]/20 flex flex-col max-h-[80vh] overflow-hidden animate-in slide-in-from-bottom duration-200"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="p-4 border-b border-[#056958]/12 flex items-center justify-between bg-[#F4F8F6]">
              <div className="flex items-center gap-2">
                <Bell className="w-5 h-5 text-[#056958]" />
                <h3 className="font-bold text-[#056958] text-sm">Notifications &amp; Alerts</h3>
                {unreadCount > 0 && (
                  <span className="text-[11px] bg-[#7FE0C7]/30 text-[#056958] font-bold px-2 py-0.5 rounded-full">
                    {unreadCount} New
                  </span>
                )}
              </div>
              <Button
                variant="icon"
                size="icon-sm"
                onClick={() => setIsMobileNotificationsOpen(false)}
                aria-label="Close notifications"
              >
                <X className="w-5 h-5" />
              </Button>
            </div>

            {/* Notifications List */}
            <div className="p-3 overflow-y-auto space-y-2 flex-1">
              {notifications.length === 0 ? (
                <div className="py-8 text-center text-xs text-[#3E564F]">No notifications available</div>
              ) : (
                notifications.map((n) => (
                  <div
                    key={n.id}
                    className="p-3 bg-[#F4F8F6] rounded-xl border border-[#056958]/12 flex flex-col gap-1"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-[#0B1D17]">{n.title}</span>
                      <span className="text-[10px] text-[#3E564F]">{n.time}</span>
                    </div>
                    <p className="text-xs text-[#3E564F]">{n.desc}</p>
                  </div>
                ))
              )}
            </div>

            {/* Actions Footer */}
            {notifications.length > 0 && (
              <div className="p-3 border-t border-[#056958]/12 bg-[#F4F8F6] flex items-center justify-between">
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => {
                    setNotifications([]);
                    setUnreadCount(0);
                    setIsMobileNotificationsOpen(false);
                  }}
                >
                  Dismiss all
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => setIsMobileNotificationsOpen(false)}
                >
                  Close
                </Button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* WHATSAPP-STYLE SINGLE ACTIVE SECTION SWITCH CONFIRMATION */}
      <ConfirmDialog
        isOpen={Boolean(pendingSectionSwitch)}
        title="Switch Active Section?"
        description={
          pendingSectionSwitch ? (
            <>
              <p>
                Close <strong>{pendingSectionSwitch.currentTitle}</strong> and open{' '}
                <strong>{pendingSectionSwitch.targetTitle}</strong>?
              </p>
              <p className="mt-1.5 text-[11px] text-[#5B726B]">
                Only one section stays active at a time. Choose Cancel to keep working in{' '}
                <strong>{pendingSectionSwitch.currentTitle}</strong>.
              </p>
            </>
          ) : null
        }
        confirmLabel={
          pendingSectionSwitch
            ? `Close & Open ${pendingSectionSwitch.targetTitle}`
            : 'Switch Section'
        }
        cancelLabel={
          pendingSectionSwitch ? `Stay in ${pendingSectionSwitch.currentTitle}` : 'Cancel'
        }
        confirmVariant="primary"
        onConfirm={() => {
          if (pendingSectionSwitch) {
            commitNavigate(pendingSectionSwitch.targetView);
          }
        }}
        onCancel={() => setPendingSectionSwitch(null)}
      />
    </div>
  );
}
