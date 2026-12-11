-- Add seller quick-start onboarding state to public.shops
-- Stores { verified_at?: iso_string, shared_at?: iso_string, dismissed?: boolean }
ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS onboarding_state jsonb NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'shops_onboarding_state_is_object'
      AND conrelid = 'public.shops'::regclass
  ) THEN
    ALTER TABLE public.shops
      ADD CONSTRAINT shops_onboarding_state_is_object
      CHECK (jsonb_typeof(onboarding_state) = 'object');
  END IF;
END $$;

-- Preserve column-level privileges on public.shops for authenticated users
GRANT SELECT (onboarding_state), UPDATE (onboarding_state)
  ON public.shops TO authenticated;
