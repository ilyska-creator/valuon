CREATE OR REPLACE FUNCTION public.founder_prospect_list()
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'profile',p.profile,'evidence',p.evidence,'progress',p.progress,
        'revision',p.revision,'shop_id',p.shop_id,'shop_name',s.shop_name,'is_pilot',coalesce(s.is_pilot,false)
    ) ORDER BY p.position),'[]')
    FROM public.founder_prospects p LEFT JOIN public.founder_directory s ON s.id=p.shop_id;
$$;

-- Serialize changes to each affected prospect. A stale import rolls back as a unit.
CREATE OR REPLACE FUNCTION public.founder_prospect_save(p_changes jsonb)
RETURNS boolean LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
    item jsonb;
BEGIN
    IF jsonb_typeof(p_changes) IS DISTINCT FROM 'object' OR p_changes='{}' THEN
        RAISE EXCEPTION 'invalid_changes';
    END IF;
    FOR item IN SELECT value FROM jsonb_each(p_changes) ORDER BY key LOOP
        UPDATE public.founder_prospects SET
            progress=item->'progress', shop_id=(item->>'shop_id')::uuid, revision=revision+1
        WHERE id=item->>'id' AND revision=(item->>'revision')::int
          AND (progress->>'status' IS DISTINCT FROM '8'
               OR item->'progress'->>'status'='8'
               OR (item->'resume'='true'::jsonb AND item->'progress'->>'permission'='hold'
                   AND item->'progress'->>'status' IN ('0','1')));

        IF NOT FOUND THEN RAISE EXCEPTION 'stale_prospect'; END IF;
        IF item->'enroll'='true'::jsonb THEN
            IF item->>'shop_id' IS NULL OR coalesce(item->'progress'->>'status','') NOT IN ('5','6') THEN
                RAISE EXCEPTION 'invalid_pilot';
            END IF;
            INSERT INTO public.founder_shop_settings (shop_id,direct_pilot)
            VALUES ((item->>'shop_id')::uuid,true)
            ON CONFLICT(shop_id) DO UPDATE SET direct_pilot=true;
        END IF;
    END LOOP;
    RETURN true;
EXCEPTION WHEN raise_exception THEN
    IF SQLERRM='stale_prospect' THEN RETURN false; END IF;
    RAISE;
END $$;
CREATE OR REPLACE FUNCTION public.founder_scoped_leads(
    p_include_tests boolean,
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
      FROM public.shop_leads l
     WHERE l.source = 'repair-shops'
       AND (p_include_tests OR NOT EXISTS (
           SELECT 1 FROM public.founder_shop_settings m
           WHERE m.shop_id=l.linked_shop_id AND m.kind <> 'real'
       ));

    SELECT count(*)::integer
      INTO v_total
      FROM public.shop_leads l
      LEFT JOIN public.shops s ON s.id = l.linked_shop_id
     WHERE l.source = 'repair-shops'
       AND (p_include_tests OR NOT EXISTS (
           SELECT 1 FROM public.founder_shop_settings m
           WHERE m.shop_id=l.linked_shop_id AND m.kind <> 'real'
       ))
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
       AND (p_include_tests OR NOT EXISTS (
           SELECT 1 FROM public.founder_shop_settings m
           WHERE m.shop_id=l.linked_shop_id AND m.kind <> 'real'
       ))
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
REVOKE ALL ON FUNCTION public.founder_scoped_leads(boolean, text, text, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.founder_scoped_leads(boolean, text, text, text, integer, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.founder_overview(p_include_tests boolean)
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
    'partner_tasks', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'id',p.id,'name',p.profile->>'name','due',p.progress->>'next')
        ORDER BY p.progress->>'next',p.position)
        FROM public.founder_prospects p
        WHERE p.progress->>'next' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
          AND p.progress->>'next' <= to_char(now() AT TIME ZONE 'Europe/London','YYYY-MM-DD')
          AND coalesce(p.progress->>'status','0') NOT IN ('7','8','9')
          AND (p.shop_id IS NULL OR EXISTS (SELECT 1 FROM shops WHERE id=p.shop_id))),'[]'::jsonb),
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
