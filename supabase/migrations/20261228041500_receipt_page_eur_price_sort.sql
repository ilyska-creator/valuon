-- Align server-side price sorting and cursor pagination in buyer_receipt_page
-- and personal_receipt_page_v2 with the client's EUR-normalized comparison
-- (APPROX_EUR_RATES in js/receipts.js), so mixed-currency receipts never jump
-- across page boundaries when loading more pages.

CREATE OR REPLACE FUNCTION public.receipt_comparable_eur(
    p_amount numeric,
    p_currency text
)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $function$
SELECT CASE
    WHEN p_amount IS NULL OR p_amount <= 0 THEN NULL
    ELSE p_amount * CASE upper(coalesce(nullif(trim(p_currency), ''), 'EUR'))
        WHEN 'EUR' THEN 1::numeric
        WHEN 'USD' THEN 0.92::numeric
        WHEN 'GBP' THEN 1.17::numeric
        WHEN 'CHF' THEN 1.06::numeric
        WHEN 'PLN' THEN 0.23::numeric
        WHEN 'SEK' THEN 0.088::numeric
        WHEN 'NOK' THEN 0.086::numeric
        WHEN 'DKK' THEN 0.134::numeric
        WHEN 'CZK' THEN 0.04::numeric
        WHEN 'HUF' THEN 0.0025::numeric
        WHEN 'RON' THEN 0.2::numeric
        WHEN 'BGN' THEN 0.51::numeric
        WHEN 'RSD' THEN 0.0085::numeric
        WHEN 'RUB' THEN 0.01::numeric
        WHEN 'UAH' THEN 0.022::numeric
        WHEN 'KZT' THEN 0.0019::numeric
        WHEN 'BYN' THEN 0.28::numeric
        WHEN 'GEL' THEN 0.34::numeric
        WHEN 'AMD' THEN 0.0024::numeric
        WHEN 'AZN' THEN 0.54::numeric
        WHEN 'UZS' THEN 0.000072::numeric
        WHEN 'MDL' THEN 0.052::numeric
        WHEN 'KGS' THEN 0.0105::numeric
        WHEN 'TRY' THEN 0.026::numeric
        WHEN 'JPY' THEN 0.006::numeric
        WHEN 'CNY' THEN 0.13::numeric
        WHEN 'KRW' THEN 0.00067::numeric
        WHEN 'INR' THEN 0.011::numeric
        WHEN 'THB' THEN 0.027::numeric
        WHEN 'VND' THEN 0.000036::numeric
        WHEN 'IDR' THEN 0.000058::numeric
        WHEN 'MYR' THEN 0.21::numeric
        WHEN 'PHP' THEN 0.016::numeric
        WHEN 'CAD' THEN 0.66::numeric
        WHEN 'AUD' THEN 0.60::numeric
        WHEN 'NZD' THEN 0.54::numeric
        WHEN 'AED' THEN 0.25::numeric
        WHEN 'SAR' THEN 0.25::numeric
        WHEN 'QAR' THEN 0.25::numeric
        WHEN 'ILS' THEN 0.25::numeric
        WHEN 'EGP' THEN 0.019::numeric
        WHEN 'ZAR' THEN 0.05::numeric
        WHEN 'BRL' THEN 0.16::numeric
        WHEN 'MXN' THEN 0.046::numeric
        WHEN 'CLP' THEN 0.00095::numeric
        WHEN 'COP' THEN 0.00022::numeric
        WHEN 'PEN' THEN 0.25::numeric
        WHEN 'ISK' THEN 0.0066::numeric
        ELSE 1::numeric
    END
END
$function$;

REVOKE ALL ON FUNCTION public.receipt_comparable_eur(numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.receipt_comparable_eur(numeric, text) TO authenticated;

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
        CASE
            WHEN amount>0 AND p_sort='price_asc' THEN public.receipt_comparable_eur(amount, currency)
            WHEN amount>0 AND p_sort='price_desc' THEN -public.receipt_comparable_eur(amount, currency)
            ELSE 0
        END AS price,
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

REVOKE ALL ON FUNCTION public.buyer_receipt_page(text, text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.buyer_receipt_page(text, text, text, jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.personal_receipt_page_v2(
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
    SELECT r.id, r.created_at, coalesce(r.currency,i.currency) AS currency,
        coalesce(r.purchase_date, i.purchase_date)::timestamp AT TIME ZONE (SELECT name FROM tz) AS purchased,
        coalesce(r.amount,i.price) AS amount,
        (coalesce(p_search,'') = '' OR
         strpos(lower(r.receipt_name),lower(p_search))>0 OR strpos(lower(r.store_name),lower(p_search))>0 OR
         strpos(lower(i.name),lower(p_search))>0 OR strpos(lower(i.store_name),lower(p_search))>0 OR
         EXISTS (SELECT FROM public.receipt_item_links l JOIN public.items k ON k.id=l.item_id
            WHERE l.receipt_id=r.id AND (strpos(lower(k.name),lower(p_search))>0 OR strpos(lower(k.store_name),lower(p_search))>0))
        ) AS matches
    FROM public.receipts r LEFT JOIN public.items i ON i.id=coalesce(r.item_id,
        (SELECT l.item_id FROM public.receipt_item_links l WHERE l.receipt_id=r.id ORDER BY l.item_id LIMIT 1))
    WHERE r.user_id=(SELECT auth.uid())
), filtered AS (
    SELECT id, currency, amount,
        CASE (coalesce(purchased,created_at) AT TIME ZONE (SELECT name FROM tz))::date
            WHEN (now() AT TIME ZONE (SELECT name FROM tz))::date THEN 'today'
            WHEN (now() AT TIME ZONE (SELECT name FROM tz))::date - 1 THEN 'yesterday'
            ELSE coalesce(to_char(coalesce(purchased,created_at) AT TIME ZONE (SELECT name FROM tz),'YYYY-MM'),'nodate')
        END AS month,
        CASE WHEN p_sort IN ('price_asc','price_desc') AND coalesce(amount,0)<=0 THEN 1 ELSE 0 END AS missing,
        CASE
            WHEN amount>0 AND p_sort='price_asc' THEN public.receipt_comparable_eur(amount, currency)
            WHEN amount>0 AND p_sort='price_desc' THEN -public.receipt_comparable_eur(amount, currency)
            ELSE 0
        END AS price,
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
$function$;

REVOKE ALL ON FUNCTION public.personal_receipt_page_v2(text, text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.personal_receipt_page_v2(text, text, text, jsonb) TO authenticated;
