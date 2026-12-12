-- Grant column-level privileges on default_vat_rate to authenticated users
-- (public.shops uses column-level grants to keep private_key inaccessible).

GRANT SELECT (default_vat_rate), INSERT (default_vat_rate), UPDATE (default_vat_rate)
  ON public.shops TO authenticated;
