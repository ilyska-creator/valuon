-- Patch 1c: Dedicated revoked_at on shop_members + strict suspended/revoked invite guards
-- 1. Adds shop_members.revoked_at (independent of updated_at).
-- 2. Blocks suspended members from reactivating via any invite (MEMBER_SUSPENDED).
-- 3. Blocks revoked members from accepting invites created before/at revocation (INVITE_PREDATES_REVOCATION).
-- 4. Auto-revokes pending shop_invites for a member's email when transitioning to suspended/revoked.
-- 5. Filters out non-acceptable invites in get_my_business_context().

ALTER TABLE public.shop_members
  ADD COLUMN IF NOT EXISTS revoked_at timestamptz;

UPDATE public.shop_members
SET revoked_at = COALESCE(updated_at, now())
WHERE status = 'revoked'
  AND revoked_at IS NULL;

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

  -- Guard existing membership states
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

  -- Re-check active staff limit
  SELECT count(*) INTO v_active_members
  FROM public.shop_members
  WHERE shop_id = p_inv.shop_id AND status = 'active';
  IF v_active_members >= 25 THEN
    RAISE EXCEPTION 'STAFF_LIMIT_REACHED';
  END IF;

  -- Re-check active (non-archived) locations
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
  v_new_role text;
  v_new_name text;
  v_new_status text;
  v_new_all_locs boolean;
  v_new_revoked_at timestamptz;
  v_target_email text;
  v_loc_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'UNAUTHENTICATED'; END IF;

  SELECT * INTO v_target FROM public.shop_members WHERE id = p_member_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MEMBER_NOT_FOUND'; END IF;
  IF v_target.role = 'owner' THEN RAISE EXCEPTION 'CANNOT_MODIFY_OWNER'; END IF;

  SELECT actor_role, actor_name INTO v_actor
  FROM public.resolve_shop_actor_info(v_target.shop_id, v_uid) LIMIT 1;

  IF v_actor.actor_role IS NULL OR v_actor.actor_role NOT IN ('owner', 'manager') THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
  IF v_actor.actor_role = 'manager' AND v_target.role <> 'cashier' THEN
    RAISE EXCEPTION 'FORBIDDEN';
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

  -- Auto-revoke any pending invites for this user's email when suspending or revoking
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
          OR public.user_can_access_location(v_target.shop_id, v_loc_id, v_uid, ARRAY['manager'])
        ) THEN
          INSERT INTO public.shop_member_locations (shop_id, member_id, location_id)
          VALUES (v_target.shop_id, v_target.id, v_loc_id)
          ON CONFLICT DO NOTHING;
        END IF;
      END LOOP;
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
          'warranty_terms', s.warranty_terms,
          'require_pass_for_refund', s.require_pass_for_refund,
          'onboarding_state', s.onboarding_state,
          'plan', s.plan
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
              'contact_phone', l.contact_phone,
              'contact_email', l.contact_email,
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
