-- Track per-shop daily receipt email usage (default 30/day) and global Brevo fallback count
CREATE TABLE IF NOT EXISTS public.shop_email_daily_usage (
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  usage_date date NOT NULL DEFAULT CURRENT_DATE,
  sent_count integer NOT NULL DEFAULT 0 CHECK (sent_count >= 0),
  brevo_count integer NOT NULL DEFAULT 0 CHECK (brevo_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (shop_id, usage_date)
);

CREATE INDEX IF NOT EXISTS idx_shop_email_daily_usage_date
  ON public.shop_email_daily_usage (usage_date);

ALTER TABLE public.shop_email_daily_usage ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'shop_email_daily_usage'
      AND policyname = 'shop_owners_read_email_usage'
  ) THEN
    CREATE POLICY shop_owners_read_email_usage
      ON public.shop_email_daily_usage
      FOR SELECT
      TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.shops s
          WHERE s.id = shop_email_daily_usage.shop_id
            AND s.owner_id = auth.uid()
        )
      );
  END IF;
END $$;

REVOKE ALL ON public.shop_email_daily_usage FROM PUBLIC, anon;
GRANT SELECT ON public.shop_email_daily_usage TO authenticated;
GRANT ALL ON public.shop_email_daily_usage TO service_role;

CREATE OR REPLACE FUNCTION public.reserve_receipt_email_quota(
  p_shop_id uuid,
  p_daily_limit integer DEFAULT 30
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_limit integer := GREATEST(1, COALESCE(p_daily_limit, 30));
  v_today date := (now() AT TIME ZONE 'UTC')::date;
  v_used integer := 0;
  v_brevo_global integer := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('receipt_email_quota:' || p_shop_id::text || ':' || v_today::text));

  INSERT INTO public.shop_email_daily_usage (shop_id, usage_date, sent_count, brevo_count, updated_at)
  VALUES (p_shop_id, v_today, 0, 0, now())
  ON CONFLICT (shop_id, usage_date) DO NOTHING;

  SELECT sent_count INTO v_used
  FROM public.shop_email_daily_usage
  WHERE shop_id = p_shop_id AND usage_date = v_today
  FOR UPDATE;

  SELECT COALESCE(SUM(brevo_count), 0) INTO v_brevo_global
  FROM public.shop_email_daily_usage
  WHERE usage_date = v_today;

  IF v_used >= v_limit THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'used', v_used,
      'limit', v_limit,
      'brevo_global_used', v_brevo_global
    );
  END IF;

  UPDATE public.shop_email_daily_usage
  SET sent_count = sent_count + 1,
      updated_at = now()
  WHERE shop_id = p_shop_id AND usage_date = v_today
  RETURNING sent_count INTO v_used;

  RETURN jsonb_build_object(
    'allowed', true,
    'used', v_used,
    'limit', v_limit,
    'brevo_global_used', v_brevo_global
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.reserve_receipt_email_quota(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_receipt_email_quota(uuid, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.finalize_receipt_email_usage(
  p_shop_id uuid,
  p_succeeded boolean,
  p_used_brevo boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_today date := (now() AT TIME ZONE 'UTC')::date;
BEGIN
  IF p_succeeded THEN
    IF p_used_brevo THEN
      UPDATE public.shop_email_daily_usage
      SET brevo_count = brevo_count + 1,
          updated_at = now()
      WHERE shop_id = p_shop_id AND usage_date = v_today;
    END IF;
  ELSE
    UPDATE public.shop_email_daily_usage
    SET sent_count = GREATEST(0, sent_count - 1),
        updated_at = now()
    WHERE shop_id = p_shop_id AND usage_date = v_today;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.finalize_receipt_email_usage(uuid, boolean, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_receipt_email_usage(uuid, boolean, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.get_shop_email_quota(p_shop_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_today date := (now() AT TIME ZONE 'UTC')::date;
  v_limit integer := 30;
  v_used integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.shops s
    WHERE s.id = p_shop_id AND s.owner_id = v_uid
  ) THEN
    RAISE EXCEPTION 'SHOP_NOT_FOUND_OR_FORBIDDEN';
  END IF;

  SELECT COALESCE(sent_count, 0) INTO v_used
  FROM public.shop_email_daily_usage
  WHERE shop_id = p_shop_id AND usage_date = v_today;

  RETURN jsonb_build_object(
    'used', COALESCE(v_used, 0),
    'limit', v_limit,
    'remaining', GREATEST(0, v_limit - COALESCE(v_used, 0))
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.get_shop_email_quota(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_shop_email_quota(uuid) TO authenticated, service_role;
