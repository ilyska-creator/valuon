-- ============================================================================
-- Business Identity & Locations — Stage 5.7:
--   1. Explicit 3-way p_confirm semantics in update_shop_legal_profile
--      (true = confirm, false = explicitly unconfirm, NULL = preserve unless material change)
--   2. update_shop_settings_atomic: single-transaction save for Business + Legal
--   3. create_shop_atomic (service_role only): single-transaction shop + legal + default location + audit
-- ============================================================================

-- 1. update_shop_legal_profile with explicit p_confirm = false unconfirmation
CREATE OR REPLACE FUNCTION public.update_shop_legal_profile(
  p_shop_id uuid,
  p_patch jsonb,
  p_confirm boolean DEFAULT NULL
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
  v_any_changed boolean;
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
  IF v_reg_country IS NOT NULL AND (v_reg_country !~ '^[A-Z]{2}$' OR v_reg_country IN ('XX', 'ZZ', 'AA')) THEN
    RAISE EXCEPTION 'INVALID_REGISTRATION_COUNTRY';
  END IF;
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

  -- 3-way p_confirm semantics:
  --   TRUE  -> confirm (keep existing timestamp if nothing material changed)
  --   FALSE -> explicitly unconfirm (clear confirmed_at)
  --   NULL  -> preserve confirmed_at unless profile became incomplete or material fields changed
  v_next_confirmed_at := CASE
    WHEN p_confirm IS TRUE THEN
      CASE WHEN v_had_old AND NOT v_material_changed AND v_old.confirmed_at IS NOT NULL THEN v_old.confirmed_at ELSE now() END
    WHEN p_confirm IS FALSE THEN NULL
    WHEN NOT v_is_complete OR v_material_changed THEN NULL
    ELSE v_old.confirmed_at
  END;

  v_any_changed := (
    NOT v_had_old
    OR v_material_changed
    OR v_old.phone_mode IS DISTINCT FROM v_phone_mode
    OR v_old.contact_phone IS DISTINCT FROM v_phone
    OR v_old.email_mode IS DISTINCT FROM v_email_mode
    OR v_old.contact_email IS DISTINCT FROM v_email
    OR v_old.confirmed_at IS DISTINCT FROM v_next_confirmed_at
  );

  IF NOT v_any_changed THEN
    RETURN public.get_shop_legal_profile(p_shop_id);
  END IF;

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

  IF (v_old.confirmed_at IS NULL AND v_new.confirmed_at IS NOT NULL) THEN
    INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
    VALUES (
      p_shop_id, v_uid, COALESCE(v_actor.actor_name, 'Owner'), 'owner',
      'legal_profile_confirmed', 'legal_profile', v_new.id::text,
      jsonb_build_object('confirmed_at', v_new.confirmed_at)
    );
    v_logged := true;
  ELSIF (v_old.confirmed_at IS NOT NULL AND v_new.confirmed_at IS NULL AND p_confirm IS FALSE) THEN
    INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
    VALUES (
      p_shop_id, v_uid, COALESCE(v_actor.actor_name, 'Owner'), 'owner',
      'legal_profile_updated', 'legal_profile', v_new.id::text,
      jsonb_build_object('unconfirmed', true)
    );
    v_logged := true;
  END IF;

  IF NOT v_logged THEN
    INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
    VALUES (
      p_shop_id, v_uid, COALESCE(v_actor.actor_name, 'Owner'), 'owner',
      'legal_profile_updated', 'legal_profile', v_new.id::text,
      jsonb_build_object('phone_mode', v_new.phone_mode, 'email_mode', v_new.email_mode)
    );
  END IF;

  RETURN public.get_shop_legal_profile(p_shop_id);
END;
$$;

REVOKE ALL ON FUNCTION public.update_shop_legal_profile(uuid, jsonb, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_shop_legal_profile(uuid, jsonb, boolean) TO authenticated;

-- 2. update_shop_settings_atomic: saves Business Profile + Legal Profile in a single transaction
CREATE OR REPLACE FUNCTION public.update_shop_settings_atomic(
  p_shop_id uuid,
  p_business_patch jsonb DEFAULT NULL,
  p_legal_patch jsonb DEFAULT NULL,
  p_confirm_legal boolean DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_shop jsonb := NULL;
  v_legal jsonb := NULL;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;
  IF NOT public.is_shop_owner(p_shop_id, v_uid) THEN RAISE EXCEPTION 'SHOP_NOT_FOUND_OR_FORBIDDEN'; END IF;

  IF p_business_patch IS NOT NULL AND jsonb_typeof(p_business_patch) = 'object' AND p_business_patch <> '{}'::jsonb THEN
    v_shop := public.update_shop_business_profile(p_shop_id, p_business_patch);
  END IF;

  IF (p_legal_patch IS NOT NULL AND jsonb_typeof(p_legal_patch) = 'object' AND p_legal_patch <> '{}'::jsonb)
     OR p_confirm_legal IS NOT NULL THEN
    v_legal := public.update_shop_legal_profile(
      p_shop_id,
      COALESCE(p_legal_patch, '{}'::jsonb),
      p_confirm_legal
    );
  END IF;

  RETURN jsonb_build_object(
    'shop', v_shop,
    'legal_profile', v_legal
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_shop_settings_atomic(uuid, jsonb, jsonb, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_shop_settings_atomic(uuid, jsonb, jsonb, boolean) TO authenticated;

-- 3. create_shop_atomic (service_role only): single-transaction creation of shop + legal + default location + audit
CREATE OR REPLACE FUNCTION public.create_shop_atomic(
  p_owner_id uuid,
  p_shop jsonb,
  p_legal jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_shop public.shops%rowtype;
  v_loc public.shop_locations%rowtype;
  v_country text;
  v_currency text;
  v_reg_country text;
BEGIN
  IF p_owner_id IS NULL THEN RAISE EXCEPTION 'OWNER_REQUIRED'; END IF;
  IF p_shop IS NULL OR jsonb_typeof(p_shop) <> 'object' THEN RAISE EXCEPTION 'INVALID_SHOP_PAYLOAD'; END IF;

  v_country := upper(btrim(COALESCE(p_shop->>'country', '')));
  v_currency := upper(btrim(COALESCE(p_shop->>'currency', '')));
  IF v_country !~ '^[A-Z]{2}$' OR v_country IN ('XX', 'ZZ', 'AA') THEN
    RAISE EXCEPTION 'INVALID_COUNTRY';
  END IF;
  IF v_currency !~ '^[A-Z]{3}$' OR v_currency IN ('XXX', 'ZZZ', 'AAA') THEN
    RAISE EXCEPTION 'INVALID_CURRENCY';
  END IF;

  INSERT INTO public.shops (
    owner_id,
    shop_name,
    tax_id,
    address,
    country,
    currency,
    contact_phone,
    contact_email,
    website,
    timezone,
    default_vat_rate,
    dpa_accepted_at,
    dpa_version,
    public_key,
    private_key
  ) VALUES (
    p_owner_id,
    btrim(p_shop->>'shop_name'),
    nullif(btrim(COALESCE(p_shop->>'tax_id', '')), ''),
    btrim(p_shop->>'address'),
    v_country,
    v_currency,
    nullif(btrim(COALESCE(p_shop->>'contact_phone', '')), ''),
    nullif(lower(btrim(COALESCE(p_shop->>'contact_email', ''))), ''),
    nullif(btrim(COALESCE(p_shop->>'website', '')), ''),
    nullif(btrim(COALESCE(p_shop->>'timezone', '')), ''),
    COALESCE((p_shop->>'default_vat_rate')::numeric, 0),
    COALESCE((p_shop->>'dpa_accepted_at')::timestamptz, now()),
    COALESCE(nullif(btrim(p_shop->>'dpa_version'), ''), '2026-04-16'),
    p_shop->>'public_key',
    p_shop->>'private_key'
  )
  RETURNING * INTO v_shop;

  IF p_legal IS NOT NULL AND jsonb_typeof(p_legal) = 'object' AND p_legal <> '{}'::jsonb THEN
    v_reg_country := upper(btrim(COALESCE(p_legal->>'registration_country', '')));
    IF v_reg_country <> '' AND (v_reg_country !~ '^[A-Z]{2}$' OR v_reg_country IN ('XX', 'ZZ', 'AA')) THEN
      RAISE EXCEPTION 'INVALID_REGISTRATION_COUNTRY';
    END IF;

    UPDATE public.shop_legal_profiles
    SET
      business_type = nullif(lower(btrim(COALESCE(p_legal->>'business_type', ''))), ''),
      legal_name = nullif(btrim(COALESCE(p_legal->>'legal_name', '')), ''),
      registration_number = nullif(btrim(COALESCE(p_legal->>'registration_number', '')), ''),
      vat_number = nullif(btrim(COALESCE(p_legal->>'vat_number', '')), ''),
      tax_id = nullif(btrim(COALESCE(p_legal->>'tax_id', '')), ''),
      registration_country = COALESCE(nullif(v_reg_country, ''), v_country),
      registered_address = nullif(btrim(COALESCE(p_legal->>'registered_address', '')), '')
    WHERE shop_id = v_shop.id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'LEGAL_PROFILE_MISSING';
    END IF;
  END IF;

  SELECT * INTO v_loc
  FROM public.shop_locations
  WHERE shop_id = v_shop.id AND is_default = true AND archived_at IS NULL
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'DEFAULT_LOCATION_MISSING';
  END IF;

  INSERT INTO public.shop_audit_log (
    shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details
  ) VALUES (
    v_shop.id,
    p_owner_id,
    'Owner',
    'owner',
    'shop_created',
    'shop',
    v_shop.id::text,
    jsonb_build_object('shop_name', v_shop.shop_name, 'country', v_shop.country, 'currency', v_shop.currency)
  );

  RETURN jsonb_build_object(
    'shop', jsonb_build_object(
      'id', v_shop.id,
      'owner_id', v_shop.owner_id,
      'shop_name', v_shop.shop_name,
      'tax_id', v_shop.tax_id,
      'address', v_shop.address,
      'country', v_shop.country,
      'currency', v_shop.currency,
      'contact_phone', v_shop.contact_phone,
      'contact_email', v_shop.contact_email,
      'website', v_shop.website,
      'timezone', v_shop.timezone,
      'default_vat_rate', v_shop.default_vat_rate,
      'logo_path', v_shop.logo_path,
      'dpa_accepted_at', v_shop.dpa_accepted_at,
      'dpa_version', v_shop.dpa_version,
      'public_key', v_shop.public_key,
      'created_at', v_shop.created_at
    ),
    'default_location', jsonb_build_object(
      'id', v_loc.id,
      'name', v_loc.name,
      'address', v_loc.address,
      'country', v_loc.country,
      'timezone', v_loc.timezone,
      'contact_phone', v_loc.contact_phone,
      'contact_email', v_loc.contact_email,
      'phone_mode', v_loc.phone_mode,
      'email_mode', v_loc.email_mode,
      'receipt_prefix', v_loc.receipt_prefix,
      'is_default', v_loc.is_default
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_shop_atomic(uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_shop_atomic(uuid, jsonb, jsonb) TO service_role;
