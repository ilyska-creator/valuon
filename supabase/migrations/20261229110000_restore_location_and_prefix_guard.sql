-- ============================================================================
-- Stage 8.9: Restore Archived Locations + Historical Receipt Prefix Protection
--   1. restore_shop_location(p_location_id): Owner-only restore preserving ID,
--      receipt history, contacts, and next_receipt_seq; checks active limit (10);
--      leaves POS terminals deactivated; logs location_restored to shop_audit_log.
--   2. create_shop_location: detects archived location owning requested prefix
--      and raises PREFIX_BELONGS_TO_ARCHIVED_LOCATION with JSON detail for UI prompt.
--   3. update_shop_location: locks receipt_prefix once any receipt with a prefix
--      has been issued at that location (PREFIX_LOCKED_AFTER_RECEIPTS), and checks
--      archived prefix conflict when assigning a new prefix.
-- ============================================================================

-- 1. Restore archived location (Owner only)
CREATE OR REPLACE FUNCTION public.restore_shop_location(p_location_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_loc public.shop_locations%rowtype;
  v_active_count integer;
  v_actor record;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;

  SELECT * INTO v_loc FROM public.shop_locations WHERE id = p_location_id FOR UPDATE;
  IF NOT FOUND OR NOT public.is_shop_owner(v_loc.shop_id, v_uid) THEN
    RAISE EXCEPTION 'LOCATION_NOT_FOUND_OR_FORBIDDEN';
  END IF;

  IF v_loc.archived_at IS NULL THEN
    RETURN to_jsonb(v_loc);
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('shop_locations:' || v_loc.shop_id::text));

  SELECT count(*) INTO v_active_count
  FROM public.shop_locations
  WHERE shop_id = v_loc.shop_id AND archived_at IS NULL;

  IF v_active_count >= 10 THEN
    RAISE EXCEPTION 'LOCATION_LIMIT_REACHED';
  END IF;

  -- Restore location: preserves id, next_receipt_seq, receipt_prefix, contacts, and receipt history.
  -- POS terminals remain deactivated until explicitly re-enabled by Owner/Manager.
  UPDATE public.shop_locations
  SET archived_at = NULL
  WHERE id = v_loc.id
  RETURNING * INTO v_loc;

  SELECT actor_role, actor_name INTO v_actor
  FROM public.resolve_shop_actor_info(v_loc.shop_id, v_uid) LIMIT 1;

  INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
  VALUES (
    v_loc.shop_id, v_uid, COALESCE(v_actor.actor_name, 'Owner'), 'owner',
    'location_restored', 'location', v_loc.id::text,
    jsonb_build_object(
      'name', v_loc.name,
      'receipt_prefix', v_loc.receipt_prefix,
      'next_receipt_seq', v_loc.next_receipt_seq
    )
  );

  RETURN to_jsonb(v_loc);
END;
$$;

REVOKE ALL ON FUNCTION public.restore_shop_location(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.restore_shop_location(uuid) TO authenticated;

-- 2. create_shop_location: detect archived location owning requested receipt_prefix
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
  v_conflict public.shop_locations%rowtype;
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

  IF v_prefix IS NOT NULL THEN
    SELECT * INTO v_conflict
    FROM public.shop_locations
    WHERE shop_id = p_shop_id
      AND upper(receipt_prefix) = v_prefix
      AND archived_at IS NOT NULL
    LIMIT 1;

    IF FOUND THEN
      RAISE EXCEPTION 'PREFIX_BELONGS_TO_ARCHIVED_LOCATION'
        USING DETAIL = jsonb_build_object(
          'id', v_conflict.id,
          'name', v_conflict.name,
          'receipt_prefix', v_conflict.receipt_prefix,
          'next_receipt_seq', v_conflict.next_receipt_seq,
          'archived_at', v_conflict.archived_at
        )::text;
    END IF;
  END IF;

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

-- 3. update_shop_location: protect historical receipt_prefix once used + archived conflict check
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
  v_conflict public.shop_locations%rowtype;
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

  -- Historical prefix protection: once any prefixed receipt has been issued, disallow changing/clearing prefix
  IF v_old.receipt_prefix IS NOT NULL AND v_old.receipt_prefix IS DISTINCT FROM v_prefix THEN
    IF COALESCE(v_old.next_receipt_seq, 1) > 1
       OR EXISTS (
         SELECT 1 FROM public.business_receipts br
         WHERE br.shop_id = v_old.shop_id
           AND br.location_id = v_old.id
           AND br.location_receipt_code IS NOT NULL
       ) THEN
      RAISE EXCEPTION 'PREFIX_LOCKED_AFTER_RECEIPTS';
    END IF;
  END IF;

  IF v_prefix IS NOT NULL AND v_old.receipt_prefix IS DISTINCT FROM v_prefix THEN
    SELECT * INTO v_conflict
    FROM public.shop_locations
    WHERE shop_id = v_old.shop_id
      AND id <> v_old.id
      AND upper(receipt_prefix) = v_prefix
      AND archived_at IS NOT NULL
    LIMIT 1;

    IF FOUND THEN
      RAISE EXCEPTION 'PREFIX_BELONGS_TO_ARCHIVED_LOCATION'
        USING DETAIL = jsonb_build_object(
          'id', v_conflict.id,
          'name', v_conflict.name,
          'receipt_prefix', v_conflict.receipt_prefix,
          'next_receipt_seq', v_conflict.next_receipt_seq,
          'archived_at', v_conflict.archived_at
        )::text;
    END IF;
  END IF;

  IF p_timezone IS NULL THEN
    v_next_tz := v_old.timezone;
  ELSIF v_tz IS NULL THEN
    v_next_tz := NULL;
  ELSE
    IF char_length(v_tz) > 80 OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = v_tz) THEN
      RAISE EXCEPTION 'INVALID_TIMEZONE';
    END IF;
    v_next_tz := v_tz;
  END IF;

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
