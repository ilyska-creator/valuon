ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS calendar_promo_dismissed boolean NOT NULL DEFAULT false;
