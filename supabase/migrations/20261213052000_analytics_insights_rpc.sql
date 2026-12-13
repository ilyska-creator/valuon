-- Extend get_shop_analytics to return period-scoped insights (top items, payment methods, refund rate, registers)
-- across ALL receipts in the period (eliminating the 25-row ledger page limitation on the client).

CREATE OR REPLACE FUNCTION public.get_shop_analytics(
    p_shop_id uuid,
    p_period text DEFAULT 'week'::text,
    p_tz text DEFAULT 'UTC'::text
)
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

    -- 1) All-time KPIs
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

    -- 2) Chart buckets for current period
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

    -- 3) Previous period totals
    SELECT
        count(*),
        COALESCE(ROUND(SUM(GREATEST(0, COALESCE(gross_total, 0) - COALESCE(refunded_amount, 0)))::numeric, 2), 0)
    INTO v_prev_count, v_prev_total
    FROM public.business_receipts
    WHERE shop_id = p_shop_id
      AND purchase_date IS NOT NULL
      AND COALESCE(lifecycle_status, 'active') NOT IN ('refunded', 'voided')
      AND (purchase_date AT TIME ZONE v_tz)::date BETWEEN v_prev_start AND v_prev_end;

    -- 4) Period refund & gross summary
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

    -- 5) Top 5 products & services in period (active/partially_refunded receipts, net of refunded_qty)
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

    -- 6) Payment method breakdown (normalizing bank_transfer -> transfer)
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

    -- 7) Top 6 registers by revenue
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
