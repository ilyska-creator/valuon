-- Track whether catalog product prices include VAT so receipt autofill converts net/gross accurately
ALTER TABLE public.shop_products
  ADD COLUMN IF NOT EXISTS price_incl_vat boolean NOT NULL DEFAULT false;
