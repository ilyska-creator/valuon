-- Business Identity & Locations — Stage 6B: Canonical issue_business_receipt + issue_buyer_pass_receipt v4 & seller_snapshot
-- Drops the previous 35-arg signature and replaces it with the single canonical 36-arg signature (p_seller_snapshot jsonb DEFAULT NULL).
-- Strictly respects location phone_mode / email_mode ('hidden' NEVER falls back to business contacts).

DROP FUNCTION IF EXISTS public.issue_business_receipt(
  uuid, text, numeric, numeric, numeric, timestamptz, text, text, text, text,
  text, text, text, text, text, uuid, text, jsonb, bigint, smallint,
  text, text, uuid, text, text, text, text, uuid, text, text, uuid, text, text, text, text
);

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
    IF NOT EXISTS (
      SELECT 1 FROM public.pos_terminals pt
      WHERE pt.id = p_pos_terminal_id
        AND pt.shop_id = p_shop_id
        AND pt.is_active IS TRUE
        AND (pt.location_id IS NULL OR v_loc.id IS NULL OR pt.location_id = v_loc.id)
    ) THEN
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
    -- Strictly respect tri-state contact inheritance ('hidden' NEVER falls back to business contacts)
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
    receipt_id, item_name, item_kind, serial_number, external_line_item_id,
    qty, unit_price, vat_rate, warranty_months, warranty_days,
    discount_rate, category, net_total, vat_amount, gross_total, sort_order, currency
  )
  SELECT
    v_receipt.id,
    (item->>'item_name'),
    CASE WHEN item->>'item_kind' = 'service' THEN 'service' ELSE 'product' END,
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
  uuid, text, numeric, numeric, numeric, timestamptz, text, text, text, text,
  text, text, text, text, text, uuid, text, jsonb, bigint, smallint,
  text, text, uuid, text, text, text, text, uuid, text, text, uuid, text, text, text, text, jsonb
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.issue_business_receipt(
  uuid, text, numeric, numeric, numeric, timestamptz, text, text, text, text,
  text, text, text, text, text, uuid, text, jsonb, bigint, smallint,
  text, text, uuid, text, text, text, text, uuid, text, text, uuid, text, text, text, text, jsonb
) TO service_role;

-- Update issue_buyer_pass_receipt to forward p_seller_snapshot & return seller_snapshot
CREATE OR REPLACE FUNCTION public.issue_buyer_pass_receipt(
  p_actor uuid,
  p_binding uuid,
  p_draft uuid,
  p_digest text,
  p jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  s uuid := (p->>'p_shop_id')::uuid;
  k text := p->>'p_idempotency_key';
  v public.buyer_passes;
  r public.business_receipts;
  result jsonb;
BEGIN
  IF nullif(k, '') IS NULL
     OR NOT public.user_can_access_shop(s, p_actor, ARRAY['owner', 'manager', 'cashier']) THEN
    RAISE EXCEPTION 'pass_unavailable';
  END IF;

  PERFORM public.lock_receipt_issue(s, k);
  SELECT * INTO r FROM public.business_receipts WHERE shop_id = s AND idempotency_key = k;
  IF FOUND THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.buyer_pass_issues
      WHERE receipt = r.id AND binding = p_binding AND draft = p_draft AND digest = p_digest
    ) THEN
      RAISE EXCEPTION 'issue_conflict';
    END IF;
  ELSE
    SELECT * INTO v FROM public.buyer_passes
    WHERE binding = p_binding AND draft = p_draft AND shop = s
      AND actor = p_actor AND state = 'bound' AND digest = p_digest
    FOR UPDATE;
    IF NOT FOUND OR v.expires_at <= clock_timestamp()
       OR v.amount IS DISTINCT FROM (p->>'p_gross_total')::numeric
       OR v.currency IS DISTINCT FROM p->>'p_currency' THEN
      RAISE EXCEPTION 'pass_unavailable';
    END IF;

    result := public.issue_business_receipt(
      s, NULL,
      (p->>'p_net_total')::numeric, (p->>'p_vat_amount')::numeric, (p->>'p_gross_total')::numeric,
      (p->>'p_purchase_date')::timestamptz, p->>'p_payment_method', 'verified', p->>'p_fiscal_hash',
      p->>'p_shop_name', p->>'p_tax_id', p->>'p_address', p->>'p_logo_path', p->>'p_country', v.currency,
      (p->>'p_pos_terminal_id')::uuid, p->>'p_pos_serial', p->'p_items', (p->>'p_receipt_number')::bigint,
      coalesce((p->>'p_sig_version')::smallint, 3::smallint), k, NULL, v.buyer, p->>'p_short_code', NULL, NULL,
      p->>'p_warranty_terms',
      (p->>'p_location_id')::uuid, p->>'p_location_name', p->>'p_location_receipt_code',
      coalesce((p->>'p_issued_by_user_id')::uuid, p_actor), p->>'p_issued_by_name', p->>'p_issued_by_role',
      p->>'p_location_phone', p->>'p_location_email',
      p->'p_seller_snapshot'
    );

    PERFORM set_config('valuon.setting_delivery_channel', 'on', true);
    UPDATE public.business_receipts SET delivery_channel = 'buyer_pass' WHERE id = (result->>'id')::uuid RETURNING * INTO r;
    PERFORM set_config('valuon.setting_delivery_channel', '', true);

    INSERT INTO public.buyer_pass_issues VALUES (r.id, p_binding, p_draft, p_digest);
    UPDATE public.buyer_passes SET state = 'consumed', receipt = r.id, token_hash = NULL WHERE id = v.id;
  END IF;

  RETURN jsonb_build_object(
    'id', r.id,
    'receipt_number', r.receipt_number,
    'location_id', r.location_id,
    'location_name', r.location_name,
    'location_phone', r.location_phone,
    'location_email', r.location_email,
    'location_receipt_code', r.location_receipt_code,
    'seller_snapshot', r.seller_snapshot,
    'issued_by_name', r.issued_by_name,
    'issued_by_role', r.issued_by_role,
    'status', r.status,
    'sig_version', r.sig_version,
    'net_total', r.net_total,
    'vat_amount', r.vat_amount,
    'gross_total', r.gross_total,
    'currency', r.currency,
    'pos_serial', r.pos_serial,
    'short_code', r.short_code,
    'fiscal_hash', r.fiscal_hash,
    'warranty_terms', r.warranty_terms,
    'delivery_channel', 'buyer_pass',
    'idempotent_replay', result IS NULL
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_buyer_pass_receipt(uuid, uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_buyer_pass_receipt(uuid, uuid, uuid, text, jsonb) TO service_role;
