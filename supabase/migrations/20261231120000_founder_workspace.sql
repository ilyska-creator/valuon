-- Private founder data stays separate from the merchant's own shop record.
CREATE TABLE public.founder_shop_settings (
    shop_id uuid PRIMARY KEY REFERENCES public.shops(id) ON DELETE CASCADE,
    kind text NOT NULL DEFAULT 'real' CHECK (kind IN ('real','internal','demo','qa')),
    direct_pilot boolean NOT NULL DEFAULT false,
    notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 4000),
    channel text NOT NULL DEFAULT 'unknown' CHECK (length(channel) <= 40),
    follow_at timestamptz,
    follow_action text CHECK (length(follow_action) <= 240)
);
ALTER TABLE public.founder_shop_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.founder_shop_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.founder_shop_settings TO service_role;

ALTER TABLE public.shop_leads
    ADD COLUMN channel text NOT NULL DEFAULT 'website' CHECK (length(channel) <= 40),
    ADD COLUMN campaign text CHECK (length(campaign) <= 80),
    ADD COLUMN follow_at timestamptz,
    ADD COLUMN follow_action text CHECK (length(follow_action) <= 240);

-- One representative lead per shop. Other contacts remain visible in Leads.
CREATE VIEW public.founder_directory WITH (security_invoker = true) AS
SELECT s.id, s.shop_name, s.contact_email, s.country, s.currency, s.plan, s.created_at,
       coalesce(m.kind,'real') AS kind, coalesce(m.direct_pilot,false) AS direct_pilot,
       (coalesce(m.direct_pilot,false) OR l.id IS NOT NULL) AS is_pilot,
       coalesce(nullif(m.channel,'unknown'),l.channel,'unknown') AS channel,
       l.id AS lead_id, l.shop_name AS lead_name, l.email AS lead_email, l.status,
       l.linked_at, l.created_at AS lead_created_at, l.lang,
       m.follow_at, m.follow_action
FROM public.shops s
LEFT JOIN public.founder_shop_settings m ON m.shop_id = s.id
LEFT JOIN LATERAL (
    SELECT id, shop_name, email, status, linked_at, created_at, lang, channel
    FROM public.shop_leads
    WHERE linked_shop_id = s.id AND source = 'repair-shops'
    ORDER BY linked_at DESC NULLS LAST, created_at DESC, id DESC LIMIT 1
) l ON true;

CREATE VIEW public.founder_activity WITH (security_invoker = true) AS
SELECT d.*, r.first_at, r.last_at, r.receipts, r.week_count, r.active_days,
       CASE WHEN r.last_at IS NULL THEN 'empty'
            WHEN r.last_at < now() - interval '7 days' THEN 'idle'
            WHEN r.last_at < now() - interval '3 days' THEN 'quiet'
            ELSE 'active' END AS activity
FROM public.founder_directory d
LEFT JOIN (
    SELECT shop_id, min(created_at) AS first_at, max(created_at) AS last_at,
        count(*) AS receipts, count(*) FILTER (WHERE created_at >= now()-interval '7 days') AS week_count,
        count(DISTINCT (created_at AT TIME ZONE 'Europe/London')::date)
            FILTER (WHERE created_at >= (((now() AT TIME ZONE 'Europe/London')::date - 6)::timestamp AT TIME ZONE 'Europe/London')) AS active_days
    FROM public.business_receipts GROUP BY shop_id
) r ON r.shop_id=d.id;
REVOKE ALL ON public.founder_directory, public.founder_activity FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.founder_directory, public.founder_activity TO service_role;

CREATE FUNCTION public.founder_directory_page(p_query text, p_filter text, p_page integer, p_include_tests boolean, p_pilots boolean)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
WITH matches AS (
    SELECT * FROM public.founder_activity d
    WHERE (p_include_tests OR kind='real') AND (NOT p_pilots OR is_pilot)
      AND (p_filter='all' OR p_filter=activity OR p_filter=kind OR (p_filter='pilot' AND is_pilot)
           OR (p_filter='regular' AND active_days >= 3)
           OR (p_filter='waiting' AND first_at IS NULL AND created_at < now()-interval '1 day')
           OR (p_filter='inactive' AND activity IN ('quiet','idle'))
           OR (p_pilots AND p_filter=status))
      AND strpos(lower(concat_ws(' ',shop_name,contact_email,id,lead_name,lead_email,country,channel)), lower(trim(p_query))) > 0
), page_rows AS (
    SELECT * FROM matches ORDER BY created_at DESC, id LIMIT 25 OFFSET (greatest(1,p_page)-1)*25
)
SELECT jsonb_build_object('total',(SELECT count(*) FROM matches),
    'total_pages', greatest(1,ceil((SELECT count(*) FROM matches)/25.0)),
    'items',coalesce(jsonb_agg(CASE WHEN p_pilots THEN
        jsonb_build_object('id',lead_id,'shop_id',id,'shop_name',coalesce(lead_name,shop_name),'email',coalesce(nullif(lead_email,''),contact_email),'status',status,
                           'pilot',public.founder_shop_pilot_metrics(id))
        ELSE to_jsonb(p) END ORDER BY created_at DESC,id),'[]'))
FROM page_rows p;
$$;

CREATE FUNCTION public.founder_business(p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
    SELECT to_jsonb(d) || jsonb_build_object(
        'notes',coalesce(m.notes,''), 'logo',nullif(s.logo_path,'') IS NOT NULL,
        'contact_phone',s.contact_phone, 'pilot',public.founder_shop_pilot_metrics(s.id),
        'locations',(SELECT count(*) FROM public.shop_locations WHERE shop_id=s.id AND archived_at IS NULL),
        'terminals',(SELECT count(*) FROM public.pos_terminals WHERE shop_id=s.id AND is_active),
        'staff',(SELECT count(*) FROM public.shop_members WHERE shop_id=s.id AND role <> 'owner' AND status='active'),
        'products',(SELECT count(*) FROM public.shop_products WHERE shop_id=s.id AND is_active),
        'today',(SELECT count(*) FROM public.business_receipts WHERE shop_id=s.id AND created_at >= date_trunc('day',now(),'Europe/London'))
    )
    FROM public.founder_activity d JOIN public.shops s ON s.id=d.id
    LEFT JOIN public.founder_shop_settings m ON m.shop_id=d.id WHERE d.id=p_id;
$$;

-- All mutations below affect founder-owned metadata only.
CREATE FUNCTION public.founder_manage(p_action text, p_data jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
    v_id uuid := (p_data->>'id')::uuid;
    v_at timestamptz := nullif(p_data->>'follow_at','')::timestamptz;
    v_task text := nullif(trim(p_data->>'follow_action'),'');
    v_channel text := coalesce(nullif(trim(p_data->>'channel'),''),'unknown');
    v_notes text := coalesce(p_data->>'notes','');
BEGIN
    IF length(v_notes)>4000 OR (v_at IS NULL) <> (v_task IS NULL) OR length(v_task)>240
       OR v_channel !~ '^[a-z0-9_-]{1,40}$' THEN RAISE EXCEPTION 'invalid_input'; END IF;
    IF p_action='save_business' THEN
        INSERT INTO public.founder_shop_settings(shop_id,kind,direct_pilot,notes,channel,follow_at,follow_action)
        VALUES(v_id,p_data->>'kind',(p_data->>'direct_pilot')::boolean,v_notes,v_channel,v_at,v_task)
        ON CONFLICT(shop_id) DO UPDATE SET kind=excluded.kind, direct_pilot=excluded.direct_pilot,
            notes=excluded.notes,channel=excluded.channel,follow_at=excluded.follow_at,follow_action=excluded.follow_action;
        RETURN public.founder_business(v_id);
    ELSIF p_action='create_lead' THEN
        IF coalesce(length(trim(p_data->>'name')),0) NOT BETWEEN 1 AND 160
           OR length(coalesce(p_data->>'email',''))>254 THEN RAISE EXCEPTION 'invalid_input'; END IF;
        INSERT INTO public.shop_leads(id,shop_name,email,founder_notes,channel,follow_at,follow_action,source)
        VALUES(v_id,trim(p_data->>'name'),coalesce(trim(p_data->>'email'),''),v_notes,v_channel,v_at,v_task,'repair-shops')
        ON CONFLICT(id) DO NOTHING;
        RETURN public.founder_get_lead(v_id);
    ELSIF p_action='save_lead' THEN
        UPDATE public.shop_leads SET channel=v_channel, follow_at=v_at, follow_action=v_task
        WHERE id=v_id AND source='repair-shops';
        RETURN public.founder_update_lead(v_id,true,p_data->>'status',true,v_notes,false,NULL);
    ELSIF p_action='complete_task' THEN
        IF p_data->>'target'='lead' THEN
            UPDATE public.shop_leads SET follow_at=NULL, follow_action=NULL
             WHERE id=v_id AND source='repair-shops' AND follow_at=v_at AND follow_action=v_task;
        ELSIF p_data->>'target'='shop' THEN
            UPDATE public.founder_shop_settings SET follow_at=NULL, follow_action=NULL
             WHERE shop_id=v_id AND follow_at=v_at AND follow_action=v_task;
        ELSE RAISE EXCEPTION 'invalid_input'; END IF;
        RETURN jsonb_build_object('completed',FOUND);
    END IF;
    RAISE EXCEPTION 'invalid_input';
END $$;

CREATE FUNCTION public.founder_overview(p_include_tests boolean)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
WITH shops AS MATERIALIZED (
    SELECT * FROM public.founder_activity WHERE p_include_tests OR kind='real'
), leads AS MATERIALIZED (
    SELECT * FROM public.shop_leads l WHERE source='repair-shops'
    AND (linked_shop_id IS NULL OR EXISTS (SELECT 1 FROM shops WHERE id=l.linked_shop_id))
), tasks AS (
    SELECT 'lead' AS target,id,shop_name,follow_at,follow_action FROM leads WHERE follow_at IS NOT NULL
    UNION ALL SELECT 'shop',id,shop_name,follow_at,follow_action FROM shops WHERE follow_at IS NOT NULL
), events AS (
    SELECT 'shop' AS target,id,shop_name,created_at AS at_time,'registered' AS event FROM shops
    UNION ALL SELECT 'shop',id,shop_name,first_at,'issued' FROM shops WHERE first_at IS NOT NULL
    UNION ALL SELECT 'lead',id,shop_name,created_at,'lead' FROM leads
), summary AS (
    SELECT count(*) AS businesses, count(*) FILTER(WHERE active_days>=3) AS regular,
        count(*) FILTER(WHERE first_at IS NULL AND created_at<now()-interval '1 day') AS waiting,
        count(*) FILTER(WHERE activity IN ('quiet','idle')) AS inactive,
        count(*) FILTER(WHERE is_pilot) AS pilots,
        count(*) FILTER(WHERE created_at>=date_trunc('day',now(),'Europe/London')) AS joined,
        coalesce(sum(week_count),0) AS receipts_week
    FROM shops
)
SELECT to_jsonb(summary) || jsonb_build_object(
    'new_leads',(SELECT count(*) FROM leads WHERE status='new'),
    'today',(SELECT count(*) FROM public.business_receipts r JOIN shops s ON s.id=r.shop_id
        WHERE r.created_at>=date_trunc('day',now(),'Europe/London')),
    'tasks', coalesce((SELECT jsonb_agg(t ORDER BY follow_at,id) FROM
        (SELECT * FROM tasks ORDER BY follow_at,id LIMIT 100) t),'[]'),
    'task_count',(SELECT count(*) FROM tasks),
    'events',coalesce((SELECT jsonb_agg(e ORDER BY at_time DESC) FROM
        (SELECT * FROM events ORDER BY at_time DESC LIMIT 12) e),'[]')
) FROM summary;
$$;

REVOKE ALL ON FUNCTION public.founder_directory_page(text,text,integer,boolean,boolean),
    public.founder_business(uuid), public.founder_manage(text,jsonb), public.founder_overview(boolean)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.founder_directory_page(text,text,integer,boolean,boolean),
    public.founder_business(uuid), public.founder_manage(text,jsonb), public.founder_overview(boolean)
    TO service_role;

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
        'channel', v_row.channel, 'campaign', v_row.campaign,
        'follow_at', v_row.follow_at, 'follow_action', v_row.follow_action,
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

CREATE OR REPLACE FUNCTION public.founder_analytics(p_days integer, p_include_tests boolean)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
    v_days integer := CASE WHEN p_days IN (7, 30, 90, 0) THEN p_days ELSE 30 END;
    v_since timestamptz := CASE WHEN v_days > 0 THEN ((now() AT TIME ZONE 'Europe/London')::date - (v_days-1))::timestamp AT TIME ZONE 'Europe/London' ELSE NULL END;
    v_funnel jsonb;
    v_by_lang jsonb;
    v_by_channel jsonb;
    v_pilots jsonb;
    v_pilot_summary jsonb;
    v_platform jsonb;
    v_series jsonb;
BEGIN
    -- A selected period is a cohort by lead creation date. Pilot windows always
    -- use the shop's complete history, including pilots without a lead.
    -- Funnel over repair-shops leads (filtered by period if v_since IS NOT NULL)
    WITH scoped_leads AS (
        SELECT l.*
          FROM public.shop_leads l
         WHERE l.source = 'repair-shops' AND (p_include_tests OR NOT EXISTS (SELECT 1 FROM public.founder_shop_settings x WHERE x.shop_id=l.linked_shop_id AND x.kind<>'real'))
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
        'linked_shops', count(DISTINCT linked_shop_id) FILTER (WHERE linked_shop_id IS NOT NULL)::integer,
        'issued_first_receipt', count(DISTINCT linked_shop_id) FILTER (WHERE coalesce((m->>'total_receipts')::integer, 0) >= 1)::integer,
        'activated_5_plus_7d', count(DISTINCT linked_shop_id) FILTER (WHERE coalesce((m->>'activated_5_plus')::boolean, false))::integer,
        'week2_repeat_met', count(DISTINCT linked_shop_id) FILTER (WHERE coalesce((m->>'week2_repeat_met')::boolean, false))::integer
    )
      INTO v_funnel
      FROM pilot_eval;

    SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY c.leads DESC, c.channel), '[]'::jsonb)
      INTO v_by_channel
      FROM (
          SELECT l.channel, count(*) AS leads, count(DISTINCT l.linked_shop_id) AS shops
          FROM public.shop_leads l
          LEFT JOIN public.founder_shop_settings x ON x.shop_id=l.linked_shop_id
          WHERE l.source='repair-shops' AND (p_include_tests OR coalesce(x.kind,'real')='real')
            AND (v_since IS NULL OR l.created_at >= v_since)
          GROUP BY l.channel
      ) c;

    -- Language breakdown
    SELECT coalesce(jsonb_agg(jsonb_build_object('lang', lang, 'count', cnt) ORDER BY cnt DESC, lang ASC), '[]'::jsonb)
      INTO v_by_lang
      FROM (
          SELECT coalesce(nullif(lower(trim(lang)), ''), 'en') AS lang, count(*)::integer AS cnt
            FROM public.shop_leads
           WHERE source = 'repair-shops' AND (p_include_tests OR NOT EXISTS (SELECT 1 FROM public.founder_shop_settings x WHERE x.shop_id=linked_shop_id AND x.kind<>'real'))
             AND (v_since IS NULL OR created_at >= v_since)
           GROUP BY 1
      ) t;

    -- All linked pilots (always all-time so pilot cohort thresholds are complete)
    WITH linked_pilots AS MATERIALIZED (
        SELECT lead_id,coalesce(lead_name,shop_name) AS lead_shop_name,lead_email,status,lang,
               id AS linked_shop_id,linked_at,lead_created_at,public.founder_shop_pilot_metrics(id) AS metrics
        FROM public.founder_directory WHERE is_pilot AND (p_include_tests OR kind='real')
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

    WITH included AS (
        SELECT id FROM public.founder_directory WHERE p_include_tests OR kind='real'
    )
    SELECT jsonb_build_object(
        'total_shops',(SELECT count(*) FROM included),
        'active_shops_30d',count(DISTINCT shop_id) FILTER (WHERE created_at>=now()-interval '30 days'),
        'total_receipts',count(*),
        'receipts_7d',count(*) FILTER(WHERE created_at>=now()-interval '7 days'),
        'receipts_30d',count(*) FILTER(WHERE created_at>=now()-interval '30 days'),
        'claimed_receipts',count(*) FILTER(WHERE customer_user_id IS NOT NULL OR claimed_at IS NOT NULL)
    ) INTO v_platform FROM public.business_receipts WHERE shop_id IN (SELECT id FROM included);

    -- Daily time series for the chart (last N days, or last 30 days when all-time)
    WITH span AS (
        SELECT generate_series(
            ((now() AT TIME ZONE 'Europe/London')::date - (CASE WHEN v_days > 0 THEN v_days - 1 ELSE 29 END)),
            (now() AT TIME ZONE 'Europe/London')::date,
            interval '1 day'
        )::date AS day
    ),
    lead_days AS (
        SELECT (created_at AT TIME ZONE 'Europe/London')::date AS day, count(*)::integer AS cnt
          FROM public.shop_leads
         WHERE source = 'repair-shops' AND (p_include_tests OR NOT EXISTS (SELECT 1 FROM public.founder_shop_settings x WHERE x.shop_id=linked_shop_id AND x.kind<>'real'))
         GROUP BY 1
    ),
    receipt_days AS (
        SELECT (br.created_at AT TIME ZONE 'Europe/London')::date AS day,
               count(*) AS all_cnt, count(*) FILTER (WHERE d.is_pilot) AS pilot_cnt
        FROM public.business_receipts br JOIN public.founder_directory d ON d.id=br.shop_id
        WHERE (p_include_tests OR d.kind='real') AND br.created_at >= (SELECT min(day) FROM span)::timestamp AT TIME ZONE 'Europe/London'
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
        'by_channel', v_by_channel,
        'pilot_summary', v_pilot_summary,
        'pilots', v_pilots,
        'platform', v_platform,
        'series', v_series
    );
END;
$$;
REVOKE ALL ON FUNCTION public.founder_analytics(integer,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.founder_analytics(integer,boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.founder_get_analytics(p_days integer DEFAULT 30)
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
    SELECT public.founder_analytics(p_days,false);
$$;
