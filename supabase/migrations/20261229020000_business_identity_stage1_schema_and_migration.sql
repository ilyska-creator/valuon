-- Business Identity & Locations — Stage 1: Schema, Constraints, Backfill, and Legacy v1 Preservation
-- 100% backwards-compatible with existing frontend, Edge Functions, Ed25519 v1-v3 verification, and PDFs.

-- 1. Extend public.shops (allow NULL tax_id for new shops; add website & timezone)
ALTER TABLE public.shops
  ALTER COLUMN tax_id DROP NOT NULL;

ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS website text NULL,
  ADD COLUMN IF NOT EXISTS timezone text NULL;

ALTER TABLE public.shops
  DROP CONSTRAINT IF EXISTS shops_website_check,
  ADD CONSTRAINT shops_website_check
    CHECK (website IS NULL OR char_length(btrim(website)) <= 255);

ALTER TABLE public.shops
  DROP CONSTRAINT IF EXISTS shops_timezone_check,
  ADD CONSTRAINT shops_timezone_check
    CHECK (timezone IS NULL OR (char_length(btrim(timezone)) >= 1 AND char_length(btrim(timezone)) <= 80));

-- 2. Create public.shop_legal_profiles (1:1 with shops; private legal contacts separated from public receipt data)
CREATE TABLE IF NOT EXISTS public.shop_legal_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL UNIQUE REFERENCES public.shops(id) ON DELETE CASCADE,
  business_type text NULL
    CHECK (business_type IS NULL OR business_type IN ('sole_trader', 'limited_company', 'partnership', 'llp', 'corporation', 'other')),
  legal_name text NULL
    CHECK (legal_name IS NULL OR (char_length(btrim(legal_name)) >= 1 AND char_length(btrim(legal_name)) <= 200)),
  registration_number text NULL
    CHECK (registration_number IS NULL OR char_length(btrim(registration_number)) <= 80),
  tax_id text NULL
    CHECK (tax_id IS NULL OR char_length(btrim(tax_id)) <= 80),
  vat_number text NULL
    CHECK (vat_number IS NULL OR char_length(btrim(vat_number)) <= 80),
  registration_country text NULL
    CHECK (registration_country IS NULL OR char_length(btrim(registration_country)) <= 10),
  registered_address text NULL
    CHECK (registered_address IS NULL OR char_length(btrim(registered_address)) <= 400),
  contact_phone text NULL
    CHECK (contact_phone IS NULL OR char_length(btrim(contact_phone)) <= 60),
  contact_email text NULL
    CHECK (contact_email IS NULL OR char_length(btrim(contact_email)) <= 255),
  phone_mode text NOT NULL DEFAULT 'inherit'
    CHECK (phone_mode IN ('inherit', 'custom')),
  email_mode text NOT NULL DEFAULT 'inherit'
    CHECK (email_mode IN ('inherit', 'custom')),
  confirmed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_shop_legal_profiles_updated_at ON public.shop_legal_profiles;
CREATE TRIGGER trg_shop_legal_profiles_updated_at
  BEFORE UPDATE ON public.shop_legal_profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- Backfill empty legal profiles for all existing shops without assuming legacy address/tax_id meaning
INSERT INTO public.shop_legal_profiles (shop_id)
SELECT s.id
FROM public.shops s
ON CONFLICT (shop_id) DO NOTHING;

-- 3. Extend public.shop_locations with country, timezone, and tri-state contact inheritance modes
ALTER TABLE public.shop_locations
  ADD COLUMN IF NOT EXISTS country text NULL,
  ADD COLUMN IF NOT EXISTS timezone text NULL,
  ADD COLUMN IF NOT EXISTS phone_mode text NOT NULL DEFAULT 'inherit',
  ADD COLUMN IF NOT EXISTS email_mode text NOT NULL DEFAULT 'inherit';

ALTER TABLE public.shop_locations
  DROP CONSTRAINT IF EXISTS shop_locations_country_check,
  ADD CONSTRAINT shop_locations_country_check
    CHECK (country IS NULL OR char_length(btrim(country)) <= 10);

ALTER TABLE public.shop_locations
  DROP CONSTRAINT IF EXISTS shop_locations_timezone_check,
  ADD CONSTRAINT shop_locations_timezone_check
    CHECK (timezone IS NULL OR (char_length(btrim(timezone)) >= 1 AND char_length(btrim(timezone)) <= 80));

ALTER TABLE public.shop_locations
  DROP CONSTRAINT IF EXISTS shop_locations_phone_mode_check,
  ADD CONSTRAINT shop_locations_phone_mode_check
    CHECK (phone_mode IN ('inherit', 'custom', 'hidden'));

ALTER TABLE public.shop_locations
  DROP CONSTRAINT IF EXISTS shop_locations_email_mode_check,
  ADD CONSTRAINT shop_locations_email_mode_check
    CHECK (email_mode IN ('inherit', 'custom', 'hidden'));

-- Backfill existing locations:
-- - Normalize blank strings to NULL
-- - If a location already has a non-empty contact_phone/contact_email, preserve it as 'custom' (even if equal to shop contact)
-- - Otherwise set 'inherit'
-- - Copy country from parent shop if missing
UPDATE public.shop_locations l
SET
  contact_phone = nullif(btrim(l.contact_phone), ''),
  contact_email = nullif(lower(btrim(l.contact_email)), ''),
  phone_mode = CASE
    WHEN nullif(btrim(l.contact_phone), '') IS NOT NULL THEN 'custom'
    ELSE 'inherit'
  END,
  email_mode = CASE
    WHEN nullif(btrim(l.contact_email), '') IS NOT NULL THEN 'custom'
    ELSE 'inherit'
  END,
  country = COALESCE(nullif(btrim(l.country), ''), s.country)
FROM public.shops s
WHERE s.id = l.shop_id;

-- 4. Prepare public.business_receipts for seller_snapshot and sig_version = 4 (non-breaking for v1-v3)
ALTER TABLE public.business_receipts
  ADD COLUMN IF NOT EXISTS seller_snapshot jsonb NULL;

ALTER TABLE public.business_receipts
  DROP CONSTRAINT IF EXISTS business_receipts_seller_snapshot_object_chk,
  ADD CONSTRAINT business_receipts_seller_snapshot_object_chk
    CHECK (seller_snapshot IS NULL OR jsonb_typeof(seller_snapshot) = 'object');

ALTER TABLE public.business_receipts
  DROP CONSTRAINT IF EXISTS business_receipts_sig_version_check,
  ADD CONSTRAINT business_receipts_sig_version_check
    CHECK (sig_version = ANY (ARRAY[1, 2, 3, 4]));

-- Preserve historical v1 receipt(s) that have NULL receipt.tax_id and currently rely on shops.tax_id fallback
-- during Ed25519 verification, so future edits to shops.tax_id can never break their signature check.
ALTER TABLE public.business_receipts DISABLE TRIGGER business_receipts_protect_issued_fields;

UPDATE public.business_receipts br
SET tax_id = s.tax_id
FROM public.shops s
WHERE s.id = br.shop_id
  AND br.tax_id IS NULL
  AND br.sig_version IN (1, 2, 3)
  AND s.tax_id IS NOT NULL;

ALTER TABLE public.business_receipts ENABLE TRIGGER business_receipts_protect_issued_fields;

-- 5. Protect seller_snapshot and sig_version in receipt immutability triggers
CREATE OR REPLACE FUNCTION public.business_receipts_protect_issued_fields()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_gdpr_erasure boolean := (current_setting('valuon.gdpr_erasure', true) = 'on');
  v_email_backfill boolean := (
    nullif(btrim(coalesce(old.customer_email, '')), '') is null
    and new.customer_email is not null
    and new.customer_user_id is not null
  );
  v_setting_channel boolean := (
    current_setting('valuon.setting_delivery_channel', true) = 'on'
    and old.delivery_channel is null
    and new.delivery_channel = 'buyer_pass'
  );
BEGIN
  IF new.shop_id IS DISTINCT FROM old.shop_id
     OR (new.customer_email IS DISTINCT FROM old.customer_email
         AND NOT (v_gdpr_erasure AND new.customer_email IS NULL)
         AND NOT v_email_backfill)
     OR (new.delivery_channel IS DISTINCT FROM old.delivery_channel
         AND NOT v_setting_channel)
     OR new.net_total IS DISTINCT FROM old.net_total
     OR new.vat_amount IS DISTINCT FROM old.vat_amount
     OR new.gross_total IS DISTINCT FROM old.gross_total
     OR new.purchase_date IS DISTINCT FROM old.purchase_date
     OR new.payment_method IS DISTINCT FROM old.payment_method
     OR new.fiscal_hash IS DISTINCT FROM old.fiscal_hash
     OR new.sig_version IS DISTINCT FROM old.sig_version
     OR new.shop_name IS DISTINCT FROM old.shop_name
     OR new.tax_id IS DISTINCT FROM old.tax_id
     OR new.address IS DISTINCT FROM old.address
     OR new.receipt_number IS DISTINCT FROM old.receipt_number
     OR new.logo_path IS DISTINCT FROM old.logo_path
     OR new.country IS DISTINCT FROM old.country
     OR new.pos_terminal_id IS DISTINCT FROM old.pos_terminal_id
     OR new.pos_serial IS DISTINCT FROM old.pos_serial
     OR new.currency IS DISTINCT FROM old.currency
     OR new.warranty_terms IS DISTINCT FROM old.warranty_terms
     OR new.location_id IS DISTINCT FROM old.location_id
     OR new.location_name IS DISTINCT FROM old.location_name
     OR new.location_phone IS DISTINCT FROM old.location_phone
     OR new.location_email IS DISTINCT FROM old.location_email
     OR new.location_receipt_code IS DISTINCT FROM old.location_receipt_code
     OR new.seller_snapshot IS DISTINCT FROM old.seller_snapshot
     OR new.issued_by_role IS DISTINCT FROM old.issued_by_role
     OR (new.issued_by_user_id IS DISTINCT FROM old.issued_by_user_id
         AND new.issued_by_user_id IS NOT NULL)
     OR (new.issued_by_name IS DISTINCT FROM old.issued_by_name
         AND NOT v_gdpr_erasure)
  THEN
    RAISE EXCEPTION 'business_receipts: issued receipts are immutable except for status';
  END IF;
  RETURN new;
END;
$function$;

CREATE OR REPLACE FUNCTION public.enforce_business_receipt_immutability()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_gdpr_erasure boolean := (current_setting('valuon.gdpr_erasure', true) = 'on');
  v_email_backfill boolean := (
    nullif(btrim(coalesce(old.customer_email, '')), '') is null
    and new.customer_email is not null
    and new.customer_user_id is not null
  );
  v_setting_channel boolean := (
    current_setting('valuon.setting_delivery_channel', true) = 'on'
    and old.delivery_channel is null
    and new.delivery_channel = 'buyer_pass'
  );
BEGIN
  IF new.id IS DISTINCT FROM old.id
     OR new.shop_id IS DISTINCT FROM old.shop_id
     OR new.receipt_number IS DISTINCT FROM old.receipt_number
     OR (new.customer_email IS DISTINCT FROM old.customer_email
         AND NOT (v_gdpr_erasure AND new.customer_email IS NULL)
         AND NOT v_email_backfill)
     OR (new.delivery_channel IS DISTINCT FROM old.delivery_channel
         AND NOT v_setting_channel)
     OR new.purchase_date IS DISTINCT FROM old.purchase_date
     OR new.payment_method IS DISTINCT FROM old.payment_method
     OR new.net_total IS DISTINCT FROM old.net_total
     OR new.vat_amount IS DISTINCT FROM old.vat_amount
     OR new.gross_total IS DISTINCT FROM old.gross_total
     OR new.currency IS DISTINCT FROM old.currency
     OR new.fiscal_hash IS DISTINCT FROM old.fiscal_hash
     OR new.sig_version IS DISTINCT FROM old.sig_version
     OR new.shop_name IS DISTINCT FROM old.shop_name
     OR new.pos_terminal_id IS DISTINCT FROM old.pos_terminal_id
     OR new.pos_serial IS DISTINCT FROM old.pos_serial
     OR new.warranty_terms IS DISTINCT FROM old.warranty_terms
     OR new.location_id IS DISTINCT FROM old.location_id
     OR new.location_name IS DISTINCT FROM old.location_name
     OR new.location_phone IS DISTINCT FROM old.location_phone
     OR new.location_email IS DISTINCT FROM old.location_email
     OR new.location_receipt_code IS DISTINCT FROM old.location_receipt_code
     OR new.seller_snapshot IS DISTINCT FROM old.seller_snapshot
     OR new.issued_by_role IS DISTINCT FROM old.issued_by_role
     OR (new.issued_by_user_id IS DISTINCT FROM old.issued_by_user_id
         AND new.issued_by_user_id IS NOT NULL)
     OR (new.issued_by_name IS DISTINCT FROM old.issued_by_name
         AND NOT v_gdpr_erasure)
     OR new.created_at IS DISTINCT FROM old.created_at
  THEN
    RAISE EXCEPTION 'RECEIPT_IMMUTABLE: financial and identity fields of an issued receipt cannot be modified';
  END IF;

  IF old.lifecycle_status IN ('voided', 'refunded')
     AND new.lifecycle_status IS DISTINCT FROM old.lifecycle_status THEN
    RAISE EXCEPTION 'RECEIPT_ALREADY_CLOSED: terminal receipt status cannot be reverted';
  END IF;

  RETURN new;
END;
$function$;

-- 6. Update provision_shop_defaults trigger to provision Legal Profile + Default Location (inheriting contacts) + Owner
CREATE OR REPLACE FUNCTION public.provision_shop_defaults()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_owner_name text;
BEGIN
  SELECT left(COALESCE(
    NULLIF(btrim(concat_ws(' ', p.first_name, p.last_name)), ''),
    NULLIF(split_part(COALESCE(p.email, ''), '@', 1), ''),
    'Owner'
  ), 120)
  INTO v_owner_name
  FROM public.profiles p
  WHERE p.id = NEW.owner_id;

  -- 1:1 legal profile (empty until owner fills/confirms)
  INSERT INTO public.shop_legal_profiles (shop_id)
  VALUES (NEW.id)
  ON CONFLICT (shop_id) DO NOTHING;

  -- Default physical location (inherits business contacts by default)
  IF NOT EXISTS (
    SELECT 1 FROM public.shop_locations WHERE shop_id = NEW.id AND is_default IS TRUE
  ) THEN
    INSERT INTO public.shop_locations (
      shop_id, name, address, country, timezone,
      contact_phone, contact_email, phone_mode, email_mode, is_default
    ) VALUES (
      NEW.id,
      left(COALESCE(NULLIF(btrim(NEW.shop_name), ''), 'Main'), 120),
      COALESCE(NEW.address, ''),
      NEW.country,
      NEW.timezone,
      NULL,
      NULL,
      'inherit',
      'inherit',
      true
    );
  END IF;

  -- Owner membership
  IF NEW.owner_id IS NOT NULL THEN
    INSERT INTO public.shop_members (
      shop_id, user_id, role, display_name, all_locations, status
    ) VALUES (
      NEW.id,
      NEW.owner_id,
      'owner',
      COALESCE(v_owner_name, 'Owner'),
      true,
      'active'
    )
    ON CONFLICT (shop_id, user_id) DO NOTHING;
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.provision_shop_defaults() FROM PUBLIC, anon, authenticated;

-- 7. Update gdpr_prepare_account_deletion so anonymized shops also scrub private legal contacts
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

  SELECT NULLIF(btrim(email), '') INTO v_email FROM auth.users WHERE id = p_user_id;

  SELECT
    NULLIF(btrim(phone), ''),
    COALESCE(phone_verified, false),
    telegram_chat_id,
    COALESCE(NULLIF(btrim(telegram_lang), ''), 'en')
  INTO v_phone, v_phone_verified, v_tg_chat_id, v_tg_lang
  FROM public.profiles WHERE id = p_user_id;

  v_phone_verified := COALESCE(v_phone_verified, false);
  v_tg_lang := COALESCE(v_tg_lang, 'en');

  FOR v_rec IN
    SELECT file_path, attachments FROM public.receipts WHERE user_id = p_user_id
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

  UPDATE public.shop_invites
  SET revoked_at = now()
  WHERE invited_by = p_user_id
    AND accepted_at IS NULL
    AND revoked_at IS NULL;

  UPDATE public.shop_audit_log
  SET actor_id = NULL, actor_name = 'Former user'
  WHERE actor_id = p_user_id;

  DELETE FROM public.shop_members WHERE user_id = p_user_id;

  UPDATE public.business_receipts
  SET issued_by_user_id = NULL, issued_by_name = 'Former staff'
  WHERE issued_by_user_id = p_user_id;

  FOR v_shop IN
    SELECT id, logo_path FROM public.shops WHERE owner_id = p_user_id
  LOOP
    DELETE FROM public.shop_invites WHERE shop_id = v_shop.id;
    DELETE FROM public.shop_members WHERE shop_id = v_shop.id;

    SELECT count(*) INTO v_shop_receipt_count
    FROM public.business_receipts WHERE shop_id = v_shop.id;

    IF v_shop_receipt_count = 0 THEN
      UPDATE public.receipts SET shop_id = NULL WHERE shop_id = v_shop.id;
      DELETE FROM public.pos_terminals WHERE shop_id = v_shop.id;
      DELETE FROM public.shop_audit_log WHERE shop_id = v_shop.id;
      DELETE FROM public.shops WHERE id = v_shop.id;

      IF v_shop.logo_path IS NOT NULL AND btrim(v_shop.logo_path) <> '' THEN
        v_shop_logo_paths := array_append(v_shop_logo_paths, btrim(v_shop.logo_path));
      END IF;
      v_shop_action := 'deleted';
    ELSE
      DELETE FROM public.shop_products WHERE shop_id = v_shop.id;
      UPDATE public.pos_terminals SET is_active = false WHERE shop_id = v_shop.id;
      UPDATE public.shop_legal_profiles
      SET contact_phone = NULL, contact_email = NULL, phone_mode = 'custom', email_mode = 'custom'
      WHERE shop_id = v_shop.id;
      UPDATE public.shops
      SET owner_id = NULL, private_key = NULL, contact_email = NULL, contact_phone = NULL
      WHERE id = v_shop.id;
      v_shop_action := 'anonymized';
    END IF;
  END LOOP;

  UPDATE public.receipt_events SET actor_id = NULL WHERE actor_id = p_user_id;

  UPDATE public.business_receipts
  SET
    customer_user_id = NULL,
    customer_email = NULL,
    customer_phone = NULL,
    claim_token = NULL,
    claim_expires_at = NULL
  WHERE customer_user_id = p_user_id
     OR (
       customer_user_id IS NULL
       AND (
         (v_email IS NOT NULL AND lower(btrim(customer_email)) = lower(v_email))
         OR (v_phone_verified IS TRUE AND v_phone IS NOT NULL AND customer_phone = v_phone)
       )
     );

  DELETE FROM public.telegram_login_tokens
  WHERE user_id = p_user_id
     OR (v_tg_chat_id IS NOT NULL AND telegram_chat_id = v_tg_chat_id);

  IF v_email IS NOT NULL THEN
    UPDATE public.notifications
    SET payload = payload - 'customer_email'
    WHERE type = 'receipt_claimed'
      AND payload ? 'customer_email'
      AND lower(btrim(payload->>'customer_email')) = lower(v_email);
  END IF;

  DELETE FROM public.items WHERE user_id = p_user_id;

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
