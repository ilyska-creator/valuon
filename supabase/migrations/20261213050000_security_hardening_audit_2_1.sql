-- Security & reliability hardening (Audit section 2.1):
--   2.1.1: Remove legacy direct client INSERT policies/grants on business_receipts, receipt_items, shops
--   2.1.2: Revoke shop_api_keys & disable shop_integrations on GDPR account deletion
--   2.1.3: Skip push/Telegram dispatch for in-app-only setup_email / setup_password notifications
--   2.1.4 & 2.1.6: Shared sliding-window rate-limit table & RPC + retention indexes & pg_cron cleanup
--   2.1.10: Revoke EXECUTE on auto_preconfirm_synthetic_email_change() from PUBLIC/anon/authenticated

-- =============================================================================
-- 1. Drop legacy client INSERT policies & revoke direct INSERT grants (2.1.1)
-- =============================================================================
DROP POLICY IF EXISTS "Enable insert access for shop owners" ON public.business_receipts;
DROP POLICY IF EXISTS "receipt_items insertable by shop owner of parent receipt" ON public.receipt_items;
DROP POLICY IF EXISTS "Users can create shops" ON public.shops;

REVOKE INSERT ON public.business_receipts FROM anon, authenticated;
REVOKE INSERT ON public.receipt_items FROM anon, authenticated;
REVOKE INSERT ON public.shops FROM anon, authenticated;

-- =============================================================================
-- 2. Revoke shop_api_keys & disable shop_integrations in GDPR erasure (2.1.2)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.gdpr_prepare_account_deletion(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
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

  -- Always use auth.users.email as the sole authoritative email source
  SELECT NULLIF(btrim(email), '')
  INTO v_email
  FROM auth.users
  WHERE id = p_user_id;

  -- Do NOT touch v_email here: if no profile row exists, SELECT INTO sets target vars to NULL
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

  -- Collect all personal receipt Storage paths (legacy file_path + attachments[] JSONB)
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

  -- Handle shops owned by this user
  FOR v_shop IN
    SELECT id, logo_path
    FROM public.shops
    WHERE owner_id = p_user_id
  LOOP
    SELECT count(*) INTO v_shop_receipt_count
    FROM public.business_receipts
    WHERE shop_id = v_shop.id;

    IF v_shop_receipt_count = 0 THEN
      -- Empty shop: delete completely and mark logo for Storage cleanup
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
      -- Shop has issued receipts: close & anonymize owner while keeping public_key & receipts valid
      DELETE FROM public.shop_products
      WHERE shop_id = v_shop.id;

      UPDATE public.pos_terminals
      SET is_active = false
      WHERE shop_id = v_shop.id;

      UPDATE public.shop_api_keys
      SET revoked_at = COALESCE(revoked_at, now())
      WHERE shop_id = v_shop.id
        AND revoked_at IS NULL;

      UPDATE public.shop_integrations
      SET is_active = false,
          signing_secret = '',
          updated_at = now()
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

  -- Anonymize audit actor reference in receipt_events
  UPDATE public.receipt_events
  SET actor_id = NULL
  WHERE actor_id = p_user_id;

  -- Anonymize buyer PII ONLY on receipts owned by this user or unbound (pending) receipts matching their verified contact
  UPDATE public.business_receipts
  SET
    customer_user_id = NULL,
    customer_email = NULL,
    customer_phone = NULL
  WHERE customer_user_id = p_user_id
     OR (
       customer_user_id IS NULL
       AND (
         (v_email IS NOT NULL AND lower(btrim(customer_email)) = lower(v_email))
         OR (v_phone_verified IS TRUE AND v_phone IS NOT NULL AND customer_phone = v_phone)
       )
     );

  -- Delete user's manually added items (NO ACTION FK)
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
$$;

REVOKE ALL ON FUNCTION public.gdpr_prepare_account_deletion(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gdpr_prepare_account_deletion(uuid) TO service_role;

-- =============================================================================
-- 3. Skip push/Telegram dispatch for in-app setup_email / setup_password (2.1.3)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.trg_dispatch_notification_push()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, vault, net
AS $$
DECLARE
  v_should_dispatch boolean;
  v_secret text;
BEGIN
  -- In-app onboarding prompts must never trigger external Web Push / Telegram alerts
  IF NEW.type IN ('setup_email', 'setup_password') THEN
    RETURN NEW;
  END IF;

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
$$;

REVOKE ALL ON FUNCTION public.trg_dispatch_notification_push() FROM PUBLIC, anon, authenticated;

-- =============================================================================
-- 4. Shared rate-limit table + RPC & retention cleanup (2.1.4 & 2.1.6)
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.api_rate_limit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bucket text NOT NULL,
  subject text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.api_rate_limit_events ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS idx_api_rate_limit_bucket_subject_created
  ON public.api_rate_limit_events (bucket, subject, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_api_rate_limit_created_at
  ON public.api_rate_limit_events (created_at);

CREATE INDEX IF NOT EXISTS idx_telegram_login_tokens_expires_at
  ON public.telegram_login_tokens (expires_at);

CREATE INDEX IF NOT EXISTS idx_ecom_webhook_events_created_at
  ON public.ecom_webhook_events (created_at);

CREATE OR REPLACE FUNCTION public.check_and_log_rate_limit(
  p_bucket text,
  p_subject text,
  p_limit integer DEFAULT 60,
  p_window interval DEFAULT '00:01:00'::interval
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  SELECT count(*) INTO v_count
  FROM public.api_rate_limit_events
  WHERE bucket = p_bucket
    AND subject = p_subject
    AND created_at > now() - p_window;

  IF v_count >= p_limit THEN
    RETURN false;
  END IF;

  INSERT INTO public.api_rate_limit_events (bucket, subject)
  VALUES (p_bucket, p_subject);

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.check_and_log_rate_limit(text, text, integer, interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_and_log_rate_limit(text, text, integer, interval) TO service_role;

CREATE OR REPLACE FUNCTION public.cleanup_ephemeral_security_tables()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tg_login integer := 0;
  v_tg_verify integer := 0;
  v_rate_events integer := 0;
  v_verify_attempts integer := 0;
  v_delete_attempts integer := 0;
  v_ecom_events integer := 0;
BEGIN
  DELETE FROM public.telegram_login_tokens WHERE expires_at < now() - interval '1 hour';
  GET DIAGNOSTICS v_tg_login = ROW_COUNT;

  DELETE FROM public.telegram_verify_tokens WHERE expires_at < now() - interval '1 hour';
  GET DIAGNOSTICS v_tg_verify = ROW_COUNT;

  DELETE FROM public.api_rate_limit_events WHERE created_at < now() - interval '24 hours';
  GET DIAGNOSTICS v_rate_events = ROW_COUNT;

  DELETE FROM public.verify_attempts WHERE created_at < now() - interval '30 days';
  GET DIAGNOSTICS v_verify_attempts = ROW_COUNT;

  DELETE FROM public.delete_account_attempts WHERE created_at < now() - interval '30 days';
  GET DIAGNOSTICS v_delete_attempts = ROW_COUNT;

  DELETE FROM public.ecom_webhook_events WHERE created_at < now() - interval '30 days';
  GET DIAGNOSTICS v_ecom_events = ROW_COUNT;

  RETURN jsonb_build_object(
    'telegram_login_tokens', v_tg_login,
    'telegram_verify_tokens', v_tg_verify,
    'api_rate_limit_events', v_rate_events,
    'verify_attempts', v_verify_attempts,
    'delete_account_attempts', v_delete_attempts,
    'ecom_webhook_events', v_ecom_events
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_ephemeral_security_tables() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_ephemeral_security_tables() TO service_role;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM cron.job WHERE jobname = 'valuon-daily-security-cleanup'
  ) THEN
    PERFORM cron.schedule(
      'valuon-daily-security-cleanup',
      '30 3 * * *',
      'SELECT public.cleanup_ephemeral_security_tables();'
    );
  END IF;
END $$;

-- =============================================================================
-- 5. Revoke anon/authenticated EXECUTE on trigger fn (2.1.10 Advisor fix)
-- =============================================================================
REVOKE ALL ON FUNCTION public.auto_preconfirm_synthetic_email_change() FROM PUBLIC, anon, authenticated;
