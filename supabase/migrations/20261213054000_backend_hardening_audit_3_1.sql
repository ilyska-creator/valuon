-- Audit 3.1 Backend & DB Hardening
-- 3.1.1: Atomic short_code, claim_token, external_order_id in issue_business_receipt
-- 3.1.2: Idempotent capture of drifted tables/columns (shop_integrations, ecom_webhook_events, warranty_days)
-- 3.1.4: Explicit REVOKE EXECUTE on digest & trigger functions
-- 3.1.9: Advisory transaction locks for 10 API keys / 10 shops limit

CREATE OR REPLACE FUNCTION public.issue_business_receipt(
  p_shop_id uuid,
  p_customer_email text,
  p_net_total numeric,
  p_vat_amount numeric,
  p_gross_total numeric,
  p_purchase_date timestamp with time zone,
  p_payment_method text,
  p_status text,
  p_fiscal_hash text,
  p_shop_name text,
  p_tax_id text,
  p_address text,
  p_logo_path text,
  p_country text,
  p_currency text,
  p_pos_terminal_id uuid,
  p_pos_serial text,
  p_items jsonb,
  p_receipt_number bigint,
  p_sig_version smallint,
  p_idempotency_key text DEFAULT NULL::text,
  p_customer_phone text DEFAULT NULL::text,
  p_customer_user_id uuid DEFAULT NULL::uuid,
  p_short_code text DEFAULT NULL::text,
  p_claim_token text DEFAULT NULL::text,
  p_external_order_id text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
declare
  v_receipt public.business_receipts%rowtype;
  v_claim_token text := nullif(btrim(coalesce(p_claim_token, '')), '');
  v_claim_expires_at timestamptz := case when v_claim_token is not null then now() + interval '7 days' else null end;
begin
  insert into public.business_receipts (
    receipt_number, sig_version, idempotency_key,
    shop_id, customer_email, customer_phone, customer_user_id,
    net_total, vat_amount, gross_total,
    purchase_date, payment_method, status, fiscal_hash,
    shop_name, tax_id, address, logo_path, country, currency,
    pos_terminal_id, pos_serial,
    short_code, claim_token, claim_expires_at, external_order_id
  ) values (
    coalesce(p_receipt_number, nextval('public.receipt_number_seq'::regclass)),
    coalesce(p_sig_version, 1),
    nullif(btrim(coalesce(p_idempotency_key, '')), ''),
    p_shop_id, p_customer_email, nullif(btrim(coalesce(p_customer_phone, '')), ''), p_customer_user_id,
    p_net_total, p_vat_amount, p_gross_total,
    p_purchase_date, p_payment_method, p_status, p_fiscal_hash,
    p_shop_name, p_tax_id, p_address, p_logo_path, p_country, p_currency,
    p_pos_terminal_id, p_pos_serial,
    nullif(btrim(coalesce(p_short_code, '')), ''),
    v_claim_token,
    v_claim_expires_at,
    nullif(btrim(coalesce(p_external_order_id, '')), '')
  )
  returning * into v_receipt;

  insert into public.receipt_items (
    receipt_id, item_name, item_kind, qty, unit_price, vat_rate, warranty_months, warranty_days,
    discount_rate, category, net_total, vat_amount, gross_total, sort_order, currency
  )
  select
    v_receipt.id,
    (item->>'item_name'),
    case when item->>'item_kind' = 'service' then 'service' else 'product' end,
    (item->>'qty')::numeric,
    (item->>'unit_price')::numeric,
    (item->>'vat_rate')::numeric,
    coalesce((item->>'warranty_months')::integer, 0),
    coalesce((item->>'warranty_days')::integer, 0),
    (item->>'discount_rate')::numeric,
    nullif(item->>'category', ''),
    (item->>'net_total')::numeric,
    (item->>'vat_amount')::numeric,
    (item->>'gross_total')::numeric,
    (item->>'sort_order')::integer,
    p_currency
  from jsonb_array_elements(p_items) as item;

  return jsonb_build_object(
    'id', v_receipt.id,
    'receipt_number', v_receipt.receipt_number,
    'sig_version', v_receipt.sig_version,
    'short_code', v_receipt.short_code,
    'claim_token', v_receipt.claim_token,
    'claim_expires_at', v_receipt.claim_expires_at,
    'external_order_id', v_receipt.external_order_id
  );
end;
$function$;

REVOKE ALL ON FUNCTION public.issue_business_receipt(
  uuid, text, numeric, numeric, numeric, timestamptz, text, text, text,
  text, text, text, text, text, text, uuid, text, jsonb, bigint, smallint,
  text, text, uuid, text, text, text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.issue_business_receipt(
  uuid, text, numeric, numeric, numeric, timestamptz, text, text, text,
  text, text, text, text, text, text, uuid, text, jsonb, bigint, smallint,
  text, text, uuid, text, text, text
) TO service_role;

CREATE TABLE IF NOT EXISTS public.shop_integrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  provider text NOT NULL,
  webhook_token text NOT NULL,
  signing_secret text NOT NULL DEFAULT '',
  default_warranty_months integer NOT NULL DEFAULT 24,
  is_active boolean NOT NULL DEFAULT true,
  last_event_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ecom_webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  provider text NOT NULL,
  topic text NOT NULL,
  external_order_id text,
  status text NOT NULL,
  receipt_number integer,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.receipt_items ADD COLUMN IF NOT EXISTS warranty_days integer NOT NULL DEFAULT 0;
ALTER TABLE public.items ADD COLUMN IF NOT EXISTS warranty_days integer NOT NULL DEFAULT 0;

REVOKE EXECUTE ON FUNCTION public.generate_weekly_digest_notifications() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.trg_dispatch_notification_push() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.trg_notify_business_receipt_bound() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.trg_notify_item_warranty_sync() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.trg_notify_receipt_event() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.create_shop_api_key(p_shop_id uuid, p_name text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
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

  PERFORM pg_advisory_xact_lock(hashtext('create_shop_api_key:' || p_shop_id::text));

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
$function$;

CREATE OR REPLACE FUNCTION public.trg_enforce_shop_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_count integer;
BEGIN
  IF NEW.owner_id IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('create_shop:' || NEW.owner_id::text));
  SELECT COUNT(*) INTO v_count
  FROM public.shops
  WHERE owner_id = NEW.owner_id;
  IF v_count >= 10 THEN
    RAISE EXCEPTION 'SHOP_LIMIT_REACHED';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.trg_enforce_shop_limit() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'enforce_shop_limit_before_insert'
      AND tgrelid = 'public.shops'::regclass
  ) THEN
    CREATE TRIGGER enforce_shop_limit_before_insert
      BEFORE INSERT ON public.shops
      FOR EACH ROW
      EXECUTE FUNCTION public.trg_enforce_shop_limit();
  END IF;
END $$;
