-- Add optional IMEI / Serial Number per line item on B2B receipts
ALTER TABLE public.receipt_items
  ADD COLUMN IF NOT EXISTS serial_number text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'receipt_items_serial_number_len_chk'
      AND conrelid = 'public.receipt_items'::regclass
  ) THEN
    ALTER TABLE public.receipt_items
      ADD CONSTRAINT receipt_items_serial_number_len_chk
      CHECK (serial_number IS NULL OR char_length(serial_number) <= 80);
  END IF;
END $$;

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
    receipt_id, item_name, item_kind, serial_number, qty, unit_price, vat_rate, warranty_months, warranty_days,
    discount_rate, category, net_total, vat_amount, gross_total, sort_order, currency
  )
  select
    v_receipt.id,
    (item->>'item_name'),
    case when item->>'item_kind' = 'service' then 'service' else 'product' end,
    left(nullif(btrim(coalesce(item->>'serial_number', '')), ''), 80),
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

CREATE OR REPLACE FUNCTION public.verify_get_receipt(
  p_fiscal_hash text DEFAULT NULL::text,
  p_short_code text DEFAULT NULL::text
)
RETURNS TABLE(found boolean, receipt jsonb, shop jsonb)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
declare
    v_receipt public.business_receipts%rowtype;
    v_shop_name text;
    v_shop_tax_id text;
    v_shop_public_key text;
    v_shop_logo_path text;
    v_items jsonb;
begin
    if nullif(btrim(coalesce(p_fiscal_hash, '')), '') is not null then
        select * into v_receipt
        from public.business_receipts
        where fiscal_hash = p_fiscal_hash
        limit 1;
    elsif nullif(btrim(coalesce(p_short_code, '')), '') is not null then
        select * into v_receipt
        from public.business_receipts
        where short_code = p_short_code
        limit 1;
    end if;

    if not found then
        return query select false, null::jsonb, null::jsonb;
        return;
    end if;

    select shop_name, tax_id, public_key, logo_path
    into v_shop_name, v_shop_tax_id, v_shop_public_key, v_shop_logo_path
    from public.shops
    where id = v_receipt.shop_id;

    select coalesce(jsonb_agg(
        jsonb_build_object(
            'item_name', ri.item_name,
            'item_kind', coalesce(ri.item_kind, 'product'),
            'serial_number', ri.serial_number,
            'qty', ri.qty,
            'unit_price', ri.unit_price,
            'discount_rate', coalesce(ri.discount_rate, 0),
            'vat_rate', ri.vat_rate,
            'warranty_months', ri.warranty_months,
            'warranty_days', coalesce(ri.warranty_days, 0),
            'net_total', ri.net_total,
            'vat_amount', ri.vat_amount,
            'gross_total', ri.gross_total,
            'refunded_qty', coalesce(ri.refunded_qty, 0)
        ) order by ri.sort_order
    ), '[]'::jsonb)
    into v_items
    from public.receipt_items ri
    where ri.receipt_id = v_receipt.id;

    return query select
        true,
        jsonb_build_object(
            'id', v_receipt.id,
            'sig_version', coalesce(v_receipt.sig_version, 1),
            'receipt_number', v_receipt.receipt_number,
            'tax_id', coalesce(v_receipt.tax_id, v_shop_tax_id),
            'address', v_receipt.address,
            'country', v_receipt.country,
            'purchase_date', v_receipt.purchase_date,
            'payment_method', v_receipt.payment_method,
            'pos_serial', v_receipt.pos_serial,
            'status', v_receipt.status,
            'lifecycle_status', coalesce(v_receipt.lifecycle_status, 'active'),
            'status_changed_at', v_receipt.status_changed_at,
            'status_reason', v_receipt.status_reason,
            'refunded_amount', coalesce(v_receipt.refunded_amount, 0),
            'net_total', v_receipt.net_total,
            'vat_amount', v_receipt.vat_amount,
            'gross_total', v_receipt.gross_total,
            'currency', v_receipt.currency,
            'fiscal_hash', v_receipt.fiscal_hash,
            'short_code', v_receipt.short_code,
            'claim_token', v_receipt.claim_token,
            'claim_expires_at', v_receipt.claim_expires_at,
            'customer_user_id', v_receipt.customer_user_id,
            'customer_email', v_receipt.customer_email,
            'items', v_items
        ),
        jsonb_build_object(
            'shop_name', v_shop_name,
            'tax_id', v_shop_tax_id,
            'public_key', v_shop_public_key,
            'logo_path', v_shop_logo_path
        );
end;
$function$;

REVOKE ALL ON FUNCTION public.verify_get_receipt(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_get_receipt(text, text) TO service_role;
