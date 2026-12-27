-- Allow sig_version = 3 (Ed25519 signature covering immutable warranty_terms snapshot)
ALTER TABLE public.business_receipts
  DROP CONSTRAINT IF EXISTS business_receipts_sig_version_check;

ALTER TABLE public.business_receipts
  ADD CONSTRAINT business_receipts_sig_version_check
  CHECK (sig_version = ANY (ARRAY[1, 2, 3]));
