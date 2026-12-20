-- Multi-item linking for personal receipts (1 receipt -> N items, 1 item -> max 1 personal receipt)
-- Keeps public.receipts.item_id populated with the primary linked item for backward compatibility.

CREATE TABLE IF NOT EXISTS public.receipt_item_links (
    receipt_id uuid NOT NULL REFERENCES public.receipts(id) ON DELETE CASCADE,
    item_id bigint NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (receipt_id, item_id),
    CONSTRAINT receipt_item_links_item_id_unique UNIQUE (item_id)
);

CREATE INDEX IF NOT EXISTS idx_receipt_item_links_user_receipt
    ON public.receipt_item_links (user_id, receipt_id);

ALTER TABLE public.receipt_item_links ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own receipt item links" ON public.receipt_item_links;
CREATE POLICY "Users can view own receipt item links"
    ON public.receipt_item_links
    FOR SELECT
    TO authenticated
    USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users can insert own receipt item links" ON public.receipt_item_links;
CREATE POLICY "Users can insert own receipt item links"
    ON public.receipt_item_links
    FOR INSERT
    TO authenticated
    WITH CHECK (
        (SELECT auth.uid()) = user_id
        AND EXISTS (
            SELECT 1 FROM public.receipts r
            WHERE r.id = receipt_id AND r.user_id = (SELECT auth.uid())
        )
        AND EXISTS (
            SELECT 1 FROM public.items i
            WHERE i.id = item_id AND i.user_id = (SELECT auth.uid())
        )
    );

DROP POLICY IF EXISTS "Users can delete own receipt item links" ON public.receipt_item_links;
CREATE POLICY "Users can delete own receipt item links"
    ON public.receipt_item_links
    FOR DELETE
    TO authenticated
    USING ((SELECT auth.uid()) = user_id);

-- Backfill existing 1:1 receipt -> item links
INSERT INTO public.receipt_item_links (receipt_id, item_id, user_id)
SELECT r.id, r.item_id, r.user_id
FROM public.receipts r
INNER JOIN public.items i ON i.id = r.item_id AND i.user_id = r.user_id
WHERE r.item_id IS NOT NULL
ON CONFLICT DO NOTHING;
