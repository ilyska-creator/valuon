-- GDPR Art. 17 Account Deletion support:
-- 1. Allow shops.owner_id and receipt_events.actor_id to be nulled when a shop owner deletes their account
--    (preserving issued business_receipts & public_key so buyers can keep verifying QR receipts).
-- 2. Allow narrow GDPR erasure inside immutability triggers ONLY when local GUC valuon.gdpr_erasure = 'on'.
-- 3. Add service_role-only RPCs: verify_user_password() and gdpr_prepare_account_deletion().

-- 1. Relax owner_id & actor_id constraints for safe anonymization
ALTER TABLE public.shops
  DROP CONSTRAINT IF EXISTS shops_owner_check;

ALTER TABLE public.shops
  ALTER COLUMN owner_id DROP NOT NULL;

ALTER TABLE public.shops
  DROP CONSTRAINT IF EXISTS shops_owner_id_fkey;

ALTER TABLE public.shops
  ADD CONSTRAINT shops_owner_id_fkey
  FOREIGN KEY (owner_id) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.receipt_events
  ALTER COLUMN actor_id DROP NOT NULL;

ALTER TABLE public.receipt_events
  DROP CONSTRAINT IF EXISTS receipt_events_actor_id_fkey;

ALTER TABLE public.receipt_events
  ADD CONSTRAINT receipt_events_actor_id_fkey
  FOREIGN KEY (actor_id) REFERENCES auth.users(id) ON DELETE SET NULL;

-- 2. Update immutability triggers to permit narrow GDPR erasure ONLY when valuon.gdpr_erasure = 'on'
CREATE OR REPLACE FUNCTION public.business_receipts_protect_issued_fields()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_gdpr_erasure boolean := (current_setting('valuon.gdpr_erasure', true) = 'on');
begin
  if new.shop_id is distinct from old.shop_id
     or (new.customer_email is distinct from old.customer_email and not (v_gdpr_erasure and new.customer_email is null))
     or new.net_total is distinct from old.net_total
     or new.vat_amount is distinct from old.vat_amount
     or new.gross_total is distinct from old.gross_total
     or new.purchase_date is distinct from old.purchase_date
     or new.payment_method is distinct from old.payment_method
     or new.fiscal_hash is distinct from old.fiscal_hash
     or new.shop_name is distinct from old.shop_name
     or new.tax_id is distinct from old.tax_id
     or new.address is distinct from old.address
     or new.receipt_number is distinct from old.receipt_number
     or new.logo_path is distinct from old.logo_path
     or new.country is distinct from old.country
     or new.pos_terminal_id is distinct from old.pos_terminal_id
     or new.pos_serial is distinct from old.pos_serial
     or new.currency is distinct from old.currency
  then
    raise exception 'business_receipts: issued receipts are immutable except for status';
  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.enforce_business_receipt_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
DECLARE
  v_gdpr_erasure boolean := (current_setting('valuon.gdpr_erasure', true) = 'on');
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
     OR NEW.receipt_number IS DISTINCT FROM OLD.receipt_number
     OR (NEW.customer_email IS DISTINCT FROM OLD.customer_email AND NOT (v_gdpr_erasure AND NEW.customer_email IS NULL))
     OR NEW.purchase_date IS DISTINCT FROM OLD.purchase_date
     OR NEW.payment_method IS DISTINCT FROM OLD.payment_method
     OR NEW.net_total IS DISTINCT FROM OLD.net_total
     OR NEW.vat_amount IS DISTINCT FROM OLD.vat_amount
     OR NEW.gross_total IS DISTINCT FROM OLD.gross_total
     OR NEW.currency IS DISTINCT FROM OLD.currency
     OR NEW.fiscal_hash IS DISTINCT FROM OLD.fiscal_hash
     OR NEW.shop_name IS DISTINCT FROM OLD.shop_name
     OR NEW.pos_terminal_id IS DISTINCT FROM OLD.pos_terminal_id
     OR NEW.pos_serial IS DISTINCT FROM OLD.pos_serial
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'RECEIPT_IMMUTABLE: financial and identity fields of an issued receipt cannot be modified';
  END IF;

  IF OLD.lifecycle_status IN ('voided', 'refunded')
     AND NEW.lifecycle_status IS DISTINCT FROM OLD.lifecycle_status THEN
    RAISE EXCEPTION 'RECEIPT_ALREADY_CLOSED: terminal receipt status cannot be reverted';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.prevent_receipt_events_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
BEGIN
  IF TG_OP = 'UPDATE'
     AND current_setting('valuon.gdpr_erasure', true) = 'on'
     AND NEW.actor_id IS NULL
     AND NEW.id IS NOT DISTINCT FROM OLD.id
     AND NEW.receipt_id IS NOT DISTINCT FROM OLD.receipt_id
     AND NEW.event_type IS NOT DISTINCT FROM OLD.event_type
     AND NEW.reason IS NOT DISTINCT FROM OLD.reason
     AND NEW.amount_delta IS NOT DISTINCT FROM OLD.amount_delta
     AND NEW.items_delta IS NOT DISTINCT FROM OLD.items_delta
     AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'RECEIPT_EVENTS_APPEND_ONLY: audit log records cannot be modified or deleted';
END;
$function$;

-- 3. Password verification RPC (bypasses Turnstile safely, strictly service_role only)
CREATE OR REPLACE FUNCTION public.verify_user_password(
  p_user_id uuid,
  p_password text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_hash text;
BEGIN
  IF p_user_id IS NULL OR p_password IS NULL OR p_password = '' THEN
    RETURN false;
  END IF;

  SELECT encrypted_password INTO v_hash
  FROM auth.users
  WHERE id = p_user_id;

  IF v_hash IS NULL OR v_hash = '' THEN
    RETURN false;
  END IF;

  RETURN extensions.crypt(p_password, v_hash) = v_hash;
END;
$function$;

REVOKE ALL ON FUNCTION public.verify_user_password(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_user_password(uuid, text) TO service_role;

-- 4. Atomic GDPR preparation RPC (service_role only)
CREATE OR REPLACE FUNCTION public.gdpr_prepare_account_deletion(
  p_user_id uuid
)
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

  SELECT email INTO v_email
  FROM auth.users
  WHERE id = p_user_id;

  SELECT
    coalesce(nullif(btrim(email), ''), v_email),
    nullif(btrim(phone), ''),
    coalesce(phone_verified, false),
    telegram_chat_id,
    coalesce(nullif(btrim(telegram_lang), ''), 'en')
  INTO v_email, v_phone, v_phone_verified, v_tg_chat_id, v_tg_lang
  FROM public.profiles
  WHERE id = p_user_id;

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
        v_att_path := coalesce(nullif(btrim(v_att->>'path'), ''), nullif(btrim(v_att->>'file_path'), ''));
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

  -- Anonymize buyer PII on partner business_receipts (Ed25519 signature does not sign customer_email/phone)
  UPDATE public.business_receipts
  SET
    customer_user_id = NULL,
    customer_email = NULL,
    customer_phone = NULL
  WHERE customer_user_id = p_user_id
     OR (v_email IS NOT NULL AND lower(customer_email) = lower(v_email))
     OR (v_phone_verified IS TRUE AND v_phone IS NOT NULL AND customer_phone = v_phone);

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
