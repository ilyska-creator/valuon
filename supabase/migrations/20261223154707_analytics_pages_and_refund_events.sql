CREATE OR REPLACE FUNCTION public.get_shop_analytics_at(p_shop_id uuid, p_period text, p_tz text, p_offset integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
    v_tz text := COALESCE(NULLIF(trim(p_tz), ''), 'UTC');
    v_now date;
    v_cur_start date;
    v_cur_end date;
    v_prev_start date;
    v_prev_end date;
    v_is_year boolean := (p_period = 'year');

    v_total_count bigint := 0;
    v_active_filter_count bigint := 0;
    v_closed_filter_count bigint := 0;
    v_pending_count bigint := 0;
    v_revenue_count bigint := 0;
    v_total_revenue numeric := 0;
    v_prev_count bigint := 0;
    v_prev_total numeric := 0;
    v_prev_buckets jsonb;
    v_buckets jsonb := '{}'::jsonb;

    v_period_count bigint := 0;
    v_gross_issued numeric := 0;
    v_refunded_total numeric := 0;
    v_refunded_count bigint := 0;
    v_top_items jsonb := '[]'::jsonb;
    v_payments jsonb := '[]'::jsonb;
    v_registers jsonb := '[]'::jsonb;
BEGIN
    BEGIN
        v_now := (now() AT TIME ZONE v_tz)::date;
    EXCEPTION WHEN OTHERS THEN
        v_tz := 'UTC';
        v_now := (now() AT TIME ZONE 'UTC')::date;
    END;

    IF p_offset IS NULL OR p_offset > 0 OR p_period NOT IN ('week','month','year') THEN
        RAISE EXCEPTION 'Invalid period';
    END IF;
    v_now := (date_trunc(p_period, v_now::timestamp) + CASE p_period
        WHEN 'week' THEN make_interval(weeks => p_offset)
        WHEN 'month' THEN make_interval(months => p_offset)
        ELSE make_interval(years => p_offset) END)::date;

    IF p_period = 'year' THEN
        v_cur_start := date_trunc('year', v_now)::date;
        v_cur_end := (v_cur_start + interval '1 year - 1 day')::date;
        v_prev_start := (v_cur_start - interval '1 year')::date;
        v_prev_end := (v_cur_start - interval '1 day')::date;
    ELSIF p_period = 'month' THEN
        v_cur_start := date_trunc('month', v_now)::date;
        v_cur_end := (v_cur_start + interval '1 month - 1 day')::date;
        v_prev_start := (v_cur_start - interval '1 month')::date;
        v_prev_end := (v_cur_start - interval '1 day')::date;
    ELSE
        v_cur_start := date_trunc('week', v_now)::date;
        v_cur_end := (v_cur_start + 6);
        v_prev_start := (v_cur_start - 7);
        v_prev_end := (v_cur_start - 1);
    END IF;

    SELECT
        count(*),
        count(*) FILTER (WHERE COALESCE(lifecycle_status, 'active') = 'active'),
        count(*) FILTER (WHERE COALESCE(lifecycle_status, 'active') IN ('partially_refunded', 'refunded', 'voided')),
        count(*) FILTER (WHERE COALESCE(lifecycle_status, 'active') NOT IN ('refunded', 'voided') AND status = 'pending'),
        count(*) FILTER (WHERE COALESCE(lifecycle_status, 'active') NOT IN ('refunded', 'voided')),
        COALESCE(ROUND(SUM(
            CASE
                WHEN COALESCE(lifecycle_status, 'active') NOT IN ('refunded', 'voided')
                THEN GREATEST(0, COALESCE(gross_total, 0) - COALESCE(refunded_amount, 0))
                ELSE 0
            END
        )::numeric, 2), 0)
    INTO
        v_total_count,
        v_active_filter_count,
        v_closed_filter_count,
        v_pending_count,
        v_revenue_count,
        v_total_revenue
    FROM public.business_receipts
    WHERE shop_id = p_shop_id;

    SELECT COALESCE(
        jsonb_object_agg(bucket_key, jsonb_build_object('count', cnt, 'total', tot)),
        '{}'::jsonb
    )
    INTO v_buckets
    FROM (
        SELECT
            CASE
                WHEN v_is_year THEN to_char((purchase_date AT TIME ZONE v_tz), 'YYYY-MM')
                ELSE to_char((purchase_date AT TIME ZONE v_tz), 'YYYY-MM-DD')
            END AS bucket_key,
            count(*)::int AS cnt,
            ROUND(SUM(GREATEST(0, COALESCE(gross_total, 0) - COALESCE(refunded_amount, 0)))::numeric, 2) AS tot
        FROM public.business_receipts
        WHERE shop_id = p_shop_id
          AND purchase_date IS NOT NULL
          AND COALESCE(lifecycle_status, 'active') NOT IN ('refunded', 'voided')
          AND (purchase_date AT TIME ZONE v_tz)::date BETWEEN v_cur_start AND v_cur_end
        GROUP BY 1
    ) sub;

    SELECT COALESCE(
        jsonb_object_agg(bucket_key, jsonb_build_object('count', cnt, 'total', tot)),
        '{}'::jsonb
    )
    INTO v_prev_buckets
    FROM (
        SELECT
            CASE
                WHEN v_is_year THEN to_char((purchase_date AT TIME ZONE v_tz), 'YYYY-MM')
                ELSE to_char((purchase_date AT TIME ZONE v_tz), 'YYYY-MM-DD')
            END AS bucket_key,
            count(*)::int AS cnt,
            ROUND(SUM(GREATEST(0, COALESCE(gross_total, 0) - COALESCE(refunded_amount, 0)))::numeric, 2) AS tot
        FROM public.business_receipts
        WHERE shop_id = p_shop_id
          AND purchase_date IS NOT NULL
          AND COALESCE(lifecycle_status, 'active') NOT IN ('refunded', 'voided')
          AND (purchase_date AT TIME ZONE v_tz)::date BETWEEN v_prev_start AND v_prev_end
        GROUP BY 1
    ) sub;

    SELECT
        count(*),
        COALESCE(ROUND(SUM(GREATEST(0, COALESCE(gross_total, 0) - COALESCE(refunded_amount, 0)))::numeric, 2), 0)
    INTO v_prev_count, v_prev_total
    FROM public.business_receipts
    WHERE shop_id = p_shop_id
      AND purchase_date IS NOT NULL
      AND COALESCE(lifecycle_status, 'active') NOT IN ('refunded', 'voided')
      AND (purchase_date AT TIME ZONE v_tz)::date BETWEEN v_prev_start AND v_prev_end;

    SELECT
        count(*),
        COALESCE(ROUND(SUM(COALESCE(gross_total, 0))::numeric, 2), 0),
        COALESCE(ROUND(SUM(
            CASE
                WHEN COALESCE(lifecycle_status, 'active') IN ('voided', 'refunded') THEN COALESCE(gross_total, 0)
                WHEN COALESCE(lifecycle_status, 'active') = 'partially_refunded'
                    THEN LEAST(COALESCE(gross_total, 0), GREATEST(0, COALESCE(refunded_amount, 0)))
                ELSE 0
            END
        )::numeric, 2), 0),
        count(*) FILTER (
            WHERE COALESCE(lifecycle_status, 'active') IN ('voided', 'refunded')
               OR (COALESCE(lifecycle_status, 'active') = 'partially_refunded' AND COALESCE(refunded_amount, 0) > 0)
        )
    INTO v_period_count, v_gross_issued, v_refunded_total, v_refunded_count
    FROM public.business_receipts
    WHERE shop_id = p_shop_id
      AND purchase_date IS NOT NULL
      AND (purchase_date AT TIME ZONE v_tz)::date BETWEEN v_cur_start AND v_cur_end;

    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object(
                'name', item_label,
                'qty', total_qty,
                'revenue', total_rev,
                'is_service', is_service
            )
            ORDER BY total_rev DESC, total_qty DESC
        ),
        '[]'::jsonb
    )
    INTO v_top_items
    FROM (
        SELECT
            MIN(btrim(ri.item_name)) AS item_label,
            SUM(GREATEST(0, COALESCE(ri.qty, 1) - COALESCE(ri.refunded_qty, 0)))::int AS total_qty,
            ROUND(SUM(
                CASE
                    WHEN COALESCE(ri.qty, 1) > 0 THEN
                        COALESCE(ri.gross_total, 0)
                        * GREATEST(0, COALESCE(ri.qty, 1) - COALESCE(ri.refunded_qty, 0))::numeric
                        / COALESCE(ri.qty, 1)::numeric
                    ELSE 0
                END
            )::numeric, 2) AS total_rev,
            BOOL_OR(ri.item_kind = 'service') AS is_service
        FROM public.receipt_items ri
        JOIN public.business_receipts br ON br.id = ri.receipt_id
        WHERE br.shop_id = p_shop_id
          AND br.purchase_date IS NOT NULL
          AND COALESCE(br.lifecycle_status, 'active') NOT IN ('refunded', 'voided')
          AND (br.purchase_date AT TIME ZONE v_tz)::date BETWEEN v_cur_start AND v_cur_end
          AND NULLIF(btrim(ri.item_name), '') IS NOT NULL
          AND GREATEST(0, COALESCE(ri.qty, 1) - COALESCE(ri.refunded_qty, 0)) > 0
        GROUP BY lower(btrim(ri.item_name))
        ORDER BY total_rev DESC, total_qty DESC
        LIMIT 5
    ) top_sub;

    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object('method', norm_method, 'revenue', rev, 'count', cnt)
            ORDER BY rev DESC
        ),
        '[]'::jsonb
    )
    INTO v_payments
    FROM (
        SELECT
            CASE lower(btrim(COALESCE(payment_method, 'other')))
                WHEN 'card' THEN 'card'
                WHEN 'cash' THEN 'cash'
                WHEN 'online' THEN 'online'
                WHEN 'transfer' THEN 'transfer'
                WHEN 'bank_transfer' THEN 'transfer'
                ELSE 'other'
            END AS norm_method,
            ROUND(SUM(GREATEST(0, COALESCE(gross_total, 0) - COALESCE(refunded_amount, 0)))::numeric, 2) AS rev,
            count(*)::int AS cnt
        FROM public.business_receipts
        WHERE shop_id = p_shop_id
          AND purchase_date IS NOT NULL
          AND COALESCE(lifecycle_status, 'active') NOT IN ('refunded', 'voided')
          AND (purchase_date AT TIME ZONE v_tz)::date BETWEEN v_cur_start AND v_cur_end
          AND GREATEST(0, COALESCE(gross_total, 0) - COALESCE(refunded_amount, 0)) > 0
        GROUP BY 1
    ) pay_sub;

    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object('serial', reg_serial, 'revenue', rev, 'count', cnt)
            ORDER BY rev DESC
        ),
        '[]'::jsonb
    )
    INTO v_registers
    FROM (
        SELECT
            COALESCE(NULLIF(btrim(pos_serial), ''), '') AS reg_serial,
            ROUND(SUM(GREATEST(0, COALESCE(gross_total, 0) - COALESCE(refunded_amount, 0)))::numeric, 2) AS rev,
            count(*)::int AS cnt
        FROM public.business_receipts
        WHERE shop_id = p_shop_id
          AND purchase_date IS NOT NULL
          AND COALESCE(lifecycle_status, 'active') NOT IN ('refunded', 'voided')
          AND (purchase_date AT TIME ZONE v_tz)::date BETWEEN v_cur_start AND v_cur_end
          AND GREATEST(0, COALESCE(gross_total, 0) - COALESCE(refunded_amount, 0)) > 0
        GROUP BY 1
        ORDER BY rev DESC
        LIMIT 6
    ) reg_sub;

    RETURN jsonb_build_object(
        'total_count', v_total_count,
        'active_filter_count', v_active_filter_count,
        'closed_filter_count', v_closed_filter_count,
        'pending_count', v_pending_count,
        'revenue_count', v_revenue_count,
        'total_revenue', v_total_revenue,
        'avg_receipt', CASE WHEN v_revenue_count > 0 THEN ROUND(v_total_revenue / v_revenue_count, 2) ELSE 0 END,
        'prev_count', v_prev_count,
        'prev_total', v_prev_total,
        'buckets', v_buckets,
        'prev_buckets', v_prev_buckets,
        'insights', jsonb_build_object(
            'period_count', v_period_count,
            'gross_issued', v_gross_issued,
            'refunded_total', v_refunded_total,
            'refunded_count', v_refunded_count,
            'top_items', v_top_items,
            'payments', v_payments,
            'registers', v_registers
        )
    );
END;
$function$;
REVOKE ALL ON FUNCTION public.get_shop_analytics_at(uuid,text,text,integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_shop_analytics_at(uuid,text,text,integer) TO authenticated;

-- Stable ordering across equal dates and prices. Keep the aggregate independent of the page.
CREATE INDEX IF NOT EXISTS receipts_owner_created_id_idx ON public.receipts(user_id,created_at DESC,id DESC);
CREATE FUNCTION public.personal_receipt_page(p_search text, p_sort text, p_tz text, p_cursor jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
WITH base AS (
    SELECT r.id, r.created_at, r.currency,
        coalesce(r.purchase_date, i.purchase_date)::timestamp AT TIME ZONE p_tz AS purchased,
        coalesce(r.amount,i.price) AS amount,
        (coalesce(p_search,'') = '' OR
         strpos(lower(r.receipt_name),lower(p_search))>0 OR strpos(lower(r.store_name),lower(p_search))>0 OR
         strpos(lower(i.name),lower(p_search))>0 OR strpos(lower(i.store_name),lower(p_search))>0 OR
         EXISTS (SELECT FROM public.receipt_item_links l JOIN public.items k ON k.id=l.item_id
            WHERE l.receipt_id=r.id AND (strpos(lower(k.name),lower(p_search))>0 OR strpos(lower(k.store_name),lower(p_search))>0))
        ) AS matches
    FROM public.receipts r LEFT JOIN public.items i ON i.id=r.item_id
    WHERE r.user_id=(SELECT auth.uid())
), filtered AS (
    SELECT id, currency, amount,
        coalesce(to_char(coalesce(purchased,created_at) AT TIME ZONE p_tz,'YYYY-MM'),'nodate') AS month,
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
        'items', (SELECT to_jsonb(i) FROM (SELECT id,name,price,purchase_date,store_name,currency FROM public.items WHERE id=r.item_id) i),
        'receipt_item_links', coalesce((SELECT jsonb_agg(jsonb_build_object('item_id',l.item_id,'items',
            jsonb_build_object('id',k.id,'name',k.name,'price',k.price,'purchase_date',k.purchase_date,
            'store_name',k.store_name,'currency',k.currency)) ORDER BY (l.item_id=r.item_id) DESC,l.item_id)
            FROM public.receipt_item_links l JOIN public.items k ON k.id=l.item_id WHERE l.receipt_id=r.id),'[]'::jsonb)
        ) AS receipt
    FROM (SELECT * FROM page ORDER BY missing,price,stamp,id LIMIT 20) p JOIN public.receipts r ON r.id=p.id
)
SELECT jsonb_build_object(
    'total',(SELECT count(*) FROM base),
    'matched',(SELECT count(*) FROM filtered),
    'months',coalesce((SELECT jsonb_agg(m) FROM months m),'[]'::jsonb),
    'more',(SELECT count(*)>20 FROM page),
    'rows',coalesce((SELECT jsonb_agg(to_jsonb(p) || jsonb_build_object('stamp',p.stamp::text)
        ORDER BY missing,price,stamp,id) FROM details p),'[]'::jsonb))
$$;
REVOKE ALL ON FUNCTION public.personal_receipt_page(text,text,text,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.personal_receipt_page(text,text,text,jsonb) TO authenticated;

-- One transaction owns both the WooCommerce event and the existing lifecycle change.
CREATE TABLE public.receipt_refund_events (
    receipt_id uuid NOT NULL REFERENCES public.business_receipts(id) ON DELETE CASCADE,
    event_id text NOT NULL CHECK (length(event_id) BETWEEN 1 AND 128),
    result jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(receipt_id,event_id)
);
ALTER TABLE public.receipt_refund_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.receipt_refund_events FROM PUBLIC, anon, authenticated;
CREATE FUNCTION public.api_refund_once(p_shop_id uuid,p_actor_id uuid,p_receipt_id uuid,
    p_reason text,p_items jsonb,p_event_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
    response jsonb;
BEGIN
    PERFORM 1 FROM public.business_receipts WHERE id=p_receipt_id AND shop_id=p_shop_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'RECEIPT_NOT_FOUND_OR_FORBIDDEN'; END IF;
    SELECT result INTO response FROM public.receipt_refund_events
        WHERE receipt_id=p_receipt_id AND event_id=p_event_id;
    IF FOUND THEN RETURN response || '{"idempotent_replay":true}'::jsonb; END IF;
    response := public.api_change_receipt_lifecycle(p_shop_id,p_actor_id,p_receipt_id,'refund',p_reason,p_items);
    INSERT INTO public.receipt_refund_events(receipt_id,event_id,result) VALUES(p_receipt_id,p_event_id,response);
    RETURN response;
END;
$$;
GRANT SELECT, INSERT ON public.receipt_refund_events TO service_role;
REVOKE ALL ON FUNCTION public.api_refund_once(uuid,uuid,uuid,text,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.api_refund_once(uuid,uuid,uuid,text,jsonb,text) TO service_role;
