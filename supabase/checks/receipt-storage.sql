-- Aggregate only. A candidate is not an instruction to delete.
WITH candidates AS (
  SELECT o.name, o.created_at, o.metadata, o.owner_id
  FROM storage.objects o
  WHERE o.bucket_id='receipts'
    AND NOT EXISTS (SELECT FROM public.receipts r WHERE r.file_path=o.name
        OR strpos(r.file_url,o.name)>0 OR strpos(r.attachments::text,o.name)>0)
), checked AS (
  SELECT c.*,
    EXISTS (SELECT FROM auth.users u WHERE u.id::text IN (c.owner_id, split_part(c.name,'/',1))) AS has_account,
    (EXISTS (SELECT FROM public.notifications WHERE strpos(payload::text,c.name)>0)
     OR EXISTS (SELECT FROM public.receipt_events WHERE strpos(items_snapshot::text,c.name)>0)
     OR EXISTS (SELECT FROM public.receipt_refund_events WHERE strpos(result::text,c.name)>0)
     OR EXISTS (SELECT FROM public.shops WHERE logo_path=c.name OR strpos(onboarding_state::text,c.name)>0)
     OR EXISTS (SELECT FROM public.business_receipts WHERE logo_path=c.name)
     OR EXISTS (SELECT FROM public.shop_leads WHERE pricelist_path=c.name)) AS referenced_elsewhere
  FROM candidates c
)
SELECT count(*) AS unlinked, count(*) FILTER(WHERE has_account) AS live_accounts,
 count(*) FILTER(WHERE referenced_elsewhere) AS other_links,
 count(*) FILTER(WHERE created_at < now()-interval '7 days') AS older_week,
 sum((metadata->>'size')::bigint) AS bytes
FROM checked;
