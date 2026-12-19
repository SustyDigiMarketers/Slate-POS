-- ============================================================================
-- WHALECY — Read-Only Production Diagnostic Script
-- Target: org_apex_01 ("Dishwasher" stock inconsistency & unconfirmed sales)
-- Safety: STRICTLY READ-ONLY (SELECT statements only; zero data mutations)
-- ============================================================================

-- 1. Inspect matching "Dishwasher" products & duplicate SKU/barcode candidates
SELECT
  id,
  organization_id,
  branch_id,
  sku,
  barcode,
  name,
  item_type,
  track_inventory,
  current_stock,
  min_stock_threshold,
  is_active,
  deleted_at,
  created_at,
  updated_at
FROM public.products
WHERE organization_id = 'org_apex_01'
  AND (
    LOWER(name) LIKE '%dishwasher%'
    OR LOWER(sku) LIKE '%dish%'
    OR LOWER(COALESCE(category_name, '')) LIKE '%appliance%'
  )
ORDER BY deleted_at NULLS FIRST, updated_at DESC;

-- 2. Inspect full stock_movements ledger for matching Dishwasher products
SELECT
  sm.id,
  sm.organization_id,
  sm.branch_id,
  sm.product_id,
  sm.product_name,
  sm.sku,
  sm.type,
  sm.quantity_change,
  sm.new_balance,
  sm.reference_id,
  sm.notes,
  sm.performed_by,
  sm.timestamp
FROM public.stock_movements sm
WHERE sm.organization_id = 'org_apex_01'
  AND (
    LOWER(sm.product_name) LIKE '%dishwasher%'
    OR sm.product_id IN (
      SELECT id FROM public.products
      WHERE organization_id = 'org_apex_01'
        AND LOWER(name) LIKE '%dishwasher%'
    )
  )
ORDER BY sm.timestamp DESC;

-- 3. Check Purchase Orders & PO Line Items for Dishwasher (ordered vs received)
SELECT
  po.id AS purchase_order_id,
  po.po_number,
  po.branch_id,
  po.supplier_name,
  po.order_date,
  po.status AS po_status,
  poi.product_id,
  poi.product_name,
  poi.ordered_quantity,
  poi.received_quantity,
  poi.unit_price,
  poi.total
FROM public.purchase_order_items poi
JOIN public.purchase_orders po ON po.id = poi.purchase_order_id
WHERE po.organization_id = 'org_apex_01'
  AND (
    LOWER(poi.product_name) LIKE '%dishwasher%'
    OR poi.product_id IN (
      SELECT id FROM public.products
      WHERE organization_id = 'org_apex_01'
        AND LOWER(name) LIKE '%dishwasher%'
    )
  )
ORDER BY po.order_date DESC, po.created_at DESC;

-- 4. Check Goods Receipts (GRNs) that actually increase warehouse stock
SELECT
  grn.id AS grn_id,
  grn.grn_number,
  grn.branch_id,
  grn.po_number,
  grn.supplier_name,
  grn.received_date,
  gri.product_id,
  gri.product_name,
  gri.quantity_received,
  gri.unit_price
FROM public.goods_receipt_items gri
JOIN public.goods_receipts grn ON grn.id = gri.goods_receipt_id
WHERE grn.organization_id = 'org_apex_01'
  AND (
    LOWER(gri.product_name) LIKE '%dishwasher%'
    OR gri.product_id IN (
      SELECT id FROM public.products
      WHERE organization_id = 'org_apex_01'
        AND LOWER(name) LIKE '%dishwasher%'
    )
  )
ORDER BY grn.received_date DESC, grn.created_at DESC;

-- 5. Check Supplier Bills linked to those POs/GRNs
SELECT
  sb.id AS supplier_bill_id,
  sb.bill_number,
  sb.po_number,
  sb.grn_number,
  sb.supplier_name,
  sb.bill_date,
  sb.total_amount,
  sb.status,
  sb.deleted_at
FROM public.supplier_bills sb
WHERE sb.organization_id = 'org_apex_01'
  AND sb.po_number IN (
    SELECT po.po_number
    FROM public.purchase_order_items poi
    JOIN public.purchase_orders po ON po.id = poi.purchase_order_id
    WHERE po.organization_id = 'org_apex_01'
      AND LOWER(poi.product_name) LIKE '%dishwasher%'
  )
ORDER BY sb.bill_date DESC;

-- 6. Check recorded Sales & Sale Items for Dishwasher + GL confirmation
SELECT
  s.id AS sale_id,
  s.invoice_number,
  s.branch_id,
  s.payment_status,
  s.grand_total,
  s.is_offline_created,
  s.created_at,
  si.product_id,
  si.product_name,
  si.quantity,
  si.total AS line_total,
  je.id AS journal_entry_id,
  je.journal_number,
  je.status AS journal_status
FROM public.sale_items si
JOIN public.sales s ON s.id = si.sale_id
LEFT JOIN public.journal_entries je
  ON je.organization_id = s.organization_id
 AND je.source_id = s.id
 AND je.source_type IN ('SALES_INVOICE', 'SALE')
WHERE s.organization_id = 'org_apex_01'
  AND (
    LOWER(si.product_name) LIKE '%dishwasher%'
    OR si.product_id IN (
      SELECT id FROM public.products
      WHERE organization_id = 'org_apex_01'
        AND LOWER(name) LIKE '%dishwasher%'
    )
  )
ORDER BY s.created_at DESC;

-- 7. Check any failed/conflicted outbox events involving Dishwasher or org_apex_01
SELECT
  id,
  branch_id,
  device_id,
  idempotency_key,
  event_type,
  entity_id,
  status,
  error_message,
  ingested_at
FROM public.sync_outbox_events
WHERE organization_id = 'org_apex_01'
  AND (
    status IN ('PENDING', 'FAILED', 'CONFLICT')
    OR LOWER(COALESCE(error_message, '')) LIKE '%dishwasher%'
    OR LOWER(COALESCE(error_message, '')) LIKE '%stock%'
  )
ORDER BY ingested_at DESC;
