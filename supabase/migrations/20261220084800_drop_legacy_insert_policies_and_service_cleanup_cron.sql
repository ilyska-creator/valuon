-- 1. Drop dead legacy INSERT RLS policies (INSERT privileges were already revoked from authenticated/anon)
DROP POLICY IF EXISTS "Enable insert access for shop owners" ON public.business_receipts;
DROP POLICY IF EXISTS "receipt_items insertable by shop owner of parent receipt" ON public.receipt_items;
DROP POLICY IF EXISTS "Users can create shops" ON public.shops;

-- 2. Nightly cleanup function for internal service / rate-limit / token tables
CREATE OR REPLACE FUNCTION public.cleanup_service_tables()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_verify_deleted integer := 0;
  v_rl_deleted integer := 0;
  v_tg_verify_deleted integer := 0;
  v_tg_login_deleted integer := 0;
  v_del_acc_deleted integer := 0;
  v_email_usage_deleted integer := 0;
BEGIN
  DELETE FROM public.verify_attempts
  WHERE created_at < now() - interval '30 days';
  GET DIAGNOSTICS v_verify_deleted = ROW_COUNT;

  DELETE FROM public.api_rate_limit_events
  WHERE created_at < now() - interval '30 days';
  GET DIAGNOSTICS v_rl_deleted = ROW_COUNT;

  DELETE FROM public.telegram_verify_tokens
  WHERE created_at < now() - interval '30 days';
  GET DIAGNOSTICS v_tg_verify_deleted = ROW_COUNT;

  DELETE FROM public.telegram_login_tokens
  WHERE created_at < now() - interval '30 days';
  GET DIAGNOSTICS v_tg_login_deleted = ROW_COUNT;

  DELETE FROM public.delete_account_attempts
  WHERE created_at < now() - interval '30 days';
  GET DIAGNOSTICS v_del_acc_deleted = ROW_COUNT;

  DELETE FROM public.shop_email_daily_usage
  WHERE usage_date < (CURRENT_DATE - 90);
  GET DIAGNOSTICS v_email_usage_deleted = ROW_COUNT;

  RETURN jsonb_build_object(
    'verify_attempts', v_verify_deleted,
    'api_rate_limit_events', v_rl_deleted,
    'telegram_verify_tokens', v_tg_verify_deleted,
    'telegram_login_tokens', v_tg_login_deleted,
    'delete_account_attempts', v_del_acc_deleted,
    'shop_email_daily_usage', v_email_usage_deleted
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_service_tables() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_service_tables() TO service_role;

-- 3. Schedule nightly pg_cron job at 03:30 UTC (idempotent)
DO $$
DECLARE
  v_existing_jobid bigint;
BEGIN
  SELECT jobid INTO v_existing_jobid
  FROM cron.job
  WHERE jobname = 'valuon-nightly-service-cleanup'
  LIMIT 1;

  IF v_existing_jobid IS NOT NULL THEN
    PERFORM cron.unschedule(v_existing_jobid);
  END IF;

  PERFORM cron.schedule(
    'valuon-nightly-service-cleanup',
    '30 3 * * *',
    'SELECT public.cleanup_service_tables();'
  );
END;
$$;
