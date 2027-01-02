-- Regression tests for F05: Privacy of Refund & Void Internal Reasons
-- Uses exclusively synthetic markers (F05_MARKER_*) and verifies:
--   - column-level SELECT lockdown on business_receipts.status_reason and receipt_events.reason
--   - verify_get_receipt returns NULL status_reason and omits event reasons
--   - buyer_receipt_page omits status_reason and receipt_events.reason while keeping amounts/dates/pass flags
--   - buyer notification triggers (trg_notify_receipt_event & trg_notify_business_receipt_bound) omit reason
--   - Owner / Manager / Cashier RBAC via get_shop_receipt_internal_reasons & search_shop_receipt_ids
--   - archived POS terminal & archived location refund privacy + RBAC
--   - legacy v2 and v4 receipts, full refund, multiple partial refunds, void, null-reason legacy receipt
--   - analytics (get_shop_analytics_at) and original DB reason preservation

BEGIN;
DO $$
DECLARE
  v_owner uuid := 'f0500000-0000-4000-8000-000000000001';
  v_manager uuid := 'f0500000-0000-4000-8000-000000000002';
  v_cashier uuid := 'f0500000-0000-4000-8000-000000000003';
  v_buyer uuid := 'f0500000-0000-4000-8000-000000000004';
  v_shop_id uuid;
  v_loc_a uuid;
  v_loc_b uuid;
  v_loc_arch uuid;
  v_term_arch uuid;
  v_r_full uuid;
  v_r_partial uuid;
  v_r_void uuid;
  v_r_arch_term uuid;
  v_r_arch_loc uuid;
  v_r_legacy_v2 uuid;
  v_r_null_reason uuid;
  v_r_loc_b uuid;
  v_r_pass uuid;
  v_item_p1 uuid;
  v_item_p2 uuid;
  v_verify record;
  v_buyer_page jsonb;
  v_staff_reasons jsonb;
  v_analytics jsonb;
  v_denied boolean;
  v_cnt bigint;
  v_notif_leak bigint;
  v_db_reason text;
BEGIN
  -- 1. Provision synthetic users in disposable PGlite fixture (rolled back at end)
  ALTER TABLE auth.users DISABLE TRIGGER on_auth_user_created;
  INSERT INTO auth.users (id, email) VALUES
    (v_owner, 'f05-owner@example.test'),
    (v_manager, 'f05-manager@example.test'),
    (v_cashier, 'f05-cashier@example.test'),
    (v_buyer, 'f05-buyer@example.test')
  ON CONFLICT (id) DO NOTHING;
  ALTER TABLE auth.users ENABLE TRIGGER on_auth_user_created;

  INSERT INTO public.profiles (id, email) VALUES
    (v_owner, 'f05-owner@example.test'),
    (v_manager, 'f05-manager@example.test'),
    (v_cashier, 'f05-cashier@example.test'),
    (v_buyer, 'f05-buyer@example.test')
  ON CONFLICT (id) DO NOTHING;

  -- 2. Provision shop & locations
  INSERT INTO public.shops (owner_id, shop_name, tax_id, address, country, currency, default_vat_rate, public_key, private_key)
  VALUES (v_owner, 'F05 Privacy Shop', 'EE905000', 'Addr A', 'EE', 'EUR', 22, 'pub-f05', 'priv-f05')
  RETURNING id INTO v_shop_id;

  SELECT id INTO v_loc_a FROM public.shop_locations WHERE shop_id = v_shop_id ORDER BY is_default DESC, created_at ASC LIMIT 1;

  INSERT INTO public.shop_locations (shop_id, name, address, country, is_default)
  VALUES (v_shop_id, 'Branch B', 'Branch B Street 2', 'EE', false)
  RETURNING id INTO v_loc_b;

  INSERT INTO public.shop_locations (shop_id, name, address, country, is_default)
  VALUES (v_shop_id, 'Archived Branch C', 'Old Street 3', 'EE', false)
  RETURNING id INTO v_loc_arch;

  INSERT INTO public.pos_terminals (shop_id, location_id, name, serial_number, is_active)
  VALUES (v_shop_id, v_loc_a, 'Old POS', 'POS-ARCH-F05', true)
  RETURNING id INTO v_term_arch;

  -- Assign Manager and Cashier strictly to Location A (not B, not Archived C)
  INSERT INTO public.shop_members (shop_id, user_id, role, status, display_name, all_locations)
  VALUES
    (v_shop_id, v_manager, 'manager', 'active', 'Mgr A', false),
    (v_shop_id, v_cashier, 'cashier', 'active', 'Cash A', false);

  INSERT INTO public.shop_member_locations (shop_id, member_id, location_id)
  SELECT v_shop_id, m.id, v_loc_a
  FROM public.shop_members m
  WHERE m.shop_id = v_shop_id AND m.user_id IN (v_manager, v_cashier);

  -- 3. Issue synthetic receipts (v4 + legacy v2 + archived terminal + archived location + Loc B + Buyer Pass)
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'email', 'f05-owner@example.test', 'role', 'authenticated')::text, true);

  v_r_full := (public.issue_business_receipt(
    v_shop_id, 'f05-buyer@example.test', 100, 0, 100, now(), 'card', 'verified', 'hash-f05-full',
    'F05 Privacy Shop', NULL, 'Addr A', NULL, 'EE', 'EUR', NULL, NULL,
    '[{"item_name":"Screen Repair","item_kind":"service","qty":1,"unit_price":100,"vat_rate":0,"warranty_months":12,"warranty_days":0,"discount_rate":0,"net_total":100,"vat_amount":0,"gross_total":100,"sort_order":0}]'::jsonb,
    905001, 4::smallint, 'idem-f05-full', NULL, v_buyer, 'f05full001', NULL, NULL, NULL,
    v_loc_a, 'Main', NULL, v_owner, 'F05 Owner', 'owner', NULL, NULL, '{"business":{"name":"F05 Privacy Shop"}}'::jsonb
  )->>'id')::uuid;

  v_r_partial := (public.issue_business_receipt(
    v_shop_id, 'f05-buyer@example.test', 150, 0, 150, now(), 'card', 'verified', 'hash-f05-partial',
    'F05 Privacy Shop', NULL, 'Addr A', NULL, 'EE', 'EUR', NULL, NULL,
    '[{"item_name":"Battery","item_kind":"product","qty":1,"unit_price":50,"vat_rate":0,"warranty_months":6,"warranty_days":0,"discount_rate":0,"net_total":50,"vat_amount":0,"gross_total":50,"sort_order":0},{"item_name":"Charger","item_kind":"product","qty":1,"unit_price":100,"vat_rate":0,"warranty_months":12,"warranty_days":0,"discount_rate":0,"net_total":100,"vat_amount":0,"gross_total":100,"sort_order":1}]'::jsonb,
    905002, 4::smallint, 'idem-f05-partial', NULL, v_buyer, 'f05part002', NULL, NULL, NULL,
    v_loc_a, 'Main', NULL, v_owner, 'F05 Owner', 'owner', NULL, NULL, '{"business":{"name":"F05 Privacy Shop"}}'::jsonb
  )->>'id')::uuid;

  v_r_void := (public.issue_business_receipt(
    v_shop_id, 'f05-buyer@example.test', 40, 0, 40, now(), 'cash', 'verified', 'hash-f05-void',
    'F05 Privacy Shop', NULL, 'Addr A', NULL, 'EE', 'EUR', NULL, NULL,
    '[{"item_name":"Case","item_kind":"product","qty":1,"unit_price":40,"vat_rate":0,"warranty_months":0,"warranty_days":0,"discount_rate":0,"net_total":40,"vat_amount":0,"gross_total":40,"sort_order":0}]'::jsonb,
    905003, 4::smallint, 'idem-f05-void', NULL, v_buyer, 'f05void003', NULL, NULL, NULL,
    v_loc_a, 'Main', NULL, v_owner, 'F05 Owner', 'owner', NULL, NULL, '{"business":{"name":"F05 Privacy Shop"}}'::jsonb
  )->>'id')::uuid;

  v_r_arch_term := (public.issue_business_receipt(
    v_shop_id, 'f05-buyer@example.test', 60, 0, 60, now(), 'card', 'verified', 'hash-f05-archterm',
    'F05 Privacy Shop', NULL, 'Addr A', NULL, 'EE', 'EUR', v_term_arch, 'POS-ARCH-F05',
    '[{"item_name":"Cable","item_kind":"product","qty":1,"unit_price":60,"vat_rate":0,"warranty_months":6,"warranty_days":0,"discount_rate":0,"net_total":60,"vat_amount":0,"gross_total":60,"sort_order":0}]'::jsonb,
    905004, 4::smallint, 'idem-f05-archterm', NULL, v_buyer, 'f05atrm004', NULL, NULL, NULL,
    v_loc_a, 'Main', NULL, v_owner, 'F05 Owner', 'owner', NULL, NULL, '{"business":{"name":"F05 Privacy Shop"}}'::jsonb
  )->>'id')::uuid;

  v_r_arch_loc := (public.issue_business_receipt(
    v_shop_id, 'f05-buyer@example.test', 70, 0, 70, now(), 'card', 'verified', 'hash-f05-archloc',
    'F05 Privacy Shop', NULL, 'Old Street 3', NULL, 'EE', 'EUR', NULL, NULL,
    '[{"item_name":"Adapter","item_kind":"product","qty":1,"unit_price":70,"vat_rate":0,"warranty_months":6,"warranty_days":0,"discount_rate":0,"net_total":70,"vat_amount":0,"gross_total":70,"sort_order":0}]'::jsonb,
    905005, 4::smallint, 'idem-f05-archloc', NULL, v_buyer, 'f05aloc005', NULL, NULL, NULL,
    v_loc_arch, 'Archived Branch C', NULL, v_owner, 'F05 Owner', 'owner', NULL, NULL, '{"business":{"name":"F05 Privacy Shop"}}'::jsonb
  )->>'id')::uuid;

  v_r_legacy_v2 := (public.issue_business_receipt(
    v_shop_id, 'f05-buyer@example.test', 80, 0, 80, now() - interval '30 days', 'cash', 'verified', 'hash-f05-legv2',
    'F05 Privacy Shop', 'EE123456', 'Addr A', NULL, 'EE', 'EUR', NULL, NULL,
    '[{"item_name":"Legacy Repair","item_kind":"service","qty":1,"unit_price":80,"vat_rate":0,"warranty_months":12,"warranty_days":0,"discount_rate":0,"net_total":80,"vat_amount":0,"gross_total":80,"sort_order":0}]'::jsonb,
    905006, 2::smallint, 'idem-f05-legv2', NULL, v_buyer, 'f05legv006', NULL, NULL, NULL,
    v_loc_a, 'Main', NULL, v_owner, 'F05 Owner', 'owner', NULL, NULL, NULL
  )->>'id')::uuid;

  v_r_loc_b := (public.issue_business_receipt(
    v_shop_id, 'f05-buyer@example.test', 90, 0, 90, now(), 'card', 'verified', 'hash-f05-locb',
    'F05 Privacy Shop', NULL, 'Branch B Street 2', NULL, 'EE', 'EUR', NULL, NULL,
    '[{"item_name":"Branch B Item","item_kind":"product","qty":1,"unit_price":90,"vat_rate":0,"warranty_months":12,"warranty_days":0,"discount_rate":0,"net_total":90,"vat_amount":0,"gross_total":90,"sort_order":0}]'::jsonb,
    905007, 4::smallint, 'idem-f05-locb', NULL, v_buyer, 'f05locb007', NULL, NULL, NULL,
    v_loc_b, 'Branch B', NULL, v_owner, 'F05 Owner', 'owner', NULL, NULL, '{"business":{"name":"F05 Privacy Shop"}}'::jsonb
  )->>'id')::uuid;

  v_r_null_reason := (public.issue_business_receipt(
    v_shop_id, 'f05-buyer@example.test', 30, 0, 30, now(), 'cash', 'verified', 'hash-f05-nullr',
    'F05 Privacy Shop', NULL, 'Addr A', NULL, 'EE', 'EUR', NULL, NULL,
    '[{"item_name":"No Comment Item","item_kind":"product","qty":1,"unit_price":30,"vat_rate":0,"warranty_months":0,"warranty_days":0,"discount_rate":0,"net_total":30,"vat_amount":0,"gross_total":30,"sort_order":0}]'::jsonb,
    905008, 4::smallint, 'idem-f05-nullr', NULL, v_buyer, 'f05null008', NULL, NULL, NULL,
    v_loc_a, 'Main', NULL, v_owner, 'F05 Owner', 'owner', NULL, NULL, '{"business":{"name":"F05 Privacy Shop"}}'::jsonb
  )->>'id')::uuid;

  v_r_pass := (public.issue_business_receipt(
    v_shop_id, NULL, 55, 0, 55, now(), 'card', 'verified', 'hash-f05-pass',
    'F05 Privacy Shop', NULL, 'Addr A', NULL, 'EE', 'EUR', NULL, NULL,
    '[{"item_name":"Pass Item","item_kind":"product","qty":1,"unit_price":55,"vat_rate":0,"warranty_months":12,"warranty_days":0,"discount_rate":0,"net_total":55,"vat_amount":0,"gross_total":55,"sort_order":0}]'::jsonb,
    905009, 4::smallint, 'idem-f05-pass', NULL, v_buyer, 'f05pass009', NULL, NULL, NULL,
    v_loc_a, 'Main', NULL, v_owner, 'F05 Owner', 'owner', NULL, NULL, '{"business":{"name":"F05 Privacy Shop"}}'::jsonb
  )->>'id')::uuid;

  -- Archive terminal & location before refunding their receipts
  UPDATE public.pos_terminals SET is_active = false WHERE id = v_term_arch;
  UPDATE public.shop_locations SET archived_at = now() WHERE id = v_loc_arch;

  -- 4. Perform refunds & voids with unique synthetic markers (as Owner)
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'email', 'f05-owner@example.test', 'role', 'authenticated')::text, true);

  -- Full refund
  PERFORM public.change_receipt_lifecycle(v_r_full, 'refund', 'F05_MARKER_FULL_REFUND_NOTE', NULL, NULL);

  -- Multiple partial refunds on v_r_partial
  SELECT id INTO v_item_p1 FROM public.receipt_items WHERE receipt_id = v_r_partial ORDER BY sort_order ASC LIMIT 1;
  SELECT id INTO v_item_p2 FROM public.receipt_items WHERE receipt_id = v_r_partial ORDER BY sort_order ASC OFFSET 1 LIMIT 1;
  PERFORM public.change_receipt_lifecycle(v_r_partial, 'refund', 'F05_MARKER_PARTIAL_STEP_1', jsonb_build_array(jsonb_build_object('item_id', v_item_p1, 'qty', 1)), NULL);
  PERFORM public.change_receipt_lifecycle(v_r_partial, 'refund', 'F05_MARKER_PARTIAL_STEP_2', jsonb_build_array(jsonb_build_object('item_id', v_item_p2, 'qty', 1)), NULL);

  -- Void
  PERFORM public.change_receipt_lifecycle(v_r_void, 'void', 'F05_MARKER_VOID_INTERNAL', NULL, NULL);

  -- Refund on archived POS terminal
  PERFORM public.change_receipt_lifecycle(v_r_arch_term, 'refund', 'F05_MARKER_ARCHIVED_TERMINAL', NULL, NULL);

  -- Refund on archived location
  PERFORM public.change_receipt_lifecycle(v_r_arch_loc, 'refund', 'F05_MARKER_ARCHIVED_LOCATION', NULL, NULL);

  -- Legacy v2 refund
  PERFORM public.change_receipt_lifecycle(v_r_legacy_v2, 'refund', 'F05_MARKER_LEGACY_V2', NULL, NULL);

  -- Branch B refund (must be hidden from Manager/Cashier assigned only to Branch A)
  PERFORM public.change_receipt_lifecycle(v_r_loc_b, 'refund', 'F05_MARKER_BRANCH_B_ONLY', NULL, NULL);

  -- Buyer Pass refund
  PERFORM public.change_receipt_lifecycle(v_r_pass, 'refund', 'F05_MARKER_BUYER_PASS', NULL, NULL);

  -- Refund without comment (simulate historical row with NULL status_reason)
  UPDATE public.business_receipts
     SET lifecycle_status = 'refunded', refunded_amount = 30, status_changed_at = now(), status_reason = NULL
   WHERE id = v_r_null_reason;

  -- Simulate unbound receipt refunded then bound to buyer (triggers trg_notify_business_receipt_bound)
  UPDATE public.business_receipts SET customer_user_id = NULL WHERE id = v_r_legacy_v2;
  UPDATE public.business_receipts SET customer_user_id = v_buyer WHERE id = v_r_legacy_v2;

  -- 5. Verify verify_get_receipt NEVER exposes any F05_MARKER_ across all receipt types
  FOR v_verify IN
    SELECT * FROM public.verify_get_receipt(NULL, 'f05full001')
    UNION ALL SELECT * FROM public.verify_get_receipt(NULL, 'f05part002')
    UNION ALL SELECT * FROM public.verify_get_receipt(NULL, 'f05void003')
    UNION ALL SELECT * FROM public.verify_get_receipt(NULL, 'f05atrm004')
    UNION ALL SELECT * FROM public.verify_get_receipt(NULL, 'f05aloc005')
    UNION ALL SELECT * FROM public.verify_get_receipt(NULL, 'f05legv006')
    UNION ALL SELECT * FROM public.verify_get_receipt(NULL, 'f05null008')
    UNION ALL SELECT * FROM public.verify_get_receipt(NULL, 'f05pass009')
  LOOP
    ASSERT v_verify.found IS TRUE, 'verify_get_receipt should find receipt';
    ASSERT (v_verify.receipt->>'status_reason') IS NULL, 'verify_get_receipt status_reason must be NULL';
    ASSERT strpos(v_verify.receipt::text, 'F05_MARKER_') = 0, 'verify_get_receipt leaked marker: ' || v_verify.receipt::text;
  END LOOP;

  -- 6. Verify notifications table for buyer contains ZERO internal markers or reason keys
  SELECT count(*) INTO v_notif_leak
  FROM public.notifications
  WHERE user_id = v_buyer
    AND (payload ? 'reason' OR strpos(payload::text, 'F05_MARKER_') > 0);
  ASSERT v_notif_leak = 0, 'Buyer notifications leaked internal reason';

  -- 7. Verify authenticated BUYER role cannot read status_reason or receipt_events.reason
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_buyer::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_buyer, 'email', 'f05-buyer@example.test', 'role', 'authenticated')::text, true);

  -- 7a. Direct SELECT status_reason must fail with 42501
  v_denied := false;
  BEGIN
    PERFORM status_reason FROM public.business_receipts WHERE id = v_r_full;
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := true;
  END;
  ASSERT v_denied, 'Buyer must be denied SELECT on business_receipts.status_reason';

  -- 7b. Direct SELECT * from business_receipts must fail with 42501
  v_denied := false;
  BEGIN
    PERFORM * FROM public.business_receipts WHERE id = v_r_full;
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := true;
  END;
  ASSERT v_denied, 'Buyer must be denied SELECT * on business_receipts';

  -- 7c. Direct SELECT reason from receipt_events must fail with 42501
  v_denied := false;
  BEGIN
    PERFORM reason FROM public.receipt_events WHERE receipt_id = v_r_full;
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := true;
  END;
  ASSERT v_denied, 'Buyer must be denied SELECT on receipt_events.reason';

  -- 7d. Direct SELECT non-internal columns MUST succeed for Buyer
  SELECT count(*) INTO v_cnt
  FROM public.business_receipts
  WHERE id = v_r_full AND lifecycle_status = 'refunded' AND refunded_amount = 100;
  ASSERT v_cnt = 1, 'Buyer must still read public/buyer columns of business_receipts';

  SELECT count(*) INTO v_cnt
  FROM public.receipt_events
  WHERE receipt_id = v_r_partial AND event_type IN ('partially_refunded', 'refunded');
  ASSERT v_cnt = 2, 'Buyer must still read non-reason columns of receipt_events';

  -- 7e. buyer_receipt_page must NOT contain any F05_MARKER_ or reason fields
  v_buyer_page := public.buyer_receipt_page('', 'newest', 'UTC', NULL);
  ASSERT (v_buyer_page->>'total')::int >= 9, 'buyer_receipt_page should return all buyer receipts';
  ASSERT strpos(v_buyer_page::text, 'F05_MARKER_') = 0, 'buyer_receipt_page leaked internal marker';
  ASSERT NOT ((v_buyer_page->'rows'->0->'receipt') ? 'status_reason'), 'buyer_receipt_page must omit status_reason key';

  -- 7f. Buyer calling get_shop_receipt_internal_reasons must fail with 42501
  v_denied := false;
  BEGIN
    PERFORM public.get_shop_receipt_internal_reasons(v_shop_id, ARRAY[v_r_full]);
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := true;
  END;
  ASSERT v_denied, 'Buyer must be denied get_shop_receipt_internal_reasons';

  -- 7g. Buyer calling search_shop_receipt_ids to probe internal reason must get 0 rows
  SELECT count(*) INTO v_cnt
  FROM public.search_shop_receipt_ids(v_shop_id, 'all', 'F05_MARKER_FULL_REFUND_NOTE');
  ASSERT v_cnt = 0, 'Buyer must not probe internal reasons via search_shop_receipt_ids';

  -- 8. Verify OWNER sees all internal reasons (Loc A, Loc B, archived terminal, archived loc, legacy v2, pass)
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'email', 'f05-owner@example.test', 'role', 'authenticated')::text, true);

  v_staff_reasons := public.get_shop_receipt_internal_reasons(
    v_shop_id,
    ARRAY[v_r_full, v_r_partial, v_r_void, v_r_arch_term, v_r_arch_loc, v_r_legacy_v2, v_r_loc_b, v_r_pass]
  );
  ASSERT v_staff_reasons->'receipt_reasons'->>(v_r_full::text) = 'F05_MARKER_FULL_REFUND_NOTE';
  ASSERT v_staff_reasons->'receipt_reasons'->>(v_r_void::text) = 'F05_MARKER_VOID_INTERNAL';
  ASSERT v_staff_reasons->'receipt_reasons'->>(v_r_arch_term::text) = 'F05_MARKER_ARCHIVED_TERMINAL';
  ASSERT v_staff_reasons->'receipt_reasons'->>(v_r_arch_loc::text) = 'F05_MARKER_ARCHIVED_LOCATION';
  ASSERT v_staff_reasons->'receipt_reasons'->>(v_r_legacy_v2::text) = 'F05_MARKER_LEGACY_V2';
  ASSERT v_staff_reasons->'receipt_reasons'->>(v_r_loc_b::text) = 'F05_MARKER_BRANCH_B_ONLY';
  ASSERT v_staff_reasons->'receipt_reasons'->>(v_r_pass::text) = 'F05_MARKER_BUYER_PASS';
  ASSERT strpos((v_staff_reasons->'event_reasons')::text, 'F05_MARKER_PARTIAL_STEP_1') > 0;
  ASSERT strpos((v_staff_reasons->'event_reasons')::text, 'F05_MARKER_PARTIAL_STEP_2') > 0;

  -- Owner search_shop_receipt_ids by internal reason works
  SELECT count(*) INTO v_cnt
  FROM public.search_shop_receipt_ids(v_shop_id, 'all', 'F05_MARKER_FULL_REFUND_NOTE');
  ASSERT v_cnt = 1, 'Owner must still search receipts by internal reason';

  -- Analytics still works cleanly for Owner
  v_analytics := public.get_shop_analytics_at(v_shop_id, 'month', 'UTC', 0, NULL, NULL);
  ASSERT (v_analytics->'insights'->>'refunded_total')::numeric > 0, 'Refund analytics must remain accurate';

  -- 9. Verify MANAGER (assigned to Loc A only) sees Loc A reasons but NOT Loc B or Archived Loc C
  PERFORM set_config('request.jwt.claim.sub', v_manager::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_manager, 'email', 'f05-manager@example.test', 'role', 'authenticated')::text, true);

  v_staff_reasons := public.get_shop_receipt_internal_reasons(
    v_shop_id,
    ARRAY[v_r_full, v_r_arch_term, v_r_loc_b, v_r_arch_loc]
  );
  ASSERT v_staff_reasons->'receipt_reasons'->>(v_r_full::text) = 'F05_MARKER_FULL_REFUND_NOTE', 'Manager must see Loc A reason';
  ASSERT v_staff_reasons->'receipt_reasons'->>(v_r_arch_term::text) = 'F05_MARKER_ARCHIVED_TERMINAL', 'Manager must see archived terminal reason in Loc A';
  ASSERT (v_staff_reasons->'receipt_reasons'->>(v_r_loc_b::text)) IS NULL, 'Manager must NOT see unassigned Branch B reason';
  ASSERT (v_staff_reasons->'receipt_reasons'->>(v_r_arch_loc::text)) IS NULL, 'Manager must NOT see unassigned archived branch reason';

  -- 10. Verify CASHIER (assigned to Loc A only) preserves exact location-scoped read access
  PERFORM set_config('request.jwt.claim.sub', v_cashier::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_cashier, 'email', 'f05-cashier@example.test', 'role', 'authenticated')::text, true);

  v_staff_reasons := public.get_shop_receipt_internal_reasons(
    v_shop_id,
    ARRAY[v_r_full, v_r_loc_b]
  );
  ASSERT v_staff_reasons->'receipt_reasons'->>(v_r_full::text) = 'F05_MARKER_FULL_REFUND_NOTE', 'Cashier must retain Loc A reason read access';
  ASSERT (v_staff_reasons->'receipt_reasons'->>(v_r_loc_b::text)) IS NULL, 'Cashier must NOT see unassigned Branch B reason';

  -- 11. Reset role, test historical notification payload scrubbing, and verify original reasons remain preserved in DB
  RESET ROLE;

  -- Simulate a pre-F05 historical buyer notification that still had payload.reason
  INSERT INTO public.notifications (user_id, type, severity, entity_type, entity_id, payload, dedupe_key)
  VALUES (
    v_buyer, 'receipt_refunded', 'warning', 'business_receipt', v_r_full::text,
    jsonb_build_object(
      'receipt_id', v_r_full,
      'receipt_number', 905001,
      'shop_name', 'F05 Privacy Shop',
      'gross_total', 100,
      'refunded_amount', 100,
      'currency', 'EUR',
      'reason', 'F05_MARKER_HISTORICAL_NOTIF',
      'status_changed_at', now()
    ),
    'f05-hist-notif-test'
  );

  UPDATE public.notifications
     SET payload = payload - 'reason'
   WHERE type IN ('receipt_voided', 'receipt_refunded', 'receipt_partially_refunded')
     AND payload ? 'reason';

  SELECT count(*) INTO v_notif_leak
  FROM public.notifications
  WHERE user_id = v_buyer
    AND (payload ? 'reason' OR strpos(payload::text, 'F05_MARKER_') > 0);
  ASSERT v_notif_leak = 0, 'Historical buyer notification scrub must remove reason key completely';

  -- Confirm other fields of the scrubbed notification remain intact
  SELECT count(*) INTO v_cnt
  FROM public.notifications
  WHERE dedupe_key = 'f05-hist-notif-test'
    AND payload->>'shop_name' = 'F05 Privacy Shop'
    AND (payload->>'refunded_amount')::numeric = 100
    AND payload->>'currency' = 'EUR'
    AND NOT (payload ? 'reason');
  ASSERT v_cnt = 1, 'Historical notification scrub must preserve all non-reason payload fields';

  SELECT status_reason INTO v_db_reason FROM public.business_receipts WHERE id = v_r_full;
  ASSERT v_db_reason = 'F05_MARKER_FULL_REFUND_NOTE', 'Original status_reason must remain preserved in DB';
  SELECT count(*) INTO v_cnt FROM public.receipt_events WHERE receipt_id = v_r_full AND reason = 'F05_MARKER_FULL_REFUND_NOTE';
  ASSERT v_cnt = 1, 'Original receipt_events.reason must remain preserved in DB';
END;
$$;
ROLLBACK;
