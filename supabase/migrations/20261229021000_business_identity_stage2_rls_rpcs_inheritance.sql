-- Business Identity & Locations — Stage 2: RLS, Contact Inheritance, resolve_shop_receipt_profile, and RPCs
-- Strictly enforces:
--   - Private legal contacts are NEVER exposed to managers/cashiers or public receipt profiles/snapshots.
--   - Tri-state location contact inheritance: inherit | custom | hidden (hidden NEVER falls back).
--   - Single canonical signatures (no PostgREST overload ambiguity).

-- 1. RLS on public.shop_legal_profiles (Owner-only)
ALTER TABLE public.shop_legal_profiles ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.shop_legal_profiles FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE ON TABLE public.shop_legal_profiles TO authenticated;

DROP POLICY IF EXISTS "shop_legal_profiles_owner_select" ON public.shop_legal_profiles;
CREATE POLICY "shop_legal_profiles_owner_select"
  ON public.shop_legal_profiles
  FOR SELECT
  TO authenticated
  USING (public.is_shop_owner(shop_id, (SELECT auth.uid())));

DROP POLICY IF EXISTS "shop_legal_profiles_owner_insert" ON public.shop_legal_profiles;
CREATE POLICY "shop_legal_profiles_owner_insert"
  ON public.shop_legal_profiles
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_shop_owner(shop_id, (SELECT auth.uid())));

DROP POLICY IF EXISTS "shop_legal_profiles_owner_update" ON public.shop_legal_profiles;
CREATE POLICY "shop_legal_profiles_owner_update"
  ON public.shop_legal_profiles
  FOR UPDATE
  TO authenticated
  USING (public.is_shop_owner(shop_id, (SELECT auth.uid())))
  WITH CHECK (public.is_shop_owner(shop_id, (SELECT auth.uid())));

-- 2. Single source of truth for resolved public seller & location receipt profile
CREATE OR REPLACE FUNCTION public.resolve_shop_receipt_profile(
  p_shop_id uuid,
  p_location_id uuid DEFAULT NULL
)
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
  v_loc public.shop_locations%rowtype;
  v_has_legal boolean := false;
  v_public_phone text;
  v_public_email text;
  v_address text;
  v_country text;
  v_timezone text;
  v_legal_public jsonb;
  v_seller_snapshot jsonb;
BEGIN
  SELECT * INTO v_shop FROM public.shops WHERE id = p_shop_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SHOP_NOT_FOUND_OR_FORBIDDEN';
  END IF;

  IF p_location_id IS NOT NULL THEN
    SELECT * INTO v_loc
    FROM public.shop_locations
    WHERE id = p_location_id
      AND shop_id = p_shop_id
      AND archived_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'LOCATION_NOT_FOUND_OR_ARCHIVED';
    END IF;
  ELSE
    SELECT * INTO v_loc
    FROM public.shop_locations
    WHERE shop_id = p_shop_id
      AND archived_at IS NULL
    ORDER BY is_default DESC, created_at ASC
    LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'LOCATION_NOT_FOUND_OR_ARCHIVED';
    END IF;
  END IF;

  -- If called by an authenticated user (e.g. receipt preview), verify access to this shop/location
  IF v_uid IS NOT NULL THEN
    IF NOT public.is_shop_owner(p_shop_id, v_uid)
       AND NOT public.user_can_access_location(p_shop_id, v_loc.id, v_uid) THEN
      RAISE EXCEPTION 'SHOP_NOT_FOUND_OR_FORBIDDEN';
    END IF;
  END IF;

  SELECT * INTO v_legal FROM public.shop_legal_profiles WHERE shop_id = p_shop_id;
  v_has_legal := FOUND;

  -- Strict tri-state contact inheritance: hidden NEVER falls back to business contact
  v_public_phone := CASE v_loc.phone_mode
    WHEN 'hidden' THEN NULL
    WHEN 'custom' THEN nullif(btrim(v_loc.contact_phone), '')
    ELSE nullif(btrim(v_shop.contact_phone), '')
  END;

  v_public_email := CASE v_loc.email_mode
    WHEN 'hidden' THEN NULL
    WHEN 'custom' THEN nullif(lower(btrim(v_loc.contact_email)), '')
    ELSE nullif(lower(btrim(v_shop.contact_email)), '')
  END;

  v_address := COALESCE(nullif(btrim(v_loc.address), ''), nullif(btrim(v_shop.address), ''));
  v_country := COALESCE(nullif(btrim(v_loc.country), ''), nullif(btrim(v_shop.country), ''));
  v_timezone := COALESCE(nullif(btrim(v_loc.timezone), ''), nullif(btrim(v_shop.timezone), ''));

  -- Strictly public legal metadata only (NEVER includes private legal contact_phone or contact_email)
  v_legal_public := jsonb_build_object(
    'business_type', CASE WHEN v_has_legal THEN v_legal.business_type ELSE NULL END,
    'name', CASE WHEN v_has_legal THEN nullif(btrim(v_legal.legal_name), '') ELSE NULL END,
    'registration_number', CASE WHEN v_has_legal THEN nullif(btrim(v_legal.registration_number), '') ELSE NULL END,
    'tax_id', CASE WHEN v_has_legal THEN nullif(btrim(v_legal.tax_id), '') ELSE NULL END,
    'vat_number', CASE WHEN v_has_legal THEN nullif(btrim(v_legal.vat_number), '') ELSE NULL END,
    'registration_country', CASE WHEN v_has_legal THEN nullif(btrim(v_legal.registration_country), '') ELSE NULL END,
    'registered_address', CASE WHEN v_has_legal THEN nullif(btrim(v_legal.registered_address), '') ELSE NULL END
  );

  v_seller_snapshot := jsonb_build_object(
    'version', 1,
    'business', jsonb_build_object(
      'name', v_shop.shop_name,
      'country', v_shop.country,
      'currency', v_shop.currency,
      'website', nullif(btrim(v_shop.website), '')
    ),
    'legal', v_legal_public,
    'location', jsonb_build_object(
      'id', v_loc.id,
      'name', v_loc.name,
      'address', v_address,
      'country', v_country,
      'phone', v_public_phone,
      'email', v_public_email,
      'phone_mode', v_loc.phone_mode,
      'email_mode', v_loc.email_mode,
      'timezone', v_timezone
    )
  );

  RETURN jsonb_build_object(
    'shop_id', v_shop.id,
    'location_id', v_loc.id,
    'business_name', v_shop.shop_name,
    'location_name', v_loc.name,
    'address', v_address,
    'public_phone', v_public_phone,
    'public_email', v_public_email,
    'phone_mode', v_loc.phone_mode,
    'email_mode', v_loc.email_mode,
    'website', nullif(btrim(v_shop.website), ''),
    'country', v_country,
    'currency', v_shop.currency,
    'timezone', v_timezone,
    'warranty_terms', v_shop.warranty_terms,
    'default_vat_rate', v_shop.default_vat_rate,
    'logo_path', v_shop.logo_path,
    'legacy_tax_id', v_shop.tax_id,
    'legal', v_legal_public,
    'seller_snapshot', v_seller_snapshot
  );
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_shop_receipt_profile(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_shop_receipt_profile(uuid, uuid) TO authenticated, service_role;

-- 3. Owner-only RPC to read full legal profile (including private legal contacts)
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
    'updated_at', v_legal.updated_at,
    'profile_completion', jsonb_build_object(
      'has_business_details', (nullif(btrim(COALESCE(v_shop.shop_name, '')), '') IS NOT NULL AND nullif(btrim(COALESCE(v_shop.country, '')), '') IS NOT NULL),
      'has_store_location', v_has_location,
      'has_legal_info', v_has_legal_info,
      'has_contact_details', v_has_contacts,
      'legal_confirmed', (v_legal.confirmed_at IS NOT NULL)
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_shop_legal_profile(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_shop_legal_profile(uuid) TO authenticated;

-- 4. Owner-only RPC to update Business Profile (shops) with audit logging
CREATE OR REPLACE FUNCTION public.update_shop_business_profile(
  p_shop_id uuid,
  p_shop_name text,
  p_country text,
  p_currency text,
  p_contact_phone text DEFAULT NULL,
  p_contact_email text DEFAULT NULL,
  p_website text DEFAULT NULL,
  p_timezone text DEFAULT NULL,
  p_default_vat_rate numeric DEFAULT NULL,
  p_warranty_terms text DEFAULT NULL,
  p_require_pass_for_refund boolean DEFAULT NULL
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
  v_name text := btrim(COALESCE(p_shop_name, ''));
  v_country text := nullif(upper(btrim(COALESCE(p_country, ''))), '');
  v_currency text := upper(btrim(COALESCE(p_currency, '')));
  v_phone text := nullif(btrim(COALESCE(p_contact_phone, '')), '');
  v_email text := nullif(lower(btrim(COALESCE(p_contact_email, ''))), '');
  v_website text := nullif(btrim(COALESCE(p_website, '')), '');
  v_tz text := nullif(btrim(COALESCE(p_timezone, '')), '');
  v_warranty text := nullif(btrim(COALESCE(p_warranty_terms, '')), '');
  v_actor record;
  v_contacts_changed boolean;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;
  IF NOT public.is_shop_owner(p_shop_id, v_uid) THEN RAISE EXCEPTION 'SHOP_NOT_FOUND_OR_FORBIDDEN'; END IF;

  SELECT * INTO v_old FROM public.shops WHERE id = p_shop_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SHOP_NOT_FOUND_OR_FORBIDDEN'; END IF;

  IF char_length(v_name) < 1 OR char_length(v_name) > 120 THEN RAISE EXCEPTION 'INVALID_SHOP_NAME'; END IF;
  IF v_country IS NULL OR char_length(v_country) > 10 THEN RAISE EXCEPTION 'INVALID_COUNTRY'; END IF;
  IF char_length(v_currency) < 3 OR char_length(v_currency) > 10 THEN RAISE EXCEPTION 'INVALID_CURRENCY'; END IF;
  IF v_email IS NOT NULL AND v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN RAISE EXCEPTION 'INVALID_CONTACT_EMAIL'; END IF;
  IF v_website IS NOT NULL AND char_length(v_website) > 255 THEN RAISE EXCEPTION 'INVALID_WEBSITE'; END IF;
  IF v_tz IS NOT NULL AND char_length(v_tz) > 80 THEN RAISE EXCEPTION 'INVALID_TIMEZONE'; END IF;
  IF p_default_vat_rate IS NOT NULL AND (p_default_vat_rate < 0 OR p_default_vat_rate > 100) THEN
    RAISE EXCEPTION 'INVALID_VAT_RATE';
  END IF;
  IF v_warranty IS NOT NULL AND char_length(v_warranty) > 350 THEN RAISE EXCEPTION 'INVALID_WARRANTY_TERMS'; END IF;

  UPDATE public.shops
  SET
    shop_name = v_name,
    country = v_country,
    currency = v_currency,
    contact_phone = v_phone,
    contact_email = v_email,
    website = v_website,
    timezone = v_tz,
    default_vat_rate = COALESCE(p_default_vat_rate, default_vat_rate),
    warranty_terms = CASE WHEN p_warranty_terms IS NULL THEN warranty_terms ELSE v_warranty END,
    require_pass_for_refund = COALESCE(p_require_pass_for_refund, require_pass_for_refund)
  WHERE id = p_shop_id
  RETURNING * INTO v_new;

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

REVOKE ALL ON FUNCTION public.update_shop_business_profile(uuid, text, text, text, text, text, text, text, numeric, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_shop_business_profile(uuid, text, text, text, text, text, text, text, numeric, text, boolean) TO authenticated;

-- 5. Owner-only RPC to update Legal Profile (with granular audit events, never logging raw private contacts)
CREATE OR REPLACE FUNCTION public.update_shop_legal_profile(
  p_shop_id uuid,
  p_business_type text DEFAULT NULL,
  p_legal_name text DEFAULT NULL,
  p_registration_number text DEFAULT NULL,
  p_tax_id text DEFAULT NULL,
  p_vat_number text DEFAULT NULL,
  p_registration_country text DEFAULT NULL,
  p_registered_address text DEFAULT NULL,
  p_phone_mode text DEFAULT 'inherit',
  p_contact_phone text DEFAULT NULL,
  p_email_mode text DEFAULT 'inherit',
  p_contact_email text DEFAULT NULL,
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
  v_type text := nullif(lower(btrim(COALESCE(p_business_type, ''))), '');
  v_legal_name text := nullif(btrim(COALESCE(p_legal_name, '')), '');
  v_reg_no text := nullif(btrim(COALESCE(p_registration_number, '')), '');
  v_tax_id text := nullif(btrim(COALESCE(p_tax_id, '')), '');
  v_vat_no text := nullif(btrim(COALESCE(p_vat_number, '')), '');
  v_reg_country text := nullif(upper(btrim(COALESCE(p_registration_country, ''))), '');
  v_reg_addr text := nullif(btrim(COALESCE(p_registered_address, '')), '');
  v_phone_mode text := lower(btrim(COALESCE(p_phone_mode, 'inherit')));
  v_email_mode text := lower(btrim(COALESCE(p_email_mode, 'inherit')));
  v_phone text := nullif(btrim(COALESCE(p_contact_phone, '')), '');
  v_email text := nullif(lower(btrim(COALESCE(p_contact_email, ''))), '');
  v_actor record;
  v_logged boolean := false;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;
  IF NOT public.is_shop_owner(p_shop_id, v_uid) THEN RAISE EXCEPTION 'SHOP_NOT_FOUND_OR_FORBIDDEN'; END IF;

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
  IF v_email IS NOT NULL AND v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN RAISE EXCEPTION 'INVALID_CONTACT_EMAIL'; END IF;

  SELECT * INTO v_old FROM public.shop_legal_profiles WHERE shop_id = p_shop_id FOR UPDATE;
  v_had_old := FOUND;

  INSERT INTO public.shop_legal_profiles (
    shop_id, business_type, legal_name, registration_number, tax_id, vat_number,
    registration_country, registered_address, phone_mode, contact_phone, email_mode, contact_email, confirmed_at
  ) VALUES (
    p_shop_id, v_type, v_legal_name, v_reg_no, v_tax_id, v_vat_no,
    v_reg_country, v_reg_addr, v_phone_mode, v_phone, v_email_mode, v_email,
    CASE WHEN p_confirm IS TRUE THEN now() ELSE NULL END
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
    confirmed_at = CASE
      WHEN p_confirm IS TRUE THEN now()
      ELSE public.shop_legal_profiles.confirmed_at
    END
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

REVOKE ALL ON FUNCTION public.update_shop_legal_profile(uuid, text, text, text, text, text, text, text, text, text, text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_shop_legal_profile(uuid, text, text, text, text, text, text, text, text, text, text, text, boolean) TO authenticated;

-- 6. Extend create_shop_location and update_shop_location (drop old overloads so only 1 canonical signature exists)
DROP FUNCTION IF EXISTS public.create_shop_location(uuid, text, text, text, text, text);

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
  IF v_tz IS NOT NULL AND char_length(v_tz) > 80 THEN RAISE EXCEPTION 'INVALID_TIMEZONE'; END IF;

  -- Backwards-compatible default inference when mode is omitted by legacy callers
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

DROP FUNCTION IF EXISTS public.update_shop_location(uuid, text, text, text, text, text, boolean);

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
  IF v_tz IS NOT NULL AND char_length(v_tz) > 80 THEN RAISE EXCEPTION 'INVALID_TIMEZONE'; END IF;

  -- Backwards-compatible mode inference when omitted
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
    timezone = CASE WHEN p_timezone IS NULL THEN timezone ELSE v_tz END,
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

-- 7. Update get_my_business_context to include new business/location fields and public legal_summary (ZERO private legal contacts!)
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
          'legal_confirmed', (lp.confirmed_at IS NOT NULL)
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
              'timezone', COALESCE(nullif(btrim(l.timezone), ''), s.timezone),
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
