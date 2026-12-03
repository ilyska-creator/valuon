-- Sync profiles.email from auth.users.email, make auth.users.email authoritative
-- in find_profile_by_contact, and expose bound_count from Telegram phone verification.

-- 1. Trigger to keep public.profiles.email synced with auth.users.email on email change
CREATE OR REPLACE FUNCTION public.sync_profile_email_from_auth()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF NEW.email IS NOT NULL AND lower(btrim(COALESCE(OLD.email, ''))) IS DISTINCT FROM lower(btrim(NEW.email)) THEN
        UPDATE public.profiles
        SET email = lower(btrim(NEW.email)),
            updated_at = now()
        WHERE id = NEW.id;
    END IF;
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_profile_email_from_auth() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER trg_sync_profile_email_from_auth
    AFTER UPDATE OF email ON auth.users
    FOR EACH ROW
    WHEN (OLD.email IS DISTINCT FROM NEW.email)
    EXECUTE FUNCTION public.sync_profile_email_from_auth();

-- Backfill any existing drifted profiles.email rows
UPDATE public.profiles p
SET email = lower(btrim(u.email)),
    updated_at = now()
FROM auth.users u
WHERE p.id = u.id
  AND u.email IS NOT NULL
  AND lower(btrim(COALESCE(p.email, ''))) IS DISTINCT FROM lower(btrim(u.email));

-- 2. Make auth.users.email the single source of truth in find_profile_by_contact
CREATE OR REPLACE FUNCTION public.find_profile_by_contact(
    p_email text DEFAULT NULL::text,
    p_phone text DEFAULT NULL::text
)
RETURNS TABLE(id uuid, email text, phone text)
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $function$
    SELECT
        u.id,
        NULLIF(lower(btrim(u.email)), '') AS email,
        CASE
            WHEN p.phone_verified = true THEN NULLIF(btrim(p.phone), '')
            ELSE NULL
        END AS phone
    FROM auth.users u
    LEFT JOIN public.profiles p ON p.id = u.id
    WHERE
        (p_phone IS NOT NULL AND btrim(p_phone) <> '' AND p.phone = btrim(p_phone) AND p.phone_verified = true)
        OR
        (p_email IS NOT NULL AND btrim(p_email) <> '' AND lower(btrim(u.email)) = lower(btrim(p_email)))
    LIMIT 1;
$function$;

REVOKE ALL ON FUNCTION public.find_profile_by_contact(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_profile_by_contact(text, text) TO service_role;

-- 3. Track bound_count on telegram_verify_tokens and return it in get_latest_telegram_verify_status()
ALTER TABLE public.telegram_verify_tokens
    ADD COLUMN IF NOT EXISTS bound_count integer NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION public.get_latest_telegram_verify_status()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid uuid := auth.uid();
    v_row record;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('status', 'none', 'error_code', null, 'bound_count', 0);
    END IF;

    SELECT error_code, used_at, expires_at, created_at, bound_count
    INTO v_row
    FROM public.telegram_verify_tokens
    WHERE user_id = v_uid
    ORDER BY created_at DESC
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('status', 'none', 'error_code', null, 'bound_count', 0);
    END IF;

    IF v_row.error_code IS NOT NULL THEN
        RETURN jsonb_build_object(
            'status', 'error',
            'error_code', v_row.error_code,
            'bound_count', 0,
            'created_at', v_row.created_at
        );
    END IF;

    IF v_row.used_at IS NOT NULL THEN
        RETURN jsonb_build_object(
            'status', 'used',
            'error_code', null,
            'bound_count', COALESCE(v_row.bound_count, 0),
            'created_at', v_row.created_at
        );
    END IF;

    IF v_row.expires_at < now() THEN
        RETURN jsonb_build_object(
            'status', 'expired',
            'error_code', null,
            'bound_count', 0,
            'created_at', v_row.created_at
        );
    END IF;

    RETURN jsonb_build_object(
        'status', 'pending',
        'error_code', null,
        'bound_count', 0,
        'created_at', v_row.created_at
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_latest_telegram_verify_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_latest_telegram_verify_status() TO authenticated, service_role;
