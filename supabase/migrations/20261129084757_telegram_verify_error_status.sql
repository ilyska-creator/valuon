-- Track Telegram phone verification errors so the web UI can stop polling
-- and display a clear error message when linking fails in the bot.

ALTER TABLE public.telegram_verify_tokens
    ADD COLUMN IF NOT EXISTS error_code text;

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
        RETURN jsonb_build_object('status', 'none', 'error_code', null);
    END IF;

    SELECT error_code, used_at, expires_at, created_at
    INTO v_row
    FROM public.telegram_verify_tokens
    WHERE user_id = v_uid
    ORDER BY created_at DESC
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('status', 'none', 'error_code', null);
    END IF;

    IF v_row.error_code IS NOT NULL THEN
        RETURN jsonb_build_object(
            'status', 'error',
            'error_code', v_row.error_code,
            'created_at', v_row.created_at
        );
    END IF;

    IF v_row.used_at IS NOT NULL THEN
        RETURN jsonb_build_object(
            'status', 'used',
            'error_code', null,
            'created_at', v_row.created_at
        );
    END IF;

    IF v_row.expires_at < now() THEN
        RETURN jsonb_build_object(
            'status', 'expired',
            'error_code', null,
            'created_at', v_row.created_at
        );
    END IF;

    RETURN jsonb_build_object(
        'status', 'pending',
        'error_code', null,
        'created_at', v_row.created_at
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_latest_telegram_verify_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_latest_telegram_verify_status() TO authenticated, service_role;
