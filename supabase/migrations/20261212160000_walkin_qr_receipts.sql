-- Walk-in QR receipts (contactless issuance + one-time claim_token binding)

ALTER TABLE public.business_receipts
  ALTER COLUMN customer_email DROP NOT NULL;

ALTER TABLE public.business_receipts
  ADD COLUMN IF NOT EXISTS claim_token text,
  ADD COLUMN IF NOT EXISTS claim_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS claimed_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS business_receipts_claim_token_uidx
  ON public.business_receipts (claim_token)
  WHERE claim_token IS NOT NULL;

CREATE OR REPLACE FUNCTION public.claim_walkin_receipt(p_claim_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_email text;
  v_token text := nullif(btrim(coalesce(p_claim_token, '')), '');
  v_rec public.business_receipts%rowtype;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unauthorized');
  END IF;

  IF v_token IS NULL OR length(v_token) < 16 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_token');
  END IF;

  SELECT * INTO v_rec
  FROM public.business_receipts
  WHERE claim_token = v_token
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_or_claimed');
  END IF;

  IF v_rec.customer_user_id IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_claimed');
  END IF;

  IF coalesce(v_rec.lifecycle_status, 'active') IN ('voided', 'refunded')
     OR v_rec.status = 'voided' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'receipt_inactive');
  END IF;

  IF v_rec.claim_expires_at IS NOT NULL AND v_rec.claim_expires_at < now() THEN
    RETURN jsonb_build_object('ok', false, 'error', 'expired');
  END IF;

  SELECT lower(btrim(email)) INTO v_email
  FROM auth.users
  WHERE id = v_uid;

  UPDATE public.business_receipts
  SET
    customer_user_id = v_uid,
    customer_email = COALESCE(NULLIF(btrim(COALESCE(customer_email, '')), ''), v_email),
    status = 'verified',
    claim_token = NULL,
    claimed_at = now()
  WHERE id = v_rec.id;

  RETURN jsonb_build_object(
    'ok', true,
    'receipt_id', v_rec.id,
    'receipt_number', v_rec.receipt_number,
    'shop_name', v_rec.shop_name,
    'gross_total', v_rec.gross_total,
    'currency', v_rec.currency
  );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_walkin_receipt(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_walkin_receipt(text) TO authenticated;
