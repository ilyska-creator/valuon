-- Full server-side search across receipt items + extended filters (date range, payment method, POS terminal)
-- Uses SECURITY INVOKER so existing RLS policies on business_receipts & receipt_items apply natively.

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;

CREATE INDEX IF NOT EXISTS idx_receipt_items_item_name_trgm
  ON public.receipt_items
  USING gin (item_name extensions.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_business_receipts_shop_payment
  ON public.business_receipts (shop_id, payment_method, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_business_receipts_shop_pos
  ON public.business_receipts (shop_id, pos_terminal_id, created_at DESC)
  WHERE pos_terminal_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.search_shop_receipt_ids(
  p_shop_id uuid,
  p_status_filter text DEFAULT 'all',
  p_search text DEFAULT NULL,
  p_date_from timestamptz DEFAULT NULL,
  p_date_to timestamptz DEFAULT NULL,
  p_payment_method text DEFAULT NULL,
  p_pos_terminal_id uuid DEFAULT NULL,
  p_limit int DEFAULT 50,
  p_offset int DEFAULT 0
)
RETURNS TABLE (
  receipt_id uuid,
  total_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, extensions
AS $$
DECLARE
  v_search text := btrim(COALESCE(p_search, ''));
  v_pattern text;
  v_phone_digits text;
  v_phone_pattern text;
  v_rcp_str text;
  v_rcp_num bigint := NULL;
  v_status text := lower(btrim(COALESCE(p_status_filter, 'all')));
  v_pay text := lower(btrim(COALESCE(p_payment_method, '')));
  v_limit int := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 1000);
  v_offset int := GREATEST(COALESCE(p_offset, 0), 0);
BEGIN
  IF v_search <> '' THEN
    v_pattern := '%' || regexp_replace(v_search, '([%_\\])', '\\\1', 'g') || '%';
    v_phone_digits := regexp_replace(v_search, '\D', '', 'g');
    IF length(v_phone_digits) >= 3 THEN
      v_phone_pattern := '%' || v_phone_digits || '%';
    END IF;
    v_rcp_str := btrim(regexp_replace(v_search, '^#?(?:rcp-?)?', '', 'i'));
    IF v_rcp_str ~ '^\d{1,15}$' THEN
      v_rcp_num := v_rcp_str::bigint;
    END IF;
  END IF;

  RETURN QUERY
  WITH matched AS (
    SELECT br.id, br.created_at
    FROM public.business_receipts br
    WHERE br.shop_id = p_shop_id
      AND (
        v_status = 'all'
        OR (v_status = 'active' AND (br.lifecycle_status = 'active' OR br.lifecycle_status IS NULL))
        OR (v_status = 'closed' AND br.lifecycle_status IN ('partially_refunded', 'refunded', 'voided'))
      )
      AND (p_date_from IS NULL OR br.purchase_date >= p_date_from)
      AND (p_date_to IS NULL OR br.purchase_date <= p_date_to)
      AND (
        v_pay = ''
        OR (v_pay = 'bank_transfer' AND lower(COALESCE(br.payment_method, '')) IN ('bank_transfer', 'transfer'))
        OR (v_pay <> 'bank_transfer' AND lower(COALESCE(br.payment_method, '')) = v_pay)
      )
      AND (p_pos_terminal_id IS NULL OR br.pos_terminal_id = p_pos_terminal_id)
      AND (
        v_search = ''
        OR br.customer_email ILIKE v_pattern ESCAPE '\'
        OR br.customer_phone ILIKE v_pattern ESCAPE '\'
        OR (v_phone_pattern IS NOT NULL AND br.customer_phone ILIKE v_phone_pattern ESCAPE '\')
        OR br.pos_serial ILIKE v_pattern ESCAPE '\'
        OR br.status_reason ILIKE v_pattern ESCAPE '\'
        OR (v_rcp_num IS NOT NULL AND br.receipt_number = v_rcp_num)
        OR EXISTS (
          SELECT 1
          FROM public.receipt_items ri
          WHERE ri.receipt_id = br.id
            AND ri.item_name ILIKE v_pattern ESCAPE '\'
        )
      )
  )
  SELECT m.id AS receipt_id, COUNT(*) OVER() AS total_count
  FROM matched m
  ORDER BY m.created_at DESC, m.id DESC
  LIMIT v_limit
  OFFSET v_offset;
END;
$$;

REVOKE ALL ON FUNCTION public.search_shop_receipt_ids(
  uuid, text, text, timestamptz, timestamptz, text, uuid, int, int
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.search_shop_receipt_ids(
  uuid, text, text, timestamptz, timestamptz, text, uuid, int, int
) TO authenticated;
