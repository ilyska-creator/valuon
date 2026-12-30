-- Founder cabinet auth hardening:
-- 1. Server-side binding between a Supabase Auth session_id and the pinned
--    VALUON_FOUNDER_TOTP_FACTOR_ID after server-side MFA verification.
--    Because Supabase Auth JWT `amr` records only method ("totp"), not factor_id,
--    this table proves that the active session verified specifically against the
--    pinned TOTP factor, closing the bypass where a second factor or non-pinned
--    aal2 session could be used.
-- 2. Strict service_role-only table and RPCs (no PUBLIC/anon/authenticated access).
-- 3. Automatic expiration (max 12h TTL) and explicit revocation on logout or factor rotation.

CREATE TABLE IF NOT EXISTS public.founder_verified_sessions (
    session_id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    factor_id uuid NOT NULL,
    verified_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_founder_verified_sessions_user_expires
    ON public.founder_verified_sessions (user_id, expires_at DESC);

ALTER TABLE public.founder_verified_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.founder_verified_sessions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.founder_verified_sessions TO service_role;

-- Record (or refresh) a server-verified founder TOTP session
CREATE OR REPLACE FUNCTION public.founder_record_verified_session(
    p_session_id uuid,
    p_user_id uuid,
    p_factor_id uuid,
    p_ttl_seconds integer DEFAULT 43200
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_ttl integer := greatest(60, least(coalesce(p_ttl_seconds, 43200), 43200));
BEGIN
    IF p_session_id IS NULL OR p_user_id IS NULL OR p_factor_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_FOUNDER_SESSION_ARGS';
    END IF;

    -- Best-effort prune stale expired/revoked entries older than 7 days
    DELETE FROM public.founder_verified_sessions
     WHERE (expires_at < now() - interval '7 days')
        OR (revoked_at IS NOT NULL AND revoked_at < now() - interval '7 days');

    INSERT INTO public.founder_verified_sessions (
        session_id,
        user_id,
        factor_id,
        verified_at,
        expires_at,
        revoked_at
    )
    VALUES (
        p_session_id,
        p_user_id,
        p_factor_id,
        now(),
        now() + make_interval(secs => v_ttl),
        NULL
    )
    ON CONFLICT (session_id) DO UPDATE
       SET user_id = EXCLUDED.user_id,
           factor_id = EXCLUDED.factor_id,
           verified_at = EXCLUDED.verified_at,
           expires_at = EXCLUDED.expires_at,
           revoked_at = NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.founder_record_verified_session(uuid, uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.founder_record_verified_session(uuid, uuid, uuid, integer) TO service_role;

-- Check that the active session_id was verified specifically against the pinned TOTP factor
CREATE OR REPLACE FUNCTION public.founder_check_verified_session(
    p_session_id uuid,
    p_user_id uuid,
    p_factor_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT EXISTS (
        SELECT 1
          FROM public.founder_verified_sessions
         WHERE session_id = p_session_id
           AND user_id = p_user_id
           AND factor_id = p_factor_id
           AND revoked_at IS NULL
           AND expires_at > now()
    );
$$;
REVOKE ALL ON FUNCTION public.founder_check_verified_session(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.founder_check_verified_session(uuid, uuid, uuid) TO service_role;

-- Revoke a single founder verified session (called on /founder logout)
CREATE OR REPLACE FUNCTION public.founder_revoke_verified_session(
    p_session_id uuid,
    p_user_id uuid
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
    UPDATE public.founder_verified_sessions
       SET revoked_at = now()
     WHERE session_id = p_session_id
       AND user_id = p_user_id
       AND revoked_at IS NULL;
$$;
REVOKE ALL ON FUNCTION public.founder_revoke_verified_session(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.founder_revoke_verified_session(uuid, uuid) TO service_role;

-- Revoke all founder verified sessions for a user (used during factor rotation / recovery)
CREATE OR REPLACE FUNCTION public.founder_revoke_all_verified_sessions(
    p_user_id uuid
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
    UPDATE public.founder_verified_sessions
       SET revoked_at = now()
     WHERE user_id = p_user_id
       AND revoked_at IS NULL;
$$;
REVOKE ALL ON FUNCTION public.founder_revoke_all_verified_sessions(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.founder_revoke_all_verified_sessions(uuid) TO service_role;
