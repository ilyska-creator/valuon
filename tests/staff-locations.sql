-- Permanent regression tests for multi-location, staff RBAC, email invites, archiving, and GDPR.
-- Run via tests/regression.mjs (PGlite).
BEGIN;

DO $$
DECLARE
  v_owner uuid := 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  v_mgr_lon uuid := '11111111-1111-1111-1111-111111111111';
  v_cashier_lon uuid := '22222222-2222-2222-2222-222222222222';
  v_cashier_lee uuid := '33333333-3333-3333-3333-333333333333';
  v_new_hire uuid := '44444444-4444-4444-4444-444444444444';
  v_shop uuid;
  v_loc_lon uuid;
  v_loc_lee uuid;
  v_mgr_lon_mid uuid;
  v_cashier_lon_mid uuid;
  v_cashier_lee_mid uuid;
  v_inv jsonb;
  v_inv_lee jsonb;
  v_inv_mgr jsonb;
  v_inv_rehire jsonb;
  v_ctx jsonb;
  v_team jsonb;
  v_rec jsonb;
  v_code1 text;
  v_code2 text;
  v_err text;
  v_detail text;
  v_cnt int;
  v_lines jsonb := '[{"item_name":"Screen Repair","item_kind":"service","qty":1,"unit_price":100,"discount_rate":0,"vat_rate":20,"net_total":100,"vat_amount":20,"gross_total":120,"sort_order":0,"warranty_days":90}]';
BEGIN
  -- Provision confirmed test users
  ALTER TABLE auth.users DISABLE TRIGGER on_auth_user_created;
  UPDATE auth.users SET email = 'owner@test.local', email_confirmed_at = now() WHERE id = v_owner;
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    (v_mgr_lon, 'mgr-lon@test.local', now()),
    (v_cashier_lon, 'cashier-lon@test.local', now()),
    (v_cashier_lee, 'cashier-lee@test.local', now()),
    (v_new_hire, 'newhire@test.local', now());
  ALTER TABLE auth.users ENABLE TRIGGER on_auth_user_created;

  -- 1. Atomic shop creation trigger provisions default location & owner membership
  INSERT INTO public.shops (owner_id, shop_name, tax_id, address)
  VALUES (v_owner, 'London Repairs', 'GB123456', '10 Oxford St')
  RETURNING id INTO v_shop;

  SELECT id INTO STRICT v_loc_lon FROM public.shop_locations WHERE shop_id = v_shop AND is_default IS TRUE;
  ASSERT EXISTS (
    SELECT 1 FROM public.shop_members
    WHERE shop_id = v_shop AND user_id = v_owner AND role = 'owner' AND status = 'active'
  );

  -- 2. Location receipt numbering after 9999 (LN-9999 -> LN-10000)
  UPDATE public.shop_locations SET receipt_prefix = 'LN', next_receipt_seq = 9999 WHERE id = v_loc_lon;
  v_code1 := public.allocate_location_receipt_code(v_loc_lon);
  v_code2 := public.allocate_location_receipt_code(v_loc_lon);
  ASSERT v_code1 = 'LN-9999', 'Expected LN-9999, got ' || COALESCE(v_code1, '<null>');
  ASSERT v_code2 = 'LN-10000', 'Expected LN-10000, got ' || COALESCE(v_code2, '<null>');

  -- Owner creates second location (Leeds)
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated', 'email', 'owner@test.local')::text, true);
  SET LOCAL ROLE authenticated;

  v_loc_lee := (public.create_shop_location(v_shop, 'Leeds', '5 Briggate', NULL, NULL, 'LD')->>'id')::uuid;

  -- 3. Email invite flow: Owner invites London Manager, London Cashier, Leeds Cashier
  v_inv := public.create_shop_invite(v_shop, 'manager', 'Sarah', ARRAY[v_loc_lon], false, 'mgr-lon@test.local');
  PERFORM set_config('request.jwt.claim.sub', v_mgr_lon::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_mgr_lon, 'role', 'authenticated', 'email', 'mgr-lon@test.local')::text, true);
  v_ctx := public.get_my_business_context();
  ASSERT jsonb_array_length(v_ctx->'pending_invites') = 1;
  v_mgr_lon_mid := (public.accept_shop_invite_by_id((v_inv->>'id')::uuid)->>'member_id')::uuid;

  -- London Manager invites London Cashier
  v_inv := public.create_shop_invite(v_shop, 'cashier', 'James', ARRAY[v_loc_lon], false, 'cashier-lon@test.local');
  PERFORM set_config('request.jwt.claim.sub', v_cashier_lon::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_cashier_lon, 'role', 'authenticated', 'email', 'cashier-lon@test.local')::text, true);
  v_cashier_lon_mid := (public.accept_shop_invite_by_id((v_inv->>'id')::uuid)->>'member_id')::uuid;

  -- Owner invites Leeds Cashier + leaves an open Leeds invite
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated', 'email', 'owner@test.local')::text, true);
  v_inv := public.create_shop_invite(v_shop, 'cashier', 'Emma', ARRAY[v_loc_lee], false, 'cashier-lee@test.local');
  v_inv_lee := public.create_shop_invite(v_shop, 'cashier', 'Leeds Pending', ARRAY[v_loc_lee], false, 'leeds-pending@test.local');

  PERFORM set_config('request.jwt.claim.sub', v_cashier_lee::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_cashier_lee, 'role', 'authenticated', 'email', 'cashier-lee@test.local')::text, true);
  v_cashier_lee_mid := (public.accept_shop_invite_by_id((v_inv->>'id')::uuid)->>'member_id')::uuid;

  -- 4. Archive guard: archiving London fails while Sarah & James have no other active location
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated', 'email', 'owner@test.local')::text, true);
  BEGIN
    PERFORM public.archive_shop_location(v_loc_lon);
    RAISE EXCEPTION 'Archive should have failed with orphaned staff';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_detail = PG_EXCEPTION_DETAIL;
    ASSERT v_err = 'LOCATION_HAS_ORPHANED_STAFF', 'Unexpected archive error: ' || v_err;
    ASSERT jsonb_array_length(v_detail::jsonb) = 2, 'Expected 2 orphaned staff in DETAIL, got ' || v_detail;
  END;

  -- 5. Manager isolation: London Manager sees only London in RPC AND direct RLS
  PERFORM set_config('request.jwt.claim.sub', v_mgr_lon::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_mgr_lon, 'role', 'authenticated', 'email', 'mgr-lon@test.local')::text, true);
  v_team := public.get_shop_team_and_locations(v_shop);
  ASSERT jsonb_array_length(v_team->'locations') = 1;
  ASSERT jsonb_array_length(v_team->'members') = 2; -- Sarah + James only
  ASSERT jsonb_array_length(v_team->'invites') = 0; -- Leeds invite hidden

  SELECT count(*) INTO v_cnt FROM public.shop_members WHERE shop_id = v_shop;
  ASSERT v_cnt = 2, 'RLS shop_members leaked cross-location rows: ' || v_cnt;
  SELECT count(*) INTO v_cnt FROM public.shop_member_locations WHERE shop_id = v_shop;
  ASSERT v_cnt = 2, 'RLS shop_member_locations leaked cross-location rows: ' || v_cnt;
  SELECT count(*) INTO v_cnt FROM public.shop_invites WHERE shop_id = v_shop;
  ASSERT v_cnt = 1, 'RLS shop_invites should only expose London accepted invite (1), got ' || v_cnt;

  -- London Manager cannot edit Leeds Cashier or revoke Leeds Invite
  BEGIN
    PERFORM public.update_shop_member(v_cashier_lee_mid, NULL, 'Hacked', NULL, NULL, NULL);
    RAISE EXCEPTION 'Cross-location member edit allowed';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    ASSERT v_err = 'FORBIDDEN_CROSS_LOCATION_MEMBER', 'Unexpected error: ' || v_err;
  END;

  BEGIN
    PERFORM public.revoke_shop_invite((v_inv_lee->>'id')::uuid);
    RAISE EXCEPTION 'Cross-location invite revoke allowed';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    ASSERT v_err = 'FORBIDDEN_CROSS_LOCATION_INVITE', 'Unexpected error: ' || v_err;
  END;

  -- 6. Cannot leave active cashier with 0 locations
  BEGIN
    PERFORM public.update_shop_member(v_cashier_lon_mid, NULL, NULL, ARRAY[]::uuid[], false, 'active');
    RAISE EXCEPTION 'Zero-location active cashier allowed';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    ASSERT v_err = 'AT_LEAST_ONE_LOCATION_REQUIRED', 'Unexpected error: ' || v_err;
  END;

  -- 7. Suspended / Revoked guards + inviter auto-revoke
  v_inv_mgr := public.create_shop_invite(v_shop, 'cashier', 'New Hire', ARRAY[v_loc_lon], false, 'newhire@test.local');

  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated', 'email', 'owner@test.local')::text, true);
  PERFORM public.update_shop_member(v_cashier_lon_mid, NULL, NULL, NULL, NULL, 'suspended');
  v_inv := public.create_shop_invite(v_shop, 'cashier', 'James', ARRAY[v_loc_lon], false, 'cashier-lon@test.local');

  PERFORM set_config('request.jwt.claim.sub', v_cashier_lon::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_cashier_lon, 'role', 'authenticated', 'email', 'cashier-lon@test.local')::text, true);
  BEGIN
    PERFORM public.accept_shop_invite_by_id((v_inv->>'id')::uuid);
    RAISE EXCEPTION 'Suspended member accepted invite';
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    ASSERT v_err = 'MEMBER_SUSPENDED', 'Unexpected error: ' || v_err;
  END;

  -- Reactivate James & test cashier receipt issue, refund, and analytics block
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated', 'email', 'owner@test.local')::text, true);
  PERFORM public.update_shop_member(v_cashier_lon_mid, NULL, NULL, NULL, NULL, 'active');

  PERFORM set_config('request.jwt.claim.sub', v_cashier_lon::text, true);
  SET LOCAL ROLE service_role;
  v_rec := public.issue_business_receipt(
    p_shop_id => v_shop, p_customer_email => NULL, p_net_total => 100,
    p_vat_amount => 20, p_gross_total => 120, p_purchase_date => now(),
    p_payment_method => 'card', p_status => 'pending', p_fiscal_hash => 'sig',
    p_shop_name => 'London Repairs', p_tax_id => 'GB123456', p_address => '10 Oxford St',
    p_logo_path => NULL, p_country => 'GB', p_currency => 'GBP',
    p_pos_terminal_id => NULL, p_pos_serial => NULL, p_items => v_lines,
    p_receipt_number => NULL, p_sig_version => 3::smallint,
    p_idempotency_key => 'cashier-test-op-1', p_location_id => v_loc_lon,
    p_location_name => 'London Repairs', p_issued_by_user_id => v_cashier_lon,
    p_issued_by_name => 'James', p_issued_by_role => 'cashier'
  );
  ASSERT v_rec->>'location_receipt_code' = 'LN-10001',
    'Expected LN-10001, got ' || COALESCE(v_rec->>'location_receipt_code', '<null>');

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_cashier_lon::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_cashier_lon, 'role', 'authenticated', 'email', 'cashier-lon@test.local')::text, true);
  PERFORM public.change_receipt_lifecycle((v_rec->>'id')::uuid, 'void', 'Test void by cashier');
  ASSERT EXISTS (
    SELECT 1 FROM public.receipt_events
    WHERE receipt_id = (v_rec->>'id')::uuid AND actor_role = 'cashier' AND actor_name = 'James'
  );

  BEGIN
    PERFORM public.get_shop_analytics(v_shop, 'month', 'UTC');
    RAISE EXCEPTION 'Cashier accessed analytics';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- 7b. Multi-branch cashier (London + Leeds) + shared London+Leeds invite:
  --     London-only manager must see ONLY 1 assignment (London) via RLS & RPC, can_manage=false,
  --     and must NOT see the shared London+Leeds invite via RLS or RPC.
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated', 'email', 'owner@test.local')::text, true);
  PERFORM public.update_shop_member(v_cashier_lon_mid, NULL, NULL, ARRAY[v_loc_lon, v_loc_lee], false, 'active');
  v_inv := public.create_shop_invite(v_shop, 'cashier', 'Shared Cashier', ARRAY[v_loc_lon, v_loc_lee], false, 'shared@test.local');

  PERFORM set_config('request.jwt.claim.sub', v_mgr_lon::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_mgr_lon, 'role', 'authenticated', 'email', 'mgr-lon@test.local')::text, true);
  ASSERT (SELECT count(*) FROM public.shop_member_locations WHERE member_id = v_cashier_lon_mid) = 1,
    'London manager RLS should see only 1 assignment (London) for multi-branch cashier';
  ASSERT (SELECT count(*) FROM public.shop_invites WHERE id = (v_inv->>'id')::uuid) = 0,
    'London manager RLS must not see shared London+Leeds invite';
  v_team := public.get_shop_team_and_locations(v_shop);
  ASSERT (
    SELECT jsonb_array_length(elem->'location_ids')
    FROM jsonb_array_elements(v_team->'members') elem
    WHERE (elem->>'id')::uuid = v_cashier_lon_mid
  ) = 1, 'London manager RPC should see only 1 location_id for multi-branch cashier';
  ASSERT (
    SELECT (elem->>'can_manage')::boolean
    FROM jsonb_array_elements(v_team->'members') elem
    WHERE (elem->>'id')::uuid = v_cashier_lon_mid
  ) IS FALSE, 'London manager RPC should mark multi-branch cashier can_manage=false';
  ASSERT NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_team->'invites') elem
    WHERE (elem->>'id')::uuid = (v_inv->>'id')::uuid
  ), 'London manager RPC must not return shared London+Leeds invite';

  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated', 'email', 'owner@test.local')::text, true);
  PERFORM public.revoke_shop_invite((v_inv->>'id')::uuid);
  PERFORM public.update_shop_member(v_cashier_lon_mid, NULL, NULL, ARRAY[v_loc_lon], false, 'active');

  -- 7c. Verify single canonical issue_business_receipt overload with restricted privileges,
  --     terminal-location mismatch rejection, branch address priority, and 7-day claim expiry.
  RESET ROLE;
  ASSERT (
    SELECT count(*) FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace AND proname = 'issue_business_receipt'
  ) = 1, 'Expected exactly 1 issue_business_receipt overload';
  ASSERT NOT has_function_privilege(
    'anon',
    (SELECT oid FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'issue_business_receipt' LIMIT 1),
    'EXECUTE'
  ), 'anon must NOT have EXECUTE on issue_business_receipt';
  ASSERT NOT has_function_privilege(
    'authenticated',
    (SELECT oid FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'issue_business_receipt' LIMIT 1),
    'EXECUTE'
  ), 'authenticated must NOT have EXECUTE on issue_business_receipt';

  INSERT INTO public.pos_terminals (shop_id, name, serial_number, is_active, location_id)
  VALUES (v_shop, 'Leeds POS', 'LEE-POS-1', true, v_loc_lee);
  v_err := NULL;
  BEGIN
    PERFORM public.issue_business_receipt(
      p_shop_id => v_shop, p_customer_email => 'mismatch@test.local',
      p_net_total => 100, p_vat_amount => 20, p_gross_total => 120,
      p_purchase_date => now(), p_payment_method => 'card', p_status => 'pending',
      p_fiscal_hash => 'hash-mismatch', p_shop_name => 'Test Shop', p_tax_id => 'TAX1',
      p_address => 'Head Office Addr', p_logo_path => NULL, p_country => 'GB', p_currency => 'GBP',
      p_pos_terminal_id => (SELECT id FROM public.pos_terminals WHERE shop_id = v_shop AND serial_number = 'LEE-POS-1' LIMIT 1),
      p_pos_serial => 'LEE-POS-1', p_items => v_lines, p_receipt_number => NULL, p_sig_version => 3::smallint,
      p_idempotency_key => 'idem-mismatch-1', p_short_code => 'MISMATCH01',
      p_location_id => v_loc_lon, p_issued_by_name => 'API', p_issued_by_role => 'api'
    );
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  ASSERT v_err IS NOT NULL AND v_err LIKE '%INVALID_POS_TERMINAL_LOCATION%',
    'Expected INVALID_POS_TERMINAL_LOCATION, got: ' || COALESCE(v_err, '<no error>');

  UPDATE public.shop_locations SET address = '10 Oxford St' WHERE id = v_loc_lon;
  v_rec := public.issue_business_receipt(
    p_shop_id => v_shop, p_customer_email => 'addr@test.local',
    p_net_total => 100, p_vat_amount => 20, p_gross_total => 120,
    p_purchase_date => now(), p_payment_method => 'card', p_status => 'pending',
    p_fiscal_hash => 'hash-addr', p_shop_name => 'Test Shop', p_tax_id => 'TAX1',
    p_address => 'Head Office Addr', p_logo_path => NULL, p_country => 'GB', p_currency => 'GBP',
    p_pos_terminal_id => NULL, p_pos_serial => NULL, p_items => v_lines,
    p_receipt_number => NULL, p_sig_version => 3::smallint,
    p_idempotency_key => 'idem-addr-1', p_short_code => 'ADDR000001', p_claim_token => 'claim-7d-test',
    p_location_id => v_loc_lon, p_issued_by_name => 'API', p_issued_by_role => 'api'
  );
  ASSERT (SELECT address FROM public.business_receipts WHERE id = (v_rec->>'id')::uuid) = '10 Oxford St',
    'Branch address should take priority over head-office p_address';
  ASSERT (v_rec->>'purchase_date') IS NOT NULL,
    'issue_business_receipt should return purchase_date';
  ASSERT (v_rec->>'claim_expires_at')::timestamptz BETWEEN now() + interval '6 days' AND now() + interval '8 days',
    'claim_expires_at should remain 7 days';

  -- 7d. Manager must NOT be able to restore a suspended/revoked cashier (OWNER_ONLY_RESTORE)
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated', 'email', 'owner@test.local')::text, true);
  PERFORM public.update_shop_member(v_cashier_lon_mid, NULL, NULL, NULL, NULL, 'suspended');

  PERFORM set_config('request.jwt.claim.sub', v_mgr_lon::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_mgr_lon, 'role', 'authenticated', 'email', 'mgr-lon@test.local')::text, true);
  v_err := NULL;
  BEGIN
    PERFORM public.update_shop_member(v_cashier_lon_mid, NULL, NULL, NULL, NULL, 'active');
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  ASSERT v_err IS NOT NULL AND v_err LIKE '%OWNER_ONLY_RESTORE%',
    'Expected OWNER_ONLY_RESTORE, got: ' || COALESCE(v_err, '<no error>');

  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated', 'email', 'owner@test.local')::text, true);
  PERFORM public.update_shop_member(v_cashier_lon_mid, NULL, NULL, NULL, NULL, 'active');

  -- 7e. Manager must NOT be able to rehire a revoked cashier via a new invite (OWNER_ONLY_RESTORE)
  PERFORM public.update_shop_member(v_cashier_lon_mid, NULL, NULL, NULL, NULL, 'revoked');
  RESET ROLE;
  UPDATE public.shop_members SET revoked_at = now() - interval '1 minute' WHERE id = v_cashier_lon_mid;
  SET LOCAL ROLE authenticated;

  PERFORM set_config('request.jwt.claim.sub', v_mgr_lon::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_mgr_lon, 'role', 'authenticated', 'email', 'mgr-lon@test.local')::text, true);
  v_err := NULL;
  BEGIN
    PERFORM public.create_shop_invite(v_shop, 'cashier', 'James Rehire', ARRAY[v_loc_lon], false, 'cashier-lon@test.local', 7);
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  ASSERT v_err IS NOT NULL AND v_err LIKE '%OWNER_ONLY_RESTORE%',
    'Expected OWNER_ONLY_RESTORE when manager invites revoked cashier, got: ' || COALESCE(v_err, '<no error>');

  -- Owner CAN rehire a revoked cashier via a new invite
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated', 'email', 'owner@test.local')::text, true);
  v_inv_rehire := public.create_shop_invite(v_shop, 'cashier', 'James', ARRAY[v_loc_lon], false, 'cashier-lon@test.local', 7);

  PERFORM set_config('request.jwt.claim.sub', v_cashier_lon::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_cashier_lon, 'role', 'authenticated', 'email', 'cashier-lon@test.local')::text, true);
  PERFORM public.accept_shop_invite_by_id((v_inv_rehire->>'id')::uuid);
  ASSERT (SELECT status FROM public.shop_members WHERE id = v_cashier_lon_mid) = 'active',
    'Owner rehire invite should reactivate revoked cashier';

  -- 8. GDPR deletion of inviting manager revokes their open invites and succeeds cleanly
  RESET ROLE;
  PERFORM public.gdpr_prepare_account_deletion(v_mgr_lon);
  ASSERT EXISTS (
    SELECT 1 FROM public.shop_invites
    WHERE id = (v_inv_mgr->>'id')::uuid AND revoked_at IS NOT NULL
  );

  -- 9. Reassign James to Leeds -> archiving London now succeeds
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated', 'email', 'owner@test.local')::text, true);
  PERFORM public.update_shop_member(v_cashier_lon_mid, NULL, NULL, ARRAY[v_loc_lee], false, 'active');
  PERFORM public.archive_shop_location(v_loc_lon);
  ASSERT (SELECT is_default FROM public.shop_locations WHERE id = v_loc_lee) IS TRUE;

  -- 10. Stage 8.5: POS Terminals safe delete/archive, audit log, and manager branch-transfer guard
  DECLARE
    v_term_unused uuid;
    v_term_used uuid;
    v_del_res jsonb;
  BEGIN
    INSERT INTO public.pos_terminals (shop_id, location_id, name, serial_number)
    VALUES (v_shop, v_loc_lee, 'Leeds Reg #1', 'LDS-001')
    RETURNING id INTO v_term_unused;

    INSERT INTO public.pos_terminals (shop_id, location_id, name, serial_number)
    VALUES (v_shop, v_loc_lee, 'Leeds Reg #2', 'LDS-002')
    RETURNING id INTO v_term_used;

    ASSERT EXISTS (
      SELECT 1 FROM public.shop_audit_log
      WHERE shop_id = v_shop AND action = 'pos_terminal_created' AND target_id = v_term_unused::text
    ), 'Creating a POS terminal must write pos_terminal_created audit event';

    -- Unused terminal deleted cleanly by owner
    v_del_res := public.manage_pos_terminal_delete_or_archive(v_term_unused);
    ASSERT v_del_res->>'action' = 'deleted', 'Unused terminal should be deleted by owner';
    ASSERT NOT EXISTS (SELECT 1 FROM public.pos_terminals WHERE id = v_term_unused);
    ASSERT EXISTS (
      SELECT 1 FROM public.shop_audit_log
      WHERE shop_id = v_shop AND action = 'pos_terminal_deleted' AND target_id = v_term_unused::text
    ), 'Deleting a POS terminal must write pos_terminal_deleted audit event';

    -- Attach a receipt to v_term_used -> delete must archive instead of physically deleting
    RESET ROLE;
    INSERT INTO public.business_receipts (
      shop_id, location_id, pos_terminal_id, net_total, vat_amount, gross_total, purchase_date
    ) VALUES (
      v_shop, v_loc_lee, v_term_used, 10, 0, 10, now()
    );

    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated', 'email', 'owner@test.local')::text, true);

    v_del_res := public.manage_pos_terminal_delete_or_archive(v_term_used);
    ASSERT v_del_res->>'action' = 'archived', 'Used terminal must be archived, not physically deleted';
    ASSERT (SELECT is_active FROM public.pos_terminals WHERE id = v_term_used) IS FALSE;
    ASSERT EXISTS (
      SELECT 1 FROM public.shop_audit_log
      WHERE shop_id = v_shop AND action = 'pos_terminal_deactivated' AND target_id = v_term_used::text
    ), 'Archiving a POS terminal must write pos_terminal_deactivated audit event';

    -- 10b. Stage 8.6: Direct DELETE on pos_terminals is revoked for authenticated AND trigger blocks deleting used terminal
    v_err := NULL;
    BEGIN
      DELETE FROM public.pos_terminals WHERE id = v_term_used;
    EXCEPTION WHEN OTHERS THEN
      v_err := SQLERRM;
    END;
    ASSERT v_err IS NOT NULL, 'Authenticated direct DELETE on pos_terminals must fail';

    RESET ROLE;
    v_err := NULL;
    BEGIN
      DELETE FROM public.pos_terminals WHERE id = v_term_used;
    EXCEPTION WHEN OTHERS THEN
      v_err := SQLERRM;
    END;
    ASSERT v_err IS NOT NULL AND v_err LIKE '%TERMINAL_IN_USE_CANNOT_DELETE%',
      'Trigger must block physical delete of terminal used by receipts, got: ' || COALESCE(v_err, '<no error>');

    -- 10c. Stage 8.6: Archiving a location auto-deactivates its active terminals while preserving location_id
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claim.sub', v_owner::text, true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated', 'email', 'owner@test.local')::text, true);
    DECLARE
      v_loc_new uuid;
      v_term_arch uuid;
      v_arch_res jsonb;
    BEGIN
      v_loc_new := (public.create_shop_location(v_shop, 'Bristol', '1 King St', NULL, NULL, 'BRI')->>'id')::uuid;
      INSERT INTO public.pos_terminals (shop_id, location_id, name, serial_number)
      VALUES (v_shop, v_loc_new, 'Bristol Reg #1', 'BRI-001')
      RETURNING id INTO v_term_arch;

      v_arch_res := public.archive_shop_location(v_loc_new);
      ASSERT (v_arch_res->>'deactivated_terminals_count')::int = 1, 'archive_shop_location must report 1 deactivated terminal';
      ASSERT (SELECT is_active FROM public.pos_terminals WHERE id = v_term_arch) IS FALSE,
        'Terminal of archived location must be auto-deactivated';
      ASSERT (SELECT location_id FROM public.pos_terminals WHERE id = v_term_arch) = v_loc_new,
        'Terminal of archived location must preserve historical location_id';
    END;

    -- 11. Stage 8.7: get_shop_staff_activity returns receipt + refund events for owner, blocks cashier
    DECLARE
      v_act jsonb;
    BEGIN
      v_act := public.get_shop_staff_activity(v_shop, NULL, 20);
      ASSERT jsonb_typeof(v_act) = 'array' AND jsonb_array_length(v_act) >= 1,
        'Owner should receive staff activity rows';
      ASSERT (v_act->0->>'event_type') IN ('receipt_issued', 'partially_refunded', 'refunded', 'voided');

      PERFORM set_config('request.jwt.claim.sub', v_cashier_lon::text, true);
      PERFORM set_config('request.jwt.claims', json_build_object('sub', v_cashier_lon, 'role', 'authenticated', 'email', 'cashier-lon@test.local')::text, true);
      v_err := NULL;
      BEGIN
        PERFORM public.get_shop_staff_activity(v_shop, NULL, 20);
      EXCEPTION WHEN OTHERS THEN
        v_err := SQLERRM;
      END;
      ASSERT v_err IS NOT NULL AND v_err LIKE '%STAFF_ACTIVITY_FORBIDDEN%',
        'Cashier must be blocked from get_shop_staff_activity, got: ' || COALESCE(v_err, '<no error>');
    END;
  END;
END $$;

ROLLBACK;
