/**
 * Whalecy — Structured Document Snapshot & Soft-Delete Guard Helpers
 *
 * Guarantees:
 * - Invoices & Quotations store structured relational/JSONB snapshots (not opaque PDF blobs)
 * - Previously issued document identity (org name, address, GSTIN, logo) is preserved even
 *   after the organization later updates its logo or legal profile
 * - Invoices with posted GL entries, receipts/payments, credit notes, or committed DB status
 *   cannot be destructively deleted and direct users to cancellation / credit-note / refund flows
 * - Soft-deleting a quotation never modifies or deletes any converted invoice
 */

import type {
  Branch,
  CreditNote,
  Customer,
  CustomerReceipt,
  DocumentSnapshot,
  JournalEntry,
  Organization,
  Quotation,
  Sale,
  UserProfile,
} from '../types';
import { hasPermission, normalizeRole } from './permissions';

export function buildSaleDocumentSnapshot(
  sale: Sale,
  org?: Partial<Organization> | null,
  branch?: Partial<Branch> | null,
  customer?: Partial<Customer> | null
): DocumentSnapshot {
  const existing = sale.documentSnapshot;
  return {
    schemaVersion: 1,
    documentType: 'INVOICE',
    documentId: sale.id,
    documentNumber: sale.invoiceNumber,
    receiptNumber: sale.receiptNumber,
    date: (sale.date || sale.createdAt || new Date().toISOString()).slice(0, 10),
    dueDate: sale.dueDate,
    status: sale.paymentStatus,
    currency: org?.currency || 'INR',
    organizationId: sale.organizationId || org?.id || '',
    branchId: sale.branchId || branch?.id || '',
    branchName: sale.branchName || branch?.name,
    createdById: sale.cashierId,
    createdByName: sale.cashierName,
    capturedAt: existing?.capturedAt || sale.createdAt || new Date().toISOString(),
    organization: existing?.organization || {
      name: org?.name || '',
      tradeName: org?.tradeName,
      address: branch?.address || org?.address,
      city: branch?.city || org?.city,
      state: branch?.state || org?.state,
      pincode: org?.pincode,
      phone: branch?.phone || org?.phone,
      email: org?.email,
      gstin: org?.gstin,
      pan: org?.pan,
      logoUrl: org?.logoUrl,
    },
    customer: {
      id: sale.customerId || customer?.id,
      name: sale.customerName || customer?.name || 'Walk-in Retail Customer',
      companyName: sale.companyName || customer?.companyName,
      email: sale.customerEmail || customer?.email,
      phone: sale.customerPhone || customer?.phone,
      gstin: sale.customerGstin || customer?.gstin,
      billingAddress:
        sale.billingAddress ||
        [customer?.address, customer?.city, customer?.state].filter(Boolean).join(', ') ||
        undefined,
      shippingAddress: sale.shippingAddress || customer?.shippingAddress,
    },
    items: (sale.items || []).map((item) => ({
      id: item.product.id,
      name: item.product.name,
      description: item.product.description,
      sku: item.product.sku,
      hsn: item.product.hsn,
      sacCode: item.product.sacCode,
      unit: item.product.unit,
      quantity: Number(item.quantity || 0),
      unitPrice: Number(item.unitPrice || 0),
      discountPercent: Number(item.discountPercent || 0),
      discountAmount: Number(item.discountAmount || 0),
      taxableAmount: Number(item.taxableAmount || 0),
      gstRate: Number(item.product.gstRate || 0),
      cgstAmount: Number(item.cgstAmount || 0),
      sgstAmount: Number(item.sgstAmount || 0),
      igstAmount: Number(item.igstAmount || 0),
      total: Number(item.total || 0),
    })),
    totals: {
      subtotal: Number(sale.subtotal || 0),
      discountTotal: Number(sale.discountTotal || 0),
      adjustment: 0,
      taxableTotal: Number(sale.taxableTotal || 0),
      cgstTotal: Number(sale.cgstTotal || 0),
      sgstTotal: Number(sale.sgstTotal || 0),
      igstTotal: Number(sale.igstTotal || 0),
      roundOff: Number(sale.roundOff || 0),
      grandTotal: Number(sale.grandTotal || 0),
    },
    paymentTerms: undefined,
    notes: sale.notes,
    termsAndConditions: sale.termsAndConditions,
  };
}

export function buildQuotationDocumentSnapshot(
  quote: Quotation,
  org?: Partial<Organization> | null,
  branch?: Partial<Branch> | null,
  customer?: Partial<Customer> | null
): DocumentSnapshot {
  const existing = quote.documentSnapshot;
  return {
    schemaVersion: 1,
    documentType: 'QUOTATION',
    documentId: quote.id,
    documentNumber: quote.quoteNumber,
    date: (quote.date || quote.createdAt || new Date().toISOString()).slice(0, 10),
    dueDate: quote.expiryDate,
    status: quote.status,
    currency: org?.currency || 'INR',
    organizationId: quote.organizationId || org?.id || '',
    branchId: quote.branchId || branch?.id || '',
    branchName: branch?.name,
    createdByName: quote.salesperson,
    capturedAt: existing?.capturedAt || quote.createdAt || new Date().toISOString(),
    organization: existing?.organization || {
      name: org?.name || '',
      tradeName: org?.tradeName,
      address: branch?.address || org?.address,
      city: branch?.city || org?.city,
      state: branch?.state || org?.state,
      pincode: org?.pincode,
      phone: branch?.phone || org?.phone,
      email: org?.email,
      gstin: org?.gstin,
      pan: org?.pan,
      logoUrl: org?.logoUrl,
    },
    customer: {
      id: quote.customerId || customer?.id,
      name: quote.customerName || customer?.name || '',
      companyName: quote.companyName || customer?.companyName,
      email: quote.customerEmail || customer?.email,
      phone: quote.customerPhone || customer?.phone,
      gstin: quote.customerGstin || customer?.gstin,
      billingAddress:
        quote.billingAddress ||
        [customer?.address, customer?.city, customer?.state].filter(Boolean).join(', ') ||
        undefined,
      shippingAddress: quote.shippingAddress || customer?.shippingAddress,
    },
    items: (quote.items || []).map((item) => ({
      id: item.productId || item.id,
      name: item.name,
      description: item.description,
      sku: item.sku,
      hsn: item.hsn,
      unit: item.unit,
      quantity: Number(item.quantity || 0),
      unitPrice: Number(item.rate || 0),
      discountPercent: Number(item.discountPercent || 0),
      discountAmount: Number(item.discountAmount || 0),
      taxableAmount: Number(item.taxableAmount || 0),
      gstRate: Number(item.gstRate || 0),
      cgstAmount: Number(item.cgstAmount || 0),
      sgstAmount: Number(item.sgstAmount || 0),
      igstAmount: Number(item.igstAmount || 0),
      total: Number(item.total || 0),
    })),
    totals: {
      subtotal: Number(quote.subtotal || 0),
      discountTotal: Number(quote.discountTotal || 0),
      adjustment: Number(quote.adjustment || 0),
      taxableTotal: Number(quote.taxableTotal || 0),
      cgstTotal: Number(quote.cgstTotal || 0),
      sgstTotal: Number(quote.sgstTotal || 0),
      igstTotal: Number(quote.igstTotal || 0),
      roundOff: Number(quote.roundOff || 0),
      grandTotal: Number(quote.grandTotal || 0),
    },
    notes: quote.notes,
    termsAndConditions: quote.termsAndConditions,
  };
}

/**
 * Resolves organization branding/identity for rendering a document.
 * Preserves historical document snapshots when present so editing the current org logo/address
 * does NOT silently rewrite previously issued invoices or quotations.
 */
export function resolveOrganizationForDocument(
  snapshot: DocumentSnapshot | undefined,
  fallbackOrg: Partial<Organization>
): Partial<Organization> {
  const snapOrg = snapshot?.organization;
  if (!snapOrg || !snapOrg.name) {
    return fallbackOrg;
  }
  return {
    ...fallbackOrg,
    name: snapOrg.name || fallbackOrg.name,
    tradeName: snapOrg.tradeName || fallbackOrg.tradeName,
    address: snapOrg.address ?? fallbackOrg.address,
    city: snapOrg.city ?? fallbackOrg.city,
    state: snapOrg.state ?? fallbackOrg.state,
    pincode: snapOrg.pincode ?? fallbackOrg.pincode,
    phone: snapOrg.phone ?? fallbackOrg.phone,
    email: snapOrg.email ?? fallbackOrg.email,
    gstin: snapOrg.gstin ?? fallbackOrg.gstin,
    pan: snapOrg.pan ?? fallbackOrg.pan,
    logoUrl: snapOrg.logoUrl !== undefined ? snapOrg.logoUrl : fallbackOrg.logoUrl,
  };
}

export interface DocumentDeleteGuardResult {
  canSoftDelete: boolean;
  blockers: string[];
  recommendedWorkflow: 'CANCEL_OR_CREDIT_NOTE' | 'PERMISSION_DENIED' | null;
}

export function evaluateInvoiceDeleteGuard(
  sale: Sale,
  context: {
    activeUser: Pick<UserProfile, 'role' | 'organizationId' | 'permissions'>;
    journalEntries?: JournalEntry[];
    creditNotes?: CreditNote[];
    customerReceipts?: CustomerReceipt[];
  }
): DocumentDeleteGuardResult {
  const blockers: string[] = [];
  const role = normalizeRole(context.activeUser?.role);
  const canDeleteRole =
    role === 'SUPER_ADMIN' || role === 'ORG_ADMIN' || role === 'MANAGER';

  if (!canDeleteRole) {
    return {
      canSoftDelete: false,
      blockers: ['Your role does not have permission to delete invoices.'],
      recommendedWorkflow: 'PERMISSION_DENIED',
    };
  }

  if (
    context.activeUser?.organizationId &&
    sale.organizationId &&
    sale.organizationId !== context.activeUser.organizationId
  ) {
    return {
      canSoftDelete: false,
      blockers: ['Cross-organization deletion is strictly blocked.'],
      recommendedWorkflow: 'PERMISSION_DENIED',
    };
  }

  if (sale.glPosted || sale.journalEntryId) {
    blockers.push('This invoice has a posted General Ledger entry.');
  }

  const linkedPostedJournal = (context.journalEntries || []).some(
    (je) =>
      je.status === 'POSTED' &&
      (je.sourceId === sale.id ||
        (sale.invoiceNumber && je.referenceNumber === sale.invoiceNumber))
  );
  if (linkedPostedJournal && !blockers.some((b) => b.includes('General Ledger'))) {
    blockers.push('This invoice is referenced by a posted journal entry.');
  }

  const nonCreditPaid = (sale.payments || [])
    .filter((p) => p.method !== 'CREDIT')
    .reduce((sum, p) => sum + Number(p.amount || 0), 0);
  if (nonCreditPaid > 0.009) {
    blockers.push('This invoice has recorded payment receipts.');
  }

  const linkedReceipt = (context.customerReceipts || []).some(
    (r) =>
      r.status !== 'REVERSED' &&
      (r.allocations || []).some(
        (a: any) =>
          a.invoiceId === sale.id ||
          a.saleId === sale.id ||
          (sale.invoiceNumber && a.invoiceNumber === sale.invoiceNumber)
      )
  );
  if (linkedReceipt && !blockers.some((b) => b.includes('payment receipts'))) {
    blockers.push('This invoice is allocated to a customer receipt.');
  }

  const linkedCreditNote = (context.creditNotes || []).some(
    (cn) =>
      cn.invoiceId === sale.id ||
      (sale.invoiceNumber && cn.invoiceNumber === sale.invoiceNumber)
  );
  if (linkedCreditNote) {
    blockers.push('This invoice has linked credit notes.');
  }

  if (sale.paymentStatus === 'REFUNDED') {
    blockers.push('This invoice has already been refunded and must remain in audit history.');
  }

  if (sale.syncStatus === 'SYNCED' && sale.dbConfirmedAt) {
    blockers.push('This invoice is confirmed in the production database and cannot be deleted destructively.');
  }

  if (blockers.length > 0) {
    return {
      canSoftDelete: false,
      blockers,
      recommendedWorkflow: 'CANCEL_OR_CREDIT_NOTE',
    };
  }

  return {
    canSoftDelete: true,
    blockers: [],
    recommendedWorkflow: null,
  };
}

export function evaluateQuotationDeleteGuard(
  quote: Quotation,
  context: {
    activeUser: Pick<UserProfile, 'role' | 'organizationId' | 'permissions'>;
  }
): DocumentDeleteGuardResult {
  const canDelete = hasPermission(context.activeUser as UserProfile, 'QUOTES_DELETE');
  if (!canDelete) {
    return {
      canSoftDelete: false,
      blockers: ['Your role does not have permission to delete quotations.'],
      recommendedWorkflow: 'PERMISSION_DENIED',
    };
  }

  if (
    context.activeUser?.organizationId &&
    quote.organizationId &&
    quote.organizationId !== context.activeUser.organizationId
  ) {
    return {
      canSoftDelete: false,
      blockers: ['Cross-organization deletion is strictly blocked.'],
      recommendedWorkflow: 'PERMISSION_DENIED',
    };
  }

  return {
    canSoftDelete: true,
    blockers: [],
    recommendedWorkflow: null,
  };
}
