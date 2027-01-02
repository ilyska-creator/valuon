-- Founder audit fixes:
-- 1. Fix partially_refunded status typo ('partial_refund' -> 'partially_refunded')
--    and align week2_active_days timezone to 'Europe/London' in founder_shop_pilot_metrics.
-- 2. Add covering partial index on founder_prospects(shop_id) for FK deletes/joins.

CREATE INDEX IF NOT EXISTS idx_founder_prospects_shop_id
    ON public.founder_prospects (shop_id)
    WHERE shop_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.founder_shop_pilot_metrics(p_shop_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
    v_shop record;
    v_first_at timestamptz;
    v_last_at timestamptz;
    v_total integer := 0;
    v_active integer := 0;
    v_refunded integer := 0;
    v_last_7d integer := 0;
    v_last_30d integer := 0;
    v_first_7d integer := 0;
    v_week2_count integer := 0;
    v_week2_days integer := 0;
    v_claimed_total integer := 0;
    v_mature_7d integer := 0;
    v_claimed_7d integer := 0;
    v_opened_7d integer := 0;
    v_refund_events integer := 0;
    v_products_count integer := 0;
BEGIN
    IF p_shop_id IS NULL THEN
        RETURN NULL;
    END IF;

    SELECT id, shop_name, contact_email, country, currency, plan, created_at
      INTO v_shop
      FROM public.shops
     WHERE id = p_shop_id;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    SELECT
        min(created_at),
        max(created_at),
        count(*)::integer,
        count(*) FILTER (WHERE lifecycle_status = 'active')::integer,
        count(*) FILTER (WHERE lifecycle_status IN ('partially_refunded', 'refunded', 'voided'))::integer,
        count(*) FILTER (WHERE created_at >= now() - interval '7 days')::integer,
        count(*) FILTER (WHERE created_at >= now() - interval '30 days')::integer,
        count(*) FILTER (WHERE customer_user_id IS NOT NULL OR claimed_at IS NOT NULL)::integer,
        count(*) FILTER (WHERE created_at <= now() - interval '7 days')::integer,
        count(*) FILTER (
            WHERE created_at <= now() - interval '7 days'
              AND (
                  (claimed_at IS NOT NULL AND claimed_at <= created_at + interval '7 days')
                  OR (claimed_at IS NULL AND customer_user_id IS NOT NULL)
              )
        )::integer
      INTO
        v_first_at,
        v_last_at,
        v_total,
        v_active,
        v_refunded,
        v_last_7d,
        v_last_30d,
        v_claimed_total,
        v_mature_7d,
        v_claimed_7d
      FROM public.business_receipts
     WHERE shop_id = p_shop_id;

    IF v_first_at IS NOT NULL THEN
        SELECT
            count(*) FILTER (
                WHERE created_at >= v_first_at
                  AND created_at < v_first_at + interval '7 days'
            )::integer,
            count(*) FILTER (
                WHERE created_at >= v_first_at + interval '7 days'
                  AND created_at < v_first_at + interval '14 days'
            )::integer,
            count(DISTINCT (created_at AT TIME ZONE 'Europe/London')::date) FILTER (
                WHERE created_at >= v_first_at + interval '7 days'
                  AND created_at < v_first_at + interval '14 days'
            )::integer
          INTO v_first_7d, v_week2_count, v_week2_days
          FROM public.business_receipts
         WHERE shop_id = p_shop_id;

        SELECT count(DISTINCT br.id)::integer
          INTO v_opened_7d
          FROM public.business_receipts br
         WHERE br.shop_id = p_shop_id
           AND br.created_at <= now() - interval '7 days'
           AND EXISTS (
               SELECT 1
                 FROM public.verify_attempts va
                WHERE va.was_valid = true
                  AND va.created_at >= br.created_at
                  AND va.created_at <= br.created_at + interval '7 days'
                  AND (
                      (br.fiscal_hash IS NOT NULL AND va.fiscal_hash = br.fiscal_hash)
                      OR (br.short_code IS NOT NULL AND va.fiscal_hash = 'r:' || br.short_code)
                  )
           );
    END IF;

    SELECT count(*)::integer
      INTO v_refund_events
      FROM public.receipt_events re
      JOIN public.business_receipts br ON br.id = re.receipt_id
     WHERE br.shop_id = p_shop_id;

    SELECT count(*)::integer
      INTO v_products_count
      FROM public.shop_products sp
     WHERE sp.shop_id = p_shop_id
       AND sp.is_active = true;

    RETURN jsonb_build_object(
        'shop_id', v_shop.id,
        'shop_name', v_shop.shop_name,
        'contact_email', v_shop.contact_email,
        'country', v_shop.country,
        'currency', v_shop.currency,
        'plan', v_shop.plan,
        'shop_created_at', v_shop.created_at,
        'first_receipt_at', v_first_at,
        'last_receipt_at', v_last_at,
        'total_receipts', v_total,
        'active_receipts', v_active,
        'refunded_or_voided_receipts', v_refunded,
        'receipts_last_7d', v_last_7d,
        'receipts_last_30d', v_last_30d,
        'first_7d_receipts', v_first_7d,
        'activated_5_plus', (v_first_7d >= 5),
        'week2_receipts', v_week2_count,
        'week2_active_days', v_week2_days,
        'week2_repeat_met', (v_week2_count >= 10 AND v_week2_days >= 3),
        'claimed_total', v_claimed_total,
        'mature_7d_receipts', v_mature_7d,
        'opened_within_7d', v_opened_7d,
        'open_rate_7d_pct', CASE WHEN v_mature_7d > 0 THEN round((v_opened_7d::numeric * 100.0) / v_mature_7d, 1) ELSE NULL END,
        'claimed_within_7d', v_claimed_7d,
        'claim_rate_7d_pct', CASE WHEN v_mature_7d > 0 THEN round((v_claimed_7d::numeric * 100.0) / v_mature_7d, 1) ELSE NULL END,
        'refund_events_count', v_refund_events,
        'products_count', v_products_count
    );
END;
$$;
REVOKE ALL ON FUNCTION public.founder_shop_pilot_metrics(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.founder_shop_pilot_metrics(uuid) TO service_role;
