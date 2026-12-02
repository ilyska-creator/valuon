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
  p_customer_user_id uuid DEFAULT NULL::uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
declare
  v_receipt public.business_receipts%rowtype;
begin
  insert into public.business_receipts (
    receipt_number, sig_version, idempotency_key,
    shop_id, customer_email, customer_phone, customer_user_id,
    net_total, vat_amount, gross_total,
    purchase_date, payment_method, status, fiscal_hash,
    shop_name, tax_id, address, logo_path, country, currency,
    pos_terminal_id, pos_serial
  ) values (
    coalesce(p_receipt_number, nextval('public.receipt_number_seq'::regclass)),
    coalesce(p_sig_version, 1),
    nullif(btrim(coalesce(p_idempotency_key, '')), ''),
    p_shop_id, p_customer_email, nullif(btrim(coalesce(p_customer_phone, '')), ''), p_customer_user_id,
    p_net_total, p_vat_amount, p_gross_total,
    p_purchase_date, p_payment_method, p_status, p_fiscal_hash,
    p_shop_name, p_tax_id, p_address, p_logo_path, p_country, p_currency,
    p_pos_terminal_id, p_pos_serial
  )
  returning * into v_receipt;

  insert into public.receipt_items (
    receipt_id, item_name, item_kind, qty, unit_price, vat_rate, warranty_months,
    discount_rate, category, net_total, vat_amount, gross_total, sort_order, currency
  )
  select
    v_receipt.id,
    (item->>'item_name'),
    case when item->>'item_kind' = 'service' then 'service' else 'product' end,
    (item->>'qty')::numeric,
    (item->>'unit_price')::numeric,
    (item->>'vat_rate')::numeric,
    (item->>'warranty_months')::integer,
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
    'sig_version', v_receipt.sig_version
  );
end;
$function$;

REVOKE ALL ON FUNCTION public.issue_business_receipt(
  uuid, text, numeric, numeric, numeric, timestamp with time zone,
  text, text, text, text, text, text, text, text, text, uuid, text,
  jsonb, bigint, smallint, text, text, uuid
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.issue_business_receipt(
  uuid, text, numeric, numeric, numeric, timestamp with time zone,
  text, text, text, text, text, text, text, text, text, uuid, text,
  jsonb, bigint, smallint, text, text, uuid
) TO service_role;
