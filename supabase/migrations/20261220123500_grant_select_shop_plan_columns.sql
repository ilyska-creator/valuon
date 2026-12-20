-- Grant column-level SELECT on plan and daily_email_limit to authenticated
-- (public.shops uses column-level SELECT/UPDATE grants to protect private_key)
GRANT SELECT (plan, daily_email_limit) ON public.shops TO authenticated;
