-- Patch 1d: Backend audit fixes
-- 1. Fix allocate_location_receipt_code truncation after 9999 (LN-10000 instead of LN-1000).
-- 2. Atomic shop default location + owner membership provisioning via AFTER INSERT trigger on shops.
-- 3. Strict manager location-scoping in get_shop_team_and_locations & update_shop_member.
-- 4. Auto-revoke manager's pending invites on suspend/revoke/demote + re-verify inviter on acceptance.
-- 5. Prevent active non-all_locations members from ending up with zero active locations.

-- ============================================================================
-- 1. Fix allocate_location_receipt_code for seq >= 10000
-- ============================================================================
CREATE OR REPLACE FUNCTION public.allocate_location_receipt_code(p_location_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_code text;
BEGIN
  IF p_location_id IS NULL THEN
    RETURN NULL;
  END IF;

  UPDATE public.shop_locations
  SET next_receipt_seq = next_receipt_seq + 1
  WHERE id = p_location_id
    AND receipt_prefix IS NOT NULL
    AND archived_at IS NULL
  RETURNING receipt_prefix || '-' || lpad(
    (next_receipt_seq - 1)::text,
    GREATEST(4, char_length((next_receipt_seq - 1)::text)),
    '0'
  )
  INTO v_code;

  RETURN v_code;
END;
$$;

REVOKE ALL ON FUNCTION public.allocate_location_receipt_code(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.allocate_location_receipt_code(uuid) TO service_role;

-- ============================================================================
-- 2. Atomic default location & owner membership provisioning on shops INSERT
-- ============================================================================
CREATE OR REPLACE FUNCTION public.provision_shop_defaults()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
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

  IF NOT EXISTS (
    SELECT 1 FROM public.shop_locations WHERE shop_id = NEW.id AND is_default IS TRUE
  ) THEN
    INSERT INTO public.shop_locations (
      shop_id, name, address, contact_phone, contact_email, is_default
    ) VALUES (
      NEW.id,
      left(COALESCE(NULLIF(btrim(NEW.shop_name), ''), 'Main'), 120),
      COALESCE(NEW.address, ''),
      NEW.contact_phone,
      NEW.contact_email,
      true
    );
  END IF;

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

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_shops_provision_defaults ON public.shops;
CREATE TRIGGER trg_shops_provision_defaults
  AFTER INSERT ON public.shops
  FOR EACH ROW
  EXECUTE FUNCTION public.provision_shop_defaults();

-- ============================================================================
-- 3. Strict manager location-scoping in get_shop_team_and_locations
-- ============================================================================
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
  v_actor_locs uuid[] := ARRAY[]::uuid[];
  v_locations jsonb;
  v_members jsonb;
  v_invites jsonb;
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
      'contact_phone', l.contact_phone,
      'contact_email', l.contact_email,
      'receipt_prefix', l.receipt_prefix,
      'next_receipt_seq', l.next_receipt_seq,
      'is_default', l.is_default,
      'archived_at', l.archived_at,
      'created_at', l.created_at
    ) ORDER BY l.archived_at NULLS FIRST, l.is_default DESC, l.created_at ASC
  ), '[]'::jsonb)
  INTO v_locations
  FROM public.shop_locations l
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
      'location_ids', COALESCE((
        SELECT jsonb_agg(sml.location_id)
        FROM public.shop_member_locations sml
        WHERE sml.member_id = m.id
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
            WHERE sml.member_id = m.id AND sml.location_id = ANY(v_actor_locs)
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
          OR (NOT i.all_locations AND i.location_ids && v_actor_locs)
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

-- ============================================================================
-- 4 & 5. Hardened update_shop_member (manager scoping, auto-revoke inviter's
--        invites on suspend/revoke/demote, non-empty active locations check)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.update_shop_member(
  p_member_id uuid,
  p_role text DEFAULT NULL,
  p_display_name text DEFAULT NULL,
  p_location_ids uuid[] DEFAULT NULL,
  p_all_locations boolean DEFAULT NULL,
  p_status text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_target public.shop_members%rowtype;
  v_actor record;
  v_actor_all_locs boolean := false;
  v_actor_locs uuid[] := ARRAY[]::uuid[];
  v_prev_role text;
  v_new_role text;
  v_new_name text;
  v_new_status text;
  v_new_all_locs boolean;
  v_new_revoked_at timestamptz;
  v_target_email text;
  v_loc_id uuid;
  v_active_loc_count int;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;

  SELECT * INTO v_target FROM public.shop_members WHERE id = p_member_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MEMBER_NOT_FOUND'; END IF;
  IF v_target.role = 'owner' THEN RAISE EXCEPTION 'CANNOT_MODIFY_OWNER'; END IF;

  v_prev_role := v_target.role;

  SELECT actor_role, actor_name INTO v_actor
  FROM public.resolve_shop_actor_info(v_target.shop_id, v_uid) LIMIT 1;

  IF v_actor.actor_role IS NULL OR v_actor.actor_role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
  IF v_actor.actor_role = 'manager' THEN
    IF v_target.role <> 'cashier' THEN
      RAISE EXCEPTION 'FORBIDDEN';
    END IF;
    SELECT COALESCE(m.all_locations, false)
    INTO v_actor_all_locs
    FROM public.shop_members m
    WHERE m.shop_id = v_target.shop_id AND m.user_id = v_uid AND m.status = 'active'
    LIMIT 1;
    v_actor_locs := public.get_user_shop_location_ids(v_target.shop_id, v_uid);

    IF NOT v_actor_all_locs THEN
      -- Manager can only manage cashiers who belong exclusively to this manager's locations
      IF NOT EXISTS (
        SELECT 1 FROM public.shop_member_locations sml
        WHERE sml.member_id = v_target.id AND sml.location_id = ANY(v_actor_locs)
      ) OR EXISTS (
        SELECT 1 FROM public.shop_member_locations sml
        WHERE sml.member_id = v_target.id AND NOT (sml.location_id = ANY(v_actor_locs))
      ) THEN
        RAISE EXCEPTION 'FORBIDDEN_CROSS_LOCATION_MEMBER';
      END IF;
    END IF;
  END IF;

  v_new_role := COALESCE(nullif(lower(btrim(COALESCE(p_role, ''))), ''), v_target.role);
  IF v_new_role NOT IN ('manager', 'cashier') THEN RAISE EXCEPTION 'INVALID_ROLE'; END IF;
  IF v_actor.actor_role = 'manager' AND v_new_role <> 'cashier' THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;

  v_new_name := COALESCE(nullif(btrim(COALESCE(p_display_name, '')), ''), v_target.display_name);
  IF char_length(v_new_name) < 1 OR char_length(v_new_name) > 120 THEN RAISE EXCEPTION 'INVALID_DISPLAY_NAME'; END IF;

  v_new_status := COALESCE(nullif(lower(btrim(COALESCE(p_status, ''))), ''), v_target.status);
  IF v_new_status NOT IN ('active', 'suspended', 'revoked') THEN RAISE EXCEPTION 'INVALID_STATUS'; END IF;

  v_new_all_locs := COALESCE(p_all_locations, v_target.all_locations) AND (v_new_role = 'manager');

  v_new_revoked_at := CASE
    WHEN v_new_status = 'revoked' THEN
      CASE WHEN v_target.status = 'revoked' THEN COALESCE(v_target.revoked_at, now()) ELSE now() END
    WHEN v_new_status = 'active' THEN NULL
    ELSE v_target.revoked_at
  END;

  UPDATE public.shop_members
  SET
    role = v_new_role,
    display_name = v_new_name,
    all_locations = v_new_all_locs,
    status = v_new_status,
    revoked_at = v_new_revoked_at
  WHERE id = v_target.id
  RETURNING * INTO v_target;

  -- Auto-revoke pending invites addressed to this member when suspended/revoked
  IF v_new_status IN ('suspended', 'revoked') THEN
    SELECT lower(btrim(u.email)) INTO v_target_email
    FROM auth.users u
    WHERE u.id = v_target.user_id;

    IF v_target_email IS NOT NULL THEN
      UPDATE public.shop_invites
      SET revoked_at = now()
      WHERE shop_id = v_target.shop_id
        AND lower(btrim(email)) = v_target_email
        AND accepted_at IS NULL
        AND revoked_at IS NULL;
    END IF;
  END IF;

  -- Auto-revoke pending invites CREATED by this manager when suspended, revoked, or demoted
  IF v_new_status IN ('suspended', 'revoked') OR (v_prev_role = 'manager' AND v_new_role <> 'manager') THEN
    UPDATE public.shop_invites
    SET revoked_at = now()
    WHERE shop_id = v_target.shop_id
      AND invited_by = v_target.user_id
      AND accepted_at IS NULL
      AND revoked_at IS NULL;
  END IF;

  IF p_location_ids IS NOT NULL THEN
    DELETE FROM public.shop_member_locations WHERE member_id = v_target.id;
    IF NOT v_new_all_locs THEN
      FOREACH v_loc_id IN ARRAY p_location_ids
      LOOP
        IF EXISTS (
          SELECT 1 FROM public.shop_locations l
          WHERE l.id = v_loc_id AND l.shop_id = v_target.shop_id AND l.archived_at IS NULL
        ) AND (
          v_actor.actor_role = 'owner'
          OR v_actor_all_locs
          OR v_loc_id = ANY(v_actor_locs)
        ) THEN
          INSERT INTO public.shop_member_locations (shop_id, member_id, location_id)
          VALUES (v_target.shop_id, v_target.id, v_loc_id)
          ON CONFLICT DO NOTHING;
        END IF;
      END LOOP;
    END IF;
  END IF;

  -- Guarantee an active member without all_locations has at least 1 active location
  IF v_new_status = 'active' AND NOT v_new_all_locs THEN
    SELECT count(*) INTO v_active_loc_count
    FROM public.shop_member_locations sml
    JOIN public.shop_locations l ON l.id = sml.location_id
    WHERE sml.member_id = v_target.id
      AND l.archived_at IS NULL;

    IF v_active_loc_count < 1 THEN
      RAISE EXCEPTION 'AT_LEAST_ONE_LOCATION_REQUIRED';
    END IF;
  END IF;

  INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
  VALUES (
    v_target.shop_id, v_uid, COALESCE(v_actor.actor_name, 'Owner'), v_actor.actor_role,
    CASE WHEN v_new_status = 'revoked' THEN 'member_revoked' ELSE 'member_updated' END,
    'member', v_target.id::text,
    jsonb_build_object('display_name', v_target.display_name, 'role', v_target.role, 'status', v_target.status, 'all_locations', v_target.all_locations)
  );

  RETURN to_jsonb(v_target);
END;
$$;

-- ============================================================================
-- 4b. Re-verify inviter authority in _finalize_shop_invite_acceptance
-- ============================================================================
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

  -- Re-verify inviter is still authorized to grant this invite
  IF p_inv.invited_by IS NOT NULL THEN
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
