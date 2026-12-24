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
