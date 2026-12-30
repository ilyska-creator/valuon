-- 4.2.22: Snapshot catalog SKU on receipt_items at sale time so items with identical
-- names and prices remain distinguishable in the refund form even after catalog edits/deletions.
-- Does not alter Ed25519 signature payload format (v1-v4 signatures remain 100% compatible)
-- and keeps serial_number completely separate from sku.

ALTER TABLE public.receipt_items
  ADD COLUMN IF NOT EXISTS sku text;

CREATE OR REPLACE FUNCTION public.issue_business_receipt(
  p_shop_id uuid,
  p_customer_email text,
  p_net_total numeric,
  p_vat_amount numeric,
  p_gross_total numeric,
  p_purchase_date timestamptz,
  p_payment_method text,
  p_status text,
  p_fiscal_hash text,
  p_shop_name text,
  p_tax_id text,
  p_address text,
  p_logo_path text,
  p_country text,
  p_currency text,
  p_pos_terminal_id uuid,
  p_pos_serial text,
  p_items jsonb,
  p_receipt_number bigint,
  p_sig_version smallint,
  p_idempotency_key text DEFAULT NULL,
  p_customer_phone text DEFAULT NULL,
  p_customer_user_id uuid DEFAULT NULL,
  p_short_code text DEFAULT NULL,
  p_claim_token text DEFAULT NULL,
  p_external_order_id text DEFAULT NULL,
  p_warranty_terms text DEFAULT NULL,
  p_location_id uuid DEFAULT NULL,
  p_location_name text DEFAULT NULL,
  p_location_receipt_code text DEFAULT NULL,
  p_issued_by_user_id uuid DEFAULT NULL,
  p_issued_by_name text DEFAULT NULL,
  p_issued_by_role text DEFAULT NULL,
  p_location_phone text DEFAULT NULL,
  p_location_email text DEFAULT NULL,
  p_seller_snapshot jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_receipt public.business_receipts%rowtype;
  v_claim_token text := nullif(btrim(coalesce(p_claim_token, '')), '');
  v_claim_expires_at timestamptz := CASE
    WHEN nullif(btrim(coalesce(p_claim_token, '')), '') IS NOT NULL THEN now() + interval '7 days'
    ELSE NULL
  END;
  v_warranty_terms text := left(nullif(btrim(coalesce(p_warranty_terms, '')), ''), 350);
  v_loc public.shop_locations%rowtype;
  v_shop_phone text;
  v_shop_email text;
  v_loc_code text := nullif(btrim(coalesce(p_location_receipt_code, '')), '');
  v_loc_name text := nullif(btrim(coalesce(p_location_name, '')), '');
  v_loc_phone text := nullif(btrim(coalesce(p_location_phone, '')), '');
  v_loc_email text := nullif(btrim(coalesce(p_location_email, '')), '');
  v_idem_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_actor record;
  v_issuer_name text := left(nullif(btrim(coalesce(p_issued_by_name, '')), ''), 120);
  v_issuer_role text := nullif(btrim(coalesce(p_issued_by_role, '')), '');
BEGIN
  IF v_idem_key IS NOT NULL THEN
    PERFORM public.lock_receipt_issue(p_shop_id, v_idem_key);
    SELECT * INTO v_receipt
    FROM public.business_receipts
    WHERE shop_id = p_shop_id AND idempotency_key = v_idem_key
    LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'id', v_receipt.id,
        'receipt_number', v_receipt.receipt_number,
        'purchase_date', v_receipt.purchase_date,
        'sig_version', v_receipt.sig_version,
        'short_code', v_receipt.short_code,
        'claim_token', v_receipt.claim_token,
        'claim_expires_at', v_receipt.claim_expires_at,
        'external_order_id', v_receipt.external_order_id,
        'warranty_terms', v_receipt.warranty_terms,
        'location_id', v_receipt.location_id,
        'location_name', v_receipt.location_name,
        'location_phone', v_receipt.location_phone,
        'location_email', v_receipt.location_email,
        'location_receipt_code', v_receipt.location_receipt_code,
        'seller_snapshot', v_receipt.seller_snapshot,
        'issued_by_name', v_receipt.issued_by_name,
        'issued_by_role', v_receipt.issued_by_role,
        'idempotent_replay', true
      );
    END IF;
  END IF;

  SELECT s.contact_phone, s.contact_email
  INTO v_shop_phone, v_shop_email
  FROM public.shops s
  WHERE s.id = p_shop_id;

  IF p_location_id IS NOT NULL THEN
    SELECT * INTO v_loc
    FROM public.shop_locations l
    WHERE l.id = p_location_id AND l.shop_id = p_shop_id
    FOR UPDATE;
    IF NOT FOUND OR v_loc.archived_at IS NOT NULL THEN
      RAISE EXCEPTION 'LOCATION_ARCHIVED_OR_INVALID';
    END IF;
  ELSE
    SELECT * INTO v_loc
    FROM public.shop_locations l
    WHERE l.shop_id = p_shop_id AND l.is_default IS TRUE AND l.archived_at IS NULL
    FOR UPDATE;
  END IF;

  IF p_pos_terminal_id IS NOT NULL THEN
    PERFORM 1 FROM public.pos_terminals pt
    WHERE pt.id = p_pos_terminal_id
      AND pt.shop_id = p_shop_id
      AND pt.is_active IS TRUE
      AND (pt.location_id IS NULL OR v_loc.id IS NULL OR pt.location_id = v_loc.id)
    FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'INVALID_POS_TERMINAL_LOCATION';
    END IF;
  END IF;

  IF p_issued_by_user_id IS NOT NULL AND COALESCE(v_issuer_role, '') NOT IN ('api', 'webhook') THEN
    IF v_loc.id IS NOT NULL THEN
      IF NOT public.user_can_access_location(p_shop_id, v_loc.id, p_issued_by_user_id, ARRAY['owner', 'manager', 'cashier']) THEN
        RAISE EXCEPTION 'STAFF_LOCATION_FORBIDDEN';
      END IF;
    ELSIF NOT public.user_can_access_shop(p_shop_id, p_issued_by_user_id, ARRAY['owner', 'manager', 'cashier']) THEN
      RAISE EXCEPTION 'STAFF_FORBIDDEN';
    END IF;

    IF v_issuer_name IS NULL OR v_issuer_role IS NULL THEN
      SELECT actor_role, actor_name INTO v_actor
      FROM public.resolve_shop_actor_info(p_shop_id, p_issued_by_user_id) LIMIT 1;
      v_issuer_name := COALESCE(v_issuer_name, v_actor.actor_name, 'Owner');
      v_issuer_role := COALESCE(v_issuer_role, v_actor.actor_role, 'owner');
    END IF;
  END IF;

  IF v_loc.id IS NOT NULL THEN
    v_loc_name := COALESCE(v_loc_name, v_loc.name);
    v_loc_phone := CASE v_loc.phone_mode
      WHEN 'hidden' THEN NULL
      WHEN 'custom' THEN COALESCE(v_loc_phone, nullif(btrim(coalesce(v_loc.contact_phone, '')), ''))
      ELSE COALESCE(v_loc_phone, nullif(btrim(coalesce(v_shop_phone, '')), ''))
    END;
    v_loc_email := CASE v_loc.email_mode
      WHEN 'hidden' THEN NULL
      WHEN 'custom' THEN COALESCE(v_loc_email, nullif(lower(btrim(coalesce(v_loc.contact_email, ''))), ''))
      ELSE COALESCE(v_loc_email, nullif(lower(btrim(coalesce(v_shop_email, ''))), ''))
    END;

    IF v_loc_code IS NULL AND v_loc.receipt_prefix IS NOT NULL THEN
      UPDATE public.shop_locations
      SET next_receipt_seq = next_receipt_seq + 1
      WHERE id = v_loc.id
      RETURNING receipt_prefix || '-' || lpad(
        (next_receipt_seq - 1)::text,
        GREATEST(4, char_length((next_receipt_seq - 1)::text)),
        '0'
      )
      INTO v_loc_code;
    END IF;
  END IF;

  INSERT INTO public.business_receipts (
    receipt_number, sig_version, idempotency_key,
    shop_id, customer_email, customer_phone, customer_user_id,
    net_total, vat_amount, gross_total,
    purchase_date, payment_method, status, fiscal_hash,
    shop_name, tax_id, address, logo_path, country, currency,
    pos_terminal_id, pos_serial,
    short_code, claim_token, claim_expires_at, external_order_id,
    warranty_terms,
    location_id, location_name, location_phone, location_email, location_receipt_code,
    seller_snapshot,
    issued_by_user_id, issued_by_name, issued_by_role
  ) VALUES (
    coalesce(p_receipt_number, nextval('public.receipt_number_seq'::regclass)),
    coalesce(p_sig_version, 1::smallint),
    v_idem_key,
    p_shop_id, p_customer_email, nullif(btrim(coalesce(p_customer_phone, '')), ''), p_customer_user_id,
    p_net_total, p_vat_amount, p_gross_total,
    p_purchase_date, p_payment_method, p_status, p_fiscal_hash,
    p_shop_name, p_tax_id,
    COALESCE(nullif(btrim(coalesce(v_loc.address, '')), ''), nullif(btrim(coalesce(p_address, '')), '')),
    p_logo_path, p_country, p_currency,
    p_pos_terminal_id, p_pos_serial,
    nullif(btrim(coalesce(p_short_code, '')), ''),
    v_claim_token,
    v_claim_expires_at,
    nullif(btrim(coalesce(p_external_order_id, '')), ''),
    v_warranty_terms,
    v_loc.id,
    v_loc_name,
    v_loc_phone,
    v_loc_email,
    v_loc_code,
    p_seller_snapshot,
    p_issued_by_user_id,
    v_issuer_name,
    v_issuer_role
  )
  RETURNING * INTO v_receipt;

  INSERT INTO public.receipt_items (
    receipt_id, item_name, item_kind, sku, serial_number, external_line_item_id,
    qty, unit_price, vat_rate, warranty_months, warranty_days,
    discount_rate, category, net_total, vat_amount, gross_total, sort_order, currency
  )
  SELECT
    v_receipt.id,
    (item->>'item_name'),
    CASE WHEN item->>'item_kind' = 'service' THEN 'service' ELSE 'product' END,
    left(nullif(btrim(coalesce(item->>'sku', '')), ''), 80),
    left(nullif(btrim(coalesce(item->>'serial_number', '')), ''), 80),
    left(nullif(btrim(coalesce(item->>'external_line_item_id', '')), ''), 120),
    (item->>'qty')::numeric,
    (item->>'unit_price')::numeric,
    (item->>'vat_rate')::numeric,
    coalesce((item->>'warranty_months')::integer, 0),
    coalesce((item->>'warranty_days')::integer, 0),
    (item->>'discount_rate')::numeric,
    nullif(item->>'category', ''),
    (item->>'net_total')::numeric,
    (item->>'vat_amount')::numeric,
    (item->>'gross_total')::numeric,
    (item->>'sort_order')::integer,
    p_currency
  FROM jsonb_array_elements(p_items) AS item;

  RETURN jsonb_build_object(
    'id', v_receipt.id,
    'receipt_number', v_receipt.receipt_number,
    'purchase_date', v_receipt.purchase_date,
    'sig_version', v_receipt.sig_version,
    'short_code', v_receipt.short_code,
    'claim_token', v_receipt.claim_token,
    'claim_expires_at', v_receipt.claim_expires_at,
    'external_order_id', v_receipt.external_order_id,
    'warranty_terms', v_receipt.warranty_terms,
    'location_id', v_receipt.location_id,
    'location_name', v_receipt.location_name,
    'location_phone', v_receipt.location_phone,
    'location_email', v_receipt.location_email,
    'location_receipt_code', v_receipt.location_receipt_code,
    'seller_snapshot', v_receipt.seller_snapshot,
    'issued_by_name', v_receipt.issued_by_name,
    'issued_by_role', v_receipt.issued_by_role
  );
END;
$$;

REVOKE ALL ON FUNCTION public.issue_business_receipt(
  uuid, text, numeric, numeric, numeric, timestamptz, text, text, text, text, text, text, text, text, text, uuid, text, jsonb, bigint, smallint, text, text, uuid, text, text, text, text, uuid, text, text, uuid, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_business_receipt(
  uuid, text, numeric, numeric, numeric, timestamptz, text, text, text, text, text, text, text, text, text, uuid, text, jsonb, bigint, smallint, text, text, uuid, text, text, text, text, uuid, text, text, uuid, text, text, text, text, jsonb
) TO service_role;
