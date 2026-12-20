-- Optional shop warranty disclaimer/terms shown on /verify, email receipts, and PDF receipts
ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS warranty_terms text
    CHECK (warranty_terms IS NULL OR char_length(warranty_terms) <= 350);

COMMENT ON COLUMN public.shops.warranty_terms IS 'Optional shop warranty disclaimer/terms shown on /verify, email receipts, and PDF receipts (max 350 chars).';

GRANT SELECT (warranty_terms) ON public.shops TO authenticated;
GRANT UPDATE (warranty_terms) ON public.shops TO authenticated;
