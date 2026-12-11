-- Fix Telegram notification delivery for users without Web Push subscriptions,
-- plus partial-refund warranty cleanup, warranty rename/date-revert sync,
-- and personal receipts inclusion in weekly digest.

CREATE OR REPLACE FUNCTION public.trg_dispatch_notification_push()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'vault', 'net'
AS $function$
DECLARE
  v_should_dispatch boolean;
  v_secret text;
BEGIN
  -- Dispatch if user has either a Web Push subscription OR Telegram alerts enabled
  SELECT (
    EXISTS (
      SELECT 1 FROM public.push_subscriptions WHERE user_id = NEW.user_id
    )
    OR EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = NEW.user_id
        AND telegram_chat_id IS NOT NULL
        AND COALESCE(telegram_alerts, true) = true
    )
  ) INTO v_should_dispatch;

  IF NOT v_should_dispatch THEN
    RETURN NEW;
  END IF;

  SELECT decrypted_secret
  INTO v_secret
  FROM vault.decrypted_secrets
  WHERE name = 'valuon_push_webhook_secret'
  LIMIT 1;

  IF v_secret IS NULL THEN
    RETURN NEW;
  END IF;

  PERFORM net.http_post(
    url := 'https://qjnzawjivqvgupbgxdao.supabase.co/functions/v1/send-push',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-push-secret', v_secret
    ),
    body := jsonb_build_object('notification_id', NEW.id)
  );

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Never block notification inserts if pg_net fails
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.trg_notify_receipt_event()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_receipt record;
  v_type text;
  v_severity text;
BEGIN
  SELECT id, customer_user_id, receipt_number, shop_name, gross_total, refunded_amount, currency
  INTO v_receipt
  FROM public.business_receipts
  WHERE id = NEW.receipt_id;

  IF NOT FOUND OR v_receipt.customer_user_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.event_type = 'voided' THEN
    v_type := 'receipt_voided';
    v_severity := 'danger';
  ELSIF NEW.event_type = 'refunded' THEN
    v_type := 'receipt_refunded';
    v_severity := 'warning';
  ELSIF NEW.event_type = 'partially_refunded' THEN
    v_type := 'receipt_partially_refunded';
    v_severity := 'warning';
  ELSE
    RETURN NEW;
  END IF;

  INSERT INTO public.notifications (
    user_id, type, severity, entity_type, entity_id, payload, dedupe_key, created_at
  ) VALUES (
    v_receipt.customer_user_id,
    v_type,
    v_severity,
    'business_receipt',
    v_receipt.id::text,
    jsonb_build_object(
      'receipt_id', v_receipt.id,
      'receipt_number', v_receipt.receipt_number,
      'shop_name', v_receipt.shop_name,
      'amount_delta', NEW.amount_delta,
      'gross_total', v_receipt.gross_total,
      'refunded_amount', v_receipt.refunded_amount,
      'currency', v_receipt.currency,
      'reason', NEW.reason,
      'status_changed_at', NEW.created_at
    ),
    'receipt_event:' || NEW.id::text,
    COALESCE(NEW.created_at, now())
  )
  ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;

  -- Dismiss active warranty notifications for items of voided/refunded receipts
  -- OR items that became fully refunded during a partial refund
  IF NEW.event_type IN ('voided', 'refunded') THEN
    UPDATE public.notifications n
    SET dismissed_at = now()
    WHERE n.user_id = v_receipt.customer_user_id
      AND n.dismissed_at IS NULL
      AND n.type LIKE 'warranty_%'
      AND n.entity_type = 'receipt_item'
      AND n.entity_id IN (
        SELECT ri.id::text FROM public.receipt_items ri WHERE ri.receipt_id = v_receipt.id
      );
  ELSIF NEW.event_type = 'partially_refunded' THEN
    UPDATE public.notifications n
    SET dismissed_at = now()
    WHERE n.user_id = v_receipt.customer_user_id
      AND n.dismissed_at IS NULL
      AND n.type LIKE 'warranty_%'
      AND n.entity_type = 'receipt_item'
      AND n.entity_id IN (
        SELECT ri.id::text
        FROM public.receipt_items ri
        WHERE ri.receipt_id = v_receipt.id
          AND COALESCE(ri.refunded_qty, 0) >= ri.qty
      );
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.trg_notify_item_warranty_sync()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_end_date date;
  v_days integer;
  v_alerts boolean := true;
  v_type text;
  v_severity text;
  v_bucket text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE public.notifications
    SET dismissed_at = now(), dedupe_key = NULL
    WHERE user_id = OLD.user_id
      AND entity_type = 'item'
      AND entity_id = OLD.id::text
      AND type LIKE 'warranty_%'
      AND dismissed_at IS NULL;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND (
    NEW.warranty_end_date IS DISTINCT FROM OLD.warranty_end_date
    OR NEW.warranty_months IS DISTINCT FROM OLD.warranty_months
    OR NEW.purchase_date IS DISTINCT FROM OLD.purchase_date
  ) THEN
    -- Clear dedupe_key on dismissed rows so reverting a warranty date can re-notify cleanly
    UPDATE public.notifications
    SET dismissed_at = now(), dedupe_key = NULL
    WHERE user_id = NEW.user_id
      AND entity_type = 'item'
      AND entity_id = NEW.id::text
      AND type LIKE 'warranty_%'
      AND dismissed_at IS NULL;
  ELSIF TG_OP = 'UPDATE' AND NEW.name IS DISTINCT FROM OLD.name THEN
    UPDATE public.notifications
    SET payload = jsonb_set(COALESCE(payload, '{}'::jsonb), '{item_name}', to_jsonb(NEW.name), true)
    WHERE user_id = NEW.user_id
      AND entity_type = 'item'
      AND entity_id = NEW.id::text
      AND type LIKE 'warranty_%'
      AND dismissed_at IS NULL;
  END IF;

  v_end_date := COALESCE(
    NEW.warranty_end_date,
    CASE
      WHEN COALESCE(NEW.warranty_months, 0) > 0 AND NEW.purchase_date IS NOT NULL
        THEN (NEW.purchase_date + make_interval(months => NEW.warranty_months))::date
      ELSE NULL
    END
  );

  IF v_end_date IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(p.expiry_alerts, true)
  INTO v_alerts
  FROM public.profiles p
  WHERE p.id = NEW.user_id;

  IF NOT COALESCE(v_alerts, true) THEN
    RETURN NEW;
  END IF;

  v_days := v_end_date - CURRENT_DATE;

  IF v_days BETWEEN 8 AND 30 THEN
    v_type := 'warranty_expiring_30d';
    v_severity := 'warning';
    v_bucket := '30d';
  ELSIF v_days BETWEEN 1 AND 7 THEN
    v_type := 'warranty_expiring_7d';
    v_severity := 'warning';
    v_bucket := '7d';
  ELSIF v_days = 0 THEN
    v_type := 'warranty_expiring_today';
    v_severity := 'danger';
    v_bucket := '0d';
  ELSIF v_days BETWEEN -7 AND -1 THEN
    v_type := 'warranty_expired';
    v_severity := 'danger';
    v_bucket := 'expired';
  ELSE
    RETURN NEW;
  END IF;

  INSERT INTO public.notifications (
    user_id, type, severity, entity_type, entity_id, payload, dedupe_key
  ) VALUES (
    NEW.user_id,
    v_type,
    v_severity,
    'item',
    NEW.id::text,
    jsonb_build_object(
      'item_id', NEW.id,
      'item_name', NEW.name,
      'warranty_end_date', v_end_date,
      'purchase_date', NEW.purchase_date,
      'is_partner', false
    ),
    'warranty:item:' || NEW.id::text || ':' || v_end_date::text || ':' || v_bucket
  )
  ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;

  RETURN NEW;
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
  v_week_key text := to_char(CURRENT_DATE, 'IYYY-IW');
BEGIN
  WITH target_users AS (
    SELECT p.id AS user_id
    FROM public.profiles p
    WHERE COALESCE(p.weekly_digest, false) = true
  ),
  item_stats AS (
    SELECT
      i.user_id,
      count(*) FILTER (
        WHERE COALESCE(
          i.warranty_end_date,
          CASE WHEN COALESCE(i.warranty_months, 0) > 0 AND i.purchase_date IS NOT NULL
            THEN (i.purchase_date + make_interval(months => i.warranty_months))::date
            ELSE NULL END
        ) >= CURRENT_DATE
      ) AS active_items,
      count(*) FILTER (
        WHERE (COALESCE(
          i.warranty_end_date,
          CASE WHEN COALESCE(i.warranty_months, 0) > 0 AND i.purchase_date IS NOT NULL
            THEN (i.purchase_date + make_interval(months => i.warranty_months))::date
            ELSE NULL END
        ) - CURRENT_DATE) BETWEEN 0 AND 30
      ) AS expiring_items
    FROM public.items i
    GROUP BY i.user_id
  ),
  personal_receipt_stats AS (
    SELECT
      r.user_id,
      count(*) FILTER (WHERE r.created_at >= now() - interval '7 days') AS new_personal_7d
    FROM public.receipts r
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
            CASE WHEN COALESCE(ri.warranty_months, 0) > 0 AND COALESCE(ri.purchase_date, br.purchase_date::date) IS NOT NULL
              THEN (COALESCE(ri.purchase_date, br.purchase_date::date) + make_interval(months => ri.warranty_months))::date
              ELSE NULL END
          ) >= CURRENT_DATE
      ) AS active_partner,
      count(ri.id) FILTER (
        WHERE br.lifecycle_status NOT IN ('voided', 'refunded')
          AND COALESCE(ri.refunded_qty, 0) < ri.qty
          AND (COALESCE(
            ri.warranty_end_date,
            CASE WHEN COALESCE(ri.warranty_months, 0) > 0 AND COALESCE(ri.purchase_date, br.purchase_date::date) IS NOT NULL
              THEN (COALESCE(ri.purchase_date, br.purchase_date::date) + make_interval(months => ri.warranty_months))::date
              ELSE NULL END
          ) - CURRENT_DATE) BETWEEN 0 AND 30
      ) AS expiring_partner
    FROM public.business_receipts br
    LEFT JOIN public.receipt_items ri ON ri.receipt_id = br.id
    WHERE br.customer_user_id IS NOT NULL
    GROUP BY br.customer_user_id
  ),
  combined AS (
    SELECT
      tu.user_id,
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
      'week_key', v_week_key
    ),
    'weekly_digest:' || v_week_key
  FROM combined c
  WHERE c.active_warranties > 0 OR c.expiring_30d > 0 OR c.new_receipts_7d > 0
  ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$;
