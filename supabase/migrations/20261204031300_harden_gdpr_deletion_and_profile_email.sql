-- Harden GDPR account deletion against cross-user receipt anonymization (IDOR)
-- and fix PL/pgSQL SELECT INTO null-overwrite when profiles row is missing.
-- Also prevent authenticated clients from spoofing profiles.email.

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
            NEW.email := NULLIF(btrim(COALESCE(auth.jwt() ->> 'email', '')), '');
            RETURN NEW;
        END IF;

        -- UPDATE: never let authenticated clients tamper with verified phone, telegram link, or email
        NEW.phone_verified := OLD.phone_verified;
        NEW.telegram_chat_id := OLD.telegram_chat_id;
        NEW.email := OLD.email;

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

REVOKE ALL ON FUNCTION public.guard_profile_phone_verified() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.gdpr_prepare_account_deletion(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_email text;
  v_phone text;
  v_phone_verified boolean := false;
  v_tg_chat_id bigint;
  v_tg_lang text := 'en';
  v_receipt_paths text[] := ARRAY[]::text[];
  v_shop_logo_paths text[] := ARRAY[]::text[];
  v_shop_action text := 'none';
  v_shop record;
  v_shop_receipt_count bigint;
  v_rec record;
  v_att jsonb;
  v_att_path text;
BEGIN
  PERFORM set_config('valuon.gdpr_erasure', 'on', true);

  -- Always use auth.users.email as the sole authoritative email source
  SELECT NULLIF(btrim(email), '')
  INTO v_email
  FROM auth.users
  WHERE id = p_user_id;

  -- Do NOT touch v_email here: if no profile row exists, SELECT INTO sets target vars to NULL
  SELECT
    NULLIF(btrim(phone), ''),
    COALESCE(phone_verified, false),
    telegram_chat_id,
    COALESCE(NULLIF(btrim(telegram_lang), ''), 'en')
  INTO v_phone, v_phone_verified, v_tg_chat_id, v_tg_lang
  FROM public.profiles
  WHERE id = p_user_id;

  v_phone_verified := COALESCE(v_phone_verified, false);
  v_tg_lang := COALESCE(v_tg_lang, 'en');

  -- Collect all personal receipt Storage paths (legacy file_path + attachments[] JSONB)
  FOR v_rec IN
    SELECT file_path, attachments
    FROM public.receipts
    WHERE user_id = p_user_id
  LOOP
    IF v_rec.file_path IS NOT NULL AND btrim(v_rec.file_path) <> '' THEN
      v_receipt_paths := array_append(v_receipt_paths, btrim(v_rec.file_path));
    END IF;
    IF jsonb_typeof(v_rec.attachments) = 'array' THEN
      FOR v_att IN SELECT value FROM jsonb_array_elements(v_rec.attachments)
      LOOP
        v_att_path := COALESCE(NULLIF(btrim(v_att->>'path'), ''), NULLIF(btrim(v_att->>'file_path'), ''));
        IF v_att_path IS NOT NULL THEN
          v_receipt_paths := array_append(v_receipt_paths, v_att_path);
        END IF;
      END LOOP;
    END IF;
  END LOOP;

  -- Handle shops owned by this user
  FOR v_shop IN
    SELECT id, logo_path
    FROM public.shops
    WHERE owner_id = p_user_id
  LOOP
    SELECT count(*) INTO v_shop_receipt_count
    FROM public.business_receipts
    WHERE shop_id = v_shop.id;

    IF v_shop_receipt_count = 0 THEN
      -- Empty shop: delete completely and mark logo for Storage cleanup
      UPDATE public.receipts
      SET shop_id = NULL
      WHERE shop_id = v_shop.id;

      DELETE FROM public.shops
      WHERE id = v_shop.id;

      IF v_shop.logo_path IS NOT NULL AND btrim(v_shop.logo_path) <> '' THEN
        v_shop_logo_paths := array_append(v_shop_logo_paths, btrim(v_shop.logo_path));
      END IF;
      v_shop_action := 'deleted';
    ELSE
      -- Shop has issued receipts: close & anonymize owner while keeping public_key & receipts valid
      DELETE FROM public.shop_products
      WHERE shop_id = v_shop.id;

      UPDATE public.pos_terminals
      SET is_active = false
      WHERE shop_id = v_shop.id;

      UPDATE public.shops
      SET
        owner_id = NULL,
        private_key = NULL,
        contact_email = NULL,
        contact_phone = NULL
      WHERE id = v_shop.id;

      v_shop_action := 'anonymized';
    END IF;
  END LOOP;

  -- Anonymize audit actor reference in receipt_events
  UPDATE public.receipt_events
  SET actor_id = NULL
  WHERE actor_id = p_user_id;

  -- Anonymize buyer PII ONLY on receipts owned by this user or unbound (pending) receipts matching their verified contact
  UPDATE public.business_receipts
  SET
    customer_user_id = NULL,
    customer_email = NULL,
    customer_phone = NULL
  WHERE customer_user_id = p_user_id
     OR (
       customer_user_id IS NULL
       AND (
         (v_email IS NOT NULL AND lower(btrim(customer_email)) = lower(v_email))
         OR (v_phone_verified IS TRUE AND v_phone IS NOT NULL AND customer_phone = v_phone)
       )
     );

  -- Delete user's manually added items (NO ACTION FK)
  DELETE FROM public.items
  WHERE user_id = p_user_id;

  RETURN jsonb_build_object(
    'receipt_paths', to_jsonb(v_receipt_paths),
    'shop_logo_paths', to_jsonb(v_shop_logo_paths),
    'telegram_chat_id', v_tg_chat_id,
    'telegram_lang', v_tg_lang,
    'shop_action', v_shop_action
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.gdpr_prepare_account_deletion(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.gdpr_prepare_account_deletion(uuid) TO service_role;
