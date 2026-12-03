-- Telegram notifications preferences & return origin support

ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS telegram_alerts boolean NOT NULL DEFAULT true;

ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS telegram_lang text NOT NULL DEFAULT 'ru'
        CHECK (telegram_lang IN ('ru', 'en'));

ALTER TABLE public.telegram_verify_tokens
    ADD COLUMN IF NOT EXISTS return_origin text;
