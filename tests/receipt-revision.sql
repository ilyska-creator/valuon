-- Disposable fixture. A stale title edit must never restore old files, amounts or links.
BEGIN;
SET LOCAL ROLE authenticated;
DO $$
DECLARE
    a bigint;
    b bigint;
    rid uuid;
    old_path text := auth.uid()::text || '/old.png';
    new_path text := auth.uid()::text || '/new.png';
    draft jsonb := jsonb_build_object('receipt_name','Lamp','amount',23,'currency','EUR',
        'file_path',old_path,'file_url','test','file_type','image/png',
        'attachments',jsonb_build_array(jsonb_build_object('path',old_path)));
    newer jsonb;
BEGIN
    INSERT INTO public.items(user_id,name) VALUES(auth.uid(),'Lamp') RETURNING id INTO a;
    INSERT INTO public.items(user_id,name) VALUES(auth.uid(),'Desk') RETURNING id INTO b;
    rid := public.save_personal_receipt(null,draft,ARRAY[a,b]);
    draft := draft || jsonb_build_object('expected_revision',1,'expected_item_ids',ARRAY[b,a]);
    newer := draft || jsonb_build_object('amount',99,'file_path',new_path,
        'attachments',jsonb_build_array(jsonb_build_object('path',new_path)));
    PERFORM public.save_personal_receipt(rid,newer,'{}');
    BEGIN
        PERFORM public.save_personal_receipt(rid,draft || '{"receipt_name":"renamed"}',ARRAY[a,b]);
        RAISE EXCEPTION 'Stale edit accepted';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'RECEIPT_VERSION_CONFLICT' THEN RAISE; END IF;
    END;
    ASSERT (SELECT revision=2 AND amount=99 AND item_id IS NULL AND file_path=new_path
        AND attachments->0->>'path'=new_path FROM public.receipts WHERE id=rid);
    ASSERT NOT EXISTS(SELECT FROM public.receipt_item_links WHERE receipt_id=rid);
    BEGIN
        PERFORM public.save_personal_receipt(rid,draft - 'expected_revision',ARRAY[a]);
        RAISE EXCEPTION 'Unversioned edit accepted';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'RECEIPT_VERSION_REQUIRED' THEN RAISE; END IF;
    END;
    newer := newer || '{"expected_revision":2,"expected_item_ids":[],"receipt_name":"renamed"}';
    PERFORM public.save_personal_receipt(rid,newer,ARRAY[a,b]);
    ASSERT (SELECT revision=3 AND receipt_name='renamed' AND amount=99 FROM public.receipts WHERE id=rid);
    -- Deleting the secondary item leaves the receipt row unchanged.
    DELETE FROM public.items WHERE id=b;
    BEGIN
        PERFORM public.save_personal_receipt(rid,draft || '{"expected_revision":3}','{}');
        RAISE EXCEPTION 'Changed links accepted';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'RECEIPT_VERSION_CONFLICT' THEN RAISE; END IF;
    END;
    ASSERT (SELECT revision=3 AND amount=99 AND item_id=a FROM public.receipts WHERE id=rid);
    ASSERT (SELECT count(*)=1 FROM public.receipt_item_links WHERE receipt_id=rid);
    ASSERT (public.personal_receipt_page_v2('', 'newest','UTC',NULL)#>>'{rows,0,receipt,revision}')='3';
    DELETE FROM public.items WHERE id=a;
    ASSERT (SELECT revision=4 AND item_id IS NULL FROM public.receipts WHERE id=rid);
    DELETE FROM public.receipts WHERE id=rid;
    BEGIN
        PERFORM public.save_personal_receipt(rid,newer,'{}');
        RAISE EXCEPTION 'Deleted edit accepted';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'RECEIPT_NOT_AVAILABLE' THEN RAISE; END IF;
    END;
END $$;
ROLLBACK;

-- A different owner's ID must look unavailable, even with a matching version.
BEGIN;
ALTER TABLE auth.users DISABLE TRIGGER on_auth_user_created;
INSERT INTO auth.users(id) VALUES ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');
ALTER TABLE auth.users ENABLE TRIGGER on_auth_user_created;
INSERT INTO public.receipts(id,user_id,file_path,file_url,receipt_name)
VALUES ('cccccccc-cccc-cccc-cccc-cccccccccccc','bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb','other/test','test','Original');
SET LOCAL ROLE authenticated;
DO $$
DECLARE
    path text := auth.uid()::text || '/test.pdf';
BEGIN
    ASSERT NOT has_function_privilege('anon','public.save_personal_receipt(uuid,jsonb,bigint[])','execute');
    PERFORM public.save_personal_receipt('cccccccc-cccc-cccc-cccc-cccccccccccc',
        jsonb_build_object('expected_revision',1,'expected_item_ids','[]'::jsonb,
            'file_path',path,'attachments',jsonb_build_array(jsonb_build_object('path',path))), '{}');
    RAISE EXCEPTION 'Foreign edit accepted';
EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'RECEIPT_NOT_AVAILABLE' THEN RAISE; END IF;
END $$;
RESET ROLE;
DO $$
BEGIN
    ASSERT (SELECT receipt_name='Original' AND revision=1 FROM public.receipts
            WHERE id='cccccccc-cccc-cccc-cccc-cccccccccccc');
END $$;
ROLLBACK;
