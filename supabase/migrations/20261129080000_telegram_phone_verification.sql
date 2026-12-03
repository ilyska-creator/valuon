-- Telegram Phone Verification for Valuon (@Valuonbot)

-- 1. Add telegram_chat_id to profiles
ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS telegram_chat_id bigint;

CREATE UNIQUE INDEX IF NOT EXISTS profiles_telegram_chat_id_uidx
    ON public.profiles (telegram_chat_id)
    WHERE telegram_chat_id IS NOT NULL;

-- 2. Protect phone_verified & telegram_chat_id from client-side tampering
CREATE OR REPLACE FUNCTION public.guard_profile_phone_verified()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF auth.role() = 'authenticated' THEN
        NEW.phone_verified := OLD.phone_verified;
        NEW.telegram_chat_id := OLD.telegram_chat_id;
        IF NEW.phone IS DISTINCT FROM OLD.phone THEN
            NEW.phone_verified := false;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_profile_phone_verified ON public.profiles;
CREATE TRIGGER trg_guard_profile_phone_verified
    BEFORE UPDATE ON public.profiles
    FOR EACH ROW
    EXECUTE FUNCTION public.guard_profile_phone_verified();

-- 3. One-time Telegram verification tokens (service_role only)
CREATE TABLE IF NOT EXISTS public.telegram_verify_tokens (
    token text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    telegram_chat_id bigint,
    lang text NOT NULL DEFAULT 'ru' CHECK (lang IN ('ru', 'en')),
    expires_at timestamptz NOT NULL,
    used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS telegram_verify_tokens_user_id_idx
    ON public.telegram_verify_tokens (user_id);

CREATE INDEX IF NOT EXISTS telegram_verify_tokens_chat_pending_idx
    ON public.telegram_verify_tokens (telegram_chat_id, expires_at DESC)
    WHERE used_at IS NULL AND telegram_chat_id IS NOT NULL;

ALTER TABLE public.telegram_verify_tokens ENABLE ROW LEVEL SECURITY;
-- No policies for anon/authenticated: strictly service_role via Edge Functions.
