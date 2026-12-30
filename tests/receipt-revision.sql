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

-- 4.2.56: Promoting second photo to primary or deleting first photo must update
-- attachments[0], file_path, and file_url atomically, preserve original files on
-- error, and keep second-tab conflict protection intact.
BEGIN;
SET LOCAL ROLE authenticated;
DO $$
DECLARE
    rid uuid;
    p192 text := auth.uid()::text || '/photo-192.png';
    p512 text := auth.uid()::text || '/photo-512.png';
    initial jsonb := jsonb_build_object(
        'receipt_name', 'Dual Photo Receipt',
        'store_name', 'Test Store',
        'amount', 42,
        'currency', 'EUR',
        'file_path', p192,
        'file_url', 'https://signed.test/photo-192.png',
        'file_type', 'image/png',
        'attachments', jsonb_build_array(
            jsonb_build_object('path', p192, 'type', 'image/png', 'name', 'photo-192.png'),
            jsonb_build_object('path', p512, 'type', 'image/png', 'name', 'photo-512.png')
        )
    );
BEGIN
    rid := public.save_personal_receipt(null, initial, '{}');

    -- Passing NULL file_url when primary file_path changes must fail cleanly (NOT NULL)
    -- and leave the original receipt completely untouched.
    BEGIN
        PERFORM public.save_personal_receipt(rid, initial || jsonb_build_object(
            'expected_revision', 1,
            'expected_item_ids', '[]'::jsonb,
            'file_path', p512,
            'file_url', null,
            'attachments', jsonb_build_array(
                jsonb_build_object('path', p512, 'type', 'image/png', 'name', 'photo-512.png'),
                jsonb_build_object('path', p192, 'type', 'image/png', 'name', 'photo-192.png')
            )
        ), '{}');
        RAISE EXCEPTION 'Null file_url on primary change was accepted';
    EXCEPTION WHEN not_null_violation THEN
        NULL;
    END;
    ASSERT (SELECT revision = 1 AND file_path = p192 AND file_url = 'https://signed.test/photo-192.png'
        AND attachments->0->>'path' = p192 FROM public.receipts WHERE id = rid);

    -- Promoting 512x512 photo to primary with its fresh signed URL succeeds.
    PERFORM public.save_personal_receipt(rid, initial || jsonb_build_object(
        'expected_revision', 1,
        'expected_item_ids', '[]'::jsonb,
        'file_path', p512,
        'file_url', 'https://signed.test/photo-512.png',
        'attachments', jsonb_build_array(
            jsonb_build_object('path', p512, 'type', 'image/png', 'name', 'photo-512.png'),
            jsonb_build_object('path', p192, 'type', 'image/png', 'name', 'photo-192.png')
        )
    ), '{}');
    ASSERT (SELECT revision = 2 AND file_path = p512 AND file_url = 'https://signed.test/photo-512.png'
        AND attachments->0->>'path' = p512 AND jsonb_array_length(attachments) = 2
        FROM public.receipts WHERE id = rid);

    -- Stale second tab with expected_revision=1 must be rejected with RECEIPT_VERSION_CONFLICT.
    BEGIN
        PERFORM public.save_personal_receipt(rid, initial || jsonb_build_object(
            'expected_revision', 1,
            'expected_item_ids', '[]'::jsonb,
            'receipt_name', 'Stale Tab Edit'
        ), '{}');
        RAISE EXCEPTION 'Stale second-tab edit accepted after primary reorder';
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'RECEIPT_VERSION_CONFLICT' THEN RAISE; END IF;
    END;

    -- Deleting the old 192x192 photo leaves 512x512 as sole primary with valid file_url.
    PERFORM public.save_personal_receipt(rid, initial || jsonb_build_object(
        'expected_revision', 2,
        'expected_item_ids', '[]'::jsonb,
        'file_path', p512,
        'file_url', 'https://signed.test/photo-512-only.png',
        'attachments', jsonb_build_array(
            jsonb_build_object('path', p512, 'type', 'image/png', 'name', 'photo-512.png')
        )
    ), '{}');
    ASSERT (SELECT revision = 3 AND file_path = p512 AND file_url = 'https://signed.test/photo-512-only.png'
        AND attachments->0->>'path' = p512 AND jsonb_array_length(attachments) = 1
        FROM public.receipts WHERE id = rid);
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

-- 4.2.67: Two-tab edit conflict on Lamp receipt (€23, 2 PNGs, linked to Lamp).
-- Tab 1 saves Lamp changed (€99, 1 PNG, unlinked); Tab 2 submits stale expected_revision=1 -> RECEIPT_VERSION_CONFLICT.
SET LOCAL ROLE authenticated;
DO $$
DECLARE
    uid uuid := auth.uid();
    p1 text := auth.uid()::text || '/lamp-1.png';
    p2 text := auth.uid()::text || '/lamp-2.png';
    lamp_item_id bigint;
    lamp_receipt_id uuid;
    tab2_conflict boolean := false;
BEGIN
    INSERT INTO public.items (user_id, name, price, currency, purchase_date)
    VALUES (uid, 'Lamp', 23, 'EUR', '2026-12-01')
    RETURNING id INTO lamp_item_id;

    lamp_receipt_id := public.save_personal_receipt(
        NULL,
        jsonb_build_object(
            'receipt_name', 'Lamp receipt',
            'store_name', 'IKEA',
            'amount', 23,
            'purchase_date', '2026-12-01',
            'currency', 'EUR',
            'file_path', p1,
            'file_url', 'https://example.test/lamp-1.png',
            'file_type', 'image/png',
            'attachments', jsonb_build_array(
                jsonb_build_object('path', p1, 'type', 'image/png', 'name', 'lamp-1.png'),
                jsonb_build_object('path', p2, 'type', 'image/png', 'name', 'lamp-2.png')
            )
        ),
        ARRAY[lamp_item_id]
    );

    -- Tab 1 commits: rename to Lamp changed, €99, delete 2nd PNG, unlink Lamp
    PERFORM public.save_personal_receipt(
        lamp_receipt_id,
        jsonb_build_object(
            'expected_revision', 1,
            'expected_item_ids', jsonb_build_array(lamp_item_id::text),
            'receipt_name', 'Lamp changed',
            'store_name', 'IKEA',
            'amount', 99,
            'purchase_date', '2026-12-01',
            'currency', 'EUR',
            'file_path', p1,
            'file_url', 'https://example.test/lamp-1.png',
            'file_type', 'image/png',
            'attachments', jsonb_build_array(
                jsonb_build_object('path', p1, 'type', 'image/png', 'name', 'lamp-1.png')
            )
        ),
        ARRAY[]::bigint[]
    );

    -- Tab 2 submits stale form (expected_revision = 1)
    BEGIN
        PERFORM public.save_personal_receipt(
            lamp_receipt_id,
            jsonb_build_object(
                'expected_revision', 1,
                'expected_item_ids', jsonb_build_array(lamp_item_id::text),
                'receipt_name', 'Lamp stale overwrite',
                'store_name', 'IKEA',
                'amount', 23,
                'purchase_date', '2026-12-01',
                'currency', 'EUR',
                'file_path', p1,
                'file_url', 'https://example.test/lamp-1.png',
                'file_type', 'image/png',
                'attachments', jsonb_build_array(
                    jsonb_build_object('path', p1, 'type', 'image/png', 'name', 'lamp-1.png'),
                    jsonb_build_object('path', p2, 'type', 'image/png', 'name', 'lamp-2.png')
                )
            ),
            ARRAY[lamp_item_id]
        );
    EXCEPTION WHEN raise_exception THEN
        IF SQLERRM = 'RECEIPT_VERSION_CONFLICT' THEN
            tab2_conflict := true;
        ELSE
            RAISE;
        END IF;
    END;

    ASSERT tab2_conflict, 'Tab 2 stale submit must fail with RECEIPT_VERSION_CONFLICT';
    ASSERT (SELECT receipt_name = 'Lamp changed' AND amount = 99 AND revision = 2
               AND item_id IS NULL AND jsonb_array_length(attachments) = 1
            FROM public.receipts WHERE id = lamp_receipt_id),
        'Tab 1 saved data and single PNG must remain intact after Tab 2 conflict';
    ASSERT (SELECT count(*) = 0 FROM public.receipt_item_links WHERE receipt_id = lamp_receipt_id),
        'Lamp unlink from Tab 1 must remain intact after Tab 2 conflict';
END $$;
RESET ROLE;
ROLLBACK;
