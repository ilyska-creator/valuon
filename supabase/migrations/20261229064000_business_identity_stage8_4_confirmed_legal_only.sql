-- ============================================================================
-- Business Identity & Locations — Stage 8.4:
--   Include legal details in seller_snapshot ONLY when explicitly confirmed
--   by the shop owner (shop_legal_profiles.confirmed_at IS NOT NULL).
--   Never blocks normal warranty receipt issuance when unconfirmed/empty.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.resolve_shop_receipt_profile(
  p_shop_id uuid,
  p_location_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_shop public.shops%rowtype;
  v_legal public.shop_legal_profiles%rowtype;
  v_loc public.shop_locations%rowtype;
  v_has_legal boolean := false;
  v_legal_confirmed boolean := false;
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

  IF v_uid IS NOT NULL THEN
    IF NOT public.is_shop_owner(p_shop_id, v_uid)
       AND NOT public.user_can_access_location(p_shop_id, v_loc.id, v_uid) THEN
      RAISE EXCEPTION 'SHOP_NOT_FOUND_OR_FORBIDDEN';
    END IF;
  END IF;

  SELECT * INTO v_legal FROM public.shop_legal_profiles WHERE shop_id = p_shop_id;
  v_has_legal := FOUND;
  v_legal_confirmed := v_has_legal AND (v_legal.confirmed_at IS NOT NULL);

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

  -- Legal details appear in seller_snapshot ONLY when explicitly confirmed by owner (confirmed_at IS NOT NULL).
  -- Never includes private legal contact_phone or contact_email.
  v_legal_public := CASE WHEN v_legal_confirmed THEN
    jsonb_build_object(
      'business_type', v_legal.business_type,
      'name', nullif(btrim(v_legal.legal_name), ''),
      'registration_number', nullif(btrim(v_legal.registration_number), ''),
      'tax_id', nullif(btrim(v_legal.tax_id), ''),
      'vat_number', nullif(btrim(v_legal.vat_number), ''),
      'registration_country', nullif(btrim(v_legal.registration_country), ''),
      'registered_address', nullif(btrim(v_legal.registered_address), '')
    )
  ELSE NULL::jsonb END;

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
    'legal_confirmed', v_legal_confirmed,
    'legal', v_legal_public,
    'seller_snapshot', v_seller_snapshot
  );
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_shop_receipt_profile(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_shop_receipt_profile(uuid, uuid) TO authenticated, service_role;
