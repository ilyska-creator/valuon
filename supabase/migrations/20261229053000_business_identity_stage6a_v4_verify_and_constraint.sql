-- Business Identity & Locations — Stage 6A: v4 integrity CHECK & verify_get_receipt seller_snapshot support

-- 1. Enforce that any sig_version >= 4 receipt MUST have a non-null seller_snapshot object and fiscal_hash
ALTER TABLE public.business_receipts
  DROP CONSTRAINT IF EXISTS business_receipts_v4_integrity_chk,
  ADD CONSTRAINT business_receipts_v4_integrity_chk
    CHECK (
      sig_version < 4
      OR (
        seller_snapshot IS NOT NULL
        AND jsonb_typeof(seller_snapshot) = 'object'
        AND fiscal_hash IS NOT NULL
        AND btrim(fiscal_hash) <> ''
      )
    );

-- 2. Extend verify_get_receipt to return seller_snapshot, receipt shop_name, and issued_by_name
--    (preserves v1-v3 behavior completely; keeps strict service_role-only EXECUTE)
CREATE OR REPLACE FUNCTION public.verify_get_receipt(
  p_fiscal_hash text DEFAULT NULL::text,
  p_short_code text DEFAULT NULL::text
)
RETURNS TABLE(found boolean, receipt jsonb, shop jsonb)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_receipt public.business_receipts%rowtype;
  v_shop_name text;
  v_shop_tax_id text;
  v_shop_public_key text;
  v_shop_logo_path text;
  v_shop_warranty_terms text;
  v_items jsonb;
  v_refund_events jsonb;
BEGIN
  IF nullif(btrim(coalesce(p_fiscal_hash, '')), '') IS NOT NULL THEN
    SELECT * INTO v_receipt FROM public.business_receipts WHERE fiscal_hash = p_fiscal_hash LIMIT 1;
  ELSIF nullif(btrim(coalesce(p_short_code, '')), '') IS NOT NULL THEN
    SELECT * INTO v_receipt FROM public.business_receipts WHERE short_code = p_short_code LIMIT 1;
  END IF;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::jsonb, NULL::jsonb;
    RETURN;
  END IF;

  SELECT shop_name, tax_id, public_key, logo_path, warranty_terms
  INTO v_shop_name, v_shop_tax_id, v_shop_public_key, v_shop_logo_path, v_shop_warranty_terms
  FROM public.shops WHERE id = v_receipt.shop_id;

  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'item_name', ri.item_name, 'item_kind', coalesce(ri.item_kind, 'product'),
      'serial_number', ri.serial_number, 'qty', ri.qty, 'unit_price', ri.unit_price,
      'discount_rate', coalesce(ri.discount_rate, 0), 'vat_rate', ri.vat_rate,
      'warranty_months', ri.warranty_months, 'warranty_days', coalesce(ri.warranty_days, 0),
      'net_total', ri.net_total, 'vat_amount', ri.vat_amount, 'gross_total', ri.gross_total,
      'refunded_qty', coalesce(ri.refunded_qty, 0)
    ) ORDER BY ri.sort_order
  ), '[]'::jsonb)
  INTO v_items FROM public.receipt_items ri WHERE ri.receipt_id = v_receipt.id;

  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'event_type', re.event_type, 'amount_delta', coalesce(re.amount_delta, 0),
      'pass_verified', coalesce(re.pass_verified, false), 'created_at', re.created_at
    ) ORDER BY re.created_at ASC, re.id ASC
  ), '[]'::jsonb)
  INTO v_refund_events FROM public.receipt_events re
  WHERE re.receipt_id = v_receipt.id AND re.event_type IN ('partially_refunded', 'refunded', 'voided');

  RETURN QUERY SELECT
    true,
    jsonb_build_object(
      'id', v_receipt.id,
      'sig_version', coalesce(v_receipt.sig_version, 1),
      'receipt_number', v_receipt.receipt_number,
      'shop_name', v_receipt.shop_name,
      'location_name', v_receipt.location_name,
      'location_phone', v_receipt.location_phone,
      'location_email', v_receipt.location_email,
      'location_receipt_code', v_receipt.location_receipt_code,
      'issued_by_name', v_receipt.issued_by_name,
      'seller_snapshot', v_receipt.seller_snapshot,
      'tax_id', CASE WHEN coalesce(v_receipt.sig_version, 1) >= 4 THEN v_receipt.tax_id ELSE coalesce(v_receipt.tax_id, v_shop_tax_id) END,
      'address', v_receipt.address,
      'country', v_receipt.country,
      'purchase_date', v_receipt.purchase_date,
      'payment_method', v_receipt.payment_method,
      'pos_serial', v_receipt.pos_serial,
      'status', v_receipt.status,
      'lifecycle_status', coalesce(v_receipt.lifecycle_status, 'active'),
      'status_changed_at', v_receipt.status_changed_at,
      'status_reason', v_receipt.status_reason,
      'refunded_amount', coalesce(v_receipt.refunded_amount, 0),
      'refund_pass_verified', coalesce(v_receipt.refund_pass_verified, false),
      'refund_events', v_refund_events,
      'net_total', v_receipt.net_total,
      'vat_amount', v_receipt.vat_amount,
      'gross_total', v_receipt.gross_total,
      'currency', v_receipt.currency,
      'fiscal_hash', v_receipt.fiscal_hash,
      'short_code', v_receipt.short_code,
      'claim_token', v_receipt.claim_token,
      'claim_expires_at', v_receipt.claim_expires_at,
      'customer_user_id', v_receipt.customer_user_id,
      'customer_email', v_receipt.customer_email,
      'warranty_terms', v_receipt.warranty_terms,
      'items', v_items
    ),
    jsonb_build_object(
      'shop_name', v_shop_name,
      'tax_id', v_shop_tax_id,
      'public_key', v_shop_public_key,
      'logo_path', v_shop_logo_path,
      'warranty_terms', v_shop_warranty_terms
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.verify_get_receipt(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_get_receipt(text, text) TO service_role;
