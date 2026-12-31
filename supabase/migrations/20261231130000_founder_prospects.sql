-- Private outreach directory. Never expose contact data through public assets.
CREATE TABLE public.founder_prospects (
    id text PRIMARY KEY,
    position integer UNIQUE NOT NULL CHECK (position >= 0),
    profile jsonb NOT NULL CHECK (profile->>'id' IS NOT NULL AND profile->>'id'=id),
    evidence jsonb NOT NULL,
    progress jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(progress)='object'),
    shop_id uuid REFERENCES public.shops(id) ON DELETE SET NULL,
    revision integer NOT NULL DEFAULT 0
);
ALTER TABLE public.founder_prospects ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.founder_prospects FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, UPDATE(progress,shop_id,revision) ON public.founder_prospects TO service_role;

CREATE FUNCTION public.founder_prospect_list()
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'profile',p.profile,'evidence',p.evidence,'progress',p.progress,
        'revision',p.revision,'shop_id',p.shop_id,'shop_name',s.shop_name
    ) ORDER BY p.position),'[]')
    FROM public.founder_prospects p LEFT JOIN public.shops s ON s.id=p.shop_id;
$$;

-- Serialize changes to each affected prospect. A stale import rolls back as a unit.
CREATE FUNCTION public.founder_prospect_save(p_changes jsonb)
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
        WHERE id=item->>'id' AND revision=(item->>'revision')::int;
        IF NOT FOUND THEN RAISE EXCEPTION 'stale_prospect'; END IF;
    END LOOP;
    RETURN true;
EXCEPTION WHEN raise_exception THEN
    IF SQLERRM='stale_prospect' THEN RETURN false; END IF;
    RAISE;
END $$;
REVOKE ALL ON FUNCTION public.founder_prospect_list(),public.founder_prospect_save(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.founder_prospect_list(),public.founder_prospect_save(jsonb) TO service_role;
