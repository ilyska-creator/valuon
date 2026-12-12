-- Expand Telegram language constraints from ('ru', 'en') to all 6 supported locales
-- ('en', 'ru', 'et', 'de', 'fr', 'es') with default 'en'.

DO $$
DECLARE
    c_name text;
BEGIN
    -- Drop existing CHECK constraints on public.profiles.telegram_lang
    FOR c_name IN
        SELECT con.conname
        FROM pg_constraint con
        JOIN pg_class rel ON rel.oid = con.conrelid
        JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
        WHERE nsp.nspname = 'public'
          AND rel.relname = 'profiles'
          AND con.contype = 'c'
          AND pg_get_constraintdef(con.oid) ILIKE '%telegram_lang%'
    LOOP
        EXECUTE format('ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS %I', c_name);
    END LOOP;

    -- Drop existing CHECK constraints on public.telegram_verify_tokens.lang
    FOR c_name IN
        SELECT con.conname
        FROM pg_constraint con
        JOIN pg_class rel ON rel.oid = con.conrelid
        JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
        WHERE nsp.nspname = 'public'
          AND rel.relname = 'telegram_verify_tokens'
          AND con.contype = 'c'
          AND pg_get_constraintdef(con.oid) ILIKE '%lang%'
    LOOP
        EXECUTE format('ALTER TABLE public.telegram_verify_tokens DROP CONSTRAINT IF EXISTS %I', c_name);
    END LOOP;
END $$;

ALTER TABLE public.profiles
    ALTER COLUMN telegram_lang SET DEFAULT 'en';

ALTER TABLE public.profiles
    ADD CONSTRAINT profiles_telegram_lang_check
        CHECK (telegram_lang IN ('en', 'ru', 'et', 'de', 'fr', 'es'));

ALTER TABLE public.telegram_verify_tokens
    ALTER COLUMN lang SET DEFAULT 'en';

ALTER TABLE public.telegram_verify_tokens
    ADD CONSTRAINT telegram_verify_tokens_lang_check
        CHECK (lang IN ('en', 'ru', 'et', 'de', 'fr', 'es'));
