-- A retry must return the original result, even if the receipt has since closed.
CREATE TABLE public.manual_refund_requests (
    receipt_id uuid NOT NULL REFERENCES public.business_receipts(id) ON DELETE CASCADE,
    operation_id uuid NOT NULL,
    items jsonb NOT NULL,
    result jsonb NOT NULL,
    PRIMARY KEY (receipt_id, operation_id)
);
ALTER TABLE public.manual_refund_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.manual_refund_requests FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.manual_refund_once(p_receipt_id uuid, p_reason text, p_items jsonb, p_operation_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
    previous public.manual_refund_requests%ROWTYPE;
    response jsonb;
BEGIN
    PERFORM 1 FROM public.business_receipts b JOIN public.shops s ON s.id = b.shop_id
      WHERE b.id = p_receipt_id AND s.owner_id = auth.uid() FOR UPDATE OF b;
    IF NOT FOUND THEN RAISE EXCEPTION 'RECEIPT_NOT_FOUND_OR_FORBIDDEN'; END IF;
    SELECT * INTO previous FROM public.manual_refund_requests
      WHERE receipt_id = p_receipt_id AND operation_id = p_operation_id;
    IF FOUND THEN
        IF previous.items IS DISTINCT FROM p_items THEN RAISE EXCEPTION 'REFUND_REQUEST_CHANGED'; END IF;
        RETURN previous.result || '{"idempotent_replay":true}'::jsonb;
    END IF;
    IF p_operation_id IS NULL OR jsonb_typeof(p_items) IS DISTINCT FROM 'array'
       OR jsonb_array_length(p_items) = 0 THEN RAISE EXCEPTION 'INVALID_REFUND_REQUEST'; END IF;
    IF EXISTS (
        SELECT 1 FROM jsonb_to_recordset(p_items) AS req(item_id uuid, expected_qty integer)
        LEFT JOIN public.receipt_items i ON i.id = req.item_id AND i.receipt_id = p_receipt_id
        WHERE i.id IS NULL OR req.expected_qty IS DISTINCT FROM coalesce(i.refunded_qty, 0)
    ) THEN RAISE EXCEPTION 'REFUND_STATE_CHANGED'; END IF;
    response := public.change_receipt_lifecycle(p_receipt_id, 'refund', p_reason, p_items);
    INSERT INTO public.manual_refund_requests(receipt_id, operation_id, items, result)
      VALUES (p_receipt_id, p_operation_id, p_items, response);
    RETURN response;
END;
$$;
REVOKE ALL ON FUNCTION public.manual_refund_once(uuid,text,jsonb,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.manual_refund_once(uuid,text,jsonb,uuid) TO authenticated;
