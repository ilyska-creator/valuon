-- Patch 1j: Enforce owner-only rehire of previously revoked/suspended staff
-- 1. create_shop_invite blocks managers from inviting a suspended or revoked member of the shop (OWNER_ONLY_RESTORE)
-- 2. _finalize_shop_invite_acceptance blocks non-owner invites from reactivating a revoked member (OWNER_ONLY_RESTORE)

CREATE OR REPLACE FUNCTION public.create_shop_invite(
  p_shop_id uuid,
  p_role text,
  p_display_name text,
  p_location_ids uuid[],
  p_all_locations boolean DEFAULT false,
  p_email text DEFAULT NULL,
  p_expires_days integer DEFAULT 7
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_caller_role text;
  v_caller_name text;
  v_shop_name text;
  v_role text := lower(btrim(COALESCE(p_role, '')));
  v_name text := btrim(COALESCE(p_display_name, ''));
  v_email text := nullif(lower(btrim(COALESCE(p_email, ''))), '');
  v_days int := LEAST(GREATEST(COALESCE(p_expires_days, 7), 1), 30);
  v_all_locs boolean := COALESCE(p_all_locations, false) AND (v_role = 'manager');
  v_valid_loc_ids uuid[];
  v_active_members int;
  v_raw_token text;
  v_token_hash text;
  v_invite public.shop_invites%rowtype;
  v_existing_user_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;

  SELECT actor_role, actor_name INTO v_caller_role, v_caller_name
  FROM public.resolve_shop_actor_info(p_shop_id, v_uid) LIMIT 1;

  IF v_caller_role IS NULL OR v_caller_role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'SHOP_NOT_FOUND_OR_FORBIDDEN';
  END IF;

  IF v_caller_role = 'manager' AND (v_role <> 'cashier' OR v_all_locs IS TRUE) THEN
    RAISE EXCEPTION 'MANAGER_CAN_ONLY_INVITE_CASHIERS';
  END IF;

  IF v_role NOT IN ('manager', 'cashier') THEN RAISE EXCEPTION 'INVALID_ROLE'; END IF;
  IF char_length(v_name) < 1 OR char_length(v_name) > 120 THEN RAISE EXCEPTION 'INVALID_DISPLAY_NAME'; END IF;
  IF v_email IS NULL OR v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN
    RAISE EXCEPTION 'EMAIL_REQUIRED';
  END IF;

  -- Only the shop owner may restore or rehire a previously suspended/revoked member
  IF v_caller_role = 'manager' AND EXISTS (
    SELECT 1
    FROM public.shop_members m
    JOIN auth.users u ON u.id = m.user_id
    WHERE m.shop_id = p_shop_id
      AND lower(btrim(u.email)) = v_email
      AND m.status IN ('suspended', 'revoked')
  ) THEN
    RAISE EXCEPTION 'OWNER_ONLY_RESTORE';
  END IF;

  SELECT s.shop_name INTO v_shop_name FROM public.shops s WHERE s.id = p_shop_id;

  IF NOT v_all_locs THEN
    SELECT COALESCE(array_agg(DISTINCT l.id), ARRAY[]::uuid[])
    INTO v_valid_loc_ids
    FROM public.shop_locations l
    WHERE l.shop_id = p_shop_id
      AND l.archived_at IS NULL
      AND l.id = ANY(COALESCE(p_location_ids, ARRAY[]::uuid[]))
      AND (
        v_caller_role = 'owner'
        OR public.user_can_access_location(p_shop_id, l.id, v_uid, ARRAY['manager'])
      );

    IF array_length(v_valid_loc_ids, 1) IS NULL THEN
      RAISE EXCEPTION 'LOCATION_REQUIRED';
    END IF;
  ELSE
    v_valid_loc_ids := ARRAY[]::uuid[];
  END IF;

  SELECT count(*) INTO v_active_members
  FROM public.shop_members
  WHERE shop_id = p_shop_id AND status = 'active';

  IF v_active_members >= 25 THEN
    RAISE EXCEPTION 'STAFF_LIMIT_REACHED';
  END IF;

  -- Automatically revoke any previous unaccepted invite for the same email in this shop
  UPDATE public.shop_invites
  SET revoked_at = now()
  WHERE shop_id = p_shop_id
    AND lower(email) = v_email
    AND accepted_at IS NULL
    AND revoked_at IS NULL;

  v_raw_token := replace(replace(encode(extensions.gen_random_bytes(24), 'base64'), '+', '-'), '/', '_');
  v_raw_token := rtrim(v_raw_token, '=');
  v_token_hash := encode(extensions.digest(v_raw_token, 'sha256'), 'hex');

  INSERT INTO public.shop_invites (
    shop_id, token_hash, role, display_name, email, location_ids, all_locations, invited_by, expires_at
  ) VALUES (
    p_shop_id, v_token_hash, v_role, v_name, v_email, v_valid_loc_ids, v_all_locs, v_uid,
    now() + make_interval(days => v_days)
  )
  RETURNING * INTO v_invite;

  -- If an existing Valuon user already has this email, notify them immediately
  SELECT u.id INTO v_existing_user_id
  FROM auth.users u
  WHERE lower(u.email) = v_email
    AND u.id <> v_uid
  LIMIT 1;

  IF v_existing_user_id IS NOT NULL THEN
    INSERT INTO public.notifications (user_id, type, severity, entity_type, entity_id, payload, dedupe_key)
    VALUES (
      v_existing_user_id,
      'shop_invite',
      'info',
      'shop_invite',
      v_invite.id::text,
      jsonb_build_object(
        'invite_id', v_invite.id,
        'shop_id', p_shop_id,
        'shop_name', COALESCE(v_shop_name, ''),
        'role', v_role,
        'display_name', v_name
      ),
      'shop_invite:' || v_invite.id::text
    )
    ON CONFLICT DO NOTHING;
  END IF;

  INSERT INTO public.shop_audit_log (shop_id, actor_id, actor_name, actor_role, action, target_type, target_id, details)
  VALUES (
    p_shop_id, v_uid, COALESCE(v_caller_name, 'Owner'), v_caller_role,
    'member_invited', 'invite', v_invite.id::text,
    jsonb_build_object('display_name', v_name, 'role', v_role, 'email', v_email, 'all_locations', v_all_locs, 'location_ids', v_valid_loc_ids)
  );

  RETURN jsonb_build_object(
    'id', v_invite.id,
    'token', v_raw_token,
    'role', v_invite.role,
    'display_name', v_invite.display_name,
    'email', v_invite.email,
    'location_ids', v_invite.location_ids,
    'all_locations', v_invite.all_locations,
    'expires_at', v_invite.expires_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_shop_invite(uuid, text, text, uuid[], boolean, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_shop_invite(uuid, text, text, uuid[], boolean, text, integer) TO authenticated;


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
    IF v_existing.status = 'revoked' AND v_inviter_role <> 'owner' THEN
      RAISE EXCEPTION 'OWNER_ONLY_RESTORE';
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

REVOKE ALL ON FUNCTION public._finalize_shop_invite_acceptance(public.shop_invites, uuid) FROM PUBLIC, anon, authenticated;
