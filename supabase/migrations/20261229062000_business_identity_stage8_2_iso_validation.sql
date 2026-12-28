-- ============================================================================
-- Business Identity & Locations — Stage 8.2:
--   Unify ISO country & currency validation in update_shop_business_profile
--   (consistent with create_shop_atomic & update_shop_legal_profile).
-- ============================================================================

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
