-- Business Identity & Locations — Stage 2.2:
-- 1. patch_shop_location(p_location_id, p_patch) for safe partial location updates via JSONB patch
-- 2. Require complete legal profile (legal_name + registered_address) before allowing confirmed status
-- 3. Strict ISO-3166-1 alpha-2 country, ISO-4217 alpha-3 currency, HTTP/HTTPS website URL validation
-- 4. Strict JSON value type validation across update_shop_legal_profile, update_shop_business_profile, and patch_shop_location

-- 1. Harden update_shop_legal_profile: strict JSON types + require complete (legal_name & registered_address) to confirm
CREATE OR REPLACE FUNCTION public.update_shop_legal_profile(
  p_shop_id uuid,
  p_patch jsonb,
  p_confirm boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_old public.shop_legal_profiles%rowtype;
  v_had_old boolean := false;
  v_new public.shop_legal_profiles%rowtype;
  v_bad_key text;
  v_str_key text;
  v_val_type text;
  v_type text;
  v_legal_name text;
  v_reg_no text;
  v_tax_id text;
  v_vat_no text;
  v_reg_country text;
  v_reg_addr text;
  v_phone_mode text;
  v_email_mode text;
  v_phone text;
  v_email text;
  v_has_legal_info boolean;
  v_is_complete boolean;
  v_material_changed boolean;
  v_next_confirmed_at timestamptz;
  v_actor record;
  v_logged boolean := false;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;
  IF NOT public.is_shop_owner(p_shop_id, v_uid) THEN RAISE EXCEPTION 'SHOP_NOT_FOUND_OR_FORBIDDEN'; END IF;

  IF p_patch IS NULL OR jsonb_typeof(p_patch) <> 'object' THEN
    RAISE EXCEPTION 'INVALID_PATCH';
  END IF;

  SELECT k INTO v_bad_key
  FROM jsonb_object_keys(p_patch) AS k
  WHERE k NOT IN (
    'business_type', 'legal_name', 'registration_number', 'tax_id', 'vat_number',
    'registration_country', 'registered_address',
    'phone_mode', 'contact_phone', 'email_mode', 'contact_email'
  )
  LIMIT 1;
  IF v_bad_key IS NOT NULL THEN
    RAISE EXCEPTION 'INVALID_PATCH_FIELD: %', v_bad_key;
  END IF;

  -- Strict JSON value type validation: all legal patch fields must be string or null
  FOR v_str_key IN SELECT k FROM jsonb_object_keys(p_patch) AS k
  LOOP
    v_val_type := jsonb_typeof(p_patch->v_str_key);
    IF v_val_type NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'INVALID_PATCH_TYPE: %', v_str_key;
    END IF;
  END LOOP;

  SELECT * INTO v_old FROM public.shop_legal_profiles WHERE shop_id = p_shop_id FOR UPDATE;
  v_had_old := FOUND;

  v_type := CASE WHEN p_patch ? 'business_type' THEN nullif(lower(btrim(COALESCE(p_patch->>'business_type', ''))), '') ELSE v_old.business_type END;
  v_legal_name := CASE WHEN p_patch ? 'legal_name' THEN nullif(btrim(COALESCE(p_patch->>'legal_name', '')), '') ELSE v_old.legal_name END;
  v_reg_no := CASE WHEN p_patch ? 'registration_number' THEN nullif(btrim(COALESCE(p_patch->>'registration_number', '')), '') ELSE v_old.registration_number END;
  v_tax_id := CASE WHEN p_patch ? 'tax_id' THEN nullif(btrim(COALESCE(p_patch->>'tax_id', '')), '') ELSE v_old.tax_id END;
  v_vat_no := CASE WHEN p_patch ? 'vat_number' THEN nullif(btrim(COALESCE(p_patch->>'vat_number', '')), '') ELSE v_old.vat_number END;
  v_reg_country := CASE WHEN p_patch ? 'registration_country' THEN nullif(upper(btrim(COALESCE(p_patch->>'registration_country', ''))), '') ELSE v_old.registration_country END;
  v_reg_addr := CASE WHEN p_patch ? 'registered_address' THEN nullif(btrim(COALESCE(p_patch->>'registered_address', '')), '') ELSE v_old.registered_address END;
  v_phone_mode := CASE WHEN p_patch ? 'phone_mode' THEN lower(btrim(COALESCE(p_patch->>'phone_mode', ''))) ELSE COALESCE(v_old.phone_mode, 'inherit') END;
  v_email_mode := CASE WHEN p_patch ? 'email_mode' THEN lower(btrim(COALESCE(p_patch->>'email_mode', ''))) ELSE COALESCE(v_old.email_mode, 'inherit') END;
  v_phone := CASE WHEN p_patch ? 'contact_phone' THEN nullif(btrim(COALESCE(p_patch->>'contact_phone', '')), '') ELSE v_old.contact_phone END;
  v_email := CASE WHEN p_patch ? 'contact_email' THEN nullif(lower(btrim(COALESCE(p_patch->>'contact_email', ''))), '') ELSE v_old.contact_email END;

  IF v_type IS NOT NULL AND v_type NOT IN ('sole_trader', 'limited_company', 'partnership', 'llp', 'corporation', 'other') THEN
    RAISE EXCEPTION 'INVALID_BUSINESS_TYPE';
  END IF;
  IF v_legal_name IS NOT NULL AND char_length(v_legal_name) > 200 THEN RAISE EXCEPTION 'INVALID_LEGAL_NAME'; END IF;
  IF v_reg_no IS NOT NULL AND char_length(v_reg_no) > 80 THEN RAISE EXCEPTION 'INVALID_REGISTRATION_NUMBER'; END IF;
  IF v_tax_id IS NOT NULL AND char_length(v_tax_id) > 80 THEN RAISE EXCEPTION 'INVALID_TAX_ID'; END IF;
  IF v_vat_no IS NOT NULL AND char_length(v_vat_no) > 80 THEN RAISE EXCEPTION 'INVALID_VAT_NUMBER'; END IF;
  IF v_reg_country IS NOT NULL AND v_reg_country !~ '^[A-Z]{2}$' THEN RAISE EXCEPTION 'INVALID_REGISTRATION_COUNTRY'; END IF;
  IF v_reg_addr IS NOT NULL AND char_length(v_reg_addr) > 400 THEN RAISE EXCEPTION 'INVALID_REGISTERED_ADDRESS'; END IF;
  IF v_phone_mode NOT IN ('inherit', 'custom') THEN RAISE EXCEPTION 'INVALID_PHONE_MODE'; END IF;
  IF v_email_mode NOT IN ('inherit', 'custom') THEN RAISE EXCEPTION 'INVALID_EMAIL_MODE'; END IF;
  IF v_phone_mode = 'inherit' THEN v_phone := NULL; END IF;
  IF v_email_mode = 'inherit' THEN v_email := NULL; END IF;
  IF v_phone IS NOT NULL AND char_length(v_phone) > 60 THEN RAISE EXCEPTION 'INVALID_CONTACT_PHONE'; END IF;
  IF v_email IS NOT NULL AND (char_length(v_email) > 255 OR v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$') THEN
    RAISE EXCEPTION 'INVALID_CONTACT_EMAIL';
  END IF;

  v_has_legal_info := (
    v_legal_name IS NOT NULL
    OR v_reg_no IS NOT NULL
    OR v_vat_no IS NOT NULL
    OR v_tax_id IS NOT NULL
    OR v_reg_addr IS NOT NULL
  );

  v_is_complete := (
    v_legal_name IS NOT NULL
    AND v_reg_addr IS NOT NULL
  );

  -- Confirmation requires the minimum complete legal identity (legal_name + registered_address)
  IF p_confirm IS TRUE THEN
    IF NOT v_has_legal_info THEN
      RAISE EXCEPTION 'LEGAL_PROFILE_EMPTY';
    END IF;
    IF NOT v_is_complete THEN
      RAISE EXCEPTION 'LEGAL_PROFILE_INCOMPLETE';
    END IF;
  END IF;

  v_material_changed := (
    NOT v_had_old
    OR v_old.business_type IS DISTINCT FROM v_type
    OR v_old.legal_name IS DISTINCT FROM v_legal_name
    OR v_old.registration_number IS DISTINCT FROM v_reg_no
    OR v_old.tax_id IS DISTINCT FROM v_tax_id
    OR v_old.vat_number IS DISTINCT FROM v_vat_no
    OR v_old.registration_country IS DISTINCT FROM v_reg_country
    OR v_old.registered_address IS DISTINCT FROM v_reg_addr
  );

  v_next_confirmed_at := CASE
    WHEN p_confirm IS TRUE THEN now()
    WHEN NOT v_is_complete OR v_material_changed THEN NULL
    ELSE v_old.confirmed_at
  END;

  INSERT INTO public.shop_legal_profiles (
    shop_id, business_type, legal_name, registration_number, tax_id, vat_number,
    registration_country, registered_address, phone_mode, contact_phone, email_mode, contact_email, confirmed_at
  ) VALUES (
    p_shop_id, v_type, v_legal_name, v_reg_no, v_tax_id, v_vat_no,
    v_reg_country, v_reg_addr, v_phone_mode, v_phone, v_email_mode, v_email, v_next_confirmed_at
  )
  ON CONFLICT (shop_id) DO UPDATE SET
    business_type = EXCLUDED.business_type,
    legal_name = EXCLUDED.legal_name,
    registration_number = EXCLUDED.registration_number,
    tax_id = EXCLUDED.tax_id,
    vat_number = EXCLUDED.vat_number,
    registration_country = EXCLUDED.registration_country,
    registered_address = EXCLUDED.registered_address,
    phone_mode = EXCLUDED.phone_mode,
    contact_phone = EXCLUDED.contact_phone,
    email_mode = EXCLUDED.email_mode,
    contact_email = EXCLUDED.contact_email,
    confirmed_at = EXCLUDED.confirmed_at
  RETURNING * INTO v_new;

  SELECT actor_role, actor_name INTO v_actor
  FROM public.resolve_shop_actor_info(p_shop_id, v_uid) LIMIT 1;

  IF (NOT v_had_old AND v_new.legal_name IS NOT NULL)
     OR (v_had_old AND v_old.legal_name IS DISTINCT FROM v_new.legal_name) THEN
    INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
    VALUES (
      p_shop_id, v_uid, COALESCE(v_actor.actor_name, 'Owner'), 'owner',
      'legal_name_updated', 'legal_profile', v_new.id::text,
      jsonb_build_object('legal_name', v_new.legal_name)
    );
    v_logged := true;
  END IF;

  IF (NOT v_had_old AND v_new.registered_address IS NOT NULL)
     OR (v_had_old AND v_old.registered_address IS DISTINCT FROM v_new.registered_address) THEN
    INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
    VALUES (
      p_shop_id, v_uid, COALESCE(v_actor.actor_name, 'Owner'), 'owner',
      'registered_address_updated', 'legal_profile', v_new.id::text,
      jsonb_build_object('has_registered_address', (v_new.registered_address IS NOT NULL))
    );
    v_logged := true;
  END IF;

  IF (NOT v_had_old AND (v_new.registration_number IS NOT NULL OR v_new.tax_id IS NOT NULL OR v_new.vat_number IS NOT NULL OR v_new.business_type IS NOT NULL))
     OR (v_had_old AND (
       v_old.registration_number IS DISTINCT FROM v_new.registration_number
       OR v_old.tax_id IS DISTINCT FROM v_new.tax_id
       OR v_old.vat_number IS DISTINCT FROM v_new.vat_number
       OR v_old.business_type IS DISTINCT FROM v_new.business_type
     )) THEN
    INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
    VALUES (
      p_shop_id, v_uid, COALESCE(v_actor.actor_name, 'Owner'), 'owner',
      'tax_details_updated', 'legal_profile', v_new.id::text,
      jsonb_build_object(
        'business_type', v_new.business_type,
        'has_registration_number', (v_new.registration_number IS NOT NULL),
        'has_vat_number', (v_new.vat_number IS NOT NULL),
        'has_tax_id', (v_new.tax_id IS NOT NULL)
      )
    );
    v_logged := true;
  END IF;

  IF NOT v_logged THEN
    INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
    VALUES (
      p_shop_id, v_uid, COALESCE(v_actor.actor_name, 'Owner'), 'owner',
      'legal_profile_updated', 'legal_profile', v_new.id::text,
      jsonb_build_object(
        'phone_mode', v_new.phone_mode,
        'email_mode', v_new.email_mode,
        'confirmed', (v_new.confirmed_at IS NOT NULL)
      )
    );
  END IF;

  RETURN public.get_shop_legal_profile(p_shop_id);
END;
$$;

REVOKE ALL ON FUNCTION public.update_shop_legal_profile(uuid, jsonb, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_shop_legal_profile(uuid, jsonb, boolean) TO authenticated;

-- 2. Harden update_shop_business_profile: strict JSON types + ISO country/currency + HTTP(S) website URL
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
  v_key text;
  v_val_type text;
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

  -- Strict JSON value type validation per field
  FOR v_key IN SELECT k FROM jsonb_object_keys(p_patch) AS k
  LOOP
    v_val_type := jsonb_typeof(p_patch->v_key);
    IF v_key = 'default_vat_rate' THEN
      IF v_val_type <> 'number' THEN
        RAISE EXCEPTION 'INVALID_PATCH_TYPE: %', v_key;
      END IF;
    ELSIF v_key = 'require_pass_for_refund' THEN
      IF v_val_type <> 'boolean' THEN
        RAISE EXCEPTION 'INVALID_PATCH_TYPE: %', v_key;
      END IF;
    ELSE
      IF v_val_type NOT IN ('string', 'null') THEN
        RAISE EXCEPTION 'INVALID_PATCH_TYPE: %', v_key;
      END IF;
    END IF;
  END LOOP;

  SELECT * INTO v_old FROM public.shops WHERE id = p_shop_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SHOP_NOT_FOUND_OR_FORBIDDEN'; END IF;

  v_name := CASE WHEN p_patch ? 'shop_name' THEN btrim(COALESCE(p_patch->>'shop_name', '')) ELSE v_old.shop_name END;
  v_country := CASE WHEN p_patch ? 'country' THEN nullif(upper(btrim(COALESCE(p_patch->>'country', ''))), '') ELSE v_old.country END;
  v_currency := CASE WHEN p_patch ? 'currency' THEN upper(btrim(COALESCE(p_patch->>'currency', ''))) ELSE v_old.currency END;
  v_phone := CASE WHEN p_patch ? 'contact_phone' THEN nullif(btrim(COALESCE(p_patch->>'contact_phone', '')), '') ELSE nullif(btrim(COALESCE(v_old.contact_phone, '')), '') END;
  v_email := CASE WHEN p_patch ? 'contact_email' THEN nullif(lower(btrim(COALESCE(p_patch->>'contact_email', ''))), '') ELSE nullif(lower(btrim(COALESCE(v_old.contact_email, ''))), '') END;
  v_website := CASE WHEN p_patch ? 'website' THEN nullif(btrim(COALESCE(p_patch->>'website', '')), '') ELSE v_old.website END;
  v_tz := CASE WHEN p_patch ? 'timezone' THEN nullif(btrim(COALESCE(p_patch->>'timezone', '')), '') ELSE v_old.timezone END;
  v_vat := CASE WHEN p_patch ? 'default_vat_rate' THEN (p_patch->>'default_vat_rate')::numeric ELSE v_old.default_vat_rate END;
  v_warranty := CASE WHEN p_patch ? 'warranty_terms' THEN nullif(btrim(COALESCE(p_patch->>'warranty_terms', '')), '') ELSE v_old.warranty_terms END;
  v_require_pass := CASE WHEN p_patch ? 'require_pass_for_refund' THEN (p_patch->>'require_pass_for_refund')::boolean ELSE v_old.require_pass_for_refund END;

  IF char_length(COALESCE(v_name, '')) < 1 OR char_length(v_name) > 120 THEN RAISE EXCEPTION 'INVALID_SHOP_NAME'; END IF;
  IF v_country IS NULL OR v_country !~ '^[A-Z]{2}$' THEN RAISE EXCEPTION 'INVALID_COUNTRY'; END IF;
  IF v_currency IS NULL OR v_currency !~ '^[A-Z]{3}$' THEN RAISE EXCEPTION 'INVALID_CURRENCY'; END IF;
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

-- 3. New patch_shop_location(p_location_id, p_patch) for safe partial location updates (preserves omitted fields)
CREATE OR REPLACE FUNCTION public.patch_shop_location(
  p_location_id uuid,
  p_patch jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_old public.shop_locations%rowtype;
  v_bad_key text;
  v_key text;
  v_val_type text;
  v_name text;
  v_address text;
  v_phone text;
  v_email text;
  v_prefix text;
  v_set_default boolean;
  v_phone_mode text;
  v_email_mode text;
  v_tz text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;

  IF p_patch IS NULL OR jsonb_typeof(p_patch) <> 'object' THEN
    RAISE EXCEPTION 'INVALID_PATCH';
  END IF;

  SELECT k INTO v_bad_key
  FROM jsonb_object_keys(p_patch) AS k
  WHERE k NOT IN (
    'name', 'address', 'contact_phone', 'contact_email',
    'receipt_prefix', 'set_default', 'phone_mode', 'email_mode', 'timezone'
  )
  LIMIT 1;
  IF v_bad_key IS NOT NULL THEN
    RAISE EXCEPTION 'INVALID_PATCH_FIELD: %', v_bad_key;
  END IF;

  FOR v_key IN SELECT k FROM jsonb_object_keys(p_patch) AS k
  LOOP
    v_val_type := jsonb_typeof(p_patch->v_key);
    IF v_key = 'set_default' THEN
      IF v_val_type <> 'boolean' THEN
        RAISE EXCEPTION 'INVALID_PATCH_TYPE: %', v_key;
      END IF;
    ELSE
      IF v_val_type NOT IN ('string', 'null') THEN
        RAISE EXCEPTION 'INVALID_PATCH_TYPE: %', v_key;
      END IF;
    END IF;
  END LOOP;

  SELECT * INTO v_old FROM public.shop_locations WHERE id = p_location_id FOR UPDATE;
  IF NOT FOUND OR NOT public.is_shop_owner(v_old.shop_id, v_uid) THEN
    RAISE EXCEPTION 'LOCATION_NOT_FOUND_OR_FORBIDDEN';
  END IF;

  v_name := CASE WHEN p_patch ? 'name' THEN btrim(COALESCE(p_patch->>'name', '')) ELSE v_old.name END;
  v_address := CASE WHEN p_patch ? 'address' THEN btrim(COALESCE(p_patch->>'address', '')) ELSE v_old.address END;
  v_phone_mode := CASE WHEN p_patch ? 'phone_mode' THEN lower(btrim(COALESCE(p_patch->>'phone_mode', ''))) ELSE v_old.phone_mode END;
  v_email_mode := CASE WHEN p_patch ? 'email_mode' THEN lower(btrim(COALESCE(p_patch->>'email_mode', ''))) ELSE v_old.email_mode END;
  v_phone := CASE WHEN p_patch ? 'contact_phone' THEN nullif(btrim(COALESCE(p_patch->>'contact_phone', '')), '') ELSE v_old.contact_phone END;
  v_email := CASE WHEN p_patch ? 'contact_email' THEN nullif(lower(btrim(COALESCE(p_patch->>'contact_email', ''))), '') ELSE v_old.contact_email END;
  v_prefix := CASE WHEN p_patch ? 'receipt_prefix' THEN nullif(upper(btrim(COALESCE(p_patch->>'receipt_prefix', ''))), '') ELSE v_old.receipt_prefix END;
  v_set_default := CASE WHEN p_patch ? 'set_default' THEN (p_patch->>'set_default')::boolean ELSE false END;
  -- Note: pass '' to update_shop_location to explicitly clear timezone to NULL (inherit), or NULL to preserve v_old.timezone
  v_tz := CASE
    WHEN p_patch ? 'timezone' THEN COALESCE(nullif(btrim(COALESCE(p_patch->>'timezone', '')), ''), '')
    ELSE NULL
  END;

  -- Delegate to canonical update_shop_location so validation, audit logging, and registered_address check stay centralized
  RETURN public.update_shop_location(
    p_location_id => p_location_id,
    p_name => v_name,
    p_address => v_address,
    p_contact_phone => v_phone,
    p_contact_email => v_email,
    p_receipt_prefix => v_prefix,
    p_set_default => v_set_default,
    p_phone_mode => v_phone_mode,
    p_email_mode => v_email_mode,
    p_timezone => v_tz
  );
END;
$$;

REVOKE ALL ON FUNCTION public.patch_shop_location(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.patch_shop_location(uuid, jsonb) TO authenticated;
