-- Disposable database with the same auth.uid fixture as receipt-atomic.sql.
BEGIN;
DO $$
DECLARE
    shop uuid;
    receipt uuid;
    line uuid;
    rounding_receipt uuid;
    page jsonb;
    second_page jsonb;
    first_result jsonb;
    request jsonb;
BEGIN
    INSERT INTO public.shops(owner_id,shop_name,tax_id,address) VALUES(auth.uid(),'Demo','TEST123','Demo') RETURNING id INTO shop;
    INSERT INTO public.business_receipts(shop_id,net_total,vat_amount,gross_total,purchase_date)
    SELECT shop,30,0,30,date_trunc('month',now() AT TIME ZONE 'UTC')-interval '2 days' FROM generate_series(1,1051);
    INSERT INTO public.business_receipts(shop_id,net_total,vat_amount,gross_total,purchase_date)
    VALUES(shop,30,0,30,date_trunc('month',now() AT TIME ZONE 'UTC')-interval '1 month 2 days') RETURNING id INTO receipt;
    page := public.get_shop_analytics_at(shop,'month','UTC',-1);
    ASSERT (page#>>'{insights,period_count}')::int = 1051;
    ASSERT (page->>'prev_count')::int=1 AND (page->>'prev_total')::numeric=30;
    ASSERT (SELECT sum((value->>'count')::int) FROM jsonb_each(page->'buckets'))=1051;
    ASSERT (SELECT sum((value->>'count')::int) FROM jsonb_each(page->'prev_buckets'))=1;
    INSERT INTO public.receipt_items(receipt_id,item_name,qty,unit_price,net_total,vat_amount,gross_total)
    VALUES(receipt,'Widget',3,10,30,0,30) RETURNING id INTO line;
    request := jsonb_build_array(jsonb_build_object('item_id',line,'qty',1));
    first_result := public.api_refund_once(shop,auth.uid(),receipt,'return',request,'wc:1');
    ASSERT public.api_refund_once(shop,auth.uid(),receipt,'return',request,'wc:1')=first_result||'{"idempotent_replay":true}'::jsonb;
    ASSERT (SELECT refunded_qty FROM public.receipt_items WHERE id=line)=1;
    PERFORM public.api_refund_once(shop,auth.uid(),receipt,'return',request,'wc:2');
    ASSERT (SELECT refunded_qty FROM public.receipt_items WHERE id=line)=2;
    -- Refunds of prior-month sales count on the actual event date.
    page := public.get_shop_analytics_at(shop,'month','UTC',0);
    ASSERT (page#>>'{insights,refunded_total}')::numeric=20;
    ASSERT (page#>>'{insights,refunded_count}')::int=1;
    ASSERT (page#>>ARRAY['refund_buckets',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD')])::numeric=20;
    ASSERT page->'prev_refund_buckets'='{}'::jsonb;
    page := public.get_shop_analytics_at(shop,'month','UTC',-2);
    ASSERT (page#>>'{insights,refunded_total}')::numeric=0;
    ASSERT page->'refund_buckets'='{}'::jsonb;

    INSERT INTO public.business_receipts(shop_id,net_total,vat_amount,gross_total,purchase_date)
    VALUES(shop,.29,0,.29,now()) RETURNING id INTO rounding_receipt;
    INSERT INTO public.receipt_items(receipt_id,item_name,qty,unit_price,net_total,vat_amount,gross_total)
    VALUES(rounding_receipt,'Fractional line',2,.145,.29,0,.29) RETURNING id INTO line;
    request := jsonb_build_array(jsonb_build_object('item_id',line,'qty',1));
    PERFORM public.api_refund_once(shop,auth.uid(),rounding_receipt,'return',request,'wc:rounding');
    page := public.get_shop_analytics_at(shop,'month','UTC',0);
    ASSERT (page#>>'{insights,top_items,0,revenue}')::numeric=.14;
    ASSERT (page#>>'{insights,refunded_total}')::numeric=20.15;
    INSERT INTO public.receipts(user_id,file_path,file_url,receipt_name,amount,created_at)
    SELECT auth.uid(),'demo','demo','Example '||n,5,now() FROM generate_series(1,43) n;
    SET LOCAL ROLE authenticated;
    FOREACH request IN ARRAY ARRAY['"newest"'::jsonb,'"oldest"','"price_asc"','"price_desc"'] LOOP
        page := public.personal_receipt_page('',request#>>'{}','UTC',NULL);
        ASSERT jsonb_array_length(page->'rows')=20 AND (page->>'more')::boolean;
        ASSERT (page#>>'{months,0,amount}')::numeric=215;
        second_page := public.personal_receipt_page('',request#>>'{}','UTC',page#>'{rows,19}');
        ASSERT jsonb_array_length(second_page->'rows')=20;
        ASSERT NOT EXISTS(SELECT value->>'id' FROM jsonb_array_elements(page->'rows') INTERSECT SELECT value->>'id' FROM jsonb_array_elements(second_page->'rows'));
        page := public.personal_receipt_page('',request#>>'{}','UTC',second_page#>'{rows,19}');
        ASSERT jsonb_array_length(page->'rows')=3 AND NOT (page->>'more')::boolean;
    END LOOP;
    ASSERT (public.personal_receipt_page('Example 42','newest','UTC',NULL)->>'matched')::int=1;

    -- Mixed-currency price sorting must use EUR-normalized values across pages ($100 = €92 < €99).
    DELETE FROM public.receipts WHERE user_id = auth.uid();
    INSERT INTO public.receipts(user_id,file_path,file_url,receipt_name,amount,currency,created_at)
    SELECT auth.uid(),'demo','demo','USD '||n,100,'USD',now() - (n || ' minutes')::interval FROM generate_series(1,20) n;
    INSERT INTO public.receipts(user_id,file_path,file_url,receipt_name,amount,currency,created_at)
    VALUES(auth.uid(),'demo','demo','EUR 99',99,'EUR',now() - interval '30 minutes');
    page := public.personal_receipt_page_v2('','price_desc','UTC',NULL);
    ASSERT jsonb_array_length(page->'rows')=20 AND (page->>'more')::boolean;
    ASSERT (page#>>'{rows,0,receipt,receipt_name}')='EUR 99';
    second_page := public.personal_receipt_page_v2('','price_desc','UTC',page#>'{rows,19}');
    ASSERT jsonb_array_length(second_page->'rows')=1 AND NOT (second_page->>'more')::boolean;
    ASSERT (second_page#>>'{rows,0,receipt,receipt_name}') LIKE 'USD %';
    page := public.personal_receipt_page_v2('','price_asc','UTC',NULL);
    ASSERT (page#>>'{rows,0,receipt,receipt_name}') LIKE 'USD %';
    second_page := public.personal_receipt_page_v2('','price_asc','UTC',page#>'{rows,19}');
    ASSERT jsonb_array_length(second_page->'rows')=1 AND (second_page#>>'{rows,0,receipt,receipt_name}')='EUR 99';
END $$;
ROLLBACK;
