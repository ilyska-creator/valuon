-- One-time tokens for "Sign in with Telegram" on the web (deep-link bot confirmation + contact onboarding)

CREATE TABLE IF NOT EXISTS public.telegram_login_tokens (
  token text PRIMARY KEY,
  poll_secret_hash text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'cancelled', 'used')),
  telegram_chat_id bigint,
  user_id uuid,
  bound_count integer NOT NULL DEFAULT 0,
  lang text NOT NULL DEFAULT 'en',
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS telegram_login_tokens_chat_pending_idx
  ON public.telegram_login_tokens (telegram_chat_id, expires_at DESC)
  WHERE status = 'pending' AND telegram_chat_id IS NOT NULL;

ALTER TABLE public.telegram_login_tokens ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.telegram_login_tokens FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.telegram_login_tokens TO service_role;
