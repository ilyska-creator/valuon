-- Enforce verified-only phone binding (via Telegram / service_role)

-- 1. Block authenticated clients from manually setting a non-null phone
CREATE OR REPLACE FUNCTION public.guard_profile_phone_verified()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF auth.role() = 'authenticated' THEN
        IF TG_OP = 'INSERT' THEN
            IF NEW.phone IS NOT NULL AND btrim(NEW.phone) <> '' THEN
                RAISE EXCEPTION 'phone_verification_required'
                    USING ERRCODE = '42501';
            END IF;
            NEW.phone := NULL;
            NEW.phone_verified := false;
            NEW.telegram_chat_id := NULL;
            RETURN NEW;
        END IF;

        NEW.phone_verified := OLD.phone_verified;
        NEW.telegram_chat_id := OLD.telegram_chat_id;

        IF NEW.phone IS DISTINCT FROM OLD.phone THEN
            IF NEW.phone IS NULL THEN
                -- Clients are allowed to unlink their own phone number
                NEW.phone_verified := false;
                NEW.telegram_chat_id := NULL;
            ELSE
                RAISE EXCEPTION 'phone_verification_required'
                    USING ERRCODE = '42501';
            END IF;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

-- 2. Only auto-bind pending receipts by phone if the phone is verified
CREATE OR REPLACE FUNCTION public.bind_pending_receipts()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_email text;
    v_phone text;
    v_count integer := 0;
BEGIN
    IF v_uid IS NULL THEN
        RETURN 0;
    END IF;

    SELECT lower(btrim(u.email))
    INTO v_email
    FROM auth.users u
    WHERE u.id = v_uid;

    SELECT NULLIF(btrim(COALESCE(p.phone, '')), '')
    INTO v_phone
    FROM public.profiles p
    WHERE p.id = v_uid
      AND p.phone_verified = true;

    IF v_email IS NULL AND v_phone IS NULL THEN
        RETURN 0;
    END IF;

    UPDATE public.business_receipts br
    SET
        status = 'verified',
        customer_user_id = v_uid,
        customer_email = COALESCE(NULLIF(btrim(COALESCE(br.customer_email, '')), ''), v_email),
        customer_phone = COALESCE(NULLIF(btrim(COALESCE(br.customer_phone, '')), ''), v_phone)
    WHERE br.status = 'pending'
      AND br.customer_user_id IS NULL
      AND (
          (v_email IS NOT NULL AND br.customer_email IS NOT NULL AND lower(btrim(br.customer_email)) = v_email)
          OR (v_phone IS NOT NULL AND br.customer_phone IS NOT NULL AND br.customer_phone = v_phone)
      );

    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
END;
$function$;
