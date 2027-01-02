-- ============================================================================
-- Local Rollback Script for 20270102040000_currency_integrity.sql
--
-- Stored outside supabase/migrations/ so it is NEVER auto-applied.
-- Does NOT use DROP CASCADE and does NOT delete any user data.
-- Restores exact pre-A1 definitions, SECURITY modes, search_path, and GRANTs:
--   - public.enforce_receipt_item_immutability()
--   - public.issue_business_receipt(36 args)  [from 20261231032000_add_receipt_item_sku.sql]
--   - public.update_shop_business_profile(uuid, jsonb) [from 20261229062000_business_identity_stage8_2_iso_validation.sql]
-- ============================================================================

BEGIN;

-- 1. Drop triggers first (dependency order, no CASCADE)
DROP TRIGGER IF EXISTS trg_enforce_shop_region_lock_after_receipts ON public.shops;
DROP TRIGGER IF EXISTS trg_enforce_business_receipt_currency ON public.business_receipts;
DROP TRIGGER IF EXISTS trg_enforce_receipt_item_currency ON public.receipt_items;

-- 2. Drop trigger functions
DROP FUNCTION IF EXISTS public.enforce_shop_region_lock_after_receipts();
DROP FUNCTION IF EXISTS public.enforce_business_receipt_currency();
DROP FUNCTION IF EXISTS public.enforce_receipt_item_currency();

-- 3. Restore previous update_shop_business_profile BEFORE dropping compute_shop_catalog_fingerprint
CREATE OR REPLACE FUNCTION public.update_shop_business_profile(
  p_shop_id uuid,
  p_patch jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_old public.shops%rowtype;
  v_new public.shops%rowtype;
  v_bad_key text;
  v_name text;
  v_country text;
  v_currency text;
  v_phone text;
  v_email text;
  v_website text;
  v_tz text;
  v_vat numeric;
  v_warranty text;
  v_require_pass boolean;
  v_has_receipts boolean;
  v_actor record;
  v_contacts_changed boolean;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;
  IF NOT public.is_shop_owner(p_shop_id, v_uid) THEN RAISE EXCEPTION 'SHOP_NOT_FOUND_OR_FORBIDDEN'; END IF;

  IF p_patch IS NULL OR jsonb_typeof(p_patch) <> 'object' THEN
    RAISE EXCEPTION 'INVALID_PATCH';
  END IF;

  SELECT k INTO v_bad_key
  FROM jsonb_object_keys(p_patch) AS k
  WHERE k NOT IN (
    'shop_name', 'country', 'currency',
    'contact_phone', 'contact_email', 'website', 'timezone',
    'default_vat_rate', 'warranty_terms', 'require_pass_for_refund'
  )
  LIMIT 1;
  IF v_bad_key IS NOT NULL THEN
    RAISE EXCEPTION 'INVALID_PATCH_FIELD: %', v_bad_key;
  END IF;

  SELECT * INTO v_old FROM public.shops WHERE id = p_shop_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SHOP_NOT_FOUND_OR_FORBIDDEN'; END IF;

  v_name := CASE WHEN p_patch ? 'shop_name' THEN btrim(COALESCE(p_patch->>'shop_name', '')) ELSE v_old.shop_name END;
  v_country := CASE WHEN p_patch ? 'country' THEN nullif(upper(btrim(COALESCE(p_patch->>'country', ''))), '') ELSE v_old.country END;
  v_currency := CASE WHEN p_patch ? 'currency' THEN upper(btrim(COALESCE(p_patch->>'currency', ''))) ELSE v_old.currency END;
  v_phone := CASE WHEN p_patch ? 'contact_phone' THEN nullif(btrim(COALESCE(p_patch->>'contact_phone', '')), '') ELSE nullif(btrim(COALESCE(v_old.contact_phone, '')), '') END;
  v_email := CASE WHEN p_patch ? 'contact_email' THEN nullif(lower(btrim(COALESCE(p_patch->>'contact_email', ''))), '') ELSE nullif(lower(btrim(COALESCE(v_old.contact_email, ''))), '') END;
  v_website := CASE WHEN p_patch ? 'website' THEN nullif(btrim(COALESCE(p_patch->>'website', '')), '') ELSE v_old.website END;
  v_tz := CASE WHEN p_patch ? 'timezone' THEN nullif(btrim(COALESCE(p_patch->>'timezone', '')), '') ELSE v_old.timezone END;
  v_vat := CASE
    WHEN p_patch ? 'default_vat_rate' THEN
      CASE WHEN jsonb_typeof(p_patch->'default_vat_rate') = 'null' THEN NULL ELSE (p_patch->>'default_vat_rate')::numeric END
    ELSE v_old.default_vat_rate
  END;
  v_warranty := CASE WHEN p_patch ? 'warranty_terms' THEN nullif(btrim(COALESCE(p_patch->>'warranty_terms', '')), '') ELSE v_old.warranty_terms END;
  v_require_pass := CASE
    WHEN p_patch ? 'require_pass_for_refund' THEN
      CASE WHEN jsonb_typeof(p_patch->'require_pass_for_refund') = 'null' THEN NULL ELSE (p_patch->>'require_pass_for_refund')::boolean END
    ELSE v_old.require_pass_for_refund
  END;

  IF char_length(COALESCE(v_name, '')) < 1 OR char_length(v_name) > 120 THEN RAISE EXCEPTION 'INVALID_SHOP_NAME'; END IF;
  IF v_country IS NULL OR v_country !~ '^[A-Z]{2}$' OR v_country IN ('XX', 'ZZ', 'AA') THEN RAISE EXCEPTION 'INVALID_COUNTRY'; END IF;
  IF v_currency IS NULL OR v_currency !~ '^[A-Z]{3}$' OR v_currency IN ('XXX', 'ZZZ', 'AAA') THEN RAISE EXCEPTION 'INVALID_CURRENCY'; END IF;
  IF v_phone IS NOT NULL AND char_length(v_phone) > 60 THEN RAISE EXCEPTION 'INVALID_CONTACT_PHONE'; END IF;
  IF v_email IS NOT NULL AND (char_length(v_email) > 255 OR v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$') THEN RAISE EXCEPTION 'INVALID_CONTACT_EMAIL'; END IF;
  IF v_website IS NOT NULL AND (char_length(v_website) > 255 OR v_website !~* '^https?://[^\s/$.?#][^\s]*$') THEN
    RAISE EXCEPTION 'INVALID_WEBSITE';
  END IF;
  IF v_tz IS NOT NULL THEN
    IF char_length(v_tz) > 80 OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = v_tz) THEN
      RAISE EXCEPTION 'INVALID_TIMEZONE';
    END IF;
  END IF;
  IF v_vat IS NULL OR v_vat < 0 OR v_vat > 100 THEN RAISE EXCEPTION 'INVALID_VAT_RATE'; END IF;
  IF v_warranty IS NOT NULL AND char_length(v_warranty) > 350 THEN RAISE EXCEPTION 'INVALID_WARRANTY_TERMS'; END IF;
  IF v_require_pass IS NULL THEN RAISE EXCEPTION 'INVALID_REQUIRE_PASS'; END IF;

  IF v_country IS DISTINCT FROM v_old.country OR v_currency IS DISTINCT FROM v_old.currency THEN
    SELECT EXISTS (SELECT 1 FROM public.business_receipts WHERE shop_id = p_shop_id) INTO v_has_receipts;
    IF v_has_receipts AND v_country IS DISTINCT FROM v_old.country THEN
      RAISE EXCEPTION 'COUNTRY_LOCKED_AFTER_RECEIPTS';
    END IF;
    IF v_has_receipts AND v_currency IS DISTINCT FROM v_old.currency THEN
      RAISE EXCEPTION 'CURRENCY_LOCKED_AFTER_RECEIPTS';
    END IF;
  END IF;

  UPDATE public.shops
  SET
    shop_name = v_name,
    country = v_country,
    currency = v_currency,
    contact_phone = v_phone,
    contact_email = v_email,
    website = v_website,
    timezone = v_tz,
    default_vat_rate = v_vat,
    warranty_terms = v_warranty,
    require_pass_for_refund = v_require_pass
  WHERE id = p_shop_id
  RETURNING * INTO v_new;

  IF v_old.country IS DISTINCT FROM v_new.country THEN
    UPDATE public.shop_locations
    SET country = v_new.country
    WHERE shop_id = p_shop_id;
  END IF;

  v_contacts_changed := (
    nullif(btrim(COALESCE(v_old.contact_phone, '')), '') IS DISTINCT FROM v_phone
    OR nullif(lower(btrim(COALESCE(v_old.contact_email, ''))), '') IS DISTINCT FROM v_email
  );

  SELECT actor_role, actor_name INTO v_actor
  FROM public.resolve_shop_actor_info(p_shop_id, v_uid) LIMIT 1;

  IF v_contacts_changed THEN
    INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
    VALUES (
      p_shop_id, v_uid, COALESCE(v_actor.actor_name, 'Owner'), 'owner',
      'business_contacts_updated', 'shop', p_shop_id::text,
      jsonb_build_object(
        'phone_changed', (nullif(btrim(COALESCE(v_old.contact_phone, '')), '') IS DISTINCT FROM v_phone),
        'email_changed', (nullif(lower(btrim(COALESCE(v_old.contact_email, ''))), '') IS DISTINCT FROM v_email)
      )
    );
  END IF;

  IF v_old.shop_name IS DISTINCT FROM v_new.shop_name
     OR v_old.country IS DISTINCT FROM v_new.country
     OR v_old.currency IS DISTINCT FROM v_new.currency
     OR v_old.website IS DISTINCT FROM v_new.website
     OR v_old.timezone IS DISTINCT FROM v_new.timezone
     OR v_old.default_vat_rate IS DISTINCT FROM v_new.default_vat_rate
     OR v_old.warranty_terms IS DISTINCT FROM v_new.warranty_terms
     OR v_old.require_pass_for_refund IS DISTINCT FROM v_new.require_pass_for_refund THEN
    INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
    VALUES (
      p_shop_id, v_uid, COALESCE(v_actor.actor_name, 'Owner'), 'owner',
      'business_profile_updated', 'shop', p_shop_id::text,
      jsonb_build_object('shop_name', v_new.shop_name, 'country', v_new.country, 'currency', v_new.currency)
    );
  END IF;

  RETURN jsonb_build_object(
    'id', v_new.id,
    'shop_name', v_new.shop_name,
    'country', v_new.country,
    'currency', v_new.currency,
    'contact_phone', v_new.contact_phone,
    'contact_email', v_new.contact_email,
    'website', v_new.website,
    'timezone', v_new.timezone,
    'default_vat_rate', v_new.default_vat_rate,
    'warranty_terms', v_new.warranty_terms,
    'require_pass_for_refund', v_new.require_pass_for_refund
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_shop_business_profile(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_shop_business_profile(uuid, jsonb) TO authenticated;

-- 4. Drop catalog impact, fingerprint & product-save RPCs in dependency order (no CASCADE)
DROP FUNCTION IF EXISTS public.save_shop_products_batch(uuid, text, jsonb, jsonb);
DROP FUNCTION IF EXISTS public.save_shop_product(uuid, uuid, text, jsonb);
DROP FUNCTION IF EXISTS public.get_shop_catalog_currency_impact(uuid);
DROP FUNCTION IF EXISTS public.compute_shop_catalog_fingerprint(uuid);

-- 5. Restore previous enforce_receipt_item_immutability()
CREATE OR REPLACE FUNCTION public.enforce_receipt_item_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.receipt_id IS DISTINCT FROM OLD.receipt_id
     OR NEW.item_name IS DISTINCT FROM OLD.item_name
     OR NEW.qty IS DISTINCT FROM OLD.qty
     OR NEW.unit_price IS DISTINCT FROM OLD.unit_price
     OR NEW.vat_rate IS DISTINCT FROM OLD.vat_rate
     OR NEW.warranty_months IS DISTINCT FROM OLD.warranty_months
     OR NEW.warranty_days IS DISTINCT FROM OLD.warranty_days
     OR NEW.net_total IS DISTINCT FROM OLD.net_total
     OR NEW.vat_amount IS DISTINCT FROM OLD.vat_amount
     OR NEW.gross_total IS DISTINCT FROM OLD.gross_total
     OR NEW.sort_order IS DISTINCT FROM OLD.sort_order THEN
    RAISE EXCEPTION 'RECEIPT_ITEM_IMMUTABLE: issued receipt items cannot be modified';
  END IF;

  IF NEW.refunded_qty < OLD.refunded_qty THEN
    RAISE EXCEPTION 'REFUNDED_QTY_CANNOT_DECREASE';
  END IF;

  RETURN NEW;
END;
$$;

-- 6. Restore previous issue_business_receipt (from 20261231032000_add_receipt_item_sku.sql)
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

COMMIT;
