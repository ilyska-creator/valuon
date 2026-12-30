-- Only for tests/regression.mjs. The fixture provides an owner and no external services.
BEGIN;
CREATE FUNCTION pg_temp.issue_test_receipt(shop uuid, operation text, lines jsonb)
RETURNS uuid LANGUAGE sql AS $$
    SELECT (public.issue_business_receipt(
        p_shop_id => shop, p_customer_email => NULL, p_net_total => 15,
        p_vat_amount => 3, p_gross_total => 18, p_purchase_date => '2024-01-31 12:00+00',
        p_payment_method => 'card', p_status => 'verified', p_fiscal_hash => NULL,
        p_shop_name => 'Workshop', p_tax_id => 'TEST', p_address => 'Demo',
        p_logo_path => NULL, p_country => 'EE', p_currency => 'EUR',
        p_pos_terminal_id => NULL, p_pos_serial => NULL, p_items => lines,
        p_receipt_number => NULL, p_sig_version => 2::smallint,
        p_idempotency_key => operation, p_customer_user_id => auth.uid(),
        p_external_order_id => NULL
    )->>'id')::uuid
$$;

DO $$
DECLARE
    shop uuid;
    sale uuid;
    cancelled uuid;
    part uuid;
    repair uuid;
    failed_constraint text;
    operation uuid := gen_random_uuid();
    request jsonb;
    response jsonb;
    lines jsonb := '[
        {"item_name":"Cable","item_kind":"product","qty":3,"unit_price":4,"discount_rate":15,
         "vat_rate":20,"net_total":8.5,"vat_amount":1.7,"gross_total":10.2,"sort_order":0,"warranty_months":1},
        {"item_name":"Repair","item_kind":"service","serial_number":" SN-123 ","qty":1,"unit_price":7.8,
         "discount_rate":0,"vat_rate":20,"net_total":6.5,"vat_amount":1.3,"gross_total":7.8,"sort_order":1,"warranty_days":14}
    ]';
BEGIN
    INSERT INTO public.shops(owner_id,shop_name,tax_id,address)
    VALUES(auth.uid(),'Workshop','TEST','Demo') RETURNING id INTO shop;

    SET LOCAL ROLE service_role;
    BEGIN
        PERFORM pg_temp.issue_test_receipt(shop,'first',jsonb_set(lines,'{1,qty}','0'));
        RAISE EXCEPTION 'Invalid line was accepted';
    EXCEPTION WHEN check_violation THEN
        GET STACKED DIAGNOSTICS failed_constraint = CONSTRAINT_NAME;
        ASSERT failed_constraint = 'receipt_items_qty_check';
    END;
    RESET ROLE;
    ASSERT NOT EXISTS (SELECT FROM public.business_receipts WHERE shop_id=shop);
    ASSERT NOT EXISTS (SELECT FROM public.receipt_items);

    SET LOCAL ROLE service_role;
    sale := pg_temp.issue_test_receipt(shop,'first',lines);
    -- Idempotent replay with the same key returns the existing receipt without duplicating
    ASSERT pg_temp.issue_test_receipt(shop,'first',lines) = sale;
    SET LOCAL ROLE authenticated;
    ASSERT (SELECT count(*) FROM public.business_receipts WHERE shop_id=shop)=1;
    ASSERT (SELECT count(*) FROM public.receipt_items WHERE receipt_id=sale)=2;
    ASSERT (SELECT sum(gross_total) FROM public.receipt_items WHERE receipt_id=sale)=18;
    SELECT id INTO STRICT part FROM public.receipt_items WHERE receipt_id=sale AND item_kind='product'
        AND warranty_end_date='2024-02-29' AND sort_order=0;
    SELECT id INTO STRICT repair FROM public.receipt_items WHERE receipt_id=sale AND item_kind='service'
        AND serial_number='SN-123' AND warranty_end_date='2024-02-14' AND sort_order=1;

    request := jsonb_build_array(jsonb_build_object('item_id',part,'qty',1,'expected_qty',0));
    response := public.manual_refund_once(sale,'Return',request,operation);
    ASSERT (SELECT lifecycle_status='partially_refunded' AND refunded_amount=3.40
            FROM public.business_receipts WHERE id=sale);
    BEGIN
        PERFORM public.manual_refund_once(sale,'Return',jsonb_set(request,'{0,qty}','2'),operation);
        RAISE EXCEPTION 'Changed retry accepted';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'REFUND_REQUEST_CHANGED' THEN RAISE; END IF;
    END;
    BEGIN
        PERFORM public.change_receipt_lifecycle(sale,'void','Cancel');
        RAISE EXCEPTION 'Voided a partially refunded sale';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'VOID_NOT_ALLOWED_AFTER_PARTIAL_REFUND' THEN RAISE; END IF;
    END;
    BEGIN
        PERFORM public.manual_refund_once(sale,'Return',jsonb_build_array(
            jsonb_build_object('item_id',repair,'qty',1,'expected_qty',0),
            jsonb_build_object('item_id',part,'qty',3,'expected_qty',1)),gen_random_uuid());
        RAISE EXCEPTION 'Excess quantity accepted';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'INVALID_REFUND_QTY: exceeds remaining quantity' THEN RAISE; END IF;
    END;
    ASSERT (SELECT refunded_qty FROM public.receipt_items WHERE id=repair)=0;
    ASSERT (SELECT refunded_qty FROM public.receipt_items WHERE id=part)=1;
    ASSERT (SELECT count(*) FROM public.receipt_events WHERE receipt_id=sale)=1;

    PERFORM public.manual_refund_once(sale,'Return',jsonb_build_array(
        jsonb_build_object('item_id',repair,'qty',1,'expected_qty',0),
        jsonb_build_object('item_id',part,'qty',2,'expected_qty',1)),gen_random_uuid());
    ASSERT (SELECT lifecycle_status='refunded' AND refunded_amount=gross_total
            FROM public.business_receipts WHERE id=sale);
    ASSERT public.manual_refund_once(sale,'Return',request,operation)
           = response || '{"idempotent_replay":true}'::jsonb;
    ASSERT (SELECT count(*)=2 AND sum(amount_delta)=18 FROM public.receipt_events WHERE receipt_id=sale);

    SET LOCAL ROLE service_role;
    cancelled := pg_temp.issue_test_receipt(shop,'second',lines);
    SET LOCAL ROLE authenticated;
    PERFORM public.change_receipt_lifecycle(cancelled,'void','Wrong order');
    ASSERT (SELECT lifecycle_status='voided' AND refunded_amount=0 FROM public.business_receipts WHERE id=cancelled);
    BEGIN
        PERFORM public.change_receipt_lifecycle(cancelled,'refund','Return');
        RAISE EXCEPTION 'Refunded a voided sale';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'RECEIPT_ALREADY_CLOSED' THEN RAISE; END IF;
    END;
    ASSERT (SELECT count(*) FROM public.receipt_events WHERE receipt_id=cancelled)=1;
END $$;
RESET ROLE;
DO $$
DECLARE
    shop uuid;
    other_shop uuid;
    sale uuid;
    lines jsonb := '[{"item_name":"Repair","item_kind":"service","qty":1,"unit_price":15,"discount_rate":0,"vat_rate":20,"net_total":15,"vat_amount":3,"gross_total":18,"sort_order":0}]';
BEGIN
    SELECT id INTO STRICT shop FROM public.shops WHERE owner_id=auth.uid();
    ALTER TABLE auth.users DISABLE TRIGGER on_auth_user_created;
    INSERT INTO auth.users(id) VALUES('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');
    ALTER TABLE auth.users ENABLE TRIGGER on_auth_user_created;
    INSERT INTO public.shops(owner_id,shop_name,tax_id,address)
    VALUES('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','Other workshop','OTHER','Demo') RETURNING id INTO other_shop;

    SET LOCAL ROLE authenticated;
    BEGIN
        PERFORM public.cancel_pending_receipt_issue(shop,'cancel-before-write');
        RAISE EXCEPTION 'Client could cancel a request directly';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;

    SET LOCAL ROLE service_role;
    ASSERT public.cancel_pending_receipt_issue(shop,'cancel-before-write');
    ASSERT public.cancel_pending_receipt_issue(shop,'cancel-before-write');
    BEGIN
        PERFORM pg_temp.issue_test_receipt(shop,'cancel-before-write',lines);
        RAISE EXCEPTION 'Cancelled request was accepted';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'receipt_issue_cancelled' THEN RAISE; END IF;
    END;
    ASSERT pg_temp.issue_test_receipt(other_shop,'cancel-before-write',lines) IS NOT NULL;
    sale := pg_temp.issue_test_receipt(shop,'write-before-cancel',lines);
    ASSERT NOT public.cancel_pending_receipt_issue(shop,'write-before-cancel');

    RESET ROLE;
    ASSERT NOT EXISTS (SELECT FROM public.business_receipts WHERE shop_id=shop AND idempotency_key='cancel-before-write');
    ASSERT (SELECT id FROM public.business_receipts WHERE shop_id=shop AND idempotency_key='write-before-cancel') = sale;
END $$;

-- 4.2.22: SKU snapshot persisted on receipt_items independent of serial_number and catalog edits/deletes
DO $$
DECLARE
    shop uuid;
    prod_a01 uuid;
    prod_a02 uuid;
    sale uuid;
    sku_lines jsonb := '[
        {"item_name":"Service A","item_kind":"service","sku":"A01","serial_number":null,"qty":1,"unit_price":120,"discount_rate":0,"vat_rate":0,"net_total":120,"vat_amount":0,"gross_total":120,"sort_order":0},
        {"item_name":"Service A","item_kind":"service","sku":"A02","serial_number":null,"qty":1,"unit_price":120,"discount_rate":0,"vat_rate":0,"net_total":120,"vat_amount":0,"gross_total":120,"sort_order":1},
        {"item_name":"Manual Service","item_kind":"service","qty":1,"unit_price":50,"discount_rate":0,"vat_rate":0,"net_total":50,"vat_amount":0,"gross_total":50,"sort_order":2}
    ]';
BEGIN
    SELECT id INTO STRICT shop FROM public.shops WHERE owner_id=auth.uid();

    INSERT INTO public.shop_products(shop_id, name, item_kind, price, sku)
    VALUES (shop, 'Service A', 'service', 120, 'A01') RETURNING id INTO prod_a01;
    INSERT INTO public.shop_products(shop_id, name, item_kind, price, sku)
    VALUES (shop, 'Service A', 'service', 120, 'A02') RETURNING id INTO prod_a02;

    SET LOCAL ROLE service_role;
    sale := pg_temp.issue_test_receipt(shop, 'sku-snapshot-4222', sku_lines);
    RESET ROLE;

    -- Edit one catalog product's SKU and delete the other
    UPDATE public.shop_products SET name='Service A Renamed', sku='Z99' WHERE id=prod_a01;
    DELETE FROM public.shop_products WHERE id=prod_a02;

    -- Receipt items must preserve the sale-time SKU snapshot and keep serial_number untouched (NULL)
    ASSERT (SELECT sku='A01' AND serial_number IS NULL FROM public.receipt_items WHERE receipt_id=sale AND sort_order=0);
    ASSERT (SELECT sku='A02' AND serial_number IS NULL FROM public.receipt_items WHERE receipt_id=sale AND sort_order=1);
    ASSERT (SELECT sku IS NULL AND serial_number IS NULL FROM public.receipt_items WHERE receipt_id=sale AND sort_order=2);
END $$;

ROLLBACK;
