-- Harden SQL functions and grants:
-- 1. Restore UTC timezone fallback in buyer_receipt_page (while preserving receipt_events).
-- 2. Block '..' / backslash path traversal segments in save_personal_receipt.
-- 3. Restrict get_shop_analytics and search_shop_receipt_ids execute privileges to authenticated.

CREATE OR REPLACE FUNCTION public.buyer_receipt_page(
    p_search text,
    p_sort text,
    p_tz text,
    p_cursor jsonb
)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
WITH tz AS (
    SELECT coalesce(
        (SELECT name FROM pg_catalog.pg_timezone_names WHERE name = p_tz LIMIT 1),
        'UTC'
    ) AS name
), base AS (
    SELECT r.id, r.created_at, r.currency, r.purchase_date AS purchased,
        CASE WHEN r.lifecycle_status IN ('voided','refunded') OR r.gross_total <= 0 THEN NULL
             WHEN r.lifecycle_status='partially_refunded' THEN nullif(greatest(0,round(r.gross_total-coalesce(r.refunded_amount,0),2)),0)
             ELSE r.gross_total END AS amount,
        (coalesce(p_search,'')='' OR strpos(lower(r.shop_name),lower(p_search))>0 OR
         strpos('#rcp-'||r.receipt_number::text,lower(p_search))>0 OR strpos(lower(r.pos_serial),lower(p_search))>0 OR
         EXISTS (SELECT FROM public.receipt_items i WHERE i.receipt_id=r.id AND strpos(lower(i.item_name),lower(p_search))>0)
        ) AS matches
    FROM public.business_receipts r
    WHERE (SELECT auth.uid()) IS NOT NULL AND (
        r.customer_user_id=(SELECT auth.uid()) OR
        (r.customer_user_id IS NULL AND (
            lower(trim(r.customer_email))=nullif(lower(trim((SELECT auth.jwt())->>'email')),'') OR
            r.customer_phone=(SELECT public.current_user_phone())
        ))
    )
), filtered AS (
    SELECT id, currency, amount,
        CASE (coalesce(purchased,created_at) AT TIME ZONE (SELECT name FROM tz))::date
            WHEN (now() AT TIME ZONE (SELECT name FROM tz))::date THEN 'today'
            WHEN (now() AT TIME ZONE (SELECT name FROM tz))::date - 1 THEN 'yesterday'
            ELSE coalesce(to_char(coalesce(purchased,created_at) AT TIME ZONE (SELECT name FROM tz),'YYYY-MM'),'nodate')
        END AS month,
        CASE WHEN p_sort IN ('price_asc','price_desc') AND coalesce(amount,0)<=0 THEN 1 ELSE 0 END AS missing,
        CASE WHEN amount>0 AND p_sort='price_asc' THEN amount WHEN amount>0 AND p_sort='price_desc' THEN -amount ELSE 0 END AS price,
        coalesce(extract(epoch from coalesce(purchased,created_at)),0) * CASE WHEN p_sort='oldest' THEN 1 ELSE -1 END AS stamp
    FROM base WHERE matches
), page AS (
    SELECT id,missing,price,stamp FROM filtered
    WHERE p_cursor IS NULL OR (missing,price,stamp,id) >
        ((p_cursor->>'missing')::int,(p_cursor->>'price')::numeric,(p_cursor->>'stamp')::numeric,(p_cursor->>'id')::uuid)
    ORDER BY missing,price,stamp,id LIMIT 21
), months AS (
    SELECT month,currency,count(*) AS n,count(*) FILTER(WHERE amount>0) AS paid,
           coalesce(sum(amount) FILTER(WHERE amount>0),0) AS amount
    FROM filtered GROUP BY month,currency
), details AS (
    SELECT p.*, to_jsonb(r) || jsonb_build_object(
        'receipt_items', coalesce((SELECT jsonb_agg(i ORDER BY i.sort_order,i.id)
            FROM public.receipt_items i WHERE i.receipt_id=r.id),'[]'::jsonb),
        'receipt_events', coalesce((SELECT jsonb_agg(jsonb_build_object(
            'id', e.id,
            'event_type', e.event_type,
            'reason', e.reason,
            'amount_delta', coalesce(e.amount_delta, 0),
            'pass_verified', coalesce(e.pass_verified, false),
            'created_at', e.created_at
        ) ORDER BY e.created_at ASC, e.id ASC)
            FROM public.receipt_events e
            WHERE e.receipt_id=r.id
              AND e.event_type IN ('partially_refunded','refunded','voided')),'[]'::jsonb)
        ) AS receipt
    FROM (SELECT * FROM page ORDER BY missing,price,stamp,id LIMIT 20) p JOIN public.business_receipts r ON r.id=p.id
)
SELECT jsonb_build_object(
    'total',(SELECT count(*) FROM base),
    'matched',(SELECT count(*) FROM filtered),
    'months',coalesce((SELECT jsonb_agg(m) FROM months m),'[]'::jsonb),
    'more',(SELECT count(*)>20 FROM page),
    'rows',coalesce((SELECT jsonb_agg(to_jsonb(p) || jsonb_build_object('stamp',p.stamp::text)
        ORDER BY missing,price,stamp,id) FROM details p),'[]'::jsonb))
$function$;

CREATE OR REPLACE FUNCTION public.save_personal_receipt(
    p_receipt_id uuid,
    p_receipt jsonb,
    p_item_ids bigint[]
)
RETURNS uuid
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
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
       OR EXISTS (
           SELECT FROM jsonb_array_elements(r.attachments) a
           WHERE split_part(a->>'path', '/', 1) IS DISTINCT FROM owner_id::text
              OR strpos(coalesce(a->>'path', ''), '..') > 0
              OR strpos(coalesce(a->>'path', ''), E'\\') > 0
       )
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
$function$;

REVOKE ALL ON FUNCTION public.get_shop_analytics(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_shop_analytics(uuid, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.search_shop_receipt_ids(uuid, text, text, timestamptz, timestamptz, text, uuid, integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_shop_receipt_ids(uuid, text, text, timestamptz, timestamptz, text, uuid, integer, integer) TO authenticated;
