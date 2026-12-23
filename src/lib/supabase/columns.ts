/**
 * SLATE POS — Explicit Column Projection Constants
 * Eliminates over-fetching (`SELECT *`) across Supabase client and API queries.
 * Plain string literals preserve TypeScript inference in @supabase/supabase-js `.select(...)`.
 */

export const SELECT_COLUMNS = {
  products:
    'id, organization_id, branch_id, sku, barcode, hsn, sac_code, item_type, name, description, brand, category_id, category_name, unit, cost_price, selling_price, gst_rate, current_stock, min_stock_threshold, reorder_level, barcode_type, barcode_source, track_inventory, branch_availability, image_url, is_active, deleted_at, updated_at',

  productsLegacy:
    'id, organization_id, branch_id, sku, barcode, hsn, name, category_id, category_name, unit, cost_price, selling_price, gst_rate, current_stock, min_stock_threshold, is_active, deleted_at, updated_at',

  customers:
    'id, organization_id, branch_id, name, company_name, phone, email, gstin, address, shipping_address, city, state, credit_limit, current_receivable_balance, total_orders_count, deleted_at, created_at',

  suppliers:
    'id, organization_id, name, contact_person, phone, email, gstin, address, city, state, opening_balance, current_payable_balance, category, is_active, deleted_at, created_at',

  expenses:
    'id, organization_id, branch_id, category, paid_to, date, amount, gst_paid, is_gst_input_eligible, payment_mode, receipt_ref, notes, deleted_at',

  quotations:
    'id, organization_id, branch_id, quote_number, quote_type, customer_id, customer_name, company_name, customer_email, customer_phone, customer_gstin, billing_address, shipping_address, date, valid_until, reference_number, salesperson, project_name, subject, items, subtotal, discount_total, adjustment, taxable_total, cgst_total, sgst_total, igst_total, tax_amount, round_off, grand_total, status, notes, terms_and_conditions, email_recipients, pdf_template, linked_invoice_id, linked_invoice_number, custom_fields, activities, deleted_at, created_at, updated_at',

  sales:
    'id, idempotency_key, receipt_number, invoice_number, organization_id, branch_id, cashier_id, cashier_name, terminal_code, customer_id, customer_name, customer_phone, customer_gstin, subtotal, total_discount, coupon_code, cgst, sgst, igst, total_tax, rounding_adjustment, grand_total, amount_paid, change_returned, primary_payment_method, payment_status, is_offline_created, sync_status, created_at, sale_items(id, product_id, sku, hsn, sac_code, item_type, product_name, quantity, unit_price, discount, taxable_amount, gst_rate, cgst, sgst, igst, total), payments(id, method, amount, utr_or_ref, gateway_status, timestamp)',

  salesHeaderOnly:
    'id, idempotency_key, receipt_number, invoice_number, organization_id, branch_id, cashier_id, cashier_name, terminal_code, customer_id, customer_name, customer_phone, customer_gstin, subtotal, total_discount, coupon_code, cgst, sgst, igst, total_tax, rounding_adjustment, grand_total, amount_paid, change_returned, primary_payment_method, payment_status, is_offline_created, sync_status, created_at',

  timeLogs: 'id, user_id, user_name, date, hours, project, task, notes, billable, created_at',

  coupons:
    'id, code, description, discount_type, discount_value, min_order_value, max_discount_cap, usage_limit, times_used, valid_from, valid_until, is_active, created_at',

  userProfiles:
    'id, auth_user_id, user_code, name, email, phone, role, organization_id, branch_id, avatar_url, permissions, is_active',

  stores: 'id, organization_id, code, name, city, state, address, phone, is_active, is_headquarters, max_terminals',

  organizations:
    'id, organization_code, organization_slug, is_active, name, trade_name, legal_name, gstin, pan, state, state_code, currency, fiscal_year_start, subscription_plan_id, logo_url, login_banner_url',

  organizationsLegacy:
    'id, organization_slug, is_active, name, trade_name, legal_name, gstin, pan, state, state_code, currency, fiscal_year_start, subscription_plan_id, logo_url, login_banner_url',

  organizationsMinimal:
    'id, name, trade_name, legal_name, gstin, pan, state, state_code, currency, fiscal_year_start, subscription_plan_id',

  organizationsBase:
    'id, name, legal_name, gstin, pan, state, state_code',

  bankAccounts:
    'id, organization_id, branch_id, account_name, account_holder_name, account_number, bank_name, ifsc_code, branch_name, account_type, opening_balance, current_balance, is_primary, status, notes, deleted_at, created_at, updated_at',

  bankTransactions:
    'id, organization_id, branch_id, bank_account_id, bank_account_name, transaction_number, category, payee_payer, type, amount, balance_before, balance_after, reference_number, transaction_date, description, transfer_to_account_id, transfer_from_account_id, reversal_transaction_id, reversal_reason, reversed_at, status, initiated_by, created_at',

  creditNotes:
    'id, credit_note_number, organization_id, branch_id, customer_id, customer_name, customer_gstin, invoice_id, invoice_number, subtotal, taxable_total, cgst_total, sgst_total, igst_total, total_tax, total_credit_amount, allocated_amount, remaining_amount, reason, notes, status, restock_inventory, created_by, created_by_name, approved_by, approved_by_name, approved_at, issued_by, issued_by_name, issue_date, created_at, updated_at, credit_note_items(id, product_id, product_name, quantity, unit_price, taxable_amount, tax_rate, cgst_rate, cgst_amount, sgst_rate, sgst_amount, igst_rate, igst_amount, total)',

  creditNotesHeaderOnly:
    'id, credit_note_number, organization_id, branch_id, customer_id, customer_name, customer_gstin, invoice_id, invoice_number, subtotal, taxable_total, cgst_total, sgst_total, igst_total, total_tax, total_credit_amount, allocated_amount, remaining_amount, reason, notes, status, restock_inventory, created_by, created_by_name, approved_by, approved_by_name, approved_at, issued_by, issued_by_name, issue_date, created_at, updated_at',

  purchaseOrders:
    'id, po_number, organization_id, branch_id, supplier_id, supplier_name, supplier_gstin, order_date, expected_delivery_date, subtotal, tax_total, discount_total, additional_charges, grand_total, received_total, status, notes, created_by, created_by_name, created_at, updated_at, purchase_order_items(id, product_id, product_name, ordered_quantity, received_quantity, unit_price, tax_rate, tax_amount, total)',

  purchaseOrdersHeaderOnly:
    'id, po_number, organization_id, branch_id, supplier_id, supplier_name, supplier_gstin, order_date, expected_delivery_date, subtotal, tax_total, discount_total, additional_charges, grand_total, received_total, status, notes, created_by, created_by_name, created_at, updated_at',

  goodsReceipts:
    'id, grn_number, organization_id, branch_id, purchase_order_id, po_number, supplier_id, supplier_name, received_date, received_by, received_by_name, notes, created_at, goods_receipt_items(id, product_id, product_name, quantity_received, unit_price, batch_number, expiry_date)',

  supplierBills:
    'id, bill_number, organization_id, branch_id, supplier_id, supplier_name, supplier_gstin, purchase_order_id, po_number, bill_date, due_date, subtotal, taxable_total, gst_total, discount_total, additional_charges, total_amount, paid_amount, outstanding_amount, status, notes, created_at, updated_at',

  supplierPayments:
    'id, payment_number, organization_id, branch_id, supplier_id, supplier_name, supplier_bill_id, bill_number, amount, payment_method, bank_account_id, bank_account_name, payment_date, reference_number, notes, allocated_bills, is_advance, status, reversal_reason, reversed_at, reversed_by, created_by, created_by_name, created_at',

  customerReceipts:
    'id, receipt_number, organization_id, branch_id, customer_id, customer_name, amount, allocated_amount, unallocated_advance, payment_method, bank_account_id, bank_account_name, receipt_date, reference_number, notes, allocations, status, reversal_reason, reversed_at, reversed_by, journal_entry_id, journal_number, created_by, created_by_name, created_at, updated_at',

  customFields: 'id, module, name, label, type, default_value, options',

  hardwarePrinters:
    'printer_type, store_header, address_line, gstin_line, fssai_line, phone_line, footer_greeting, auto_cut_paper, kick_cash_drawer, show_hsn_summary',

  userPreferences: 'quote_preferences, custom_preferences, drafts, fiscal_year',

  userProfileProvision:
    'id, auth_user_id, user_code, organization_id, branch_id, email, name, phone, role, avatar_url, is_active, permissions, created_at, updated_at',

  subscriptionPlans:
    'id, name, tier, tagline, billing_interval, price_inr, gst_percentage, max_branches, max_users, max_terminals, features, is_popular, is_active',

  businessSubscriptions:
    'id, organization_id, plan_id, status, billing_interval, current_period_start, current_period_end, cancel_at_period_end, canceled_at, provider_subscription_id, provider_customer_id, created_at, updated_at',

  subscriptionInvoices:
    'id, organization_id, subscription_id, amount_paid, tax_amount, currency, status, invoice_pdf_url, provider_payment_id, billing_reason, paid_at, created_at',

  syncOutboxEvents:
    'id, organization_id, branch_id, device_id, idempotency_key, event_type, entity_id, payload, status, error_message, ingested_at',

  stockMovements:
    'id, organization_id, branch_id, product_id, product_name, sku, type, quantity_change, new_balance, reference_id, notes, performed_by, timestamp',
} as const;

export const ACCT_COLUMNS = {
  chartOfAccounts:
    'id, organization_id, branch_id, code, name, account_class, account_group, parent_account_id, parent_code, normal_balance, opening_balance, current_balance, tax_applicable, gst_tag, is_system, is_active, description, created_at, updated_at',

  accountingPeriods:
    'id, organization_id, fiscal_year, name, start_date, end_date, is_locked, status, locked_by, locked_at, created_at, updated_at',

  journalEntryHeader:
    'id, organization_id, branch_id, journal_number, entry_date, reference_number, narration, status, source_type, source_id, idempotency_key, total_debit, total_credit, reversal_of_journal_id, reversed_by_journal_id, reversal_reason, created_by, created_by_name, approved_by, approved_by_name, posted_at, created_at, updated_at',

  journalEntryLine:
    'id, journal_entry_id, organization_id, account_id, account_code, account_name, description, debit, credit, party_type, party_id, party_name, tax_code, line_order',

  generalLedger:
    'id, organization_id, branch_id, journal_entry_id, journal_number, entry_date, account_id, account_code, account_name, account_class, debit, credit, running_balance, source_type, source_id, reference_number, narration, party_type, party_id, party_name, created_at',

  budgetHeader:
    'id, organization_id, branch_id, name, fiscal_year, period_type, start_date, end_date, status, version, total_planned_revenue, total_planned_expense, total_planned_capex, revisions, notes, created_by, created_by_name, approved_by, approved_by_name, approved_at, created_at, updated_at',

  budgetLine:
    'id, budget_id, organization_id, account_id, account_code, account_name, account_class, category, period_label, planned_amount, notes',

  bankReconciliation:
    'id, organization_id, branch_id, bank_account_id, bank_account_name, statement_date, statement_closing_balance, book_closing_balance, cleared_balance, difference, matched_transaction_ids, adjustment_journal_id, status, notes, reconciled_by, reconciled_by_name, created_at',

  financialAuditLog:
    'id, organization_id, branch_id, entity_type, entity_id, action, actor_id, actor_name, actor_role, summary, before_snapshot, after_snapshot, created_at',

  debitNoteHeader:
    'id, debit_note_number, organization_id, branch_id, supplier_id, supplier_name, supplier_gstin, supplier_bill_id, bill_number, subtotal, taxable_total, cgst_total, sgst_total, igst_total, gst_total, total_debit_amount, reason, notes, status, reduce_inventory, issue_date, journal_entry_id, journal_number, created_by, created_by_name, approved_by, approved_by_name, approved_at, cancelled_by, cancelled_at, cancel_reason, created_at, updated_at',

  debitNoteItem:
    'id, debit_note_id, organization_id, product_id, product_name, sku, hsn, quantity, unit_price, taxable_amount, tax_rate, cgst_amount, sgst_amount, igst_amount, tax_amount, total',

  bulkBatchHeader:
    'id, organization_id, branch_id, target, file_name, total_rows, valid_rows, error_rows, imported_rows, updated_rows, skipped_duplicates, status, requires_approval, journal_entry_id, created_by, created_by_name, approved_by, approved_by_name, completed_at, created_at',

  bulkImportError:
    'id, batch_id, organization_id, row_number, field, message, raw_value, created_at',
} as const;

export const ACCT_NESTED_COLUMNS = {
  journalsWithLines:
    'id, organization_id, branch_id, journal_number, entry_date, reference_number, narration, status, source_type, source_id, idempotency_key, total_debit, total_credit, reversal_of_journal_id, reversed_by_journal_id, reversal_reason, created_by, created_by_name, approved_by, approved_by_name, posted_at, created_at, updated_at, journal_entry_lines(id, journal_entry_id, organization_id, account_id, account_code, account_name, description, debit, credit, party_type, party_id, party_name, tax_code, line_order)',

  budgetsWithLines:
    'id, organization_id, branch_id, name, fiscal_year, period_type, start_date, end_date, status, version, total_planned_revenue, total_planned_expense, total_planned_capex, revisions, notes, created_by, created_by_name, approved_by, approved_by_name, approved_at, created_at, updated_at, budget_lines(id, budget_id, organization_id, account_id, account_code, account_name, account_class, category, period_label, planned_amount, notes)',

  debitNotesWithItems:
    'id, debit_note_number, organization_id, branch_id, supplier_id, supplier_name, supplier_gstin, supplier_bill_id, bill_number, subtotal, taxable_total, cgst_total, sgst_total, igst_total, gst_total, total_debit_amount, reason, notes, status, reduce_inventory, issue_date, journal_entry_id, journal_number, created_by, created_by_name, approved_by, approved_by_name, approved_at, cancelled_by, cancelled_at, cancel_reason, created_at, updated_at, debit_note_items(id, debit_note_id, organization_id, product_id, product_name, sku, hsn, quantity, unit_price, taxable_amount, tax_rate, cgst_amount, sgst_amount, igst_amount, tax_amount, total)',

  bulkBatchesWithErrors:
    'id, organization_id, branch_id, target, file_name, total_rows, valid_rows, error_rows, imported_rows, updated_rows, skipped_duplicates, status, requires_approval, journal_entry_id, created_by, created_by_name, approved_by, approved_by_name, completed_at, created_at, bulk_import_errors(id, batch_id, organization_id, row_number, field, message, raw_value, created_at)',
} as const;
