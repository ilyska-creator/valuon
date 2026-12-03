-- Server-side per-user rate limiting for delete-account password/identity verification
-- Prevents brute-force password guessing via verify_user_password RPC.

CREATE TABLE IF NOT EXISTS public.delete_account_attempts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_delete_account_attempts_user_created
  ON public.delete_account_attempts (user_id, created_at DESC);

ALTER TABLE public.delete_account_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.delete_account_attempts FROM PUBLIC, anon, authenticated;

COMMENT ON TABLE public.delete_account_attempts IS
  'Intentionally locked down via RLS with no client policies; accessed only by service_role via check_and_log_delete_attempt().';

CREATE OR REPLACE FUNCTION public.check_and_log_delete_attempt(
  p_user_id uuid,
  p_limit integer DEFAULT 5,
  p_window interval DEFAULT interval '15 minutes'
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_recent_count integer;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT count(*)::integer
  INTO v_recent_count
  FROM public.delete_account_attempts
  WHERE user_id = p_user_id
    AND created_at > (now() - p_window);

  IF v_recent_count >= p_limit THEN
    RETURN false;
  END IF;

  INSERT INTO public.delete_account_attempts (user_id)
  VALUES (p_user_id);

  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.check_and_log_delete_attempt(uuid, integer, interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_and_log_delete_attempt(uuid, integer, interval) TO service_role;
