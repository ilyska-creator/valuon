CREATE OR REPLACE FUNCTION public.save_personal_receipt(
    p_receipt_id uuid, p_receipt jsonb, p_item_ids bigint[]
) RETURNS uuid
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
    owner_id uuid := auth.uid();
    saved_id uuid;
    r public.receipts;
BEGIN
    IF owner_id IS NULL OR p_item_ids IS NULL THEN
        RAISE EXCEPTION 'Missing receipt owner or item list';
    END IF;
    r := jsonb_populate_record(NULL::public.receipts, p_receipt);
    IF coalesce(jsonb_array_length(r.attachments), 0) = 0
       OR r.file_path IS DISTINCT FROM r.attachments->0->>'path'
       OR EXISTS (SELECT FROM jsonb_array_elements(r.attachments) a
                  WHERE split_part(a->>'path', '/', 1) IS DISTINCT FROM owner_id::text)
    THEN
        RAISE EXCEPTION 'Invalid receipt attachments';
    END IF;

    IF p_receipt_id IS NULL THEN
        INSERT INTO public.receipts(user_id, item_id, receipt_name, store_name, amount,
            purchase_date, currency, file_path, file_url, file_type, attachments)
        VALUES (owner_id, p_item_ids[1], r.receipt_name, r.store_name, r.amount,
            r.purchase_date, r.currency, r.file_path, r.file_url, r.file_type, r.attachments)
        RETURNING id INTO STRICT saved_id;
    ELSE
        UPDATE public.receipts AS old SET
            item_id = p_item_ids[1], receipt_name = r.receipt_name,
            store_name = r.store_name, amount = r.amount, purchase_date = r.purchase_date,
            currency = r.currency, file_path = r.file_path,
            file_url = coalesce(r.file_url, old.file_url),
            file_type = r.file_type, attachments = r.attachments
        WHERE old.id = p_receipt_id AND old.user_id = owner_id
        RETURNING old.id INTO STRICT saved_id;

        DELETE FROM public.receipt_item_links
        WHERE receipt_id = saved_id AND user_id = owner_id;
    END IF;

    INSERT INTO public.receipt_item_links(receipt_id, item_id, user_id)
    SELECT saved_id, item, owner_id FROM unnest(p_item_ids) AS item;
    RETURN saved_id;
END;
$$;

REVOKE ALL ON FUNCTION public.save_personal_receipt(uuid,jsonb,bigint[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_personal_receipt(uuid,jsonb,bigint[]) TO authenticated;
