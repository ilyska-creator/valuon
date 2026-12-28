-- Patch 1e: Archive orphaned-staff guard, unified manager RLS + revoke_shop_invite scoping,
-- inviter GDPR deletion handling, and provision_shop_defaults privilege lock-down.

-- ============================================================================
-- 1. Remove public EXECUTE privilege on trigger function provision_shop_defaults
-- ============================================================================
REVOKE ALL ON FUNCTION public.provision_shop_defaults() FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 2. Block archiving a location if active staff would be left with 0 locations
-- ============================================================================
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
    jsonb_build_object('name', v_loc.name, 'new_default_location_id', v_other_id)
  );

  RETURN to_jsonb(v_loc);
END;
$$;

-- ============================================================================
-- 3. Unified manager location-scoping for RLS (shop_members, shop_member_locations,
--    shop_invites) and revoke_shop_invite
-- ============================================================================
CREATE OR REPLACE FUNCTION public.manager_can_view_member(
  p_shop_id uuid,
  p_member_id uuid,
  p_member_role text,
  p_user_id uuid DEFAULT auth.uid()
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_caller uuid := auth.uid();
  v_mgr_all_locs boolean := false;
  v_mgr_locs uuid[];
BEGIN
  IF p_user_id IS NULL THEN RETURN false; END IF;
  IF v_caller IS NOT NULL AND p_user_id IS DISTINCT FROM v_caller THEN RETURN false; END IF;
  IF p_member_role <> 'cashier' THEN RETURN false; END IF;

  SELECT m.all_locations INTO v_mgr_all_locs
  FROM public.shop_members m
  WHERE m.shop_id = p_shop_id
    AND m.user_id = p_user_id
    AND m.role = 'manager'
    AND m.status = 'active'
  LIMIT 1;

  IF NOT FOUND THEN RETURN false; END IF;
  IF v_mgr_all_locs IS TRUE THEN RETURN true; END IF;

  v_mgr_locs := public.get_user_shop_location_ids(p_shop_id, p_user_id);
  RETURN EXISTS (
    SELECT 1 FROM public.shop_member_locations sml
    WHERE sml.member_id = p_member_id
      AND sml.location_id = ANY(v_mgr_locs)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.manager_can_view_member(uuid, uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.manager_can_view_member(uuid, uuid, text, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.manager_can_view_invite(
  p_shop_id uuid,
  p_invite_role text,
  p_all_locations boolean,
  p_location_ids uuid[],
  p_user_id uuid DEFAULT auth.uid()
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_caller uuid := auth.uid();
  v_mgr_all_locs boolean := false;
  v_mgr_locs uuid[];
BEGIN
  IF p_user_id IS NULL THEN RETURN false; END IF;
  IF v_caller IS NOT NULL AND p_user_id IS DISTINCT FROM v_caller THEN RETURN false; END IF;
  IF p_invite_role <> 'cashier' THEN RETURN false; END IF;

  SELECT m.all_locations INTO v_mgr_all_locs
  FROM public.shop_members m
  WHERE m.shop_id = p_shop_id
    AND m.user_id = p_user_id
    AND m.role = 'manager'
    AND m.status = 'active'
  LIMIT 1;

  IF NOT FOUND THEN RETURN false; END IF;
  IF v_mgr_all_locs IS TRUE THEN RETURN true; END IF;
  IF p_all_locations IS TRUE THEN RETURN false; END IF;

  v_mgr_locs := public.get_user_shop_location_ids(p_shop_id, p_user_id);
  RETURN COALESCE(p_location_ids, ARRAY[]::uuid[]) && v_mgr_locs;
END;
$$;

REVOKE ALL ON FUNCTION public.manager_can_view_invite(uuid, text, boolean, uuid[], uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.manager_can_view_invite(uuid, text, boolean, uuid[], uuid) TO authenticated, service_role;

DROP POLICY IF EXISTS shop_members_select ON public.shop_members;
CREATE POLICY shop_members_select ON public.shop_members
  FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR public.is_shop_owner(shop_id, (SELECT auth.uid()))
    OR public.manager_can_view_member(shop_id, id, role, (SELECT auth.uid()))
  );

DROP POLICY IF EXISTS shop_member_locations_select ON public.shop_member_locations;
CREATE POLICY shop_member_locations_select ON public.shop_member_locations
  FOR SELECT TO authenticated
  USING (
    public.is_shop_owner(shop_id, (SELECT auth.uid()))
    OR EXISTS (
      SELECT 1 FROM public.shop_members m
      WHERE m.id = shop_member_locations.member_id
        AND (
          m.user_id = (SELECT auth.uid())
          OR public.manager_can_view_member(m.shop_id, m.id, m.role, (SELECT auth.uid()))
        )
    )
  );

DROP POLICY IF EXISTS shop_invites_select ON public.shop_invites;
CREATE POLICY shop_invites_select ON public.shop_invites
  FOR SELECT TO authenticated
  USING (
    public.is_shop_owner(shop_id, (SELECT auth.uid()))
    OR public.manager_can_view_invite(shop_id, role, all_locations, location_ids, (SELECT auth.uid()))
  );

CREATE OR REPLACE FUNCTION public.revoke_shop_invite(p_invite_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_inv public.shop_invites%rowtype;
  v_actor record;
  v_mgr_all_locs boolean := false;
  v_mgr_locs uuid[];
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;

  SELECT * INTO v_inv FROM public.shop_invites WHERE id = p_invite_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'INVITE_NOT_FOUND'; END IF;

  SELECT actor_role, actor_name INTO v_actor
  FROM public.resolve_shop_actor_info(v_inv.shop_id, v_uid) LIMIT 1;

  IF v_actor.actor_role IS NULL OR v_actor.actor_role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  IF v_actor.actor_role = 'manager' THEN
    IF v_inv.role <> 'cashier' THEN
      RAISE EXCEPTION 'FORBIDDEN';
    END IF;
    SELECT COALESCE(m.all_locations, false) INTO v_mgr_all_locs
    FROM public.shop_members m
    WHERE m.shop_id = v_inv.shop_id AND m.user_id = v_uid AND m.status = 'active'
    LIMIT 1;
    IF NOT v_mgr_all_locs THEN
      v_mgr_locs := public.get_user_shop_location_ids(v_inv.shop_id, v_uid);
      IF v_inv.all_locations IS TRUE OR NOT (COALESCE(v_inv.location_ids, ARRAY[]::uuid[]) <@ v_mgr_locs) THEN
        RAISE EXCEPTION 'FORBIDDEN_CROSS_LOCATION_INVITE';
      END IF;
    END IF;
  END IF;

  UPDATE public.shop_invites SET revoked_at = COALESCE(revoked_at, now())
  WHERE id = v_inv.id RETURNING * INTO v_inv;

  INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
  VALUES (
    v_inv.shop_id, v_uid, COALESCE(v_actor.actor_name, 'Owner'), v_actor.actor_role,
    'invite_revoked', 'invite', v_inv.id::text,
    jsonb_build_object('display_name', v_inv.display_name, 'role', v_inv.role)
  );

  RETURN jsonb_build_object('id', v_inv.id, 'revoked_at', v_inv.revoked_at);
END;
$$;

-- ============================================================================
-- 4. Inviter GDPR account deletion: auto-revoke open invites + reject NULL inviter
-- ============================================================================
CREATE OR REPLACE FUNCTION public.gdpr_prepare_account_deletion(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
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

  -- Revoke any open invites created by this user before deleting their account
  UPDATE public.shop_invites
  SET revoked_at = now()
  WHERE invited_by = p_user_id
    AND accepted_at IS NULL
    AND revoked_at IS NULL;

  -- Anonymize audit log actor references before auth.users deletion
  UPDATE public.shop_audit_log
  SET actor_id = NULL, actor_name = 'Former user'
  WHERE actor_id = p_user_id;

  -- Detach user from any shop where they are a staff member
  DELETE FROM public.shop_members WHERE user_id = p_user_id;

  -- Anonymize staff issuer reference on receipts they issued
  UPDATE public.business_receipts
  SET issued_by_user_id = NULL, issued_by_name = 'Former staff'
  WHERE issued_by_user_id = p_user_id;

  -- Handle shops owned by this user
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
      UPDATE public.shops
      SET owner_id = NULL, private_key = NULL, contact_email = NULL, contact_phone = NULL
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
$$;

CREATE OR REPLACE FUNCTION public._finalize_shop_invite_acceptance(
  p_inv public.shop_invites,
  p_uid uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_user_email text;
  v_email_confirmed timestamptz;
  v_owner_id uuid;
  v_inviter_role text;
  v_inviter_locs uuid[];
  v_existing public.shop_members%rowtype;
  v_member public.shop_members%rowtype;
  v_active_members int;
  v_valid_locs uuid[];
  v_loc_id uuid;
BEGIN
  IF p_inv.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'INVITE_REVOKED'; END IF;
  IF p_inv.accepted_at IS NOT NULL THEN RAISE EXCEPTION 'INVITE_ALREADY_ACCEPTED'; END IF;
  IF p_inv.expires_at <= now() THEN RAISE EXCEPTION 'INVITE_EXPIRED'; END IF;

  SELECT lower(btrim(email)), email_confirmed_at
  INTO v_user_email, v_email_confirmed
  FROM auth.users
  WHERE id = p_uid;

  IF v_user_email IS NULL OR v_email_confirmed IS NULL THEN
    RAISE EXCEPTION 'EMAIL_NOT_CONFIRMED';
  END IF;

  IF p_inv.email IS NOT NULL AND v_user_email <> lower(btrim(p_inv.email)) THEN
    RAISE EXCEPTION 'INVITE_EMAIL_MISMATCH';
  END IF;

  SELECT owner_id INTO v_owner_id FROM public.shops WHERE id = p_inv.shop_id;
  IF v_owner_id = p_uid THEN
    RAISE EXCEPTION 'ALREADY_OWNER';
  END IF;

  -- Inviter must exist and still be authorized (if inviter account was deleted, invited_by is NULL)
  IF p_inv.invited_by IS NULL THEN
    RAISE EXCEPTION 'INVITER_NO_LONGER_AUTHORIZED';
  END IF;

  IF p_inv.invited_by = v_owner_id THEN
    v_inviter_role := 'owner';
  ELSE
    SELECT m.role INTO v_inviter_role
    FROM public.shop_members m
    WHERE m.shop_id = p_inv.shop_id
      AND m.user_id = p_inv.invited_by
      AND m.status = 'active'
    LIMIT 1;
  END IF;

  IF v_inviter_role IS NULL OR v_inviter_role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'INVITER_NO_LONGER_AUTHORIZED';
  END IF;
  IF v_inviter_role = 'manager' AND p_inv.role <> 'cashier' THEN
    RAISE EXCEPTION 'INVITER_NO_LONGER_AUTHORIZED';
  END IF;
  IF v_inviter_role = 'manager' AND NOT p_inv.all_locations THEN
    SELECT COALESCE(array_agg(l.id), ARRAY[]::uuid[])
    INTO v_inviter_locs
    FROM public.shop_locations l
    WHERE l.shop_id = p_inv.shop_id
      AND l.archived_at IS NULL
      AND (
        EXISTS (
          SELECT 1 FROM public.shop_members m
          WHERE m.shop_id = p_inv.shop_id AND m.user_id = p_inv.invited_by
            AND m.status = 'active' AND m.all_locations IS TRUE
        )
        OR EXISTS (
          SELECT 1 FROM public.shop_member_locations sml
          JOIN public.shop_members m ON m.id = sml.member_id
          WHERE m.shop_id = p_inv.shop_id AND m.user_id = p_inv.invited_by
            AND m.status = 'active' AND sml.location_id = l.id
        )
      );
    IF NOT (COALESCE(p_inv.location_ids, ARRAY[]::uuid[]) <@ v_inviter_locs) THEN
      RAISE EXCEPTION 'INVITER_NO_LONGER_AUTHORIZED';
    END IF;
  END IF;

  SELECT * INTO v_existing
  FROM public.shop_members
  WHERE shop_id = p_inv.shop_id AND user_id = p_uid
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.status = 'active' THEN
      RAISE EXCEPTION 'ALREADY_ACTIVE_MEMBER';
    END IF;
    IF v_existing.status = 'suspended' THEN
      RAISE EXCEPTION 'MEMBER_SUSPENDED';
    END IF;
    IF v_existing.status = 'revoked'
       AND v_existing.revoked_at IS NOT NULL
       AND p_inv.created_at <= v_existing.revoked_at THEN
      RAISE EXCEPTION 'INVITE_PREDATES_REVOCATION';
    END IF;
  END IF;

  SELECT count(*) INTO v_active_members
  FROM public.shop_members
  WHERE shop_id = p_inv.shop_id AND status = 'active';
  IF v_active_members >= 25 THEN
    RAISE EXCEPTION 'STAFF_LIMIT_REACHED';
  END IF;

  IF NOT p_inv.all_locations THEN
    SELECT COALESCE(array_agg(l.id), ARRAY[]::uuid[])
    INTO v_valid_locs
    FROM public.shop_locations l
    WHERE l.shop_id = p_inv.shop_id
      AND l.archived_at IS NULL
      AND l.id = ANY(COALESCE(p_inv.location_ids, ARRAY[]::uuid[]));

    IF array_length(v_valid_locs, 1) IS NULL THEN
      RAISE EXCEPTION 'INVITE_LOCATIONS_ARCHIVED';
    END IF;
  END IF;

  INSERT INTO public.shop_members (
    shop_id, user_id, role, display_name, all_locations, status, invited_by, revoked_at
  ) VALUES (
    p_inv.shop_id, p_uid, p_inv.role, p_inv.display_name, p_inv.all_locations, 'active', p_inv.invited_by, NULL
  )
  ON CONFLICT (shop_id, user_id) DO UPDATE SET
    role = EXCLUDED.role,
    display_name = EXCLUDED.display_name,
    all_locations = EXCLUDED.all_locations,
    status = 'active',
    invited_by = EXCLUDED.invited_by,
    revoked_at = NULL
  RETURNING * INTO v_member;

  DELETE FROM public.shop_member_locations WHERE member_id = v_member.id;
  IF NOT p_inv.all_locations AND v_valid_locs IS NOT NULL THEN
    FOREACH v_loc_id IN ARRAY v_valid_locs
    LOOP
      INSERT INTO public.shop_member_locations (shop_id, member_id, location_id)
      VALUES (p_inv.shop_id, v_member.id, v_loc_id)
      ON CONFLICT DO NOTHING;
    END LOOP;
  END IF;

  UPDATE public.shop_invites
  SET accepted_at = now(), accepted_by = p_uid
  WHERE id = p_inv.id;

  INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
  VALUES (
    p_inv.shop_id, p_uid, v_member.display_name, v_member.role,
    'invite_accepted', 'member', v_member.id::text,
    jsonb_build_object('invite_id', p_inv.id, 'role', v_member.role, 'all_locations', v_member.all_locations)
  );

  RETURN jsonb_build_object(
    'shop_id', v_member.shop_id,
    'member_id', v_member.id,
    'role', v_member.role,
    'display_name', v_member.display_name
  );
END;
$$;
