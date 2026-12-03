-- Align get_latest_telegram_verify_status() success status to 'verified' (and include used_at)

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
            'status', 'verified',
            'error_code', null,
            'bound_count', COALESCE(v_row.bound_count, 0),
            'created_at', v_row.created_at,
            'used_at', v_row.used_at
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
