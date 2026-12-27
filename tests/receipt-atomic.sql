-- Disposable database only. Requires an auth.uid() fixture with a matching auth.users row.
BEGIN;
SET LOCAL ROLE authenticated;
DO $$
DECLARE
    first_id bigint;
    second_id bigint;
    third_id bigint;
    a uuid;
    b uuid;
    path text := auth.uid()::text || '/test.pdf';
    payload jsonb := jsonb_build_object('currency','EUR','receipt_name','first','file_url','test','file_path',path,
        'file_type','application/pdf','attachments',jsonb_build_array(jsonb_build_object('path',path)));
BEGIN
    INSERT INTO public.items(user_id,name) VALUES(auth.uid(),'first') RETURNING id INTO first_id;
    INSERT INTO public.items(user_id,name) VALUES(auth.uid(),'second') RETURNING id INTO second_id;
    INSERT INTO public.items(user_id,name) VALUES(auth.uid(),'third') RETURNING id INTO third_id;

    a := public.save_personal_receipt(null,payload,ARRAY[first_id,second_id]);
    b := public.save_personal_receipt(null,payload,ARRAY[third_id]);
    BEGIN
        PERFORM public.save_personal_receipt(a, payload ||
            jsonb_build_object('expected_revision',1,'expected_item_ids',ARRAY[first_id,second_id]::bigint[]) ||
            '{"receipt_name":"changed"}',ARRAY[third_id]);
        RAISE EXCEPTION 'expected edit conflict';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
    BEGIN
        PERFORM public.save_personal_receipt(null,payload,ARRAY[second_id]);
        RAISE EXCEPTION 'expected insert conflict';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
    ASSERT (SELECT count(*) FROM public.receipts)=2;
    ASSERT (SELECT receipt_name FROM public.receipts WHERE id=a)='first';
    ASSERT (SELECT count(*) FROM public.receipt_item_links WHERE receipt_id=a)=2;
    PERFORM public.save_personal_receipt(a, payload ||
            jsonb_build_object('expected_revision',1,'expected_item_ids',ARRAY[first_id,second_id]::bigint[]),
            ARRAY[second_id]);
    ASSERT (SELECT item_id FROM public.receipts WHERE id=a)=second_id;
    -- The released item may move to another receipt. Preserve the selected primary item.
    PERFORM public.save_personal_receipt(b, payload ||
            jsonb_build_object('expected_revision',1,'expected_item_ids',ARRAY[third_id]::bigint[]),
            ARRAY[third_id,first_id]);
    ASSERT (SELECT item_id FROM public.receipts WHERE id=b)=third_id;
    ASSERT (SELECT receipt_id FROM public.receipt_item_links WHERE item_id=first_id)=b;
    BEGIN
        PERFORM public.save_personal_receipt(b, payload ||
            jsonb_build_object('expected_revision',2,'expected_item_ids',ARRAY[third_id,first_id]::bigint[]) ||
            '{"attachments":[]}',ARRAY[first_id]);
        RAISE EXCEPTION 'Empty attachment list accepted';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'Invalid receipt attachments' THEN RAISE; END IF;
    END;
    ASSERT (SELECT item_id FROM public.receipts WHERE id=b)=third_id;
    ASSERT (SELECT count(*) FROM public.receipt_item_links WHERE receipt_id=b)=2;

    PERFORM public.save_personal_receipt(a, payload ||
            jsonb_build_object('expected_revision',2,'expected_item_ids',ARRAY[second_id]::bigint[]),'{}');
    ASSERT NOT EXISTS(SELECT FROM public.receipt_item_links WHERE receipt_id=a);
    ASSERT (SELECT item_id FROM public.receipts WHERE id=a) IS NULL;
    DELETE FROM public.receipts WHERE id=b;
    ASSERT NOT EXISTS (SELECT FROM public.receipt_item_links WHERE receipt_id=b);
    ASSERT (SELECT count(*) FROM public.items WHERE id IN (first_id,second_id,third_id))=3;
    PERFORM public.save_personal_receipt(a, payload ||
            jsonb_build_object('expected_revision',3,'expected_item_ids',ARRAY[]::bigint[]),
            ARRAY[first_id,second_id,third_id]);
    ASSERT (SELECT count(*) FROM public.receipt_item_links WHERE receipt_id=a)=3;
END $$;
ROLLBACK;
