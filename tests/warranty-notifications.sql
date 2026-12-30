-- 4.2.29: Partner warranty notifications must reflect partial refunds (active_qty),
-- dismiss on full refund or void, preserve read_at and dismissed_at, and avoid duplicates.
BEGIN;
ALTER TABLE auth.users DISABLE TRIGGER on_auth_user_created;

DO $$
DECLARE
    v_owner uuid := 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    v_buyer uuid := gen_random_uuid();
    v_shop uuid := gen_random_uuid();
    v_tz text;
    v_today date;
    v_rcp1 uuid := gen_random_uuid();
    v_rcp2 uuid := gen_random_uuid();
    v_item1 uuid := gen_random_uuid();
    v_item2 uuid := gen_random_uuid();
    v_item3 uuid := gen_random_uuid();
    v_saved_read_at timestamptz := now() - interval '2 hours';
    v_saved_dismissed_at timestamptz := now() - interval '1 hour';
    v_rec record;
BEGIN
    -- Pick any valid IANA timezone where local hour is currently 09:xx so generate_warranty_notifications() is due.
    SELECT name INTO v_tz
    FROM pg_catalog.pg_timezone_names
    WHERE EXTRACT(HOUR FROM (now() AT TIME ZONE name)) = 9
      AND name NOT LIKE 'posix/%'
      AND name NOT LIKE 'right/%'
    ORDER BY name
    LIMIT 1;
    ASSERT v_tz IS NOT NULL, 'Could not find a timezone at 09:00 local time';

    v_today := (now() AT TIME ZONE v_tz)::date;

    INSERT INTO auth.users(id, email) VALUES (v_buyer, 'buyer-4229@test.local');
    INSERT INTO public.profiles(id, email, expiry_alerts, timezone)
    VALUES (v_buyer, 'buyer-4229@test.local', true, v_tz)
    ON CONFLICT (id) DO UPDATE SET expiry_alerts = true, timezone = v_tz;

    INSERT INTO public.shops(id, owner_id, shop_name, tax_id, address, country, currency)
    VALUES (v_shop, v_owner, 'Cable World', 'GB999999999', '1 High St', 'GB', 'GBP');

    -- Receipt 1: 3 cables (5-day warranty) + 3 adapters (5-day warranty, to test dismissed_at preservation)
    INSERT INTO public.business_receipts(
        id, shop_id, customer_user_id, shop_name, net_total, vat_amount, gross_total,
        purchase_date, payment_method, status, lifecycle_status, fiscal_hash, currency
    ) VALUES (
        v_rcp1, v_shop, v_buyer, 'Cable World', 60, 0, 60,
        v_today::timestamptz, 'card', 'verified', 'active', 'sig-4229-1', 'GBP'
    );

    INSERT INTO public.receipt_items(
        id, receipt_id, item_name, item_kind, qty, unit_price, vat_rate,
        warranty_months, warranty_days, net_total, vat_amount, gross_total,
        sort_order, purchase_date, currency, refunded_qty
    ) VALUES
    (
        v_item1, v_rcp1, 'USB-C Cable', 'product', 3, 10, 0,
        0, 5, 30, 0, 30, 0, v_today, 'GBP', 0
    ),
    (
        v_item2, v_rcp1, 'Power Adapter', 'product', 3, 10, 0,
        0, 5, 30, 0, 30, 1, v_today, 'GBP', 0
    );

    -- Receipt 2: 2 chargers (5-day warranty, to test voided receipt dismissal)
    INSERT INTO public.business_receipts(
        id, shop_id, customer_user_id, shop_name, net_total, vat_amount, gross_total,
        purchase_date, payment_method, status, lifecycle_status, fiscal_hash, currency
    ) VALUES (
        v_rcp2, v_shop, v_buyer, 'Cable World', 20, 0, 20,
        v_today::timestamptz, 'card', 'verified', 'active', 'sig-4229-2', 'GBP'
    );

    INSERT INTO public.receipt_items(
        id, receipt_id, item_name, item_kind, qty, unit_price, vat_rate,
        warranty_months, warranty_days, net_total, vat_amount, gross_total,
        sort_order, purchase_date, currency, refunded_qty
    ) VALUES (
        v_item3, v_rcp2, 'Fast Charger', 'product', 2, 10, 0,
        0, 5, 20, 0, 20, 0, v_today, 'GBP', 0
    );

    -- 1. Initial generation creates 3 notifications with active_qty = 3, 3, 2
    PERFORM public.generate_warranty_notifications();

    SELECT count(*)::int AS cnt, max((payload->>'active_qty')::int) AS aq
    INTO v_rec
    FROM public.notifications
    WHERE user_id = v_buyer AND entity_type = 'receipt_item' AND entity_id = v_item1::text;
    ASSERT v_rec.cnt = 1 AND v_rec.aq = 3, 'Expected 1 notification with active_qty=3, got ' || v_rec::text;

    -- Mark item1 notification as read and item2 notification as dismissed
    UPDATE public.notifications SET read_at = v_saved_read_at
    WHERE user_id = v_buyer AND entity_type = 'receipt_item' AND entity_id = v_item1::text;

    UPDATE public.notifications SET dismissed_at = v_saved_dismissed_at
    WHERE user_id = v_buyer AND entity_type = 'receipt_item' AND entity_id = v_item2::text;

    -- 2. Partial refund of 1 cable (qty=3, refunded_qty=1 -> active_qty=2)
    UPDATE public.receipt_items SET refunded_qty = 1 WHERE id = v_item1;
    UPDATE public.business_receipts SET lifecycle_status = 'partially_refunded' WHERE id = v_rcp1;

    -- Immediately updated by trigger (no duplicates, read_at preserved, still active)
    SELECT count(*)::int AS cnt, max((payload->>'active_qty')::int) AS aq,
           max(read_at) AS r_at, max(dismissed_at) AS d_at
    INTO v_rec
    FROM public.notifications
    WHERE user_id = v_buyer AND entity_type = 'receipt_item' AND entity_id = v_item1::text;
    ASSERT v_rec.cnt = 1 AND v_rec.aq = 2 AND v_rec.r_at = v_saved_read_at AND v_rec.d_at IS NULL,
        'Immediate partial refund sync failed: ' || v_rec::text;

    -- 3. Re-running generate_warranty_notifications() is idempotent (still 1 row, active_qty=2, read_at preserved)
    PERFORM public.generate_warranty_notifications();
    SELECT count(*)::int AS cnt, max((payload->>'active_qty')::int) AS aq,
           max(read_at) AS r_at, max(dismissed_at) AS d_at
    INTO v_rec
    FROM public.notifications
    WHERE user_id = v_buyer AND entity_type = 'receipt_item' AND entity_id = v_item1::text;
    ASSERT v_rec.cnt = 1 AND v_rec.aq = 2 AND v_rec.r_at = v_saved_read_at AND v_rec.d_at IS NULL,
        'Repeated generate_warranty_notifications failed: ' || v_rec::text;

    -- 4. Simulate pre-migration stale active_qty=3 and verify generate_warranty_notifications() heals it on conflict
    UPDATE public.notifications
    SET payload = jsonb_set(payload, '{active_qty}', '3'::jsonb, true)
    WHERE user_id = v_buyer AND entity_type = 'receipt_item' AND entity_id = v_item1::text;

    PERFORM public.generate_warranty_notifications();
    SELECT count(*)::int AS cnt, max((payload->>'active_qty')::int) AS aq,
           max(read_at) AS r_at, max(dismissed_at) AS d_at
    INTO v_rec
    FROM public.notifications
    WHERE user_id = v_buyer AND entity_type = 'receipt_item' AND entity_id = v_item1::text;
    ASSERT v_rec.cnt = 1 AND v_rec.aq = 2 AND v_rec.r_at = v_saved_read_at AND v_rec.d_at IS NULL,
        'ON CONFLICT DO UPDATE healing failed: ' || v_rec::text;

    -- 5. Dismissed notification (item2) preserves dismissed_at after partial refund + re-generation
    UPDATE public.receipt_items SET refunded_qty = 1 WHERE id = v_item2;
    PERFORM public.generate_warranty_notifications();
    SELECT count(*)::int AS cnt, max((payload->>'active_qty')::int) AS aq, max(dismissed_at) AS d_at
    INTO v_rec
    FROM public.notifications
    WHERE user_id = v_buyer AND entity_type = 'receipt_item' AND entity_id = v_item2::text;
    ASSERT v_rec.cnt = 1 AND v_rec.aq = 2 AND v_rec.d_at = v_saved_dismissed_at,
        'Dismissed state was not preserved: ' || v_rec::text;

    -- 6. Full refund of remaining cables (qty=3, refunded_qty=3) dismisses notification immediately & stays dismissed
    UPDATE public.receipt_items SET refunded_qty = 3 WHERE id = v_item1;
    SELECT count(*)::int AS cnt, max((payload->>'active_qty')::int) AS aq,
           max(read_at) AS r_at, max(dismissed_at) AS d_at
    INTO v_rec
    FROM public.notifications
    WHERE user_id = v_buyer AND entity_type = 'receipt_item' AND entity_id = v_item1::text;
    ASSERT v_rec.cnt = 1 AND v_rec.aq = 0 AND v_rec.r_at = v_saved_read_at AND v_rec.d_at IS NOT NULL,
        'Full refund did not dismiss notification: ' || v_rec::text;

    PERFORM public.generate_warranty_notifications();
    SELECT count(*)::int AS cnt, max(dismissed_at) AS d_at
    INTO v_rec
    FROM public.notifications
    WHERE user_id = v_buyer AND entity_type = 'receipt_item' AND entity_id = v_item1::text;
    ASSERT v_rec.cnt = 1 AND v_rec.d_at IS NOT NULL,
        'Full-refunded notification was resurrected on re-generation';

    -- 7. Voided receipt (rcp2) dismisses notification immediately
    UPDATE public.business_receipts SET lifecycle_status = 'voided' WHERE id = v_rcp2;
    SELECT count(*)::int AS cnt, max((payload->>'active_qty')::int) AS aq, max(dismissed_at) AS d_at
    INTO v_rec
    FROM public.notifications
    WHERE user_id = v_buyer AND entity_type = 'receipt_item' AND entity_id = v_item3::text;
    ASSERT v_rec.cnt = 1 AND v_rec.aq = 0 AND v_rec.d_at IS NOT NULL,
        'Voided receipt did not dismiss notification: ' || v_rec::text;

    -- 8. Privilege hygiene: trigger-only functions are not executable by anon/authenticated
    ASSERT NOT has_function_privilege('anon', 'public.sync_warranty_notifications_for_receipt_item()', 'execute');
    ASSERT NOT has_function_privilege('authenticated', 'public.sync_warranty_notifications_for_receipt_item()', 'execute');
    ASSERT NOT has_function_privilege('anon', 'public.sync_warranty_notifications_for_receipt_lifecycle()', 'execute');
    ASSERT NOT has_function_privilege('authenticated', 'public.sync_warranty_notifications_for_receipt_lifecycle()', 'execute');
END $$;

ROLLBACK;
