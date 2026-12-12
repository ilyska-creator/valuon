-- Stage 1: Shop API Keys + external_order_id + service-role lifecycle helper for Public REST API

CREATE TABLE IF NOT EXISTS public.shop_api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  key_prefix text NOT NULL,
  key_hash text NOT NULL UNIQUE,
  scopes text[] NOT NULL DEFAULT ARRAY['receipts:write', 'receipts:read']::text[],
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS shop_api_keys_shop_id_created_idx
  ON public.shop_api_keys (shop_id, created_at DESC);

ALTER TABLE public.shop_api_keys ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.shop_api_keys FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, shop_id, name, key_prefix, scopes, last_used_at, revoked_at, created_at)
  ON public.shop_api_keys TO authenticated;
GRANT ALL ON public.shop_api_keys TO service_role;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'shop_api_keys' AND policyname = 'shop_api_keys_owner_select'
  ) THEN
    CREATE POLICY shop_api_keys_owner_select
      ON public.shop_api_keys
      FOR SELECT
      TO authenticated
      USING (
        EXISTS (
          SELECT 1 FROM public.shops s
          WHERE s.id = shop_api_keys.shop_id
            AND s.owner_id = (SELECT auth.uid())
        )
      );
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.create_shop_api_key(
  p_shop_id uuid,
  p_name text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_name text := btrim(COALESCE(p_name, ''));
  v_active_count integer := 0;
  v_raw_key text;
  v_prefix text;
  v_hash text;
  v_row public.shop_api_keys%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;

  IF length(v_name) < 1 OR length(v_name) > 80 THEN
    RAISE EXCEPTION 'INVALID_KEY_NAME';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.shops s
    WHERE s.id = p_shop_id AND s.owner_id = v_uid
  ) THEN
    RAISE EXCEPTION 'SHOP_NOT_FOUND_OR_FORBIDDEN';
  END IF;

  SELECT COUNT(*) INTO v_active_count
  FROM public.shop_api_keys
  WHERE shop_id = p_shop_id AND revoked_at IS NULL;

  IF v_active_count >= 10 THEN
    RAISE EXCEPTION 'API_KEY_LIMIT_REACHED';
  END IF;

  v_raw_key := 'vl_live_' || encode(gen_random_bytes(24), 'hex');
  v_prefix := left(v_raw_key, 16) || '…' || right(v_raw_key, 4);
  v_hash := encode(digest(v_raw_key, 'sha256'), 'hex');

  INSERT INTO public.shop_api_keys (shop_id, name, key_prefix, key_hash)
  VALUES (p_shop_id, v_name, v_prefix, v_hash)
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'id', v_row.id,
    'shop_id', v_row.shop_id,
    'name', v_row.name,
    'key_prefix', v_row.key_prefix,
    'scopes', v_row.scopes,
    'created_at', v_row.created_at,
    'api_key', v_raw_key
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_shop_api_key(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_shop_api_key(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.revoke_shop_api_key(p_key_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_updated integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;

  UPDATE public.shop_api_keys k
  SET revoked_at = COALESCE(k.revoked_at, now())
  FROM public.shops s
  WHERE k.id = p_key_id
    AND s.id = k.shop_id
    AND s.owner_id = v_uid;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated = 0 THEN
    RAISE EXCEPTION 'API_KEY_NOT_FOUND_OR_FORBIDDEN';
  END IF;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_shop_api_key(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_shop_api_key(uuid) TO authenticated;

ALTER TABLE public.business_receipts
  ADD COLUMN IF NOT EXISTS external_order_id text;

CREATE INDEX IF NOT EXISTS business_receipts_shop_external_order_idx
  ON public.business_receipts (shop_id, external_order_id)
  WHERE external_order_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.api_change_receipt_lifecycle(
  p_shop_id uuid,
  p_actor_id uuid,
  p_receipt_id uuid,
  p_action text,
  p_reason text,
  p_items jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_reason text := btrim(COALESCE(p_reason, ''));
  v_now timestamptz := now();
  v_receipt record;
  v_req record;
  v_item record;
  v_already integer;
  v_remaining integer;
  v_line_delta numeric(12, 2);
  v_delta_total numeric(12, 2) := 0;
  v_new_refunded_amount numeric(12, 2);
  v_new_status text;
  v_still_active_count integer := 0;
  v_snapshot jsonb := '[]'::jsonb;
  v_total_items_count integer := 0;
BEGIN
  IF p_action NOT IN ('void', 'refund') THEN
    RAISE EXCEPTION 'INVALID_ACTION: expected void or refund';
  END IF;

  IF length(v_reason) < 1 OR length(v_reason) > 300 THEN
    RAISE EXCEPTION 'INVALID_REASON: reason must be between 1 and 300 characters';
  END IF;

  SELECT br.*
  INTO v_receipt
  FROM public.business_receipts br
  WHERE br.id = p_receipt_id
    AND br.shop_id = p_shop_id
  FOR UPDATE OF br;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RECEIPT_NOT_FOUND_OR_FORBIDDEN';
  END IF;

  IF v_receipt.lifecycle_status IN ('voided', 'refunded') THEN
    RAISE EXCEPTION 'RECEIPT_ALREADY_CLOSED';
  END IF;

  IF p_action = 'void' THEN
    IF v_receipt.lifecycle_status <> 'active' THEN
      RAISE EXCEPTION 'VOID_NOT_ALLOWED_AFTER_PARTIAL_REFUND';
    END IF;

    IF v_now > v_receipt.created_at + interval '24 hours' THEN
      RAISE EXCEPTION 'VOID_WINDOW_EXPIRED';
    END IF;

    UPDATE public.business_receipts
    SET lifecycle_status = 'voided',
        status_changed_at = v_now,
        status_reason = v_reason,
        refunded_amount = 0
    WHERE id = p_receipt_id;

    INSERT INTO public.receipt_events (
      receipt_id, event_type, actor_id, reason, amount_delta, items_snapshot, created_at
    ) VALUES (
      p_receipt_id, 'voided', p_actor_id, v_reason, 0, NULL, v_now
    );

    RETURN jsonb_build_object(
      'receipt_id', p_receipt_id,
      'lifecycle_status', 'voided',
      'refunded_amount', 0,
      'status_changed_at', v_now
    );
  END IF;

  SELECT COUNT(*) INTO v_total_items_count
  FROM public.receipt_items
  WHERE receipt_id = p_receipt_id;

  IF p_items IS NULL THEN
    FOR v_item IN
      SELECT *
      FROM public.receipt_items
      WHERE receipt_id = p_receipt_id
      ORDER BY sort_order, id
      FOR UPDATE
    LOOP
      v_already := COALESCE(v_item.refunded_qty, 0);
      v_remaining := v_item.qty - v_already;
      IF v_remaining <= 0 THEN
        CONTINUE;
      END IF;

      v_line_delta := GREATEST(0, v_item.gross_total - ROUND(v_item.gross_total * v_already / v_item.qty, 2));
      v_delta_total := v_delta_total + v_line_delta;

      UPDATE public.receipt_items
      SET refunded_qty = v_item.qty
      WHERE id = v_item.id;

      v_snapshot := v_snapshot || jsonb_build_array(jsonb_build_object(
        'item_id', v_item.id,
        'item_name', v_item.item_name,
        'qty', v_remaining,
        'amount_delta', v_line_delta
      ));
    END LOOP;

    v_new_status := 'refunded';
    v_new_refunded_amount := v_receipt.gross_total;
    IF v_total_items_count = 0 THEN
      v_delta_total := GREATEST(0, v_receipt.gross_total - COALESCE(v_receipt.refunded_amount, 0));
    END IF;
  ELSE
    IF jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
      RAISE EXCEPTION 'INVALID_ITEMS: at least one item must be selected for refund';
    END IF;

    FOR v_req IN
      SELECT
        (elem->>'item_id')::uuid AS item_id,
        SUM((elem->>'qty')::integer) AS req_qty,
        MIN((elem->>'qty')::integer) AS min_qty
      FROM jsonb_array_elements(p_items) AS elem
      GROUP BY (elem->>'item_id')::uuid
    LOOP
      IF v_req.item_id IS NULL OR v_req.min_qty IS NULL OR v_req.min_qty <= 0 THEN
        RAISE EXCEPTION 'INVALID_REFUND_QTY';
      END IF;

      SELECT *
      INTO v_item
      FROM public.receipt_items
      WHERE id = v_req.item_id
        AND receipt_id = p_receipt_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'RECEIPT_ITEM_NOT_FOUND';
      END IF;

      v_already := COALESCE(v_item.refunded_qty, 0);
      v_remaining := v_item.qty - v_already;

      IF v_req.req_qty > v_remaining THEN
        RAISE EXCEPTION 'INVALID_REFUND_QTY: exceeds remaining quantity';
      END IF;

      v_line_delta := GREATEST(
        0,
        ROUND(v_item.gross_total * (v_already + v_req.req_qty) / v_item.qty, 2)
          - ROUND(v_item.gross_total * v_already / v_item.qty, 2)
      );

      v_delta_total := v_delta_total + v_line_delta;

      UPDATE public.receipt_items
      SET refunded_qty = v_already + v_req.req_qty
      WHERE id = v_item.id;

      v_snapshot := v_snapshot || jsonb_build_array(jsonb_build_object(
        'item_id', v_item.id,
        'item_name', v_item.item_name,
        'qty', v_req.req_qty,
        'amount_delta', v_line_delta
      ));
    END LOOP;

    SELECT COUNT(*) INTO v_still_active_count
    FROM public.receipt_items
    WHERE receipt_id = p_receipt_id
      AND COALESCE(refunded_qty, 0) < qty;

    IF v_still_active_count = 0 THEN
      v_new_status := 'refunded';
      v_new_refunded_amount := v_receipt.gross_total;
    ELSE
      v_new_status := 'partially_refunded';
      v_new_refunded_amount := LEAST(
        v_receipt.gross_total,
        COALESCE(v_receipt.refunded_amount, 0) + v_delta_total
      );
    END IF;
  END IF;

  UPDATE public.business_receipts
  SET lifecycle_status = v_new_status,
      status_changed_at = v_now,
      status_reason = v_reason,
      refunded_amount = v_new_refunded_amount
  WHERE id = p_receipt_id;

  INSERT INTO public.receipt_events (
    receipt_id, event_type, actor_id, reason, amount_delta, items_snapshot, created_at
  ) VALUES (
    p_receipt_id, v_new_status, p_actor_id, v_reason, v_delta_total, v_snapshot, v_now
  );

  RETURN jsonb_build_object(
    'receipt_id', p_receipt_id,
    'lifecycle_status', v_new_status,
    'refunded_amount', v_new_refunded_amount,
    'amount_delta', v_delta_total,
    'status_changed_at', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.api_change_receipt_lifecycle(uuid, uuid, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.api_change_receipt_lifecycle(uuid, uuid, uuid, text, text, jsonb) TO service_role;
