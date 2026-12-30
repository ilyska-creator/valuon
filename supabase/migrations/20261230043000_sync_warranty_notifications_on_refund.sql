-- Sync partner warranty notifications on partial refund, full refund, void, and
-- repeated generate_warranty_notifications() runs while preserving read_at and dismissed_at.

CREATE OR REPLACE FUNCTION public.sync_warranty_notifications_for_receipt_item()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_active_qty integer := GREATEST(0, (NEW.qty - COALESCE(NEW.refunded_qty, 0))::integer);
BEGIN
  IF v_active_qty > 0 THEN
    UPDATE public.notifications
    SET payload = jsonb_set(payload, '{active_qty}', to_jsonb(v_active_qty), true)
    WHERE entity_type = 'receipt_item'
      AND entity_id = NEW.id::text
      AND (payload->>'active_qty')::integer IS DISTINCT FROM v_active_qty;
  ELSE
    UPDATE public.notifications
    SET payload = jsonb_set(payload, '{active_qty}', '0'::jsonb, true),
        dismissed_at = COALESCE(dismissed_at, now())
    WHERE entity_type = 'receipt_item'
      AND entity_id = NEW.id::text
      AND (
        dismissed_at IS NULL
        OR (payload->>'active_qty')::integer IS DISTINCT FROM 0
      );
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.sync_warranty_notifications_for_receipt_item() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_receipt_items_sync_warranty_notifications ON public.receipt_items;
CREATE TRIGGER trg_receipt_items_sync_warranty_notifications
AFTER UPDATE OF refunded_qty ON public.receipt_items
FOR EACH ROW
WHEN (OLD.refunded_qty IS DISTINCT FROM NEW.refunded_qty)
EXECUTE FUNCTION public.sync_warranty_notifications_for_receipt_item();

CREATE OR REPLACE FUNCTION public.sync_warranty_notifications_for_receipt_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  UPDATE public.notifications n
  SET payload = jsonb_set(n.payload, '{active_qty}', '0'::jsonb, true),
      dismissed_at = COALESCE(n.dismissed_at, now())
  FROM public.receipt_items ri
  WHERE ri.receipt_id = NEW.id
    AND n.entity_type = 'receipt_item'
    AND n.entity_id = ri.id::text
    AND (
      n.dismissed_at IS NULL
      OR (n.payload->>'active_qty')::integer IS DISTINCT FROM 0
    );
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.sync_warranty_notifications_for_receipt_lifecycle() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_business_receipts_sync_warranty_notifications ON public.business_receipts;
CREATE TRIGGER trg_business_receipts_sync_warranty_notifications
AFTER UPDATE OF lifecycle_status ON public.business_receipts
FOR EACH ROW
WHEN (
  OLD.lifecycle_status IS DISTINCT FROM NEW.lifecycle_status
  AND NEW.lifecycle_status IN ('voided', 'refunded')
)
EXECUTE FUNCTION public.sync_warranty_notifications_for_receipt_lifecycle();

CREATE OR REPLACE FUNCTION public.generate_warranty_notifications()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_count_items integer := 0;
  v_count_partner integer := 0;
BEGIN
  WITH user_local_time AS (
    SELECT
      p.id AS user_id,
      COALESCE(p.expiry_alerts, true) AS expiry_alerts,
      (now() AT TIME ZONE COALESCE(
        (SELECT tz.name FROM pg_catalog.pg_timezone_names tz WHERE tz.name = p.timezone LIMIT 1),
        'UTC'
      )) AS local_now
    FROM public.profiles p
  ),
  due_users AS (
    SELECT
      ult.user_id,
      ult.local_now::date AS local_today
    FROM user_local_time ult
    WHERE ult.expiry_alerts = true
      AND EXTRACT(HOUR FROM ult.local_now) = 9
  ),
  candidates AS (
    SELECT
      i.id AS entity_id,
      i.user_id,
      du.local_today,
      i.name AS item_name,
      i.purchase_date,
      COALESCE(
        i.warranty_end_date,
        CASE
          WHEN COALESCE(i.warranty_days, 0) > 0 AND i.purchase_date IS NOT NULL
            THEN (i.purchase_date + make_interval(days => i.warranty_days))::date
          WHEN COALESCE(i.warranty_months, 0) > 0 AND i.purchase_date IS NOT NULL
            THEN (i.purchase_date + make_interval(months => i.warranty_months))::date
          ELSE NULL
        END
      ) AS end_date
    FROM public.items i
    JOIN due_users du ON du.user_id = i.user_id
  ),
  bucketed AS (
    SELECT
      c.*,
      (c.end_date - c.local_today) AS days_left,
      CASE
        WHEN (c.end_date - c.local_today) BETWEEN 8 AND 30 THEN 'warranty_expiring_30d'
        WHEN (c.end_date - c.local_today) BETWEEN 1 AND 7 THEN 'warranty_expiring_7d'
        WHEN (c.end_date - c.local_today) = 0 THEN 'warranty_expiring_today'
        WHEN (c.end_date - c.local_today) BETWEEN -7 AND -1 THEN 'warranty_expired'
        ELSE NULL
      END AS n_type,
      CASE
        WHEN (c.end_date - c.local_today) BETWEEN 1 AND 30 THEN 'warning'
        WHEN (c.end_date - c.local_today) <= 0 THEN 'danger'
        ELSE NULL
      END AS n_severity,
      CASE
        WHEN (c.end_date - c.local_today) BETWEEN 8 AND 30 THEN '30d'
        WHEN (c.end_date - c.local_today) BETWEEN 1 AND 7 THEN '7d'
        WHEN (c.end_date - c.local_today) = 0 THEN '0d'
        WHEN (c.end_date - c.local_today) BETWEEN -7 AND -1 THEN 'expired'
        ELSE NULL
      END AS bucket
    FROM candidates c
    WHERE c.end_date IS NOT NULL
      AND (c.end_date - c.local_today) BETWEEN -7 AND 30
  )
  INSERT INTO public.notifications (
    user_id, type, severity, entity_type, entity_id, payload, dedupe_key
  )
  SELECT
    b.user_id,
    b.n_type,
    b.n_severity,
    'item',
    b.entity_id::text,
    jsonb_build_object(
      'item_id', b.entity_id,
      'item_name', b.item_name,
      'warranty_end_date', b.end_date,
      'purchase_date', b.purchase_date,
      'is_partner', false
    ),
    'warranty:item:' || b.entity_id::text || ':' || b.end_date::text || ':' || b.bucket
  FROM bucketed b
  WHERE b.n_type IS NOT NULL
  ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;

  GET DIAGNOSTICS v_count_items = ROW_COUNT;

  -- Dismiss any still-active warranty notifications for receipt items that are now
  -- fully refunded or belong to a voided/refunded receipt (preserves read_at).
  UPDATE public.notifications n
  SET payload = jsonb_set(n.payload, '{active_qty}', '0'::jsonb, true),
      dismissed_at = COALESCE(n.dismissed_at, now())
  FROM public.receipt_items ri
  JOIN public.business_receipts br ON br.id = ri.receipt_id
  WHERE n.entity_type = 'receipt_item'
    AND n.entity_id = ri.id::text
    AND n.dismissed_at IS NULL
    AND (
      br.lifecycle_status IN ('voided', 'refunded')
      OR COALESCE(ri.refunded_qty, 0) >= ri.qty
    );

  WITH user_local_time AS (
    SELECT
      p.id AS user_id,
      COALESCE(p.expiry_alerts, true) AS expiry_alerts,
      (now() AT TIME ZONE COALESCE(
        (SELECT tz.name FROM pg_catalog.pg_timezone_names tz WHERE tz.name = p.timezone LIMIT 1),
        'UTC'
      )) AS local_now
    FROM public.profiles p
  ),
  due_users AS (
    SELECT
      ult.user_id,
      ult.local_now::date AS local_today
    FROM user_local_time ult
    WHERE ult.expiry_alerts = true
      AND EXTRACT(HOUR FROM ult.local_now) = 9
  ),
  partner_candidates AS (
    SELECT
      ri.id AS entity_id,
      br.customer_user_id AS user_id,
      du.local_today,
      br.id AS receipt_id,
      br.shop_name,
      ri.item_name,
      (ri.qty - COALESCE(ri.refunded_qty, 0))::integer AS active_qty,
      COALESCE(ri.purchase_date, br.purchase_date::date) AS purchase_date,
      COALESCE(
        ri.warranty_end_date,
        CASE
          WHEN COALESCE(ri.warranty_days, 0) > 0 AND COALESCE(ri.purchase_date, br.purchase_date::date) IS NOT NULL
            THEN (COALESCE(ri.purchase_date, br.purchase_date::date) + make_interval(days => ri.warranty_days))::date
          WHEN COALESCE(ri.warranty_months, 0) > 0 AND COALESCE(ri.purchase_date, br.purchase_date::date) IS NOT NULL
            THEN (COALESCE(ri.purchase_date, br.purchase_date::date) + make_interval(months => ri.warranty_months))::date
          ELSE NULL
        END
      ) AS end_date
    FROM public.receipt_items ri
    JOIN public.business_receipts br ON br.id = ri.receipt_id
    JOIN due_users du ON du.user_id = br.customer_user_id
    WHERE br.customer_user_id IS NOT NULL
      AND br.lifecycle_status NOT IN ('voided', 'refunded')
      AND COALESCE(ri.refunded_qty, 0) < ri.qty
  ),
  partner_bucketed AS (
    SELECT
      c.*,
      CASE
        WHEN (c.end_date - c.local_today) BETWEEN 8 AND 30 THEN 'warranty_expiring_30d'
        WHEN (c.end_date - c.local_today) BETWEEN 1 AND 7 THEN 'warranty_expiring_7d'
        WHEN (c.end_date - c.local_today) = 0 THEN 'warranty_expiring_today'
        WHEN (c.end_date - c.local_today) BETWEEN -7 AND -1 THEN 'warranty_expired'
        ELSE NULL
      END AS n_type,
      CASE
        WHEN (c.end_date - c.local_today) BETWEEN 1 AND 30 THEN 'warning'
        WHEN (c.end_date - c.local_today) <= 0 THEN 'danger'
        ELSE NULL
      END AS n_severity,
      CASE
        WHEN (c.end_date - c.local_today) BETWEEN 8 AND 30 THEN '30d'
        WHEN (c.end_date - c.local_today) BETWEEN 1 AND 7 THEN '7d'
        WHEN (c.end_date - c.local_today) = 0 THEN '0d'
        WHEN (c.end_date - c.local_today) BETWEEN -7 AND -1 THEN 'expired'
        ELSE NULL
      END AS bucket
    FROM partner_candidates c
    WHERE c.end_date IS NOT NULL
      AND (c.end_date - c.local_today) BETWEEN -7 AND 30
  )
  INSERT INTO public.notifications (
    user_id, type, severity, entity_type, entity_id, payload, dedupe_key
  )
  SELECT
    b.user_id,
    b.n_type,
    b.n_severity,
    'receipt_item',
    b.entity_id::text,
    jsonb_build_object(
      'receipt_id', b.receipt_id,
      'receipt_item_id', b.entity_id,
      'item_name', b.item_name,
      'shop_name', b.shop_name,
      'active_qty', b.active_qty,
      'warranty_end_date', b.end_date,
      'purchase_date', b.purchase_date,
      'is_partner', true
    ),
    'warranty:receipt_item:' || b.entity_id::text || ':' || b.end_date::text || ':' || b.bucket
  FROM partner_bucketed b
  WHERE b.n_type IS NOT NULL
  ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO UPDATE
    SET payload = jsonb_set(
          public.notifications.payload,
          '{active_qty}',
          to_jsonb((EXCLUDED.payload->>'active_qty')::integer),
          true
        )
    WHERE (public.notifications.payload->>'active_qty')::integer
          IS DISTINCT FROM (EXCLUDED.payload->>'active_qty')::integer;

  GET DIAGNOSTICS v_count_partner = ROW_COUNT;

  RETURN v_count_items + v_count_partner;
END;
$function$;
