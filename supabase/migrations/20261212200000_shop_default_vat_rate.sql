-- Add editable default VAT rate (%) per shop for pre-filling receipt items & catalog products.

ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS default_vat_rate numeric(5,2) NOT NULL DEFAULT 0
  CHECK (default_vat_rate >= 0 AND default_vat_rate <= 100);
