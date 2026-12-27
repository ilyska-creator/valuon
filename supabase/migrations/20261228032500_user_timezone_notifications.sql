-- Store per-user IANA timezone on profiles so warranty expiry notifications and
-- weekly digests are evaluated against each user's local calendar date and
-- delivered at 09:00 local time instead of a fixed UTC hour.

ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'UTC';

GRANT SELECT (timezone), UPDATE (timezone) ON public.profiles TO authenticated;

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
  ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;

  GET DIAGNOSTICS v_count_partner = ROW_COUNT;

  RETURN v_count_items + v_count_partner;
END;
$function$;

CREATE OR REPLACE FUNCTION public.generate_weekly_digest_notifications()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_count integer := 0;
BEGIN
  WITH user_local_time AS (
    SELECT
      p.id AS user_id,
      (now() AT TIME ZONE COALESCE(
        (SELECT tz.name FROM pg_catalog.pg_timezone_names tz WHERE tz.name = p.timezone LIMIT 1),
        'UTC'
      )) AS local_now
    FROM public.profiles p
    WHERE COALESCE(p.weekly_digest, false) = true
  ),
  target_users AS (
    SELECT
      ult.user_id,
      ult.local_now::date AS local_today,
      to_char(ult.local_now::date, 'IYYY-IW') AS week_key
    FROM user_local_time ult
    WHERE EXTRACT(ISODOW FROM ult.local_now) = 1
      AND EXTRACT(HOUR FROM ult.local_now) = 9
  ),
  item_stats AS (
    SELECT
      i.user_id,
      count(*) FILTER (
        WHERE COALESCE(
          i.warranty_end_date,
          CASE
            WHEN COALESCE(i.warranty_days, 0) > 0 AND i.purchase_date IS NOT NULL
              THEN (i.purchase_date + make_interval(days => i.warranty_days))::date
            WHEN COALESCE(i.warranty_months, 0) > 0 AND i.purchase_date IS NOT NULL
              THEN (i.purchase_date + make_interval(months => i.warranty_months))::date
            ELSE NULL END
        ) >= tu.local_today
      ) AS active_items,
      count(*) FILTER (
        WHERE (COALESCE(
          i.warranty_end_date,
          CASE
            WHEN COALESCE(i.warranty_days, 0) > 0 AND i.purchase_date IS NOT NULL
              THEN (i.purchase_date + make_interval(days => i.warranty_days))::date
            WHEN COALESCE(i.warranty_months, 0) > 0 AND i.purchase_date IS NOT NULL
              THEN (i.purchase_date + make_interval(months => i.warranty_months))::date
            ELSE NULL END
        ) - tu.local_today) BETWEEN 0 AND 30
      ) AS expiring_items
    FROM public.items i
    JOIN target_users tu ON tu.user_id = i.user_id
    GROUP BY i.user_id
  ),
  personal_receipt_stats AS (
    SELECT
      r.user_id,
      count(*) FILTER (WHERE r.created_at >= now() - interval '7 days') AS new_personal_7d
    FROM public.receipts r
    JOIN target_users tu ON tu.user_id = r.user_id
    GROUP BY r.user_id
  ),
  partner_stats AS (
    SELECT
      br.customer_user_id AS user_id,
      count(DISTINCT br.id) FILTER (WHERE br.created_at >= now() - interval '7 days') AS new_partner_7d,
      count(ri.id) FILTER (
        WHERE br.lifecycle_status NOT IN ('voided', 'refunded')
          AND COALESCE(ri.refunded_qty, 0) < ri.qty
          AND COALESCE(
            ri.warranty_end_date,
            CASE
              WHEN COALESCE(ri.warranty_days, 0) > 0 AND COALESCE(ri.purchase_date, br.purchase_date::date) IS NOT NULL
                THEN (COALESCE(ri.purchase_date, br.purchase_date::date) + make_interval(days => ri.warranty_days))::date
              WHEN COALESCE(ri.warranty_months, 0) > 0 AND COALESCE(ri.purchase_date, br.purchase_date::date) IS NOT NULL
                THEN (COALESCE(ri.purchase_date, br.purchase_date::date) + make_interval(months => ri.warranty_months))::date
              ELSE NULL END
          ) >= tu.local_today
      ) AS active_partner,
      count(ri.id) FILTER (
        WHERE br.lifecycle_status NOT IN ('voided', 'refunded')
          AND COALESCE(ri.refunded_qty, 0) < ri.qty
          AND (COALESCE(
            ri.warranty_end_date,
            CASE
              WHEN COALESCE(ri.warranty_days, 0) > 0 AND COALESCE(ri.purchase_date, br.purchase_date::date) IS NOT NULL
                THEN (COALESCE(ri.purchase_date, br.purchase_date::date) + make_interval(days => ri.warranty_days))::date
              WHEN COALESCE(ri.warranty_months, 0) > 0 AND COALESCE(ri.purchase_date, br.purchase_date::date) IS NOT NULL
                THEN (COALESCE(ri.purchase_date, br.purchase_date::date) + make_interval(months => ri.warranty_months))::date
              ELSE NULL END
          ) - tu.local_today) BETWEEN 0 AND 30
      ) AS expiring_partner
    FROM public.business_receipts br
    JOIN target_users tu ON tu.user_id = br.customer_user_id
    LEFT JOIN public.receipt_items ri ON ri.receipt_id = br.id
    GROUP BY br.customer_user_id
  ),
  combined AS (
    SELECT
      tu.user_id,
      tu.week_key,
      COALESCE(ist.active_items, 0) + COALESCE(ps.active_partner, 0) AS active_warranties,
      COALESCE(ist.expiring_items, 0) + COALESCE(ps.expiring_partner, 0) AS expiring_30d,
      COALESCE(ps.new_partner_7d, 0) + COALESCE(prs.new_personal_7d, 0) AS new_receipts_7d
    FROM target_users tu
    LEFT JOIN item_stats ist ON ist.user_id = tu.user_id
    LEFT JOIN partner_stats ps ON ps.user_id = tu.user_id
    LEFT JOIN personal_receipt_stats prs ON prs.user_id = tu.user_id
  )
  INSERT INTO public.notifications (
    user_id, type, severity, entity_type, entity_id, payload, dedupe_key
  )
  SELECT
    c.user_id,
    'weekly_digest',
    'info',
    NULL,
    NULL,
    jsonb_build_object(
      'active_warranties', c.active_warranties,
      'expiring_30d', c.expiring_30d,
      'new_receipts_7d', c.new_receipts_7d,
      'week_key', c.week_key
    ),
    'weekly_digest:' || c.week_key
  FROM combined c
  WHERE c.active_warranties > 0 OR c.expiring_30d > 0 OR c.new_receipts_7d > 0
  ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'cron') THEN
    PERFORM cron.schedule('valuon-daily-warranty-notifications', '0 * * * *', 'SELECT public.generate_warranty_notifications();');
    PERFORM cron.schedule('valuon-weekly-digest-notifications', '0 * * * *', 'SELECT public.generate_weekly_digest_notifications();');
  END IF;
END $$;
