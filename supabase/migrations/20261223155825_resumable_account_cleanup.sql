-- The job commits together with anonymisation. No Storage request is made before commit.
CREATE TABLE public.account_deletion_jobs (
    user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    stage text NOT NULL DEFAULT 'storage' CHECK (stage IN ('storage','auth')),
    shop_action text NOT NULL DEFAULT 'none',
    logo_paths text[] NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.account_deletion_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_deletion_jobs FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.prepare_account_cleanup(p_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    plan jsonb;
    logos text[];
    owned_shops uuid[];
    pending text[];
    job public.account_deletion_jobs;
BEGIN
    PERFORM 1 FROM auth.users WHERE id=p_user_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Account unavailable'; END IF;
    SELECT array_agg(id) INTO owned_shops FROM public.shops WHERE owner_id=p_user_id;

    UPDATE public.shop_api_keys SET revoked_at=now()
      WHERE shop_id=ANY(owned_shops) AND revoked_at IS NULL;
    UPDATE public.shop_integrations SET is_active=false, signing_secret='', updated_at=now()
      WHERE shop_id=ANY(owned_shops);

    plan := public.gdpr_prepare_account_deletion(p_user_id);
    -- A failed transaction leaves both the records and their documents intact.
    DELETE FROM public.receipts WHERE user_id=p_user_id;

    -- Keep logos of shops retained for outstanding business receipts.
    SELECT coalesce(array_agg(o.name),'{}') INTO logos FROM storage.objects o
      WHERE o.bucket_id='shop-logos' AND split_part(o.name,'/',1)=ANY(owned_shops::text[])
        AND NOT EXISTS (SELECT FROM public.shops s WHERE s.id::text=split_part(o.name,'/',1) OR s.logo_path=o.name)
        AND NOT EXISTS (SELECT FROM public.business_receipts r WHERE r.logo_path=o.name);

    INSERT INTO public.account_deletion_jobs AS j(user_id,shop_action,logo_paths)
      VALUES (p_user_id,plan->>'shop_action',logos)
    ON CONFLICT (user_id) DO UPDATE SET
      shop_action=CASE WHEN excluded.shop_action='none' THEN j.shop_action ELSE excluded.shop_action END,
      logo_paths=ARRAY(SELECT DISTINCT unnest(j.logo_paths || excluded.logo_paths)),
      updated_at=now()
    RETURNING * INTO job;

    -- Include abandoned uploads. Only the authenticated user's own folder is eligible.
    SELECT coalesce(array_agg(o.name),'{}') INTO pending FROM storage.objects o
      WHERE o.bucket_id='receipts' AND split_part(o.name,'/',1)=p_user_id::text
        AND (o.owner_id IS NULL OR o.owner_id=p_user_id::text)
        AND NOT EXISTS (SELECT FROM public.receipts r WHERE r.file_path=o.name
            OR strpos(r.file_url,o.name)>0 OR strpos(r.attachments::text,o.name)>0);
    SELECT coalesce(array_agg(o.name),'{}') INTO logos FROM storage.objects o
      WHERE o.bucket_id='shop-logos' AND o.name=ANY(job.logo_paths)
        AND NOT EXISTS (SELECT FROM public.shops s WHERE s.logo_path=o.name)
        AND NOT EXISTS (SELECT FROM public.business_receipts r WHERE r.logo_path=o.name);
    UPDATE public.account_deletion_jobs SET stage=CASE
        WHEN cardinality(pending)+cardinality(logos)>0 THEN 'storage' ELSE 'auth' END,
        updated_at=now()
      WHERE user_id=p_user_id RETURNING * INTO job;
    RETURN plan || jsonb_build_object('receipt_paths',pending,'shop_logo_paths',logos,
        'shop_action',job.shop_action,'stage',job.stage);
END;
$$;
REVOKE ALL ON FUNCTION public.prepare_account_cleanup(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prepare_account_cleanup(uuid) TO service_role;
