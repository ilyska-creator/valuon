-- Apply before deploying the client. Unversioned edits fail closed, creates stay compatible.
ALTER TABLE public.receipts ADD COLUMN revision bigint NOT NULL DEFAULT 1;

CREATE FUNCTION public.bump_personal_receipt_revision()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
    NEW.revision := OLD.revision + 1;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.bump_personal_receipt_revision() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER bump_personal_receipt_revision BEFORE UPDATE ON public.receipts
FOR EACH ROW EXECUTE FUNCTION public.bump_personal_receipt_revision();

CREATE OR REPLACE FUNCTION public.save_personal_receipt(
    p_receipt_id uuid, p_receipt jsonb, p_item_ids bigint[]
) RETURNS uuid
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
    owner_id uuid := auth.uid();
    saved_id uuid;
    r public.receipts;
    current_revision bigint;
    primary_item bigint;
    expected_ids bigint[];
    actual_ids bigint[];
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
        IF p_receipt->>'expected_revision' IS NULL
           OR jsonb_typeof(p_receipt->'expected_item_ids') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'RECEIPT_VERSION_REQUIRED';
        END IF;
        expected_ids := ARRAY(
            SELECT DISTINCT v::bigint FROM jsonb_array_elements_text(p_receipt->'expected_item_ids') v
            ORDER BY 1
        );

        -- Take item locks before the receipt, in the same order as FK cascades.
        PERFORM 1 FROM public.items
        WHERE user_id = owner_id AND id = ANY(expected_ids || p_item_ids)
        ORDER BY id FOR KEY SHARE;

        SELECT revision, item_id INTO current_revision, primary_item
        FROM public.receipts WHERE id = p_receipt_id AND user_id = owner_id FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'RECEIPT_NOT_AVAILABLE';
        END IF;
        IF current_revision <> (p_receipt->>'expected_revision')::bigint THEN
            RAISE EXCEPTION 'RECEIPT_VERSION_CONFLICT';
        END IF;

        -- Compare the exact links being replaced, including legacy primary-only receipts.
        -- On conflict the exception rolls back the DELETE together with the whole RPC.
        WITH removed AS (
            DELETE FROM public.receipt_item_links
            WHERE receipt_id = p_receipt_id AND user_id = owner_id RETURNING item_id
        )
        SELECT ARRAY(SELECT item_id FROM removed
                     UNION SELECT primary_item WHERE primary_item IS NOT NULL
                     ORDER BY 1) INTO actual_ids;
        IF actual_ids IS DISTINCT FROM expected_ids THEN
            RAISE EXCEPTION 'RECEIPT_VERSION_CONFLICT';
        END IF;

        UPDATE public.receipts AS old SET
            item_id = p_item_ids[1], receipt_name = r.receipt_name,
            store_name = r.store_name, amount = r.amount, purchase_date = r.purchase_date,
            currency = r.currency, file_path = r.file_path,
            file_url = coalesce(r.file_url, old.file_url),
            file_type = r.file_type, attachments = r.attachments
        WHERE old.id = p_receipt_id AND old.user_id = owner_id
        RETURNING old.id INTO STRICT saved_id;
    END IF;

    INSERT INTO public.receipt_item_links(receipt_id, item_id, user_id)
    SELECT saved_id, item, owner_id FROM unnest(p_item_ids) AS item;
    RETURN saved_id;
END;
$$;

REVOKE ALL ON FUNCTION public.save_personal_receipt(uuid,jsonb,bigint[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_personal_receipt(uuid,jsonb,bigint[]) TO authenticated;
