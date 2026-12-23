/**
 * SLATE POS — Product & Service Catalogue & Stock Inventory Manager
 * Supports Item Type selection (Product vs Service), HSN/SAC codes, GST tax slabs,
 * camera + external USB/Bluetooth barcode scanning, and Supabase-confirmed persistence.
 * Styled with SLATE POS Tricolour Theme (#056958 / #7FE0C7 / #FFFFFF)
 */

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { Product } from '../../types';
import { offlineStore } from '../../lib/offlineStore';
import { INITIAL_CATEGORIES } from '../../lib/initialData';
import {
  Package,
  Plus,
  Search,
  AlertTriangle,
  History,
  X,
  Barcode,
  Camera,
  Wrench,
  ArrowLeft,
  CheckCircle2,
  RefreshCw,
  Upload,
  Download,
  FileSpreadsheet,
} from 'lucide-react';
import { ModuleActionMenu } from '../common/ModuleActionMenu';
import { ModuleLoadStatusBanner } from '../common/ModuleLoadStatusBanner';
import { Button } from '../common/Button';
import { SaveStatusIndicator, SaveIndicatorState } from '../common/SaveStatusIndicator';
import { canSwitchOrgBranches, hasPermission } from '../../lib/permissions';
import { BarcodeScannerModal } from './BarcodeScannerModal';
import { ProductCatalogTable } from './ProductCatalogTable';
import { StockAdjustModal } from './StockAdjustModal';
import { StockMovementsModal } from './StockMovementsModal';
import { ProductCatalogBulkModal } from './ProductCatalogBulkModal';
import {
  downloadCatalogImportTemplate,
  exportCatalogToCsv,
  exportCatalogToExcel,
} from '../../lib/bulk/bulkEngine';

const PRODUCT_DRAFT_KEY = 'product_form';

type ModalStep = 'SELECT_TYPE' | 'FORM';

export const ProductCatalog: React.FC = () => {
  const [products, setProducts] = useState<Product[]>(offlineStore.getProducts());
  const [activeUser, setActiveUser] = useState(offlineStore.getActiveUser());
  const [branches, setBranches] = useState(offlineStore.getBranches());
  const [outboxItems, setOutboxItems] = useState(offlineStore.getSyncOutbox());

  const canCreateProduct = hasPermission(activeUser, 'PRODUCTS_CREATE');
  const canEditProduct = hasPermission(activeUser, 'PRODUCTS_EDIT');
  const canViewCost = hasPermission(activeUser, 'PRODUCTS_COST_VIEW');
  const canAdjustStock = hasPermission(activeUser, 'INVENTORY_ADJUST');

  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('ALL');
  const [itemTypeFilter, setItemTypeFilter] = useState<'ALL' | 'PRODUCT' | 'SERVICE'>('ALL');
  const [filterLowStockOnly, setFilterLowStockOnly] = useState(false);
  const [storeBy, setStoreBy] = useState('DEFAULT');

  // External USB/Bluetooth barcode lookup input
  const [externalBarcodeQuery, setExternalBarcodeQuery] = useState('');
  const lastExternalScanRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });

  // Status banner
  const [statusNotice, setStatusNotice] = useState<{
    type: 'success' | 'warning' | 'error';
    message: string;
  } | null>(null);

  // Modals & Scanner
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [modalStep, setModalStep] = useState<ModalStep>('SELECT_TYPE');
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [scannerTarget, setScannerTarget] = useState<'CATALOG_LOOKUP' | 'FORM_FIELD'>('CATALOG_LOOKUP');
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [draftAvailable, setDraftAvailable] = useState<Record<string, any> | null>(null);
  const [isAdjustStockModalOpen, setIsAdjustStockModalOpen] = useState(false);
  const [isMovementModalOpen, setIsMovementModalOpen] = useState(false);
  const [isBulkImportModalOpen, setIsBulkImportModalOpen] = useState(false);
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [formSaveState, setFormSaveState] = useState<SaveIndicatorState>('IDLE');
  const [formError, setFormError] = useState<string | null>(null);
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Add Product / Service Form Fields
  const [itemType, setItemType] = useState<'PRODUCT' | 'SERVICE'>('PRODUCT');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [brand, setBrand] = useState('');
  const [sku, setSku] = useState('');
  const [barcode, setBarcode] = useState('');
  const [barcodeType, setBarcodeType] = useState('EAN13');
  const [barcodeSource, setBarcodeSource] = useState<string>('MANUAL');
  const [hsn, setHsn] = useState('');
  const [sacCode, setSacCode] = useState('');
  const [categoryId, setCategoryId] = useState(INITIAL_CATEGORIES[0].id);
  const [unit, setUnit] = useState<Product['unit']>('PCS');
  const [costPrice, setCostPrice] = useState<number>(0);
  const [sellingPrice, setSellingPrice] = useState<number>(0);
  const [gstRate, setGstRate] = useState<number>(18);
  const [openingStock, setOpeningStock] = useState<number>(10);
  const [minAlert, setMinAlert] = useState<number>(5);
  const [reorderLevel, setReorderLevel] = useState<number>(5);
  const [branchAvailability, setBranchAvailability] = useState<string[]>([]);
  const [imageUrl, setImageUrl] = useState('');
  const [isActive, setIsActive] = useState(true);

  // Stock Adjustment Form
  const [adjustmentQty, setAdjustmentQty] = useState<number>(0);
  const [adjustmentReason, setAdjustmentReason] = useState('Physical stock count audit reconciliation');

  useEffect(() => {
    const unsub = offlineStore.subscribe(() => {
      setProducts(offlineStore.getProducts());
      setActiveUser(offlineStore.getActiveUser());
      setBranches(offlineStore.getBranches());
      setOutboxItems(offlineStore.getSyncOutbox());
    });
    return unsub;
  }, []);

  useEffect(() => {
    if (!isAddModalOpen || editingProduct || modalStep !== 'FORM') return;
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    draftTimerRef.current = setTimeout(() => {
      if (name.trim() || sku.trim() || barcode.trim() || hsn.trim() || sacCode.trim() || sellingPrice > 0) {
        offlineStore.saveDraft(PRODUCT_DRAFT_KEY, {
          itemType,
          name,
          description,
          brand,
          sku,
          barcode,
          barcodeType,
          barcodeSource,
          hsn,
          sacCode,
          categoryId,
          unit,
          costPrice,
          sellingPrice,
          gstRate,
          openingStock,
          minAlert,
          reorderLevel,
          branchAvailability,
          imageUrl,
          isActive,
        });
      }
    }, 350);
    return () => {
      if (draftTimerRef.current) clearTimeout(draftTimerRef.current);
    };
  }, [
    isAddModalOpen,
    editingProduct,
    modalStep,
    itemType,
    name,
    description,
    brand,
    sku,
    barcode,
    barcodeType,
    barcodeSource,
    hsn,
    sacCode,
    categoryId,
    unit,
    costPrice,
    sellingPrice,
    gstRate,
    openingStock,
    minAlert,
    reorderLevel,
    branchAvailability,
    imageUrl,
    isActive,
  ]);

  const resetProductForm = (targetType: 'PRODUCT' | 'SERVICE' = 'PRODUCT') => {
    setItemType(targetType);
    setName('');
    setDescription('');
    setBrand('');
    setSku('');
    setBarcode('');
    setBarcodeType('EAN13');
    setBarcodeSource('MANUAL');
    setHsn('');
    setSacCode('');
    setCategoryId(INITIAL_CATEGORIES[0].id);
    setUnit(targetType === 'SERVICE' ? 'SERVICE' : 'PCS');
    setCostPrice(0);
    setSellingPrice(0);
    setGstRate(18);
    setOpeningStock(targetType === 'SERVICE' ? 0 : 10);
    setMinAlert(targetType === 'SERVICE' ? 0 : 5);
    setReorderLevel(targetType === 'SERVICE' ? 0 : 5);
    setBranchAvailability([]);
    setImageUrl('');
    setIsActive(true);
    setFormError(null);
  };

  const applyDraftToForm = (saved: Record<string, any>) => {
    const t: 'PRODUCT' | 'SERVICE' = saved.itemType === 'SERVICE' ? 'SERVICE' : 'PRODUCT';
    setItemType(t);
    setName(saved.name || '');
    setDescription(saved.description || '');
    setBrand(saved.brand || '');
    setSku(saved.sku || '');
    setBarcode(saved.barcode || '');
    setBarcodeType(saved.barcodeType || 'EAN13');
    setBarcodeSource(saved.barcodeSource || 'MANUAL');
    setHsn(saved.hsn || '');
    setSacCode(saved.sacCode || '');
    setCategoryId(saved.categoryId || INITIAL_CATEGORIES[0].id);
    setUnit(saved.unit || (t === 'SERVICE' ? 'SERVICE' : 'PCS'));
    setCostPrice(Number(saved.costPrice) || 0);
    setSellingPrice(Number(saved.sellingPrice) || 0);
    setGstRate(Number(saved.gstRate ?? 18));
    setOpeningStock(Number(saved.openingStock ?? (t === 'SERVICE' ? 0 : 10)));
    setMinAlert(Number(saved.minAlert ?? (t === 'SERVICE' ? 0 : 5)));
    setReorderLevel(Number(saved.reorderLevel ?? saved.minAlert ?? (t === 'SERVICE' ? 0 : 5)));
    setBranchAvailability(Array.isArray(saved.branchAvailability) ? saved.branchAvailability : []);
    setImageUrl(saved.imageUrl || '');
    setIsActive(saved.isActive !== false);
    setModalStep('FORM');
    setFormError(null);
  };

  const handleScannedBarcode = async (
    scannedCode: string,
    meta?: { source: 'CAMERA' | 'EXTERNAL_SCANNER' | 'MANUAL'; format?: string }
  ) => {
    const cleanCode = String(scannedCode || '').trim();
    if (!cleanCode) return;

    if (scannerTarget === 'FORM_FIELD' && isAddModalOpen) {
      setBarcode(cleanCode);
      if (meta?.format) setBarcodeType(meta.format);
      setBarcodeSource(meta?.source || 'CAMERA');
      setFormError(null);
      return;
    }

    const found = await offlineStore.lookupProductByBarcode(cleanCode);
    if (found) {
      setSearchTerm(cleanCode);
      setItemTypeFilter('ALL');
      setSelectedCategory('ALL');
      setStatusNotice({
        type: 'success',
        message: `Matched catalogue item: ${found.name} (${found.sku})`,
      });
    } else {
      setEditingProduct(null);
      resetProductForm('PRODUCT');
      setBarcode(cleanCode);
      setBarcodeType(meta?.format || 'EAN13');
      setBarcodeSource(meta?.source || 'CAMERA');
      setModalStep('FORM');
      setIsAddModalOpen(true);
      setStatusNotice({
        type: 'warning',
        message: `Barcode "${cleanCode}" is not in your catalogue yet. Complete the Product form to register it.`,
      });
    }
  };

  const handleExternalLookupSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const code = externalBarcodeQuery.trim();
    if (!code) return;

    const now = Date.now();
    if (lastExternalScanRef.current.code === code && now - lastExternalScanRef.current.at < 1200) {
      return;
    }
    lastExternalScanRef.current = { code, at: now };
    setExternalBarcodeQuery('');
    setScannerTarget('CATALOG_LOOKUP');
    await handleScannedBarcode(code, { source: 'EXTERNAL_SCANNER' });
  };

  const openCreateModal = () => {
    setEditingProduct(null);
    resetProductForm('PRODUCT');
    const saved = offlineStore.getDraft<Record<string, any>>(PRODUCT_DRAFT_KEY);
    setDraftAvailable(saved || null);
    setModalStep('SELECT_TYPE');
    setFormError(null);
    setIsAddModalOpen(true);
  };

  const handleSelectCreateType = (chosenType: 'PRODUCT' | 'SERVICE') => {
    resetProductForm(chosenType);
    setModalStep('FORM');
  };

  const openEditModal = (prod: Product) => {
    const t: 'PRODUCT' | 'SERVICE' = prod.itemType === 'SERVICE' ? 'SERVICE' : 'PRODUCT';
    setEditingProduct(prod);
    setDraftAvailable(null);
    setItemType(t);
    setName(prod.name);
    setDescription(prod.description || '');
    setBrand(prod.brand || '');
    setSku(prod.sku);
    setBarcode(prod.barcode || '');
    setBarcodeType(prod.barcodeType || 'EAN13');
    setBarcodeSource(prod.barcodeSource || 'MANUAL');
    setHsn(prod.hsn || '');
    setSacCode(prod.sacCode || '');
    setCategoryId(prod.categoryId || INITIAL_CATEGORIES[0].id);
    setUnit(prod.unit || (t === 'SERVICE' ? 'SERVICE' : 'PCS'));
    setCostPrice(prod.costPrice || 0);
    setSellingPrice(prod.sellingPrice || 0);
    setGstRate(prod.gstRate ?? 18);
    setOpeningStock(prod.currentStock ?? 0);
    setMinAlert(prod.minStockAlert ?? 5);
    setReorderLevel(prod.reorderLevel ?? prod.minStockAlert ?? 5);
    setBranchAvailability(Array.isArray(prod.branchAvailability) ? prod.branchAvailability : []);
    setImageUrl(prod.imageUrl || '');
    setIsActive(prod.isActive !== false);
    setFormError(null);
    setModalStep('FORM');
    setIsAddModalOpen(true);
  };

  const toggleBranchAvailability = (branchId: string) => {
    setBranchAvailability((prev) =>
      prev.includes(branchId) ? prev.filter((id) => id !== branchId) : [...prev, branchId]
    );
  };

  const handleSaveProductSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!name.trim()) {
      setFormError(`${itemType === 'SERVICE' ? 'Service' : 'Product'} name is required.`);
      return;
    }
    if (!sku.trim()) {
      setFormError(`${itemType === 'SERVICE' ? 'Service code' : 'SKU'} is required.`);
      return;
    }
    if (Number(sellingPrice) < 0 || Number.isNaN(Number(sellingPrice))) {
      setFormError('Selling price must be 0 or greater.');
      return;
    }
    if (itemType === 'PRODUCT' && !hsn.trim()) {
      setFormError('HSN code is required for physical products.');
      return;
    }

    const cat = INITIAL_CATEGORIES.find((c) => c.id === categoryId);
    const isService = itemType === 'SERVICE';
    const resolvedCategoryName = cat
      ? cat.name
      : editingProduct?.categoryName || (isService ? 'Services' : 'General Goods');

    const commonData: Omit<Product, 'id' | 'updatedAt'> = {
      itemType,
      name: name.trim(),
      description: description.trim() || undefined,
      brand: !isService && brand.trim() ? brand.trim() : undefined,
      sku: sku.trim(),
      barcode: barcode.trim(),
      barcodeType: barcode.trim() ? barcodeType : undefined,
      barcodeSource: barcode.trim() ? barcodeSource : undefined,
      hsn: isService ? undefined : hsn.trim() || '8471',
      sacCode: isService ? sacCode.trim() || '9983' : undefined,
      categoryId,
      categoryName: resolvedCategoryName,
      unit: isService ? unit || 'SERVICE' : unit || 'PCS',
      costPrice: isService ? 0 : Number(costPrice) || 0,
      sellingPrice: Number(sellingPrice) || 0,
      gstRate: Number(gstRate) ?? 0,
      trackInventory: !isService,
      currentStock: isService ? 0 : Number(openingStock) || 0,
      stockLevel: isService ? 0 : Number(openingStock) || 0,
      minStockAlert: isService ? 0 : Number(minAlert) || 0,
      reorderLevel: isService ? 0 : Number(reorderLevel) || 0,
      branchAvailability: editingProduct
        ? branchAvailability
        : branchAvailability.length > 0
        ? branchAvailability
        : undefined,
      imageUrl: imageUrl.trim() || undefined,
      isActive,
    };

    setIsSaving(true);
    setFormSaveState('SAVING');
    try {
      const result = editingProduct
        ? await offlineStore.updateCatalogItem(editingProduct.id, commonData)
        : await offlineStore.addCatalogItem(commonData);

      if (!result.success) {
        // Validation / DB conflict / unmigrated schema: keep modal open and preserve user input
        setFormSaveState('FAILED');
        setFormError(result.error || 'Could not save item. Check your entries and try again.');
        return;
      }

      if (!editingProduct) {
        offlineStore.clearDraft(PRODUCT_DRAFT_KEY);
      }

      setFormSaveState(result.confirmedInCloud ? 'SAVED' : 'OFFLINE_QUEUED');
      setProducts(offlineStore.getProducts());
      setIsAddModalOpen(false);
      setEditingProduct(null);
      resetProductForm('PRODUCT');

      if (result.queuedForRetry) {
        setStatusNotice({
          type: 'warning',
          message: `${isService ? 'Service' : 'Product'} "${result.product?.name}" saved locally and queued in outbox (${result.error || 'offline / waiting for cloud sync'}).`,
        });
      } else {
        setStatusNotice({
          type: 'success',
          message: `${isService ? 'Service' : 'Product'} "${result.product?.name}" ${editingProduct ? 'updated' : 'saved'} successfully.`,
        });
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleAdjustStockSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProduct || selectedProduct.itemType === 'SERVICE') return;

    offlineStore.adjustStock({
      productId: selectedProduct.id,
      newStock: Number(adjustmentQty),
      reason: adjustmentReason,
      type: 'AUDIT_CORRECTION',
    });

    setIsAdjustStockModalOpen(false);
    setSelectedProduct(null);
  };

  const pendingProductSyncCount = outboxItems.filter(
    (i) => i.eventType === 'PRODUCT_UPSERTED' && (i.status === 'PENDING' || i.status === 'FAILED')
  ).length;

  const { productCount, serviceCount } = useMemo(() => {
    let pCount = 0;
    let sCount = 0;
    for (const p of products) {
      if (p.itemType === 'SERVICE') sCount++;
      else pCount++;
    }
    return { productCount: pCount, serviceCount: sCount };
  }, [products]);

  const filtered = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return products
      .filter((p) => {
        const pIsService = p.itemType === 'SERVICE';
        if (itemTypeFilter === 'PRODUCT' && pIsService) return false;
        if (itemTypeFilter === 'SERVICE' && !pIsService) return false;
        if (selectedCategory !== 'ALL' && p.categoryId !== selectedCategory) return false;
        if (filterLowStockOnly && (pIsService || p.currentStock > p.minStockAlert)) return false;
        if (q) {
          return (
            p.name.toLowerCase().includes(q) ||
            p.sku.toLowerCase().includes(q) ||
            (p.barcode || '').toLowerCase().includes(q) ||
            (p.hsn || '').toLowerCase().includes(q) ||
            (p.sacCode || '').toLowerCase().includes(q) ||
            (p.brand || '').toLowerCase().includes(q)
          );
        }
        return true;
      })
      .sort((a, b) => {
        if (storeBy === 'NAME') return a.name.localeCompare(b.name);
        if (storeBy === 'PRICE_HIGH') return b.sellingPrice - a.sellingPrice;
        if (storeBy === 'STOCK_LOW') return a.currentStock - b.currentStock;
        if (storeBy === 'STOCK_HIGH') return b.currentStock - a.currentStock;
        return 0; // DEFAULT
      });
  }, [products, itemTypeFilter, selectedCategory, filterLowStockOnly, searchTerm, storeBy]);

  const handleOpenAdjustStock = useCallback((prod: Product) => {
    setSelectedProduct(prod);
    setAdjustmentQty(prod.currentStock);
    setIsAdjustStockModalOpen(true);
  }, []);

  const handleConfirmDeleteProduct = useCallback((id: string) => {
    offlineStore.deleteProduct(id);
    setConfirmDeleteId(null);
  }, []);

  const stockMovements = isMovementModalOpen ? offlineStore.getStockMovements() : [];

  return (
    <div className="space-y-6">
      {/* Header & Controls Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-5 rounded-lg border border-[#CBDAD4] shadow-2xs">
        <div>
          <h1 className="text-xl font-bold text-[#0B1D17] flex items-center gap-2">
            <span>Product &amp; Service Catalogue</span>
          </h1>
          <p className="text-xs text-[#5B726B] mt-0.5">
            {productCount} retail products · {serviceCount} non-inventory services
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {canCreateProduct && (
            <Button
              variant="primary"
              size="sm"
              leftIcon={<Plus className="w-4 h-4" />}
              onClick={openCreateModal}
            >
              New
            </Button>
          )}

          <ModuleActionMenu
            moduleKey="PRODUCTS"
            moduleName="Product & Service Catalogue"
            filterQuery={searchTerm}
            currentStoreBy={storeBy}
            onSelectStoreBy={(opt) => setStoreBy(opt)}
            hideDefaultImport
            hideDefaultExport
            extraActions={[
              {
                id: 'scan_barcode',
                label: 'Scan Barcode',
                icon: <Camera className="w-4 h-4 text-[#056958]" />,
                onClick: () => {
                  setScannerTarget('CATALOG_LOOKUP');
                  setIsScannerOpen(true);
                },
              },
              {
                id: 'stock_movements',
                label: 'Stock Movement Logs',
                icon: <History className="w-4 h-4 text-[#056958]" />,
                onClick: () => setIsMovementModalOpen(true),
              },
              {
                id: 'download_template',
                label: 'Download Template',
                icon: <FileSpreadsheet className="w-4 h-4 text-[#056958]" />,
                onClick: () => {
                  void downloadCatalogImportTemplate('xlsx').then((fn) => {
                    setStatusNotice({
                      type: 'success',
                      message: `Downloaded Excel template "${fn}" (Products + Services sheets).`,
                    });
                  });
                },
              },
              {
                id: 'bulk_import',
                label: 'Import',
                icon: <Upload className="w-4 h-4 text-[#056958]" />,
                hidden: !(canCreateProduct || canEditProduct),
                onClick: () => setIsBulkImportModalOpen(true),
              },
              {
                id: 'export_excel',
                label: 'Export Excel',
                icon: <Download className="w-4 h-4 text-[#056958]" />,
                onClick: () => {
                  void exportCatalogToExcel(filtered, itemTypeFilter).then((res) => {
                    setStatusNotice({
                      type: 'success',
                      message: `Exported ${res.productCount} product(s) & ${res.serviceCount} service(s) to ${res.filename}.`,
                    });
                  });
                },
              },
              {
                id: 'export_csv',
                label: 'Export CSV',
                icon: <Download className="w-4 h-4 text-[#056958]" />,
                dividerAfter: true,
                onClick: () => {
                  const res = exportCatalogToCsv(filtered, itemTypeFilter);
                  setStatusNotice({
                    type: 'success',
                    message: `Exported ${res.count} matching catalogue item(s) to ${res.filename}.`,
                  });
                },
              },
            ]}
            storeByOptions={[
              { id: 'DEFAULT', label: 'Default Order', desc: 'Standard catalogue order' },
              { id: 'NAME', label: 'Item Name (A–Z)', desc: 'Alphabetical sorting by item title' },
              { id: 'PRICE_HIGH', label: 'Highest Selling Price', desc: 'Ranked by highest retail selling price' },
              { id: 'STOCK_LOW', label: 'Lowest Stock Units', desc: 'Prioritize reorders and low stock' },
              { id: 'STOCK_HIGH', label: 'Highest Stock Units', desc: 'Surplus inventory balance' },
            ]}
            onExportOverride={async () => {
              const res = await exportCatalogToExcel(filtered, itemTypeFilter);
              setStatusNotice({
                type: 'success',
                message: `Exported ${res.productCount} product(s) & ${res.serviceCount} service(s) to ${res.filename}.`,
              });
            }}
            onImportSuccess={() => setProducts(offlineStore.getProducts())}
            onRefresh={() => {
              setProducts(offlineStore.getProducts());
            }}
          />
        </div>
      </div>

      <ModuleLoadStatusBanner
        scope="PRODUCTS"
        onReload={() => setProducts(offlineStore.getProducts())}
      />

      {/* Operation Status / Outbox Retry Notice */}
      {(statusNotice || pendingProductSyncCount > 0) && (
        <div
          className={`p-3 rounded-lg border flex flex-wrap items-center justify-between gap-2 text-xs ${
            statusNotice?.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-800'
              : statusNotice?.type === 'warning' || pendingProductSyncCount > 0
              ? 'bg-amber-50 border-amber-200 text-amber-900'
              : 'bg-[#7FE0C7]/20 border-[#7FE0C7] text-[#056958]'
          }`}
        >
          <div className="flex items-center gap-2 font-medium">
            {statusNotice?.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>
              {statusNotice?.message ||
                `${pendingProductSyncCount} catalogue item(s) waiting in outbox for cloud sync.`}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {pendingProductSyncCount > 0 && (
              <Button
                variant="secondary"
                size="xs"
                leftIcon={<RefreshCw className="w-3 h-3" />}
                onClick={async () => {
                  const res = await offlineStore.retryFailedSync();
                  setStatusNotice({
                    type: res.errors === 0 ? 'success' : 'warning',
                    message:
                      res.errors === 0
                        ? `Synchronized ${res.syncedCount} queued catalogue item(s) to cloud.`
                        : `Synced ${res.syncedCount}, ${res.errors} still pending cloud confirmation.`,
                  });
                }}
              >
                {`Retry Sync (${pendingProductSyncCount})`}
              </Button>
            )}
            {statusNotice && (
              <Button
                variant="icon"
                size="icon-sm"
                onClick={() => setStatusNotice(null)}
                aria-label="Dismiss notice"
              >
                <X className="w-3.5 h-3.5" />
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Filter, Item Type & External USB/Bluetooth Barcode Lookup Bar */}
      <div className="bg-white p-4 rounded-lg border border-[#CBDAD4] space-y-3 shadow-2xs">
        <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
          <div className="flex flex-col sm:flex-row gap-2.5 flex-1">
            <div className="relative w-full sm:w-72">
              <Search className="w-4 h-4 text-[#5B726B] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search by name, SKU, barcode, HSN/SAC..."
                className="w-full pl-9 pr-3 py-1.5 text-xs bg-[#F4F8F6] border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
              />
            </div>

            <form onSubmit={handleExternalLookupSubmit} className="relative w-full sm:w-72">
              <Barcode className="w-4 h-4 text-[#056958] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={externalBarcodeQuery}
                onChange={(e) => setExternalBarcodeQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Tab' && externalBarcodeQuery.trim()) {
                    e.preventDefault();
                    handleExternalLookupSubmit();
                  }
                }}
                placeholder="USB/Bluetooth barcode lookup..."
                className="w-full pl-9 pr-24 py-2 text-xs tabular-nums bg-white border border-[#7FE0C7] rounded-full focus:border-[#056958] outline-none"
              />
              <Button
                type="submit"
                variant="primary"
                size="xs"
                className="absolute right-1 top-1/2 -translate-y-1/2 !min-h-[26px] !py-0.5 !px-3"
              >
                Lookup
              </Button>
            </form>
          </div>

          <div className="flex flex-wrap items-center gap-2 overflow-x-auto">
            <div className="inline-flex rounded border border-[#CBDAD4] bg-[#F4F8F6] p-0.5">
              {(
                [
                  { id: 'ALL', label: `All (${products.length})` },
                  { id: 'PRODUCT', label: `Products (${productCount})` },
                  { id: 'SERVICE', label: `Services (${serviceCount})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setItemTypeFilter(tab.id)}
                  className={`px-2.5 py-1 text-xs font-semibold rounded transition-colors cursor-pointer ${
                    itemTypeFilter === tab.id
                      ? 'bg-[#056958] text-white'
                      : 'text-[#3E564F] hover:text-[#0B1D17]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <select
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
              className="text-xs bg-[#F4F8F6] border border-[#CBDAD4] rounded px-3 py-1.5 text-[#0B1D17] focus:border-[#056958] outline-none"
            >
              <option value="ALL">All Categories</option>
              {INITIAL_CATEGORIES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>

            <Button
              variant="secondary"
              size="sm"
              leftIcon={<AlertTriangle className="w-3.5 h-3.5 text-[#D97706]" />}
              onClick={() => setFilterLowStockOnly(!filterLowStockOnly)}
              className={`whitespace-nowrap ${
                filterLowStockOnly ? '!bg-[#FEF3C7] !text-[#92400E] !border-[#FDE68A]' : ''
              }`}
            >
              Low Stock Alert
            </Button>
          </div>
        </div>
      </div>

      {/* Products & Services Table */}
      <ProductCatalogTable
        items={filtered}
        totalCatalogCount={products.length}
        canViewCost={canViewCost}
        canAdjustStock={canAdjustStock}
        canEditProduct={canEditProduct}
        confirmDeleteId={confirmDeleteId}
        onAdjustStock={handleOpenAdjustStock}
        onEdit={openEditModal}
        onRequestDelete={setConfirmDeleteId}
        onConfirmDelete={handleConfirmDeleteProduct}
      />

      {/* ADD / EDIT ITEM MODAL (STEP 1: SELECT ITEM TYPE -> STEP 2: PRODUCT OR SERVICE FORM) */}
      {isAddModalOpen && (editingProduct ? canEditProduct : canCreateProduct) && (
        <div className="fixed inset-0 bg-[#0F3D36]/60 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg shadow-xl border border-[#CBDAD4] w-full max-w-xl p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-2 border-b border-[#CBDAD4]">
              <div className="flex items-center gap-2">
                {!editingProduct && modalStep === 'FORM' && (
                  <Button
                    variant="icon"
                    size="icon-sm"
                    onClick={() => {
                      setFormError(null);
                      setModalStep('SELECT_TYPE');
                    }}
                    title="Back to Select Item Type"
                    aria-label="Back to Select Item Type"
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </Button>
                )}
                <div>
                  <h3 className="text-sm font-bold text-[#0B1D17]">
                    {editingProduct
                      ? `Edit ${editingProduct.itemType === 'SERVICE' ? 'Service' : 'Product'}: ${editingProduct.name}`
                      : modalStep === 'SELECT_TYPE'
                      ? 'Add New Item — Select Item Type'
                      : itemType === 'SERVICE'
                      ? 'Add New Service'
                      : 'Add New Product'}
                  </h3>
                  {!editingProduct && modalStep === 'SELECT_TYPE' && (
                    <p className="text-[11px] text-[#5B726B] mt-0.5">
                      Choose whether you are creating an inventory-tracked physical product or a service.
                    </p>
                  )}
                </div>
              </div>
              <Button
                variant="icon"
                size="icon-sm"
                onClick={() => {
                  setIsAddModalOpen(false);
                  setEditingProduct(null);
                  setFormError(null);
                }}
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </Button>
            </div>

            {/* STEP 1: SELECT ITEM TYPE */}
            {!editingProduct && modalStep === 'SELECT_TYPE' ? (
              <div className="space-y-4 py-2">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <button
                    type="button"
                    onClick={() => handleSelectCreateType('PRODUCT')}
                    className="group p-5 rounded-xl border-2 border-[#CBDAD4] hover:border-[#056958] bg-[#F4F8F6]/80 hover:bg-[#7FE0C7]/15 text-left transition-all cursor-pointer space-y-2.5"
                  >
                    <div className="w-10 h-10 rounded-lg bg-[#056958] text-white flex items-center justify-center">
                      <Package className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="text-sm font-bold text-[#0B1D17] group-hover:text-[#056958]">
                        Product
                      </div>
                      <p className="text-xs text-[#5B726B] mt-1 leading-relaxed">
                        Physical retail goods with SKU, barcode scanning, HSN code, opening stock, and reorder alerts.
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleSelectCreateType('SERVICE')}
                    className="group p-5 rounded-xl border-2 border-[#CBDAD4] hover:border-[#056958] bg-[#F4F8F6]/80 hover:bg-[#7FE0C7]/15 text-left transition-all cursor-pointer space-y-2.5"
                  >
                    <div className="w-10 h-10 rounded-lg bg-[#7FE0C7] text-[#0B1D17] flex items-center justify-center">
                      <Wrench className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="text-sm font-bold text-[#0B1D17] group-hover:text-[#056958]">
                        Service
                      </div>
                      <p className="text-xs text-[#5B726B] mt-1 leading-relaxed">
                        Non-inventory service, consultation, repair, or installation with SAC code and billing unit.
                      </p>
                    </div>
                  </button>
                </div>

                {draftAvailable && (
                  <div className="p-3 bg-[#F4F8F6] border border-[#CBDAD4] rounded-lg flex items-center justify-between gap-2 text-xs">
                    <span className="text-[#3E564F]">
                      Unsaved {draftAvailable.itemType === 'SERVICE' ? 'Service' : 'Product'} draft found
                      {draftAvailable.name ? `: "${draftAvailable.name}"` : ''}.
                    </span>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => {
                          offlineStore.clearDraft(PRODUCT_DRAFT_KEY);
                          setDraftAvailable(null);
                        }}
                      >
                        Discard
                      </Button>
                      <Button
                        variant="primary"
                        size="xs"
                        onClick={() => applyDraftToForm(draftAvailable)}
                      >
                        Resume Draft
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              /* STEP 2: DEDICATED PRODUCT OR SERVICE FORM */
              <form onSubmit={handleSaveProductSubmit} className="space-y-3.5 text-xs">
                {formError && (
                  <div className="p-3 bg-rose-50 border border-rose-200 rounded-md text-rose-800 text-xs font-medium flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                    <span>{formError}</span>
                  </div>
                )}

                {itemType === 'SERVICE' ? (
                  /* ==================== SERVICE DETAILS FORM ==================== */
                  <>
                    <div>
                      <label className="font-semibold text-[#0B1D17] block mb-1">Service Name *</label>
                      <input
                        type="text"
                        required
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="e.g. On-site Hardware Installation & Calibration"
                        className="w-full px-3 py-1.5 border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="font-semibold text-[#0B1D17] block mb-1">Service Code *</label>
                        <input
                          type="text"
                          required
                          value={sku}
                          onChange={(e) => setSku(e.target.value.toUpperCase())}
                          placeholder="e.g. SRV-INST-01"
                          className="w-full px-3 py-1.5 tabular-nums uppercase border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                        />
                      </div>
                      <div>
                        <label className="font-semibold text-[#0B1D17] block mb-1">Service Category</label>
                        <select
                          value={categoryId}
                          onChange={(e) => setCategoryId(e.target.value)}
                          className="w-full px-3 py-1.5 bg-white border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                        >
                          {INITIAL_CATEGORIES.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div>
                      <label className="font-semibold text-[#0B1D17] block mb-1">Service Description</label>
                      <textarea
                        rows={2}
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        placeholder="Scope of service, SLA, or inclusions..."
                        className="w-full px-3 py-1.5 border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="font-semibold text-[#0B1D17] block mb-1">Selling Price (₹) *</label>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          required
                          value={sellingPrice === 0 ? '0' : sellingPrice || ''}
                          onChange={(e) => setSellingPrice(parseFloat(e.target.value) || 0)}
                          placeholder="₹0"
                          className="w-full px-3 py-1.5 tabular-nums border border-[#CBDAD4] rounded focus:border-[#056958] outline-none font-bold"
                        />
                      </div>
                      <div>
                        <label className="font-semibold text-[#0B1D17] block mb-1">Applicable Tax (GST)</label>
                        <select
                          value={gstRate}
                          onChange={(e) => setGstRate(Number(e.target.value))}
                          className="w-full px-3 py-1.5 bg-white border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                        >
                          <option value={0}>0% (Exempt)</option>
                          <option value={5}>5% GST</option>
                          <option value={12}>12% GST</option>
                          <option value={18}>18% GST</option>
                          <option value={28}>28% GST</option>
                        </select>
                      </div>
                      <div>
                        <label className="font-semibold text-[#0B1D17] block mb-1">SAC Code</label>
                        <input
                          type="text"
                          value={sacCode}
                          onChange={(e) => setSacCode(e.target.value)}
                          placeholder="e.g. 9983"
                          className="w-full px-3 py-1.5 tabular-nums border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="font-semibold text-[#0B1D17] block mb-1">Billing Unit / Basis</label>
                        <select
                          value={unit}
                          onChange={(e) => setUnit(e.target.value as Product['unit'])}
                          className="w-full px-3 py-1.5 bg-white border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                        >
                          <option value="SERVICE">Per Service (Fixed)</option>
                          <option value="HOUR">Per Hour</option>
                          <option value="SESSION">Per Session</option>
                          <option value="VISIT">Per Visit</option>
                          <option value="MONTH">Per Month</option>
                          <option value="PROJECT">Per Project</option>
                        </select>
                      </div>
                      <div>
                        <label className="font-semibold text-[#0B1D17] block mb-1">Status</label>
                        <select
                          value={isActive ? 'ACTIVE' : 'INACTIVE'}
                          onChange={(e) => setIsActive(e.target.value === 'ACTIVE')}
                          className="w-full px-3 py-1.5 bg-white border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                        >
                          <option value="ACTIVE">Active (Available at Checkout)</option>
                          <option value="INACTIVE">Inactive (Hidden from Checkout)</option>
                        </select>
                      </div>
                    </div>

                    <div className="p-2.5 bg-[#F4F8F6] border border-[#CBDAD4] rounded text-[11px] text-[#3E564F]">
                      Services do not track physical stock and never deduct inventory at checkout.
                    </div>
                  </>
                ) : (
                  /* ==================== PHYSICAL PRODUCT FORM ==================== */
                  <>
                    <div>
                      <label className="font-semibold text-[#0B1D17] block mb-1">Product Name *</label>
                      <input
                        type="text"
                        required
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="e.g. Britannia Good Day Cashew 200g"
                        className="w-full px-3 py-1.5 border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="font-semibold text-[#0B1D17] block mb-1">Brand</label>
                        <input
                          type="text"
                          value={brand}
                          onChange={(e) => setBrand(e.target.value)}
                          placeholder="e.g. Britannia"
                          className="w-full px-3 py-1.5 border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                        />
                      </div>
                      <div>
                        <label className="font-semibold text-[#0B1D17] block mb-1">Category</label>
                        <select
                          value={categoryId}
                          onChange={(e) => setCategoryId(e.target.value)}
                          className="w-full px-3 py-1.5 bg-white border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                        >
                          {INITIAL_CATEGORIES.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div>
                      <label className="font-semibold text-[#0B1D17] block mb-1">Description</label>
                      <input
                        type="text"
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        placeholder="Optional pack size, variant, or shelf notes"
                        className="w-full px-3 py-1.5 border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="font-semibold text-[#0B1D17] block mb-1">SKU *</label>
                        <input
                          type="text"
                          required
                          value={sku}
                          onChange={(e) => setSku(e.target.value.toUpperCase())}
                          placeholder="e.g. BIS-GD-200"
                          className="w-full px-3 py-1.5 tabular-nums uppercase border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                        />
                      </div>
                      <div>
                        <label className="font-semibold text-[#0B1D17] block mb-1">Barcode</label>
                        <div className="flex gap-1">
                          <input
                            type="text"
                            value={barcode}
                            onChange={(e) => {
                              setBarcode(e.target.value);
                              setBarcodeSource('MANUAL');
                            }}
                            placeholder="8901063012901"
                            className="w-full px-2.5 py-1.5 tabular-nums border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                          />
                          <Button
                            variant="secondary"
                            size="xs"
                            onClick={() => {
                              setScannerTarget('FORM_FIELD');
                              setIsScannerOpen(true);
                            }}
                            title="Scan barcode into field"
                            aria-label="Scan barcode into field"
                          >
                            <Camera className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </div>
                      <div>
                        <label className="font-semibold text-[#0B1D17] block mb-1">Barcode Type</label>
                        <select
                          value={barcodeType}
                          onChange={(e) => setBarcodeType(e.target.value)}
                          className="w-full px-2.5 py-1.5 bg-white border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                        >
                          <option value="EAN13">EAN-13</option>
                          <option value="EAN8">EAN-8</option>
                          <option value="UPCA">UPC-A</option>
                          <option value="UPCE">UPC-E</option>
                          <option value="CODE128">Code 128</option>
                          <option value="CODE39">Code 39</option>
                          <option value="QR">QR Code</option>
                          <option value="INTERNAL">Internal</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="font-semibold text-[#0B1D17] block mb-1">HSN Code *</label>
                        <input
                          type="text"
                          required
                          value={hsn}
                          onChange={(e) => setHsn(e.target.value)}
                          placeholder="1905"
                          className="w-full px-3 py-1.5 tabular-nums border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                        />
                      </div>
                      <div>
                        <label className="font-semibold text-[#0B1D17] block mb-1">Tax Rate (GST)</label>
                        <select
                          value={gstRate}
                          onChange={(e) => setGstRate(Number(e.target.value))}
                          className="w-full px-3 py-1.5 bg-white border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                        >
                          <option value={0}>0% (Exempt)</option>
                          <option value={5}>5% (Essential)</option>
                          <option value={12}>12% (Standard)</option>
                          <option value={18}>18% (General)</option>
                          <option value={28}>28% (Luxury)</option>
                        </select>
                      </div>
                      <div>
                        <label className="font-semibold text-[#0B1D17] block mb-1">Unit</label>
                        <select
                          value={unit}
                          onChange={(e) => setUnit(e.target.value as Product['unit'])}
                          className="w-full px-3 py-1.5 bg-white border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                        >
                          <option value="PCS">Pieces (PCS)</option>
                          <option value="PACK">Packs (PACK)</option>
                          <option value="BOX">Boxes (BOX)</option>
                          <option value="KG">Kilograms (KG)</option>
                          <option value="LTR">Liters (LTR)</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="font-semibold text-[#0B1D17] block mb-1">Cost / Purchase Price (₹)</label>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={costPrice || ''}
                          onChange={(e) => setCostPrice(parseFloat(e.target.value) || 0)}
                          placeholder="₹0"
                          className="w-full px-3 py-1.5 tabular-nums border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                        />
                      </div>
                      <div>
                        <label className="font-semibold text-[#0B1D17] block mb-1">Selling Price (₹) *</label>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          required
                          value={sellingPrice === 0 ? '0' : sellingPrice || ''}
                          onChange={(e) => setSellingPrice(parseFloat(e.target.value) || 0)}
                          placeholder="₹0"
                          className="w-full px-3 py-1.5 tabular-nums border border-[#CBDAD4] rounded focus:border-[#056958] outline-none font-bold"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="font-semibold text-[#0B1D17] block mb-1">Opening Stock</label>
                        <input
                          type="number"
                          min="0"
                          value={openingStock}
                          onChange={(e) => setOpeningStock(parseFloat(e.target.value) || 0)}
                          className="w-full px-3 py-1.5 tabular-nums border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                        />
                      </div>
                      <div>
                        <label className="font-semibold text-[#0B1D17] block mb-1">Min Stock Alert</label>
                        <input
                          type="number"
                          min="0"
                          value={minAlert}
                          onChange={(e) => setMinAlert(parseFloat(e.target.value) || 0)}
                          className="w-full px-3 py-1.5 tabular-nums border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                        />
                      </div>
                      <div>
                        <label className="font-semibold text-[#0B1D17] block mb-1">Reorder Level</label>
                        <input
                          type="number"
                          min="0"
                          value={reorderLevel}
                          onChange={(e) => setReorderLevel(parseFloat(e.target.value) || 0)}
                          className="w-full px-3 py-1.5 tabular-nums border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="font-semibold text-[#0B1D17] block mb-1">Image URL (Optional)</label>
                        <input
                          type="url"
                          value={imageUrl}
                          onChange={(e) => setImageUrl(e.target.value)}
                          placeholder="https://..."
                          className="w-full px-3 py-1.5 border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                        />
                      </div>
                      <div>
                        <label className="font-semibold text-[#0B1D17] block mb-1">Status</label>
                        <select
                          value={isActive ? 'ACTIVE' : 'INACTIVE'}
                          onChange={(e) => setIsActive(e.target.value === 'ACTIVE')}
                          className="w-full px-3 py-1.5 bg-white border border-[#CBDAD4] rounded focus:border-[#056958] outline-none"
                        >
                          <option value="ACTIVE">Active (Available in POS)</option>
                          <option value="INACTIVE">Inactive (Archived)</option>
                        </select>
                      </div>
                    </div>

                    {branches.filter(
                      (br) =>
                        (!br.organizationId || br.organizationId === activeUser.organizationId) &&
                        (canSwitchOrgBranches(activeUser) || !activeUser.branchId || br.id === activeUser.branchId)
                    ).length > 0 && (
                      <div>
                        <label className="font-semibold text-[#0B1D17] block mb-1">
                          Branch Availability (Leave unchecked for all branches)
                        </label>
                        <div className="flex flex-wrap gap-2">
                          {branches
                            .filter(
                              (br) =>
                                (!br.organizationId || br.organizationId === activeUser.organizationId) &&
                                (canSwitchOrgBranches(activeUser) || !activeUser.branchId || br.id === activeUser.branchId)
                            )
                            .map((br) => (
                              <label
                                key={br.id}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-[#F4F8F6] border border-[#CBDAD4] rounded cursor-pointer text-[11px]"
                              >
                                <input
                                  type="checkbox"
                                  checked={branchAvailability.includes(br.id)}
                                  onChange={() => toggleBranchAvailability(br.id)}
                                />
                                <span>{br.name}</span>
                              </label>
                            ))}
                        </div>
                      </div>
                    )}
                  </>
                )}

                <div className="flex items-center justify-between gap-2 pt-3 border-t border-[#CBDAD4]">
                  <SaveStatusIndicator
                    variant="inline"
                    state={isSaving ? 'SAVING' : formSaveState}
                    error={formError}
                  />
                  <div className="flex justify-end gap-2 ml-auto">
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={isSaving}
                      onClick={() => {
                        setIsAddModalOpen(false);
                        setEditingProduct(null);
                        setFormError(null);
                        setFormSaveState('IDLE');
                      }}
                    >
                      Cancel
                    </Button>
                    <Button
                      type="submit"
                      variant="primary"
                      size="sm"
                      isLoading={isSaving}
                      loadingText="Saving..."
                    >
                      {editingProduct
                        ? `Update ${itemType === 'SERVICE' ? 'Service' : 'Product'}`
                        : `Save ${itemType === 'SERVICE' ? 'Service' : 'Product'}`}
                    </Button>
                  </div>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* ADJUST STOCK MODAL */}
      {isAdjustStockModalOpen && canAdjustStock && selectedProduct && (
        <StockAdjustModal
          product={selectedProduct}
          adjustmentQty={adjustmentQty}
          adjustmentReason={adjustmentReason}
          onChangeQty={setAdjustmentQty}
          onChangeReason={setAdjustmentReason}
          onSubmit={handleAdjustStockSubmit}
          onClose={() => setIsAdjustStockModalOpen(false)}
        />
      )}

      {/* STOCK MOVEMENT LOGS MODAL */}
      {isMovementModalOpen && (
        <StockMovementsModal
          stockMovements={stockMovements}
          onClose={() => setIsMovementModalOpen(false)}
        />
      )}

      <BarcodeScannerModal
        isOpen={isScannerOpen}
        onClose={() => setIsScannerOpen(false)}
        onScan={handleScannedBarcode}
      />

      <ProductCatalogBulkModal
        isOpen={isBulkImportModalOpen}
        existingProducts={products}
        onClose={() => setIsBulkImportModalOpen(false)}
        onImported={(summary) => {
          setProducts(offlineStore.getProducts());
          setStatusNotice({
            type: summary.rejectedCount > 0 || summary.errorCount > 0 || summary.queuedCount > 0 ? 'warning' : 'success',
            message: `Bulk import (${summary.status}): ${summary.confirmedCount} cloud confirmed, ${summary.queuedCount} pending synchronization, ${summary.rejectedCount} rejected, ${summary.skippedDuplicates} skipped (${summary.importedRows} created, ${summary.updatedRows} updated).`,
          });
        }}
      />
    </div>
  );
};
