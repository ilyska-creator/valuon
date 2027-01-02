-- Disposable database only. Same auth fixture as receipt-atomic.sql.
BEGIN;
DO $$
DECLARE shop uuid;
BEGIN
    INSERT INTO public.shops(owner_id,shop_name,tax_id,address) VALUES(auth.uid(),'Demo','TEST123','Demo') RETURNING id INTO shop;
    INSERT INTO public.business_receipts(shop_id,customer_user_id,net_total,vat_amount,gross_total,purchase_date)
    SELECT shop,auth.uid(),n,0,n,now() FROM generate_series(1,45) n;
    INSERT INTO public.business_receipts(shop_id,net_total,vat_amount,gross_total,purchase_date)
    VALUES(shop,500,0,500,now());
    INSERT INTO public.receipt_items(receipt_id,item_name,qty,unit_price,net_total,vat_amount,gross_total)
    SELECT id,'Needle',1,1,1,0,1 FROM public.business_receipts WHERE gross_total=1;
    INSERT INTO public.receipts(user_id,file_url,file_path,receipt_name,amount,purchase_date)
    VALUES(auth.uid(),'','','Test receipt',7,(now() AT TIME ZONE 'Europe/Tallinn')::date-1);
END $$;
SET LOCAL ROLE authenticated;
DO $$
DECLARE p jsonb; q jsonb;
BEGIN
    p := public.buyer_receipt_page('','price_desc','UTC',NULL);
    ASSERT (p->>'total')::int=45 AND jsonb_array_length(p->'rows')=20;
    ASSERT (p#>>'{rows,0,receipt,gross_total}')::numeric=45;
    ASSERT p#>>'{months,0,month}'='today' AND (p#>>'{months,0,n}')::int=45;
    q := public.buyer_receipt_page('','price_desc','UTC',p#>'{rows,19}');
    ASSERT (q#>>'{rows,0,receipt,gross_total}')::numeric=25;
    q := public.buyer_receipt_page('','price_desc','UTC',q#>'{rows,19}');
    ASSERT jsonb_array_length(q->'rows')=5 AND NOT (q->>'more')::boolean;
    q := public.buyer_receipt_page('needle','newest','UTC',NULL);
    ASSERT (q->>'matched')::int=1 AND q#>>'{rows,0,receipt,receipt_items,0,item_name}'='Needle';
    q := public.personal_receipt_page_v2('test','oldest','Europe/Tallinn',NULL);
    ASSERT (q->>'matched')::int=1 AND q#>>'{months,0,month}'='yesterday';
    ASSERT (q#>>'{months,0,amount}')::numeric=7;
    p := public.buyer_receipt_page('','newest','UTC',NULL);
    q := public.buyer_receipt_page('','newest','UTC',p#>'{rows,19}');
    ASSERT NOT EXISTS (SELECT FROM jsonb_array_elements(p->'rows') a
        JOIN jsonb_array_elements(q->'rows') b ON a->>'id'=b->>'id');
END $$;
RESET ROLE;
DO $$
DECLARE shop uuid; shop_usd uuid; usd_owner uuid := '99999999-9999-4999-8999-999999999999'; p jsonb; q jsonb;
BEGIN
    SELECT id INTO shop FROM public.shops WHERE owner_id = auth.uid() LIMIT 1;
    ALTER TABLE auth.users DISABLE TRIGGER on_auth_user_created;
    INSERT INTO auth.users(id, email) VALUES (usd_owner, 'mixcur-usd@test.local') ON CONFLICT DO NOTHING;
    ALTER TABLE auth.users ENABLE TRIGGER on_auth_user_created;
    INSERT INTO public.shops(owner_id,shop_name,tax_id,address,country,currency)
    VALUES(usd_owner,'MixCur','US123','NY','US','USD') RETURNING id INTO shop_usd;
    INSERT INTO public.business_receipts(shop_id,customer_user_id,shop_name,net_total,vat_amount,gross_total,currency,lifecycle_status,refunded_amount,purchase_date)
    VALUES(shop,auth.uid(),'MixCur',120,0,120,'EUR','partially_refunded',21,now() - interval '30 minutes');
    INSERT INTO public.business_receipts(shop_id,customer_user_id,shop_name,net_total,vat_amount,gross_total,currency,purchase_date)
    SELECT shop_usd,auth.uid(),'MixCur',100,0,100,'USD',now() - (n || ' minutes')::interval FROM generate_series(1,20) n;
    SET LOCAL ROLE authenticated;
    p := public.buyer_receipt_page('mixcur','price_desc','UTC',NULL);
    ASSERT jsonb_array_length(p->'rows')=20 AND (p->>'more')::boolean;
    ASSERT (p#>>'{rows,0,receipt,gross_total}')::numeric=120 AND (p#>>'{rows,0,receipt,currency}')='EUR';
    q := public.buyer_receipt_page('mixcur','price_desc','UTC',p#>'{rows,19}');
    ASSERT jsonb_array_length(q->'rows')=1 AND NOT (q->>'more')::boolean;
    ASSERT (q#>>'{rows,0,receipt,currency}')='USD';
END $$;
ROLLBACK;
