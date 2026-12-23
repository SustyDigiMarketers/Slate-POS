/**
 * SLATE POS — High-Speed POS Checkout Terminal
 * Optimized for barcode scanner, keyboard shortcuts, touch, mouse, and mobile responsiveness
 * Real-time tax breakdown, offline caching, and customer credit ledger
 * Styled with SLATE POS Tricolour Theme (#056958 / #7FE0C7 / #FFFFFF)
 */

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { Product, Customer, CartItem, Sale, PaymentRecord } from '../../types';
import { offlineStore } from '../../lib/offlineStore';
import { calculateCartItem, calculateCartTotals } from '../../lib/taxCalculations';
import { formatINR } from '../../lib/formatters';
import { hasPermission } from '../../lib/permissions';
import { resolveInvoicePersistenceStatus } from '../../lib/invoicePersistenceStatus';
import { CheckoutModal } from './CheckoutModal';
import { ThermalReceiptModal } from './ThermalReceiptModal';
import { BarcodeScannerModal } from '../products/BarcodeScannerModal';
import {
  Barcode,
  Camera,
  Search,
  ShoppingCart,
  Trash2,
  Plus,
  Minus,
  Package,
  ArrowRight,
  Sparkles,
} from 'lucide-react';
import { Button } from '../common/Button';

interface PosTerminalProps {
  onOpenCustomerModal?: () => void;
  isActive?: boolean;
}

const PosProductCard = React.memo<{ prod: Product; onAdd: (product: Product) => void }>(
  ({ prod, onAdd }) => {
    const isService = prod.itemType === 'SERVICE' || prod.trackInventory === false;
    const isOutOfStock = !isService && prod.currentStock <= 0;
    const isLowStock = !isService && prod.currentStock <= prod.minStockAlert;

    return (
      <button
        onClick={() => onAdd(prod)}
        className="group p-3 rounded-lg border border-[#CBDAD4] bg-white hover:border-[#056958] hover:shadow-xs transition-all text-left flex flex-col justify-between cursor-pointer relative"
      >
        <div>
          <div className="text-xs font-bold text-[#0B1D17] line-clamp-2 leading-snug group-hover:text-[#056958] transition-colors">
            {prod.name}
          </div>
          <div className="flex items-center gap-1.5 text-[10px] text-[#5B726B] mt-1 tabular-nums">
            <span>{prod.sku}</span>
            <span>·</span>
            <span>
              {isService
                ? `SAC ${prod.sacCode || prod.hsn || '9983'}`
                : `${prod.hsn || '—'} HSN`}
            </span>
          </div>
        </div>

        <div className="mt-2.5 pt-2 border-t border-[#DCEAE4] flex items-center justify-between gap-1">
          <div>
            <div className="text-sm font-bold text-[#0B1D17] tabular-nums">
              {formatINR(prod.sellingPrice)}
            </div>
            <div className="text-[10px] text-[#056958] tabular-nums font-semibold">
              GST {prod.gstRate}%
            </div>
          </div>

          <div className="text-right">
            {isService ? (
              <span className="text-[10px] px-1.5 py-0.5 rounded font-bold bg-[#056958]/10 text-[#056958] border border-[#7FE0C7]/50">
                SERVICE · {prod.unit || 'SERVICE'}
              </span>
            ) : (
              <span
                className={`text-[10px] tabular-nums px-1.5 py-0.5 rounded font-bold ${
                  isOutOfStock
                    ? 'bg-[#FEE2E2] text-[#B91C1C]'
                    : isLowStock
                    ? 'bg-[#FEF3C7] text-[#92400E]'
                    : 'bg-[#7FE0C7]/25 text-[#056958]'
                }`}
              >
                {prod.currentStock} {prod.unit}
              </span>
            )}
          </div>
        </div>
      </button>
    );
  }
);

PosProductCard.displayName = 'PosProductCard';

export const PosTerminal: React.FC<PosTerminalProps> = ({ isActive = true }) => {
  const [activeUser, setActiveUser] = useState(offlineStore.getActiveUser());
  const [products, setProducts] = useState<Product[]>(offlineStore.getProducts());
  const [customers, setCustomers] = useState<Customer[]>(offlineStore.getCustomers());
  const [isOffline, setIsOffline] = useState<boolean>(offlineStore.isOffline());

  // Cart & Transaction State
  const [cart, setCart] = useState<CartItem[]>([]);
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');
  const [barcodeInput, setBarcodeInput] = useState<string>('');
  const [productSearch, setProductSearch] = useState<string>('');
  const [itemTypeFilter, setItemTypeFilter] = useState<'ALL' | 'PRODUCT' | 'SERVICE'>('ALL');
  const [activeBranchId, setActiveBranchId] = useState<string>(offlineStore.getActiveBranchId());

  // Mobile viewport view switcher ('PRODUCTS' vs 'CART')
  const [mobileTab, setMobileTab] = useState<'PRODUCTS' | 'CART'>('PRODUCTS');
  const [scanToast, setScanToast] = useState<string | null>(null);
  const [confirmClearCart, setConfirmClearCart] = useState(false);

  // Modal States
  const [isScannerModalOpen, setIsScannerModalOpen] = useState(false);
  const [isCheckoutModalOpen, setIsCheckoutModalOpen] = useState(false);
  const [isCheckingOut, setIsCheckingOut] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [lastCommittedSale, setLastCommittedSale] = useState<Sale | null>(null);
  const [isQuickCustomerOpen, setIsQuickCustomerOpen] = useState(false);

  // Quick customer input states
  const [newCustName, setNewCustName] = useState('');
  const [newCustPhone, setNewCustPhone] = useState('');
  const [newCustGstin, setNewCustGstin] = useState('');

  const barcodeInputRef = useRef<HTMLInputElement>(null);
  const lastScanRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });

  const canCheckout = hasPermission(activeUser, 'POS_CHECKOUT');
  const canCreateCustomer = hasPermission(activeUser, 'CUSTOMERS_CREATE');

  useEffect(() => {
    const unsub = offlineStore.subscribe(() => {
      setActiveUser(offlineStore.getActiveUser());
      setProducts(offlineStore.getProducts());
      setCustomers(offlineStore.getCustomers());
      setIsOffline(offlineStore.isOffline());
      setActiveBranchId(offlineStore.getActiveBranchId());
    });
    return unsub;
  }, []);

  // Keyboard Shortcuts (F2 search, F4 tender, Esc clear)
  useEffect(() => {
    if (!isActive) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        setMobileTab('PRODUCTS');
        barcodeInputRef.current?.focus();
      } else if (e.key === 'F4') {
        e.preventDefault();
        if (canCheckout && cart.length > 0) {
          setCheckoutError(null);
          setIsCheckoutModalOpen(true);
        }
      } else if (e.key === 'Escape' && !isCheckoutModalOpen && !lastCommittedSale) {
        if (cart.length > 0) {
          setConfirmClearCart((prev) => !prev);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isActive, cart, canCheckout, isCheckoutModalOpen, lastCommittedSale]);

  const showToast = useCallback((msg: string) => {
    setScanToast(msg);
    setTimeout(() => setScanToast(null), 2500);
  }, []);

  // Add Item to Cart (or increment quantity if already exists)
  const addToCart = useCallback(
    (product: Product) => {
      const isService = product.itemType === 'SERVICE' || product.trackInventory === false;
      if (!isService && product.currentStock <= 0) {
        showToast(`Warning: ${product.name} is out of stock`);
      }

      setCart((prev) => {
        const existingIdx = prev.findIndex((item) => item.product.id === product.id);
        if (existingIdx >= 0) {
          const item = prev[existingIdx];
          const updated = calculateCartItem(product, item.quantity + 1, item.discountPercent);
          const next = [...prev];
          next[existingIdx] = updated;
          return next;
        } else {
          const newItem = calculateCartItem(product, 1, 0);
          return [newItem, ...prev];
        }
      });

      showToast(`Added: ${product.name}`);
    },
    [showToast]
  );

  const processBarcodeLookup = useCallback(
    (rawCode: string, sourceLabel: string = 'Scanned') => {
      const query = String(rawCode || '').trim();
      if (!query) return;

      const now = Date.now();
      if (lastScanRef.current.code === query && now - lastScanRef.current.at < 800) {
        return; // Debounce rapid duplicate scanner triggers
      }
      lastScanRef.current = { code: query, at: now };

      const match =
        offlineStore.findProductByBarcode(query) ||
        products.find(
          (p) =>
            (p.barcode && p.barcode.trim() === query) ||
            (p.sku && p.sku.toLowerCase() === query.toLowerCase())
        );

      if (match) {
        addToCart(match);
        setBarcodeInput('');
        showToast(`${sourceLabel}: ${match.name}`);
      } else {
        showToast(`Barcode "${query}" not found in catalogue`);
      }
    },
    [products, addToCart, showToast]
  );

  // Barcode Scanner submission handler (Enter or submit button)
  const handleBarcodeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    processBarcodeLookup(barcodeInput, 'Scanned');
  };

  const handleBarcodeKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Tab' && barcodeInput.trim()) {
      e.preventDefault();
      processBarcodeLookup(barcodeInput, 'Scanned');
    }
  };

  const updateQuantity = useCallback((productId: string, delta: number) => {
    setCart((prev) => {
      return prev
        .map((item) => {
          if (item.product.id === productId) {
            const nextQty = item.quantity + delta;
            if (nextQty <= 0) return null;
            return calculateCartItem(item.product, nextQty, item.discountPercent);
          }
          return item;
        })
        .filter(Boolean) as CartItem[];
    });
  }, []);

  const updateDiscount = useCallback((productId: string, percent: number) => {
    const safePercent = Math.min(100, Math.max(0, percent));
    setCart((prev) =>
      prev.map((item) => {
        if (item.product.id === productId) {
          return calculateCartItem(item.product, item.quantity, safePercent);
        }
        return item;
      })
    );
  }, []);

  const removeFromCart = useCallback((productId: string) => {
    setCart((prev) => prev.filter((item) => item.product.id !== productId));
  }, []);

  const handleCheckoutComplete = async (payments: PaymentRecord[]) => {
    if (!canCheckout) {
      showToast('Permission denied: your role cannot complete POS checkout.');
      return;
    }
    if (isCheckingOut) return;
    const selectedCustomer = customers.find((c) => c.id === selectedCustomerId) || null;
    setIsCheckingOut(true);
    setCheckoutError(null);

    try {
      const result = await offlineStore.checkoutSaleAsync({
        items: cart,
        customer: selectedCustomer,
        payments,
      });

      if (result.success && result.sale) {
        setLastCommittedSale(result.sale);
        setIsCheckoutModalOpen(false);
        setCart([]);
        setConfirmClearCart(false);
        setSelectedCustomerId('');
        setMobileTab('PRODUCTS');
        const resolved = resolveInvoicePersistenceStatus(result.sale);
        if (resolved.persistenceStatus === 'SAVED') {
          showToast(`Saved (${result.sale.invoiceNumber}) — ${resolved.combinedLabel}.`);
        } else if (resolved.persistenceStatus === 'VERIFYING') {
          showToast(
            `Verifying (${result.sale.receiptNumber}) — confirmation pending in database.`
          );
        } else if (resolved.persistenceStatus === 'PENDING_SYNC') {
          showToast(
            `Pending Sync (${result.sale.receiptNumber}) — queued locally until online.`
          );
        }
      } else {
        const errMsg = result.error || 'Failed to complete checkout';
        setCheckoutError(errMsg);
        showToast(errMsg);
      }
    } finally {
      setIsCheckingOut(false);
    }
  };

  const handleSaveQuickCustomer = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canCreateCustomer) {
      showToast('Permission denied: cannot create customers.');
      return;
    }
    if (!newCustName || !newCustPhone) return;

    const added = offlineStore.addCustomer({
      name: newCustName,
      phone: newCustPhone,
      gstin: newCustGstin.trim() || undefined,
      creditLimit: 50000,
    });

    setSelectedCustomerId(added.id);
    setIsQuickCustomerOpen(false);
    setNewCustName('');
    setNewCustPhone('');
    setNewCustGstin('');
    showToast(`Customer ${added.name} linked to bill`);
  };

  const activeCatalogItems = useMemo(
    () =>
      products.filter((p) => {
        if (!p.isActive) return false;
        if (
          Array.isArray(p.branchAvailability) &&
          p.branchAvailability.length > 0 &&
          activeBranchId &&
          activeBranchId !== 'ALL' &&
          !p.branchAvailability.includes(activeBranchId)
        ) {
          return false;
        }
        return true;
      }),
    [products, activeBranchId]
  );

  const { activeProductsCount, activeServicesCount } = useMemo(() => {
    let prodCount = 0;
    let svcCount = 0;
    for (const p of activeCatalogItems) {
      if (p.itemType === 'SERVICE' || p.trackInventory === false) {
        svcCount += 1;
      } else {
        prodCount += 1;
      }
    }
    return { activeProductsCount: prodCount, activeServicesCount: svcCount };
  }, [activeCatalogItems]);

  // Filtered Products & Services
  const filteredProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    return activeCatalogItems.filter((p) => {
      const isService = p.itemType === 'SERVICE' || p.trackInventory === false;
      if (itemTypeFilter === 'PRODUCT' && isService) return false;
      if (itemTypeFilter === 'SERVICE' && !isService) return false;
      if (q) {
        return (
          (p.name || '').toLowerCase().includes(q) ||
          (p.sku || '').toLowerCase().includes(q) ||
          (p.barcode || '').toLowerCase().includes(q) ||
          (p.sacCode || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [activeCatalogItems, itemTypeFilter, productSearch]);

  const totals = useMemo(() => calculateCartTotals(cart), [cart]);
  const selectedCustomer = useMemo(
    () => customers.find((c) => c.id === selectedCustomerId),
    [customers, selectedCustomerId]
  );

  return (
    <div className="h-full flex flex-col space-y-3 relative pb-16 md:pb-0">
      {/* Mobile Mode Switcher (<768px) */}
      <div className="md:hidden flex rounded-lg bg-white p-1 border border-[#CBDAD4] shadow-2xs">
        <button
          onClick={() => setMobileTab('PRODUCTS')}
          className={`flex-1 py-2 rounded-md text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
            mobileTab === 'PRODUCTS'
              ? 'bg-[#056958] text-white shadow-xs'
              : 'text-[#5B726B] hover:text-[#0B1D17]'
          }`}
        >
          <Package className="w-3.5 h-3.5" />
          <span>Product Catalogue</span>
        </button>
        <button
          onClick={() => setMobileTab('CART')}
          className={`flex-1 py-2 rounded-md text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
            mobileTab === 'CART'
              ? 'bg-[#056958] text-white shadow-xs'
              : 'text-[#5B726B] hover:text-[#0B1D17]'
          }`}
        >
          <ShoppingCart className="w-3.5 h-3.5" />
          <span>Current Bill ({cart.length})</span>
          {cart.length > 0 && (
            <span className="tabular-nums text-[11px] text-[#7FE0C7] ml-1">
              ₹{totals.grandTotal}
            </span>
          )}
        </button>
      </div>

      {/* Main Terminal Viewport */}
      <div className="flex-1 flex flex-col md:flex-row gap-4 min-h-0">
        {/* ========================================================================= */}
        {/* LEFT COLUMN: Product Catalog & Barcode Scanner Panel */}
        {/* ========================================================================= */}
        <div
          className={`flex-1 flex flex-col bg-white rounded-lg border border-[#CBDAD4] overflow-hidden shadow-2xs ${
            mobileTab === 'CART' ? 'hidden md:flex' : 'flex'
          }`}
        >
          {/* Barcode & Search Controls Bar */}
          <div className="p-3.5 sm:p-4 border-b border-[#CBDAD4] bg-[#F4F8F6] space-y-2.5">
            <div className="flex flex-col sm:flex-row gap-2.5">
              {/* Direct Barcode Scanner Form */}
              <form onSubmit={handleBarcodeSubmit} className="relative flex-1 flex items-center gap-1.5">
                <div className="relative flex-1">
                  <Barcode className="w-4 h-4 text-[#056958] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    ref={barcodeInputRef}
                    type="text"
                    value={barcodeInput}
                    onChange={(e) => setBarcodeInput(e.target.value)}
                    onKeyDown={handleBarcodeKeyDown}
                    placeholder="Scan Barcode / Enter SKU (USB, Bluetooth or Manual)..."
                    className="w-full pl-9 pr-16 py-2 text-xs tabular-nums bg-white border border-[#CBDAD4] rounded-md focus:border-[#056958] outline-none shadow-2xs"
                    autoFocus
                  />
                  <Button
                    type="submit"
                    variant="primary"
                    size="xs"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[26px] py-1 px-3 font-bold"
                  >
                    Scan
                  </Button>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setIsScannerModalOpen(true)}
                  title="Scan using camera"
                  leftIcon={<Camera className="w-3.5 h-3.5" />}
                  className="shrink-0 font-bold"
                >
                  <span className="hidden lg:inline">Camera</span>
                </Button>
              </form>

              {/* Keyword Search */}
              <div className="relative w-full sm:w-60">
                <Search className="w-3.5 h-3.5 text-[#5B726B] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={productSearch}
                  onChange={(e) => setProductSearch(e.target.value)}
                  placeholder="Filter by name, SKU, SAC..."
                  className="w-full pl-8 pr-3 py-2 text-xs bg-white border border-[#CBDAD4] rounded-md focus:border-[#056958] outline-none shadow-2xs"
                />
              </div>
            </div>

            {/* Item Type Filters: Products / Services / All Items */}
            <div className="flex items-center gap-2 overflow-x-auto pb-0.5 text-xs no-scrollbar">
              <button
                type="button"
                onClick={() => setItemTypeFilter('PRODUCT')}
                className={`px-3 py-1 rounded text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                  itemTypeFilter === 'PRODUCT'
                    ? 'bg-[#056958] text-white shadow-2xs'
                    : 'bg-white text-[#3E564F] border border-[#CBDAD4] hover:bg-[#EDF4F1]'
                }`}
              >
                <span>Products</span>
                <span className="ml-1.5 opacity-80 tabular-nums">({activeProductsCount})</span>
              </button>
              <button
                type="button"
                onClick={() => setItemTypeFilter('SERVICE')}
                className={`px-3 py-1 rounded text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                  itemTypeFilter === 'SERVICE'
                    ? 'bg-[#056958] text-white shadow-2xs'
                    : 'bg-white text-[#3E564F] border border-[#CBDAD4] hover:bg-[#EDF4F1]'
                }`}
              >
                <span>Services</span>
                <span className="ml-1.5 opacity-80 tabular-nums">({activeServicesCount})</span>
              </button>
              <button
                type="button"
                onClick={() => setItemTypeFilter('ALL')}
                className={`px-3 py-1 rounded text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                  itemTypeFilter === 'ALL'
                    ? 'bg-[#056958] text-white shadow-2xs'
                    : 'bg-white text-[#3E564F] border border-[#CBDAD4] hover:bg-[#EDF4F1]'
                }`}
              >
                <span>All Items</span>
                <span className="ml-1.5 opacity-80 tabular-nums">({activeCatalogItems.length})</span>
              </button>
            </div>
          </div>

          {/* Product & Service Grid / Cards */}
          <div className="flex-1 p-3.5 sm:p-4 overflow-y-auto">
            {filteredProducts.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-[#5B726B] p-8 text-center">
                <Package className="w-12 h-12 stroke-[1.5] text-[#CBDAD4] mb-2" />
                <div className="text-sm font-semibold text-[#0B1D17]">
                  {itemTypeFilter === 'SERVICE'
                    ? 'No Services Found'
                    : itemTypeFilter === 'PRODUCT'
                    ? 'No Products Found'
                    : 'No Items Found'}
                </div>
                <div className="text-xs text-[#5B726B] mt-1 max-w-sm">
                  {itemTypeFilter === 'SERVICE'
                    ? 'Add a Service from Product Catalogue or switch to All Items.'
                    : 'Try adjusting your filter or scan a valid barcode using your barcode scanner.'}
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5 sm:gap-3">
                {filteredProducts.map((prod) => (
                  <PosProductCard key={prod.id} prod={prod} onAdd={addToCart} />
                ))}
              </div>
            )}
          </div>
        </div>

        {/* ========================================================================= */}
        {/* RIGHT COLUMN: Live Cart & Instant Tax Calculations */}
        {/* ========================================================================= */}
        <div
          className={`w-full md:w-96 bg-white rounded-lg border border-[#CBDAD4] flex flex-col overflow-hidden shadow-2xs ${
            mobileTab === 'PRODUCTS' ? 'hidden md:flex' : 'flex'
          } pb-24 md:pb-0`}
        >
          {/* Cart Header & Customer Selection */}
          <div className="p-3.5 sm:p-4 border-b border-[#CBDAD4] bg-[#F4F8F6] space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShoppingCart className="w-4 h-4 text-[#056958]" />
                <span className="text-sm font-bold text-[#0B1D17]">Current Bill</span>
                <span className="text-xs tabular-nums text-[#5B726B]">({cart.length} items)</span>
              </div>

              {cart.length > 0 && !confirmClearCart && (
                <button
                  onClick={() => setConfirmClearCart(true)}
                  className="text-xs text-rose-600 hover:text-rose-700 font-semibold flex items-center gap-1 transition-colors cursor-pointer"
                  title="Clear current cart (Esc)"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Clear</span>
                </button>
              )}
            </div>

            {confirmClearCart && cart.length > 0 && (
              <div className="p-2 bg-rose-50 border border-rose-200 rounded flex items-center justify-between gap-2 text-[11px]">
                <span className="font-semibold text-rose-800">Clear current cart?</span>
                <div className="flex items-center gap-1.5">
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => setConfirmClearCart(false)}
                    className="min-h-[24px] py-0.5 px-2.5"
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="destructive"
                    size="xs"
                    onClick={() => {
                      setCart([]);
                      setConfirmClearCart(false);
                    }}
                    className="min-h-[24px] py-0.5 px-2.5 font-bold"
                  >
                    Confirm
                  </Button>
                </div>
              </div>
            )}

            {/* Customer Dropdown + Quick Add Customer Button */}
            <div className="flex gap-2 items-center">
              <select
                value={selectedCustomerId}
                onChange={(e) => setSelectedCustomerId(e.target.value)}
                className="flex-1 text-xs bg-white border border-[#CBDAD4] rounded-lg px-2.5 py-1.5 text-[#0B1D17] focus:border-[#056958] outline-none"
              >
                <option value="">Walk-in Retail Customer</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} {c.phone ? `(${c.phone})` : ''}
                  </option>
                ))}
              </select>

              {canCreateCustomer && (
                <button
                  type="button"
                  onClick={() => setIsQuickCustomerOpen(true)}
                  className="slate-btn-icon p-2 bg-[#7FE0C7]/20 border border-[#7FE0C7]/55 text-[#056958]"
                  title="Quick Add Customer"
                  aria-label="Quick Add Customer"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {selectedCustomer && (
              <div className="p-2 bg-[#7FE0C7]/20 border border-[#7FE0C7]/60 rounded text-[11px] text-[#056958] flex justify-between">
                <div>
                  <span className="font-bold">{selectedCustomer.name}</span>
                  {selectedCustomer.gstin && (
                    <span className="block text-[#056958]/80 tabular-nums">
                      GSTIN: {selectedCustomer.gstin}
                    </span>
                  )}
                </div>
                <div className="text-right">
                  <span className="text-[#056958]/75">Credit Limit:</span>
                  <div className="tabular-nums font-bold">{formatINR(selectedCustomer.creditLimit)}</div>
                </div>
              </div>
            )}
          </div>

          {/* Scrollable Cart Line Items */}
          <div className="flex-1 p-3 overflow-y-auto space-y-2">
            {cart.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-[#5B726B] p-6 text-center">
                <ShoppingCart className="w-10 h-10 stroke-[1.5] text-[#CBDAD4] mb-2" />
                <div className="text-xs font-semibold text-[#0B1D17]">Cart is empty</div>
                <div className="text-[11px] text-[#5B726B] mt-1">
                  Scan barcode or select products on the left to start billing
                </div>
              </div>
            ) : (
              cart.map((item, idx) => (
                <div
                  key={`${item.product.id}-${idx}`}
                  className="p-2.5 rounded-md border border-[#CBDAD4] bg-white hover:border-[#056958] transition-colors space-y-1.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <div className="text-xs font-bold text-[#0B1D17] truncate">
                        {item.product.name}
                      </div>
                      <div className="text-[10px] text-[#5B726B] tabular-nums">
                        ₹{item.unitPrice} × {item.quantity} · GST {item.product.gstRate}%
                      </div>
                    </div>
                    <div className="text-xs font-bold text-[#0B1D17] tabular-nums">
                      {formatINR(item.total)}
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-1 border-t border-[#DCEAE4]">
                    {/* Quantity Stepper */}
                    <div className="flex items-center gap-1 border border-[#CBDAD4] rounded px-1 py-0.5">
                      <button
                        onClick={() => updateQuantity(item.product.id, -1)}
                        className="p-1 hover:bg-[#EDF4F1] text-[#3E564F] rounded cursor-pointer"
                        title="Reduce quantity"
                      >
                        <Minus className="w-3 h-3" />
                      </button>
                      <span className="w-6 text-center tabular-nums text-xs font-bold text-[#0B1D17]">
                        {item.quantity}
                      </span>
                      <button
                        onClick={() => updateQuantity(item.product.id, 1)}
                        className="p-1 hover:bg-[#EDF4F1] text-[#3E564F] rounded cursor-pointer"
                        title="Increase quantity"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>

                    {/* Line Discount Input */}
                    <div className="flex items-center gap-1">
                      <span className="text-[10px] text-[#5B726B]">Disc:</span>
                      <input
                        type="number"
                        value={item.discountPercent || ''}
                        onChange={(e) => updateDiscount(item.product.id, parseFloat(e.target.value) || 0)}
                        placeholder="0"
                        className="w-10 px-1 py-0.5 text-center text-xs tabular-nums border border-[#CBDAD4] rounded"
                      />
                      <span className="text-[10px] text-[#5B726B]">%</span>
                    </div>

                    <button
                      onClick={() => removeFromCart(item.product.id)}
                      className="p-1 text-[#5B726B] hover:text-rose-600 transition-colors cursor-pointer"
                      title="Remove item"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Cart Totals & Checkout Summary */}
          <div className="p-4 border-t border-[#CBDAD4] bg-[#F4F8F6] space-y-2">
            <div className="space-y-1 text-xs text-[#3E564F]">
              <div className="flex justify-between">
                <span>Taxable Value:</span>
                <span className="tabular-nums">{formatINR(totals.taxableTotal)}</span>
              </div>
              {totals.discountTotal > 0 && (
                <div className="flex justify-between text-[#056958] font-semibold">
                  <span>Discount Total:</span>
                  <span className="tabular-nums">- {formatINR(totals.discountTotal)}</span>
                </div>
              )}
              <div className="flex justify-between text-[#5B726B]">
                <span>CGST + SGST (Indian GST):</span>
                <span className="tabular-nums">
                  {formatINR(totals.cgstTotal + totals.sgstTotal)}
                </span>
              </div>
              {totals.roundOff !== 0 && (
                <div className="flex justify-between text-[#5B726B] text-[11px]">
                  <span>Round Off:</span>
                  <span className="tabular-nums">
                    {totals.roundOff > 0 ? `+₹${totals.roundOff}` : `-₹${Math.abs(totals.roundOff)}`}
                  </span>
                </div>
              )}
            </div>

            <div className="pt-2 border-t border-[#CBDAD4] flex items-center justify-between">
              <span className="text-sm font-extrabold text-[#0B1D17]">Grand Total</span>
              <span className="text-xl font-black text-[#056958] tabular-nums">
                {formatINR(totals.grandTotal)}
              </span>
            </div>

            <Button
              variant="primary"
              size="md"
              fullWidth
              onClick={() => {
                if (canCheckout) {
                  setCheckoutError(null);
                  setIsCheckoutModalOpen(true);
                }
              }}
              disabled={!canCheckout || cart.length === 0}
              className="font-bold uppercase tracking-wider min-h-[42px]"
            >
              <span>{canCheckout ? 'Proceed to Tender (F4)' : 'Checkout Restricted'}</span>
            </Button>
          </div>
        </div>
      </div>

      {/* Floating Bottom Cart Bar for Mobile View (<768px when items in cart, positioned above fixed bottom nav) */}
      {cart.length > 0 && mobileTab === 'PRODUCTS' && (
        <div className="md:hidden fixed bottom-[calc(76px+env(safe-area-inset-bottom,0px))] left-3 right-3 z-30 animate-in slide-in-from-bottom duration-150">
          <button
            onClick={() => setMobileTab('CART')}
            className="slate-btn slate-btn-primary w-full py-3 px-4 text-xs font-bold uppercase tracking-wider justify-between"
          >
            <div className="flex items-center gap-2">
              <ShoppingCart className="w-4 h-4 text-[#7FE0C7]" />
              <span>View Bill ({cart.length} items)</span>
            </div>
            <div className="flex items-center gap-1 tabular-nums text-sm text-white">
              <span>Pay {formatINR(totals.grandTotal)}</span>
              <ArrowRight className="w-4 h-4" />
            </div>
          </button>
        </div>
      )}

      {/* Instant Scanner Toast Notification */}
      {scanToast && (
        <div className="fixed top-20 right-4 z-50 bg-[#0B1D17] text-white px-3.5 py-2 rounded-lg text-xs font-medium shadow-xl flex items-center gap-2 border border-white/10 animate-in fade-in slide-in-from-top-2">
          <Sparkles className="w-3.5 h-3.5 text-[#7FE0C7]" />
          <span>{scanToast}</span>
        </div>
      )}

      {/* QUICK ADD CUSTOMER MODAL */}
      {isQuickCustomerOpen && canCreateCustomer && (
        <div className="fixed inset-0 bg-[#0F3D36]/60 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg shadow-xl border border-[#CBDAD4] w-full max-w-sm p-5 space-y-4">
            <h3 className="text-sm font-bold text-[#0B1D17]">Quick Register Customer</h3>
            <form onSubmit={handleSaveQuickCustomer} className="space-y-3">
              <div>
                <label className="text-xs font-semibold text-[#0B1D17] block mb-1">Full Name</label>
                <input
                  type="text"
                  required
                  value={newCustName}
                  onChange={(e) => setNewCustName(e.target.value)}
                  placeholder="e.g. Ramesh Babu"
                  className="w-full px-3 py-1.5 text-xs border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-[#0B1D17] block mb-1">Phone Number (+91)</label>
                <input
                  type="text"
                  required
                  value={newCustPhone}
                  onChange={(e) => setNewCustPhone(e.target.value)}
                  placeholder="+91 98450 12345"
                  className="w-full px-3 py-1.5 text-xs tabular-nums border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-[#0B1D17] block mb-1">GSTIN (Optional for B2B)</label>
                <input
                  type="text"
                  value={newCustGstin}
                  onChange={(e) => setNewCustGstin(e.target.value.toUpperCase())}
                  placeholder="29AABCU9603R1ZM"
                  className="w-full px-3 py-1.5 text-xs tabular-nums uppercase border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                />
              </div>
              <div className="flex justify-end gap-2.5 pt-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setIsQuickCustomerOpen(false)}
                >
                  Cancel
                </Button>
                <Button type="submit" variant="primary" size="sm" className="font-bold">
                  Save &amp; Attach
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CAMERA & EXTERNAL BARCODE SCANNER MODAL */}
      <BarcodeScannerModal
        isOpen={isScannerModalOpen}
        onClose={() => setIsScannerModalOpen(false)}
        onScan={(code) => processBarcodeLookup(code, 'Camera scanned')}
        title="POS Checkout Barcode Scanner"
      />

      {/* CHECKOUT MODAL */}
      {isCheckoutModalOpen && canCheckout && (
        <CheckoutModal
          items={cart}
          customer={selectedCustomer || null}
          isOffline={isOffline}
          isSubmitting={isCheckingOut}
          checkoutError={checkoutError}
          onClose={() => {
            if (!isCheckingOut) {
              setCheckoutError(null);
              setIsCheckoutModalOpen(false);
            }
          }}
          onCompleteSale={handleCheckoutComplete}
        />
      )}

      {/* THERMAL RECEIPT MODAL */}
      {lastCommittedSale && (
        <ThermalReceiptModal
          sale={lastCommittedSale}
          onClose={() => setLastCommittedSale(null)}
          onNewSale={() => {
            setLastCommittedSale(null);
            barcodeInputRef.current?.focus();
          }}
        />
      )}
    </div>
  );
};
