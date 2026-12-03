-- 1. Drop legacy issue_business_receipt overloads (20-arg and 21-arg), keeping only the current 23-arg version
DROP FUNCTION IF EXISTS public.issue_business_receipt(
  uuid, text, numeric, numeric, numeric, timestamptz, text, text, text,
  text, text, text, text, text, text, uuid, text, jsonb, bigint, smallint
);

DROP FUNCTION IF EXISTS public.issue_business_receipt(
  uuid, text, numeric, numeric, numeric, timestamptz, text, text, text,
  text, text, text, text, text, text, uuid, text, jsonb, bigint, smallint, text
);

-- 2. Revoke direct EXECUTE on trigger function notify_profile_phone_change() (closes Supabase Security Advisor WARN)
REVOKE ALL ON FUNCTION public.notify_profile_phone_change() FROM PUBLIC, anon, authenticated;
