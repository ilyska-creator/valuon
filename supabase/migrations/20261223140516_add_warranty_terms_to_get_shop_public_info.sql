DROP FUNCTION IF EXISTS public.get_shop_public_info(uuid);
CREATE OR REPLACE FUNCTION public.get_shop_public_info(p_shop_id uuid)
 RETURNS TABLE(shop_name text, address text, country text, tax_id text, logo_path text, contact_email text, contact_phone text, warranty_terms text)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
    SELECT
        s.shop_name,
        s.address,
        s.country,
        s.tax_id,
        s.logo_path,
        s.contact_email,
        s.contact_phone,
        s.warranty_terms
    FROM public.shops s
    WHERE s.id = p_shop_id
    LIMIT 1;
$function$
;
REVOKE ALL ON FUNCTION get_shop_public_info(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION get_shop_public_info(uuid) TO anon;
GRANT EXECUTE ON FUNCTION get_shop_public_info(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION get_shop_public_info(uuid) TO service_role;
