-- ============================================================================
-- SLATE POS — Concurrency-Safe Database-Backed Document Sequence Allocation
-- Target Migration: 20261219000000_document_sequences_and_sale_gl_integrity.sql
--
-- Additive permanent fix:
--   1. Creates public.document_sequences keyed by (organization_id, doc_type, fiscal_year)
--      with RLS enabled and direct client writes revoked.
--   2. Provides public.allocate_document_number() (SECURITY DEFINER) for atomic,
--      concurrency-safe, tenant-scoped invoice & receipt number allocation that:
--        - Seeds above the highest existing numeric suffix in public.sales so it
--          never reuses legacy numbers (e.g., INV-26-0454 / INV-26-0455).
--        - Uses atomic INSERT ... ON CONFLICT DO UPDATE row locking so parallel
--          tabs/devices never receive the same sequence number.
--        - Skips any colliding existing invoice_number / receipt_number in public.sales.
--
-- NOTE: Does NOT add UNIQUE (organization_id, invoice_number) automatically because
--       existing production duplicate rows (e.g., INV-26-0454) must be investigated
--       and resolved first. Run supabase/scripts/add_unique_invoice_index_after_dedup.sql
--       ONLY after duplicate review is complete.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.document_sequences (
    organization_id VARCHAR(64) NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    doc_type TEXT NOT NULL CHECK (doc_type IN ('INVOICE', 'RECEIPT')),
    fiscal_year TEXT NOT NULL,
    last_value BIGINT NOT NULL DEFAULT 0 CHECK (last_value >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (organization_id, doc_type, fiscal_year)
);

ALTER TABLE public.document_sequences ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "document_sequences_org_read" ON public.document_sequences;
CREATE POLICY "document_sequences_org_read"
    ON public.document_sequences
    FOR SELECT
    TO authenticated
    USING (
        organization_id = public.current_user_org_id()
    );

REVOKE ALL ON TABLE public.document_sequences FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.document_sequences TO authenticated;
GRANT ALL ON TABLE public.document_sequences TO service_role;

CREATE OR REPLACE FUNCTION public.allocate_document_number(
    p_org_id TEXT,
    p_doc_type TEXT,
    p_prefix TEXT DEFAULT NULL,
    p_year TEXT DEFAULT NULL,
    p_pad INT DEFAULT 4
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_is_service_role BOOLEAN := public.is_trusted_service_role();
    v_caller_org TEXT;
    v_doc_type TEXT := UPPER(TRIM(COALESCE(p_doc_type, '')));
    v_year TEXT;
    v_prefix TEXT;
    v_pad INT := GREATEST(4, LEAST(COALESCE(p_pad, 4), 10));
    v_existing_max BIGINT := 0;
    v_next_val BIGINT;
    v_candidate TEXT;
    v_pattern TEXT;
    v_collision_exists BOOLEAN;
BEGIN
    IF p_org_id IS NULL OR TRIM(p_org_id) = '' THEN
        RAISE EXCEPTION 'organization_id is required' USING ERRCODE = '22023';
    END IF;

    IF v_doc_type NOT IN ('INVOICE', 'RECEIPT') THEN
        RAISE EXCEPTION 'Unsupported doc_type: %. Must be INVOICE or RECEIPT.', p_doc_type USING ERRCODE = '22023';
    END IF;

    IF NOT v_is_service_role THEN
        IF auth.uid() IS NULL THEN
            RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
        END IF;
        v_caller_org := public.current_user_org_id();
        IF v_caller_org IS NULL OR v_caller_org IS DISTINCT FROM p_org_id THEN
            RAISE EXCEPTION 'Access Denied: cannot allocate document numbers outside caller organization' USING ERRCODE = '42501';
        END IF;
        IF NOT (
            public.has_permission('POS_CHECKOUT')
            OR public.has_permission('POS_USE')
            OR public.current_user_role() IN ('SUPER_ADMIN', 'ORG_ADMIN', 'MANAGER', 'CASHIER')
        ) THEN
            RAISE EXCEPTION 'Access Denied: insufficient role to allocate document numbers' USING ERRCODE = '42501';
        END IF;
    END IF;

    IF v_doc_type = 'INVOICE' THEN
        v_year := COALESCE(NULLIF(TRIM(p_year), ''), TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YY'));
        v_prefix := COALESCE(NULLIF(TRIM(p_prefix), ''), 'INV');
        v_pattern := '^' || regexp_replace(v_prefix, '([.^$*+?()\[\]{}|\\])', '\\\1', 'g') || '-' || v_year || '-([0-9]+)$';

        SELECT COALESCE(MAX((substring(invoice_number FROM v_pattern))::BIGINT), 0)
        INTO v_existing_max
        FROM public.sales
        WHERE organization_id = p_org_id
          AND invoice_number ~ v_pattern;
    ELSE
        v_year := COALESCE(NULLIF(TRIM(p_year), ''), TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY'));
        v_prefix := COALESCE(NULLIF(TRIM(p_prefix), ''), 'BLR');
        v_pattern := '^' || regexp_replace(v_prefix, '([.^$*+?()\[\]{}|\\])', '\\\1', 'g') || '-' || v_year || '-([0-9]+)$';

        SELECT COALESCE(MAX((substring(receipt_number FROM v_pattern))::BIGINT), 0)
        INTO v_existing_max
        FROM public.sales
        WHERE organization_id = p_org_id
          AND receipt_number ~ v_pattern;
    END IF;

    -- Ensure sequence row exists with row-level lock and advances above any existing DB sales number
    LOOP
        INSERT INTO public.document_sequences (organization_id, doc_type, fiscal_year, last_value, updated_at)
        VALUES (p_org_id, v_doc_type, v_year, v_existing_max + 1, NOW())
        ON CONFLICT (organization_id, doc_type, fiscal_year)
        DO UPDATE SET
            last_value = GREATEST(public.document_sequences.last_value, v_existing_max) + 1,
            updated_at = NOW()
        RETURNING last_value INTO v_next_val;

        v_candidate := v_prefix || '-' || v_year || '-' || LPAD(v_next_val::TEXT, v_pad, '0');

        IF v_doc_type = 'INVOICE' THEN
            SELECT EXISTS (
                SELECT 1 FROM public.sales
                WHERE organization_id = p_org_id
                  AND invoice_number = v_candidate
            ) INTO v_collision_exists;
        ELSE
            SELECT EXISTS (
                SELECT 1 FROM public.sales
                WHERE organization_id = p_org_id
                  AND receipt_number = v_candidate
            ) INTO v_collision_exists;
        END IF;

        EXIT WHEN NOT v_collision_exists;
    END LOOP;

    RETURN v_candidate;
END;
$$;

REVOKE ALL ON FUNCTION public.allocate_document_number(TEXT, TEXT, TEXT, TEXT, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.allocate_document_number(TEXT, TEXT, TEXT, TEXT, INT) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
