/**
 * Whalecy — Professional A4 GST Invoice Document Template
 * Visually matched to the clean white-canvas, deep-emerald (#0F3D36), emerald-mint (#1CA88A),
 * and pale-mint (#CFF5EA) Whalecy reference layout, adapted for authentic Indian GST invoicing.
 *
 * Strictly binds to persisted database records without hardcoded taxes or fabricated bank details:
 * - Organization header logo via org.logoUrl (with fallback)
 * - Footer Whalecy platform logo via DEFAULT_BRAND_LOGO_PATH (/branding/logo.png)
 * - 3-column Billing metadata (BILLED TO / BILLED FROM / Date + INVOICE NO.)
 * - 4-column rounded table header (DESCRIPTION | PRICE | QUANTITY | TOTAL)
 * - Real GST breakup (CGST / SGST / IGST), Discount, Rounding Adjustment, Paid & Balance Due
 * - Real saved primary BankAccount (when configured) or recorded payment allocations
 * - Multi-page A4 sheet pagination with automatic Page X of Y numbering
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BankAccount, Organization, Sale } from '../../types';
import { INITIAL_ORGANIZATION } from '../../lib/initialData';
import { offlineStore } from '../../lib/offlineStore';
import { BRAND_HEADING, BRAND_NAME, DEFAULT_BRAND_LOGO_PATH, getActiveBrandLogoUrl } from '../../lib/branding';
import { formatINR } from '../../lib/formatters';
import { roundToPaise } from '../../lib/taxCalculations';
import {
  exportInvoicePagesToPdf,
  exportInvoicePagesToPng,
  paginateInvoiceItems,
  preloadImageAsDataUrl,
  sanitizeInvoiceFilename,
} from '../../lib/invoiceExport';
import { ArrowLeft, Download, Image as ImageIcon, Loader2, Printer } from 'lucide-react';
import { Button } from '../common/Button';
import { BrandLogo } from '../common/BrandLogo';
import { resolveOrganizationForDocument } from '../../lib/documentSnapshot';
import { InvoicePersistenceBadge } from './InvoicePersistenceBadge';

export interface InvoiceA4TemplateProps {
  sale: Sale;
  organization?: Partial<Organization> | null;
  primaryBankAccount?: BankAccount | null;
  onBack?: () => void;
  showToolbar?: boolean;
  onExportComplete?: (format: 'PDF' | 'PNG', filename: string) => void;
  onExportError?: (message: string) => void;
}

const TEAL = '#0F3D36';
const LIME = '#1CA88A';
const TABLE_HEADER_BLUE = '#CFF5EA';
const MUTED_TEXT = '#3E564F';
const BODY_TEXT = '#0B1D17';
const BORDER_SUBTLE = '#DCEAE4';

function formatInvoiceDisplayDate(raw?: string): string {
  if (!raw) return '—';
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return raw;
  return new Intl.DateTimeFormat('en-US', {
    month: 'long',
    day: '2-digit',
    year: 'numeric',
  }).format(parsed);
}

/**
 * Resolves the customer organization's primary active bank account if saved in store.
 * Returns null if no real bank account exists (never fabricates fake bank details).
 */
export function resolvePrimaryBankAccount(
  accounts: BankAccount[],
  orgId?: string
): BankAccount | null {
  const active = accounts.filter(
    (b) => (!orgId || b.organizationId === orgId) && b.isActive !== false && b.status !== 'INACTIVE' && b.status !== 'FROZEN'
  );
  if (active.length === 0) return null;
  return active.find((b) => b.isPrimary) || active.find((b) => b.accountType !== 'CASH') || active[0];
}

export const InvoiceA4Template: React.FC<InvoiceA4TemplateProps> = ({
  sale,
  organization,
  primaryBankAccount,
  onBack,
  showToolbar = true,
  onExportComplete,
  onExportError,
}) => {
  const pagesContainerRef = useRef<HTMLDivElement>(null);
  const [exportingFormat, setExportingFormat] = useState<'PDF' | 'PNG' | null>(null);

  const activeOrg = useMemo(() => {
    const storeOrg = offlineStore.getOrganization() || INITIAL_ORGANIZATION;
    const baseOrg = organization ? { ...storeOrg, ...organization } : storeOrg;
    return resolveOrganizationForDocument(sale.documentSnapshot, baseOrg);
  }, [organization, sale.documentSnapshot]);

  const activeBranch = useMemo(() => {
    const branches = offlineStore.getBranches();
    return branches.find((b) => b.id === sale.branchId) || offlineStore.getActiveBranch();
  }, [sale.branchId]);

  const matchedCustomer = useMemo(() => {
    if (!sale.customerId) return null;
    return offlineStore.getCustomers().find((c) => c.id === sale.customerId) || null;
  }, [sale.customerId]);

  const resolvedBankAccount = useMemo(() => {
    if (primaryBankAccount !== undefined) return primaryBankAccount;
    return resolvePrimaryBankAccount(offlineStore.getBankAccounts(sale.organizationId), sale.organizationId);
  }, [primaryBankAccount, sale.organizationId]);

  const rawOrgLogoUrl = getActiveBrandLogoUrl(activeOrg);
  const hasCustomOrgLogo = Boolean(activeOrg.logoUrl && rawOrgLogoUrl !== DEFAULT_BRAND_LOGO_PATH);

  const [orgLogoSrc, setOrgLogoSrc] = useState<string>(rawOrgLogoUrl);
  const [platformLogoSrc, setPlatformLogoSrc] = useState<string>(DEFAULT_BRAND_LOGO_PATH);

  useEffect(() => {
    let cancelled = false;
    preloadImageAsDataUrl(rawOrgLogoUrl, DEFAULT_BRAND_LOGO_PATH).then((resolved) => {
      if (!cancelled && resolved) setOrgLogoSrc(resolved);
    });
    preloadImageAsDataUrl(DEFAULT_BRAND_LOGO_PATH).then((resolved) => {
      if (!cancelled && resolved) setPlatformLogoSrc(resolved);
    });
    return () => {
      cancelled = true;
    };
  }, [rawOrgLogoUrl]);

  const orgDisplayName = activeOrg.tradeName || activeOrg.name || `${BRAND_NAME} Store`;
  const orgAddressLines = [
    activeBranch?.address || activeOrg.address,
    [activeBranch?.city || activeOrg.city, activeBranch?.state || activeOrg.state, activeOrg.pincode]
      .filter(Boolean)
      .join(', '),
  ].filter(Boolean);
  const orgPhone = activeBranch?.phone || activeOrg.phone || '';
  const orgEmail = activeOrg.email || '';

  const customerName = sale.customerName || matchedCustomer?.name || 'Walk-in Retail Customer';
  const customerCompany = sale.companyName || matchedCustomer?.companyName || '';
  const customerAddress =
    sale.billingAddress ||
    [matchedCustomer?.address, matchedCustomer?.city, matchedCustomer?.state].filter(Boolean).join(', ');
  const customerGstin = sale.customerGstin || matchedCustomer?.gstin || '';
  const customerPhone = sale.customerPhone || matchedCustomer?.phone || '';
  const customerEmail = sale.customerEmail || matchedCustomer?.email || '';

  const amountPaid = useMemo(
    () =>
      roundToPaise(
        (sale.payments || [])
          .filter((p) => p.method !== 'CREDIT')
          .reduce((sum, p) => sum + Number(p.amount || 0), 0)
      ),
    [sale.payments]
  );
  const grandTotal = roundToPaise(Number(sale.grandTotal || 0));
  const balanceDue = roundToPaise(Math.max(0, grandTotal - amountPaid));
  const cgst = roundToPaise(Number(sale.cgstTotal || 0));
  const sgst = roundToPaise(Number(sale.sgstTotal || 0));
  const igst = roundToPaise(Number(sale.igstTotal || 0));
  const totalTax = roundToPaise(cgst + sgst + igst);
  const discountTotal = roundToPaise(Number(sale.discountTotal || 0));
  const roundOff = roundToPaise(Number(sale.roundOff || 0));
  const subtotal = roundToPaise(Number(sale.subtotal || 0));

  const pages = useMemo(() => paginateInvoiceItems(sale.items || []), [sale.items]);

  const getPageElements = (): HTMLElement[] => {
    if (!pagesContainerRef.current) return [];
    return Array.from(pagesContainerRef.current.querySelectorAll<HTMLElement>('[data-invoice-page="true"]'));
  };

  const handleDownloadPdf = async () => {
    const filename = sanitizeInvoiceFilename(sale.invoiceNumber, 'pdf');
    setExportingFormat('PDF');
    try {
      await exportInvoicePagesToPdf(getPageElements(), filename);
      onExportComplete?.('PDF', filename);
    } catch (err: any) {
      onExportError?.(err?.message || 'Unable to generate PDF invoice.');
    } finally {
      setExportingFormat(null);
    }
  };

  const handleDownloadPng = async () => {
    const filename = sanitizeInvoiceFilename(sale.invoiceNumber, 'png');
    setExportingFormat('PNG');
    try {
      await exportInvoicePagesToPng(getPageElements(), filename);
      onExportComplete?.('PNG', filename);
    } catch (err: any) {
      onExportError?.(err?.message || 'Unable to generate PNG invoice image.');
    } finally {
      setExportingFormat(null);
    }
  };

  const handlePrint = () => {
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.print();
    }
  };

  const paymentMethodsSummary = (sale.payments || [])
    .filter((p) => p.amount > 0)
    .map((p) => (p.utrOrRef ? `${p.method} (${p.utrOrRef})` : p.method))
    .join(', ');

  return (
    <div
      className="space-y-4"
      data-sale-id={sale.id}
      data-invoice-number={sale.invoiceNumber}
    >
      {showToolbar && (
        <div className="no-print flex flex-wrap items-center justify-between gap-3 bg-white p-3 rounded-xl border border-[#CBDAD4] shadow-2xs">
          <div className="flex items-center gap-2">
            {onBack && (
              <Button
                variant="icon"
                size="icon-sm"
                onClick={onBack}
                className="border border-[#CBDAD4]"
                title="Back"
                aria-label="Back"
              >
                <ArrowLeft className="w-4 h-4" />
              </Button>
            )}
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-bold text-[#0B1D17]">
                  Tax Invoice — {sale.invoiceNumber}
                </span>
                <InvoicePersistenceBadge sale={sale} variant="detail" showGlBadge={true} />
              </div>
              <span className="text-[11px] text-[#3E564F] block tabular-nums mt-0.5">
                A4 Portrait ({pages.length} {pages.length === 1 ? 'Page' : 'Pages'}) · Receipt {sale.receiptNumber}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={handleDownloadPng}
              disabled={exportingFormat !== null}
              leftIcon={
                exportingFormat === 'PNG' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ImageIcon className="w-3.5 h-3.5" />
                )
              }
            >
              {exportingFormat === 'PNG' ? 'Exporting PNG...' : 'Download PNG'}
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={handleDownloadPdf}
              disabled={exportingFormat !== null}
              leftIcon={
                exportingFormat === 'PDF' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )
              }
            >
              {exportingFormat === 'PDF' ? 'Generating PDF...' : 'Download PDF'}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={handlePrint}
              leftIcon={<Printer className="w-3.5 h-3.5" />}
            >
              Print Invoice
            </Button>
          </div>
        </div>
      )}

      {/* Multi-Page A4 Sheets */}
      <div
        ref={pagesContainerRef}
        id="printable-invoice-a4"
        className="space-y-6 print:space-y-0"
      >
        {pages.map((page) => (
          <div
            key={`invoice-page-${page.pageNumber}`}
            data-invoice-page="true"
            data-page-number={page.pageNumber}
            style={{
              width: '794px',
              minHeight: '1123px',
              maxWidth: '100%',
              backgroundColor: '#FFFFFF',
              color: BODY_TEXT,
              fontFamily: "'Poppins', 'Inter', Arial, sans-serif",
              padding: '50px 56px 46px 56px',
              boxSizing: 'border-box',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              margin: '0 auto',
              border: '1px solid #CBDAD4',
              boxShadow: '0 4px 14px rgba(11, 29, 23, 0.08)',
              pageBreakAfter: page.pageNumber < page.totalPages ? 'always' : 'auto',
            }}
            className="print:border-none print:shadow-none print:w-full"
          >
            {/* UPPER SECTION: Header + Billing Grid + Line Items */}
            <div>
              {/* 1. Header Bar */}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  justifyContent: 'space-between',
                  gap: '24px',
                  marginBottom: page.isContinuation ? '22px' : '38px',
                }}
              >
                {/* Upper-Left: Customer Organization Logo */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', maxWidth: '340px' }}>
                  <BrandLogo
                    src={orgLogoSrc}
                    alt={`${orgDisplayName} Logo`}
                    style={{
                      height: page.isContinuation ? '36px' : '50px',
                      maxWidth: '185px',
                      width: page.isContinuation ? '36px' : '50px',
                      objectFit: 'contain',
                      display: 'block',
                    }}
                  />
                  {!hasCustomOrgLogo && (
                    <div style={{ lineHeight: 1.2 }}>
                      <div
                        style={{
                          fontSize: page.isContinuation ? '13px' : '15px',
                          fontWeight: 800,
                          color: TEAL,
                          letterSpacing: '-0.01em',
                          textTransform: 'uppercase',
                        }}
                      >
                        {orgDisplayName}
                      </div>
                      {activeOrg.gstin && (
                        <div style={{ fontSize: '10px', color: MUTED_TEXT, fontFamily: 'monospace' }}>
                          GSTIN: {activeOrg.gstin}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Upper-Right: Bold Dark Teal "Invoice" Heading with Lime Green Dot */}
                <div style={{ textAlign: 'right' }}>
                  <div
                    style={{
                      fontSize: page.isContinuation ? '28px' : '44px',
                      fontWeight: 800,
                      lineHeight: 1,
                      letterSpacing: '-0.03em',
                      color: TEAL,
                      display: 'inline-block',
                    }}
                  >
                    <span>Invo</span>
                    <span style={{ position: 'relative', display: 'inline-block' }}>
                      i
                      <span
                        aria-hidden="true"
                        style={{
                          position: 'absolute',
                          top: '0.07em',
                          left: '50%',
                          transform: 'translateX(-50%)',
                          width: '0.25em',
                          height: '0.25em',
                          borderRadius: '9999px',
                          backgroundColor: LIME,
                        }}
                      />
                    </span>
                    <span>ce</span>
                  </div>
                  {page.isContinuation && (
                    <div
                      style={{
                        marginTop: '6px',
                        fontSize: '11px',
                        fontWeight: 700,
                        color: TEAL,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      INVOICE NO. {sale.invoiceNumber} · Continued
                    </div>
                  )}
                </div>
              </div>

              {/* 2. Three-Column Billing Details (Full block on Page 1) */}
              {!page.isContinuation && (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1.15fr 1.15fr 0.95fr',
                    gap: '24px',
                    marginBottom: '34px',
                    alignItems: 'start',
                  }}
                >
                  {/* Column 1: BILLED TO */}
                  <div>
                    <div
                      style={{
                        fontSize: '12px',
                        fontWeight: 800,
                        color: TEAL,
                        letterSpacing: '0.03em',
                        marginBottom: '8px',
                        textTransform: 'uppercase',
                      }}
                    >
                      BILLED TO:
                    </div>
                    <div style={{ fontSize: '13px', fontWeight: 600, color: BODY_TEXT, lineHeight: 1.45 }}>
                      {customerName}
                    </div>
                    {customerCompany && customerCompany !== customerName && (
                      <div style={{ fontSize: '12px', fontWeight: 500, color: MUTED_TEXT, lineHeight: 1.45 }}>
                        {customerCompany}
                      </div>
                    )}
                    {customerAddress && (
                      <div style={{ fontSize: '12px', color: MUTED_TEXT, lineHeight: 1.5 }}>
                        {customerAddress}
                      </div>
                    )}
                    {customerGstin && (
                      <div style={{ fontSize: '11.5px', color: MUTED_TEXT, lineHeight: 1.5, marginTop: '2px' }}>
                        GSTIN: {customerGstin}
                      </div>
                    )}
                    {customerPhone && (
                      <div style={{ fontSize: '11.5px', color: MUTED_TEXT, lineHeight: 1.45 }}>
                        {customerPhone}
                      </div>
                    )}
                    {customerEmail && (
                      <div style={{ fontSize: '11.5px', color: MUTED_TEXT, lineHeight: 1.45 }}>
                        {customerEmail}
                      </div>
                    )}
                  </div>

                  {/* Column 2: BILLED FROM */}
                  <div>
                    <div
                      style={{
                        fontSize: '12px',
                        fontWeight: 800,
                        color: TEAL,
                        letterSpacing: '0.03em',
                        marginBottom: '8px',
                        textTransform: 'uppercase',
                      }}
                    >
                      BILLED FROM:
                    </div>
                    <div style={{ fontSize: '13px', fontWeight: 600, color: BODY_TEXT, lineHeight: 1.45 }}>
                      {orgDisplayName}
                    </div>
                    {orgAddressLines.map((line, i) => (
                      <div key={i} style={{ fontSize: '12px', color: MUTED_TEXT, lineHeight: 1.5 }}>
                        {line}
                      </div>
                    ))}
                    {activeOrg.gstin && (
                      <div style={{ fontSize: '11.5px', color: MUTED_TEXT, lineHeight: 1.5, marginTop: '2px' }}>
                        GSTIN: {activeOrg.gstin}
                      </div>
                    )}
                  </div>

                  {/* Column 3: Date & Invoice Number */}
                  <div style={{ textAlign: 'right', paddingTop: '2px' }}>
                    <div style={{ fontSize: '13px', color: BODY_TEXT, marginBottom: '6px' }}>
                      {formatInvoiceDisplayDate(sale.date || sale.createdAt)}
                    </div>
                    <div
                      style={{
                        fontSize: '13.5px',
                        fontWeight: 800,
                        color: TEAL,
                        letterSpacing: '0.01em',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      INVOICE NO. {sale.invoiceNumber}
                    </div>
                    <div
                      style={{
                        fontSize: '11px',
                        fontWeight: 600,
                        color: MUTED_TEXT,
                        marginTop: '4px',
                        textTransform: 'uppercase',
                      }}
                    >
                      Status: {sale.paymentStatus.replace('_', ' ')}
                    </div>
                  </div>
                </div>
              )}

              {/* 3. Rounded Steel-Blue 4-Column Line Items Table */}
              {page.items.length > 0 && (
                <div>
                  {/* Rounded Header Bar */}
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '2.5fr 1fr 0.85fr 1.05fr',
                      alignItems: 'center',
                      backgroundColor: TABLE_HEADER_BLUE,
                      borderRadius: '9999px',
                      padding: '10px 22px',
                      color: TEAL,
                      fontSize: '11.5px',
                      fontWeight: 800,
                      letterSpacing: '0.03em',
                      textTransform: 'uppercase',
                    }}
                  >
                    <div style={{ textAlign: 'left' }}>DESCRIPTION</div>
                    <div style={{ textAlign: 'right' }}>PRICE</div>
                    <div style={{ textAlign: 'center' }}>QUANTITY</div>
                    <div style={{ textAlign: 'right' }}>TOTAL</div>
                  </div>

                  {/* Line Rows */}
                  <div>
                    {page.items.map((item, idx) => {
                      const lineGross = roundToPaise(Number(item.unitPrice || 0) * Number(item.quantity || 0));
                      const isService = item.product?.itemType === 'SERVICE';
                      const codeText = isService
                        ? item.product?.sacCode || item.product?.hsn
                          ? `SAC: ${item.product?.sacCode || item.product?.hsn}`
                          : ''
                        : item.product?.hsn
                        ? `HSN: ${item.product.hsn}`
                        : '';
                      const skuText = item.product?.sku ? `SKU: ${item.product.sku}` : '';
                      const taxRate = Number(item.product?.gstRate || 0);
                      const metaParts = [
                        skuText,
                        codeText,
                        taxRate > 0 ? `GST ${taxRate}%` : '',
                        item.discountAmount > 0 ? `Disc -${formatINR(item.discountAmount)}` : '',
                      ].filter(Boolean);

                      return (
                        <div
                          key={`${item.product?.id || 'row'}-${page.pageNumber}-${idx}`}
                          style={{
                            display: 'grid',
                            gridTemplateColumns: '2.5fr 1fr 0.85fr 1.05fr',
                            alignItems: 'start',
                            padding: '13px 22px',
                            borderBottom: `1px solid ${BORDER_SUBTLE}`,
                            fontSize: '12.5px',
                            color: BODY_TEXT,
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          <div style={{ paddingRight: '12px' }}>
                            <div style={{ fontWeight: 600, color: BODY_TEXT, lineHeight: 1.35 }}>
                              {item.product?.name || 'Item'}
                            </div>
                            {metaParts.length > 0 && (
                              <div style={{ fontSize: '10.5px', color: MUTED_TEXT, marginTop: '2px', lineHeight: 1.35 }}>
                                {metaParts.join(' · ')}
                              </div>
                            )}
                          </div>
                          <div style={{ textAlign: 'right', paddingTop: '1px' }}>
                            {formatINR(item.unitPrice)}
                          </div>
                          <div style={{ textAlign: 'center', paddingTop: '1px' }}>
                            <span>{item.quantity}</span>
                            {item.product?.unit && (
                              <span style={{ fontSize: '10.5px', color: MUTED_TEXT, marginLeft: '3px' }}>
                                {item.product.unit.toLowerCase()}
                              </span>
                            )}
                          </div>
                          <div style={{ textAlign: 'right', fontWeight: 600, paddingTop: '1px' }}>
                            {formatINR(lineGross)}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* LOWER SECTION: Totals + Thank You + Payment Info + Official Whalecy Footer */}
            <div>
              {page.showTotalsAndFooter ? (
                <div>
                  {/* 4. Financial Totals Block (Right-aligned like reference) */}
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'flex-end',
                      marginTop: '22px',
                      marginBottom: '26px',
                      paddingRight: '22px',
                      paddingLeft: '22px',
                    }}
                  >
                    <div
                      style={{
                        width: '100%',
                        fontSize: '13px',
                        fontVariantNumeric: 'tabular-nums',
                        color: BODY_TEXT,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', padding: '5px 0' }}>
                        <span style={{ fontWeight: 700, color: TEAL }}>Subtotal</span>
                        <span style={{ fontWeight: 600 }}>{formatINR(subtotal)}</span>
                      </div>

                      {discountTotal > 0 && (
                        <>
                          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0', color: MUTED_TEXT }}>
                            <span>Discount</span>
                            <span>-{formatINR(discountTotal)}</span>
                          </div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0', color: MUTED_TEXT }}>
                            <span>Taxable Value</span>
                            <span>{formatINR(sale.taxableTotal ?? roundToPaise(subtotal - discountTotal))}</span>
                          </div>
                        </>
                      )}

                      {cgst > 0 && (
                        <div style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0', color: MUTED_TEXT }}>
                          <span>CGST</span>
                          <span>{formatINR(cgst)}</span>
                        </div>
                      )}
                      {sgst > 0 && (
                        <div style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0', color: MUTED_TEXT }}>
                          <span>SGST</span>
                          <span>{formatINR(sgst)}</span>
                        </div>
                      )}
                      {igst > 0 && (
                        <div style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0', color: MUTED_TEXT }}>
                          <span>IGST</span>
                          <span>{formatINR(igst)}</span>
                        </div>
                      )}
                      {totalTax === 0 && (
                        <div style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0', color: MUTED_TEXT }}>
                          <span>Tax (GST Exempt / 0%)</span>
                          <span>{formatINR(0)}</span>
                        </div>
                      )}

                      {roundOff !== 0 && (
                        <div style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0', color: MUTED_TEXT }}>
                          <span>Rounding Adjustment</span>
                          <span>
                            {roundOff > 0 ? `+${formatINR(roundOff)}` : formatINR(roundOff)}
                          </span>
                        </div>
                      )}

                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          padding: '9px 0 6px 0',
                          marginTop: '4px',
                          borderTop: `1px solid ${BORDER_SUBTLE}`,
                          fontSize: '15px',
                          fontWeight: 800,
                          color: TEAL,
                        }}
                      >
                        <span>Total</span>
                        <span>{formatINR(grandTotal)}</span>
                      </div>

                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          padding: '3px 0',
                          fontSize: '12px',
                          color: MUTED_TEXT,
                        }}
                      >
                        <span>Amount Paid</span>
                        <span style={{ fontWeight: 600 }}>{formatINR(amountPaid)}</span>
                      </div>

                      {balanceDue > 0 && (
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            padding: '4px 0',
                            fontSize: '12.5px',
                            fontWeight: 700,
                            color: '#B45309',
                          }}
                        >
                          <span>Balance Due</span>
                          <span>{formatINR(balanceDue)}</span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* 5. Closing Greeting & Payment Information */}
                  <div style={{ marginBottom: '22px' }}>
                    <div
                      style={{
                        fontSize: '42px',
                        fontWeight: 800,
                        lineHeight: 1.05,
                        letterSpacing: '-0.025em',
                        color: TEAL,
                        marginBottom: '18px',
                      }}
                    >
                      Thank You
                    </div>

                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '1.2fr 1fr',
                        gap: '24px',
                        alignItems: 'start',
                      }}
                    >
                      {/* Left: PAYMENT INFORMATION */}
                      <div>
                        <div
                          style={{
                            fontSize: '11.5px',
                            fontWeight: 800,
                            color: TEAL,
                            letterSpacing: '0.03em',
                            textTransform: 'uppercase',
                            marginBottom: '8px',
                          }}
                        >
                          PAYMENT INFORMATION
                        </div>
                        {resolvedBankAccount ? (
                          <div style={{ fontSize: '11.5px', color: MUTED_TEXT, lineHeight: 1.6 }}>
                            <div>Bank: {resolvedBankAccount.bankName}</div>
                            <div>
                              Account Name: {resolvedBankAccount.accountHolderName || resolvedBankAccount.accountName}
                            </div>
                            <div style={{ fontVariantNumeric: 'tabular-nums' }}>
                              Account Number: {resolvedBankAccount.accountNumber}
                            </div>
                            {resolvedBankAccount.ifscCode && (
                              <div style={{ fontVariantNumeric: 'tabular-nums' }}>
                                IFSC: {resolvedBankAccount.ifscCode}
                              </div>
                            )}
                            {paymentMethodsSummary && (
                              <div style={{ marginTop: '2px', color: BODY_TEXT }}>
                                Paid via: {paymentMethodsSummary}
                              </div>
                            )}
                          </div>
                        ) : (
                          <div style={{ fontSize: '11.5px', color: MUTED_TEXT, lineHeight: 1.6 }}>
                            <div>
                              Payment Mode: {paymentMethodsSummary || (balanceDue > 0 ? 'Credit / On Account' : 'Counter Settlement')}
                            </div>
                            <div>Receipt Ref: {sale.receiptNumber}</div>
                            {sale.dueDate && <div>Due Date: {formatInvoiceDisplayDate(sale.dueDate)}</div>}
                          </div>
                        )}
                      </div>

                      {/* Right: Seller Contact Summary */}
                      <div style={{ textAlign: 'right' }}>
                        <div
                          style={{
                            fontSize: '11.5px',
                            fontWeight: 800,
                            color: TEAL,
                            letterSpacing: '0.03em',
                            textTransform: 'uppercase',
                            marginBottom: '8px',
                          }}
                        >
                          {orgDisplayName}
                        </div>
                        {orgPhone && (
                          <div style={{ fontSize: '11.5px', color: MUTED_TEXT, lineHeight: 1.6, fontVariantNumeric: 'tabular-nums' }}>
                            {orgPhone}
                          </div>
                        )}
                        {orgEmail && (
                          <div style={{ fontSize: '11.5px', color: MUTED_TEXT, lineHeight: 1.6 }}>
                            {orgEmail}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div
                  style={{
                    textAlign: 'right',
                    fontSize: '11px',
                    color: MUTED_TEXT,
                    padding: '12px 22px',
                    fontStyle: 'italic',
                  }}
                >
                  Continued on next page...
                </div>
              )}

              {/* 6. Divider + Official Whalecy Platform Footer */}
              <div
                style={{
                  borderTop: `1px solid ${TEAL}`,
                  paddingTop: '14px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <div
                  style={{
                    fontSize: '11.5px',
                    fontWeight: 800,
                    color: TEAL,
                    letterSpacing: '0.04em',
                    textTransform: 'uppercase',
                  }}
                >
                  POWERED BY
                </div>

                <div
                  style={{
                    fontSize: '10.5px',
                    color: '#64748B',
                    fontVariantNumeric: 'tabular-nums',
                    fontWeight: 500,
                  }}
                >
                  Page {page.pageNumber} of {page.totalPages}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <BrandLogo
                    src={platformLogoSrc}
                    alt={`${BRAND_NAME} Platform Logo`}
                    style={{
                      height: '22px',
                      width: '22px',
                      objectFit: 'contain',
                      display: 'block',
                    }}
                  />
                  <span
                    style={{
                      fontSize: '12px',
                      fontWeight: 800,
                      color: TEAL,
                      letterSpacing: '0.04em',
                      textTransform: 'uppercase',
                    }}
                  >
                    {BRAND_HEADING}
                  </span>
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
