BEGIN;

-- 1. Verify anon and authenticated have ZERO direct access to shop_leads and founder_* RPCs
DO $$
DECLARE
    v_denied boolean;
BEGIN
    -- Check anon on shop_leads
    SET LOCAL ROLE anon;
    v_denied := false;
    BEGIN
        PERFORM count(*) FROM public.shop_leads;
    EXCEPTION WHEN insufficient_privilege THEN
        v_denied := true;
    END;
    ASSERT v_denied, 'anon must not read public.shop_leads';

    v_denied := false;
    BEGIN
        PERFORM public.founder_list_leads();
    EXCEPTION WHEN insufficient_privilege THEN
        v_denied := true;
    END;
    ASSERT v_denied, 'anon must not execute founder_list_leads';

    RESET ROLE;

    -- Check authenticated (buyer/owner/cashier) on shop_leads and founder RPCs
    SET LOCAL ROLE authenticated;
    ASSERT NOT has_function_privilege('authenticated','public.founder_manage(text,jsonb)','execute');
    ASSERT NOT has_function_privilege('anon','public.founder_overview(boolean)','execute');
    ASSERT NOT has_table_privilege('authenticated','public.founder_shop_settings','select');
    v_denied := false;
    BEGIN
        PERFORM count(*) FROM public.shop_leads;
    EXCEPTION WHEN insufficient_privilege THEN
        v_denied := true;
    END;
    ASSERT v_denied, 'authenticated must not read public.shop_leads';

    v_denied := false;
    BEGIN
        PERFORM public.founder_list_leads();
    EXCEPTION WHEN insufficient_privilege THEN
        v_denied := true;
    END;
    ASSERT v_denied, 'authenticated must not execute founder_list_leads';

    v_denied := false;
    BEGIN
        PERFORM public.founder_get_analytics(30);
    EXCEPTION WHEN insufficient_privilege THEN
        v_denied := true;
    END;
    ASSERT v_denied, 'authenticated must not execute founder_get_analytics';

    v_denied := false;
    BEGIN
        PERFORM public.founder_search_shops('', 10);
    EXCEPTION WHEN insufficient_privilege THEN
        v_denied := true;
    END;
    ASSERT v_denied, 'authenticated must not execute founder_search_shops';

    v_denied := false;
    BEGIN
        PERFORM * FROM public.founder_get_lead_pricelist(gen_random_uuid());
    EXCEPTION WHEN insufficient_privilege THEN
        v_denied := true;
    END;
    ASSERT v_denied, 'authenticated must not execute founder_get_lead_pricelist';

    v_denied := false;
    BEGIN
        PERFORM count(*) FROM public.founder_verified_sessions;
    EXCEPTION WHEN insufficient_privilege THEN
        v_denied := true;
    END;
    ASSERT v_denied, 'authenticated must not read public.founder_verified_sessions';

    v_denied := false;
    BEGIN
        PERFORM public.founder_check_verified_session(gen_random_uuid(), gen_random_uuid(), gen_random_uuid());
    EXCEPTION WHEN insufficient_privilege THEN
        v_denied := true;
    END;
    ASSERT v_denied, 'authenticated must not execute founder_check_verified_session';

    v_denied := false;
    BEGIN
        PERFORM public.founder_record_verified_session(gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 300);
    EXCEPTION WHEN insufficient_privilege THEN
        v_denied := true;
    END;
    ASSERT v_denied, 'authenticated must not execute founder_record_verified_session';

    RESET ROLE;

    -- Verify anon cannot touch founder_verified_sessions either
    SET LOCAL ROLE anon;
    v_denied := false;
    BEGIN
        PERFORM count(*) FROM public.founder_verified_sessions;
    EXCEPTION WHEN insufficient_privilege THEN
        v_denied := true;
    END;
    ASSERT v_denied, 'anon must not read public.founder_verified_sessions';
    RESET ROLE;

    -- Verify founder_verified_sessions lifecycle under service_role
    DECLARE
        v_uid uuid := 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
        v_sid uuid := gen_random_uuid();
        v_fid uuid := gen_random_uuid();
        v_other_fid uuid := gen_random_uuid();
    BEGIN
        PERFORM public.founder_record_verified_session(v_sid, v_uid, v_fid, 600);
        ASSERT public.founder_check_verified_session(v_sid, v_uid, v_fid) = true, 'recorded session must verify';
        ASSERT public.founder_check_verified_session(v_sid, v_uid, v_other_fid) = false, 'wrong factor_id must fail';
        ASSERT public.founder_check_verified_session(gen_random_uuid(), v_uid, v_fid) = false, 'wrong session_id must fail';
        PERFORM public.founder_revoke_verified_session(v_sid, v_uid);
        ASSERT public.founder_check_verified_session(v_sid, v_uid, v_fid) = false, 'revoked session must fail';
    END;
END $$;

-- 2. Seed test data: old & recent repair-shops leads, non-repair lead, shop with same email (must NOT auto-link),
--    receipts covering activation (5+ in 7d), week2 repeatability (10+ across 3+ days), opens, claims, refunds.
DO $$
DECLARE
    v_owner uuid := 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    v_buyer uuid := 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
    v_shop uuid := '11111111-1111-1111-1111-111111111111';
    v_lead_old uuid := '22222222-2222-2222-2222-222222222222';
    v_lead_new uuid := '33333333-3333-3333-3333-333333333333';
    v_lead_other uuid := '44444444-4444-4444-4444-444444444444';
    v_first_ts timestamptz := (date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') - interval '25 days' + interval '9 hours';
    v_list jsonb;
    v_detail jsonb;
    v_updated jsonb;
    v_analytics jsonb;
    v_rec_id uuid;
    i integer;
BEGIN
    ALTER TABLE auth.users DISABLE TRIGGER on_auth_user_created;
    INSERT INTO auth.users(id, email) VALUES (v_buyer, 'buyer@example.test') ON CONFLICT DO NOTHING;
    ALTER TABLE auth.users ENABLE TRIGGER on_auth_user_created;

    INSERT INTO public.shops(id, owner_id, shop_name, tax_id, address, contact_email, country, currency, plan)
    VALUES (v_shop, v_owner, 'Manchester Phone Fix', 'GB123456789', '10 Market St, Manchester', 'same@repair.test', 'GB', 'GBP', 'pro');

    INSERT INTO public.shop_products(shop_id, name, price, warranty_days, item_kind, is_active)
    VALUES (v_shop, 'iPhone Screen Replacement', 89.00, 90, 'service', true);

    -- Old repair-shops lead (120 days ago) with SAME email as shop -> must remain unlinked until manual link
    INSERT INTO public.shop_leads(id, shop_name, email, notes, pricelist_path, pricelist_name, lang, source, ip_hash, status, created_at)
    VALUES (
        v_lead_old,
        'Old Manchester Repair',
        'same@repair.test',
        'Need 5 screen repairs imported',
        v_lead_old::text || '/prices.pdf',
        'prices.pdf',
        'en',
        'repair-shops',
        'secret_ip_hash_value_1',
        'new',
        now() - interval '120 days'
    );

    -- Recent repair-shops lead with % in name (test LIKE escaping)
    INSERT INTO public.shop_leads(id, shop_name, email, notes, lang, source, ip_hash, status, created_at)
    VALUES (
        v_lead_new,
        '100% Fast Fix',
        'fast@repair.test',
        'Walk-in repairs',
        'ru',
        'repair-shops',
        'secret_ip_hash_value_2',
        'contacted',
        now() - interval '2 days'
    );

    -- Lead from another source -> MUST be excluded everywhere
    INSERT INTO public.shop_leads(id, shop_name, email, notes, pricelist_path, pricelist_name, lang, source, ip_hash, status)
    VALUES (
        v_lead_other,
        'Other Source Shop',
        'other@example.test',
        'Should not appear',
        v_lead_other::text || '/other.pdf',
        'other.pdf',
        'en',
        'partner-form',
        'secret_ip_hash_value_3',
        'new'
    );

    -- Insert 6 receipts in first 7 days (activation >= 5)
    FOR i IN 0..5 LOOP
        v_rec_id := gen_random_uuid();
        INSERT INTO public.business_receipts(
            id, shop_id, net_total, vat_amount, gross_total, purchase_date, created_at,
            currency, lifecycle_status, fiscal_hash, short_code, customer_user_id, claimed_at
        ) VALUES (
            v_rec_id,
            v_shop,
            80, 0, 80,
            v_first_ts + make_interval(days => i),
            v_first_ts + make_interval(days => i),
            'GBP',
            CASE WHEN i = 0 THEN 'refunded' ELSE 'active' END,
            'hash_first_' || i::text,
            'SCFIRST' || i::text,
            CASE WHEN i < 2 THEN v_buyer ELSE NULL END,
            CASE WHEN i < 2 THEN v_first_ts + make_interval(days => i, hours => 4) ELSE NULL END
        );

        -- Simulate 3 buyer opens via /verify within 7 days
        IF i < 3 THEN
            INSERT INTO public.verify_attempts(ip_hash, fiscal_hash, was_valid, created_at)
            VALUES ('viewer_ip_' || i::text, 'r:SCFIRST' || i::text, true, v_first_ts + make_interval(days => i, hours => 2));
        END IF;

        IF i = 0 THEN
            INSERT INTO public.receipt_events(receipt_id, event_type, actor_id, reason, amount_delta)
            VALUES (v_rec_id, 'refunded', v_owner, 'Defective screen', 80);
        END IF;
    END LOOP;

    -- Insert 10 receipts in week 2 across 4 distinct dates (days 8, 9, 10, 11)
    FOR i IN 0..9 LOOP
        INSERT INTO public.business_receipts(
            shop_id, net_total, vat_amount, gross_total, purchase_date, created_at,
            currency, lifecycle_status, fiscal_hash, short_code
        ) VALUES (
            v_shop,
            50, 0, 50,
            v_first_ts + make_interval(days => 8 + (i % 4), hours => i),
            v_first_ts + make_interval(days => 8 + (i % 4), hours => i),
            'GBP',
            'active',
            'hash_w2_' || i::text,
            'SCW2' || i::text
        );
    END LOOP;

    -- In real Supabase Postgres, service_role has BYPASSRLS; mirror that inside this rolled-back test transaction
    ALTER ROLE service_role BYPASSRLS;
    GRANT SELECT ON public.shops, public.business_receipts, public.receipt_events, public.verify_attempts, public.shop_products TO service_role;
    GRANT SELECT ON public.shop_locations, public.pos_terminals, public.shop_members TO service_role;
    SET LOCAL ROLE service_role;

    -- List all repair-shops leads (must include old + new, exclude other)
    v_list := public.founder_list_leads(NULL, NULL, 'all', 1, 25);
    ASSERT (v_list->>'total')::integer = 2, 'Expected 2 repair-shops leads, got ' || (v_list->>'total');
    ASSERT position('secret_ip_hash' IN v_list::text) = 0, 'ip_hash must never appear in list';
    ASSERT position('pricelist_path' IN v_list::text) = 0, 'pricelist_path must never appear in list';

    -- Search with literal % should match only '100% Fast Fix'
    v_list := public.founder_list_leads(NULL, '100%', 'all', 1, 25);
    ASSERT (v_list->>'total')::integer = 1, 'Escaped LIKE search for 100% should match 1 lead';

    -- Other-source lead must not be returned by get_lead
    v_detail := public.founder_get_lead(v_lead_other);
    ASSERT v_detail IS NULL, 'Non-repair-shops lead must return NULL';

    -- Old lead must NOT be auto-linked even though email matches shop contact_email
    v_detail := public.founder_get_lead(v_lead_old);
    ASSERT (v_detail->>'linked_shop_id') IS NULL, 'Lead must NOT auto-link by email';
    ASSERT (v_detail->>'has_pricelist')::boolean = true, 'Old lead should report has_pricelist=true';

    -- Manually update status, founder_notes, and link to v_shop
    v_updated := public.founder_update_lead(
        v_lead_old,
        true, 'imported',
        true, 'Pilot started in Manchester',
        true, v_shop
    );
    ASSERT v_updated->>'status' = 'imported', 'Status should update to imported';
    ASSERT v_updated->>'founder_notes' = 'Pilot started in Manchester', 'Founder notes should be saved';
    ASSERT v_updated->>'notes' = 'Need 5 screen repairs imported', 'Original lead comment must stay intact';
    ASSERT (v_updated->>'linked_shop_id')::uuid = v_shop, 'Manual linked_shop_id should be saved';

    -- Verify pilot metrics
    ASSERT (v_updated->'pilot'->>'total_receipts')::integer = 16, 'Expected 16 total receipts';
    ASSERT (v_updated->'pilot'->>'first_7d_receipts')::integer = 6, 'Expected 6 receipts in first 7d';
    ASSERT (v_updated->'pilot'->>'activated_5_plus')::boolean = true, 'Expected activated_5_plus=true';
    ASSERT (v_updated->'pilot'->>'week2_receipts')::integer = 10, 'Expected 10 week2 receipts';
    ASSERT (v_updated->'pilot'->>'week2_active_days')::integer = 4, 'Expected 4 active days in week2';
    ASSERT (v_updated->'pilot'->>'week2_repeat_met')::boolean = true, 'Expected week2_repeat_met=true';
    ASSERT (v_updated->'pilot'->>'opened_within_7d')::integer = 3, 'Expected 3 opened within 7d';
    ASSERT (v_updated->'pilot'->>'claimed_within_7d')::integer = 2, 'Expected 2 claimed within 7d';
    ASSERT (v_updated->'pilot'->>'refund_events_count')::integer = 1, 'Expected 1 refund event';
    ASSERT (v_updated->'pilot'->>'products_count')::integer = 1, 'Expected 1 active product';
    ASSERT (v_updated->'pilot'->>'first_receipt_at') IS NOT NULL, 'Expected first_receipt_at';
    ASSERT (v_updated->'pilot'->>'last_receipt_at') IS NOT NULL, 'Expected last_receipt_at';

    -- Verify analytics aggregates
    v_analytics := public.founder_get_analytics(0);
    ASSERT (v_analytics->'funnel'->>'total_leads')::integer = 2, 'All-time funnel should count 2 repair-shops leads';
    ASSERT (v_analytics->'pilot_summary'->>'linked_pilots_count')::integer = 1, 'Expected 1 linked pilot';
    ASSERT (v_analytics->'pilot_summary'->>'activated_count')::integer = 1, 'Expected 1 activated pilot';
    ASSERT (v_analytics->'pilot_summary'->>'week2_repeat_count')::integer = 1, 'Expected 1 week2 repeat pilot';
    ASSERT (v_analytics->'pilot_summary'->>'opened_within_7d')::integer = 3, 'Expected 3 opens in summary';
    ASSERT (v_analytics->'pilot_summary'->>'claimed_within_7d')::integer = 2, 'Expected 2 claims in summary';
    ASSERT position('secret_ip_hash' IN v_analytics::text) = 0, 'Analytics must never contain ip_hash';

    ASSERT public.founder_business(v_shop)->>'shop_name' = 'Manchester Phone Fix';
    ASSERT (public.founder_overview(false)->>'pilots')::int = 1;
    ASSERT (public.founder_directory_page('', 'all',1,false,true)->>'total')::int=1;
    ASSERT (v_analytics->'by_channel'->0->>'leads')::int=2;
    PERFORM public.founder_manage('save_business',jsonb_build_object('id',v_shop,'kind','qa','direct_pilot',false));
    ASSERT (public.founder_analytics(0,false)->'pilot_summary'->>'linked_pilots_count')::int=0;
    ASSERT (public.founder_analytics(0,true)->'pilot_summary'->>'linked_pilots_count')::int=1;

    RESET ROLE;
END $$;

ROLLBACK;
