-- Add compact non-enumerable short_code (10 alphanumeric chars) for clean /r/<code> verification & share URLs.

ALTER TABLE public.business_receipts
  ADD COLUMN IF NOT EXISTS short_code text;

UPDATE public.business_receipts
SET short_code = substr(
  translate(encode(extensions.gen_random_bytes(9), 'base64'), '+/=', 'aBc'),
  1,
  10
)
WHERE short_code IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS business_receipts_short_code_uidx
  ON public.business_receipts (short_code)
  WHERE short_code IS NOT NULL;
