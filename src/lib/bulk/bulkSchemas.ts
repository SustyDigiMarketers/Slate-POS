/**
 * SLATE POS — Canonical Bulk Import / Export Schema Registry
 * Defines column schemas, aliases, required fields, GST constraints, and sample templates
 * across Products, Services, Customers, Suppliers, Chart of Accounts, Bank Accounts, Opening Balances, and Pricing/Tax masters.
 * Explicitly excludes raw bulk overwrites of posted double-entry journals and payments.
 */

import type { BulkImportEntityType } from '../../types';

export const ALLOWED_GST_SLABS = [0, 5, 12, 18, 28] as const;
export const ALLOWED_BARCODE_TYPES = ['EAN13', 'EAN8', 'UPCA', 'UPCE', 'CODE128', 'CODE39', 'QR', 'INTERNAL'] as const;
export const ALLOWED_PRODUCT_UNITS = ['PCS', 'KG', 'LTR', 'BOX', 'PACK', 'BAG', 'BOTTLE', 'SET'] as const;
export const ALLOWED_SERVICE_UNITS = ['SERVICE', 'HOUR', 'DAY', 'VISIT', 'SESSION', 'PROJECT', 'MONTH', 'YEAR'] as const;

/**
 * Audit safety rule: posted transactional financial records MUST go through atomic journal/refund/receipt workflows,
 * never generic raw master bulk upserts.
 */
export const NON_BULK_POSTED_LEDGER_EXCLUSIONS = [
  'JOURNAL_ENTRIES',
  'GENERAL_LEDGER',
  'SALES_INVOICES',
  'CUSTOMER_RECEIPTS',
  'SUPPLIER_PAYMENTS',
  'BANK_TRANSACTIONS',
] as const;

export interface BulkFieldDefinition {
  key: string;
  header: string;
  required?: boolean;
  isTextCode?: boolean; // Preserve leading zeros as plain string
  aliases: string[];
}

export interface BulkSchemaDefinition {
  entityType: BulkImportEntityType;
  label: string;
  description: string;
  requiresApproval: boolean;
  fields: BulkFieldDefinition[];
  sampleRow: Record<string, string | number | boolean>;
}

/**
 * Combined Catalogue: Worksheet 1 "Products" schema (all physical product fields)
 */
export const PRODUCT_CATALOG_FIELDS: BulkFieldDefinition[] = [
  { key: 'itemType', header: 'Item Type', aliases: ['item_type', 'type', 'kind'] },
  { key: 'id', header: 'ID', isTextCode: true, aliases: ['product_id', 'item_id'] },
  { key: 'sku', header: 'SKU', required: true, isTextCode: true, aliases: ['sku_code', 'item_code', 'product_code', 'code'] },
  { key: 'barcode', header: 'Barcode', isTextCode: true, aliases: ['ean', 'upc', 'barcode_value', 'gtin'] },
  { key: 'barcodeType', header: 'Barcode Type', aliases: ['barcode_type', 'barcode_format'] },
  { key: 'name', header: 'Name', required: true, aliases: ['product_name', 'item_name', 'title'] },
  { key: 'description', header: 'Description', aliases: ['desc', 'notes', 'pack_size'] },
  { key: 'brand', header: 'Brand', aliases: ['manufacturer', 'make'] },
  { key: 'categoryName', header: 'Category', aliases: ['category', 'category_name', 'group'] },
  { key: 'hsn', header: 'HSN Code', required: true, isTextCode: true, aliases: ['hsn', 'hsn_code', 'hsn_sac'] },
  { key: 'unit', header: 'Unit', aliases: ['uom', 'unit_of_measure'] },
  { key: 'costPrice', header: 'Cost Price', aliases: ['cost_price', 'purchase_price', 'cost'] },
  { key: 'sellingPrice', header: 'Selling Price', required: true, aliases: ['selling_price', 'mrp', 'price', 'rate'] },
  { key: 'gstRate', header: 'GST Rate (%)', aliases: ['gst_rate', 'gst', 'tax_rate', 'tax'] },
  { key: 'currentStock', header: 'Opening / Current Stock', aliases: ['current_stock', 'opening_stock', 'stock', 'qty', 'quantity'] },
  { key: 'minStockAlert', header: 'Min Stock Alert', aliases: ['min_stock_alert', 'min_stock', 'min_stock_threshold'] },
  { key: 'reorderLevel', header: 'Reorder Level', aliases: ['reorder_level', 'reorder_qty'] },
  { key: 'trackInventory', header: 'Track Inventory', aliases: ['track_inventory', 'inventory_tracked'] },
  { key: 'status', header: 'Status', aliases: ['is_active', 'active', 'state'] },
  { key: 'branchAvailability', header: 'Branch Availability', aliases: ['branch_availability', 'branches'] },
  { key: 'updatedAt', header: 'Updated At', aliases: ['updated_at', 'last_updated'] },
];

/**
 * Combined Catalogue: Worksheet 2 "Services" schema (strictly excludes physical stock / barcode / HSN / cost fields)
 */
export const SERVICE_CATALOG_FIELDS: BulkFieldDefinition[] = [
  { key: 'itemType', header: 'Item Type', aliases: ['item_type', 'type', 'kind'] },
  { key: 'id', header: 'ID', isTextCode: true, aliases: ['service_id', 'item_id'] },
  { key: 'sku', header: 'Service Code / SKU', required: true, isTextCode: true, aliases: ['sku', 'service_code', 'code', 'sku_code'] },
  { key: 'name', header: 'Service Name', required: true, aliases: ['name', 'service_name', 'title'] },
  { key: 'description', header: 'Description', aliases: ['desc', 'notes', 'scope'] },
  { key: 'categoryName', header: 'Category', aliases: ['category', 'category_name'] },
  { key: 'sacCode', header: 'SAC Code', isTextCode: true, aliases: ['sac', 'sac_code', 'hsn_sac'] },
  { key: 'unit', header: 'Billing Unit / Basis', aliases: ['unit', 'billing_unit', 'basis'] },
  { key: 'sellingPrice', header: 'Service Rate (₹)', required: true, aliases: ['selling_price', 'service_rate', 'rate', 'price', 'fee'] },
  { key: 'gstRate', header: 'GST Rate (%)', aliases: ['gst_rate', 'gst', 'tax_rate'] },
  { key: 'status', header: 'Status', aliases: ['is_active', 'active'] },
];

export const PRODUCT_SAMPLE_ROW: Record<string, string | number | boolean> = {
  'Item Type': 'PRODUCT',
  ID: '',
  SKU: 'COF-00500',
  Barcode: '0890123456789',
  'Barcode Type': 'EAN13',
  Name: 'Filter Coffee Roast 500g',
  Description: 'Medium dark roast filter coffee pack',
  Brand: 'Deccan Brews',
  Category: 'Beverages',
  'HSN Code': '0901',
  Unit: 'PACK',
  'Cost Price': 210,
  'Selling Price': 340,
  'GST Rate (%)': 5,
  'Opening / Current Stock': 24,
  'Min Stock Alert': 5,
  'Reorder Level': 10,
  'Track Inventory': 'TRUE',
  Status: 'ACTIVE',
  'Branch Availability': '',
  'Updated At': '',
};

export const SERVICE_SAMPLE_ROW: Record<string, string | number | boolean> = {
  'Item Type': 'SERVICE',
  ID: '',
  'Service Code / SKU': 'SRV-0010',
  'Service Name': 'Annual POS Maintenance Visit',
  Description: 'On-site printer & terminal preventative calibration',
  Category: 'Services & Consulting',
  'SAC Code': '998719',
  'Billing Unit / Basis': 'VISIT',
  'Service Rate (₹)': 1200,
  'GST Rate (%)': 18,
  Status: 'ACTIVE',
};

export const BULK_ENTITY_SCHEMAS: Record<BulkImportEntityType, BulkSchemaDefinition> = {
  CUSTOMERS: {
    entityType: 'CUSTOMERS',
    label: 'Customers',
    description: 'Bulk import or update customer accounts with phone, GSTIN & credit limits.',
    requiresApproval: false,
    fields: [
      { key: 'id', header: 'ID', isTextCode: true, aliases: ['customer_id'] },
      { key: 'name', header: 'name', required: true, aliases: ['customer_name', 'full_name'] },
      { key: 'companyName', header: 'companyName', aliases: ['company_name', 'company', 'business_name'] },
      { key: 'phone', header: 'phone', required: true, isTextCode: true, aliases: ['mobile', 'phone_number', 'contact'] },
      { key: 'email', header: 'email', aliases: ['email_address'] },
      { key: 'gstin', header: 'gstin', isTextCode: true, aliases: ['gst_no', 'gstin_number'] },
      { key: 'city', header: 'city', aliases: ['town'] },
      { key: 'state', header: 'state', aliases: ['province'] },
      { key: 'creditLimit', header: 'creditLimit', aliases: ['credit_limit'] },
    ],
    sampleRow: {
      name: 'Kiran Traders',
      companyName: 'Kiran Retail LLP',
      phone: '9845011223',
      email: 'accounts@kirantraders.in',
      gstin: '29AABCK1234M1Z5',
      city: 'Bengaluru',
      state: 'Karnataka',
      creditLimit: 50000,
    },
  },
  SUPPLIERS: {
    entityType: 'SUPPLIERS',
    label: 'Suppliers',
    description: 'Bulk import or update vendor / sundry creditor ledgers.',
    requiresApproval: false,
    fields: [
      { key: 'id', header: 'ID', isTextCode: true, aliases: ['supplier_id'] },
      { key: 'name', header: 'name', required: true, aliases: ['supplier_name', 'vendor_name'] },
      { key: 'contactPerson', header: 'contactPerson', aliases: ['contact_person', 'contact'] },
      { key: 'phone', header: 'phone', isTextCode: true, aliases: ['mobile', 'phone_number'] },
      { key: 'email', header: 'email', aliases: ['email_address'] },
      { key: 'gstin', header: 'gstin', isTextCode: true, aliases: ['gst_no'] },
      { key: 'city', header: 'city', aliases: ['town'] },
      { key: 'state', header: 'state', aliases: ['province'] },
      { key: 'openingBalance', header: 'openingBalance', aliases: ['opening_balance'] },
    ],
    sampleRow: {
      name: 'Deccan Wholesale Pvt Ltd',
      contactPerson: 'Suresh Menon',
      phone: '9845099887',
      email: 'billing@deccanwholesale.in',
      gstin: '29AABCD5678N1Z2',
      city: 'Bengaluru',
      state: 'Karnataka',
      openingBalance: 0,
    },
  },
  PRODUCTS: {
    entityType: 'PRODUCTS',
    label: 'Products & Services',
    description: 'Combined Products (physical inventory + barcode + HSN) and Services (SAC + billing unit) bulk master.',
    requiresApproval: false,
    fields: PRODUCT_CATALOG_FIELDS,
    sampleRow: {
      sku: 'ELEC-LED-18W',
      name: 'LED Panel Light 18W Cool White',
      hsn: '9405',
      categoryName: 'Lighting',
      unit: 'PCS',
      costPrice: 310,
      sellingPrice: 450,
      gstRate: 18,
      currentStock: 40,
    },
  },
  BANK_ACCOUNTS: {
    entityType: 'BANK_ACCOUNTS',
    label: 'Bank Accounts',
    description: 'Import organization bank & cash drawer master accounts (IFSC, masked/account code, opening balance).',
    requiresApproval: true,
    fields: [
      { key: 'id', header: 'ID', isTextCode: true, aliases: ['bank_account_id'] },
      { key: 'accountName', header: 'accountName', required: true, aliases: ['account_name', 'name'] },
      { key: 'accountHolderName', header: 'accountHolderName', aliases: ['account_holder_name', 'holder'] },
      { key: 'bankName', header: 'bankName', required: true, aliases: ['bank_name', 'bank'] },
      { key: 'accountNumber', header: 'accountNumber', required: true, isTextCode: true, aliases: ['account_number', 'acc_no'] },
      { key: 'ifscCode', header: 'ifscCode', isTextCode: true, aliases: ['ifsc', 'ifsc_code'] },
      { key: 'accountType', header: 'accountType', aliases: ['account_type', 'type'] },
      { key: 'openingBalance', header: 'openingBalance', aliases: ['opening_balance', 'balance'] },
      { key: 'isPrimary', header: 'isPrimary', aliases: ['is_primary', 'default'] },
    ],
    sampleRow: {
      accountName: 'HDFC Main Current A/c',
      accountHolderName: 'Apex Retail Pvt Ltd',
      bankName: 'HDFC Bank',
      accountNumber: '004210008812',
      ifscCode: 'HDFC0000042',
      accountType: 'CURRENT',
      openingBalance: 125000,
      isPrimary: 'TRUE',
    },
  },
  OPENING_BALANCES: {
    entityType: 'OPENING_BALANCES',
    label: 'Opening Balances (GL Adjustment)',
    description: 'Posts a controlled Opening Balance adjustment journal entry. Never overwrites posted vouchers.',
    requiresApproval: true,
    fields: [
      { key: 'accountCode', header: 'accountCode', required: true, isTextCode: true, aliases: ['code', 'account_code'] },
      { key: 'debit', header: 'debit', aliases: ['dr', 'debit_amount'] },
      { key: 'credit', header: 'credit', aliases: ['cr', 'credit_amount'] },
    ],
    sampleRow: { accountCode: '1200', debit: 150000, credit: 0 },
  },
  ACCOUNT_CLASSIFICATIONS: {
    entityType: 'ACCOUNT_CLASSIFICATIONS',
    label: 'Account Classifications',
    description: 'Update Chart of Accounts grouping, tax flags, and descriptions.',
    requiresApproval: false,
    fields: [
      { key: 'accountCode', header: 'accountCode', required: true, isTextCode: true, aliases: ['code', 'account_code'] },
      { key: 'accountGroup', header: 'accountGroup', aliases: ['group', 'account_group'] },
      { key: 'taxApplicable', header: 'taxApplicable', aliases: ['tax_applicable'] },
      { key: 'description', header: 'description', aliases: ['desc', 'notes'] },
    ],
    sampleRow: {
      accountCode: '5600',
      accountGroup: 'Operating Expenses',
      taxApplicable: 'true',
      description: 'Updated administrative expense group',
    },
  },
  TAX_CLASSIFICATIONS: {
    entityType: 'TAX_CLASSIFICATIONS',
    label: 'Tax Classifications (HSN / SAC / GST)',
    description: 'Bulk update product HSN/SAC codes and GST rates (0/5/12/18/28%).',
    requiresApproval: true,
    fields: [
      { key: 'sku', header: 'sku', required: true, isTextCode: true, aliases: ['sku_code', 'code'] },
      { key: 'hsn', header: 'hsn', isTextCode: true, aliases: ['hsn_code', 'sac_code'] },
      { key: 'gstRate', header: 'gstRate', required: true, aliases: ['gst_rate', 'gst', 'tax_rate'] },
    ],
    sampleRow: { sku: 'ELEC-LED-18W', hsn: '9405', gstRate: 18 },
  },
  PRODUCT_PRICING: {
    entityType: 'PRODUCT_PRICING',
    label: 'Product Pricing Updates',
    description: 'Bulk update selling and cost prices by SKU with approval control.',
    requiresApproval: true,
    fields: [
      { key: 'sku', header: 'sku', required: true, isTextCode: true, aliases: ['sku_code', 'code'] },
      { key: 'costPrice', header: 'costPrice', aliases: ['cost_price', 'cost'] },
      { key: 'sellingPrice', header: 'sellingPrice', required: true, aliases: ['selling_price', 'price', 'rate'] },
    ],
    sampleRow: { sku: 'ELEC-LED-18W', costPrice: 325, sellingPrice: 475 },
  },
};
