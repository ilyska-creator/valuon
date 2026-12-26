-- Backend audit hardening bundle (#4, #5, #6, #7, #9, #10A)

-- 1. (#4) Drop obsolete duplicate RPC overloads
DROP FUNCTION IF EXISTS public.issue_business_receipt(
  uuid, text, numeric, numeric, numeric, timestamptz, text, text, text,
  text, text, text, text, text, text, uuid, text, jsonb, bigint, smallint,
  text, text, uuid
);
DROP FUNCTION IF EXISTS public.verify_get_receipt(text);

-- 2. (#5) Add external_line_item_id to receipt_items & persist in issue_business_receipt
ALTER TABLE public.receipt_items
  ADD COLUMN IF NOT EXISTS external_line_item_id text;

CREATE OR REPLACE FUNCTION public.issue_business_receipt(
  p_shop_id uuid,
  p_customer_email text,
  p_net_total numeric,
  p_vat_amount numeric,
  p_gross_total numeric,
  p_purchase_date timestamp with time zone,
  p_payment_method text,
  p_status text,
  p_fiscal_hash text,
  p_shop_name text,
  p_tax_id text,
  p_address text,
  p_logo_path text,
  p_country text,
  p_currency text,
  p_pos_terminal_id uuid,
  p_pos_serial text,
  p_items jsonb,
  p_receipt_number bigint,
  p_sig_version smallint,
  p_idempotency_key text DEFAULT NULL::text,
  p_customer_phone text DEFAULT NULL::text,
  p_customer_user_id uuid DEFAULT NULL::uuid,
  p_short_code text DEFAULT NULL::text,
  p_claim_token text DEFAULT NULL::text,
  p_external_order_id text DEFAULT NULL::text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_receipt public.business_receipts%rowtype;
  v_claim_token text := nullif(btrim(coalesce(p_claim_token, '')), '');
  v_claim_expires_at timestamptz := case when v_claim_token is not null then now() + interval '7 days' else null end;
begin
  insert into public.business_receipts (
    receipt_number, sig_version, idempotency_key,
    shop_id, customer_email, customer_phone, customer_user_id,
    net_total, vat_amount, gross_total,
    purchase_date, payment_method, status, fiscal_hash,
    shop_name, tax_id, address, logo_path, country, currency,
    pos_terminal_id, pos_serial,
    short_code, claim_token, claim_expires_at, external_order_id
  ) values (
    coalesce(p_receipt_number, nextval('public.receipt_number_seq'::regclass)),
    coalesce(p_sig_version, 1),
    nullif(btrim(coalesce(p_idempotency_key, '')), ''),
    p_shop_id, p_customer_email, nullif(btrim(coalesce(p_customer_phone, '')), ''), p_customer_user_id,
    p_net_total, p_vat_amount, p_gross_total,
    p_purchase_date, p_payment_method, p_status, p_fiscal_hash,
    p_shop_name, p_tax_id, p_address, p_logo_path, p_country, p_currency,
    p_pos_terminal_id, p_pos_serial,
    nullif(btrim(coalesce(p_short_code, '')), ''),
    v_claim_token,
    v_claim_expires_at,
    nullif(btrim(coalesce(p_external_order_id, '')), '')
  )
  returning * into v_receipt;

  insert into public.receipt_items (
    receipt_id, item_name, item_kind, serial_number, external_line_item_id,
    qty, unit_price, vat_rate, warranty_months, warranty_days,
    discount_rate, category, net_total, vat_amount, gross_total, sort_order, currency
  )
  select
    v_receipt.id,
    (item->>'item_name'),
    case when item->>'item_kind' = 'service' then 'service' else 'product' end,
    left(nullif(btrim(coalesce(item->>'serial_number', '')), ''), 80),
    left(nullif(btrim(coalesce(item->>'external_line_item_id', '')), ''), 120),
    (item->>'qty')::numeric,
    (item->>'unit_price')::numeric,
    (item->>'vat_rate')::numeric,
    coalesce((item->>'warranty_months')::integer, 0),
    coalesce((item->>'warranty_days')::integer, 0),
    (item->>'discount_rate')::numeric,
    nullif(item->>'category', ''),
    (item->>'net_total')::numeric,
    (item->>'vat_amount')::numeric,
    (item->>'gross_total')::numeric,
    (item->>'sort_order')::integer,
    p_currency
  from jsonb_array_elements(p_items) as item;

  return jsonb_build_object(
    'id', v_receipt.id,
    'receipt_number', v_receipt.receipt_number,
    'sig_version', v_receipt.sig_version,
    'short_code', v_receipt.short_code,
    'claim_token', v_receipt.claim_token,
    'claim_expires_at', v_receipt.claim_expires_at,
    'external_order_id', v_receipt.external_order_id
  );
end;
$function$;

-- 3. (#6) Retry cron for unsent push notifications
ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS push_retry_count smallint NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION public.retry_unsent_push_notifications()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'vault', 'net'
AS $function$
DECLARE
  v_secret text;
  v_base_url text;
  v_notif record;
  v_dispatched integer := 0;
BEGIN
  SELECT decrypted_secret INTO v_secret
  FROM vault.decrypted_secrets
  WHERE name = 'valuon_push_webhook_secret'
  LIMIT 1;

  IF v_secret IS NULL THEN
    RETURN 0;
  END IF;

  SELECT decrypted_secret INTO v_base_url
  FROM vault.decrypted_secrets
  WHERE name = 'valuon_edge_base_url'
  LIMIT 1;

  v_base_url := rtrim(COALESCE(nullif(btrim(v_base_url), ''), 'https://qjnzawjivqvgupbgxdao.supabase.co'), '/');

  FOR v_notif IN
    SELECT n.id
    FROM public.notifications n
    WHERE n.push_sent_at IS NULL
      AND n.read_at IS NULL
      AND n.dismissed_at IS NULL
      AND n.push_retry_count < 3
      AND n.type NOT IN ('setup_email', 'setup_password')
      AND n.created_at >= now() - interval '24 hours'
      AND n.created_at <= now() - interval '2 minutes'
      AND (
        EXISTS (SELECT 1 FROM public.push_subscriptions ps WHERE ps.user_id = n.user_id)
        OR EXISTS (
          SELECT 1 FROM public.profiles p
          WHERE p.id = n.user_id
            AND p.telegram_chat_id IS NOT NULL
            AND COALESCE(p.telegram_alerts, true) = true
        )
      )
    ORDER BY n.created_at ASC
    LIMIT 50
  LOOP
    UPDATE public.notifications
    SET push_retry_count = push_retry_count + 1
    WHERE id = v_notif.id;

    BEGIN
      PERFORM net.http_post(
        url := v_base_url || '/functions/v1/send-push',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-push-secret', v_secret
        ),
        body := jsonb_build_object('notification_id', v_notif.id)
      );
      v_dispatched := v_dispatched + 1;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END LOOP;

  RETURN v_dispatched;
END;
$function$;

REVOKE ALL ON FUNCTION public.retry_unsent_push_notifications() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.retry_unsent_push_notifications() TO service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'valuon-retry-unsent-push') THEN
    PERFORM cron.unschedule('valuon-retry-unsent-push');
  END IF;
  PERFORM cron.schedule(
    'valuon-retry-unsent-push',
    '*/5 * * * *',
    $cron$SELECT public.retry_unsent_push_notifications();$cron$
  );
END $$;

-- 4. (#7) Close GDPR erasure gaps in gdpr_prepare_account_deletion
CREATE OR REPLACE FUNCTION public.gdpr_prepare_account_deletion(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_email text;
  v_phone text;
  v_phone_verified boolean := false;
  v_tg_chat_id bigint;
  v_tg_lang text := 'en';
  v_receipt_paths text[] := ARRAY[]::text[];
  v_shop_logo_paths text[] := ARRAY[]::text[];
  v_shop_action text := 'none';
  v_shop record;
  v_shop_receipt_count bigint;
  v_rec record;
  v_att jsonb;
  v_att_path text;
BEGIN
  PERFORM set_config('valuon.gdpr_erasure', 'on', true);

  SELECT NULLIF(btrim(email), '')
  INTO v_email
  FROM auth.users
  WHERE id = p_user_id;

  SELECT
    NULLIF(btrim(phone), ''),
    COALESCE(phone_verified, false),
    telegram_chat_id,
    COALESCE(NULLIF(btrim(telegram_lang), ''), 'en')
  INTO v_phone, v_phone_verified, v_tg_chat_id, v_tg_lang
  FROM public.profiles
  WHERE id = p_user_id;

  v_phone_verified := COALESCE(v_phone_verified, false);
  v_tg_lang := COALESCE(v_tg_lang, 'en');

  FOR v_rec IN
    SELECT file_path, attachments
    FROM public.receipts
    WHERE user_id = p_user_id
  LOOP
    IF v_rec.file_path IS NOT NULL AND btrim(v_rec.file_path) <> '' THEN
      v_receipt_paths := array_append(v_receipt_paths, btrim(v_rec.file_path));
    END IF;
    IF jsonb_typeof(v_rec.attachments) = 'array' THEN
      FOR v_att IN SELECT value FROM jsonb_array_elements(v_rec.attachments)
      LOOP
        v_att_path := COALESCE(NULLIF(btrim(v_att->>'path'), ''), NULLIF(btrim(v_att->>'file_path'), ''));
        IF v_att_path IS NOT NULL THEN
          v_receipt_paths := array_append(v_receipt_paths, v_att_path);
        END IF;
      END LOOP;
    END IF;
  END LOOP;

  FOR v_shop IN
    SELECT id, logo_path
    FROM public.shops
    WHERE owner_id = p_user_id
  LOOP
    SELECT count(*) INTO v_shop_receipt_count
    FROM public.business_receipts
    WHERE shop_id = v_shop.id;

    IF v_shop_receipt_count = 0 THEN
      UPDATE public.receipts
      SET shop_id = NULL
      WHERE shop_id = v_shop.id;

      DELETE FROM public.shops
      WHERE id = v_shop.id;

      IF v_shop.logo_path IS NOT NULL AND btrim(v_shop.logo_path) <> '' THEN
        v_shop_logo_paths := array_append(v_shop_logo_paths, btrim(v_shop.logo_path));
      END IF;
      v_shop_action := 'deleted';
    ELSE
      DELETE FROM public.shop_products
      WHERE shop_id = v_shop.id;

      UPDATE public.pos_terminals
      SET is_active = false
      WHERE shop_id = v_shop.id;

      UPDATE public.shops
      SET
        owner_id = NULL,
        private_key = NULL,
        contact_email = NULL,
        contact_phone = NULL
      WHERE id = v_shop.id;

      v_shop_action := 'anonymized';
    END IF;
  END LOOP;

  UPDATE public.receipt_events
  SET actor_id = NULL
  WHERE actor_id = p_user_id;

  -- Anonymize buyer PII and revoke pending claim tokens on erased receipts
  UPDATE public.business_receipts
  SET
    customer_user_id = NULL,
    customer_email = NULL,
    customer_phone = NULL,
    claim_token = NULL,
    claim_expires_at = NULL
  WHERE customer_user_id = p_user_id
     OR (
       customer_user_id IS NULL
       AND (
         (v_email IS NOT NULL AND lower(btrim(customer_email)) = lower(v_email))
         OR (v_phone_verified IS TRUE AND v_phone IS NOT NULL AND customer_phone = v_phone)
       )
     );

  -- Purge Telegram web login tokens immediately
  DELETE FROM public.telegram_login_tokens
  WHERE user_id = p_user_id
     OR (v_tg_chat_id IS NOT NULL AND telegram_chat_id = v_tg_chat_id);

  -- Scrub deleted buyer's email from merchant receipt_claimed notification payloads
  IF v_email IS NOT NULL THEN
    UPDATE public.notifications
    SET payload = payload - 'customer_email'
    WHERE type = 'receipt_claimed'
      AND payload ? 'customer_email'
      AND lower(btrim(payload->>'customer_email')) = lower(v_email);
  END IF;

  DELETE FROM public.items
  WHERE user_id = p_user_id;

  RETURN jsonb_build_object(
    'receipt_paths', to_jsonb(v_receipt_paths),
    'shop_logo_paths', to_jsonb(v_shop_logo_paths),
    'telegram_chat_id', v_tg_chat_id,
    'telegram_lang', v_tg_lang,
    'shop_action', v_shop_action
  );
END;
$function$;

-- 5. (#9) Optimize generate_weekly_digest_notifications to only aggregate target_users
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
          CASE
            WHEN COALESCE(i.warranty_days, 0) > 0 AND i.purchase_date IS NOT NULL
              THEN (i.purchase_date + make_interval(days => i.warranty_days))::date
            WHEN COALESCE(i.warranty_months, 0) > 0 AND i.purchase_date IS NOT NULL
              THEN (i.purchase_date + make_interval(months => i.warranty_months))::date
            ELSE NULL END
        ) >= CURRENT_DATE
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
        ) - CURRENT_DATE) BETWEEN 0 AND 30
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
          ) >= CURRENT_DATE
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
          ) - CURRENT_DATE) BETWEEN 0 AND 30
      ) AS expiring_partner
    FROM public.business_receipts br
    JOIN target_users tu ON tu.user_id = br.customer_user_id
    LEFT JOIN public.receipt_items ri ON ri.receipt_id = br.id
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

-- 6. (#10A) Allow image/webp in shop-logos Storage bucket
UPDATE storage.buckets
SET allowed_mime_types = array_append(allowed_mime_types, 'image/webp')
WHERE id = 'shop-logos'
  AND allowed_mime_types IS NOT NULL
  AND NOT ('image/webp' = ANY(allowed_mime_types));
