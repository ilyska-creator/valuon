-- ============================================================================
-- Stage 8.7: Cashier / Staff Activity Feed RPC (get_shop_staff_activity)
-- Combines receipt issuance (business_receipts) and refunds/voids (receipt_events)
-- into a unified chronological feed scoped by owner/manager location permissions.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_shop_staff_activity(
  p_shop_id uuid,
  p_location_id uuid DEFAULT NULL,
  p_limit integer DEFAULT 50
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_is_owner boolean;
  v_limit int := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
  v_rows jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;

  v_is_owner := public.is_shop_owner(p_shop_id, v_uid);

  IF NOT v_is_owner THEN
    IF NOT public.user_can_access_shop(p_shop_id, v_uid, ARRAY['manager']) THEN
      RAISE EXCEPTION 'STAFF_ACTIVITY_FORBIDDEN';
    END IF;
    IF p_location_id IS NOT NULL AND NOT public.user_can_access_location(p_shop_id, p_location_id, v_uid, ARRAY['manager']) THEN
      RAISE EXCEPTION 'STAFF_ACTIVITY_FORBIDDEN';
    END IF;
  END IF;

  WITH combined AS (
    -- 1. Receipt issued events
    SELECT
      br.id::text || ':issued' AS id,
      'receipt_issued'::text AS event_type,
      br.id AS receipt_id,
      br.receipt_number,
      br.location_receipt_code,
      br.location_id,
      br.location_name,
      br.pos_serial,
      COALESCE(nullif(btrim(br.issued_by_name), ''), 'Owner') AS actor_name,
      COALESCE(nullif(btrim(br.issued_by_role), ''), 'owner') AS actor_role,
      br.gross_total AS amount,
      br.currency,
      NULL::text AS reason,
      COALESCE(br.created_at, br.purchase_date) AS created_at
    FROM public.business_receipts br
    WHERE br.shop_id = p_shop_id
      AND (p_location_id IS NULL OR br.location_id = p_location_id)
      AND (
        v_is_owner
        OR (br.location_id IS NOT NULL AND public.user_can_access_location(p_shop_id, br.location_id, v_uid, ARRAY['manager']))
      )

    UNION ALL

    -- 2. Refund & void events
    SELECT
      ev.id::text AS id,
      ev.event_type,
      br.id AS receipt_id,
      br.receipt_number,
      br.location_receipt_code,
      br.location_id,
      br.location_name,
      br.pos_serial,
      COALESCE(nullif(btrim(ev.actor_name), ''), 'Owner') AS actor_name,
      COALESCE(nullif(btrim(ev.actor_role), ''), 'owner') AS actor_role,
      CASE
        WHEN ev.event_type = 'voided' THEN COALESCE(br.gross_total, 0)
        ELSE -ABS(COALESCE(NULLIF(ev.amount_delta, 0), br.gross_total, 0))
      END AS amount,
      br.currency,
      ev.reason,
      ev.created_at
    FROM public.receipt_events ev
    JOIN public.business_receipts br ON br.id = ev.receipt_id
    WHERE br.shop_id = p_shop_id
      AND ev.event_type IN ('partially_refunded', 'refunded', 'voided')
      AND (p_location_id IS NULL OR br.location_id = p_location_id)
      AND (
        v_is_owner
        OR (br.location_id IS NOT NULL AND public.user_can_access_location(p_shop_id, br.location_id, v_uid, ARRAY['manager']))
      )
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', c.id,
        'event_type', c.event_type,
        'receipt_id', c.receipt_id,
        'receipt_number', c.receipt_number,
        'location_receipt_code', c.location_receipt_code,
        'location_id', c.location_id,
        'location_name', c.location_name,
        'pos_serial', c.pos_serial,
        'actor_name', c.actor_name,
        'actor_role', c.actor_role,
        'amount', c.amount,
        'currency', c.currency,
        'reason', c.reason,
        'created_at', c.created_at
      )
      ORDER BY c.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_rows
  FROM (
    SELECT * FROM combined ORDER BY created_at DESC LIMIT v_limit
  ) c;

  RETURN v_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.get_shop_staff_activity(uuid, uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_shop_staff_activity(uuid, uuid, integer) TO authenticated;
