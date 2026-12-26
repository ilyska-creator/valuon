-- Move pg_net out of public into extensions schema (pg_net is non-relocatable)
-- and tighten EXECUTE grants on SECURITY DEFINER RPCs.

CREATE SCHEMA IF NOT EXISTS extensions;
DROP EXTENSION IF EXISTS pg_net;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

-- check_phone_available is unused by client code; restrict to service_role only.
REVOKE ALL ON FUNCTION public.check_phone_available(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_phone_available(text) TO service_role;

-- get_shop_public_info is only called from authenticated dashboard views; revoke anon access.
REVOKE ALL ON FUNCTION public.get_shop_public_info(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_shop_public_info(uuid) TO authenticated, service_role;
