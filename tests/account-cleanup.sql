-- Only for an isolated database with mock Storage and auth.uid() fixtures.
BEGIN;
DO $$
DECLARE
    uid uuid := auth.uid();
    empty_shop uuid;
    kept_shop uuid;
    plan jsonb;
BEGIN
    INSERT INTO public.shops(owner_id,shop_name,tax_id,address) VALUES(uid,'Empty','TEST1','Demo') RETURNING id INTO empty_shop;
    INSERT INTO public.receipts(user_id,file_path,file_url) VALUES(uid,uid||'/linked.pdf','test');
    INSERT INTO storage.objects(bucket_id,name,owner_id) VALUES
        ('receipts',uid||'/linked.pdf',uid::text), ('receipts',uid||'/abandoned.pdf',uid::text),
        ('receipts','other/receipt.pdf','other'), ('shop-logos',empty_shop||'/logo.png',uid::text);
    BEGIN
        PERFORM public.prepare_account_cleanup(uid);
        RAISE EXCEPTION 'simulate rollback' USING ERRCODE='Z0001';
    EXCEPTION WHEN SQLSTATE 'Z0001' THEN NULL;
    END;
    ASSERT EXISTS(SELECT FROM public.receipts WHERE user_id=uid);
    ASSERT NOT EXISTS(SELECT FROM public.account_deletion_jobs);
    plan := public.prepare_account_cleanup(uid);
    ASSERT plan->>'stage'='storage' AND jsonb_array_length(plan->'receipt_paths')=2;
    ASSERT plan->'shop_logo_paths'=jsonb_build_array(empty_shop||'/logo.png');
    ASSERT NOT EXISTS(SELECT FROM public.receipts WHERE user_id=uid);
    ASSERT NOT EXISTS(SELECT FROM public.shops WHERE id=empty_shop);
    INSERT INTO public.shops(owner_id,shop_name,tax_id,address) VALUES(uid,'Kept','TEST2','Demo') RETURNING id INTO kept_shop;
    INSERT INTO public.business_receipts(shop_id,net_total,vat_amount,gross_total,purchase_date)
        VALUES(kept_shop,10,0,10,now());
    INSERT INTO storage.objects(bucket_id,name,owner_id) VALUES ('shop-logos',kept_shop||'/logo.png',uid::text);
    -- Mock a partial Storage API response in the in-memory fixture.
    DELETE FROM storage.objects WHERE name=uid||'/linked.pdf';
    plan := public.prepare_account_cleanup(uid);
    ASSERT plan->'receipt_paths'=jsonb_build_array(uid||'/abandoned.pdf');
    ASSERT plan->'shop_logo_paths'=jsonb_build_array(empty_shop||'/logo.png');
    DELETE FROM storage.objects WHERE name IN (uid||'/abandoned.pdf',empty_shop||'/logo.png');
    plan := public.prepare_account_cleanup(uid);
    ASSERT plan->>'stage'='auth';
    ASSERT EXISTS(SELECT FROM public.shops WHERE id=kept_shop AND owner_id IS NULL);
    ASSERT (SELECT count(*) FROM storage.objects)=2;
    DELETE FROM auth.users WHERE id=uid;
    ASSERT NOT EXISTS(SELECT FROM public.account_deletion_jobs);
END $$;
ROLLBACK;
