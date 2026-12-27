-- Immutable warranty terms snapshot on issued business_receipts (sig_version = 3)
-- Ensures warranty terms shown on /verify, email receipts, PDF receipts, and buyer dashboard
-- reflect the exact terms in effect when the receipt was issued, and are cryptographically bound
-- into the Ed25519 signature (v3).

ALTER TABLE public.business_receipts
  ADD COLUMN IF NOT EXISTS warranty_terms text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'business_receipts_warranty_terms_check'
      AND conrelid = 'public.business_receipts'::regclass
  ) THEN
    ALTER TABLE public.business_receipts
      ADD CONSTRAINT business_receipts_warranty_terms_check
      CHECK (warranty_terms IS NULL OR char_length(warranty_terms) <= 350);
  END IF;
END $$;

COMMENT ON COLUMN public.business_receipts.warranty_terms IS
  'Immutable snapshot of shop warranty terms at receipt issuance time (max 350 chars, covered by sig_version >= 3).';

-- 1. Protect warranty_terms in immutability triggers
CREATE OR REPLACE FUNCTION public.business_receipts_protect_issued_fields()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_gdpr_erasure boolean := (current_setting('valuon.gdpr_erasure', true) = 'on');
  v_email_backfill boolean := (
    nullif(btrim(coalesce(old.customer_email, '')), '') is null
    and new.customer_email is not null
    and new.customer_user_id is not null
  );
  v_setting_channel boolean := (
    current_setting('valuon.setting_delivery_channel', true) = 'on'
    and old.delivery_channel is null
    and new.delivery_channel = 'buyer_pass'
  );
begin
  if new.shop_id is distinct from old.shop_id
     or (new.customer_email is distinct from old.customer_email
         and not (v_gdpr_erasure and new.customer_email is null)
         and not v_email_backfill)
     or (new.delivery_channel is distinct from old.delivery_channel
         and not v_setting_channel)
     or new.net_total is distinct from old.net_total
     or new.vat_amount is distinct from old.vat_amount
     or new.gross_total is distinct from old.gross_total
     or new.purchase_date is distinct from old.purchase_date
     or new.payment_method is distinct from old.payment_method
     or new.fiscal_hash is distinct from old.fiscal_hash
     or new.shop_name is distinct from old.shop_name
     or new.tax_id is distinct from old.tax_id
     or new.address is distinct from old.address
     or new.receipt_number is distinct from old.receipt_number
     or new.logo_path is distinct from old.logo_path
     or new.country is distinct from old.country
     or new.pos_terminal_id is distinct from old.pos_terminal_id
     or new.pos_serial is distinct from old.pos_serial
     or new.currency is distinct from old.currency
     or new.warranty_terms is distinct from old.warranty_terms
  then
    raise exception 'business_receipts: issued receipts are immutable except for status';
  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.enforce_business_receipt_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
declare
  v_gdpr_erasure boolean := (current_setting('valuon.gdpr_erasure', true) = 'on');
  v_email_backfill boolean := (
    nullif(btrim(coalesce(old.customer_email, '')), '') is null
    and new.customer_email is not null
    and new.customer_user_id is not null
  );
  v_setting_channel boolean := (
    current_setting('valuon.setting_delivery_channel', true) = 'on'
    and old.delivery_channel is null
    and new.delivery_channel = 'buyer_pass'
  );
begin
  if new.id is distinct from old.id
     or new.shop_id is distinct from old.shop_id
     or new.receipt_number is distinct from old.receipt_number
     or (new.customer_email is distinct from old.customer_email
         and not (v_gdpr_erasure and new.customer_email is null)
         and not v_email_backfill)
     or (new.delivery_channel is distinct from old.delivery_channel
         and not v_setting_channel)
     or new.purchase_date is distinct from old.purchase_date
     or new.payment_method is distinct from old.payment_method
     or new.net_total is distinct from old.net_total
     or new.vat_amount is distinct from old.vat_amount
     or new.gross_total is distinct from old.gross_total
     or new.currency is distinct from old.currency
     or new.fiscal_hash is distinct from old.fiscal_hash
     or new.shop_name is distinct from old.shop_name
     or new.pos_terminal_id is distinct from old.pos_terminal_id
     or new.pos_serial is distinct from old.pos_serial
     or new.warranty_terms is distinct from old.warranty_terms
     or new.created_at is distinct from old.created_at then
    raise exception 'RECEIPT_IMMUTABLE: financial and identity fields of an issued receipt cannot be modified';
  end if;

  if old.lifecycle_status in ('voided', 'refunded')
     and new.lifecycle_status is distinct from old.lifecycle_status then
    raise exception 'RECEIPT_ALREADY_CLOSED: terminal receipt status cannot be reverted';
  end if;

  return new;
end;
$function$;

-- 2. Extend issue_business_receipt with p_warranty_terms (drop old 26-arg overload first)
DROP FUNCTION IF EXISTS public.issue_business_receipt(
  uuid, text, numeric, numeric, numeric, timestamp with time zone, text, text, text,
  text, text, text, text, text, text, uuid, text, jsonb, bigint, smallint,
  text, text, uuid, text, text, text
);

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
  p_external_order_id text DEFAULT NULL::text,
  p_warranty_terms text DEFAULT NULL::text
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
  v_warranty_terms text := left(nullif(btrim(coalesce(p_warranty_terms, '')), ''), 350);
begin
  insert into public.business_receipts (
    receipt_number, sig_version, idempotency_key,
    shop_id, customer_email, customer_phone, customer_user_id,
    net_total, vat_amount, gross_total,
    purchase_date, payment_method, status, fiscal_hash,
    shop_name, tax_id, address, logo_path, country, currency,
    pos_terminal_id, pos_serial,
    short_code, claim_token, claim_expires_at, external_order_id,
    warranty_terms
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
    nullif(btrim(coalesce(p_external_order_id, '')), ''),
    v_warranty_terms
  )
  returning * into v_receipt;

  insert into public.receipt_items (
    receipt_id, item_name, item_kind, serial_number, external_line_item_id,
    qty, unit_price, vat_rate, warranty_months, warranty_days,
    discount_rate, category, net_total, vat_amount, gross_total, sort_order, currency
  )
  select
    v_receipt.id,
    (item->>'item_name'),
    case when item->>'item_kind' = 'service' then 'service' else 'product' end,
    left(nullif(btrim(coalesce(item->>'serial_number', '')), ''), 80),
    left(nullif(btrim(coalesce(item->>'external_line_item_id', '')), ''), 120),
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
    'external_order_id', v_receipt.external_order_id,
    'warranty_terms', v_receipt.warranty_terms
  );
end;
$function$;

REVOKE ALL ON FUNCTION public.issue_business_receipt(
  uuid, text, numeric, numeric, numeric, timestamp with time zone, text, text, text,
  text, text, text, text, text, text, uuid, text, jsonb, bigint, smallint,
  text, text, uuid, text, text, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_business_receipt(
  uuid, text, numeric, numeric, numeric, timestamp with time zone, text, text, text,
  text, text, text, text, text, text, uuid, text, jsonb, bigint, smallint,
  text, text, uuid, text, text, text, text
) TO service_role;

-- 3. Forward p_sig_version and p_warranty_terms in issue_buyer_pass_receipt
CREATE OR REPLACE FUNCTION public.issue_buyer_pass_receipt(
  p_actor uuid,
  p_binding uuid,
  p_draft uuid,
  p_digest text,
  p jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
declare
    s uuid := (p->>'p_shop_id')::uuid;
    k text := p->>'p_idempotency_key';
    v public.buyer_passes;
    r public.business_receipts;
    result jsonb;
begin
    if nullif(k,'') is null or not exists(select from public.shops where id=s and owner_id=p_actor for share)
        then raise exception 'pass_unavailable'; end if;
    perform public.lock_receipt_issue(s,k);
    select * into r from public.business_receipts where shop_id=s and idempotency_key=k;
    if found then
        if not exists(select from public.buyer_pass_issues where receipt=r.id and binding=p_binding
            and draft=p_draft and digest=p_digest) then raise exception 'issue_conflict'; end if;
    else
        select * into v from public.buyer_passes where binding=p_binding and draft=p_draft and shop=s
            and actor=p_actor and state='bound' and digest=p_digest for update;
        if not found or v.expires_at<=clock_timestamp() or v.amount is distinct from (p->>'p_gross_total')::numeric
            or v.currency is distinct from p->>'p_currency' then raise exception 'pass_unavailable'; end if;
        result := public.issue_business_receipt(
            s,null,(p->>'p_net_total')::numeric,(p->>'p_vat_amount')::numeric,(p->>'p_gross_total')::numeric,
            (p->>'p_purchase_date')::timestamptz,p->>'p_payment_method','verified',p->>'p_fiscal_hash',
            p->>'p_shop_name',p->>'p_tax_id',p->>'p_address',p->>'p_logo_path',p->>'p_country',v.currency,
            (p->>'p_pos_terminal_id')::uuid,p->>'p_pos_serial',p->'p_items',(p->>'p_receipt_number')::bigint,
            coalesce((p->>'p_sig_version')::smallint, 3),k,null,v.buyer,p->>'p_short_code',null,null,
            p->>'p_warranty_terms');
        perform set_config('valuon.setting_delivery_channel', 'on', true);
        update public.business_receipts set delivery_channel='buyer_pass' where id=(result->>'id')::uuid returning * into r;
        perform set_config('valuon.setting_delivery_channel', '', true);
        insert into public.buyer_pass_issues values(r.id,p_binding,p_draft,p_digest);
        update public.buyer_passes set state='consumed',receipt=r.id,token_hash=null where id=v.id;
    end if;
    return jsonb_build_object('id',r.id,'receipt_number',r.receipt_number,'status',r.status,'sig_version',r.sig_version,
        'net_total',r.net_total,'vat_amount',r.vat_amount,'gross_total',r.gross_total,'currency',r.currency,
        'pos_serial',r.pos_serial,'short_code',r.short_code,'fiscal_hash',r.fiscal_hash,
        'warranty_terms',r.warranty_terms,
        'delivery_channel','buyer_pass','idempotent_replay',result is null);
end;
$function$;

REVOKE ALL ON FUNCTION public.issue_buyer_pass_receipt(uuid, uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_buyer_pass_receipt(uuid, uuid, uuid, text, jsonb) TO service_role;

-- 4. Return receipt.warranty_terms (and shop.warranty_terms for legacy sig_version < 3 fallback) in verify_get_receipt
CREATE OR REPLACE FUNCTION public.verify_get_receipt(
    p_fiscal_hash text DEFAULT NULL,
    p_short_code text DEFAULT NULL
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
    v_shop_warranty_terms text;
    v_items jsonb;
    v_refund_events jsonb;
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

    select shop_name, tax_id, public_key, logo_path, warranty_terms
    into v_shop_name, v_shop_tax_id, v_shop_public_key, v_shop_logo_path, v_shop_warranty_terms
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

    select coalesce(jsonb_agg(
        jsonb_build_object(
            'event_type', re.event_type,
            'amount_delta', coalesce(re.amount_delta, 0),
            'pass_verified', coalesce(re.pass_verified, false),
            'created_at', re.created_at
        ) order by re.created_at asc, re.id asc
    ), '[]'::jsonb)
    into v_refund_events
    from public.receipt_events re
    where re.receipt_id = v_receipt.id
      and re.event_type in ('partially_refunded', 'refunded', 'voided');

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
            'refund_pass_verified', coalesce(v_receipt.refund_pass_verified, false),
            'refund_events', v_refund_events,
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
            'warranty_terms', v_receipt.warranty_terms,
            'items', v_items
        ),
        jsonb_build_object(
            'shop_name', v_shop_name,
            'tax_id', v_shop_tax_id,
            'public_key', v_shop_public_key,
            'logo_path', v_shop_logo_path,
            'warranty_terms', v_shop_warranty_terms
        );
end;
$function$;

REVOKE ALL ON FUNCTION public.verify_get_receipt(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_get_receipt(text, text) TO service_role;
