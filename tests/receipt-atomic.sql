-- Disposable database only. Requires an auth.uid() fixture with a matching auth.users row.
BEGIN;
INSERT INTO public.items(user_id,name) VALUES(auth.uid(),'first'),(auth.uid(),'second'),(auth.uid(),'third');
SET ROLE authenticated;
DO $$
DECLARE
    a uuid;
    b uuid;
    path text := auth.uid()::text || '/test.pdf';
    payload jsonb := jsonb_build_object('currency','EUR','receipt_name','first','file_url','test','file_path',path,
        'file_type','application/pdf','attachments',jsonb_build_array(jsonb_build_object('path',path)));
BEGIN
    a := public.save_personal_receipt(null,payload,array[1,2]::bigint[]);
    b := public.save_personal_receipt(null,payload,array[3]::bigint[]);
    BEGIN
        PERFORM public.save_personal_receipt(a,payload || '{"receipt_name":"changed"}',array[3]::bigint[]);
        RAISE EXCEPTION 'expected edit conflict';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
    BEGIN
        PERFORM public.save_personal_receipt(null,payload,array[2]::bigint[]);
        RAISE EXCEPTION 'expected insert conflict';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
    ASSERT (SELECT count(*) FROM public.receipts)=2;
    ASSERT (SELECT receipt_name FROM public.receipts WHERE id=a)='first';
    ASSERT (SELECT count(*) FROM public.receipt_item_links WHERE receipt_id=a)=2;
    PERFORM public.save_personal_receipt(a,payload,array[2]::bigint[]);
    ASSERT (SELECT item_id FROM public.receipts WHERE id=a)=2;
    PERFORM public.save_personal_receipt(a,payload,'{}');
    ASSERT NOT EXISTS(SELECT FROM public.receipt_item_links WHERE receipt_id=a);
    ASSERT (SELECT item_id FROM public.receipts WHERE id=a) IS NULL;
END $$;
ROLLBACK;
