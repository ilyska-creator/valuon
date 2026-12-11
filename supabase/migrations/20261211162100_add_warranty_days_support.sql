-- Add warranty_days support alongside warranty_months across items, receipt_items, shop_products.
-- Applied live via add_warranty_days_columns, update_warranty_days_functions,
-- update_warranty_days_notifications, update_weekly_digest_warranty_days.

ALTER TABLE public.items
  ADD COLUMN IF NOT EXISTS warranty_days integer NOT NULL DEFAULT 0;

ALTER TABLE public.receipt_items
  ADD COLUMN IF NOT EXISTS warranty_days integer NOT NULL DEFAULT 0;

ALTER TABLE public.shop_products
  ADD COLUMN IF NOT EXISTS warranty_days integer NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'items_warranty_days_range' AND conrelid = 'public.items'::regclass
  ) THEN
    ALTER TABLE public.items
      ADD CONSTRAINT items_warranty_days_range CHECK (warranty_days >= 0 AND warranty_days <= 3650);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'receipt_items_warranty_days_range' AND conrelid = 'public.receipt_items'::regclass
  ) THEN
    ALTER TABLE public.receipt_items
      ADD CONSTRAINT receipt_items_warranty_days_range CHECK (warranty_days >= 0 AND warranty_days <= 3650);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'shop_products_warranty_days_range' AND conrelid = 'public.shop_products'::regclass
  ) THEN
    ALTER TABLE public.shop_products
      ADD CONSTRAINT shop_products_warranty_days_range CHECK (warranty_days >= 0 AND warranty_days <= 3650);
  END IF;
END $$;

ALTER TABLE public.items
  ALTER COLUMN warranty_end_date SET EXPRESSION AS (
    CASE
      WHEN (warranty_days IS NOT NULL AND warranty_days > 0 AND purchase_date IS NOT NULL)
        THEN (purchase_date + make_interval(days => warranty_days))::date
      WHEN (warranty_months IS NOT NULL AND warranty_months > 0 AND purchase_date IS NOT NULL)
        THEN (purchase_date + make_interval(months => warranty_months))::date
      ELSE NULL::date
    END
  );

ALTER TABLE public.receipt_items
  ALTER COLUMN warranty_end_date SET EXPRESSION AS (
    CASE
      WHEN (warranty_days IS NOT NULL AND warranty_days > 0 AND purchase_date IS NOT NULL)
        THEN (purchase_date + make_interval(days => warranty_days))::date
      WHEN (warranty_months IS NOT NULL AND warranty_months > 0 AND purchase_date IS NOT NULL)
        THEN (purchase_date + make_interval(months => warranty_months))::date
      ELSE NULL::date
    END
  );
