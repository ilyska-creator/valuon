CREATE TABLE public.cancelled_receipt_issues (
    shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
    idempotency_key text NOT NULL,
    PRIMARY KEY (shop_id, idempotency_key)
);

ALTER TABLE public.cancelled_receipt_issues ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cancelled_receipt_issues FROM PUBLIC, anon, authenticated;

-- Receipt insertion and cancellation serialize on the same shop and request key.
CREATE FUNCTION public.lock_receipt_issue(p_shop_id uuid, p_key text) RETURNS void
LANGUAGE sql SET search_path = ''
AS $$
    SELECT pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('valuon:receipt-issue:' || p_shop_id::text || ':' || p_key, 0)
    );
$$;

CREATE FUNCTION public.reject_cancelled_receipt_issue() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
    PERFORM public.lock_receipt_issue(NEW.shop_id, NEW.idempotency_key);
    IF EXISTS (
        SELECT 1 FROM public.cancelled_receipt_issues
        WHERE shop_id = NEW.shop_id AND idempotency_key = NEW.idempotency_key
    ) THEN
        RAISE EXCEPTION 'receipt_issue_cancelled';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER reject_cancelled_receipt_issue
BEFORE INSERT ON public.business_receipts
FOR EACH ROW WHEN (NEW.idempotency_key IS NOT NULL)
EXECUTE FUNCTION public.reject_cancelled_receipt_issue();

CREATE FUNCTION public.cancel_pending_receipt_issue(p_shop_id uuid, p_key text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
    PERFORM public.lock_receipt_issue(p_shop_id, p_key);
    IF EXISTS (
        SELECT 1 FROM public.business_receipts
        WHERE shop_id = p_shop_id AND idempotency_key = p_key
    ) THEN
        RETURN false;
    END IF;
    INSERT INTO public.cancelled_receipt_issues (shop_id, idempotency_key)
    VALUES (p_shop_id, p_key) ON CONFLICT DO NOTHING;
    RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.lock_receipt_issue(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reject_cancelled_receipt_issue() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_pending_receipt_issue(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_pending_receipt_issue(uuid, text) TO service_role;
