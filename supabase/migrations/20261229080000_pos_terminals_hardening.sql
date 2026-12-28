-- ============================================================================
-- Stage 8.6: POS Terminals Hardening
--   1. Revoke direct DELETE on pos_terminals from authenticated (RPC-only)
--   2. BEFORE DELETE trigger preventing physical deletion of used terminals
--   3. archive_shop_location auto-deactivates all active terminals of archived branch
--   4. issue_business_receipt locks pos_terminals row FOR KEY SHARE to prevent
--      concurrent delete/issue race
-- ============================================================================

-- 1. Remove direct DELETE permission on pos_terminals for authenticated
DROP POLICY IF EXISTS pos_terminals_delete_own ON public.pos_terminals;
REVOKE DELETE ON public.pos_terminals FROM authenticated;

-- 2. Database-level guard: never physically delete a terminal referenced by any receipt
CREATE OR REPLACE FUNCTION public.guard_pos_terminal_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.business_receipts WHERE pos_terminal_id = OLD.id
  ) THEN
    RAISE EXCEPTION 'TERMINAL_IN_USE_CANNOT_DELETE';
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_pos_terminal_delete ON public.pos_terminals;
CREATE TRIGGER trg_guard_pos_terminal_delete
  BEFORE DELETE ON public.pos_terminals
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_pos_terminal_delete();

-- 3. Auto-deactivate all active terminals when archiving a location (preserving location_id)
CREATE OR REPLACE FUNCTION public.archive_shop_location(p_location_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_loc public.shop_locations%rowtype;
  v_other_id uuid;
  v_actor record;
  v_orphans jsonb;
  v_orphan_count int;
  v_deactivated_terminals int := 0;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;

  SELECT * INTO v_loc FROM public.shop_locations WHERE id = p_location_id FOR UPDATE;
  IF NOT FOUND OR NOT public.is_shop_owner(v_loc.shop_id, v_uid) THEN
    RAISE EXCEPTION 'LOCATION_NOT_FOUND_OR_FORBIDDEN';
  END IF;

  IF v_loc.archived_at IS NOT NULL THEN
    RETURN to_jsonb(v_loc);
  END IF;

  -- Prevent archiving the last active location
  SELECT id INTO v_other_id
  FROM public.shop_locations
  WHERE shop_id = v_loc.shop_id AND archived_at IS NULL AND id <> v_loc.id
  ORDER BY created_at ASC
  LIMIT 1;

  IF v_other_id IS NULL THEN
    RAISE EXCEPTION 'CANNOT_ARCHIVE_LAST_LOCATION';
  END IF;

  -- Block archiving if any active non-owner member without all_locations would have 0 active locations left
  SELECT
    count(*),
    COALESCE(jsonb_agg(
      jsonb_build_object('id', m.id, 'display_name', m.display_name, 'role', m.role)
      ORDER BY m.display_name ASC
    ), '[]'::jsonb)
  INTO v_orphan_count, v_orphans
  FROM public.shop_members m
  WHERE m.shop_id = v_loc.shop_id
    AND m.status = 'active'
    AND m.role <> 'owner'
    AND NOT m.all_locations
    AND EXISTS (
      SELECT 1 FROM public.shop_member_locations sml
      WHERE sml.member_id = m.id AND sml.location_id = v_loc.id
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.shop_member_locations sml2
      JOIN public.shop_locations l2 ON l2.id = sml2.location_id
      WHERE sml2.member_id = m.id
        AND sml2.location_id <> v_loc.id
        AND l2.archived_at IS NULL
    );

  IF v_orphan_count > 0 THEN
    RAISE EXCEPTION 'LOCATION_HAS_ORPHANED_STAFF'
      USING DETAIL = v_orphans::text,
            HINT = 'Reassign active employees to another location before archiving.';
  END IF;

  UPDATE public.shop_locations
  SET archived_at = now(), is_default = false
  WHERE id = v_loc.id
  RETURNING * INTO v_loc;

  -- Auto-deactivate all active terminals belonging to this archived location
  UPDATE public.pos_terminals
  SET is_active = false
  WHERE shop_id = v_loc.shop_id
    AND location_id = v_loc.id
    AND is_active IS TRUE;
  GET DIAGNOSTICS v_deactivated_terminals = ROW_COUNT;

  -- Auto-transfer default flag if archived location was default
  IF NOT EXISTS (
    SELECT 1 FROM public.shop_locations
    WHERE shop_id = v_loc.shop_id AND is_default IS TRUE AND archived_at IS NULL
  ) THEN
    UPDATE public.shop_locations SET is_default = true WHERE id = v_other_id;
  END IF;

  SELECT actor_role, actor_name INTO v_actor
  FROM public.resolve_shop_actor_info(v_loc.shop_id, v_uid) LIMIT 1;

  INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
  VALUES (
    v_loc.shop_id, v_uid, COALESCE(v_actor.actor_name, 'Owner'), 'owner',
    'location_archived', 'location', v_loc.id::text,
    jsonb_build_object(
      'name', v_loc.name,
      'new_default_location_id', v_other_id,
      'deactivated_terminals_count', v_deactivated_terminals
    )
  );

  RETURN to_jsonb(v_loc) || jsonb_build_object('deactivated_terminals_count', v_deactivated_terminals);
END;
$$;

-- 4. Lock pos_terminals row FOR KEY SHARE inside issue_business_receipt to prevent concurrent delete race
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
