-- Add GDPR Art. 28 Data Processing Agreement (DPA) acceptance tracking to shops
ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS dpa_accepted_at timestamptz,
  ADD COLUMN IF NOT EXISTS dpa_version text;

COMMENT ON COLUMN public.shops.dpa_accepted_at IS 'Timestamp when the merchant accepted the Valuon Data Processing Agreement (GDPR Art. 28)';
COMMENT ON COLUMN public.shops.dpa_version IS 'Version identifier of the Data Processing Agreement accepted by the merchant (e.g. 2026-12)';
