-- Restrict shop-logos write/update/delete in Storage to the actual shop owner
-- based on the <shop_id>/... folder prefix. Public SELECT (logos_public_select) stays intact
-- so PDF generation and verify.html continue loading shop logos for all users.

DROP POLICY IF EXISTS "logos_auth_insert" ON storage.objects;
DROP POLICY IF EXISTS "logos_owner_insert" ON storage.objects;
DROP POLICY IF EXISTS "logos_owner_update" ON storage.objects;
DROP POLICY IF EXISTS "logos_owner_delete" ON storage.objects;

CREATE POLICY "logos_owner_insert"
ON storage.objects
FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'shop-logos'
  AND EXISTS (
    SELECT 1
    FROM public.shops s
    WHERE s.id::text = (storage.foldername(name))[1]
      AND s.owner_id = (SELECT auth.uid())
  )
);

CREATE POLICY "logos_owner_update"
ON storage.objects
FOR UPDATE
TO authenticated
USING (
  bucket_id = 'shop-logos'
  AND EXISTS (
    SELECT 1
    FROM public.shops s
    WHERE s.id::text = (storage.foldername(name))[1]
      AND s.owner_id = (SELECT auth.uid())
  )
)
WITH CHECK (
  bucket_id = 'shop-logos'
  AND EXISTS (
    SELECT 1
    FROM public.shops s
    WHERE s.id::text = (storage.foldername(name))[1]
      AND s.owner_id = (SELECT auth.uid())
  )
);

CREATE POLICY "logos_owner_delete"
ON storage.objects
FOR DELETE
TO authenticated
USING (
  bucket_id = 'shop-logos'
  AND EXISTS (
    SELECT 1
    FROM public.shops s
    WHERE s.id::text = (storage.foldername(name))[1]
      AND s.owner_id = (SELECT auth.uid())
  )
);
