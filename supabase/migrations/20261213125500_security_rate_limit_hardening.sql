-- Security & Rate Limit Hardening
-- 1. Add pg_advisory_xact_lock to check_and_log_rate_limit to close TOCTOU burst race.
-- 2. Add per-user rate limiting (20 checks / 10 min) inside check_phone_available to prevent phone enumeration.

CREATE OR REPLACE FUNCTION public.check_and_log_rate_limit(
  p_bucket text,
  p_subject text,
  p_limit integer DEFAULT 60,
  p_window interval DEFAULT '00:01:00'::interval
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_count integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(p_bucket || ':' || p_subject));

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
$function$;

REVOKE ALL ON FUNCTION public.check_and_log_rate_limit(text, text, integer, interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_and_log_rate_limit(text, text, integer, interval) TO service_role;

CREATE OR REPLACE FUNCTION public.check_phone_available(p_phone text)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_clean text := NULLIF(btrim(COALESCE(p_phone, '')), '');
  v_uid uuid := auth.uid();
  v_allowed boolean;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;

  v_allowed := public.check_and_log_rate_limit(
    'check_phone_available',
    v_uid::text,
    20,
    '00:10:00'::interval
  );

  IF NOT v_allowed THEN
    RAISE EXCEPTION 'RATE_LIMITED';
  END IF;

  IF v_clean IS NULL OR v_clean !~ '^\+[1-9][0-9]{6,14}$' THEN
    RETURN false;
  END IF;

  RETURN NOT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE phone = v_clean
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.check_phone_available(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_phone_available(text) TO authenticated, service_role;
