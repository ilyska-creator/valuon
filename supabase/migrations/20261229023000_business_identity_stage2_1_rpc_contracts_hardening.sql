-- Business Identity & Locations — Stage 2.1: RPC Patch Contracts, Confirmation Rules, Country/Timezone Consistency, and Legal Write Lockdown
-- Corrective migration (does not rewrite applied Stage 1/2 migrations).

-- 1. Lock down direct table writes on shop_legal_profiles so update_shop_legal_profile RPC is the single write path
REVOKE INSERT, UPDATE ON TABLE public.shop_legal_profiles FROM authenticated;
DROP POLICY IF EXISTS "shop_legal_profiles_owner_insert" ON public.shop_legal_profiles;
DROP POLICY IF EXISTS "shop_legal_profiles_owner_update" ON public.shop_legal_profiles;

-- 2. Fix provision_shop_defaults so default location inherits business timezone (NULL instead of copying NEW.timezone)
CREATE OR REPLACE FUNCTION public.provision_shop_defaults()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_owner_name text;
BEGIN
  SELECT left(COALESCE(
    NULLIF(btrim(concat_ws(' ', p.first_name, p.last_name)), ''),
    NULLIF(split_part(COALESCE(p.email, ''), '@', 1), ''),
    'Owner'
  ), 120)
  INTO v_owner_name
  FROM public.profiles p
  WHERE p.id = NEW.owner_id;

  -- 1:1 legal profile (empty until owner fills/confirms)
  INSERT INTO public.shop_legal_profiles (shop_id)
  VALUES (NEW.id)
  ON CONFLICT (shop_id) DO NOTHING;

  -- Default physical location (inherits business contacts & timezone by default)
  IF NOT EXISTS (
    SELECT 1 FROM public.shop_locations WHERE shop_id = NEW.id AND is_default IS TRUE
  ) THEN
    INSERT INTO public.shop_locations (
      shop_id, name, address, country, timezone,
      contact_phone, contact_email, phone_mode, email_mode, is_default
    ) VALUES (
      NEW.id,
      left(COALESCE(NULLIF(btrim(NEW.shop_name), ''), 'Main'), 120),
      COALESCE(NEW.address, ''),
      NEW.country,
      NULL,
      NULL,
      NULL,
      'inherit',
      'inherit',
      true
    );
  END IF;

  -- Owner membership
  IF NEW.owner_id IS NOT NULL THEN
    INSERT INTO public.shop_members (
      shop_id, user_id, role, display_name, all_locations, status
    ) VALUES (
      NEW.id,
      NEW.owner_id,
      'owner',
      COALESCE(v_owner_name, 'Owner'),
      true,
      'active'
    )
    ON CONFLICT (shop_id, user_id) DO NOTHING;
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.provision_shop_defaults() FROM PUBLIC, anon, authenticated;

-- 3. Update get_shop_legal_profile to return explicit legal_status (empty | incomplete | complete | confirmed)
CREATE OR REPLACE FUNCTION public.get_shop_legal_profile(p_shop_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_shop public.shops%rowtype;
  v_legal public.shop_legal_profiles%rowtype;
  v_has_location boolean;
  v_has_legal_info boolean;
  v_is_complete boolean;
  v_legal_status text;
  v_has_contacts boolean;
  v_eff_phone text;
  v_eff_email text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;
  IF NOT public.is_shop_owner(p_shop_id, v_uid) THEN RAISE EXCEPTION 'SHOP_NOT_FOUND_OR_FORBIDDEN'; END IF;

  SELECT * INTO v_shop FROM public.shops WHERE id = p_shop_id;
  SELECT * INTO v_legal FROM public.shop_legal_profiles WHERE shop_id = p_shop_id;

  SELECT EXISTS (
    SELECT 1 FROM public.shop_locations
    WHERE shop_id = p_shop_id AND archived_at IS NULL
  ) INTO v_has_location;

  v_eff_phone := CASE COALESCE(v_legal.phone_mode, 'inherit')
    WHEN 'custom' THEN nullif(btrim(v_legal.contact_phone), '')
    ELSE nullif(btrim(v_shop.contact_phone), '')
  END;

  v_eff_email := CASE COALESCE(v_legal.email_mode, 'inherit')
    WHEN 'custom' THEN nullif(lower(btrim(v_legal.contact_email)), '')
    ELSE nullif(lower(btrim(v_shop.contact_email)), '')
  END;

  v_has_legal_info := (
    nullif(btrim(COALESCE(v_legal.legal_name, '')), '') IS NOT NULL
    OR nullif(btrim(COALESCE(v_legal.registration_number, '')), '') IS NOT NULL
    OR nullif(btrim(COALESCE(v_legal.vat_number, '')), '') IS NOT NULL
    OR nullif(btrim(COALESCE(v_legal.tax_id, '')), '') IS NOT NULL
    OR nullif(btrim(COALESCE(v_legal.registered_address, '')), '') IS NOT NULL
  );

  v_is_complete := (
    nullif(btrim(COALESCE(v_legal.legal_name, '')), '') IS NOT NULL
    AND nullif(btrim(COALESCE(v_legal.registered_address, '')), '') IS NOT NULL
  );

  v_legal_status := CASE
    WHEN NOT v_has_legal_info THEN 'empty'
    WHEN v_legal.confirmed_at IS NOT NULL THEN 'confirmed'
    WHEN v_is_complete THEN 'complete'
    ELSE 'incomplete'
  END;

  v_has_contacts := (
    nullif(btrim(COALESCE(v_shop.contact_phone, '')), '') IS NOT NULL
    OR nullif(btrim(COALESCE(v_shop.contact_email, '')), '') IS NOT NULL
  );

  RETURN jsonb_build_object(
    'shop_id', p_shop_id,
    'business_type', v_legal.business_type,
    'legal_name', v_legal.legal_name,
    'registration_number', v_legal.registration_number,
    'tax_id', v_legal.tax_id,
    'vat_number', v_legal.vat_number,
    'registration_country', v_legal.registration_country,
    'registered_address', v_legal.registered_address,
    'phone_mode', COALESCE(v_legal.phone_mode, 'inherit'),
    'contact_phone', v_legal.contact_phone,
    'email_mode', COALESCE(v_legal.email_mode, 'inherit'),
    'contact_email', v_legal.contact_email,
    'effective_legal_phone', v_eff_phone,
    'effective_legal_email', v_eff_email,
    'confirmed_at', v_legal.confirmed_at,
    'legal_status', v_legal_status,
    'updated_at', v_legal.updated_at,
    'profile_completion', jsonb_build_object(
      'has_business_details', (nullif(btrim(COALESCE(v_shop.shop_name, '')), '') IS NOT NULL AND nullif(btrim(COALESCE(v_shop.country, '')), '') IS NOT NULL),
      'has_store_location', v_has_location,
      'has_legal_info', v_has_legal_info,
      'has_contact_details', v_has_contacts,
      'legal_confirmed', (v_legal.confirmed_at IS NOT NULL),
      'legal_status', v_legal_status
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_shop_legal_profile(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_shop_legal_profile(uuid) TO authenticated;

-- 4. Replace update_shop_legal_profile with strict JSONB partial-patch contract
DROP FUNCTION IF EXISTS public.update_shop_legal_profile(uuid, text, text, text, text, text, text, text, text, text, text, text, boolean);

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

  SELECT * INTO v_old FROM public.shop_legal_profiles WHERE shop_id = p_shop_id FOR UPDATE;
  v_had_old := FOUND;

  -- Merge patch: absent key keeps existing value; explicit null/empty clears optional field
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
  IF v_reg_country IS NOT NULL AND char_length(v_reg_country) > 10 THEN RAISE EXCEPTION 'INVALID_REGISTRATION_COUNTRY'; END IF;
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

  IF p_confirm IS TRUE AND NOT v_has_legal_info THEN
    RAISE EXCEPTION 'LEGAL_PROFILE_EMPTY';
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

  -- Confirmation rules:
  -- - Explicit p_confirm=true confirms the resulting non-empty profile.
  -- - Any material change without p_confirm=true resets confirmed_at to NULL.
  -- - Clearing all legal fields resets confirmed_at to NULL.
  v_next_confirmed_at := CASE
    WHEN p_confirm IS TRUE THEN now()
    WHEN NOT v_has_legal_info OR v_material_changed THEN NULL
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

-- 5. Replace update_shop_business_profile with strict JSONB partial-patch contract + country/currency lock + timezone validation
DROP FUNCTION IF EXISTS public.update_shop_business_profile(uuid, text, text, text, text, text, text, text, numeric, text, boolean);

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

  -- Merge patch: absent key keeps existing value; explicit null/empty clears optional field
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
  IF v_country IS NULL OR char_length(v_country) > 10 THEN RAISE EXCEPTION 'INVALID_COUNTRY'; END IF;
  IF char_length(COALESCE(v_currency, '')) < 3 OR char_length(v_currency) > 10 THEN RAISE EXCEPTION 'INVALID_CURRENCY'; END IF;
  IF v_phone IS NOT NULL AND char_length(v_phone) > 60 THEN RAISE EXCEPTION 'INVALID_CONTACT_PHONE'; END IF;
  IF v_email IS NOT NULL AND (char_length(v_email) > 255 OR v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$') THEN RAISE EXCEPTION 'INVALID_CONTACT_EMAIL'; END IF;
  IF v_website IS NOT NULL AND char_length(v_website) > 255 THEN RAISE EXCEPTION 'INVALID_WEBSITE'; END IF;
  IF v_tz IS NOT NULL THEN
    IF char_length(v_tz) > 80 OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = v_tz) THEN
      RAISE EXCEPTION 'INVALID_TIMEZONE';
    END IF;
  END IF;
  IF v_vat IS NULL OR v_vat < 0 OR v_vat > 100 THEN RAISE EXCEPTION 'INVALID_VAT_RATE'; END IF;
  IF v_warranty IS NOT NULL AND char_length(v_warranty) > 350 THEN RAISE EXCEPTION 'INVALID_WARRANTY_TERMS'; END IF;
  IF v_require_pass IS NULL THEN RAISE EXCEPTION 'INVALID_REQUIRE_PASS'; END IF;

  -- Country & currency consistency: locked once the business has issued receipts;
  -- before first receipt, changing business country propagates to all locations.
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

-- 6. Harden create_shop_location and update_shop_location (preserve hidden mode on legacy edits + pg_timezone_names validation)
CREATE OR REPLACE FUNCTION public.create_shop_location(
  p_shop_id uuid,
  p_name text,
  p_address text,
  p_contact_phone text DEFAULT NULL,
  p_contact_email text DEFAULT NULL,
  p_receipt_prefix text DEFAULT NULL,
  p_phone_mode text DEFAULT NULL,
  p_email_mode text DEFAULT NULL,
  p_timezone text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_name text := btrim(COALESCE(p_name, ''));
  v_address text := btrim(COALESCE(p_address, ''));
  v_phone text := nullif(btrim(COALESCE(p_contact_phone, '')), '');
  v_email text := nullif(lower(btrim(COALESCE(p_contact_email, ''))), '');
  v_prefix text := nullif(upper(btrim(COALESCE(p_receipt_prefix, ''))), '');
  v_phone_mode text := lower(btrim(COALESCE(p_phone_mode, '')));
  v_email_mode text := lower(btrim(COALESCE(p_email_mode, '')));
  v_tz text := nullif(btrim(COALESCE(p_timezone, '')), '');
  v_shop_country text;
  v_active_count integer;
  v_loc public.shop_locations%rowtype;
  v_actor record;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;
  IF NOT public.is_shop_owner(p_shop_id, v_uid) THEN RAISE EXCEPTION 'SHOP_NOT_FOUND_OR_FORBIDDEN'; END IF;

  IF char_length(v_name) < 1 OR char_length(v_name) > 120 THEN RAISE EXCEPTION 'INVALID_LOCATION_NAME'; END IF;
  IF char_length(v_address) < 1 OR char_length(v_address) > 300 THEN RAISE EXCEPTION 'INVALID_LOCATION_ADDRESS'; END IF;
  IF v_prefix IS NOT NULL AND v_prefix !~ '^[A-Z0-9]{2,8}$' THEN RAISE EXCEPTION 'INVALID_RECEIPT_PREFIX'; END IF;
  IF v_tz IS NOT NULL THEN
    IF char_length(v_tz) > 80 OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = v_tz) THEN
      RAISE EXCEPTION 'INVALID_TIMEZONE';
    END IF;
  END IF;

  IF v_phone_mode = '' THEN
    v_phone_mode := CASE WHEN v_phone IS NOT NULL THEN 'custom' ELSE 'inherit' END;
  END IF;
  IF v_email_mode = '' THEN
    v_email_mode := CASE WHEN v_email IS NOT NULL THEN 'custom' ELSE 'inherit' END;
  END IF;

  IF v_phone_mode NOT IN ('inherit', 'custom', 'hidden') THEN RAISE EXCEPTION 'INVALID_PHONE_MODE'; END IF;
  IF v_email_mode NOT IN ('inherit', 'custom', 'hidden') THEN RAISE EXCEPTION 'INVALID_EMAIL_MODE'; END IF;

  IF v_phone_mode <> 'custom' THEN
    v_phone := NULL;
  ELSIF v_phone IS NULL THEN
    RAISE EXCEPTION 'INVALID_CONTACT_PHONE';
  END IF;

  IF v_email_mode <> 'custom' THEN
    v_email := NULL;
  ELSIF v_email IS NULL OR v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN
    RAISE EXCEPTION 'INVALID_CONTACT_EMAIL';
  END IF;

  SELECT country INTO v_shop_country FROM public.shops WHERE id = p_shop_id;

  PERFORM pg_advisory_xact_lock(hashtext('shop_locations:' || p_shop_id::text));

  SELECT count(*) INTO v_active_count
  FROM public.shop_locations
  WHERE shop_id = p_shop_id AND archived_at IS NULL;

  IF v_active_count >= 10 THEN
    RAISE EXCEPTION 'LOCATION_LIMIT_REACHED';
  END IF;

  INSERT INTO public.shop_locations (
    shop_id, name, address, country, timezone,
    contact_phone, contact_email, phone_mode, email_mode,
    receipt_prefix, is_default
  ) VALUES (
    p_shop_id, v_name, v_address, v_shop_country, v_tz,
    v_phone, v_email, v_phone_mode, v_email_mode,
    v_prefix, (v_active_count = 0)
  )
  RETURNING * INTO v_loc;

  SELECT actor_role, actor_name INTO v_actor
  FROM public.resolve_shop_actor_info(p_shop_id, v_uid) LIMIT 1;

  INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
  VALUES (
    p_shop_id, v_uid, COALESCE(v_actor.actor_name, 'Owner'), 'owner',
    'location_created', 'location', v_loc.id::text,
    jsonb_build_object(
      'name', v_loc.name,
      'receipt_prefix', v_loc.receipt_prefix,
      'phone_mode', v_loc.phone_mode,
      'email_mode', v_loc.email_mode
    )
  );

  RETURN to_jsonb(v_loc);
END;
$$;

REVOKE ALL ON FUNCTION public.create_shop_location(uuid, text, text, text, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_shop_location(uuid, text, text, text, text, text, text, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.update_shop_location(
  p_location_id uuid,
  p_name text,
  p_address text,
  p_contact_phone text DEFAULT NULL,
  p_contact_email text DEFAULT NULL,
  p_receipt_prefix text DEFAULT NULL,
  p_set_default boolean DEFAULT false,
  p_phone_mode text DEFAULT NULL,
  p_email_mode text DEFAULT NULL,
  p_timezone text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_old public.shop_locations%rowtype;
  v_loc public.shop_locations%rowtype;
  v_name text := btrim(COALESCE(p_name, ''));
  v_address text := btrim(COALESCE(p_address, ''));
  v_phone text := nullif(btrim(COALESCE(p_contact_phone, '')), '');
  v_email text := nullif(lower(btrim(COALESCE(p_contact_email, ''))), '');
  v_prefix text := nullif(upper(btrim(COALESCE(p_receipt_prefix, ''))), '');
  v_phone_mode text := lower(btrim(COALESCE(p_phone_mode, '')));
  v_email_mode text := lower(btrim(COALESCE(p_email_mode, '')));
  v_tz text := nullif(btrim(COALESCE(p_timezone, '')), '');
  v_next_tz text;
  v_reg_addr text;
  v_addr_matched_legal boolean := false;
  v_actor record;
  v_logged boolean := false;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;

  SELECT * INTO v_old FROM public.shop_locations WHERE id = p_location_id FOR UPDATE;
  IF NOT FOUND OR NOT public.is_shop_owner(v_old.shop_id, v_uid) THEN
    RAISE EXCEPTION 'LOCATION_NOT_FOUND_OR_FORBIDDEN';
  END IF;
  IF v_old.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'LOCATION_ARCHIVED';
  END IF;

  IF char_length(v_name) < 1 OR char_length(v_name) > 120 THEN RAISE EXCEPTION 'INVALID_LOCATION_NAME'; END IF;
  IF char_length(v_address) < 1 OR char_length(v_address) > 300 THEN RAISE EXCEPTION 'INVALID_LOCATION_ADDRESS'; END IF;
  IF v_prefix IS NOT NULL AND v_prefix !~ '^[A-Z0-9]{2,8}$' THEN RAISE EXCEPTION 'INVALID_RECEIPT_PREFIX'; END IF;

  IF p_timezone IS NULL THEN
    v_next_tz := v_old.timezone;
  ELSIF v_tz IS NULL THEN
    -- Explicit empty string resets location timezone to inherit business timezone
    v_next_tz := NULL;
  ELSE
    IF char_length(v_tz) > 80 OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = v_tz) THEN
      RAISE EXCEPTION 'INVALID_TIMEZONE';
    END IF;
    v_next_tz := v_tz;
  END IF;

  -- Preserve existing 'hidden' mode when legacy callers omit p_phone_mode / p_email_mode
  IF v_phone_mode = '' THEN
    IF v_phone IS NOT NULL THEN
      v_phone_mode := 'custom';
    ELSIF v_old.phone_mode = 'hidden' THEN
      v_phone_mode := 'hidden';
    ELSE
      v_phone_mode := 'inherit';
    END IF;
  END IF;

  IF v_email_mode = '' THEN
    IF v_email IS NOT NULL THEN
      v_email_mode := 'custom';
    ELSIF v_old.email_mode = 'hidden' THEN
      v_email_mode := 'hidden';
    ELSE
      v_email_mode := 'inherit';
    END IF;
  END IF;

  IF v_phone_mode NOT IN ('inherit', 'custom', 'hidden') THEN RAISE EXCEPTION 'INVALID_PHONE_MODE'; END IF;
  IF v_email_mode NOT IN ('inherit', 'custom', 'hidden') THEN RAISE EXCEPTION 'INVALID_EMAIL_MODE'; END IF;

  IF v_phone_mode <> 'custom' THEN
    v_phone := NULL;
  ELSIF v_phone IS NULL THEN
    RAISE EXCEPTION 'INVALID_CONTACT_PHONE';
  END IF;

  IF v_email_mode <> 'custom' THEN
    v_email := NULL;
  ELSIF v_email IS NULL OR v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN
    RAISE EXCEPTION 'INVALID_CONTACT_EMAIL';
  END IF;

  IF v_old.address IS DISTINCT FROM v_address THEN
    SELECT nullif(btrim(registered_address), '') INTO v_reg_addr
    FROM public.shop_legal_profiles
    WHERE shop_id = v_old.shop_id;
    IF v_reg_addr IS NOT NULL AND lower(v_reg_addr) = lower(btrim(v_old.address)) THEN
      v_addr_matched_legal := true;
    END IF;
  END IF;

  IF p_set_default IS TRUE AND v_old.is_default IS NOT TRUE THEN
    UPDATE public.shop_locations
    SET is_default = false
    WHERE shop_id = v_old.shop_id AND is_default IS TRUE AND id <> v_old.id;
  END IF;

  UPDATE public.shop_locations
  SET
    name = v_name,
    address = v_address,
    contact_phone = v_phone,
    contact_email = v_email,
    phone_mode = v_phone_mode,
    email_mode = v_email_mode,
    timezone = v_next_tz,
    receipt_prefix = v_prefix,
    is_default = CASE WHEN p_set_default IS TRUE THEN true ELSE is_default END
  WHERE id = v_old.id
  RETURNING * INTO v_loc;

  SELECT actor_role, actor_name INTO v_actor
  FROM public.resolve_shop_actor_info(v_loc.shop_id, v_uid) LIMIT 1;

  IF v_old.address IS DISTINCT FROM v_loc.address THEN
    INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
    VALUES (
      v_loc.shop_id, v_uid, COALESCE(v_actor.actor_name, 'Owner'), 'owner',
      'location_address_updated', 'location', v_loc.id::text,
      jsonb_build_object('name', v_loc.name)
    );
    v_logged := true;
  END IF;

  IF v_old.phone_mode IS DISTINCT FROM v_loc.phone_mode
     OR v_old.email_mode IS DISTINCT FROM v_loc.email_mode THEN
    INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
    VALUES (
      v_loc.shop_id, v_uid, COALESCE(v_actor.actor_name, 'Owner'), 'owner',
      'location_contact_mode_updated', 'location', v_loc.id::text,
      jsonb_build_object('name', v_loc.name, 'phone_mode', v_loc.phone_mode, 'email_mode', v_loc.email_mode)
    );
    v_logged := true;
  END IF;

  IF v_old.contact_phone IS DISTINCT FROM v_loc.contact_phone
     OR v_old.contact_email IS DISTINCT FROM v_loc.contact_email THEN
    INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
    VALUES (
      v_loc.shop_id, v_uid, COALESCE(v_actor.actor_name, 'Owner'), 'owner',
      'location_contacts_updated', 'location', v_loc.id::text,
      jsonb_build_object(
        'name', v_loc.name,
        'phone_changed', (v_old.contact_phone IS DISTINCT FROM v_loc.contact_phone),
        'email_changed', (v_old.contact_email IS DISTINCT FROM v_loc.contact_email)
      )
    );
    v_logged := true;
  END IF;

  IF p_set_default IS TRUE AND v_old.is_default IS NOT TRUE THEN
    INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
    VALUES (
      v_loc.shop_id, v_uid, COALESCE(v_actor.actor_name, 'Owner'), 'owner',
      'default_location_changed', 'location', v_loc.id::text,
      jsonb_build_object('name', v_loc.name)
    );
    v_logged := true;
  END IF;

  IF NOT v_logged THEN
    INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
    VALUES (
      v_loc.shop_id, v_uid, COALESCE(v_actor.actor_name, 'Owner'), 'owner',
      'location_updated', 'location', v_loc.id::text,
      jsonb_build_object('name', v_loc.name, 'receipt_prefix', v_loc.receipt_prefix, 'is_default', v_loc.is_default)
    );
  END IF;

  RETURN to_jsonb(v_loc) || jsonb_build_object('registered_address_matched_previous', v_addr_matched_legal);
END;
$$;

REVOKE ALL ON FUNCTION public.update_shop_location(uuid, text, text, text, text, text, boolean, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_shop_location(uuid, text, text, text, text, text, boolean, text, text, text) TO authenticated;

-- 7. Update get_shop_team_and_locations so Team & Locations UI receives inheritance modes, effective contacts, country & timezone
CREATE OR REPLACE FUNCTION public.get_shop_team_and_locations(p_shop_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text;
  v_actor_all_locs boolean := false;
  v_actor_locs uuid[];
  v_locations jsonb := '[]'::jsonb;
  v_members jsonb := '[]'::jsonb;
  v_invites jsonb := '[]'::jsonb;
  v_audit jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;
  v_role := public.get_shop_member_role(p_shop_id, v_uid);
  IF v_role IS NULL OR v_role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'SHOP_NOT_FOUND_OR_FORBIDDEN';
  END IF;

  IF v_role = 'owner' THEN
    v_actor_all_locs := true;
  ELSE
    SELECT COALESCE(m.all_locations, false)
    INTO v_actor_all_locs
    FROM public.shop_members m
    WHERE m.shop_id = p_shop_id AND m.user_id = v_uid AND m.status = 'active'
    LIMIT 1;
    v_actor_locs := public.get_user_shop_location_ids(p_shop_id, v_uid);
  END IF;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', l.id,
      'name', l.name,
      'address', l.address,
      'country', COALESCE(nullif(btrim(l.country), ''), s.country),
      'timezone', l.timezone,
      'effective_timezone', COALESCE(nullif(btrim(l.timezone), ''), s.timezone),
      'contact_phone', l.contact_phone,
      'contact_email', l.contact_email,
      'phone_mode', l.phone_mode,
      'email_mode', l.email_mode,
      'effective_phone', CASE l.phone_mode
        WHEN 'hidden' THEN NULL
        WHEN 'custom' THEN nullif(btrim(l.contact_phone), '')
        ELSE nullif(btrim(s.contact_phone), '')
      END,
      'effective_email', CASE l.email_mode
        WHEN 'hidden' THEN NULL
        WHEN 'custom' THEN nullif(lower(btrim(l.contact_email)), '')
        ELSE nullif(lower(btrim(s.contact_email)), '')
      END,
      'receipt_prefix', l.receipt_prefix,
      'next_receipt_seq', l.next_receipt_seq,
      'is_default', l.is_default,
      'archived_at', l.archived_at,
      'created_at', l.created_at
    ) ORDER BY l.archived_at NULLS FIRST, l.is_default DESC, l.created_at ASC
  ), '[]'::jsonb)
  INTO v_locations
  FROM public.shop_locations l
  JOIN public.shops s ON s.id = l.shop_id
  WHERE l.shop_id = p_shop_id
    AND (
      v_role = 'owner'
      OR (l.archived_at IS NULL AND l.id = ANY(v_actor_locs))
    );

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', m.id,
      'user_id', m.user_id,
      'role', m.role,
      'display_name', m.display_name,
      'all_locations', m.all_locations,
      'status', m.status,
      'email', p.email,
      'created_at', m.created_at,
      'can_manage', (
        m.role <> 'owner'
        AND (
          v_role = 'owner'
          OR (
            m.role = 'cashier'
            AND (
              v_actor_all_locs
              OR (
                NOT m.all_locations
                AND NOT EXISTS (
                  SELECT 1 FROM public.shop_member_locations sml_out
                  WHERE sml_out.member_id = m.id
                    AND NOT (sml_out.location_id = ANY(COALESCE(v_actor_locs, ARRAY[]::uuid[])))
                )
              )
            )
          )
        )
      ),
      'location_ids', COALESCE((
        SELECT jsonb_agg(sml.location_id)
        FROM public.shop_member_locations sml
        WHERE sml.member_id = m.id
          AND (
            v_role = 'owner'
            OR v_actor_all_locs
            OR m.user_id = v_uid
            OR sml.location_id = ANY(COALESCE(v_actor_locs, ARRAY[]::uuid[]))
          )
      ), '[]'::jsonb)
    ) ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END, m.created_at ASC
  ), '[]'::jsonb)
  INTO v_members
  FROM public.shop_members m
  LEFT JOIN public.profiles p ON p.id = m.user_id
  WHERE m.shop_id = p_shop_id
    AND (
      v_role = 'owner'
      OR m.user_id = v_uid
      OR (
        m.role = 'cashier'
        AND (
          v_actor_all_locs
          OR EXISTS (
            SELECT 1 FROM public.shop_member_locations sml
            WHERE sml.member_id = m.id AND sml.location_id = ANY(COALESCE(v_actor_locs, ARRAY[]::uuid[]))
          )
        )
      )
    );

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', i.id,
      'role', i.role,
      'display_name', i.display_name,
      'email', i.email,
      'location_ids', to_jsonb(i.location_ids),
      'all_locations', i.all_locations,
      'expires_at', i.expires_at,
      'created_at', i.created_at
    ) ORDER BY i.created_at DESC
  ), '[]'::jsonb)
  INTO v_invites
  FROM public.shop_invites i
  WHERE i.shop_id = p_shop_id
    AND i.accepted_at IS NULL
    AND i.revoked_at IS NULL
    AND i.expires_at > now()
    AND (
      v_role = 'owner'
      OR (
        i.role = 'cashier'
        AND (
          v_actor_all_locs
          OR (
            NOT i.all_locations
            AND cardinality(COALESCE(i.location_ids, ARRAY[]::uuid[])) > 0
            AND i.location_ids <@ COALESCE(v_actor_locs, ARRAY[]::uuid[])
          )
        )
      )
    );

  IF v_role = 'owner' THEN
    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
        'id', a.id,
        'actor_name', a.actor_name,
        'actor_role', a.actor_role,
        'action', a.action,
        'target_type', a.target_type,
        'target_id', a.target_id,
        'details', a.details,
        'created_at', a.created_at
      ) ORDER BY a.created_at DESC
    ), '[]'::jsonb)
    INTO v_audit
    FROM (
      SELECT * FROM public.shop_audit_log
      WHERE shop_id = p_shop_id
      ORDER BY created_at DESC
      LIMIT 50
    ) a;
  END IF;

  RETURN jsonb_build_object(
    'role', v_role,
    'locations', v_locations,
    'members', v_members,
    'invites', v_invites,
    'audit_log', v_audit
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_shop_team_and_locations(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_shop_team_and_locations(uuid) TO authenticated;

-- 8. Also expose legal_status in get_my_business_context().legal_summary
CREATE OR REPLACE FUNCTION public.get_my_business_context()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_user_email text;
  v_email_confirmed timestamptz;
  v_memberships jsonb := '[]'::jsonb;
  v_pending_invites jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;

  SELECT lower(btrim(email)), email_confirmed_at
  INTO v_user_email, v_email_confirmed
  FROM auth.users
  WHERE id = v_uid;

  SELECT COALESCE(jsonb_agg(item ORDER BY is_owner DESC, shop_created_at ASC), '[]'::jsonb)
  INTO v_memberships
  FROM (
    SELECT
      (s.owner_id = v_uid) AS is_owner,
      s.created_at AS shop_created_at,
      jsonb_build_object(
        'shop', jsonb_build_object(
          'id', s.id,
          'owner_id', s.owner_id,
          'shop_name', s.shop_name,
          'tax_id', s.tax_id,
          'address', s.address,
          'country', s.country,
          'currency', s.currency,
          'default_vat_rate', s.default_vat_rate,
          'logo_path', s.logo_path,
          'public_key', s.public_key,
          'contact_email', s.contact_email,
          'contact_phone', s.contact_phone,
          'website', s.website,
          'timezone', s.timezone,
          'warranty_terms', s.warranty_terms,
          'require_pass_for_refund', s.require_pass_for_refund,
          'onboarding_state', s.onboarding_state,
          'plan', s.plan
        ),
        'legal_summary', jsonb_build_object(
          'business_type', lp.business_type,
          'legal_name', lp.legal_name,
          'registration_number', lp.registration_number,
          'vat_number', lp.vat_number,
          'registered_address', lp.registered_address,
          'has_legal_info', (
            nullif(btrim(COALESCE(lp.legal_name, '')), '') IS NOT NULL
            OR nullif(btrim(COALESCE(lp.registration_number, '')), '') IS NOT NULL
            OR nullif(btrim(COALESCE(lp.vat_number, '')), '') IS NOT NULL
            OR nullif(btrim(COALESCE(lp.tax_id, '')), '') IS NOT NULL
            OR nullif(btrim(COALESCE(lp.registered_address, '')), '') IS NOT NULL
          ),
          'legal_confirmed', (lp.confirmed_at IS NOT NULL),
          'legal_status', CASE
            WHEN NOT (
              nullif(btrim(COALESCE(lp.legal_name, '')), '') IS NOT NULL
              OR nullif(btrim(COALESCE(lp.registration_number, '')), '') IS NOT NULL
              OR nullif(btrim(COALESCE(lp.vat_number, '')), '') IS NOT NULL
              OR nullif(btrim(COALESCE(lp.tax_id, '')), '') IS NOT NULL
              OR nullif(btrim(COALESCE(lp.registered_address, '')), '') IS NOT NULL
            ) THEN 'empty'
            WHEN lp.confirmed_at IS NOT NULL THEN 'confirmed'
            WHEN nullif(btrim(COALESCE(lp.legal_name, '')), '') IS NOT NULL
                 AND nullif(btrim(COALESCE(lp.registered_address, '')), '') IS NOT NULL THEN 'complete'
            ELSE 'incomplete'
          END
        ),
        'role', CASE WHEN s.owner_id = v_uid THEN 'owner' ELSE m.role END,
        'display_name', COALESCE(m.display_name, 'Owner'),
        'all_locations', CASE WHEN s.owner_id = v_uid THEN true ELSE COALESCE(m.all_locations, false) END,
        'locations', COALESCE((
          SELECT jsonb_agg(
            jsonb_build_object(
              'id', l.id,
              'name', l.name,
              'address', l.address,
              'country', COALESCE(nullif(btrim(l.country), ''), s.country),
              'timezone', l.timezone,
              'effective_timezone', COALESCE(nullif(btrim(l.timezone), ''), s.timezone),
              'contact_phone', l.contact_phone,
              'contact_email', l.contact_email,
              'phone_mode', l.phone_mode,
              'email_mode', l.email_mode,
              'effective_phone', CASE l.phone_mode
                WHEN 'hidden' THEN NULL
                WHEN 'custom' THEN nullif(btrim(l.contact_phone), '')
                ELSE nullif(btrim(s.contact_phone), '')
              END,
              'effective_email', CASE l.email_mode
                WHEN 'hidden' THEN NULL
                WHEN 'custom' THEN nullif(lower(btrim(l.contact_email)), '')
                ELSE nullif(lower(btrim(s.contact_email)), '')
              END,
              'receipt_prefix', l.receipt_prefix,
              'is_default', l.is_default,
              'archived_at', l.archived_at
            )
            ORDER BY l.is_default DESC, l.created_at ASC
          )
          FROM public.shop_locations l
          WHERE l.shop_id = s.id
            AND l.archived_at IS NULL
            AND (
              s.owner_id = v_uid
              OR COALESCE(m.all_locations, false) IS TRUE
              OR EXISTS (
                SELECT 1 FROM public.shop_member_locations sml
                WHERE sml.member_id = m.id AND sml.location_id = l.id
              )
            )
        ), '[]'::jsonb)
      ) AS item
    FROM public.shops s
    LEFT JOIN public.shop_legal_profiles lp
      ON lp.shop_id = s.id
    LEFT JOIN public.shop_members m
      ON m.shop_id = s.id AND m.user_id = v_uid AND m.status = 'active'
    WHERE s.owner_id = v_uid OR m.id IS NOT NULL
  ) sub;

  IF v_user_email IS NOT NULL AND v_email_confirmed IS NOT NULL THEN
    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
        'id', i.id,
        'shop_id', i.shop_id,
        'shop_name', s.shop_name,
        'logo_path', s.logo_path,
        'role', i.role,
        'display_name', i.display_name,
        'all_locations', i.all_locations,
        'location_names', COALESCE((
          SELECT jsonb_agg(l.name ORDER BY l.name)
          FROM public.shop_locations l
          WHERE l.shop_id = i.shop_id
            AND l.archived_at IS NULL
            AND (i.all_locations IS TRUE OR l.id = ANY(i.location_ids))
        ), '[]'::jsonb),
        'expires_at', i.expires_at,
        'created_at', i.created_at
      ) ORDER BY i.created_at DESC
    ), '[]'::jsonb)
    INTO v_pending_invites
    FROM public.shop_invites i
    JOIN public.shops s ON s.id = i.shop_id
    WHERE lower(btrim(i.email)) = v_user_email
      AND i.accepted_at IS NULL
      AND i.revoked_at IS NULL
      AND i.expires_at > now()
      AND s.owner_id IS DISTINCT FROM v_uid
      AND NOT EXISTS (
        SELECT 1 FROM public.shop_members m
        WHERE m.shop_id = i.shop_id
          AND m.user_id = v_uid
          AND (
            m.status IN ('active', 'suspended')
            OR (m.status = 'revoked' AND m.revoked_at IS NOT NULL AND i.created_at <= m.revoked_at)
          )
      );
  END IF;

  RETURN jsonb_build_object(
    'user_id', v_uid,
    'memberships', v_memberships,
    'pending_invites', v_pending_invites
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_business_context() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_business_context() TO authenticated;
