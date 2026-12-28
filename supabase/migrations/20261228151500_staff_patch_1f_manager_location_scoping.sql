-- Patch 1f: Strict manager location-scoping for multi-branch cashiers & shared invites
-- 1. shop_member_locations_select RLS: intersect visible assignments with manager's allowed locations
-- 2. manager_can_view_invite: require invite locations to be strictly contained within manager's locations
-- 3. get_shop_team_and_locations: intersect returned member location_ids with manager's allowed locations,
--    expose can_manage flag matching update_shop_member, and scope invites identically to RLS/revoke_shop_invite.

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
  RETURN cardinality(COALESCE(p_location_ids, ARRAY[]::uuid[])) > 0
     AND COALESCE(p_location_ids, ARRAY[]::uuid[]) <@ COALESCE(v_mgr_locs, ARRAY[]::uuid[]);
END;
$$;

REVOKE ALL ON FUNCTION public.manager_can_view_invite(uuid, text, boolean, uuid[], uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.manager_can_view_invite(uuid, text, boolean, uuid[], uuid) TO authenticated, service_role;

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
          OR (
            public.manager_can_view_member(m.shop_id, m.id, m.role, (SELECT auth.uid()))
            AND shop_member_locations.location_id = ANY(
              COALESCE(public.get_user_shop_location_ids(m.shop_id, (SELECT auth.uid())), ARRAY[]::uuid[])
            )
          )
        )
    )
  );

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
GRANT EXECUTE ON FUNCTION public.get_shop_team_and_locations(uuid) TO authenticated, service_role;
