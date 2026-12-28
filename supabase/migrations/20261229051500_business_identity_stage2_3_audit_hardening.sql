-- Business Identity & Locations — Stage 2.3: Audit Hardening
-- 1. Restrict authenticated direct UPDATE on public.shops strictly to (logo_path, onboarding_state)
--    so country/currency/tax_id/profile changes MUST go through audited RPCs.
-- 2. Scrub shop_locations PII & shops.website in gdpr_prepare_account_deletion (anonymization branch)
--    and reset shop_legal_profiles modes to 'inherit'.
-- 3. Prevent no-op audit log spam in update_shop_legal_profile when nothing actually changed.
-- 4. Expose has_receipts boolean on shop in get_my_business_context() for reliable UI region-lock.

-- 1. Narrow authenticated UPDATE privilege on public.shops
REVOKE UPDATE ON TABLE public.shops FROM authenticated;
GRANT UPDATE (logo_path, onboarding_state) ON TABLE public.shops TO authenticated;

-- 2. Harden gdpr_prepare_account_deletion: scrub shops.website, shop_locations PII, and reset legal modes
CREATE OR REPLACE FUNCTION public.gdpr_prepare_account_deletion(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_email text;
  v_phone text;
  v_phone_verified boolean := false;
  v_tg_chat_id bigint;
  v_tg_lang text := 'en';
  v_receipt_paths text[] := ARRAY[]::text[];
  v_shop_logo_paths text[] := ARRAY[]::text[];
  v_shop_action text := 'none';
  v_shop record;
  v_shop_receipt_count bigint;
  v_rec record;
  v_att jsonb;
  v_att_path text;
BEGIN
  PERFORM set_config('valuon.gdpr_erasure', 'on', true);

  SELECT NULLIF(btrim(email), '') INTO v_email FROM auth.users WHERE id = p_user_id;

  SELECT
    NULLIF(btrim(phone), ''),
    COALESCE(phone_verified, false),
    telegram_chat_id,
    COALESCE(NULLIF(btrim(telegram_lang), ''), 'en')
  INTO v_phone, v_phone_verified, v_tg_chat_id, v_tg_lang
  FROM public.profiles WHERE id = p_user_id;

  v_phone_verified := COALESCE(v_phone_verified, false);
  v_tg_lang := COALESCE(v_tg_lang, 'en');

  FOR v_rec IN
    SELECT file_path, attachments FROM public.receipts WHERE user_id = p_user_id
  LOOP
    IF v_rec.file_path IS NOT NULL AND btrim(v_rec.file_path) <> '' THEN
      v_receipt_paths := array_append(v_receipt_paths, btrim(v_rec.file_path));
    END IF;
    IF jsonb_typeof(v_rec.attachments) = 'array' THEN
      FOR v_att IN SELECT value FROM jsonb_array_elements(v_rec.attachments)
      LOOP
        v_att_path := COALESCE(NULLIF(btrim(v_att->>'path'), ''), NULLIF(btrim(v_att->>'file_path'), ''));
        IF v_att_path IS NOT NULL THEN
          v_receipt_paths := array_append(v_receipt_paths, v_att_path);
        END IF;
      END LOOP;
    END IF;
  END LOOP;

  UPDATE public.shop_invites
  SET revoked_at = now()
  WHERE invited_by = p_user_id
    AND accepted_at IS NULL
    AND revoked_at IS NULL;

  UPDATE public.shop_audit_log
  SET actor_id = NULL, actor_name = 'Former user'
  WHERE actor_id = p_user_id;

  DELETE FROM public.shop_members WHERE user_id = p_user_id;

  UPDATE public.business_receipts
  SET issued_by_user_id = NULL, issued_by_name = 'Former staff'
  WHERE issued_by_user_id = p_user_id;

  FOR v_shop IN
    SELECT id, logo_path FROM public.shops WHERE owner_id = p_user_id
  LOOP
    DELETE FROM public.shop_invites WHERE shop_id = v_shop.id;
    DELETE FROM public.shop_members WHERE shop_id = v_shop.id;

    SELECT count(*) INTO v_shop_receipt_count
    FROM public.business_receipts WHERE shop_id = v_shop.id;

    IF v_shop_receipt_count = 0 THEN
      UPDATE public.receipts SET shop_id = NULL WHERE shop_id = v_shop.id;
      DELETE FROM public.pos_terminals WHERE shop_id = v_shop.id;
      DELETE FROM public.shop_audit_log WHERE shop_id = v_shop.id;
      DELETE FROM public.shops WHERE id = v_shop.id;

      IF v_shop.logo_path IS NOT NULL AND btrim(v_shop.logo_path) <> '' THEN
        v_shop_logo_paths := array_append(v_shop_logo_paths, btrim(v_shop.logo_path));
      END IF;
      v_shop_action := 'deleted';
    ELSE
      DELETE FROM public.shop_products WHERE shop_id = v_shop.id;
      UPDATE public.pos_terminals SET is_active = false WHERE shop_id = v_shop.id;
      UPDATE public.shop_locations
      SET contact_phone = NULL, contact_email = NULL, phone_mode = 'hidden', email_mode = 'hidden'
      WHERE shop_id = v_shop.id;
      UPDATE public.shop_legal_profiles
      SET contact_phone = NULL, contact_email = NULL, phone_mode = 'inherit', email_mode = 'inherit'
      WHERE shop_id = v_shop.id;
      UPDATE public.shops
      SET owner_id = NULL, private_key = NULL, contact_email = NULL, contact_phone = NULL, website = NULL
      WHERE id = v_shop.id;
      v_shop_action := 'anonymized';
    END IF;
  END LOOP;

  UPDATE public.receipt_events SET actor_id = NULL WHERE actor_id = p_user_id;

  UPDATE public.business_receipts
  SET
    customer_user_id = NULL,
    customer_email = NULL,
    customer_phone = NULL,
    claim_token = NULL,
    claim_expires_at = NULL
  WHERE customer_user_id = p_user_id
     OR (
       customer_user_id IS NULL
       AND (
         (v_email IS NOT NULL AND lower(btrim(customer_email)) = lower(v_email))
         OR (v_phone_verified IS TRUE AND v_phone IS NOT NULL AND customer_phone = v_phone)
       )
     );

  DELETE FROM public.telegram_login_tokens
  WHERE user_id = p_user_id
     OR (v_tg_chat_id IS NOT NULL AND telegram_chat_id = v_tg_chat_id);

  IF v_email IS NOT NULL THEN
    UPDATE public.notifications
    SET payload = payload - 'customer_email'
    WHERE type = 'receipt_claimed'
      AND payload ? 'customer_email'
      AND lower(btrim(payload->>'customer_email')) = lower(v_email);
  END IF;

  DELETE FROM public.items WHERE user_id = p_user_id;

  RETURN jsonb_build_object(
    'receipt_paths', to_jsonb(v_receipt_paths),
    'shop_logo_paths', to_jsonb(v_shop_logo_paths),
    'telegram_chat_id', v_tg_chat_id,
    'telegram_lang', v_tg_lang,
    'shop_action', v_shop_action
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.gdpr_prepare_account_deletion(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gdpr_prepare_account_deletion(uuid) TO service_role;

-- 3. Fix no-op audit spam in update_shop_legal_profile (only log if at least one field or confirmation actually changed)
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
    WHEN p_confirm IS TRUE THEN
      CASE WHEN v_had_old AND NOT v_material_changed AND v_old.confirmed_at IS NOT NULL THEN v_old.confirmed_at ELSE now() END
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

-- 4. Expose has_receipts on shop in get_my_business_context()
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
          'plan', s.plan,
          'has_receipts', EXISTS (SELECT 1 FROM public.business_receipts br WHERE br.shop_id = s.id)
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
