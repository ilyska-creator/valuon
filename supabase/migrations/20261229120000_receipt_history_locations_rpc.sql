-- ============================================================================
-- Stage 8.12: Staff-safe receipt history locations RPC
-- Returns minimal metadata (id, name, receipt_prefix, archived_at, is_default)
-- for all active and archived locations the caller is authorized to view
-- receipts for (Owner: all; active Manager with all_locations: all;
-- active Manager/Cashier: assigned locations; suspended/revoked: empty/forbidden).
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_shop_receipt_history_locations(
  p_shop_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_is_owner boolean;
  v_member record;
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;

  v_is_owner := public.is_shop_owner(p_shop_id, v_uid);

  IF v_is_owner THEN
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'id', l.id,
          'name', l.name,
          'receipt_prefix', l.receipt_prefix,
          'archived_at', l.archived_at,
          'is_default', l.is_default
        )
        ORDER BY (l.archived_at IS NOT NULL) ASC, l.is_default DESC, l.created_at ASC
      ),
      '[]'::jsonb
    )
    INTO v_rows
    FROM public.shop_locations l
    WHERE l.shop_id = p_shop_id;

    RETURN v_rows;
  END IF;

  SELECT m.id, m.role, m.all_locations
  INTO v_member
  FROM public.shop_members m
  WHERE m.shop_id = p_shop_id
    AND m.user_id = v_uid
    AND m.status = 'active'
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SHOP_HISTORY_LOCATIONS_FORBIDDEN';
  END IF;

  IF v_member.role = 'manager' AND v_member.all_locations IS TRUE THEN
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'id', l.id,
          'name', l.name,
          'receipt_prefix', l.receipt_prefix,
          'archived_at', l.archived_at,
          'is_default', l.is_default
        )
        ORDER BY (l.archived_at IS NOT NULL) ASC, l.is_default DESC, l.created_at ASC
      ),
      '[]'::jsonb
    )
    INTO v_rows
    FROM public.shop_locations l
    WHERE l.shop_id = p_shop_id;

    RETURN v_rows;
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', l.id,
        'name', l.name,
        'receipt_prefix', l.receipt_prefix,
        'archived_at', l.archived_at,
        'is_default', l.is_default
      )
      ORDER BY (l.archived_at IS NOT NULL) ASC, l.is_default DESC, l.created_at ASC
    ),
    '[]'::jsonb
  )
  INTO v_rows
  FROM public.shop_locations l
  JOIN public.shop_member_locations sml
    ON sml.location_id = l.id
   AND sml.member_id = v_member.id
  WHERE l.shop_id = p_shop_id;

  RETURN v_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.get_shop_receipt_history_locations(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_shop_receipt_history_locations(uuid) TO authenticated;
