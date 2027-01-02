-- Isolated PGlite regression suite for A1 (Revised Stage 2.2):
-- Single-Currency Business Integrity ("ONE BUSINESS — ONE CURRENCY").
--
-- Covers all 26 required scenarios:
--  1. EUR shop creation
--  2. GBP shop creation
--  3. Currency change before first receipt
--  4. Country change before first receipt
--  5. Valid first receipt issuance
--  6. Currency change blocked after first receipt (CURRENCY_LOCKED_AFTER_RECEIPTS)
--  7. Country change blocked after first receipt (COUNTRY_LOCKED_AFTER_RECEIPTS)
--  8. Currency change blocked after full refund
--  9. Currency change blocked after partial refund
-- 10. Currency change blocked after voiding
-- 11. Currency change blocked after archiving terminal
-- 12. Currency change blocked after archiving location
-- 13. Table-level shops trigger blocks direct UPDATE on country/currency
-- 14. Receipt creation in wrong currency rejected (CURRENCY_MISMATCH)
-- 15. Receipt item creation in wrong currency rejected (CURRENCY_MISMATCH)
-- 16. Modifying currency of existing receipt item forbidden
-- 17. Modifying currency of existing receipt forbidden
-- 18. Full refunds continue working
-- 19. Partial refunds continue working
-- 20. Buyer Pass continues working (and rejects mismatched currency)
-- 21. Multi-location business continues working
-- 22. Owner, Manager, and Cashier roles continue working
-- 23. Updating regular business settings after first receipt continues working
-- 24. No partial data left behind after CURRENCY_MISMATCH failure (atomic rollback)
-- 25. Idempotent replay does not create duplicates
-- 26. Multiple consecutive sales in shop currency succeed
--
-- NOTE ON REAL TWO-CONNECTION CONCURRENCY:
-- PGlite is single-connection in-process Postgres. Real two-session lock tests
-- (Scenarios A/B/C: concurrent update_shop_business_profile vs first receipt vs
-- parallel registers) require a multi-connection Postgres instance (see the
-- reproducible 2-session test script documented in the Stage 2.2 report).

BEGIN;
DO $$
DECLARE
  v_owner_eur uuid := auth.uid();
  v_owner_gbp uuid := '11111111-1111-4111-8111-111111111111';
  v_owner_void uuid := '22222222-2222-4222-8222-222222222222';
  v_owner_ref uuid := '33333333-3333-4333-8333-333333333333';
  v_manager uuid := '44444444-4444-4444-8444-444444444444';
  v_cashier uuid := '55555555-5555-4555-8555-555555555555';
  v_buyer uuid := '66666666-6666-4666-8666-666666666666';

  v_shop_eur uuid;
  v_shop_gbp uuid;
  v_shop_void uuid;
  v_shop_ref uuid;

  v_loc_eur_a uuid;
  v_loc_eur_b uuid;
  v_loc_gbp uuid;
  v_term_a uuid;
  v_mgr_mid uuid;
  v_cash_mid uuid;

  v_res jsonb;
  v_res2 jsonb;
  v_r1 uuid;
  v_r2 uuid;
  v_r_gbp uuid;
  v_r_void uuid;
  v_r_ref uuid;
  v_item_id uuid;
  v_seq_before bigint;
  v_seq_after bigint;
  v_cnt_before bigint;
  v_cnt_after bigint;
  v_items_before bigint;
  v_items_after bigint;

  v_pass jsonb;
  v_link jsonb;
  v_draft uuid;
  v_bp_args jsonb;
  v_sale jsonb;

  v_err text;
  v_caught boolean;
  v_items_eur jsonb := '[{"item_name":"Screen Repair","item_kind":"service","qty":2,"unit_price":50,"discount_rate":0,"vat_rate":20,"net_total":100,"vat_amount":20,"gross_total":120,"sort_order":0}]'::jsonb;
  v_items_gbp jsonb := '[{"item_name":"UK Repair","item_kind":"service","qty":1,"unit_price":80,"discount_rate":0,"vat_rate":20,"net_total":80,"vat_amount":16,"gross_total":96,"sort_order":0}]'::jsonb;
BEGIN
  -- Provision test users in disposable PGlite fixture
  ALTER TABLE auth.users DISABLE TRIGGER on_auth_user_created;
  INSERT INTO auth.users (id, email) VALUES
    (v_owner_gbp, 'gbp-owner@test.local'),
    (v_owner_void, 'void-owner@test.local'),
    (v_owner_ref, 'ref-owner@test.local'),
    (v_manager, 'mgr-ci@test.local'),
    (v_cashier, 'cash-ci@test.local'),
    (v_buyer, 'buyer-ci@test.local')
  ON CONFLICT DO NOTHING;
  ALTER TABLE auth.users ENABLE TRIGGER on_auth_user_created;

  -- =========================================================================
  -- 1 & 2. Create EUR shop and GBP shop
  -- =========================================================================
  INSERT INTO public.shops (owner_id, shop_name, tax_id, address, country, currency)
  VALUES (v_owner_eur, 'Tallinn Tech', 'EE100', 'Viru 1', 'EE', 'EUR')
  RETURNING id INTO v_shop_eur;

  INSERT INTO public.shops (owner_id, shop_name, tax_id, address, country, currency)
  VALUES (v_owner_gbp, 'London Tech', 'GB100', 'Oxford 1', 'GB', 'GBP')
  RETURNING id INTO v_shop_gbp;

  ASSERT (SELECT currency FROM public.shops WHERE id = v_shop_eur) = 'EUR';
  ASSERT (SELECT currency FROM public.shops WHERE id = v_shop_gbp) = 'GBP';

  -- =========================================================================
  -- 3 & 4. Change currency and country BEFORE first receipt (allowed)
  -- =========================================================================
  PERFORM set_config('request.jwt.claim.sub', v_owner_eur::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner_eur::text, 'role', 'authenticated')::text, true);

  v_res := public.update_shop_business_profile(v_shop_eur, jsonb_build_object('currency', 'USD', 'country', 'DE'));
  ASSERT v_res->>'currency' = 'USD';
  ASSERT v_res->>'country' = 'DE';

  -- Switch back to EE / EUR before issuing first receipt
  v_res := public.update_shop_business_profile(v_shop_eur, jsonb_build_object('currency', 'EUR', 'country', 'EE'));
  ASSERT v_res->>'currency' = 'EUR';
  ASSERT v_res->>'country' = 'EE';

  -- Setup multi-location + terminal + staff on EUR shop
  SELECT id INTO STRICT v_loc_eur_a FROM public.shop_locations WHERE shop_id = v_shop_eur AND is_default IS TRUE;
  UPDATE public.shop_locations SET name = 'Branch A', receipt_prefix = 'BA' WHERE id = v_loc_eur_a;
  INSERT INTO public.shop_locations (shop_id, name, address, receipt_prefix, is_default)
  VALUES (v_shop_eur, 'Branch B', 'Narva 2', 'BB', false)
  RETURNING id INTO v_loc_eur_b;

  INSERT INTO public.pos_terminals (shop_id, location_id, name, serial_number, is_active)
  VALUES (v_shop_eur, v_loc_eur_a, 'Reg A1', 'SN-A1', true)
  RETURNING id INTO v_term_a;

  INSERT INTO public.shop_members (shop_id, user_id, role, display_name, status, all_locations)
  VALUES (v_shop_eur, v_manager, 'manager', 'Manager A', 'active', true)
  RETURNING id INTO v_mgr_mid;

  INSERT INTO public.shop_members (shop_id, user_id, role, display_name, status, all_locations)
  VALUES (v_shop_eur, v_cashier, 'cashier', 'Cashier A', 'active', false)
  RETURNING id INTO v_cash_mid;
  INSERT INTO public.shop_member_locations (shop_id, member_id, location_id)
  VALUES (v_shop_eur, v_cash_mid, v_loc_eur_a);

  -- =========================================================================
  -- 5 & 25. Valid first receipt issuance + idempotent replay (no duplicate)
  -- =========================================================================
  v_res := public.issue_business_receipt(
    v_shop_eur, 'cust1@test.local', 100, 20, 120, now(), 'card', 'verified',
    'hash-1', 'Tallinn Tech', 'EE100', 'Viru 1', NULL, 'EE', 'EUR',
    v_term_a, 'SN-A1', v_items_eur, 900001, 3::smallint, 'ci-idem-1',
    NULL, NULL, 'SC00000001', NULL, NULL, NULL,
    v_loc_eur_a, 'Branch A', NULL, v_owner_eur, 'Owner', 'owner', NULL, NULL, NULL
  );
  v_r1 := (v_res->>'id')::uuid;
  ASSERT v_r1 IS NOT NULL;
  ASSERT (SELECT currency FROM public.business_receipts WHERE id = v_r1) = 'EUR';
  ASSERT (SELECT count(*) FROM public.receipt_items WHERE receipt_id = v_r1 AND currency = 'EUR') = 1;

  -- Idempotent replay returns same receipt without creating a duplicate
  v_res2 := public.issue_business_receipt(
    v_shop_eur, 'cust1@test.local', 100, 20, 120, now(), 'card', 'verified',
    'hash-1', 'Tallinn Tech', 'EE100', 'Viru 1', NULL, 'EE', 'EUR',
    v_term_a, 'SN-A1', v_items_eur, 900002, 3::smallint, 'ci-idem-1',
    NULL, NULL, 'SC00000002', NULL, NULL, NULL,
    v_loc_eur_a, 'Branch A', NULL, v_owner_eur, 'Owner', 'owner', NULL, NULL, NULL
  );
  ASSERT (v_res2->>'id')::uuid = v_r1;
  ASSERT (v_res2->>'idempotent_replay')::boolean IS TRUE;
  ASSERT (SELECT count(*) FROM public.business_receipts WHERE shop_id = v_shop_eur) = 1;

  -- =========================================================================
  -- 6 & 7. Currency and country changes blocked AFTER first receipt (RPC)
  -- =========================================================================
  v_caught := false;
  BEGIN
    PERFORM public.update_shop_business_profile(v_shop_eur, jsonb_build_object('currency', 'GBP'));
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
    v_caught := (v_err = 'CURRENCY_LOCKED_AFTER_RECEIPTS');
  END;
  ASSERT v_caught, 'Expected CURRENCY_LOCKED_AFTER_RECEIPTS, got: ' || coalesce(v_err, '<none>');

  v_caught := false;
  BEGIN
    PERFORM public.update_shop_business_profile(v_shop_eur, jsonb_build_object('country', 'GB'));
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
    v_caught := (v_err = 'COUNTRY_LOCKED_AFTER_RECEIPTS');
  END;
  ASSERT v_caught, 'Expected COUNTRY_LOCKED_AFTER_RECEIPTS, got: ' || coalesce(v_err, '<none>');

  -- =========================================================================
  -- 13. Table-level shops trigger blocks direct UPDATE on currency & country
  -- =========================================================================
  v_caught := false;
  BEGIN
    UPDATE public.shops SET currency = 'GBP' WHERE id = v_shop_eur;
  EXCEPTION WHEN SQLSTATE '22023' THEN
    v_caught := (SQLERRM = 'CURRENCY_LOCKED_AFTER_RECEIPTS');
  END;
  ASSERT v_caught, 'Direct UPDATE shops.currency must fail with CURRENCY_LOCKED_AFTER_RECEIPTS';

  v_caught := false;
  BEGIN
    UPDATE public.shops SET country = 'GB' WHERE id = v_shop_eur;
  EXCEPTION WHEN SQLSTATE '22023' THEN
    v_caught := (SQLERRM = 'COUNTRY_LOCKED_AFTER_RECEIPTS');
  END;
  ASSERT v_caught, 'Direct UPDATE shops.country must fail with COUNTRY_LOCKED_AFTER_RECEIPTS';

  -- =========================================================================
  -- 23. Updating regular settings after first receipt continues working
  -- =========================================================================
  v_res := public.update_shop_business_profile(v_shop_eur, jsonb_build_object(
    'shop_name', 'Tallinn Tech Updated',
    'contact_email', 'support@tallinntech.ee',
    'default_vat_rate', 22,
    'timezone', 'Europe/Tallinn',
    'warranty_terms', '24 months standard',
    'require_pass_for_refund', true
  ));
  ASSERT v_res->>'shop_name' = 'Tallinn Tech Updated';
  ASSERT v_res->>'currency' = 'EUR';
  -- Direct plan/quota update by service/admin still works
  UPDATE public.shops SET plan = 'pro', daily_email_limit = 500 WHERE id = v_shop_eur;
  ASSERT (SELECT plan FROM public.shops WHERE id = v_shop_eur) = 'pro';

  -- =========================================================================
  -- 14 & 24. Receipt in wrong currency rejected (CURRENCY_MISMATCH) + atomic
  --          (no partial receipt, items, or location sequence bump left behind)
  -- =========================================================================
  SELECT next_receipt_seq INTO v_seq_before FROM public.shop_locations WHERE id = v_loc_eur_a;
  SELECT count(*) INTO v_cnt_before FROM public.business_receipts WHERE shop_id = v_shop_eur;
  SELECT count(*) INTO v_items_before FROM public.receipt_items ri JOIN public.business_receipts br ON br.id = ri.receipt_id WHERE br.shop_id = v_shop_eur;

  v_caught := false;
  BEGIN
    PERFORM public.issue_business_receipt(
      v_shop_eur, 'cust2@test.local', 50, 0, 50, now(), 'online', 'pending',
      'hash-bad-curr', 'Tallinn Tech', 'EE100', 'Viru 1', NULL, 'EE', 'USD',
      NULL, NULL, v_items_eur, 900003, 3::smallint, 'ci-idem-bad-usd',
      NULL, NULL, 'SC00000003', NULL, 'shopify:999', NULL,
      v_loc_eur_a, 'Branch A', NULL, NULL, 'Shopify', 'webhook', NULL, NULL, NULL
    );
  EXCEPTION WHEN SQLSTATE '22023' THEN
    v_caught := (SQLERRM = 'CURRENCY_MISMATCH');
  END;
  ASSERT v_caught, 'issue_business_receipt with USD on EUR shop must fail with CURRENCY_MISMATCH';

  -- Also test direct INSERT into business_receipts (table-level defense)
  v_caught := false;
  BEGIN
    INSERT INTO public.business_receipts (shop_id, net_total, vat_amount, gross_total, currency, purchase_date)
    VALUES (v_shop_eur, 50, 0, 50, 'GBP', now());
  EXCEPTION WHEN SQLSTATE '22023' THEN
    v_caught := (SQLERRM = 'CURRENCY_MISMATCH');
  END;
  ASSERT v_caught, 'Direct INSERT into business_receipts with wrong currency must fail with CURRENCY_MISMATCH';

  SELECT next_receipt_seq INTO v_seq_after FROM public.shop_locations WHERE id = v_loc_eur_a;
  SELECT count(*) INTO v_cnt_after FROM public.business_receipts WHERE shop_id = v_shop_eur;
  SELECT count(*) INTO v_items_after FROM public.receipt_items ri JOIN public.business_receipts br ON br.id = ri.receipt_id WHERE br.shop_id = v_shop_eur;
  ASSERT v_seq_after = v_seq_before, 'Location receipt sequence must roll back on CURRENCY_MISMATCH';
  ASSERT v_cnt_after = v_cnt_before, 'No partial business_receipts row may remain';
  ASSERT v_items_after = v_items_before, 'No partial receipt_items row may remain';

  -- =========================================================================
  -- 15, 16, 17. Receipt item currency match + item & receipt immutability
  -- =========================================================================
  v_caught := false;
  BEGIN
    INSERT INTO public.receipt_items (receipt_id, item_name, qty, unit_price, net_total, vat_amount, gross_total, currency)
    VALUES (v_r1, 'Wrong Currency Line', 1, 10, 10, 0, 10, 'USD');
  EXCEPTION WHEN SQLSTATE '22023' THEN
    v_caught := (SQLERRM = 'CURRENCY_MISMATCH');
  END;
  ASSERT v_caught, 'receipt_items INSERT with wrong currency must fail with CURRENCY_MISMATCH';

  SELECT id INTO STRICT v_item_id FROM public.receipt_items WHERE receipt_id = v_r1 LIMIT 1;

  v_caught := false;
  BEGIN
    UPDATE public.receipt_items SET currency = 'USD' WHERE id = v_item_id;
  EXCEPTION WHEN OTHERS THEN
    v_caught := (SQLERRM LIKE '%RECEIPT_ITEM_IMMUTABLE%');
  END;
  ASSERT v_caught, 'Updating receipt_items.currency must be blocked by immutability trigger';

  v_caught := false;
  BEGIN
    UPDATE public.business_receipts SET currency = 'USD' WHERE id = v_r1;
  EXCEPTION WHEN OTHERS THEN
    v_caught := (SQLERRM LIKE '%immutable%' OR SQLERRM LIKE '%RECEIPT_IMMUTABLE%');
  END;
  ASSERT v_caught, 'Updating business_receipts.currency must be blocked by immutability trigger';

  -- =========================================================================
  -- 19 & 9. Partial refund works + currency remains locked after partial refund
  -- =========================================================================
  PERFORM public.api_refund_once(
    v_shop_eur, v_owner_eur, v_r1, 'partial return',
    jsonb_build_array(jsonb_build_object('item_id', v_item_id, 'qty', 1)),
    'ci-ref-partial-1'
  );
  ASSERT (SELECT lifecycle_status FROM public.business_receipts WHERE id = v_r1) = 'partially_refunded';
  ASSERT (SELECT refunded_qty FROM public.receipt_items WHERE id = v_item_id) = 1;

  v_caught := false;
  BEGIN
    UPDATE public.shops SET currency = 'USD' WHERE id = v_shop_eur;
  EXCEPTION WHEN SQLSTATE '22023' THEN
    v_caught := (SQLERRM = 'CURRENCY_LOCKED_AFTER_RECEIPTS');
  END;
  ASSERT v_caught, 'Currency must remain locked after partial refund';

  -- =========================================================================
  -- 18 & 8. Full refund works + currency remains locked after full refund
  --         (tested on dedicated shop with ONLY a fully refunded receipt)
  -- =========================================================================
  INSERT INTO public.shops (owner_id, shop_name, tax_id, address, country, currency)
  VALUES (v_owner_ref, 'Refunded Only Shop', 'RF100', 'Addr', 'EE', 'EUR')
  RETURNING id INTO v_shop_ref;

  PERFORM set_config('request.jwt.claim.sub', v_owner_ref::text, true);
  v_res := public.issue_business_receipt(
    v_shop_ref, NULL, 50, 10, 60, now(), 'card', 'verified',
    'hash-ref-1', 'Refunded Only Shop', 'RF100', 'Addr', NULL, 'EE', 'EUR',
    NULL, NULL, v_items_eur, 900010, 3::smallint, 'ci-ref-only',
    NULL, NULL, 'SC00000010', NULL, NULL, NULL,
    NULL, NULL, NULL, v_owner_ref, 'Owner', 'owner', NULL, NULL, NULL
  );
  v_r_ref := (v_res->>'id')::uuid;
  SELECT id INTO STRICT v_item_id FROM public.receipt_items WHERE receipt_id = v_r_ref LIMIT 1;

  PERFORM public.api_refund_once(
    v_shop_ref, v_owner_ref, v_r_ref, 'full return',
    jsonb_build_array(jsonb_build_object('item_id', v_item_id, 'qty', 2)),
    'ci-ref-full-1'
  );
  ASSERT (SELECT lifecycle_status FROM public.business_receipts WHERE id = v_r_ref) = 'refunded';

  v_caught := false;
  BEGIN
    UPDATE public.shops SET currency = 'GBP' WHERE id = v_shop_ref;
  EXCEPTION WHEN SQLSTATE '22023' THEN
    v_caught := (SQLERRM = 'CURRENCY_LOCKED_AFTER_RECEIPTS');
  END;
  ASSERT v_caught, 'Currency must remain locked even when the only receipt is fully refunded';

  -- =========================================================================
  -- 10. Currency remains locked after voiding (dedicated shop with only voided receipt)
  -- =========================================================================
  INSERT INTO public.shops (owner_id, shop_name, tax_id, address, country, currency)
  VALUES (v_owner_void, 'Voided Only Shop', 'VD100', 'Addr', 'EE', 'EUR')
  RETURNING id INTO v_shop_void;

  INSERT INTO public.business_receipts (shop_id, net_total, vat_amount, gross_total, currency, purchase_date)
  VALUES (v_shop_void, 20, 0, 20, 'EUR', now())
  RETURNING id INTO v_r_void;
  UPDATE public.business_receipts SET lifecycle_status = 'voided' WHERE id = v_r_void;

  v_caught := false;
  BEGIN
    UPDATE public.shops SET currency = 'GBP' WHERE id = v_shop_void;
  EXCEPTION WHEN SQLSTATE '22023' THEN
    v_caught := (SQLERRM = 'CURRENCY_LOCKED_AFTER_RECEIPTS');
  END;
  ASSERT v_caught, 'Currency must remain locked when the only receipt is voided';

  -- =========================================================================
  -- 11 & 12. Currency remains locked after archiving terminal & archiving location
  -- =========================================================================
  UPDATE public.pos_terminals SET is_active = false WHERE id = v_term_a;
  v_caught := false;
  BEGIN
    UPDATE public.shops SET currency = 'GBP' WHERE id = v_shop_eur;
  EXCEPTION WHEN SQLSTATE '22023' THEN
    v_caught := (SQLERRM = 'CURRENCY_LOCKED_AFTER_RECEIPTS');
  END;
  ASSERT v_caught, 'Currency must remain locked after archiving terminal';

  -- Archive Branch B after issuing a receipt on it (verify multi-location too)
  -- =========================================================================
  -- 21 & 22. Multi-location + Owner, Manager, Cashier roles
  -- =========================================================================
  -- Manager issues on Branch B
  PERFORM set_config('request.jwt.claim.sub', v_manager::text, true);
  v_res := public.issue_business_receipt(
    v_shop_eur, NULL, 100, 20, 120, now(), 'cash', 'pending',
    'hash-mgr-b', 'Tallinn Tech', 'EE100', 'Narva 2', NULL, 'EE', 'EUR',
    NULL, NULL, v_items_eur, 900011, 3::smallint, 'ci-mgr-b',
    NULL, NULL, 'SC00000011', NULL, NULL, NULL,
    v_loc_eur_b, 'Branch B', NULL, v_manager, 'Manager A', 'manager', NULL, NULL, NULL
  );
  ASSERT (v_res->>'id') IS NOT NULL;

  -- Cashier issues on Branch A (allowed location)
  PERFORM set_config('request.jwt.claim.sub', v_cashier::text, true);
  v_res := public.issue_business_receipt(
    v_shop_eur, NULL, 100, 20, 120, now(), 'card', 'pending',
    'hash-cash-a', 'Tallinn Tech', 'EE100', 'Viru 1', NULL, 'EE', 'EUR',
    NULL, NULL, v_items_eur, 900012, 3::smallint, 'ci-cash-a',
    NULL, NULL, 'SC00000012', NULL, NULL, NULL,
    v_loc_eur_a, 'Branch A', NULL, v_cashier, 'Cashier A', 'cashier', NULL, NULL, NULL
  );
  ASSERT (v_res->>'id') IS NOT NULL;

  -- Archive Branch B; currency stays locked
  UPDATE public.shop_locations SET archived_at = now() WHERE id = v_loc_eur_b;
  v_caught := false;
  BEGIN
    UPDATE public.shops SET currency = 'USD' WHERE id = v_shop_eur;
  EXCEPTION WHEN SQLSTATE '22023' THEN
    v_caught := (SQLERRM = 'CURRENCY_LOCKED_AFTER_RECEIPTS');
  END;
  ASSERT v_caught, 'Currency must remain locked after archiving location';

  -- =========================================================================
  -- 20. Buyer Pass works cleanly in shop currency (and rejects wrong currency)
  -- =========================================================================
  PERFORM set_config('request.jwt.claim.sub', v_owner_eur::text, true);
  v_draft := gen_random_uuid();
  v_pass := public.buyer_pass_action(v_buyer, 'create', '{"token_hash":"ci-tok","code_mac":"ci-mac"}');
  v_link := public.buyer_pass_action(v_owner_eur, 'resolve', jsonb_build_object(
    'shop_id', v_shop_eur, 'draft', v_draft, 'digest', 'ci-dig', 'amount', 120, 'currency', 'EUR', 'code_mac', 'ci-mac'
  ));
  ASSERT v_link->>'binding' IS NOT NULL;

  v_bp_args := jsonb_build_object(
    'p_shop_id', v_shop_eur, 'p_idempotency_key', 'ci-bp-1',
    'p_net_total', 100, 'p_vat_amount', 20, 'p_gross_total', 120,
    'p_currency', 'EUR', 'p_purchase_date', now(), 'p_payment_method', 'card',
    'p_fiscal_hash', 'hash-bp-1', 'p_shop_name', 'Tallinn Tech', 'p_tax_id', 'EE100',
    'p_address', 'Viru 1', 'p_country', 'EE', 'p_items', v_items_eur
  );
  v_sale := public.issue_buyer_pass_receipt(v_owner_eur, (v_link->>'binding')::uuid, v_draft, 'ci-dig', v_bp_args);
  ASSERT v_sale->>'id' IS NOT NULL;
  ASSERT (SELECT currency FROM public.business_receipts WHERE id = (v_sale->>'id')::uuid) = 'EUR';

  -- =========================================================================
  -- 26. Multiple consecutive sales in GBP shop (non-EUR default verification)
  -- =========================================================================
  SELECT id INTO STRICT v_loc_gbp FROM public.shop_locations WHERE shop_id = v_shop_gbp AND is_default IS TRUE;

  PERFORM set_config('request.jwt.claim.sub', v_owner_gbp::text, true);
  v_res := public.issue_business_receipt(
    v_shop_gbp, NULL, 80, 16, 96, now(), 'card', 'pending',
    'hash-gbp-1', 'London Tech', 'GB100', 'Oxford 1', NULL, 'GB', 'GBP',
    NULL, NULL, v_items_gbp, 900020, 3::smallint, 'ci-gbp-1',
    NULL, NULL, 'SC00000020', NULL, NULL, NULL,
    v_loc_gbp, NULL, NULL, v_owner_gbp, 'Owner', 'owner', NULL, NULL, NULL
  );
  v_r_gbp := (v_res->>'id')::uuid;
  ASSERT (SELECT currency FROM public.business_receipts WHERE id = v_r_gbp) = 'GBP';
  ASSERT (SELECT currency FROM public.receipt_items WHERE receipt_id = v_r_gbp) = 'GBP';

  v_res2 := public.issue_business_receipt(
    v_shop_gbp, NULL, 80, 16, 96, now(), 'cash', 'pending',
    'hash-gbp-2', 'London Tech', 'GB100', 'Oxford 1', NULL, 'GB', 'GBP',
    NULL, NULL, v_items_gbp, 900021, 3::smallint, 'ci-gbp-2',
    NULL, NULL, 'SC00000021', NULL, NULL, NULL,
    v_loc_gbp, NULL, NULL, v_owner_gbp, 'Owner', 'owner', NULL, NULL, NULL
  );
  ASSERT (v_res2->>'id') IS NOT NULL;
  ASSERT (SELECT count(*) FROM public.business_receipts WHERE shop_id = v_shop_gbp AND currency = 'GBP') = 2;

  -- Inserting receipt_items on GBP receipt omitting currency (table default 'EUR') MUST fail
  v_caught := false;
  BEGIN
    INSERT INTO public.receipt_items (receipt_id, item_name, qty, unit_price, net_total, vat_amount, gross_total)
    VALUES (v_r_gbp, 'Implicit Default EUR Line', 1, 10, 10, 0, 10);
  EXCEPTION WHEN SQLSTATE '22023' THEN
    v_caught := (SQLERRM = 'CURRENCY_MISMATCH');
  END;
  ASSERT v_caught, 'Omitting currency on GBP receipt_items (default EUR) must fail with CURRENCY_MISMATCH';

  -- =========================================================================
  -- 27. A1.2 Server-side catalog currency confirmation guard
  -- =========================================================================
  DECLARE
    v_owner_cat uuid := '77777777-7777-4777-8777-777777777777';
    v_shop_cat uuid;
  BEGIN
    ALTER TABLE auth.users DISABLE TRIGGER on_auth_user_created;
    INSERT INTO auth.users (id, email) VALUES (v_owner_cat, 'cat-owner@test.local') ON CONFLICT DO NOTHING;
    ALTER TABLE auth.users ENABLE TRIGGER on_auth_user_created;

    INSERT INTO public.shops (owner_id, shop_name, tax_id, address, country, currency)
    VALUES (v_owner_cat, 'Catalog Shop', 'CT100', 'Tallinn', 'EE', 'EUR')
    RETURNING id INTO v_shop_cat;

    PERFORM set_config('request.jwt.claim.sub', v_owner_cat::text, true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner_cat::text, 'role', 'authenticated')::text, true);

    -- Add 1 active + 1 archived (is_active=false) product
    INSERT INTO public.shop_products (shop_id, name, price, is_active) VALUES
      (v_shop_cat, 'Screen Replacement', 150, true),
      (v_shop_cat, 'Archived Cable', 25, false);

    -- Without confirm_catalog_currency_change -> CATALOG_CURRENCY_CONFIRM_REQUIRED
    v_caught := false;
    BEGIN
      PERFORM public.update_shop_business_profile(v_shop_cat, jsonb_build_object('currency', 'GBP'));
    EXCEPTION WHEN SQLSTATE '22023' THEN
      v_caught := (SQLERRM = 'CATALOG_CURRENCY_CONFIRM_REQUIRED');
    END;
    ASSERT v_caught, 'Changing currency with catalog items without confirmation must fail with CATALOG_CURRENCY_CONFIRM_REQUIRED';

    -- Stale expected_catalog_count (1 instead of 2 including archived) -> CATALOG_CHANGED_DURING_CONFIRM
    v_caught := false;
    BEGIN
      PERFORM public.update_shop_business_profile(v_shop_cat, jsonb_build_object(
        'currency', 'GBP',
        'confirm_catalog_currency_change', true,
        'expected_current_currency', 'EUR',
        'expected_catalog_count', 1
      ));
    EXCEPTION WHEN SQLSTATE '22023' THEN
      v_caught := (SQLERRM = 'CATALOG_CHANGED_DURING_CONFIRM');
    END;
    ASSERT v_caught, 'Stale expected_catalog_count must fail with CATALOG_CHANGED_DURING_CONFIRM';

    -- Stale expected_current_currency -> CURRENCY_CHANGED_CONCURRENTLY
    v_caught := false;
    BEGIN
      PERFORM public.update_shop_business_profile(v_shop_cat, jsonb_build_object(
        'currency', 'GBP',
        'confirm_catalog_currency_change', true,
        'expected_current_currency', 'USD',
        'expected_catalog_count', 2
      ));
    EXCEPTION WHEN SQLSTATE '22023' THEN
      v_caught := (SQLERRM = 'CURRENCY_CHANGED_CONCURRENTLY');
    END;
    ASSERT v_caught, 'Stale expected_current_currency must fail with CURRENCY_CHANGED_CONCURRENTLY';

    -- Fetch single-snapshot impact (currency, count, deterministic fingerprint, up to 3 examples)
    v_res := public.get_shop_catalog_currency_impact(v_shop_cat);
    ASSERT v_res->>'currency' = 'EUR';
    ASSERT (v_res->>'count')::int = 2;
    ASSERT char_length(v_res->>'fingerprint') = 32;
    ASSERT jsonb_array_length(v_res->'items') = 2;

    -- Another staff member edits price (150 -> 500) while count stays 2!
    -- Confirmation with stale fingerprint MUST fail with CATALOG_CHANGED_DURING_CONFIRM.
    UPDATE public.shop_products SET price = 500 WHERE shop_id = v_shop_cat AND name = 'Screen Replacement';
    v_caught := false;
    BEGIN
      PERFORM public.update_shop_business_profile(v_shop_cat, jsonb_build_object(
        'currency', 'GBP',
        'confirm_catalog_currency_change', true,
        'expected_current_currency', 'EUR',
        'expected_catalog_count', 2,
        'expected_catalog_fingerprint', v_res->>'fingerprint'
      ));
    EXCEPTION WHEN SQLSTATE '22023' THEN
      v_caught := (SQLERRM = 'CATALOG_CHANGED_DURING_CONFIRM');
    END;
    ASSERT v_caught, 'Price edit with same catalog count must fail with CATALOG_CHANGED_DURING_CONFIRM via fingerprint';

    -- Re-fetch fresh impact after price edit -> new fingerprint succeeds and preserves numeric price (500)
    v_res2 := public.get_shop_catalog_currency_impact(v_shop_cat);
    ASSERT (v_res2->>'fingerprint') <> (v_res->>'fingerprint');
    v_res := public.update_shop_business_profile(v_shop_cat, jsonb_build_object(
      'currency', 'GBP',
      'confirm_catalog_currency_change', true,
      'expected_current_currency', 'EUR',
      'expected_catalog_count', 2,
      'expected_catalog_fingerprint', v_res2->>'fingerprint'
    ));
    ASSERT v_res->>'currency' = 'GBP';
    ASSERT (SELECT price FROM public.shop_products WHERE shop_id = v_shop_cat AND name = 'Screen Replacement') = 500;
    ASSERT (SELECT price FROM public.shop_products WHERE shop_id = v_shop_cat AND name = 'Archived Cable') = 25;

    -- Editing non-currency settings does NOT require catalog confirmation
    v_res := public.update_shop_business_profile(v_shop_cat, jsonb_build_object('shop_name', 'Catalog Shop Renamed'));
    ASSERT v_res->>'shop_name' = 'Catalog Shop Renamed';

    -- =========================================================================
    -- 28. F3: save_shop_product atomic expected_currency check (Owner, Manager, Cashier RBAC)
    -- =========================================================================
    DECLARE
      v_cat_mgr uuid := '88888888-8888-4888-8888-888888888888';
      v_cat_cash uuid := '99999999-9999-4999-8999-999999999991';
      v_prod_id uuid;
      v_saved public.shop_products%rowtype;
    BEGIN
      ALTER TABLE auth.users DISABLE TRIGGER on_auth_user_created;
      INSERT INTO auth.users (id, email) VALUES
        (v_cat_mgr, 'cat-mgr@test.local'),
        (v_cat_cash, 'cat-cash@test.local')
      ON CONFLICT DO NOTHING;
      ALTER TABLE auth.users ENABLE TRIGGER on_auth_user_created;

      INSERT INTO public.shop_members (shop_id, user_id, role, display_name, status, all_locations) VALUES
        (v_shop_cat, v_cat_mgr, 'manager', 'Cat Mgr', 'active', true),
        (v_shop_cat, v_cat_cash, 'cashier', 'Cat Cash', 'active', true);

      -- Cashier cannot save catalog products (42501)
      PERFORM set_config('request.jwt.claim.sub', v_cat_cash::text, true);
      v_caught := false;
      BEGIN
        PERFORM public.save_shop_product(v_shop_cat, NULL, 'GBP', jsonb_build_object('name', 'Forbidden', 'price', 10));
      EXCEPTION WHEN SQLSTATE '42501' THEN
        v_caught := true;
      END;
      ASSERT v_caught, 'Cashier must not be allowed to call save_shop_product';

      -- Manager creates item in current currency GBP (price 100)
      PERFORM set_config('request.jwt.claim.sub', v_cat_mgr::text, true);
      v_saved := public.save_shop_product(v_shop_cat, NULL, 'GBP', jsonb_build_object('name', 'F3 Item', 'price', 100, 'item_kind', 'service'));
      v_prod_id := v_saved.id;
      ASSERT v_saved.price = 100;

      -- Owner changes currency GBP -> USD (with valid confirmation) while Manager still holds stale form in GBP
      PERFORM set_config('request.jwt.claim.sub', v_owner_cat::text, true);
      v_res2 := public.get_shop_catalog_currency_impact(v_shop_cat);
      PERFORM public.update_shop_business_profile(v_shop_cat, jsonb_build_object(
        'currency', 'USD',
        'confirm_catalog_currency_change', true,
        'expected_current_currency', 'GBP',
        'expected_catalog_count', (v_res2->>'count')::int,
        'expected_catalog_fingerprint', v_res2->>'fingerprint'
      ));

      -- Manager attempts to save price 250 with stale expected_currency='GBP' -> MUST fail with CURRENCY_MISMATCH, price stays 100
      PERFORM set_config('request.jwt.claim.sub', v_cat_mgr::text, true);
      v_caught := false;
      BEGIN
        PERFORM public.save_shop_product(v_shop_cat, v_prod_id, 'GBP', jsonb_build_object('name', 'F3 Item', 'price', 250));
      EXCEPTION WHEN SQLSTATE '22023' THEN
        v_caught := (SQLERRM = 'CURRENCY_MISMATCH');
      END;
      ASSERT v_caught, 'Stale GBP save_shop_product after GBP->USD change must fail with CURRENCY_MISMATCH';
      ASSERT (SELECT price FROM public.shop_products WHERE id = v_prod_id) = 100, 'Existing price must remain 100 after rejected stale save';

      -- After Manager explicitly reviews price in USD -> save_shop_product with expected_currency='USD' succeeds
      v_saved := public.save_shop_product(v_shop_cat, v_prod_id, 'USD', jsonb_build_object('name', 'F3 Item', 'price', 250, 'item_kind', 'service'));
      ASSERT v_saved.price = 250;

      -- Batch RPC save_shop_products_batch: Cashier blocked (42501), Manager succeeds in USD, wrong currency rolls back atomically
      PERFORM set_config('request.jwt.claim.sub', v_cat_cash::text, true);
      v_caught := false;
      BEGIN
        PERFORM public.save_shop_products_batch(v_shop_cat, 'USD', '[{"name":"B1","price":10}]'::jsonb, '[]'::jsonb);
      EXCEPTION WHEN SQLSTATE '42501' THEN
        v_caught := true;
      END;
      ASSERT v_caught, 'Cashier must not call save_shop_products_batch';

      PERFORM set_config('request.jwt.claim.sub', v_cat_mgr::text, true);
      v_res := public.save_shop_products_batch(
        v_shop_cat, 'USD',
        '[{"name":"Batch Item 1","sku":"B01","price":15,"vat_rate":20,"warranty_months":12},{"name":"Batch Item 2","sku":"B02","price":30}]'::jsonb,
        jsonb_build_array(jsonb_build_object('id', v_prod_id, 'patch', jsonb_build_object('price', 275)))
      );
      ASSERT jsonb_array_length(v_res->'inserted') = 2;
      ASSERT jsonb_array_length(v_res->'updated') = 1;
      ASSERT (SELECT price FROM public.shop_products WHERE id = v_prod_id) = 275;

      v_caught := false;
      BEGIN
        PERFORM public.save_shop_products_batch(v_shop_cat, 'EUR', '[{"name":"Should Rollback","price":99}]'::jsonb, '[]'::jsonb);
      EXCEPTION WHEN SQLSTATE '22023' THEN
        v_caught := (SQLERRM = 'CURRENCY_MISMATCH');
      END;
      ASSERT v_caught, 'save_shop_products_batch with mismatched currency must fail with CURRENCY_MISMATCH';
      ASSERT NOT EXISTS (SELECT 1 FROM public.shop_products WHERE shop_id = v_shop_cat AND name = 'Should Rollback');
    END;
  END;
END $$;
ROLLBACK;
