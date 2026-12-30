-- Founder cabinet support:
-- 1. Extend public.shop_leads with private founder notes, manual shop linking, and updated_at.
-- 2. Harden public.shop_leads privileges (service_role only, never anon/authenticated).
-- 3. Provide service_role-only RPCs for leads list/detail/update, manual shop search,
--    pricelist path lookup by lead ID, and UK repair pilot + platform analytics.
--    Never return ip_hash or raw pricelist_path in lead payloads.

ALTER TABLE public.shop_leads
    ADD COLUMN IF NOT EXISTS founder_notes text,
    ADD COLUMN IF NOT EXISTS linked_shop_id uuid REFERENCES public.shops(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS linked_at timestamptz,
    ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_shop_leads_source_status_created
    ON public.shop_leads (source, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_shop_leads_linked_shop_id
    ON public.shop_leads (linked_shop_id)
    WHERE linked_shop_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_verify_attempts_valid_hash_created
    ON public.verify_attempts (fiscal_hash, created_at)
    WHERE was_valid = true AND fiscal_hash IS NOT NULL;

-- Ensure RLS is enabled and direct table privileges are restricted to service_role
ALTER TABLE public.shop_leads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.shop_leads FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.shop_leads TO service_role;

-- Helper: escape LIKE wildcards safely
CREATE OR REPLACE FUNCTION public.founder_escape_like(p_input text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
    SELECT replace(replace(replace(coalesce(p_input, ''), '\', '\\'), '%', '\%'), '_', '\_');
$$;
REVOKE ALL ON FUNCTION public.founder_escape_like(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.founder_escape_like(text) TO service_role;

-- Helper: compute per-shop pilot metrics (UK Repair Pilot plan + receipt lifecycle)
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
        count(*) FILTER (WHERE lifecycle_status IN ('partial_refund', 'refunded', 'voided'))::integer,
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
            count(DISTINCT (created_at AT TIME ZONE 'UTC')::date) FILTER (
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

-- List leads (source = 'repair-shops') with search, status/linked filter, pagination.
-- Never returns ip_hash or pricelist_path.
CREATE OR REPLACE FUNCTION public.founder_list_leads(
    p_status text DEFAULT NULL,
    p_search text DEFAULT NULL,
    p_linked text DEFAULT 'all',
    p_page integer DEFAULT 1,
    p_page_size integer DEFAULT 25
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
    v_page integer := greatest(coalesce(p_page, 1), 1);
    v_size integer := least(greatest(coalesce(p_page_size, 25), 1), 100);
    v_offset integer := (v_page - 1) * v_size;
    v_status text := nullif(trim(coalesce(p_status, '')), '');
    v_linked text := lower(coalesce(nullif(trim(p_linked), ''), 'all'));
    v_search text := trim(coalesce(p_search, ''));
    v_like text := '%' || public.founder_escape_like(v_search) || '%';
    v_total integer := 0;
    v_items jsonb := '[]'::jsonb;
    v_counts jsonb;
BEGIN
    IF v_status = 'all' THEN
        v_status := NULL;
    END IF;

    SELECT jsonb_build_object(
        'all', count(*)::integer,
        'new', count(*) FILTER (WHERE status = 'new')::integer,
        'contacted', count(*) FILTER (WHERE status = 'contacted')::integer,
        'imported', count(*) FILTER (WHERE status = 'imported')::integer,
        'archived', count(*) FILTER (WHERE status = 'archived')::integer,
        'linked', count(*) FILTER (WHERE linked_shop_id IS NOT NULL)::integer,
        'with_pricelist', count(*) FILTER (WHERE pricelist_path IS NOT NULL AND btrim(pricelist_path) <> '')::integer
    )
      INTO v_counts
      FROM public.shop_leads
     WHERE source = 'repair-shops';

    SELECT count(*)::integer
      INTO v_total
      FROM public.shop_leads l
      LEFT JOIN public.shops s ON s.id = l.linked_shop_id
     WHERE l.source = 'repair-shops'
       AND (v_status IS NULL OR l.status = v_status)
       AND (
           v_linked = 'all'
           OR (v_linked = 'linked' AND l.linked_shop_id IS NOT NULL)
           OR (v_linked = 'unlinked' AND l.linked_shop_id IS NULL)
       )
       AND (
           v_search = ''
           OR l.shop_name ILIKE v_like ESCAPE '\'
           OR l.email ILIKE v_like ESCAPE '\'
           OR coalesce(l.notes, '') ILIKE v_like ESCAPE '\'
           OR coalesce(l.founder_notes, '') ILIKE v_like ESCAPE '\'
           OR coalesce(l.pricelist_name, '') ILIKE v_like ESCAPE '\'
           OR coalesce(s.shop_name, '') ILIKE v_like ESCAPE '\'
       );

    SELECT coalesce(jsonb_agg(row_obj ORDER BY created_at DESC, id DESC), '[]'::jsonb)
      INTO v_items
      FROM (
          SELECT
              l.created_at,
              l.id,
              jsonb_build_object(
                  'id', l.id,
                  'shop_name', l.shop_name,
                  'email', l.email,
                  'notes', l.notes,
                  'founder_notes', l.founder_notes,
                  'lang', l.lang,
                  'source', l.source,
                  'status', l.status,
                  'has_pricelist', (l.pricelist_path IS NOT NULL AND btrim(l.pricelist_path) <> ''),
                  'pricelist_name', l.pricelist_name,
                  'linked_shop_id', l.linked_shop_id,
                  'linked_at', l.linked_at,
                  'created_at', l.created_at,
                  'updated_at', l.updated_at,
                  'pilot', CASE
                      WHEN l.linked_shop_id IS NOT NULL
                      THEN public.founder_shop_pilot_metrics(l.linked_shop_id)
                      ELSE NULL
                  END
              ) AS row_obj
            FROM public.shop_leads l
            LEFT JOIN public.shops s ON s.id = l.linked_shop_id
           WHERE l.source = 'repair-shops'
             AND (v_status IS NULL OR l.status = v_status)
             AND (
                 v_linked = 'all'
                 OR (v_linked = 'linked' AND l.linked_shop_id IS NOT NULL)
                 OR (v_linked = 'unlinked' AND l.linked_shop_id IS NULL)
             )
             AND (
                 v_search = ''
                 OR l.shop_name ILIKE v_like ESCAPE '\'
                 OR l.email ILIKE v_like ESCAPE '\'
                 OR coalesce(l.notes, '') ILIKE v_like ESCAPE '\'
                 OR coalesce(l.founder_notes, '') ILIKE v_like ESCAPE '\'
                 OR coalesce(l.pricelist_name, '') ILIKE v_like ESCAPE '\'
                 OR coalesce(s.shop_name, '') ILIKE v_like ESCAPE '\'
             )
           ORDER BY l.created_at DESC, l.id DESC
           LIMIT v_size
          OFFSET v_offset
      ) sub;

    RETURN jsonb_build_object(
        'items', v_items,
        'page', v_page,
        'page_size', v_size,
        'total', v_total,
        'total_pages', greatest(1, ceil(v_total::numeric / v_size)::integer),
        'counts', v_counts
    );
END;
$$;
REVOKE ALL ON FUNCTION public.founder_list_leads(text, text, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.founder_list_leads(text, text, text, integer, integer) TO service_role;

-- Get single lead detail by ID (source = 'repair-shops' only). Never returns ip_hash or pricelist_path.
CREATE OR REPLACE FUNCTION public.founder_get_lead(p_lead_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
    v_row public.shop_leads%ROWTYPE;
BEGIN
    IF p_lead_id IS NULL THEN
        RETURN NULL;
    END IF;

    SELECT *
      INTO v_row
      FROM public.shop_leads
     WHERE id = p_lead_id
       AND source = 'repair-shops';

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    RETURN jsonb_build_object(
        'id', v_row.id,
        'shop_name', v_row.shop_name,
        'email', v_row.email,
        'notes', v_row.notes,
        'founder_notes', v_row.founder_notes,
        'lang', v_row.lang,
        'source', v_row.source,
        'status', v_row.status,
        'has_pricelist', (v_row.pricelist_path IS NOT NULL AND btrim(v_row.pricelist_path) <> ''),
        'pricelist_name', v_row.pricelist_name,
        'linked_shop_id', v_row.linked_shop_id,
        'linked_at', v_row.linked_at,
        'created_at', v_row.created_at,
        'updated_at', v_row.updated_at,
        'pilot', CASE
            WHEN v_row.linked_shop_id IS NOT NULL
            THEN public.founder_shop_pilot_metrics(v_row.linked_shop_id)
            ELSE NULL
        END
    );
END;
$$;
REVOKE ALL ON FUNCTION public.founder_get_lead(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.founder_get_lead(uuid) TO service_role;

-- Update lead status, founder_notes, and/or manual linked_shop_id (never sends email, never auto-links).
CREATE OR REPLACE FUNCTION public.founder_update_lead(
    p_lead_id uuid,
    p_set_status boolean DEFAULT false,
    p_status text DEFAULT NULL,
    p_set_founder_notes boolean DEFAULT false,
    p_founder_notes text DEFAULT NULL,
    p_set_linked_shop boolean DEFAULT false,
    p_linked_shop_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
    v_existing public.shop_leads%ROWTYPE;
    v_next_status text;
    v_next_notes text;
    v_next_shop_id uuid;
    v_next_linked_at timestamptz;
BEGIN
    IF p_lead_id IS NULL THEN
        RAISE EXCEPTION 'lead_not_found';
    END IF;

    SELECT *
      INTO v_existing
      FROM public.shop_leads
     WHERE id = p_lead_id
       AND source = 'repair-shops'
       FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'lead_not_found';
    END IF;

    v_next_status := v_existing.status;
    IF p_set_status THEN
        IF p_status NOT IN ('new', 'contacted', 'imported', 'archived') THEN
            RAISE EXCEPTION 'invalid_status';
        END IF;
        v_next_status := p_status;
    END IF;

    v_next_notes := v_existing.founder_notes;
    IF p_set_founder_notes THEN
        v_next_notes := nullif(left(trim(coalesce(p_founder_notes, '')), 4000), '');
    END IF;

    v_next_shop_id := v_existing.linked_shop_id;
    v_next_linked_at := v_existing.linked_at;
    IF p_set_linked_shop THEN
        IF p_linked_shop_id IS NULL THEN
            v_next_shop_id := NULL;
            v_next_linked_at := NULL;
        ELSE
            IF NOT EXISTS (SELECT 1 FROM public.shops WHERE id = p_linked_shop_id) THEN
                RAISE EXCEPTION 'shop_not_found';
            END IF;
            IF v_existing.linked_shop_id IS DISTINCT FROM p_linked_shop_id THEN
                v_next_linked_at := now();
            END IF;
            v_next_shop_id := p_linked_shop_id;
        END IF;
    END IF;

    UPDATE public.shop_leads
       SET status = v_next_status,
           founder_notes = v_next_notes,
           linked_shop_id = v_next_shop_id,
           linked_at = v_next_linked_at,
           updated_at = now()
     WHERE id = p_lead_id;

    RETURN public.founder_get_lead(p_lead_id);
END;
$$;
REVOKE ALL ON FUNCTION public.founder_update_lead(uuid, boolean, text, boolean, text, boolean, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.founder_update_lead(uuid, boolean, text, boolean, text, boolean, uuid) TO service_role;

-- Server-only pricelist storage path lookup by lead ID (source = 'repair-shops' only).
CREATE OR REPLACE FUNCTION public.founder_get_lead_pricelist(p_lead_id uuid)
RETURNS TABLE (
    lead_id uuid,
    pricelist_path text,
    pricelist_name text
)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
    SELECT l.id, l.pricelist_path, l.pricelist_name
      FROM public.shop_leads l
     WHERE l.id = p_lead_id
       AND l.source = 'repair-shops';
$$;
REVOKE ALL ON FUNCTION public.founder_get_lead_pricelist(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.founder_get_lead_pricelist(uuid) TO service_role;

-- Search registered shops for manual linking (never returns keys).
CREATE OR REPLACE FUNCTION public.founder_search_shops(
    p_query text DEFAULT '',
    p_limit integer DEFAULT 20
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
    v_q text := trim(coalesce(p_query, ''));
    v_like text := '%' || public.founder_escape_like(v_q) || '%';
    v_lim integer := least(greatest(coalesce(p_limit, 20), 1), 50);
    v_items jsonb := '[]'::jsonb;
BEGIN
    SELECT coalesce(jsonb_agg(item ORDER BY created_at DESC), '[]'::jsonb)
      INTO v_items
      FROM (
          SELECT
              s.created_at,
              jsonb_build_object(
                  'id', s.id,
                  'shop_name', s.shop_name,
                  'contact_email', s.contact_email,
                  'tax_id', s.tax_id,
                  'country', s.country,
                  'currency', s.currency,
                  'plan', s.plan,
                  'created_at', s.created_at,
                  'total_receipts', (
                      SELECT count(*)::integer
                        FROM public.business_receipts br
                       WHERE br.shop_id = s.id
                  ),
                  'linked_lead_id', (
                      SELECT sl.id
                        FROM public.shop_leads sl
                       WHERE sl.linked_shop_id = s.id
                         AND sl.source = 'repair-shops'
                       ORDER BY sl.created_at DESC
                       LIMIT 1
                  )
              ) AS item
            FROM public.shops s
           WHERE v_q = ''
              OR s.shop_name ILIKE v_like ESCAPE '\'
              OR coalesce(s.contact_email, '') ILIKE v_like ESCAPE '\'
              OR coalesce(s.tax_id, '') ILIKE v_like ESCAPE '\'
              OR s.id::text = v_q
           ORDER BY s.created_at DESC
           LIMIT v_lim
      ) sub;

    RETURN jsonb_build_object('items', v_items);
END;
$$;
REVOKE ALL ON FUNCTION public.founder_search_shops(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.founder_search_shops(text, integer) TO service_role;

-- Founder analytics: preserves UK Repair Pilot metrics + funnel + platform overview.
CREATE OR REPLACE FUNCTION public.founder_get_analytics(p_days integer DEFAULT 30)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
    v_days integer := CASE WHEN p_days IN (7, 30, 90, 0) THEN p_days ELSE 30 END;
    v_since timestamptz := CASE WHEN v_days > 0 THEN now() - make_interval(days => v_days) ELSE NULL END;
    v_funnel jsonb;
    v_by_lang jsonb;
    v_pilots jsonb;
    v_pilot_summary jsonb;
    v_platform jsonb;
    v_series jsonb;
BEGIN
    -- Funnel over repair-shops leads (filtered by period if v_since IS NOT NULL)
    WITH scoped_leads AS (
        SELECT l.*
          FROM public.shop_leads l
         WHERE l.source = 'repair-shops'
           AND (v_since IS NULL OR l.created_at >= v_since)
    ),
    pilot_eval AS (
        SELECT
            l.id AS lead_id,
            l.shop_name AS lead_shop_name,
            l.status,
            l.lang,
            l.linked_shop_id,
            l.linked_at,
            l.created_at AS lead_created_at,
            CASE
                WHEN l.linked_shop_id IS NOT NULL
                THEN public.founder_shop_pilot_metrics(l.linked_shop_id)
                ELSE NULL
            END AS m
          FROM scoped_leads l
    )
    SELECT jsonb_build_object(
        'total_leads', count(*)::integer,
        'status_new', count(*) FILTER (WHERE status = 'new')::integer,
        'status_contacted', count(*) FILTER (WHERE status = 'contacted')::integer,
        'status_imported', count(*) FILTER (WHERE status = 'imported')::integer,
        'status_archived', count(*) FILTER (WHERE status = 'archived')::integer,
        'with_pricelist', (
            SELECT count(*)::integer
              FROM scoped_leads sl
             WHERE sl.pricelist_path IS NOT NULL AND btrim(sl.pricelist_path) <> ''
        ),
        'linked_shops', count(*) FILTER (WHERE linked_shop_id IS NOT NULL)::integer,
        'issued_first_receipt', count(*) FILTER (WHERE coalesce((m->>'total_receipts')::integer, 0) >= 1)::integer,
        'activated_5_plus_7d', count(*) FILTER (WHERE coalesce((m->>'activated_5_plus')::boolean, false))::integer,
        'week2_repeat_met', count(*) FILTER (WHERE coalesce((m->>'week2_repeat_met')::boolean, false))::integer
    )
      INTO v_funnel
      FROM pilot_eval;

    -- Language breakdown
    SELECT coalesce(jsonb_agg(jsonb_build_object('lang', lang, 'count', cnt) ORDER BY cnt DESC, lang ASC), '[]'::jsonb)
      INTO v_by_lang
      FROM (
          SELECT coalesce(nullif(lower(trim(lang)), ''), 'en') AS lang, count(*)::integer AS cnt
            FROM public.shop_leads
           WHERE source = 'repair-shops'
             AND (v_since IS NULL OR created_at >= v_since)
           GROUP BY 1
      ) t;

    -- All linked pilots (always all-time so pilot cohort thresholds are complete)
    WITH linked_pilots AS (
        SELECT
            l.id AS lead_id,
            l.shop_name AS lead_shop_name,
            l.email AS lead_email,
            l.status,
            l.lang,
            l.linked_shop_id,
            l.linked_at,
            l.created_at AS lead_created_at,
            public.founder_shop_pilot_metrics(l.linked_shop_id) AS metrics
          FROM public.shop_leads l
         WHERE l.source = 'repair-shops'
           AND l.linked_shop_id IS NOT NULL
    )
    SELECT
        coalesce(jsonb_agg(
            jsonb_build_object(
                'lead_id', lead_id,
                'lead_shop_name', lead_shop_name,
                'lead_email', lead_email,
                'status', status,
                'lang', lang,
                'linked_shop_id', linked_shop_id,
                'linked_at', linked_at,
                'lead_created_at', lead_created_at,
                'metrics', metrics
            )
            ORDER BY coalesce((metrics->>'last_receipt_at')::timestamptz, linked_at, lead_created_at) DESC
        ), '[]'::jsonb),
        jsonb_build_object(
            'linked_pilots_count', count(*)::integer,
            'activated_count', count(*) FILTER (WHERE coalesce((metrics->>'activated_5_plus')::boolean, false))::integer,
            'activated_target', 3,
            'week2_repeat_count', count(*) FILTER (WHERE coalesce((metrics->>'week2_repeat_met')::boolean, false))::integer,
            'week2_repeat_target', 2,
            'total_pilot_receipts', coalesce(sum((metrics->>'total_receipts')::integer), 0)::integer,
            'mature_7d_receipts', coalesce(sum((metrics->>'mature_7d_receipts')::integer), 0)::integer,
            'opened_within_7d', coalesce(sum((metrics->>'opened_within_7d')::integer), 0)::integer,
            'claimed_within_7d', coalesce(sum((metrics->>'claimed_within_7d')::integer), 0)::integer,
            'open_rate_7d_pct', CASE
                WHEN coalesce(sum((metrics->>'mature_7d_receipts')::integer), 0) > 0
                THEN round((coalesce(sum((metrics->>'opened_within_7d')::integer), 0)::numeric * 100.0) / sum((metrics->>'mature_7d_receipts')::integer), 1)
                ELSE NULL
            END,
            'claim_rate_7d_pct', CASE
                WHEN coalesce(sum((metrics->>'mature_7d_receipts')::integer), 0) > 0
                THEN round((coalesce(sum((metrics->>'claimed_within_7d')::integer), 0)::numeric * 100.0) / sum((metrics->>'mature_7d_receipts')::integer), 1)
                ELSE NULL
            END,
            'buyer_open_target_pct', 35,
            'buyer_open_min_sample', 100,
            'refund_events_count', coalesce(sum((metrics->>'refund_events_count')::integer), 0)::integer
        )
      INTO v_pilots, v_pilot_summary
      FROM linked_pilots;

    -- Platform-wide summary (no PII)
    SELECT jsonb_build_object(
        'total_shops', (SELECT count(*)::integer FROM public.shops),
        'active_shops_30d', (
            SELECT count(DISTINCT shop_id)::integer
              FROM public.business_receipts
             WHERE created_at >= now() - interval '30 days'
        ),
        'total_receipts', (SELECT count(*)::integer FROM public.business_receipts),
        'receipts_7d', (
            SELECT count(*)::integer
              FROM public.business_receipts
             WHERE created_at >= now() - interval '7 days'
        ),
        'receipts_30d', (
            SELECT count(*)::integer
              FROM public.business_receipts
             WHERE created_at >= now() - interval '30 days'
        ),
        'claimed_receipts', (
            SELECT count(*)::integer
              FROM public.business_receipts
             WHERE customer_user_id IS NOT NULL OR claimed_at IS NOT NULL
        )
    )
      INTO v_platform;

    -- Daily time series for the chart (last N days, or last 30 days when all-time)
    WITH span AS (
        SELECT generate_series(
            ((now() AT TIME ZONE 'UTC')::date - (CASE WHEN v_days > 0 THEN v_days - 1 ELSE 29 END)),
            (now() AT TIME ZONE 'UTC')::date,
            interval '1 day'
        )::date AS day
    ),
    lead_days AS (
        SELECT (created_at AT TIME ZONE 'UTC')::date AS day, count(*)::integer AS cnt
          FROM public.shop_leads
         WHERE source = 'repair-shops'
         GROUP BY 1
    ),
    receipt_days AS (
        SELECT (br.created_at AT TIME ZONE 'UTC')::date AS day,
               count(*)::integer AS all_cnt,
               count(*) FILTER (
                   WHERE EXISTS (
                       SELECT 1
                         FROM public.shop_leads sl
                        WHERE sl.source = 'repair-shops'
                          AND sl.linked_shop_id = br.shop_id
                   )
               )::integer AS pilot_cnt
          FROM public.business_receipts br
         GROUP BY 1
    )
    SELECT coalesce(jsonb_agg(
        jsonb_build_object(
            'date', to_char(s.day, 'YYYY-MM-DD'),
            'leads', coalesce(ld.cnt, 0),
            'receipts', coalesce(rd.all_cnt, 0),
            'pilot_receipts', coalesce(rd.pilot_cnt, 0)
        )
        ORDER BY s.day ASC
    ), '[]'::jsonb)
      INTO v_series
      FROM span s
      LEFT JOIN lead_days ld ON ld.day = s.day
      LEFT JOIN receipt_days rd ON rd.day = s.day;

    RETURN jsonb_build_object(
        'period_days', v_days,
        'generated_at', now(),
        'funnel', v_funnel,
        'by_lang', v_by_lang,
        'pilot_summary', v_pilot_summary,
        'pilots', v_pilots,
        'platform', v_platform,
        'series', v_series
    );
END;
$$;
REVOKE ALL ON FUNCTION public.founder_get_analytics(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.founder_get_analytics(integer) TO service_role;
