-- Permanent regression tests for Business Identity & Locations (Stages 1, 2, and 2.1).
-- Run via tests/regression.mjs (PGlite).
BEGIN;

DO $$
DECLARE
  v_owner uuid := 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  v_mgr uuid := '11111111-1111-1111-1111-111111111111';
  v_cashier uuid := '22222222-2222-2222-2222-222222222222';
  v_shop uuid;
  v_loc_default uuid;
  v_loc_lon uuid;
  v_loc_man uuid;
  v_loc_liv uuid;
  v_loc_lee uuid;
  v_prof jsonb;
  v_legal jsonb;
  v_ctx jsonb;
  v_team jsonb;
  v_upd jsonb;
  v_inv jsonb;
  v_rec_id uuid;
  v_err text;
  v_cnt int;
BEGIN
  -- Provision confirmed test users
  ALTER TABLE auth.users DISABLE TRIGGER on_auth_user_created;
  UPDATE auth.users SET email = 'owner-bi@test.local', email_confirmed_at = now() WHERE id = v_owner;
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    (v_mgr, 'mgr-bi@test.local', now()),
    (v_cashier, 'cashier-bi@test.local', now())
  ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, email_confirmed_at = now();
  ALTER TABLE auth.users ENABLE TRIGGER on_auth_user_created;

  -- 1. Create a new shop with tax_id = NULL (Stage 1 allows NULL tax_id)
  INSERT INTO public.shops (
    owner_id, shop_name, tax_id, address, country, currency, contact_phone, contact_email, timezone
  ) VALUES (
    v_owner, 'iFix', NULL, '100 Oxford Street, London', 'GB', 'GBP', '+44 111', 'support@ifix.example', 'Europe/London'
  ) RETURNING id INTO v_shop;

  -- Trigger auto-provisions empty legal profile + default location (inheriting contacts AND timezone=NULL)
  ASSERT EXISTS (
    SELECT 1 FROM public.shop_legal_profiles
    WHERE shop_id = v_shop AND legal_name IS NULL AND registered_address IS NULL AND confirmed_at IS NULL
  ), 'Empty legal profile should be provisioned automatically';

  SELECT id INTO v_loc_default FROM public.shop_locations WHERE shop_id = v_shop AND is_default IS TRUE;
  ASSERT v_loc_default IS NOT NULL, 'Default location should be provisioned automatically';
  ASSERT EXISTS (
    SELECT 1 FROM public.shop_locations
    WHERE id = v_loc_default AND phone_mode = 'inherit' AND email_mode = 'inherit'
      AND contact_phone IS NULL AND contact_email IS NULL AND country = 'GB' AND timezone IS NULL
  ), 'Default location should inherit business contacts, country, and timezone (NULL)';

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated', 'email', 'owner-bi@test.local')::text, true);

  -- 2a. Confirming an empty legal profile MUST fail (LEGAL_PROFILE_EMPTY)
  v_err := NULL;
  BEGIN
    PERFORM public.update_shop_legal_profile(v_shop, '{}'::jsonb, true);
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  ASSERT v_err IS NOT NULL AND v_err LIKE '%LEGAL_PROFILE_EMPTY%',
    'Expected LEGAL_PROFILE_EMPTY, got: ' || COALESCE(v_err, '<no error>');

  -- 2a-2. Confirming an incomplete legal profile (only VAT, missing legal_name & registered_address) MUST fail (LEGAL_PROFILE_INCOMPLETE)
  v_err := NULL;
  BEGIN
    PERFORM public.update_shop_legal_profile(v_shop, jsonb_build_object('vat_number', 'GB123456789'), true);
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  ASSERT v_err IS NOT NULL AND v_err LIKE '%LEGAL_PROFILE_INCOMPLETE%',
    'Expected LEGAL_PROFILE_INCOMPLETE, got: ' || COALESCE(v_err, '<no error>');

  -- 2a-3. Strict JSON value type validation: object/array instead of string MUST fail (INVALID_PATCH_TYPE)
  v_err := NULL;
  BEGIN
    PERFORM public.update_shop_legal_profile(v_shop, '{"legal_name":{"id":123}}'::jsonb, false);
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  ASSERT v_err IS NOT NULL AND v_err LIKE '%INVALID_PATCH_TYPE%',
    'Expected INVALID_PATCH_TYPE on legal_name object, got: ' || COALESCE(v_err, '<no error>');

  -- 2a-4. Strict currency & website URL validation
  v_err := NULL;
  BEGIN
    PERFORM public.update_shop_business_profile(v_shop, jsonb_build_object('currency', '12345'));
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  ASSERT v_err IS NOT NULL AND v_err LIKE '%INVALID_CURRENCY%',
    'Expected INVALID_CURRENCY for 12345, got: ' || COALESCE(v_err, '<no error>');

  v_err := NULL;
  BEGIN
    PERFORM public.update_shop_business_profile(v_shop, jsonb_build_object('website', 'javascript:alert(1)'));
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  ASSERT v_err IS NOT NULL AND v_err LIKE '%INVALID_WEBSITE%',
    'Expected INVALID_WEBSITE for non-http URL, got: ' || COALESCE(v_err, '<no error>');

  -- 2b. Direct UPDATE on shop_legal_profiles by owner MUST be denied (RPC is single write path)
  v_err := NULL;
  BEGIN
    UPDATE public.shop_legal_profiles SET legal_name = 'Bypass Ltd' WHERE shop_id = v_shop;
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  ASSERT v_err IS NOT NULL, 'Direct UPDATE on shop_legal_profiles should be denied for authenticated';

  -- 2b-2. Direct UPDATE on public.shops sensitive columns MUST be denied (only logo_path & onboarding_state allowed)
  v_err := NULL;
  BEGIN
    UPDATE public.shops SET country = 'DE', currency = '12345', tax_id = 'HACKED' WHERE id = v_shop;
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  ASSERT v_err IS NOT NULL, 'Direct UPDATE on public.shops (country/currency/tax_id) should be denied for authenticated';

  -- Direct UPDATE of logo_path remains allowed for owner
  UPDATE public.shops SET logo_path = 'test/logo.png' WHERE id = v_shop;
  UPDATE public.shops SET logo_path = NULL WHERE id = v_shop;

  -- 2c. Business profile update + partial patch preserves omitted fields + timezone validation
  PERFORM public.update_shop_business_profile(v_shop, jsonb_build_object(
    'shop_name', 'iFix',
    'country', 'GB',
    'currency', 'GBP',
    'contact_phone', '+44 111',
    'contact_email', 'support@ifix.example',
    'website', 'https://ifix.example',
    'timezone', 'Europe/London',
    'default_vat_rate', 20,
    'warranty_terms', '180 days parts and labor',
    'require_pass_for_refund', true
  ));

  -- Partial update of ONLY shop_name MUST preserve phone, email, website, timezone
  v_upd := public.update_shop_business_profile(v_shop, jsonb_build_object('shop_name', 'iFix UK'));
  ASSERT (v_upd->>'shop_name') = 'iFix UK';
  ASSERT (v_upd->>'contact_phone') = '+44 111', 'Partial business update must preserve contact_phone';
  ASSERT (v_upd->>'contact_email') = 'support@ifix.example', 'Partial business update must preserve contact_email';
  ASSERT (v_upd->>'website') = 'https://ifix.example', 'Partial business update must preserve website';
  ASSERT (v_upd->>'timezone') = 'Europe/London', 'Partial business update must preserve timezone';

  -- Restore name to iFix; test invalid timezone & unknown patch field
  PERFORM public.update_shop_business_profile(v_shop, jsonb_build_object('shop_name', 'iFix'));

  v_err := NULL;
  BEGIN
    PERFORM public.update_shop_business_profile(v_shop, jsonb_build_object('timezone', 'Mars/Olympus'));
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  ASSERT v_err IS NOT NULL AND v_err LIKE '%INVALID_TIMEZONE%',
    'Expected INVALID_TIMEZONE, got: ' || COALESCE(v_err, '<no error>');

  v_err := NULL;
  BEGIN
    PERFORM public.update_shop_business_profile(v_shop, jsonb_build_object('unknown_col', 'x'));
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  ASSERT v_err IS NOT NULL AND v_err LIKE '%INVALID_PATCH_FIELD%';

  -- Default location inherits updated business timezone automatically
  PERFORM public.update_shop_business_profile(v_shop, jsonb_build_object('timezone', 'Europe/Berlin'));
  ASSERT (public.resolve_shop_receipt_profile(v_shop, v_loc_default)->>'timezone') = 'Europe/Berlin',
    'Default location with NULL timezone should inherit updated business timezone';
  PERFORM public.update_shop_business_profile(v_shop, jsonb_build_object('timezone', 'Europe/London'));

  -- 2d. Legal profile update + partial patch preserves omitted fields + resets confirmed_at on material edit
  v_legal := public.update_shop_legal_profile(v_shop, jsonb_build_object(
    'business_type', 'limited_company',
    'legal_name', 'iFix Repairs Ltd',
    'registration_number', '12345678',
    'vat_number', 'GB123456789',
    'registration_country', 'GB',
    'registered_address', '100 Oxford Street, London',
    'phone_mode', 'custom',
    'contact_phone', '+44 222',
    'email_mode', 'custom',
    'contact_email', 'legal@ifix.example'
  ), true);

  ASSERT (v_legal->>'legal_name') = 'iFix Repairs Ltd';
  ASSERT (v_legal->>'legal_status') = 'confirmed';
  ASSERT (v_legal->>'effective_legal_phone') = '+44 222';
  ASSERT (v_legal->>'effective_legal_email') = 'legal@ifix.example';

  -- Partial patch of ONLY legal_name preserves ALL other fields AND resets confirmed_at
  v_legal := public.update_shop_legal_profile(v_shop, jsonb_build_object('legal_name', 'iFix New Ltd'), false);
  ASSERT (v_legal->>'legal_name') = 'iFix New Ltd';
  ASSERT (v_legal->>'registration_number') = '12345678', 'Partial legal update must preserve registration_number';
  ASSERT (v_legal->>'vat_number') = 'GB123456789', 'Partial legal update must preserve vat_number';
  ASSERT (v_legal->>'registered_address') = '100 Oxford Street, London', 'Partial legal update must preserve registered_address';
  ASSERT (v_legal->>'contact_phone') = '+44 222', 'Partial legal update must preserve contact_phone';
  ASSERT (v_legal->>'contact_email') = 'legal@ifix.example', 'Partial legal update must preserve contact_email';
  ASSERT (v_legal->>'confirmed_at') IS NULL, 'Material legal edit without p_confirm=true must reset confirmed_at';
  ASSERT (v_legal->>'legal_status') = 'complete';

  -- Re-confirm with original name
  v_legal := public.update_shop_legal_profile(v_shop, jsonb_build_object('legal_name', 'iFix Repairs Ltd'), true);
  ASSERT (v_legal->>'legal_status') = 'confirmed';

  -- No-op call to update_shop_legal_profile (p_confirm = NULL) MUST NOT spam shop_audit_log
  SELECT count(*) INTO v_cnt FROM public.shop_audit_log WHERE shop_id = v_shop;
  PERFORM public.update_shop_legal_profile(v_shop, '{}'::jsonb, NULL);
  PERFORM public.update_shop_legal_profile(v_shop, jsonb_build_object('legal_name', 'iFix Repairs Ltd'), true);
  ASSERT (SELECT count(*) FROM public.shop_audit_log WHERE shop_id = v_shop) = v_cnt,
    'No-op update_shop_legal_profile must not add duplicate audit log rows';

  -- Verify granular audit events were recorded without raw private legal contacts
  ASSERT EXISTS (SELECT 1 FROM public.shop_audit_log WHERE shop_id = v_shop AND action = 'legal_name_updated');
  ASSERT EXISTS (SELECT 1 FROM public.shop_audit_log WHERE shop_id = v_shop AND action = 'registered_address_updated');
  ASSERT EXISTS (SELECT 1 FROM public.shop_audit_log WHERE shop_id = v_shop AND action = 'tax_details_updated');
  ASSERT NOT EXISTS (
    SELECT 1 FROM public.shop_audit_log
    WHERE shop_id = v_shop AND details::text LIKE '%legal@ifix.example%'
  ), 'Private legal email must never appear in audit log details';

  -- 3. Create 4 locations with all contact inheritance modes (custom, inherit, hidden)
  v_loc_lon := (public.create_shop_location(
    v_shop, 'London', '100 Oxford Street, London', '+44 333', NULL, 'LON', 'custom', 'inherit', 'Europe/London'
  )->>'id')::uuid;

  v_loc_man := (public.create_shop_location(
    v_shop, 'Manchester', '28 Market Street, Manchester', '+44 444', 'manchester@ifix.example', 'MAN', 'custom', 'custom', 'Europe/London'
  )->>'id')::uuid;

  v_loc_liv := (public.create_shop_location(
    v_shop, 'Liverpool', '10 Bold Street, Liverpool', NULL, NULL, 'LIV', 'inherit', 'inherit', NULL
  )->>'id')::uuid;

  v_loc_lee := (public.create_shop_location(
    v_shop, 'Leeds', '5 Briggate, Leeds', NULL, 'leeds@ifix.example', 'LEE', 'hidden', 'custom', NULL
  )->>'id')::uuid;

  -- 3b. Before first receipt, changing business country propagates to all locations
  PERFORM public.update_shop_business_profile(v_shop, jsonb_build_object('country', 'DE'));
  ASSERT NOT EXISTS (
    SELECT 1 FROM public.shop_locations WHERE shop_id = v_shop AND country IS DISTINCT FROM 'DE'
  ), 'Changing business country before first receipt must propagate to all locations';
  PERFORM public.update_shop_business_profile(v_shop, jsonb_build_object('country', 'GB'));

  -- 3c. Legacy 7-arg update_shop_location on Leeds (hidden phone) MUST preserve hidden mode
  PERFORM public.update_shop_location(
    v_loc_lee, 'Leeds', '15 Briggate, Leeds', NULL, 'leeds@ifix.example', 'LEE', false
  );
  ASSERT (public.resolve_shop_receipt_profile(v_shop, v_loc_lee)->>'phone_mode') = 'hidden',
    'Legacy update_shop_location omitting p_phone_mode must preserve hidden mode';
  ASSERT (public.resolve_shop_receipt_profile(v_shop, v_loc_lee)->>'public_phone') IS NULL,
    'Hidden phone must stay NULL after legacy address edit';

  -- 3c-2. patch_shop_location updating ONLY address on Manchester MUST preserve custom phone, custom email, and receipt_prefix
  v_upd := public.patch_shop_location(v_loc_man, jsonb_build_object('address', '30 Market Street, Manchester'));
  ASSERT (v_upd->>'address') = '30 Market Street, Manchester';
  ASSERT (v_upd->>'phone_mode') = 'custom' AND (v_upd->>'contact_phone') = '+44 444',
    'patch_shop_location must preserve custom phone when omitted';
  ASSERT (v_upd->>'email_mode') = 'custom' AND (v_upd->>'contact_email') = 'manchester@ifix.example',
    'patch_shop_location must preserve custom email when omitted';
  ASSERT (v_upd->>'receipt_prefix') = 'MAN',
    'patch_shop_location must preserve receipt_prefix when omitted';

  -- 4. Verify resolve_shop_receipt_profile for all 4 locations
  v_prof := public.resolve_shop_receipt_profile(v_shop, v_loc_lon);
  ASSERT (v_prof->>'public_phone') = '+44 333';
  ASSERT (v_prof->>'public_email') = 'support@ifix.example';
  ASSERT v_prof::text NOT LIKE '%+44 222%';
  ASSERT v_prof::text NOT LIKE '%legal@ifix.example%';

  v_prof := public.resolve_shop_receipt_profile(v_shop, v_loc_man);
  ASSERT (v_prof->>'public_phone') = '+44 444';
  ASSERT (v_prof->>'public_email') = 'manchester@ifix.example';

  v_prof := public.resolve_shop_receipt_profile(v_shop, v_loc_liv);
  ASSERT (v_prof->>'public_phone') = '+44 111';
  ASSERT (v_prof->>'public_email') = 'support@ifix.example';

  v_prof := public.resolve_shop_receipt_profile(v_shop, v_loc_lee);
  ASSERT (v_prof->>'public_phone') IS NULL;
  ASSERT (v_prof->>'public_email') = 'leeds@ifix.example';

  -- 5. Owner updates business phone +44 111 -> +44 999: live inheritance propagation
  PERFORM public.update_shop_business_profile(v_shop, jsonb_build_object('contact_phone', '+44 999'));
  ASSERT (public.resolve_shop_receipt_profile(v_shop, v_loc_lon)->>'public_phone') = '+44 333';
  ASSERT (public.resolve_shop_receipt_profile(v_shop, v_loc_man)->>'public_phone') = '+44 444';
  ASSERT (public.resolve_shop_receipt_profile(v_shop, v_loc_liv)->>'public_phone') = '+44 999';
  ASSERT (public.resolve_shop_receipt_profile(v_shop, v_loc_lee)->>'public_phone') IS NULL;

  -- 5b. Verify get_shop_team_and_locations includes phone_mode, email_mode, effective_phone, effective_email, country, timezone
  v_team := public.get_shop_team_and_locations(v_shop);
  ASSERT EXISTS (
    SELECT 1
    FROM jsonb_array_elements(v_team->'locations') loc
    WHERE (loc->>'id')::uuid = v_loc_lee
      AND (loc->>'phone_mode') = 'hidden'
      AND (loc->>'effective_phone') IS NULL
      AND (loc->>'email_mode') = 'custom'
      AND (loc->>'effective_email') = 'leeds@ifix.example'
      AND (loc->>'country') = 'GB'
      AND (loc->>'effective_timezone') = 'Europe/London'
  ), 'get_shop_team_and_locations must return inheritance modes and effective contacts/timezone';

  -- 6. Moving London address flags registered_address_matched_previous without auto-changing registered_address
  v_upd := public.update_shop_location(
    v_loc_lon, 'London', '200 Regent Street, London', '+44 333', NULL, 'LON', false, 'custom', 'inherit', 'Europe/London'
  );
  ASSERT (v_upd->>'registered_address_matched_previous')::boolean IS TRUE;
  ASSERT (public.get_shop_legal_profile(v_shop)->>'registered_address') = '100 Oxford Street, London';

  -- 7. Invite Manager and Cashier and verify strict RBAC/RLS isolation of private legal contacts
  v_inv := public.create_shop_invite(v_shop, 'manager', 'Sarah', ARRAY[v_loc_lon], false, 'mgr-bi@test.local', 7);
  PERFORM set_config('request.jwt.claim.sub', v_mgr::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated', 'email', 'mgr-bi@test.local')::text, true);
  PERFORM public.accept_shop_invite_by_id((v_inv->>'id')::uuid);

  SELECT count(*) INTO v_cnt FROM public.shop_legal_profiles WHERE shop_id = v_shop;
  ASSERT v_cnt = 0;

  v_err := NULL;
  BEGIN PERFORM public.get_shop_legal_profile(v_shop); EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
  ASSERT v_err IS NOT NULL AND v_err LIKE '%SHOP_NOT_FOUND_OR_FORBIDDEN%';

  v_err := NULL;
  BEGIN PERFORM public.update_shop_legal_profile(v_shop, jsonb_build_object('legal_name', 'Hacked Ltd'), false); EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
  ASSERT v_err IS NOT NULL AND v_err LIKE '%SHOP_NOT_FOUND_OR_FORBIDDEN%';

  v_err := NULL;
  BEGIN PERFORM public.update_shop_business_profile(v_shop, jsonb_build_object('shop_name', 'Hacked')); EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
  ASSERT v_err IS NOT NULL AND v_err LIKE '%SHOP_NOT_FOUND_OR_FORBIDDEN%';

  v_ctx := public.get_my_business_context();
  ASSERT v_ctx::text NOT LIKE '%+44 222%';
  ASSERT v_ctx::text NOT LIKE '%legal@ifix.example%';

  -- Invite Cashier
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated', 'email', 'owner-bi@test.local')::text, true);
  v_inv := public.create_shop_invite(v_shop, 'cashier', 'James', ARRAY[v_loc_lee], false, 'cashier-bi@test.local', 7);

  PERFORM set_config('request.jwt.claim.sub', v_cashier::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_cashier, 'role', 'authenticated', 'email', 'cashier-bi@test.local')::text, true);
  PERFORM public.accept_shop_invite_by_id((v_inv->>'id')::uuid);

  SELECT count(*) INTO v_cnt FROM public.shop_legal_profiles WHERE shop_id = v_shop;
  ASSERT v_cnt = 0;

  v_ctx := public.get_my_business_context();
  ASSERT v_ctx::text NOT LIKE '%+44 222%';
  ASSERT v_ctx::text NOT LIKE '%legal@ifix.example%';
  ASSERT (v_ctx->'memberships'->0->'locations'->0->>'effective_phone') IS NULL;

  -- 8. Verify sig_version = 4 accepted, seller_snapshot immutable, and country/currency locked after first receipt
  RESET ROLE;
  INSERT INTO public.business_receipts (
    shop_id, net_total, vat_amount, gross_total, purchase_date, payment_method, status,
    fiscal_hash, shop_name, tax_id, address, country, currency, sig_version, location_id,
    seller_snapshot
  ) VALUES (
    v_shop, 100, 20, 120, now(), 'card', 'pending',
    'hash-v4-test', 'iFix', NULL, '15 Briggate, Leeds', 'GB', 'GBP', 4, v_loc_lee,
    (public.resolve_shop_receipt_profile(v_shop, v_loc_lee)->'seller_snapshot')
  ) RETURNING id INTO v_rec_id;

  v_err := NULL;
  BEGIN
    UPDATE public.business_receipts
    SET seller_snapshot = '{"version":1,"tampered":true}'::jsonb
    WHERE id = v_rec_id;
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  ASSERT v_err IS NOT NULL AND v_err LIKE '%immutable%';

  -- After first receipt, country & currency changes MUST be blocked
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated', 'email', 'owner-bi@test.local')::text, true);

  v_err := NULL;
  BEGIN
    PERFORM public.update_shop_business_profile(v_shop, jsonb_build_object('country', 'DE'));
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  ASSERT v_err IS NOT NULL AND v_err LIKE '%COUNTRY_LOCKED_AFTER_RECEIPTS%',
    'Expected COUNTRY_LOCKED_AFTER_RECEIPTS, got: ' || COALESCE(v_err, '<no error>');

  v_err := NULL;
  BEGIN
    PERFORM public.update_shop_business_profile(v_shop, jsonb_build_object('currency', 'EUR'));
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  ASSERT v_err IS NOT NULL AND v_err LIKE '%CURRENCY_LOCKED_AFTER_RECEIPTS%',
    'Expected CURRENCY_LOCKED_AFTER_RECEIPTS, got: ' || COALESCE(v_err, '<no error>');

  -- Verify has_receipts is true in get_my_business_context after first receipt
  v_ctx := public.get_my_business_context();
  ASSERT (v_ctx->'memberships'->0->'shop'->>'has_receipts')::boolean IS TRUE,
    'get_my_business_context must report has_receipts=true after receipt issuance';

  -- 8b. Verify business_receipts_v4_integrity_chk rejects v4 without seller_snapshot
  RESET ROLE;
  v_err := NULL;
  BEGIN
    INSERT INTO public.business_receipts (
      shop_id, net_total, vat_amount, gross_total, purchase_date, payment_method, status,
      fiscal_hash, shop_name, tax_id, address, country, currency, sig_version, location_id,
      seller_snapshot
    ) VALUES (
      v_shop, 10, 2, 12, now(), 'card', 'pending',
      'hash-v4-missing-snap', 'iFix', NULL, '15 Briggate, Leeds', 'GB', 'GBP', 4, v_loc_lee,
      NULL
    );
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  ASSERT v_err IS NOT NULL AND v_err LIKE '%business_receipts_v4_integrity_chk%',
    'v4 receipt without seller_snapshot must fail integrity check, got: ' || COALESCE(v_err, '<no error>');

  -- 8c. Verify issue_business_receipt has strictly 1 canonical overload & preserves hidden phone_mode + seller_snapshot
  SELECT count(*) INTO v_cnt
  FROM pg_proc
  WHERE pronamespace = 'public'::regnamespace
    AND proname = 'issue_business_receipt';
  ASSERT v_cnt = 1, 'Expected exactly 1 canonical issue_business_receipt overload, got: ' || v_cnt;

  DECLARE
    v_issued jsonb;
    v_issued_id uuid;
    v_verify_row record;
  BEGIN
    v_issued := public.issue_business_receipt(
      p_shop_id := v_shop,
      p_customer_email := NULL::text,
      p_net_total := 50::numeric,
      p_vat_amount := 10::numeric,
      p_gross_total := 60::numeric,
      p_purchase_date := now(),
      p_payment_method := 'card'::text,
      p_status := 'pending'::text,
      p_fiscal_hash := 'hash-v4-rpc-test'::text,
      p_shop_name := 'iFix'::text,
      p_tax_id := NULL::text,
      p_address := '15 Briggate, Leeds'::text,
      p_logo_path := 'old/logo.png'::text,
      p_country := 'GB'::text,
      p_currency := 'GBP'::text,
      p_pos_terminal_id := NULL::uuid,
      p_pos_serial := NULL::text,
      p_items := '[{"item_name":"Screen","item_kind":"service","qty":1,"unit_price":50,"vat_rate":20,"discount_rate":0,"net_total":50,"vat_amount":10,"gross_total":60,"sort_order":0}]'::jsonb,
      p_receipt_number := 999888::bigint,
      p_sig_version := 4::smallint,
      p_location_id := v_loc_lee,
      p_location_phone := '+44 999 000 000'::text,
      p_seller_snapshot := (public.resolve_shop_receipt_profile(v_shop, v_loc_lee)->'seller_snapshot')
    );
    v_issued_id := (v_issued->>'id')::uuid;
    ASSERT v_issued_id IS NOT NULL;
    ASSERT EXISTS (
      SELECT 1 FROM public.business_receipts
      WHERE id = v_issued_id
        AND sig_version = 4
        AND location_phone IS NULL
        AND seller_snapshot IS NOT NULL
        AND seller_snapshot->'location'->>'phone' IS NULL
    ), 'issue_business_receipt must keep location_phone NULL when phone_mode=hidden and persist seller_snapshot';

    UPDATE public.shops SET logo_path = 'new/logo.png' WHERE id = v_shop;
    SELECT * INTO v_verify_row FROM public.verify_get_receipt(p_fiscal_hash := 'hash-v4-rpc-test') LIMIT 1;
    ASSERT v_verify_row.found IS TRUE
      AND v_verify_row.receipt->'seller_snapshot' IS NOT NULL
      AND v_verify_row.receipt->'seller_snapshot'->'business'->>'name' = 'iFix',
      'verify_get_receipt must return seller_snapshot for v4 receipt';
    ASSERT v_verify_row.shop->>'logo_path' = 'old/logo.png', 'Verify must preserve the issued logo';
    INSERT INTO public.business_receipts(shop_id, short_code, currency, net_total, vat_amount, gross_total, purchase_date)
      VALUES (v_shop, 'nologotest', 'GBP', 10, 0, 10, now());
    SELECT * INTO v_verify_row FROM public.verify_get_receipt(p_short_code := 'nologotest');
    ASSERT v_verify_row.found AND v_verify_row.shop->>'logo_path' IS NULL, 'No fallback to current branding';
    UPDATE public.shops SET logo_path = NULL WHERE id = v_shop;
  END;

  -- 8d. Verify Stage 5.7: explicit p_confirm=false clears confirmed_at & update_shop_settings_atomic rolls back both on error
  DECLARE
    v_lp jsonb;
  BEGIN
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated', 'email', 'owner-bi@test.local')::text, true);

    v_lp := public.update_shop_legal_profile(v_shop, '{}'::jsonb, true);
    ASSERT (v_lp->>'confirmed_at') IS NOT NULL, 'Expected legal profile to be confirmed';
    ASSERT (public.resolve_shop_receipt_profile(v_shop, v_loc_lee)->'seller_snapshot'->'legal'->>'name') = 'iFix Repairs Ltd',
      'Confirmed legal profile MUST be included in seller_snapshot.legal';

    -- Explicitly unconfirm without changing any fields -> seller_snapshot.legal MUST become NULL
    v_lp := public.update_shop_legal_profile(v_shop, '{}'::jsonb, false);
    ASSERT (v_lp->>'confirmed_at') IS NULL, 'p_confirm=false must explicitly clear confirmed_at';
    ASSERT (public.resolve_shop_receipt_profile(v_shop, v_loc_lee)->'seller_snapshot'->'legal') IS NULL
        OR jsonb_typeof(public.resolve_shop_receipt_profile(v_shop, v_loc_lee)->'seller_snapshot'->'legal') = 'null',
      'Unconfirmed legal profile MUST NOT be included in seller_snapshot.legal';
    ASSERT (public.resolve_shop_receipt_profile(v_shop, v_loc_lee)->>'legal_confirmed')::boolean IS FALSE;
  END;

  -- Atomic settings rollback: valid business_patch + invalid legal_patch must roll back business_patch too
  v_err := NULL;
  BEGIN
    PERFORM public.update_shop_settings_atomic(
      v_shop,
      jsonb_build_object('shop_name', 'Should Rollback'),
      jsonb_build_object('email_mode', 'custom', 'contact_email', 'not-an-email'),
      NULL
    );
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  ASSERT v_err IS NOT NULL AND v_err LIKE '%INVALID_CONTACT_EMAIL%',
    'Expected INVALID_CONTACT_EMAIL from update_shop_settings_atomic, got: ' || COALESCE(v_err, '<no error>');
  ASSERT EXISTS (SELECT 1 FROM public.shops WHERE id = v_shop AND shop_name = 'iFix'),
    'update_shop_settings_atomic must roll back business_patch when legal_patch fails';

  -- Re-confirm and test create_shop_atomic (service_role) + placeholder ISO rejection
  RESET ROLE;
  v_err := NULL;
  BEGIN
    PERFORM public.create_shop_atomic(
      v_owner,
      jsonb_build_object('shop_name', 'Bad ISO', 'address', '1 St', 'country', 'ZZ', 'currency', 'GBP', 'public_key', 'pk', 'private_key', 'sk'),
      NULL
    );
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  ASSERT v_err IS NOT NULL AND v_err LIKE '%INVALID_COUNTRY%',
    'create_shop_atomic must reject placeholder ISO country ZZ';

  DECLARE
    v_atomic_created jsonb;
  BEGIN
    v_atomic_created := public.create_shop_atomic(
      v_cashier,
      jsonb_build_object('shop_name', 'Atomic Shop', 'address', '9 High St', 'country', 'GB', 'currency', 'GBP', 'public_key', 'pk2', 'private_key', 'sk2'),
      jsonb_build_object('legal_name', 'Atomic Shop Ltd', 'registered_address', '9 High St')
    );
    ASSERT (v_atomic_created->'shop'->>'id') IS NOT NULL
      AND (v_atomic_created->'default_location'->>'id') IS NOT NULL;
    ASSERT EXISTS (
      SELECT 1 FROM public.shop_legal_profiles
      WHERE shop_id = (v_atomic_created->'shop'->>'id')::uuid AND legal_name = 'Atomic Shop Ltd'
    );

    -- Verify update_shop_business_profile also rejects placeholder ISO codes (ZZ / ZZZ) before first receipt
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claim.sub', v_cashier::text, true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_cashier, 'role', 'authenticated', 'email', 'cashier-bi@test.local')::text, true);

    v_err := NULL;
    BEGIN
      PERFORM public.update_shop_business_profile((v_atomic_created->'shop'->>'id')::uuid, jsonb_build_object('country', 'ZZ'));
    EXCEPTION WHEN OTHERS THEN
      v_err := SQLERRM;
    END;
    ASSERT v_err IS NOT NULL AND v_err LIKE '%INVALID_COUNTRY%',
      'update_shop_business_profile must reject placeholder country ZZ';

    v_err := NULL;
    BEGIN
      PERFORM public.update_shop_business_profile((v_atomic_created->'shop'->>'id')::uuid, jsonb_build_object('currency', 'ZZZ'));
    EXCEPTION WHEN OTHERS THEN
      v_err := SQLERRM;
    END;
    ASSERT v_err IS NOT NULL AND v_err LIKE '%INVALID_CURRENCY%',
      'update_shop_business_profile must reject placeholder currency ZZZ';
  END;

  -- 9. Verify single canonical overloads for all Business Identity RPCs (including atomic RPCs)
  RESET ROLE;
  SELECT count(*) INTO v_cnt
  FROM pg_proc
  WHERE pronamespace = 'public'::regnamespace
    AND proname IN (
      'resolve_shop_receipt_profile',
      'get_shop_legal_profile',
      'update_shop_business_profile',
      'update_shop_legal_profile',
      'update_shop_settings_atomic',
      'create_shop_atomic',
      'create_shop_location',
      'update_shop_location',
      'patch_shop_location',
      'get_shop_team_and_locations',
      'get_my_business_context'
    );
  ASSERT v_cnt = 11, 'Expected exactly 11 canonical Business Identity RPCs (1 overload each), got: ' || v_cnt;

  -- 10. GDPR deletion of owner with receipts scrubs private legal contacts, branch PII, and shops.website
  PERFORM public.gdpr_prepare_account_deletion(v_owner);
  ASSERT EXISTS (
    SELECT 1 FROM public.shop_legal_profiles
    WHERE shop_id = v_shop
      AND contact_phone IS NULL
      AND contact_email IS NULL
      AND phone_mode = 'inherit'
      AND email_mode = 'inherit'
      AND legal_name = 'iFix Repairs Ltd'
  ), 'GDPR anonymization must scrub private legal contacts & reset modes while preserving legal_name';
  ASSERT EXISTS (
    SELECT 1 FROM public.shops WHERE id = v_shop AND website IS NULL AND contact_phone IS NULL AND contact_email IS NULL
  ), 'GDPR anonymization must scrub shops.website and contacts';
  ASSERT NOT EXISTS (
    SELECT 1 FROM public.shop_locations
    WHERE shop_id = v_shop AND (contact_phone IS NOT NULL OR contact_email IS NOT NULL)
  ), 'GDPR anonymization must scrub shop_locations PII';
END $$;

ROLLBACK;
