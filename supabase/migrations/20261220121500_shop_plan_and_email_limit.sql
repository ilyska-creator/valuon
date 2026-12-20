-- Add per-shop plan tier and configurable daily receipt email quota
-- Protected against self-escalation by authenticated clients via BEFORE UPDATE trigger

ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS plan text NOT NULL DEFAULT 'starter'
    CHECK (plan IN ('starter', 'founding_pro', 'pro')),
  ADD COLUMN IF NOT EXISTS daily_email_limit integer NOT NULL DEFAULT 30
    CHECK (daily_email_limit >= 0 AND daily_email_limit <= 5000);

COMMENT ON COLUMN public.shops.plan IS 'Shop subscription tier: starter, founding_pro, or pro. Managed by service_role/admin only.';
COMMENT ON COLUMN public.shops.daily_email_limit IS 'Per-shop daily transactional receipt email quota (default 30). Managed by service_role/admin only.';

CREATE OR REPLACE FUNCTION public.protect_shop_plan_columns()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF auth.role() IN ('authenticated', 'anon') THEN
    IF NEW.plan IS DISTINCT FROM OLD.plan
       OR NEW.daily_email_limit IS DISTINCT FROM OLD.daily_email_limit THEN
      RAISE EXCEPTION 'Shop plan and email quota can only be changed by an administrator'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_shop_plan_columns ON public.shops;
CREATE TRIGGER trg_protect_shop_plan_columns
  BEFORE UPDATE ON public.shops
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_shop_plan_columns();
