-- Run in the disposable fixture used by receipt-pages.sql.
BEGIN;
DO $$
DECLARE
    shop uuid;
    receipt uuid;
    line uuid;
    operation uuid := gen_random_uuid();
    request jsonb;
    response jsonb;
BEGIN
    INSERT INTO public.shops(owner_id,shop_name,tax_id,address) VALUES(auth.uid(),'Demo','TEST123','Demo') RETURNING id INTO shop;
    INSERT INTO public.business_receipts(shop_id,net_total,vat_amount,gross_total,purchase_date)
      VALUES(shop,30,0,30,now()) RETURNING id INTO receipt;
    INSERT INTO public.receipt_items(receipt_id,item_name,qty,unit_price,net_total,vat_amount,gross_total)
      VALUES(receipt,'Widget',3,10,30,0,30) RETURNING id INTO line;
    request := jsonb_build_array(jsonb_build_object('item_id',line,'qty',1,'expected_qty',0));
    SET LOCAL ROLE authenticated;
    response := public.manual_refund_once(receipt,'return',request,operation);
    ASSERT public.manual_refund_once(receipt,'return',request,operation) = response || '{"idempotent_replay":true}'::jsonb;
    BEGIN
        PERFORM public.manual_refund_once(receipt,'return',request,gen_random_uuid());
        RAISE EXCEPTION 'Stale request accepted';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'REFUND_STATE_CHANGED' THEN RAISE; END IF;
    END;
    ASSERT (SELECT refunded_qty FROM public.receipt_items WHERE id=line)=1;
    request := jsonb_set(request,'{0,expected_qty}','1');
    PERFORM public.manual_refund_once(receipt,'return',request,gen_random_uuid());
    ASSERT (SELECT refunded_qty FROM public.receipt_items WHERE id=line)=2;
END $$;
ROLLBACK;

-- Cumulative rounding must conserve every cent, including the final unit.
BEGIN;
DO $$
DECLARE
    shop uuid;
    sale uuid;
    line uuid;
    expected numeric[] := ARRAY[3.33,6.67,10.00];
BEGIN
    INSERT INTO public.shops(owner_id,shop_name,tax_id,address)
    VALUES(auth.uid(),'Workshop','TEST','Demo') RETURNING id INTO shop;
    INSERT INTO public.business_receipts(shop_id,net_total,vat_amount,gross_total,purchase_date,created_at)
    VALUES(shop,10,0,10,now()-interval '25 hours',now()-interval '25 hours') RETURNING id INTO sale;
    INSERT INTO public.receipt_items(receipt_id,item_name,qty,unit_price,net_total,vat_amount,gross_total)
    VALUES(sale,'Set',3,4,10,0,10) RETURNING id INTO line;
    SET LOCAL ROLE authenticated;
    BEGIN
        PERFORM public.change_receipt_lifecycle(sale,'void','Late cancellation');
        RAISE EXCEPTION 'Expired cancellation accepted';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'VOID_WINDOW_EXPIRED' THEN RAISE; END IF;
    END;
    FOR n IN 1..3 LOOP
        PERFORM public.manual_refund_once(sale,'Return',jsonb_build_array(
            jsonb_build_object('item_id',line,'qty',1,'expected_qty',n-1)),gen_random_uuid());
        ASSERT (SELECT refunded_amount FROM public.business_receipts WHERE id=sale)=expected[n];
        ASSERT (SELECT refunded_qty FROM public.receipt_items WHERE id=line)=n;
        ASSERT (SELECT sum(amount_delta) FROM public.receipt_events WHERE receipt_id=sale)=expected[n];
    END LOOP;
    ASSERT (SELECT lifecycle_status FROM public.business_receipts WHERE id=sale)='refunded';
END $$;
ROLLBACK;

-- Per-event Valuon Pass verification across mixed, reverse, API, replay, and void flows.
BEGIN;
DO $$
DECLARE
    shop uuid;
    actor uuid := auth.uid();
    sale uuid;
    line uuid;
    b1 uuid;
    b2 uuid;
    op1 uuid := gen_random_uuid();
    res jsonb;
    v_found boolean;
    v_rec jsonb;
    v_shop jsonb;
    v_events jsonb;
    v_page jsonb;
BEGIN
    INSERT INTO public.shops(owner_id,shop_name,tax_id,address,require_pass_for_refund)
    VALUES(actor,'PassShop','TEST','Demo',false) RETURNING id INTO shop;

    -- 1) 10 EUR with Pass, then 20 EUR without Pass (+ idempotent replay check)
    INSERT INTO public.business_receipts(shop_id,customer_user_id,net_total,vat_amount,gross_total,purchase_date,short_code)
    VALUES(shop,actor,30,0,30,now(),'PASSTEST01') RETURNING id INTO sale;
    INSERT INTO public.receipt_items(receipt_id,item_name,qty,unit_price,net_total,vat_amount,gross_total)
    VALUES(sale,'Item',3,10,30,0,30) RETURNING id INTO line;
    INSERT INTO public.refund_pass_verifications(receipt_id,shop_id,actor_id,buyer_id)
    VALUES(sale,shop,actor,actor) RETURNING binding INTO b1;

    res := public.manual_refund_once(sale,'Return 1 with pass',
        jsonb_build_array(jsonb_build_object('item_id',line,'qty',1,'expected_qty',0)),op1,b1);
    ASSERT (res->>'buyer_pass_verified')::boolean = true;
    ASSERT (SELECT refund_pass_verified FROM public.business_receipts WHERE id=sale) = true;
    -- Replay same operation_id must not create a second event
    res := public.manual_refund_once(sale,'Return 1 with pass',
        jsonb_build_array(jsonb_build_object('item_id',line,'qty',1,'expected_qty',0)),op1,b1);
    ASSERT (res->>'idempotent_replay')::boolean = true;
    ASSERT (SELECT count(*) FROM public.receipt_events WHERE receipt_id=sale) = 1;

    -- Second refund (remaining 20 EUR) WITHOUT Pass
    res := public.manual_refund_once(sale,'Return 2 without pass',
        jsonb_build_array(jsonb_build_object('item_id',line,'qty',2,'expected_qty',1)),gen_random_uuid(),null);
    ASSERT (res->>'buyer_pass_verified')::boolean = false;
    ASSERT (SELECT refund_pass_verified FROM public.business_receipts WHERE id=sale) = false;

    SELECT v.found, v.receipt, v.shop INTO v_found, v_rec, v_shop
      FROM public.verify_get_receipt(null, 'PASSTEST01') AS v;
    ASSERT v_found = true;
    ASSERT (v_rec->>'refund_pass_verified')::boolean = false;
    v_events := v_rec->'refund_events';
    ASSERT jsonb_array_length(v_events) = 2;
    ASSERT EXISTS (
        SELECT 1 FROM jsonb_array_elements(v_events) e
        WHERE (e->>'event_type') = 'partially_refunded'
          AND (e->>'amount_delta')::numeric = 10
          AND (e->>'pass_verified')::boolean = true
    );
    ASSERT EXISTS (
        SELECT 1 FROM jsonb_array_elements(v_events) e
        WHERE (e->>'event_type') = 'refunded'
          AND (e->>'amount_delta')::numeric = 20
          AND (e->>'pass_verified')::boolean = false
    );
    -- Public refund_events must not expose actor_id, reason, or items_snapshot
    ASSERT NOT (v_events->0 ? 'actor_id') AND NOT (v_events->0 ? 'reason') AND NOT (v_events->0 ? 'items_snapshot');

    -- buyer_receipt_page must include receipt_events for the buyer
    v_page := public.buyer_receipt_page(null, 'newest', 'UTC', null);
    ASSERT jsonb_array_length(v_page->'rows'->0->'receipt'->'receipt_events') = 2;

    -- 2) Reverse order: 10 EUR without Pass, then 20 EUR with Pass
    INSERT INTO public.business_receipts(shop_id,customer_user_id,net_total,vat_amount,gross_total,purchase_date,short_code)
    VALUES(shop,actor,30,0,30,now(),'PASSTEST02') RETURNING id INTO sale;
    INSERT INTO public.receipt_items(receipt_id,item_name,qty,unit_price,net_total,vat_amount,gross_total)
    VALUES(sale,'Item',3,10,30,0,30) RETURNING id INTO line;
    PERFORM public.manual_refund_once(sale,'Return 1 no pass',
        jsonb_build_array(jsonb_build_object('item_id',line,'qty',1,'expected_qty',0)),gen_random_uuid(),null);
    ASSERT (SELECT refund_pass_verified FROM public.business_receipts WHERE id=sale) = false;
    INSERT INTO public.refund_pass_verifications(receipt_id,shop_id,actor_id,buyer_id)
    VALUES(sale,shop,actor,actor) RETURNING binding INTO b1;
    PERFORM public.manual_refund_once(sale,'Return 2 with pass',
        jsonb_build_array(jsonb_build_object('item_id',line,'qty',2,'expected_qty',1)),gen_random_uuid(),b1);
    ASSERT (SELECT refund_pass_verified FROM public.business_receipts WHERE id=sale) = false;
    SELECT receipt->'refund_events' INTO v_events FROM public.verify_get_receipt(null, 'PASSTEST02');
    ASSERT EXISTS (
        SELECT 1 FROM jsonb_array_elements(v_events) e
        WHERE (e->>'event_type') = 'partially_refunded'
          AND (e->>'amount_delta')::numeric = 10
          AND (e->>'pass_verified')::boolean = false
    );
    ASSERT EXISTS (
        SELECT 1 FROM jsonb_array_elements(v_events) e
        WHERE (e->>'event_type') = 'refunded'
          AND (e->>'amount_delta')::numeric = 20
          AND (e->>'pass_verified')::boolean = true
    );

    -- 3) Both refunds with Pass -> refund_pass_verified stays true
    INSERT INTO public.business_receipts(shop_id,customer_user_id,net_total,vat_amount,gross_total,purchase_date,short_code)
    VALUES(shop,actor,30,0,30,now(),'PASSTEST03') RETURNING id INTO sale;
    INSERT INTO public.receipt_items(receipt_id,item_name,qty,unit_price,net_total,vat_amount,gross_total)
    VALUES(sale,'Item',3,10,30,0,30) RETURNING id INTO line;
    INSERT INTO public.refund_pass_verifications(receipt_id,shop_id,actor_id,buyer_id)
    VALUES(sale,shop,actor,actor) RETURNING binding INTO b1;
    INSERT INTO public.refund_pass_verifications(receipt_id,shop_id,actor_id,buyer_id)
    VALUES(sale,shop,actor,actor) RETURNING binding INTO b2;
    PERFORM public.manual_refund_once(sale,'Return 1 pass',
        jsonb_build_array(jsonb_build_object('item_id',line,'qty',1,'expected_qty',0)),gen_random_uuid(),b1);
    PERFORM public.manual_refund_once(sale,'Return 2 pass',
        jsonb_build_array(jsonb_build_object('item_id',line,'qty',2,'expected_qty',1)),gen_random_uuid(),b2);
    ASSERT (SELECT refund_pass_verified FROM public.business_receipts WHERE id=sale) = true;
    SELECT receipt->'refund_events' INTO v_events FROM public.verify_get_receipt(null, 'PASSTEST03');
    ASSERT (v_events->0->>'pass_verified')::boolean = true AND (v_events->1->>'pass_verified')::boolean = true;

    -- 4) Both refunds without Pass -> refund_pass_verified false
    INSERT INTO public.business_receipts(shop_id,customer_user_id,net_total,vat_amount,gross_total,purchase_date,short_code)
    VALUES(shop,actor,30,0,30,now(),'PASSTEST04') RETURNING id INTO sale;
    INSERT INTO public.receipt_items(receipt_id,item_name,qty,unit_price,net_total,vat_amount,gross_total)
    VALUES(sale,'Item',3,10,30,0,30) RETURNING id INTO line;
    PERFORM public.manual_refund_once(sale,'Return 1',
        jsonb_build_array(jsonb_build_object('item_id',line,'qty',1,'expected_qty',0)),gen_random_uuid(),null);
    PERFORM public.manual_refund_once(sale,'Return 2',
        jsonb_build_array(jsonb_build_object('item_id',line,'qty',2,'expected_qty',1)),gen_random_uuid(),null);
    ASSERT (SELECT refund_pass_verified FROM public.business_receipts WHERE id=sale) = false;

    -- 5) Manual refund with Pass + webhook/API refund -> flag flips to false, only 1st event true
    INSERT INTO public.business_receipts(shop_id,customer_user_id,net_total,vat_amount,gross_total,purchase_date,short_code)
    VALUES(shop,actor,30,0,30,now(),'PASSTEST05') RETURNING id INTO sale;
    INSERT INTO public.receipt_items(receipt_id,item_name,qty,unit_price,net_total,vat_amount,gross_total)
    VALUES(sale,'Item',3,10,30,0,30) RETURNING id INTO line;
    INSERT INTO public.refund_pass_verifications(receipt_id,shop_id,actor_id,buyer_id)
    VALUES(sale,shop,actor,actor) RETURNING binding INTO b1;
    PERFORM public.manual_refund_once(sale,'Manual pass',
        jsonb_build_array(jsonb_build_object('item_id',line,'qty',1,'expected_qty',0)),gen_random_uuid(),b1);
    ASSERT (SELECT refund_pass_verified FROM public.business_receipts WHERE id=sale) = true;
    PERFORM public.api_change_receipt_lifecycle(shop,actor,sale,'refund','Webhook refund',null);
    ASSERT (SELECT refund_pass_verified FROM public.business_receipts WHERE id=sale) = false;
    SELECT receipt->'refund_events' INTO v_events FROM public.verify_get_receipt(null, 'PASSTEST05');
    ASSERT EXISTS (
        SELECT 1 FROM jsonb_array_elements(v_events) e
        WHERE (e->>'event_type') = 'partially_refunded'
          AND (e->>'amount_delta')::numeric = 10
          AND (e->>'pass_verified')::boolean = true
    );
    ASSERT EXISTS (
        SELECT 1 FROM jsonb_array_elements(v_events) e
        WHERE (e->>'event_type') = 'refunded'
          AND (e->>'amount_delta')::numeric = 20
          AND (e->>'pass_verified')::boolean = false
    );

    -- 6) Void with Pass -> amount_delta = 0, pass_verified = true
    INSERT INTO public.business_receipts(shop_id,customer_user_id,net_total,vat_amount,gross_total,purchase_date,short_code)
    VALUES(shop,actor,30,0,30,now(),'PASSTEST06') RETURNING id INTO sale;
    INSERT INTO public.refund_pass_verifications(receipt_id,shop_id,actor_id,buyer_id)
    VALUES(sale,shop,actor,actor) RETURNING binding INTO b1;
    PERFORM public.change_receipt_lifecycle(sale,'void','Void with pass',null,b1);
    ASSERT (SELECT refund_pass_verified FROM public.business_receipts WHERE id=sale) = true;
    SELECT receipt->'refund_events' INTO v_events FROM public.verify_get_receipt(null, 'PASSTEST06');
    ASSERT jsonb_array_length(v_events) = 1
       AND (v_events->0->>'event_type') = 'voided'
       AND (v_events->0->>'amount_delta')::numeric = 0
       AND (v_events->0->>'pass_verified')::boolean = true;
END $$;
ROLLBACK;
