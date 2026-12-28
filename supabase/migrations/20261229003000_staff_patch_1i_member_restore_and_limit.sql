-- Patch 1i: Restrict restoring suspended/revoked members to shop owners only (OWNER_ONLY_RESTORE)
-- and enforce the 25 active member soft limit on reactivation (MAX_MEMBERS_REACHED).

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
  v_prev_status text;
  v_new_role text;
  v_new_name text;
  v_new_status text;
  v_new_all_locs boolean;
  v_new_revoked_at timestamptz;
  v_target_email text;
  v_loc_id uuid;
  v_active_loc_count int;
  v_active_members_count int;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;

  SELECT * INTO v_target FROM public.shop_members WHERE id = p_member_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MEMBER_NOT_FOUND'; END IF;
  IF v_target.role = 'owner' THEN RAISE EXCEPTION 'CANNOT_MODIFY_OWNER'; END IF;

  v_prev_role := v_target.role;
  v_prev_status := v_target.status;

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

  -- Only the shop owner may restore a suspended or revoked employee back to active
  IF v_actor.actor_role = 'manager' AND v_prev_status IN ('suspended', 'revoked') AND v_new_status = 'active' THEN
    RAISE EXCEPTION 'OWNER_ONLY_RESTORE';
  END IF;

  -- Enforce the 25 active member soft limit on reactivation
  IF v_prev_status <> 'active' AND v_new_status = 'active' THEN
    SELECT count(*) INTO v_active_members_count
    FROM public.shop_members
    WHERE shop_id = v_target.shop_id AND status = 'active';
    IF v_active_members_count >= 25 THEN
      RAISE EXCEPTION 'MAX_MEMBERS_REACHED';
    END IF;
  END IF;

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

REVOKE ALL ON FUNCTION public.update_shop_member(uuid, text, text, uuid[], boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_shop_member(uuid, text, text, uuid[], boolean, text) TO authenticated, service_role;
