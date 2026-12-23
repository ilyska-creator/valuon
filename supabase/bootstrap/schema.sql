-- Empty Supabase projects only. Snapshot through 20261223140516 (PostgreSQL 17+).
SET LOCAL search_path = public, extensions, pg_catalog;
SET LOCAL check_function_bodies = off;
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;


CREATE SEQUENCE public.receipt_number_seq AS bigint START 100001;

CREATE TABLE public.api_rate_limit_events (id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
  bucket text NOT NULL,
  subject text NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL);

CREATE TABLE public.business_receipts (id uuid DEFAULT gen_random_uuid() NOT NULL,
  shop_id uuid NOT NULL,
  customer_email text,
  net_total numeric(10,2) NOT NULL,
  vat_amount numeric(10,2) NOT NULL,
  gross_total numeric(10,2) NOT NULL,
  purchase_date timestamp with time zone NOT NULL,
  payment_method text DEFAULT 'Card'::text,
  status text DEFAULT 'pending'::text NOT NULL,
  fiscal_hash text,
  created_at timestamp with time zone DEFAULT now(),
  shop_name text,
  tax_id text,
  address text,
  receipt_number bigint DEFAULT nextval('receipt_number_seq'::regclass) NOT NULL,
  logo_path text,
  country text,
  pos_terminal_id uuid,
  pos_serial text,
  currency text DEFAULT 'EUR'::text NOT NULL,
  lifecycle_status text DEFAULT 'active'::text NOT NULL,
  status_changed_at timestamp with time zone,
  status_reason text,
  refunded_amount numeric(12,2) DEFAULT 0 NOT NULL,
  customer_phone text,
  customer_user_id uuid,
  sig_version smallint DEFAULT 1 NOT NULL,
  idempotency_key text,
  claim_token text,
  claim_expires_at timestamp with time zone,
  claimed_at timestamp with time zone,
  short_code text,
  external_order_id text);

CREATE TABLE public.delete_account_attempts (id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
  user_id uuid NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL);

CREATE TABLE public.ecom_webhook_events (id uuid DEFAULT gen_random_uuid() NOT NULL,
  shop_id uuid NOT NULL,
  provider text NOT NULL,
  topic text NOT NULL,
  external_order_id text,
  status text NOT NULL,
  receipt_number integer,
  error_message text,
  created_at timestamp with time zone DEFAULT now() NOT NULL);

CREATE TABLE public.items (id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
  user_id uuid NOT NULL,
  name text NOT NULL,
  brand text,
  serial_number text,
  purchase_date date,
  warranty_months integer DEFAULT 12,
  created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
  type text DEFAULT '''other'''::text,
  location text,
  price numeric,
  store_name text,
  updated_at timestamp with time zone DEFAULT now(),
  source_receipt_item_id uuid,
  warranty_end_date date GENERATED ALWAYS AS (
CASE
    WHEN ((warranty_days IS NOT NULL) AND (warranty_days > 0) AND (purchase_date IS NOT NULL)) THEN ((purchase_date + make_interval(days => warranty_days)))::date
    WHEN ((warranty_months IS NOT NULL) AND (warranty_months > 0) AND (purchase_date IS NOT NULL)) THEN ((purchase_date + make_interval(months => warranty_months)))::date
    ELSE NULL::date
END) STORED,
  currency text DEFAULT 'EUR'::text NOT NULL,
  item_kind text DEFAULT 'product'::text NOT NULL,
  warranty_days integer DEFAULT 0 NOT NULL);

CREATE TABLE public.notifications (id uuid DEFAULT gen_random_uuid() NOT NULL,
  user_id uuid NOT NULL,
  type text NOT NULL,
  severity text DEFAULT 'info'::text NOT NULL,
  entity_type text,
  entity_id text,
  payload jsonb DEFAULT '{}'::jsonb NOT NULL,
  dedupe_key text,
  read_at timestamp with time zone,
  dismissed_at timestamp with time zone,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  push_sent_at timestamp with time zone);

CREATE TABLE public.pos_terminals (id uuid DEFAULT gen_random_uuid() NOT NULL,
  shop_id uuid NOT NULL,
  name text NOT NULL,
  serial_number text NOT NULL,
  model text,
  location text,
  is_active boolean DEFAULT true NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL);

CREATE TABLE public.profiles (id uuid NOT NULL,
  expiry_alerts boolean DEFAULT true,
  weekly_digest boolean DEFAULT false,
  updated_at timestamp with time zone DEFAULT now(),
  birthdate date,
  first_name text,
  last_name text,
  email text,
  currency text DEFAULT 'EUR'::text NOT NULL,
  phone text,
  phone_verified boolean DEFAULT false NOT NULL,
  telegram_chat_id bigint,
  telegram_alerts boolean DEFAULT true NOT NULL,
  telegram_lang text DEFAULT 'en'::text NOT NULL,
  calendar_promo_dismissed boolean DEFAULT false NOT NULL);

CREATE TABLE public.push_subscriptions (id uuid DEFAULT gen_random_uuid() NOT NULL,
  user_id uuid NOT NULL,
  endpoint text NOT NULL,
  p256dh text NOT NULL,
  auth text NOT NULL,
  lang text DEFAULT 'en'::text NOT NULL,
  user_agent text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL);

CREATE TABLE public.receipt_events (id uuid DEFAULT gen_random_uuid() NOT NULL,
  receipt_id uuid NOT NULL,
  event_type text NOT NULL,
  actor_id uuid,
  reason text NOT NULL,
  amount_delta numeric(12,2) DEFAULT 0 NOT NULL,
  items_snapshot jsonb,
  created_at timestamp with time zone DEFAULT now() NOT NULL);

CREATE TABLE public.receipt_item_links (receipt_id uuid NOT NULL,
  item_id bigint NOT NULL,
  user_id uuid NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL);

CREATE TABLE public.receipt_items (id uuid DEFAULT gen_random_uuid() NOT NULL,
  receipt_id uuid NOT NULL,
  item_name text NOT NULL,
  qty numeric NOT NULL,
  unit_price numeric NOT NULL,
  vat_rate numeric DEFAULT 0 NOT NULL,
  warranty_months integer DEFAULT 0 NOT NULL,
  net_total numeric NOT NULL,
  vat_amount numeric NOT NULL,
  gross_total numeric NOT NULL,
  sort_order integer DEFAULT 0 NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  purchase_date date,
  warranty_end_date date GENERATED ALWAYS AS (
CASE
    WHEN ((warranty_days IS NOT NULL) AND (warranty_days > 0) AND (purchase_date IS NOT NULL)) THEN ((purchase_date + make_interval(days => warranty_days)))::date
    WHEN ((warranty_months IS NOT NULL) AND (warranty_months > 0) AND (purchase_date IS NOT NULL)) THEN ((purchase_date + make_interval(months => warranty_months)))::date
    ELSE NULL::date
END) STORED,
  discount_rate numeric DEFAULT 0 NOT NULL,
  category text,
  currency text DEFAULT 'EUR'::text NOT NULL,
  refunded_qty integer DEFAULT 0 NOT NULL,
  item_kind text DEFAULT 'product'::text NOT NULL,
  warranty_days integer DEFAULT 0 NOT NULL,
  serial_number text);

CREATE TABLE public.receipts (id uuid DEFAULT gen_random_uuid() NOT NULL,
  user_id uuid NOT NULL,
  item_id bigint,
  file_url text NOT NULL,
  file_path text NOT NULL,
  file_type text,
  amount numeric(10,2),
  purchase_date date,
  store_name text,
  created_at timestamp with time zone DEFAULT now(),
  receipt_name text,
  shop_id uuid,
  customer_email text,
  fiscal_hash text,
  currency text DEFAULT 'EUR'::text NOT NULL,
  attachments jsonb DEFAULT '[]'::jsonb);

CREATE TABLE public.shop_api_keys (id uuid DEFAULT gen_random_uuid() NOT NULL,
  shop_id uuid NOT NULL,
  name text NOT NULL,
  key_prefix text NOT NULL,
  key_hash text NOT NULL,
  scopes text[] DEFAULT ARRAY['receipts:write'::text, 'receipts:read'::text] NOT NULL,
  last_used_at timestamp with time zone,
  revoked_at timestamp with time zone,
  created_at timestamp with time zone DEFAULT now() NOT NULL);

CREATE TABLE public.shop_email_daily_usage (shop_id uuid NOT NULL,
  usage_date date DEFAULT CURRENT_DATE NOT NULL,
  sent_count integer DEFAULT 0 NOT NULL,
  brevo_count integer DEFAULT 0 NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL);

CREATE TABLE public.shop_integrations (id uuid DEFAULT gen_random_uuid() NOT NULL,
  shop_id uuid NOT NULL,
  provider text NOT NULL,
  webhook_token text NOT NULL,
  signing_secret text DEFAULT ''::text NOT NULL,
  default_warranty_months integer DEFAULT 24 NOT NULL,
  is_active boolean DEFAULT true NOT NULL,
  last_event_at timestamp with time zone,
  last_error text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL);

CREATE TABLE public.shop_leads (id uuid DEFAULT gen_random_uuid() NOT NULL,
  shop_name text NOT NULL,
  email text NOT NULL,
  notes text,
  pricelist_path text,
  pricelist_name text,
  lang text DEFAULT 'en'::text NOT NULL,
  source text DEFAULT 'repair-shops'::text NOT NULL,
  ip_hash text,
  status text DEFAULT 'new'::text NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL);

CREATE TABLE public.shop_products (id uuid DEFAULT gen_random_uuid() NOT NULL,
  shop_id uuid NOT NULL,
  name text NOT NULL,
  sku text DEFAULT ''::text,
  price numeric(12,2) DEFAULT 0 NOT NULL,
  vat_rate numeric(5,2) DEFAULT 0 NOT NULL,
  warranty_months integer DEFAULT 0 NOT NULL,
  category text DEFAULT ''::text,
  is_active boolean DEFAULT true NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  item_kind text DEFAULT 'product'::text NOT NULL,
  price_incl_vat boolean DEFAULT false NOT NULL,
  warranty_days integer DEFAULT 0 NOT NULL);

CREATE TABLE public.shops (id uuid DEFAULT gen_random_uuid() NOT NULL,
  owner_id uuid,
  shop_name text NOT NULL,
  tax_id text NOT NULL,
  address text NOT NULL,
  created_at timestamp with time zone DEFAULT now(),
  public_key text,
  private_key text,
  logo_path text,
  country text,
  currency text DEFAULT 'EUR'::text NOT NULL,
  contact_email text DEFAULT ''::text,
  contact_phone text DEFAULT ''::text,
  dpa_accepted_at timestamp with time zone,
  dpa_version text,
  onboarding_state jsonb DEFAULT '{}'::jsonb NOT NULL,
  default_vat_rate numeric(5,2) DEFAULT 0 NOT NULL,
  plan text DEFAULT 'starter'::text NOT NULL,
  daily_email_limit integer DEFAULT 30 NOT NULL,
  warranty_terms text);

CREATE TABLE public.telegram_login_tokens (token text NOT NULL,
  poll_secret_hash text NOT NULL,
  status text DEFAULT 'pending'::text NOT NULL,
  telegram_chat_id bigint,
  user_id uuid,
  bound_count integer DEFAULT 0 NOT NULL,
  lang text DEFAULT 'en'::text NOT NULL,
  expires_at timestamp with time zone NOT NULL,
  used_at timestamp with time zone,
  created_at timestamp with time zone DEFAULT now() NOT NULL);

CREATE TABLE public.telegram_verify_tokens (token text NOT NULL,
  user_id uuid NOT NULL,
  telegram_chat_id bigint,
  lang text DEFAULT 'en'::text NOT NULL,
  expires_at timestamp with time zone NOT NULL,
  used_at timestamp with time zone,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  return_origin text,
  error_code text,
  bound_count integer DEFAULT 0 NOT NULL);

CREATE TABLE public.verify_attempts (id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
  ip_hash text NOT NULL,
  fiscal_hash text,
  was_valid boolean,
  created_at timestamp with time zone DEFAULT now() NOT NULL);

CREATE OR REPLACE FUNCTION public.update_updated_at_column()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$function$
;
REVOKE ALL ON FUNCTION update_updated_at_column() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION update_updated_at_column() TO PUBLIC;
GRANT EXECUTE ON FUNCTION update_updated_at_column() TO anon;
GRANT EXECUTE ON FUNCTION update_updated_at_column() TO authenticated;
GRANT EXECUTE ON FUNCTION update_updated_at_column() TO service_role;

CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_full_name text;
  v_first text;
  v_last text;
  v_space_pos int;
BEGIN
  v_full_name := trim(COALESCE(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name', ''));
  v_space_pos := position(' ' in v_full_name);

  v_first := COALESCE(
    NULLIF(trim(new.raw_user_meta_data->>'first_name'), ''),
    NULLIF(trim(new.raw_user_meta_data->>'given_name'), ''),
    CASE WHEN v_space_pos > 0 THEN NULLIF(trim(left(v_full_name, v_space_pos - 1)), '') ELSE NULLIF(v_full_name, '') END
  );

  v_last := COALESCE(
    NULLIF(trim(new.raw_user_meta_data->>'last_name'), ''),
    NULLIF(trim(new.raw_user_meta_data->>'family_name'), ''),
    CASE WHEN v_space_pos > 0 THEN NULLIF(trim(substring(v_full_name from v_space_pos + 1)), '') ELSE NULL END
  );

  INSERT INTO public.profiles (id, email, first_name, last_name, birthdate, expiry_alerts, weekly_digest)
  VALUES (
    new.id,
    NULLIF(lower(trim(COALESCE(new.email, ''))), ''),
    v_first,
    v_last,
    CASE
      WHEN NULLIF(trim(new.raw_user_meta_data->>'birthdate'), '') IS NOT NULL
      THEN (new.raw_user_meta_data->>'birthdate')::DATE
      ELSE NULL
    END,
    true,
    false
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN new;
END;
$function$
;
REVOKE ALL ON FUNCTION handle_new_user() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION handle_new_user() TO service_role;

CREATE OR REPLACE FUNCTION public.check_profile_exists(p_email text)
 RETURNS boolean
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from public.profiles
    where email = lower(trim(p_email))
  );
$function$
;
REVOKE ALL ON FUNCTION check_profile_exists(text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION check_profile_exists(text) TO service_role;

CREATE OR REPLACE FUNCTION public.verify_get_receipt(p_fiscal_hash text)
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
    select * into v_receipt
    from public.business_receipts
    where fiscal_hash = p_fiscal_hash
    limit 1;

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
            'items', v_items
        ),
        jsonb_build_object(
            'shop_name', v_shop_name,
            'tax_id', v_shop_tax_id,
            'public_key', v_shop_public_key,
            'logo_path', v_shop_logo_path
        );
end;
$function$
;
REVOKE ALL ON FUNCTION verify_get_receipt(text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION verify_get_receipt(text) TO service_role;

CREATE OR REPLACE FUNCTION public.check_and_log_verify_attempt(p_ip_hash text, p_fiscal_hash text, p_limit integer DEFAULT 20, p_window interval DEFAULT '00:01:00'::interval)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    v_count int;
begin
    select count(*) into v_count
    from public.verify_attempts
    where ip_hash = p_ip_hash
      and created_at > now() - p_window;

    if v_count >= p_limit then
        return false;
    end if;

    insert into public.verify_attempts (ip_hash, fiscal_hash)
    values (p_ip_hash, p_fiscal_hash);

    return true;
end;
$function$
;
REVOKE ALL ON FUNCTION check_and_log_verify_attempt(text,text,integer,interval) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION check_and_log_verify_attempt(text,text,integer,interval) TO service_role;

CREATE OR REPLACE FUNCTION public.mark_last_verify_attempt(p_ip_hash text, p_valid boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
    update public.verify_attempts
    set was_valid = p_valid
    where id = (
        select id from public.verify_attempts
        where ip_hash = p_ip_hash
        order by created_at desc
        limit 1
    );
end;
$function$
;
REVOKE ALL ON FUNCTION mark_last_verify_attempt(text,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION mark_last_verify_attempt(text,boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.receipt_items_fill_purchase_date()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  IF NEW.purchase_date IS NULL THEN
    NEW.purchase_date := (
      SELECT br.purchase_date
      FROM public.business_receipts br
      WHERE br.id = NEW.receipt_id
    );
  END IF;
  RETURN NEW;
END;
$function$
;
REVOKE ALL ON FUNCTION receipt_items_fill_purchase_date() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION receipt_items_fill_purchase_date() TO PUBLIC;
GRANT EXECUTE ON FUNCTION receipt_items_fill_purchase_date() TO anon;
GRANT EXECUTE ON FUNCTION receipt_items_fill_purchase_date() TO authenticated;
GRANT EXECUTE ON FUNCTION receipt_items_fill_purchase_date() TO service_role;

CREATE OR REPLACE FUNCTION public.bind_pending_receipts()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_email text;
    v_phone text;
    v_count integer := 0;
BEGIN
    IF v_uid IS NULL THEN
        RETURN 0;
    END IF;

    SELECT lower(btrim(u.email))
    INTO v_email
    FROM auth.users u
    WHERE u.id = v_uid;

    SELECT NULLIF(btrim(COALESCE(p.phone, '')), '')
    INTO v_phone
    FROM public.profiles p
    WHERE p.id = v_uid
      AND p.phone_verified = true;

    IF v_email IS NULL AND v_phone IS NULL THEN
        RETURN 0;
    END IF;

    UPDATE public.business_receipts br
    SET
        status = 'verified',
        customer_user_id = v_uid,
        customer_email = COALESCE(NULLIF(btrim(COALESCE(br.customer_email, '')), ''), v_email),
        customer_phone = COALESCE(NULLIF(btrim(COALESCE(br.customer_phone, '')), ''), v_phone)
    WHERE br.status = 'pending'
      AND br.customer_user_id IS NULL
      AND (
          (v_email IS NOT NULL AND br.customer_email IS NOT NULL AND lower(btrim(br.customer_email)) = v_email)
          OR (v_phone IS NOT NULL AND br.customer_phone IS NOT NULL AND br.customer_phone = v_phone)
      );

    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
END;
$function$
;
REVOKE ALL ON FUNCTION bind_pending_receipts() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION bind_pending_receipts() TO authenticated;
GRANT EXECUTE ON FUNCTION bind_pending_receipts() TO service_role;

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
begin
  if new.shop_id is distinct from old.shop_id
     or (new.customer_email is distinct from old.customer_email
         and not (v_gdpr_erasure and new.customer_email is null)
         and not v_email_backfill)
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
  then
    raise exception 'business_receipts: issued receipts are immutable except for status';
  end if;
  return new;
end;
$function$
;
REVOKE ALL ON FUNCTION business_receipts_protect_issued_fields() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION business_receipts_protect_issued_fields() TO PUBLIC;
GRANT EXECUTE ON FUNCTION business_receipts_protect_issued_fields() TO anon;
GRANT EXECUTE ON FUNCTION business_receipts_protect_issued_fields() TO authenticated;
GRANT EXECUTE ON FUNCTION business_receipts_protect_issued_fields() TO service_role;

CREATE OR REPLACE FUNCTION public.prevent_receipt_delete()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  RAISE EXCEPTION 'RECEIPT_DELETE_FORBIDDEN: issued receipts cannot be deleted; use void or refund instead';
END;
$function$
;
REVOKE ALL ON FUNCTION prevent_receipt_delete() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION prevent_receipt_delete() TO PUBLIC;
GRANT EXECUTE ON FUNCTION prevent_receipt_delete() TO anon;
GRANT EXECUTE ON FUNCTION prevent_receipt_delete() TO authenticated;
GRANT EXECUTE ON FUNCTION prevent_receipt_delete() TO service_role;

CREATE OR REPLACE FUNCTION public.enforce_business_receipt_immutability()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_gdpr_erasure boolean := (current_setting('valuon.gdpr_erasure', true) = 'on');
  v_email_backfill boolean := (
    NULLIF(btrim(COALESCE(OLD.customer_email, '')), '') IS NULL
    AND NEW.customer_email IS NOT NULL
    AND NEW.customer_user_id IS NOT NULL
  );
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
     OR NEW.receipt_number IS DISTINCT FROM OLD.receipt_number
     OR (NEW.customer_email IS DISTINCT FROM OLD.customer_email
         AND NOT (v_gdpr_erasure AND NEW.customer_email IS NULL)
         AND NOT v_email_backfill)
     OR NEW.purchase_date IS DISTINCT FROM OLD.purchase_date
     OR NEW.payment_method IS DISTINCT FROM OLD.payment_method
     OR NEW.net_total IS DISTINCT FROM OLD.net_total
     OR NEW.vat_amount IS DISTINCT FROM OLD.vat_amount
     OR NEW.gross_total IS DISTINCT FROM OLD.gross_total
     OR NEW.currency IS DISTINCT FROM OLD.currency
     OR NEW.fiscal_hash IS DISTINCT FROM OLD.fiscal_hash
     OR NEW.shop_name IS DISTINCT FROM OLD.shop_name
     OR NEW.pos_terminal_id IS DISTINCT FROM OLD.pos_terminal_id
     OR NEW.pos_serial IS DISTINCT FROM OLD.pos_serial
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'RECEIPT_IMMUTABLE: financial and identity fields of an issued receipt cannot be modified';
  END IF;

  IF OLD.lifecycle_status IN ('voided', 'refunded')
     AND NEW.lifecycle_status IS DISTINCT FROM OLD.lifecycle_status THEN
    RAISE EXCEPTION 'RECEIPT_ALREADY_CLOSED: terminal receipt status cannot be reverted';
  END IF;

  RETURN NEW;
END;
$function$
;
REVOKE ALL ON FUNCTION enforce_business_receipt_immutability() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION enforce_business_receipt_immutability() TO PUBLIC;
GRANT EXECUTE ON FUNCTION enforce_business_receipt_immutability() TO anon;
GRANT EXECUTE ON FUNCTION enforce_business_receipt_immutability() TO authenticated;
GRANT EXECUTE ON FUNCTION enforce_business_receipt_immutability() TO service_role;

CREATE OR REPLACE FUNCTION public.enforce_receipt_item_immutability()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.receipt_id IS DISTINCT FROM OLD.receipt_id
     OR NEW.item_name IS DISTINCT FROM OLD.item_name
     OR NEW.qty IS DISTINCT FROM OLD.qty
     OR NEW.unit_price IS DISTINCT FROM OLD.unit_price
     OR NEW.vat_rate IS DISTINCT FROM OLD.vat_rate
     OR NEW.warranty_months IS DISTINCT FROM OLD.warranty_months
     OR NEW.warranty_days IS DISTINCT FROM OLD.warranty_days
     OR NEW.net_total IS DISTINCT FROM OLD.net_total
     OR NEW.vat_amount IS DISTINCT FROM OLD.vat_amount
     OR NEW.gross_total IS DISTINCT FROM OLD.gross_total
     OR NEW.sort_order IS DISTINCT FROM OLD.sort_order THEN
    RAISE EXCEPTION 'RECEIPT_ITEM_IMMUTABLE: issued receipt items cannot be modified';
  END IF;

  IF NEW.refunded_qty < OLD.refunded_qty THEN
    RAISE EXCEPTION 'REFUNDED_QTY_CANNOT_DECREASE';
  END IF;

  RETURN NEW;
END;
$function$
;
REVOKE ALL ON FUNCTION enforce_receipt_item_immutability() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION enforce_receipt_item_immutability() TO PUBLIC;
GRANT EXECUTE ON FUNCTION enforce_receipt_item_immutability() TO anon;
GRANT EXECUTE ON FUNCTION enforce_receipt_item_immutability() TO authenticated;
GRANT EXECUTE ON FUNCTION enforce_receipt_item_immutability() TO service_role;

CREATE OR REPLACE FUNCTION public.prevent_receipt_events_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF TG_OP = 'UPDATE'
     AND current_setting('valuon.gdpr_erasure', true) = 'on'
     AND NEW.actor_id IS NULL
     AND NEW.id IS NOT DISTINCT FROM OLD.id
     AND NEW.receipt_id IS NOT DISTINCT FROM OLD.receipt_id
     AND NEW.event_type IS NOT DISTINCT FROM OLD.event_type
     AND NEW.reason IS NOT DISTINCT FROM OLD.reason
     AND NEW.amount_delta IS NOT DISTINCT FROM OLD.amount_delta
     AND NEW.items_snapshot IS NOT DISTINCT FROM OLD.items_snapshot
     AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'RECEIPT_EVENTS_APPEND_ONLY: audit log records cannot be modified or deleted';
END;
$function$
;
REVOKE ALL ON FUNCTION prevent_receipt_events_mutation() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION prevent_receipt_events_mutation() TO service_role;

CREATE OR REPLACE FUNCTION public.change_receipt_lifecycle(p_receipt_id uuid, p_action text, p_reason text, p_items jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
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
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;

  IF p_action NOT IN ('void', 'refund') THEN
    RAISE EXCEPTION 'INVALID_ACTION: expected void or refund';
  END IF;

  IF length(v_reason) < 1 OR length(v_reason) > 300 THEN
    RAISE EXCEPTION 'INVALID_REASON: reason must be between 1 and 300 characters';
  END IF;

  -- Блокируем строку чека и проверяем, что вызывающий — владелец магазина
  SELECT br.*
  INTO v_receipt
  FROM public.business_receipts br
  JOIN public.shops s ON s.id = br.shop_id
  WHERE br.id = p_receipt_id
    AND s.owner_id = v_uid
  FOR UPDATE OF br;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RECEIPT_NOT_FOUND_OR_FORBIDDEN';
  END IF;

  IF v_receipt.lifecycle_status IN ('voided', 'refunded') THEN
    RAISE EXCEPTION 'RECEIPT_ALREADY_CLOSED';
  END IF;

  -- === ВЕТКА 1: АННУЛИРОВАНИЕ (только active и только <= 24 часов) ===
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
      p_receipt_id, 'voided', v_uid, v_reason, 0, NULL, v_now
    );

    RETURN jsonb_build_object(
      'receipt_id', p_receipt_id,
      'lifecycle_status', 'voided',
      'refunded_amount', 0,
      'status_changed_at', v_now
    );
  END IF;

  -- === ВЕТКА 2: ПОЛНЫЙ ИЛИ ЧАСТИЧНЫЙ ВОЗВРАТ ===
  SELECT COUNT(*) INTO v_total_items_count
  FROM public.receipt_items
  WHERE receipt_id = p_receipt_id;

  IF p_items IS NULL THEN
    -- Полный возврат всех оставшихся позиций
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

    -- Проверяем валидность каждого элемента и агрегируем возможные дубли item_id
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

      -- Разница кумулятивных долей гарантирует телескопическую сходимость суммы шагов к gross_total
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
    p_receipt_id, v_new_status, v_uid, v_reason, v_delta_total, v_snapshot, v_now
  );

  RETURN jsonb_build_object(
    'receipt_id', p_receipt_id,
    'lifecycle_status', v_new_status,
    'refunded_amount', v_new_refunded_amount,
    'amount_delta', v_delta_total,
    'status_changed_at', v_now
  );
END;
$function$
;
REVOKE ALL ON FUNCTION change_receipt_lifecycle(uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION change_receipt_lifecycle(uuid,text,text,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION change_receipt_lifecycle(uuid,text,text,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.current_user_phone()
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
    SELECT p.phone
    FROM public.profiles p
    WHERE p.id = auth.uid()
    LIMIT 1;
$function$
;
REVOKE ALL ON FUNCTION current_user_phone() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION current_user_phone() TO authenticated;
GRANT EXECUTE ON FUNCTION current_user_phone() TO service_role;

CREATE OR REPLACE FUNCTION public.check_phone_available(p_phone text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_clean text := NULLIF(btrim(COALESCE(p_phone, '')), '');
  v_uid uuid := auth.uid();
  v_allowed boolean;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;

  v_allowed := public.check_and_log_rate_limit(
    'check_phone_available',
    v_uid::text,
    20,
    '00:10:00'::interval
  );

  IF NOT v_allowed THEN
    RAISE EXCEPTION 'RATE_LIMITED';
  END IF;

  IF v_clean IS NULL OR v_clean !~ '^\+[1-9][0-9]{6,14}$' THEN
    RETURN false;
  END IF;

  RETURN NOT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE phone = v_clean
  );
END;
$function$
;
REVOKE ALL ON FUNCTION check_phone_available(text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION check_phone_available(text) TO authenticated;
GRANT EXECUTE ON FUNCTION check_phone_available(text) TO service_role;

CREATE OR REPLACE FUNCTION public.find_profile_by_contact(p_email text DEFAULT NULL::text, p_phone text DEFAULT NULL::text)
 RETURNS TABLE(id uuid, email text, phone text)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
    SELECT
        u.id,
        NULLIF(lower(btrim(u.email)), '') AS email,
        CASE
            WHEN p.phone_verified = true THEN NULLIF(btrim(p.phone), '')
            ELSE NULL
        END AS phone
    FROM auth.users u
    LEFT JOIN public.profiles p ON p.id = u.id
    WHERE
        (p_phone IS NOT NULL AND btrim(p_phone) <> '' AND p.phone = btrim(p_phone) AND p.phone_verified = true)
        OR
        (p_email IS NOT NULL AND btrim(p_email) <> '' AND lower(btrim(u.email)) = lower(btrim(p_email)))
    LIMIT 1;
$function$
;
REVOKE ALL ON FUNCTION find_profile_by_contact(text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION find_profile_by_contact(text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.get_shop_analytics(p_shop_id uuid, p_period text DEFAULT 'week'::text, p_tz text DEFAULT 'UTC'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
    v_tz text := COALESCE(NULLIF(trim(p_tz), ''), 'UTC');
    v_now date;
    v_cur_start date;
    v_cur_end date;
    v_prev_start date;
    v_prev_end date;
    v_is_year boolean := (p_period = 'year');

    v_total_count bigint := 0;
    v_active_filter_count bigint := 0;
    v_closed_filter_count bigint := 0;
    v_pending_count bigint := 0;
    v_revenue_count bigint := 0;
    v_total_revenue numeric := 0;
    v_prev_count bigint := 0;
    v_prev_total numeric := 0;
    v_buckets jsonb := '{}'::jsonb;

    v_period_count bigint := 0;
    v_gross_issued numeric := 0;
    v_refunded_total numeric := 0;
    v_refunded_count bigint := 0;
    v_top_items jsonb := '[]'::jsonb;
    v_payments jsonb := '[]'::jsonb;
    v_registers jsonb := '[]'::jsonb;
BEGIN
    BEGIN
        v_now := (now() AT TIME ZONE v_tz)::date;
    EXCEPTION WHEN OTHERS THEN
        v_tz := 'UTC';
        v_now := (now() AT TIME ZONE 'UTC')::date;
    END;

    IF p_period = 'year' THEN
        v_cur_start := date_trunc('year', v_now)::date;
        v_cur_end := (v_cur_start + interval '1 year - 1 day')::date;
        v_prev_start := (v_cur_start - interval '1 year')::date;
        v_prev_end := (v_cur_start - interval '1 day')::date;
    ELSIF p_period = 'month' THEN
        v_cur_start := date_trunc('month', v_now)::date;
        v_cur_end := (v_cur_start + interval '1 month - 1 day')::date;
        v_prev_start := (v_cur_start - interval '1 month')::date;
        v_prev_end := (v_cur_start - interval '1 day')::date;
    ELSE
        v_cur_start := date_trunc('week', v_now)::date;
        v_cur_end := (v_cur_start + 6);
        v_prev_start := (v_cur_start - 7);
        v_prev_end := (v_cur_start - 1);
    END IF;

    SELECT
        count(*),
        count(*) FILTER (WHERE COALESCE(lifecycle_status, 'active') = 'active'),
        count(*) FILTER (WHERE COALESCE(lifecycle_status, 'active') IN ('partially_refunded', 'refunded', 'voided')),
        count(*) FILTER (WHERE COALESCE(lifecycle_status, 'active') NOT IN ('refunded', 'voided') AND status = 'pending'),
        count(*) FILTER (WHERE COALESCE(lifecycle_status, 'active') NOT IN ('refunded', 'voided')),
        COALESCE(ROUND(SUM(
            CASE
                WHEN COALESCE(lifecycle_status, 'active') NOT IN ('refunded', 'voided')
                THEN GREATEST(0, COALESCE(gross_total, 0) - COALESCE(refunded_amount, 0))
                ELSE 0
            END
        )::numeric, 2), 0)
    INTO
        v_total_count,
        v_active_filter_count,
        v_closed_filter_count,
        v_pending_count,
        v_revenue_count,
        v_total_revenue
    FROM public.business_receipts
    WHERE shop_id = p_shop_id;

    SELECT COALESCE(
        jsonb_object_agg(bucket_key, jsonb_build_object('count', cnt, 'total', tot)),
        '{}'::jsonb
    )
    INTO v_buckets
    FROM (
        SELECT
            CASE
                WHEN v_is_year THEN to_char((purchase_date AT TIME ZONE v_tz), 'YYYY-MM')
                ELSE to_char((purchase_date AT TIME ZONE v_tz), 'YYYY-MM-DD')
            END AS bucket_key,
            count(*)::int AS cnt,
            ROUND(SUM(GREATEST(0, COALESCE(gross_total, 0) - COALESCE(refunded_amount, 0)))::numeric, 2) AS tot
        FROM public.business_receipts
        WHERE shop_id = p_shop_id
          AND purchase_date IS NOT NULL
          AND COALESCE(lifecycle_status, 'active') NOT IN ('refunded', 'voided')
          AND (purchase_date AT TIME ZONE v_tz)::date BETWEEN v_cur_start AND v_cur_end
        GROUP BY 1
    ) sub;

    SELECT
        count(*),
        COALESCE(ROUND(SUM(GREATEST(0, COALESCE(gross_total, 0) - COALESCE(refunded_amount, 0)))::numeric, 2), 0)
    INTO v_prev_count, v_prev_total
    FROM public.business_receipts
    WHERE shop_id = p_shop_id
      AND purchase_date IS NOT NULL
      AND COALESCE(lifecycle_status, 'active') NOT IN ('refunded', 'voided')
      AND (purchase_date AT TIME ZONE v_tz)::date BETWEEN v_prev_start AND v_prev_end;

    SELECT
        count(*),
        COALESCE(ROUND(SUM(COALESCE(gross_total, 0))::numeric, 2), 0),
        COALESCE(ROUND(SUM(
            CASE
                WHEN COALESCE(lifecycle_status, 'active') IN ('voided', 'refunded') THEN COALESCE(gross_total, 0)
                WHEN COALESCE(lifecycle_status, 'active') = 'partially_refunded'
                    THEN LEAST(COALESCE(gross_total, 0), GREATEST(0, COALESCE(refunded_amount, 0)))
                ELSE 0
            END
        )::numeric, 2), 0),
        count(*) FILTER (
            WHERE COALESCE(lifecycle_status, 'active') IN ('voided', 'refunded')
               OR (COALESCE(lifecycle_status, 'active') = 'partially_refunded' AND COALESCE(refunded_amount, 0) > 0)
        )
    INTO v_period_count, v_gross_issued, v_refunded_total, v_refunded_count
    FROM public.business_receipts
    WHERE shop_id = p_shop_id
      AND purchase_date IS NOT NULL
      AND (purchase_date AT TIME ZONE v_tz)::date BETWEEN v_cur_start AND v_cur_end;

    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object(
                'name', item_label,
                'qty', total_qty,
                'revenue', total_rev,
                'is_service', is_service
            )
            ORDER BY total_rev DESC, total_qty DESC
        ),
        '[]'::jsonb
    )
    INTO v_top_items
    FROM (
        SELECT
            MIN(btrim(ri.item_name)) AS item_label,
            SUM(GREATEST(0, COALESCE(ri.qty, 1) - COALESCE(ri.refunded_qty, 0)))::int AS total_qty,
            ROUND(SUM(
                CASE
                    WHEN COALESCE(ri.qty, 1) > 0 THEN
                        COALESCE(ri.gross_total, 0)
                        * GREATEST(0, COALESCE(ri.qty, 1) - COALESCE(ri.refunded_qty, 0))::numeric
                        / COALESCE(ri.qty, 1)::numeric
                    ELSE 0
                END
            )::numeric, 2) AS total_rev,
            BOOL_OR(ri.item_kind = 'service') AS is_service
        FROM public.receipt_items ri
        JOIN public.business_receipts br ON br.id = ri.receipt_id
        WHERE br.shop_id = p_shop_id
          AND br.purchase_date IS NOT NULL
          AND COALESCE(br.lifecycle_status, 'active') NOT IN ('refunded', 'voided')
          AND (br.purchase_date AT TIME ZONE v_tz)::date BETWEEN v_cur_start AND v_cur_end
          AND NULLIF(btrim(ri.item_name), '') IS NOT NULL
          AND GREATEST(0, COALESCE(ri.qty, 1) - COALESCE(ri.refunded_qty, 0)) > 0
        GROUP BY lower(btrim(ri.item_name))
        ORDER BY total_rev DESC, total_qty DESC
        LIMIT 5
    ) top_sub;

    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object('method', norm_method, 'revenue', rev, 'count', cnt)
            ORDER BY rev DESC
        ),
        '[]'::jsonb
    )
    INTO v_payments
    FROM (
        SELECT
            CASE lower(btrim(COALESCE(payment_method, 'other')))
                WHEN 'card' THEN 'card'
                WHEN 'cash' THEN 'cash'
                WHEN 'online' THEN 'online'
                WHEN 'transfer' THEN 'transfer'
                WHEN 'bank_transfer' THEN 'transfer'
                ELSE 'other'
            END AS norm_method,
            ROUND(SUM(GREATEST(0, COALESCE(gross_total, 0) - COALESCE(refunded_amount, 0)))::numeric, 2) AS rev,
            count(*)::int AS cnt
        FROM public.business_receipts
        WHERE shop_id = p_shop_id
          AND purchase_date IS NOT NULL
          AND COALESCE(lifecycle_status, 'active') NOT IN ('refunded', 'voided')
          AND (purchase_date AT TIME ZONE v_tz)::date BETWEEN v_cur_start AND v_cur_end
          AND GREATEST(0, COALESCE(gross_total, 0) - COALESCE(refunded_amount, 0)) > 0
        GROUP BY 1
    ) pay_sub;

    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object('serial', reg_serial, 'revenue', rev, 'count', cnt)
            ORDER BY rev DESC
        ),
        '[]'::jsonb
    )
    INTO v_registers
    FROM (
        SELECT
            COALESCE(NULLIF(btrim(pos_serial), ''), '') AS reg_serial,
            ROUND(SUM(GREATEST(0, COALESCE(gross_total, 0) - COALESCE(refunded_amount, 0)))::numeric, 2) AS rev,
            count(*)::int AS cnt
        FROM public.business_receipts
        WHERE shop_id = p_shop_id
          AND purchase_date IS NOT NULL
          AND COALESCE(lifecycle_status, 'active') NOT IN ('refunded', 'voided')
          AND (purchase_date AT TIME ZONE v_tz)::date BETWEEN v_cur_start AND v_cur_end
          AND GREATEST(0, COALESCE(gross_total, 0) - COALESCE(refunded_amount, 0)) > 0
        GROUP BY 1
        ORDER BY rev DESC
        LIMIT 6
    ) reg_sub;

    RETURN jsonb_build_object(
        'total_count', v_total_count,
        'active_filter_count', v_active_filter_count,
        'closed_filter_count', v_closed_filter_count,
        'pending_count', v_pending_count,
        'revenue_count', v_revenue_count,
        'total_revenue', v_total_revenue,
        'avg_receipt', CASE WHEN v_revenue_count > 0 THEN ROUND(v_total_revenue / v_revenue_count, 2) ELSE 0 END,
        'prev_count', v_prev_count,
        'prev_total', v_prev_total,
        'buckets', v_buckets,
        'insights', jsonb_build_object(
            'period_count', v_period_count,
            'gross_issued', v_gross_issued,
            'refunded_total', v_refunded_total,
            'refunded_count', v_refunded_count,
            'top_items', v_top_items,
            'payments', v_payments,
            'registers', v_registers
        )
    );
END;
$function$
;
REVOKE ALL ON FUNCTION get_shop_analytics(uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION get_shop_analytics(uuid,text,text) TO PUBLIC;
GRANT EXECUTE ON FUNCTION get_shop_analytics(uuid,text,text) TO authenticated;
GRANT EXECUTE ON FUNCTION get_shop_analytics(uuid,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.trg_notify_receipt_event()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_receipt record;
  v_type text;
  v_severity text;
BEGIN
  SELECT id, customer_user_id, receipt_number, shop_name, gross_total, refunded_amount, currency
  INTO v_receipt
  FROM public.business_receipts
  WHERE id = NEW.receipt_id;

  IF NOT FOUND OR v_receipt.customer_user_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.event_type = 'voided' THEN
    v_type := 'receipt_voided';
    v_severity := 'danger';
  ELSIF NEW.event_type = 'refunded' THEN
    v_type := 'receipt_refunded';
    v_severity := 'warning';
  ELSIF NEW.event_type = 'partially_refunded' THEN
    v_type := 'receipt_partially_refunded';
    v_severity := 'warning';
  ELSE
    RETURN NEW;
  END IF;

  INSERT INTO public.notifications (
    user_id, type, severity, entity_type, entity_id, payload, dedupe_key, created_at
  ) VALUES (
    v_receipt.customer_user_id,
    v_type,
    v_severity,
    'business_receipt',
    v_receipt.id::text,
    jsonb_build_object(
      'receipt_id', v_receipt.id,
      'receipt_number', v_receipt.receipt_number,
      'shop_name', v_receipt.shop_name,
      'amount_delta', NEW.amount_delta,
      'gross_total', v_receipt.gross_total,
      'refunded_amount', v_receipt.refunded_amount,
      'currency', v_receipt.currency,
      'reason', NEW.reason,
      'status_changed_at', NEW.created_at
    ),
    'receipt_event:' || NEW.id::text,
    COALESCE(NEW.created_at, now())
  )
  ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;

  -- Dismiss active warranty notifications for items of voided/refunded receipts
  -- OR items that became fully refunded during a partial refund
  IF NEW.event_type IN ('voided', 'refunded') THEN
    UPDATE public.notifications n
    SET dismissed_at = now()
    WHERE n.user_id = v_receipt.customer_user_id
      AND n.dismissed_at IS NULL
      AND n.type LIKE 'warranty_%'
      AND n.entity_type = 'receipt_item'
      AND n.entity_id IN (
        SELECT ri.id::text FROM public.receipt_items ri WHERE ri.receipt_id = v_receipt.id
      );
  ELSIF NEW.event_type = 'partially_refunded' THEN
    UPDATE public.notifications n
    SET dismissed_at = now()
    WHERE n.user_id = v_receipt.customer_user_id
      AND n.dismissed_at IS NULL
      AND n.type LIKE 'warranty_%'
      AND n.entity_type = 'receipt_item'
      AND n.entity_id IN (
        SELECT ri.id::text
        FROM public.receipt_items ri
        WHERE ri.receipt_id = v_receipt.id
          AND COALESCE(ri.refunded_qty, 0) >= ri.qty
      );
  END IF;

  RETURN NEW;
END;
$function$
;
REVOKE ALL ON FUNCTION trg_notify_receipt_event() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION trg_notify_receipt_event() TO service_role;

CREATE OR REPLACE FUNCTION public.trg_notify_business_receipt_bound()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_type text;
  v_severity text;
  v_dedupe text;
  v_shop_owner_id uuid;
BEGIN
  IF NEW.customer_user_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.customer_user_id IS NOT NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.lifecycle_status IN ('voided', 'refunded', 'partially_refunded') THEN
    v_type := CASE NEW.lifecycle_status
      WHEN 'voided' THEN 'receipt_voided'
      WHEN 'refunded' THEN 'receipt_refunded'
      ELSE 'receipt_partially_refunded'
    END;
    v_severity := CASE WHEN NEW.lifecycle_status = 'voided' THEN 'danger' ELSE 'warning' END;
    v_dedupe := 'receipt_bound_lc:' || NEW.id::text || ':' || NEW.lifecycle_status;

    INSERT INTO public.notifications (
      user_id, type, severity, entity_type, entity_id, payload, dedupe_key
    ) VALUES (
      NEW.customer_user_id,
      v_type,
      v_severity,
      'business_receipt',
      NEW.id::text,
      jsonb_build_object(
        'receipt_id', NEW.id,
        'receipt_number', NEW.receipt_number,
        'shop_name', NEW.shop_name,
        'gross_total', NEW.gross_total,
        'refunded_amount', NEW.refunded_amount,
        'currency', NEW.currency,
        'reason', NEW.status_reason,
        'status_changed_at', COALESCE(NEW.status_changed_at, NEW.created_at)
      ),
      v_dedupe
    )
    ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;
  ELSE
    INSERT INTO public.notifications (
      user_id, type, severity, entity_type, entity_id, payload, dedupe_key
    ) VALUES (
      NEW.customer_user_id,
      'receipt_issued',
      'success',
      'business_receipt',
      NEW.id::text,
      jsonb_build_object(
        'receipt_id', NEW.id,
        'receipt_number', NEW.receipt_number,
        'shop_name', NEW.shop_name,
        'gross_total', NEW.gross_total,
        'currency', NEW.currency,
        'purchase_date', NEW.purchase_date
      ),
      'receipt_issued:' || NEW.id::text
    )
    ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;

    IF TG_OP = 'UPDATE' AND NEW.claimed_at IS NOT NULL THEN
      SELECT s.owner_id INTO v_shop_owner_id
      FROM public.shops s
      WHERE s.id = NEW.shop_id;

      IF v_shop_owner_id IS NOT NULL THEN
        INSERT INTO public.notifications (
          user_id, type, severity, entity_type, entity_id, payload, dedupe_key
        ) VALUES (
          v_shop_owner_id,
          'receipt_claimed',
          'success',
          'business_receipt',
          NEW.id::text,
          jsonb_build_object(
            'receipt_id', NEW.id,
            'receipt_number', NEW.receipt_number,
            'shop_name', NEW.shop_name,
            'gross_total', NEW.gross_total,
            'currency', NEW.currency,
            'customer_email', NEW.customer_email,
            'claimed_at', NEW.claimed_at
          ),
          'receipt_claimed:' || NEW.id::text
        )
        ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$function$
;
REVOKE ALL ON FUNCTION trg_notify_business_receipt_bound() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION trg_notify_business_receipt_bound() TO service_role;

CREATE OR REPLACE FUNCTION public.trg_notify_item_warranty_sync()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_end_date date;
  v_days integer;
  v_alerts boolean := true;
  v_type text;
  v_severity text;
  v_bucket text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE public.notifications
    SET dismissed_at = now(), dedupe_key = NULL
    WHERE user_id = OLD.user_id
      AND entity_type = 'item'
      AND entity_id = OLD.id::text
      AND type LIKE 'warranty_%'
      AND dismissed_at IS NULL;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND (
    NEW.warranty_end_date IS DISTINCT FROM OLD.warranty_end_date
    OR NEW.warranty_months IS DISTINCT FROM OLD.warranty_months
    OR NEW.warranty_days IS DISTINCT FROM OLD.warranty_days
    OR NEW.purchase_date IS DISTINCT FROM OLD.purchase_date
  ) THEN
    UPDATE public.notifications
    SET dismissed_at = now(), dedupe_key = NULL
    WHERE user_id = NEW.user_id
      AND entity_type = 'item'
      AND entity_id = NEW.id::text
      AND type LIKE 'warranty_%'
      AND dismissed_at IS NULL;
  ELSIF TG_OP = 'UPDATE' AND NEW.name IS DISTINCT FROM OLD.name THEN
    UPDATE public.notifications
    SET payload = jsonb_set(COALESCE(payload, '{}'::jsonb), '{item_name}', to_jsonb(NEW.name), true)
    WHERE user_id = NEW.user_id
      AND entity_type = 'item'
      AND entity_id = NEW.id::text
      AND type LIKE 'warranty_%'
      AND dismissed_at IS NULL;
  END IF;

  v_end_date := COALESCE(
    NEW.warranty_end_date,
    CASE
      WHEN COALESCE(NEW.warranty_days, 0) > 0 AND NEW.purchase_date IS NOT NULL
        THEN (NEW.purchase_date + make_interval(days => NEW.warranty_days))::date
      WHEN COALESCE(NEW.warranty_months, 0) > 0 AND NEW.purchase_date IS NOT NULL
        THEN (NEW.purchase_date + make_interval(months => NEW.warranty_months))::date
      ELSE NULL
    END
  );

  IF v_end_date IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(p.expiry_alerts, true)
  INTO v_alerts
  FROM public.profiles p
  WHERE p.id = NEW.user_id;

  IF NOT COALESCE(v_alerts, true) THEN
    RETURN NEW;
  END IF;

  v_days := v_end_date - CURRENT_DATE;

  IF v_days BETWEEN 8 AND 30 THEN
    v_type := 'warranty_expiring_30d';
    v_severity := 'warning';
    v_bucket := '30d';
  ELSIF v_days BETWEEN 1 AND 7 THEN
    v_type := 'warranty_expiring_7d';
    v_severity := 'warning';
    v_bucket := '7d';
  ELSIF v_days = 0 THEN
    v_type := 'warranty_expiring_today';
    v_severity := 'danger';
    v_bucket := '0d';
  ELSIF v_days BETWEEN -7 AND -1 THEN
    v_type := 'warranty_expired';
    v_severity := 'danger';
    v_bucket := 'expired';
  ELSE
    RETURN NEW;
  END IF;

  INSERT INTO public.notifications (
    user_id, type, severity, entity_type, entity_id, payload, dedupe_key
  ) VALUES (
    NEW.user_id,
    v_type,
    v_severity,
    'item',
    NEW.id::text,
    jsonb_build_object(
      'item_id', NEW.id,
      'item_name', NEW.name,
      'warranty_end_date', v_end_date,
      'purchase_date', NEW.purchase_date,
      'is_partner', false
    ),
    'warranty:item:' || NEW.id::text || ':' || v_end_date::text || ':' || v_bucket
  )
  ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;

  RETURN NEW;
END;
$function$
;
REVOKE ALL ON FUNCTION trg_notify_item_warranty_sync() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION trg_notify_item_warranty_sync() TO service_role;

CREATE OR REPLACE FUNCTION public.generate_warranty_notifications()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_count_items integer := 0;
  v_count_partner integer := 0;
BEGIN
  WITH candidates AS (
    SELECT
      i.id AS entity_id,
      i.user_id,
      i.name AS item_name,
      i.purchase_date,
      COALESCE(
        i.warranty_end_date,
        CASE
          WHEN COALESCE(i.warranty_days, 0) > 0 AND i.purchase_date IS NOT NULL
            THEN (i.purchase_date + make_interval(days => i.warranty_days))::date
          WHEN COALESCE(i.warranty_months, 0) > 0 AND i.purchase_date IS NOT NULL
            THEN (i.purchase_date + make_interval(months => i.warranty_months))::date
          ELSE NULL
        END
      ) AS end_date
    FROM public.items i
    LEFT JOIN public.profiles p ON p.id = i.user_id
    WHERE COALESCE(p.expiry_alerts, true) = true
  ),
  bucketed AS (
    SELECT
      c.*,
      (c.end_date - CURRENT_DATE) AS days_left,
      CASE
        WHEN (c.end_date - CURRENT_DATE) BETWEEN 8 AND 30 THEN 'warranty_expiring_30d'
        WHEN (c.end_date - CURRENT_DATE) BETWEEN 1 AND 7 THEN 'warranty_expiring_7d'
        WHEN (c.end_date - CURRENT_DATE) = 0 THEN 'warranty_expiring_today'
        WHEN (c.end_date - CURRENT_DATE) BETWEEN -7 AND -1 THEN 'warranty_expired'
        ELSE NULL
      END AS n_type,
      CASE
        WHEN (c.end_date - CURRENT_DATE) BETWEEN 1 AND 30 THEN 'warning'
        WHEN (c.end_date - CURRENT_DATE) <= 0 THEN 'danger'
        ELSE NULL
      END AS n_severity,
      CASE
        WHEN (c.end_date - CURRENT_DATE) BETWEEN 8 AND 30 THEN '30d'
        WHEN (c.end_date - CURRENT_DATE) BETWEEN 1 AND 7 THEN '7d'
        WHEN (c.end_date - CURRENT_DATE) = 0 THEN '0d'
        WHEN (c.end_date - CURRENT_DATE) BETWEEN -7 AND -1 THEN 'expired'
        ELSE NULL
      END AS bucket
    FROM candidates c
    WHERE c.end_date IS NOT NULL
      AND (c.end_date - CURRENT_DATE) BETWEEN -7 AND 30
  )
  INSERT INTO public.notifications (
    user_id, type, severity, entity_type, entity_id, payload, dedupe_key
  )
  SELECT
    b.user_id,
    b.n_type,
    b.n_severity,
    'item',
    b.entity_id::text,
    jsonb_build_object(
      'item_id', b.entity_id,
      'item_name', b.item_name,
      'warranty_end_date', b.end_date,
      'purchase_date', b.purchase_date,
      'is_partner', false
    ),
    'warranty:item:' || b.entity_id::text || ':' || b.end_date::text || ':' || b.bucket
  FROM bucketed b
  WHERE b.n_type IS NOT NULL
  ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;

  GET DIAGNOSTICS v_count_items = ROW_COUNT;

  WITH partner_candidates AS (
    SELECT
      ri.id AS entity_id,
      br.customer_user_id AS user_id,
      br.id AS receipt_id,
      br.shop_name,
      ri.item_name,
      (ri.qty - COALESCE(ri.refunded_qty, 0))::integer AS active_qty,
      COALESCE(ri.purchase_date, br.purchase_date::date) AS purchase_date,
      COALESCE(
        ri.warranty_end_date,
        CASE
          WHEN COALESCE(ri.warranty_days, 0) > 0 AND COALESCE(ri.purchase_date, br.purchase_date::date) IS NOT NULL
            THEN (COALESCE(ri.purchase_date, br.purchase_date::date) + make_interval(days => ri.warranty_days))::date
          WHEN COALESCE(ri.warranty_months, 0) > 0 AND COALESCE(ri.purchase_date, br.purchase_date::date) IS NOT NULL
            THEN (COALESCE(ri.purchase_date, br.purchase_date::date) + make_interval(months => ri.warranty_months))::date
          ELSE NULL
        END
      ) AS end_date
    FROM public.receipt_items ri
    JOIN public.business_receipts br ON br.id = ri.receipt_id
    LEFT JOIN public.profiles p ON p.id = br.customer_user_id
    WHERE br.customer_user_id IS NOT NULL
      AND br.lifecycle_status NOT IN ('voided', 'refunded')
      AND COALESCE(ri.refunded_qty, 0) < ri.qty
      AND COALESCE(p.expiry_alerts, true) = true
  ),
  partner_bucketed AS (
    SELECT
      c.*,
      CASE
        WHEN (c.end_date - CURRENT_DATE) BETWEEN 8 AND 30 THEN 'warranty_expiring_30d'
        WHEN (c.end_date - CURRENT_DATE) BETWEEN 1 AND 7 THEN 'warranty_expiring_7d'
        WHEN (c.end_date - CURRENT_DATE) = 0 THEN 'warranty_expiring_today'
        WHEN (c.end_date - CURRENT_DATE) BETWEEN -7 AND -1 THEN 'warranty_expired'
        ELSE NULL
      END AS n_type,
      CASE
        WHEN (c.end_date - CURRENT_DATE) BETWEEN 1 AND 30 THEN 'warning'
        WHEN (c.end_date - CURRENT_DATE) <= 0 THEN 'danger'
        ELSE NULL
      END AS n_severity,
      CASE
        WHEN (c.end_date - CURRENT_DATE) BETWEEN 8 AND 30 THEN '30d'
        WHEN (c.end_date - CURRENT_DATE) BETWEEN 1 AND 7 THEN '7d'
        WHEN (c.end_date - CURRENT_DATE) = 0 THEN '0d'
        WHEN (c.end_date - CURRENT_DATE) BETWEEN -7 AND -1 THEN 'expired'
        ELSE NULL
      END AS bucket
    FROM partner_candidates c
    WHERE c.end_date IS NOT NULL
      AND (c.end_date - CURRENT_DATE) BETWEEN -7 AND 30
  )
  INSERT INTO public.notifications (
    user_id, type, severity, entity_type, entity_id, payload, dedupe_key
  )
  SELECT
    b.user_id,
    b.n_type,
    b.n_severity,
    'receipt_item',
    b.entity_id::text,
    jsonb_build_object(
      'receipt_id', b.receipt_id,
      'receipt_item_id', b.entity_id,
      'item_name', b.item_name,
      'shop_name', b.shop_name,
      'active_qty', b.active_qty,
      'warranty_end_date', b.end_date,
      'purchase_date', b.purchase_date,
      'is_partner', true
    ),
    'warranty:receipt_item:' || b.entity_id::text || ':' || b.end_date::text || ':' || b.bucket
  FROM partner_bucketed b
  WHERE b.n_type IS NOT NULL
  ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;

  GET DIAGNOSTICS v_count_partner = ROW_COUNT;

  RETURN v_count_items + v_count_partner;
END;
$function$
;
REVOKE ALL ON FUNCTION generate_warranty_notifications() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION generate_warranty_notifications() TO service_role;

CREATE OR REPLACE FUNCTION public.cleanup_old_notifications()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_deleted integer := 0;
BEGIN
  DELETE FROM public.notifications
  WHERE (read_at IS NOT NULL OR dismissed_at IS NOT NULL)
    AND created_at < now() - interval '90 days';
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$function$
;
REVOKE ALL ON FUNCTION cleanup_old_notifications() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION cleanup_old_notifications() TO service_role;

CREATE OR REPLACE FUNCTION public.get_push_config()
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'vault'
AS $function$
  SELECT jsonb_build_object(
    'vapid_public_key', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'valuon_vapid_public_key' LIMIT 1),
    'vapid_private_key', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'valuon_vapid_private_key' LIMIT 1),
    'vapid_subject', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'valuon_vapid_subject' LIMIT 1),
    'webhook_secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'valuon_push_webhook_secret' LIMIT 1)
  );
$function$
;
REVOKE ALL ON FUNCTION get_push_config() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION get_push_config() TO service_role;

CREATE OR REPLACE FUNCTION public.trg_dispatch_notification_push()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'vault', 'net'
AS $function$
DECLARE
  v_should_dispatch boolean;
  v_secret text;
  v_base_url text;
BEGIN
  IF NEW.type IN ('setup_email', 'setup_password') THEN
    RETURN NEW;
  END IF;

  SELECT (
    EXISTS (
      SELECT 1 FROM public.push_subscriptions WHERE user_id = NEW.user_id
    )
    OR EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = NEW.user_id
        AND telegram_chat_id IS NOT NULL
        AND COALESCE(telegram_alerts, true) = true
    )
  ) INTO v_should_dispatch;

  IF NOT v_should_dispatch THEN
    RETURN NEW;
  END IF;

  SELECT decrypted_secret
  INTO v_secret
  FROM vault.decrypted_secrets
  WHERE name = 'valuon_push_webhook_secret'
  LIMIT 1;

  IF v_secret IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT decrypted_secret
  INTO v_base_url
  FROM vault.decrypted_secrets
  WHERE name = 'valuon_edge_base_url'
  LIMIT 1;

  IF nullif(btrim(v_base_url), '') IS NULL THEN RETURN NEW; END IF;
  v_base_url := rtrim(btrim(v_base_url), '/');

  PERFORM net.http_post(
    url := v_base_url || '/functions/v1/send-push',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-push-secret', v_secret
    ),
    body := jsonb_build_object('notification_id', NEW.id)
  );

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RETURN NEW;
END;
$function$
;
REVOKE ALL ON FUNCTION trg_dispatch_notification_push() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION trg_dispatch_notification_push() TO service_role;

CREATE OR REPLACE FUNCTION public.generate_weekly_digest_notifications()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_count integer := 0;
  v_week_key text := to_char(CURRENT_DATE, 'IYYY-IW');
BEGIN
  WITH target_users AS (
    SELECT p.id AS user_id
    FROM public.profiles p
    WHERE COALESCE(p.weekly_digest, false) = true
  ),
  item_stats AS (
    SELECT
      i.user_id,
      count(*) FILTER (
        WHERE COALESCE(
          i.warranty_end_date,
          CASE
            WHEN COALESCE(i.warranty_days, 0) > 0 AND i.purchase_date IS NOT NULL
              THEN (i.purchase_date + make_interval(days => i.warranty_days))::date
            WHEN COALESCE(i.warranty_months, 0) > 0 AND i.purchase_date IS NOT NULL
              THEN (i.purchase_date + make_interval(months => i.warranty_months))::date
            ELSE NULL END
        ) >= CURRENT_DATE
      ) AS active_items,
      count(*) FILTER (
        WHERE (COALESCE(
          i.warranty_end_date,
          CASE
            WHEN COALESCE(i.warranty_days, 0) > 0 AND i.purchase_date IS NOT NULL
              THEN (i.purchase_date + make_interval(days => i.warranty_days))::date
            WHEN COALESCE(i.warranty_months, 0) > 0 AND i.purchase_date IS NOT NULL
              THEN (i.purchase_date + make_interval(months => i.warranty_months))::date
            ELSE NULL END
        ) - CURRENT_DATE) BETWEEN 0 AND 30
      ) AS expiring_items
    FROM public.items i
    GROUP BY i.user_id
  ),
  personal_receipt_stats AS (
    SELECT
      r.user_id,
      count(*) FILTER (WHERE r.created_at >= now() - interval '7 days') AS new_personal_7d
    FROM public.receipts r
    GROUP BY r.user_id
  ),
  partner_stats AS (
    SELECT
      br.customer_user_id AS user_id,
      count(DISTINCT br.id) FILTER (WHERE br.created_at >= now() - interval '7 days') AS new_partner_7d,
      count(ri.id) FILTER (
        WHERE br.lifecycle_status NOT IN ('voided', 'refunded')
          AND COALESCE(ri.refunded_qty, 0) < ri.qty
          AND COALESCE(
            ri.warranty_end_date,
            CASE
              WHEN COALESCE(ri.warranty_days, 0) > 0 AND COALESCE(ri.purchase_date, br.purchase_date::date) IS NOT NULL
                THEN (COALESCE(ri.purchase_date, br.purchase_date::date) + make_interval(days => ri.warranty_days))::date
              WHEN COALESCE(ri.warranty_months, 0) > 0 AND COALESCE(ri.purchase_date, br.purchase_date::date) IS NOT NULL
                THEN (COALESCE(ri.purchase_date, br.purchase_date::date) + make_interval(months => ri.warranty_months))::date
              ELSE NULL END
          ) >= CURRENT_DATE
      ) AS active_partner,
      count(ri.id) FILTER (
        WHERE br.lifecycle_status NOT IN ('voided', 'refunded')
          AND COALESCE(ri.refunded_qty, 0) < ri.qty
          AND (COALESCE(
            ri.warranty_end_date,
            CASE
              WHEN COALESCE(ri.warranty_days, 0) > 0 AND COALESCE(ri.purchase_date, br.purchase_date::date) IS NOT NULL
                THEN (COALESCE(ri.purchase_date, br.purchase_date::date) + make_interval(days => ri.warranty_days))::date
              WHEN COALESCE(ri.warranty_months, 0) > 0 AND COALESCE(ri.purchase_date, br.purchase_date::date) IS NOT NULL
                THEN (COALESCE(ri.purchase_date, br.purchase_date::date) + make_interval(months => ri.warranty_months))::date
              ELSE NULL END
          ) - CURRENT_DATE) BETWEEN 0 AND 30
      ) AS expiring_partner
    FROM public.business_receipts br
    LEFT JOIN public.receipt_items ri ON ri.receipt_id = br.id
    WHERE br.customer_user_id IS NOT NULL
    GROUP BY br.customer_user_id
  ),
  combined AS (
    SELECT
      tu.user_id,
      COALESCE(ist.active_items, 0) + COALESCE(ps.active_partner, 0) AS active_warranties,
      COALESCE(ist.expiring_items, 0) + COALESCE(ps.expiring_partner, 0) AS expiring_30d,
      COALESCE(ps.new_partner_7d, 0) + COALESCE(prs.new_personal_7d, 0) AS new_receipts_7d
    FROM target_users tu
    LEFT JOIN item_stats ist ON ist.user_id = tu.user_id
    LEFT JOIN partner_stats ps ON ps.user_id = tu.user_id
    LEFT JOIN personal_receipt_stats prs ON prs.user_id = tu.user_id
  )
  INSERT INTO public.notifications (
    user_id, type, severity, entity_type, entity_id, payload, dedupe_key
  )
  SELECT
    c.user_id,
    'weekly_digest',
    'info',
    NULL,
    NULL,
    jsonb_build_object(
      'active_warranties', c.active_warranties,
      'expiring_30d', c.expiring_30d,
      'new_receipts_7d', c.new_receipts_7d,
      'week_key', v_week_key
    ),
    'weekly_digest:' || v_week_key
  FROM combined c
  WHERE c.active_warranties > 0 OR c.expiring_30d > 0 OR c.new_receipts_7d > 0
  ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$
;
REVOKE ALL ON FUNCTION generate_weekly_digest_notifications() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION generate_weekly_digest_notifications() TO service_role;

CREATE OR REPLACE FUNCTION public.guard_profile_phone_verified()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
    IF auth.role() = 'authenticated' THEN
        IF TG_OP = 'INSERT' THEN
            IF NEW.phone IS NOT NULL AND btrim(NEW.phone) <> '' THEN
                RAISE EXCEPTION 'phone_verification_required'
                    USING ERRCODE = '42501';
            END IF;
            NEW.phone := NULL;
            NEW.phone_verified := false;
            NEW.telegram_chat_id := NULL;
            NEW.email := NULLIF(btrim(COALESCE(auth.jwt() ->> 'email', '')), '');
            RETURN NEW;
        END IF;

        -- UPDATE: never let authenticated clients tamper with verified phone, telegram link, or email
        NEW.phone_verified := OLD.phone_verified;
        NEW.telegram_chat_id := OLD.telegram_chat_id;
        NEW.email := OLD.email;

        IF NEW.phone IS DISTINCT FROM OLD.phone THEN
            IF NEW.phone IS NULL THEN
                -- Clients are allowed to unlink their own phone number
                NEW.phone_verified := false;
                NEW.telegram_chat_id := NULL;
            ELSE
                RAISE EXCEPTION 'phone_verification_required'
                    USING ERRCODE = '42501';
            END IF;
        END IF;
    END IF;
    RETURN NEW;
END;
$function$
;
REVOKE ALL ON FUNCTION guard_profile_phone_verified() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION guard_profile_phone_verified() TO service_role;

CREATE OR REPLACE FUNCTION public.allocate_receipt_number()
 RETURNS bigint
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
    SELECT nextval('public.receipt_number_seq'::regclass);
$function$
;
REVOKE ALL ON FUNCTION allocate_receipt_number() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION allocate_receipt_number() TO service_role;

CREATE OR REPLACE FUNCTION public.get_latest_telegram_verify_status()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_row record;
BEGIN
    IF v_uid IS NULL THEN
        RETURN jsonb_build_object('status', 'none', 'error_code', null, 'bound_count', 0);
    END IF;

    SELECT error_code, used_at, expires_at, created_at, bound_count
    INTO v_row
    FROM public.telegram_verify_tokens
    WHERE user_id = v_uid
    ORDER BY created_at DESC
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('status', 'none', 'error_code', null, 'bound_count', 0);
    END IF;

    IF v_row.error_code IS NOT NULL THEN
        RETURN jsonb_build_object(
            'status', 'error',
            'error_code', v_row.error_code,
            'bound_count', 0,
            'created_at', v_row.created_at
        );
    END IF;

    IF v_row.used_at IS NOT NULL THEN
        RETURN jsonb_build_object(
            'status', 'verified',
            'error_code', null,
            'bound_count', COALESCE(v_row.bound_count, 0),
            'created_at', v_row.created_at,
            'used_at', v_row.used_at
        );
    END IF;

    IF v_row.expires_at < now() THEN
        RETURN jsonb_build_object(
            'status', 'expired',
            'error_code', null,
            'bound_count', 0,
            'created_at', v_row.created_at
        );
    END IF;

    RETURN jsonb_build_object(
        'status', 'pending',
        'error_code', null,
        'bound_count', 0,
        'created_at', v_row.created_at
    );
END;
$function$
;
REVOKE ALL ON FUNCTION get_latest_telegram_verify_status() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION get_latest_telegram_verify_status() TO authenticated;
GRANT EXECUTE ON FUNCTION get_latest_telegram_verify_status() TO service_role;

CREATE OR REPLACE FUNCTION public.sync_profile_email_from_auth()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF NEW.email IS NOT NULL AND lower(btrim(COALESCE(OLD.email, ''))) IS DISTINCT FROM lower(btrim(NEW.email)) THEN
    UPDATE public.profiles
    SET email = lower(btrim(NEW.email)),
        updated_at = now()
    WHERE id = NEW.id;

    IF lower(btrim(NEW.email)) NOT LIKE '%@telegram.valuon.local' THEN
      UPDATE public.notifications
      SET read_at = COALESCE(read_at, now()),
          dismissed_at = COALESCE(dismissed_at, now())
      WHERE user_id = NEW.id
        AND type = 'setup_email'
        AND dismissed_at IS NULL;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$
;
REVOKE ALL ON FUNCTION sync_profile_email_from_auth() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION sync_profile_email_from_auth() TO service_role;

CREATE OR REPLACE FUNCTION public.issue_business_receipt(p_shop_id uuid, p_customer_email text, p_net_total numeric, p_vat_amount numeric, p_gross_total numeric, p_purchase_date timestamp with time zone, p_payment_method text, p_status text, p_fiscal_hash text, p_shop_name text, p_tax_id text, p_address text, p_logo_path text, p_country text, p_currency text, p_pos_terminal_id uuid, p_pos_serial text, p_items jsonb, p_receipt_number bigint, p_sig_version smallint, p_idempotency_key text DEFAULT NULL::text, p_customer_phone text DEFAULT NULL::text, p_customer_user_id uuid DEFAULT NULL::uuid)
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
    'sig_version', v_receipt.sig_version
  );
end;
$function$
;
REVOKE ALL ON FUNCTION issue_business_receipt(uuid,text,numeric,numeric,numeric,timestamp with time zone,text,text,text,text,text,text,text,text,text,uuid,text,jsonb,bigint,smallint,text,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION issue_business_receipt(uuid,text,numeric,numeric,numeric,timestamp with time zone,text,text,text,text,text,text,text,text,text,uuid,text,jsonb,bigint,smallint,text,text,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.notify_profile_phone_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF NEW.phone_verified IS TRUE
     AND NEW.phone IS NOT NULL
     AND (OLD.phone_verified IS DISTINCT FROM TRUE OR OLD.phone IS DISTINCT FROM NEW.phone) THEN
    INSERT INTO public.notifications (user_id, type, severity, entity_type, entity_id, payload)
    VALUES (
      NEW.id,
      'phone_linked',
      'success',
      'profile',
      NEW.id::text,
      jsonb_build_object('phone', NEW.phone)
    );
  ELSIF OLD.phone IS NOT NULL AND NEW.phone IS NULL THEN
    INSERT INTO public.notifications (user_id, type, severity, entity_type, entity_id, payload)
    VALUES (
      NEW.id,
      'phone_unlinked',
      'info',
      'profile',
      NEW.id::text,
      jsonb_build_object('phone', OLD.phone)
    );
  END IF;
  RETURN NEW;
END;
$function$
;
REVOKE ALL ON FUNCTION notify_profile_phone_change() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION notify_profile_phone_change() TO service_role;

CREATE OR REPLACE FUNCTION public.verify_user_password(p_user_id uuid, p_password text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_hash text;
BEGIN
  IF p_user_id IS NULL OR p_password IS NULL OR p_password = '' THEN
    RETURN false;
  END IF;

  SELECT encrypted_password INTO v_hash
  FROM auth.users
  WHERE id = p_user_id;

  IF v_hash IS NULL OR v_hash = '' THEN
    RETURN false;
  END IF;

  RETURN extensions.crypt(p_password, v_hash) = v_hash;
END;
$function$
;
REVOKE ALL ON FUNCTION verify_user_password(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION verify_user_password(uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.gdpr_prepare_account_deletion(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_email text;
  v_phone text;
  v_phone_verified boolean := false;
  v_tg_chat_id bigint;
  v_tg_lang text := 'en';
  v_receipt_paths text[] := ARRAY[]::text[];
  v_shop_logo_paths text[] := ARRAY[]::text[];
  v_shop_action text := 'none';
  v_shop record;
  v_shop_receipt_count bigint;
  v_rec record;
  v_att jsonb;
  v_att_path text;
BEGIN
  PERFORM set_config('valuon.gdpr_erasure', 'on', true);

  -- Always use auth.users.email as the sole authoritative email source
  SELECT NULLIF(btrim(email), '')
  INTO v_email
  FROM auth.users
  WHERE id = p_user_id;

  -- Do NOT touch v_email here: if no profile row exists, SELECT INTO sets target vars to NULL
  SELECT
    NULLIF(btrim(phone), ''),
    COALESCE(phone_verified, false),
    telegram_chat_id,
    COALESCE(NULLIF(btrim(telegram_lang), ''), 'en')
  INTO v_phone, v_phone_verified, v_tg_chat_id, v_tg_lang
  FROM public.profiles
  WHERE id = p_user_id;

  v_phone_verified := COALESCE(v_phone_verified, false);
  v_tg_lang := COALESCE(v_tg_lang, 'en');

  -- Collect all personal receipt Storage paths (legacy file_path + attachments[] JSONB)
  FOR v_rec IN
    SELECT file_path, attachments
    FROM public.receipts
    WHERE user_id = p_user_id
  LOOP
    IF v_rec.file_path IS NOT NULL AND btrim(v_rec.file_path) <> '' THEN
      v_receipt_paths := array_append(v_receipt_paths, btrim(v_rec.file_path));
    END IF;
    IF jsonb_typeof(v_rec.attachments) = 'array' THEN
      FOR v_att IN SELECT value FROM jsonb_array_elements(v_rec.attachments)
      LOOP
        v_att_path := COALESCE(NULLIF(btrim(v_att->>'path'), ''), NULLIF(btrim(v_att->>'file_path'), ''));
        IF v_att_path IS NOT NULL THEN
          v_receipt_paths := array_append(v_receipt_paths, v_att_path);
        END IF;
      END LOOP;
    END IF;
  END LOOP;

  -- Handle shops owned by this user
  FOR v_shop IN
    SELECT id, logo_path
    FROM public.shops
    WHERE owner_id = p_user_id
  LOOP
    SELECT count(*) INTO v_shop_receipt_count
    FROM public.business_receipts
    WHERE shop_id = v_shop.id;

    IF v_shop_receipt_count = 0 THEN
      -- Empty shop: delete completely and mark logo for Storage cleanup
      UPDATE public.receipts
      SET shop_id = NULL
      WHERE shop_id = v_shop.id;

      DELETE FROM public.shops
      WHERE id = v_shop.id;

      IF v_shop.logo_path IS NOT NULL AND btrim(v_shop.logo_path) <> '' THEN
        v_shop_logo_paths := array_append(v_shop_logo_paths, btrim(v_shop.logo_path));
      END IF;
      v_shop_action := 'deleted';
    ELSE
      -- Shop has issued receipts: close & anonymize owner while keeping public_key & receipts valid
      DELETE FROM public.shop_products
      WHERE shop_id = v_shop.id;

      UPDATE public.pos_terminals
      SET is_active = false
      WHERE shop_id = v_shop.id;

      UPDATE public.shops
      SET
        owner_id = NULL,
        private_key = NULL,
        contact_email = NULL,
        contact_phone = NULL
      WHERE id = v_shop.id;

      v_shop_action := 'anonymized';
    END IF;
  END LOOP;

  -- Anonymize audit actor reference in receipt_events
  UPDATE public.receipt_events
  SET actor_id = NULL
  WHERE actor_id = p_user_id;

  -- Anonymize buyer PII ONLY on receipts owned by this user or unbound (pending) receipts matching their verified contact
  UPDATE public.business_receipts
  SET
    customer_user_id = NULL,
    customer_email = NULL,
    customer_phone = NULL
  WHERE customer_user_id = p_user_id
     OR (
       customer_user_id IS NULL
       AND (
         (v_email IS NOT NULL AND lower(btrim(customer_email)) = lower(v_email))
         OR (v_phone_verified IS TRUE AND v_phone IS NOT NULL AND customer_phone = v_phone)
       )
     );

  -- Delete user's manually added items (NO ACTION FK)
  DELETE FROM public.items
  WHERE user_id = p_user_id;

  RETURN jsonb_build_object(
    'receipt_paths', to_jsonb(v_receipt_paths),
    'shop_logo_paths', to_jsonb(v_shop_logo_paths),
    'telegram_chat_id', v_tg_chat_id,
    'telegram_lang', v_tg_lang,
    'shop_action', v_shop_action
  );
END;
$function$
;
REVOKE ALL ON FUNCTION gdpr_prepare_account_deletion(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION gdpr_prepare_account_deletion(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.check_and_log_delete_attempt(p_user_id uuid, p_limit integer DEFAULT 5, p_window interval DEFAULT '00:15:00'::interval)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_recent_count integer;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT count(*)::integer
  INTO v_recent_count
  FROM public.delete_account_attempts
  WHERE user_id = p_user_id
    AND created_at > (now() - p_window);

  IF v_recent_count >= p_limit THEN
    RETURN false;
  END IF;

  INSERT INTO public.delete_account_attempts (user_id)
  VALUES (p_user_id);

  RETURN true;
END;
$function$
;
REVOKE ALL ON FUNCTION check_and_log_delete_attempt(uuid,integer,interval) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION check_and_log_delete_attempt(uuid,integer,interval) TO service_role;

CREATE OR REPLACE FUNCTION public.claim_walkin_receipt(p_claim_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$
;
REVOKE ALL ON FUNCTION claim_walkin_receipt(text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION claim_walkin_receipt(text) TO authenticated;
GRANT EXECUTE ON FUNCTION claim_walkin_receipt(text) TO service_role;

CREATE OR REPLACE FUNCTION public.search_shop_receipt_ids(p_shop_id uuid, p_status_filter text DEFAULT 'all'::text, p_search text DEFAULT NULL::text, p_date_from timestamp with time zone DEFAULT NULL::timestamp with time zone, p_date_to timestamp with time zone DEFAULT NULL::timestamp with time zone, p_payment_method text DEFAULT NULL::text, p_pos_terminal_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS TABLE(receipt_id uuid, total_count bigint)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_search text := btrim(COALESCE(p_search, ''));
  v_pattern text;
  v_phone_digits text;
  v_phone_pattern text;
  v_rcp_str text;
  v_rcp_num bigint := NULL;
  v_status text := lower(btrim(COALESCE(p_status_filter, 'all')));
  v_pay text := lower(btrim(COALESCE(p_payment_method, '')));
  v_limit int := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 1000);
  v_offset int := GREATEST(COALESCE(p_offset, 0), 0);
BEGIN
  IF v_search <> '' THEN
    v_pattern := '%' || regexp_replace(v_search, '([%_\\])', '\\\1', 'g') || '%';
    v_phone_digits := regexp_replace(v_search, '\D', '', 'g');
    IF length(v_phone_digits) >= 3 THEN
      v_phone_pattern := '%' || v_phone_digits || '%';
    END IF;
    v_rcp_str := btrim(regexp_replace(v_search, '^#?(?:rcp-?)?', '', 'i'));
    IF v_rcp_str ~ '^\d{1,15}$' THEN
      v_rcp_num := v_rcp_str::bigint;
    END IF;
  END IF;

  RETURN QUERY
  WITH matched AS (
    SELECT br.id, br.created_at
    FROM public.business_receipts br
    WHERE br.shop_id = p_shop_id
      AND (
        v_status = 'all'
        OR (v_status = 'active' AND (br.lifecycle_status = 'active' OR br.lifecycle_status IS NULL))
        OR (v_status = 'closed' AND br.lifecycle_status IN ('partially_refunded', 'refunded', 'voided'))
      )
      AND (p_date_from IS NULL OR br.purchase_date >= p_date_from)
      AND (p_date_to IS NULL OR br.purchase_date <= p_date_to)
      AND (
        v_pay = ''
        OR (v_pay = 'bank_transfer' AND lower(COALESCE(br.payment_method, '')) IN ('bank_transfer', 'transfer'))
        OR (v_pay <> 'bank_transfer' AND lower(COALESCE(br.payment_method, '')) = v_pay)
      )
      AND (p_pos_terminal_id IS NULL OR br.pos_terminal_id = p_pos_terminal_id)
      AND (
        v_search = ''
        OR br.customer_email ILIKE v_pattern ESCAPE '\'
        OR br.customer_phone ILIKE v_pattern ESCAPE '\'
        OR (v_phone_pattern IS NOT NULL AND br.customer_phone ILIKE v_phone_pattern ESCAPE '\')
        OR br.pos_serial ILIKE v_pattern ESCAPE '\'
        OR br.status_reason ILIKE v_pattern ESCAPE '\'
        OR (v_rcp_num IS NOT NULL AND br.receipt_number = v_rcp_num)
        OR EXISTS (
          SELECT 1
          FROM public.receipt_items ri
          WHERE ri.receipt_id = br.id
            AND ri.item_name ILIKE v_pattern ESCAPE '\'
        )
      )
  )
  SELECT m.id AS receipt_id, COUNT(*) OVER() AS total_count
  FROM matched m
  ORDER BY m.created_at DESC, m.id DESC
  LIMIT v_limit
  OFFSET v_offset;
END;
$function$
;
REVOKE ALL ON FUNCTION search_shop_receipt_ids(uuid,text,text,timestamp with time zone,timestamp with time zone,text,uuid,integer,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION search_shop_receipt_ids(uuid,text,text,timestamp with time zone,timestamp with time zone,text,uuid,integer,integer) TO anon;
GRANT EXECUTE ON FUNCTION search_shop_receipt_ids(uuid,text,text,timestamp with time zone,timestamp with time zone,text,uuid,integer,integer) TO authenticated;
GRANT EXECUTE ON FUNCTION search_shop_receipt_ids(uuid,text,text,timestamp with time zone,timestamp with time zone,text,uuid,integer,integer) TO service_role;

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
$function$
;
REVOKE ALL ON FUNCTION create_shop_api_key(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION create_shop_api_key(uuid,text) TO authenticated;
GRANT EXECUTE ON FUNCTION create_shop_api_key(uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.revoke_shop_api_key(p_key_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$
;
REVOKE ALL ON FUNCTION revoke_shop_api_key(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION revoke_shop_api_key(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION revoke_shop_api_key(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.api_change_receipt_lifecycle(p_shop_id uuid, p_actor_id uuid, p_receipt_id uuid, p_action text, p_reason text, p_items jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$
;
REVOKE ALL ON FUNCTION api_change_receipt_lifecycle(uuid,uuid,uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION api_change_receipt_lifecycle(uuid,uuid,uuid,text,text,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.confirm_synthetic_email_change_step(p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_updated integer := 0;
BEGIN
  UPDATE auth.users
  SET email_change_confirm_status = 1,
      email_change_token_current = ''
  WHERE id = p_user_id
    AND email LIKE '%@telegram.valuon.local'
    AND coalesce(email_change, '') <> ''
    AND coalesce(email_change_confirm_status, 0) = 0;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated > 0;
END;
$function$
;
REVOKE ALL ON FUNCTION confirm_synthetic_email_change_step(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION confirm_synthetic_email_change_step(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.auto_preconfirm_synthetic_email_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF NEW.email LIKE '%@telegram.valuon.local'
     AND coalesce(NEW.email_change, '') <> ''
     AND NEW.email_change IS DISTINCT FROM OLD.email_change
     AND coalesce(NEW.email_change_confirm_status, 0) = 0
  THEN
    NEW.email_change_confirm_status := 1;
    NEW.email_change_token_current := '';
  END IF;
  RETURN NEW;
END;
$function$
;
REVOKE ALL ON FUNCTION auto_preconfirm_synthetic_email_change() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION auto_preconfirm_synthetic_email_change() TO service_role;

CREATE OR REPLACE FUNCTION public.check_and_log_rate_limit(p_bucket text, p_subject text, p_limit integer DEFAULT 60, p_window interval DEFAULT '00:01:00'::interval)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_count integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(p_bucket || ':' || p_subject));

  SELECT count(*) INTO v_count
  FROM public.api_rate_limit_events
  WHERE bucket = p_bucket
    AND subject = p_subject
    AND created_at > now() - p_window;

  IF v_count >= p_limit THEN
    RETURN false;
  END IF;

  INSERT INTO public.api_rate_limit_events (bucket, subject)
  VALUES (p_bucket, p_subject);

  RETURN true;
END;
$function$
;
REVOKE ALL ON FUNCTION check_and_log_rate_limit(text,text,integer,interval) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION check_and_log_rate_limit(text,text,integer,interval) TO service_role;

CREATE OR REPLACE FUNCTION public.issue_business_receipt(p_shop_id uuid, p_customer_email text, p_net_total numeric, p_vat_amount numeric, p_gross_total numeric, p_purchase_date timestamp with time zone, p_payment_method text, p_status text, p_fiscal_hash text, p_shop_name text, p_tax_id text, p_address text, p_logo_path text, p_country text, p_currency text, p_pos_terminal_id uuid, p_pos_serial text, p_items jsonb, p_receipt_number bigint, p_sig_version smallint, p_idempotency_key text DEFAULT NULL::text, p_customer_phone text DEFAULT NULL::text, p_customer_user_id uuid DEFAULT NULL::uuid, p_short_code text DEFAULT NULL::text, p_claim_token text DEFAULT NULL::text, p_external_order_id text DEFAULT NULL::text)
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
$function$
;
REVOKE ALL ON FUNCTION issue_business_receipt(uuid,text,numeric,numeric,numeric,timestamp with time zone,text,text,text,text,text,text,text,text,text,uuid,text,jsonb,bigint,smallint,text,text,uuid,text,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION issue_business_receipt(uuid,text,numeric,numeric,numeric,timestamp with time zone,text,text,text,text,text,text,text,text,text,uuid,text,jsonb,bigint,smallint,text,text,uuid,text,text,text) TO service_role;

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
$function$
;
REVOKE ALL ON FUNCTION trg_enforce_shop_limit() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION trg_enforce_shop_limit() TO service_role;

CREATE OR REPLACE FUNCTION public.verify_get_receipt(p_fiscal_hash text DEFAULT NULL::text, p_short_code text DEFAULT NULL::text)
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
$function$
;
REVOKE ALL ON FUNCTION verify_get_receipt(text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION verify_get_receipt(text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.reserve_receipt_email_quota(p_shop_id uuid, p_daily_limit integer DEFAULT 30)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_limit integer := GREATEST(1, COALESCE(p_daily_limit, 30));
  v_today date := (now() AT TIME ZONE 'UTC')::date;
  v_used integer := 0;
  v_brevo_global integer := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('receipt_email_quota:' || p_shop_id::text || ':' || v_today::text));

  INSERT INTO public.shop_email_daily_usage (shop_id, usage_date, sent_count, brevo_count, updated_at)
  VALUES (p_shop_id, v_today, 0, 0, now())
  ON CONFLICT (shop_id, usage_date) DO NOTHING;

  SELECT sent_count INTO v_used
  FROM public.shop_email_daily_usage
  WHERE shop_id = p_shop_id AND usage_date = v_today
  FOR UPDATE;

  SELECT COALESCE(SUM(brevo_count), 0) INTO v_brevo_global
  FROM public.shop_email_daily_usage
  WHERE usage_date = v_today;

  IF v_used >= v_limit THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'used', v_used,
      'limit', v_limit,
      'brevo_global_used', v_brevo_global
    );
  END IF;

  UPDATE public.shop_email_daily_usage
  SET sent_count = sent_count + 1,
      updated_at = now()
  WHERE shop_id = p_shop_id AND usage_date = v_today
  RETURNING sent_count INTO v_used;

  RETURN jsonb_build_object(
    'allowed', true,
    'used', v_used,
    'limit', v_limit,
    'brevo_global_used', v_brevo_global
  );
END;
$function$
;
REVOKE ALL ON FUNCTION reserve_receipt_email_quota(uuid,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION reserve_receipt_email_quota(uuid,integer) TO service_role;

CREATE OR REPLACE FUNCTION public.finalize_receipt_email_usage(p_shop_id uuid, p_succeeded boolean, p_used_brevo boolean DEFAULT false)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_today date := (now() AT TIME ZONE 'UTC')::date;
BEGIN
  IF p_succeeded THEN
    IF p_used_brevo THEN
      UPDATE public.shop_email_daily_usage
      SET brevo_count = brevo_count + 1,
          updated_at = now()
      WHERE shop_id = p_shop_id AND usage_date = v_today;
    END IF;
  ELSE
    UPDATE public.shop_email_daily_usage
    SET sent_count = GREATEST(0, sent_count - 1),
        updated_at = now()
    WHERE shop_id = p_shop_id AND usage_date = v_today;
  END IF;
END;
$function$
;
REVOKE ALL ON FUNCTION finalize_receipt_email_usage(uuid,boolean,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION finalize_receipt_email_usage(uuid,boolean,boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.get_shop_email_quota(p_shop_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_today date := (now() AT TIME ZONE 'UTC')::date;
  v_limit integer := 30;
  v_used integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.shops s
    WHERE s.id = p_shop_id AND s.owner_id = v_uid
  ) THEN
    RAISE EXCEPTION 'SHOP_NOT_FOUND_OR_FORBIDDEN';
  END IF;

  SELECT COALESCE(sent_count, 0) INTO v_used
  FROM public.shop_email_daily_usage
  WHERE shop_id = p_shop_id AND usage_date = v_today;

  RETURN jsonb_build_object(
    'used', COALESCE(v_used, 0),
    'limit', v_limit,
    'remaining', GREATEST(0, v_limit - COALESCE(v_used, 0))
  );
END;
$function$
;
REVOKE ALL ON FUNCTION get_shop_email_quota(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION get_shop_email_quota(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION get_shop_email_quota(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.cleanup_service_tables()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_verify_deleted integer := 0;
  v_rl_deleted integer := 0;
  v_tg_verify_deleted integer := 0;
  v_tg_login_deleted integer := 0;
  v_del_acc_deleted integer := 0;
  v_email_usage_deleted integer := 0;
BEGIN
  DELETE FROM public.verify_attempts
  WHERE created_at < now() - interval '30 days';
  GET DIAGNOSTICS v_verify_deleted = ROW_COUNT;

  DELETE FROM public.api_rate_limit_events
  WHERE created_at < now() - interval '30 days';
  GET DIAGNOSTICS v_rl_deleted = ROW_COUNT;

  DELETE FROM public.telegram_verify_tokens
  WHERE created_at < now() - interval '30 days';
  GET DIAGNOSTICS v_tg_verify_deleted = ROW_COUNT;

  DELETE FROM public.telegram_login_tokens
  WHERE created_at < now() - interval '30 days';
  GET DIAGNOSTICS v_tg_login_deleted = ROW_COUNT;

  DELETE FROM public.delete_account_attempts
  WHERE created_at < now() - interval '30 days';
  GET DIAGNOSTICS v_del_acc_deleted = ROW_COUNT;

  DELETE FROM public.shop_email_daily_usage
  WHERE usage_date < (CURRENT_DATE - 90);
  GET DIAGNOSTICS v_email_usage_deleted = ROW_COUNT;

  RETURN jsonb_build_object(
    'verify_attempts', v_verify_deleted,
    'api_rate_limit_events', v_rl_deleted,
    'telegram_verify_tokens', v_tg_verify_deleted,
    'telegram_login_tokens', v_tg_login_deleted,
    'delete_account_attempts', v_del_acc_deleted,
    'shop_email_daily_usage', v_email_usage_deleted
  );
END;
$function$
;
REVOKE ALL ON FUNCTION cleanup_service_tables() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION cleanup_service_tables() TO service_role;

CREATE OR REPLACE FUNCTION public.protect_shop_plan_columns()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  IF auth.role() IN ('authenticated', 'anon') THEN
    IF NEW.plan IS DISTINCT FROM OLD.plan
       OR NEW.daily_email_limit IS DISTINCT FROM OLD.daily_email_limit THEN
      RAISE EXCEPTION 'Shop plan and email quota can only be changed by an administrator'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$
;
REVOKE ALL ON FUNCTION protect_shop_plan_columns() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION protect_shop_plan_columns() TO PUBLIC;
GRANT EXECUTE ON FUNCTION protect_shop_plan_columns() TO anon;
GRANT EXECUTE ON FUNCTION protect_shop_plan_columns() TO authenticated;
GRANT EXECUTE ON FUNCTION protect_shop_plan_columns() TO service_role;

CREATE OR REPLACE FUNCTION public.get_shop_public_info(p_shop_id uuid)
 RETURNS TABLE(shop_name text, address text, country text, tax_id text, logo_path text, contact_email text, contact_phone text, warranty_terms text)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
    SELECT
        s.shop_name,
        s.address,
        s.country,
        s.tax_id,
        s.logo_path,
        s.contact_email,
        s.contact_phone,
        s.warranty_terms
    FROM public.shops s
    WHERE s.id = p_shop_id
    LIMIT 1;
$function$
;
REVOKE ALL ON FUNCTION get_shop_public_info(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION get_shop_public_info(uuid) TO anon;
GRANT EXECUTE ON FUNCTION get_shop_public_info(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION get_shop_public_info(uuid) TO service_role;

ALTER TABLE shops ADD CONSTRAINT shops_warranty_terms_check CHECK (((warranty_terms IS NULL) OR (char_length(warranty_terms) <= 350)));

ALTER TABLE shop_api_keys ADD CONSTRAINT shop_api_keys_pkey PRIMARY KEY (id);

ALTER TABLE shop_api_keys ADD CONSTRAINT shop_api_keys_key_hash_key UNIQUE (key_hash);

ALTER TABLE telegram_login_tokens ADD CONSTRAINT telegram_login_tokens_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'cancelled'::text, 'used'::text])));

ALTER TABLE telegram_login_tokens ADD CONSTRAINT telegram_login_tokens_pkey PRIMARY KEY (token);

ALTER TABLE notifications ADD CONSTRAINT notifications_type_check CHECK ((type = ANY (ARRAY['receipt_issued'::text, 'receipt_claimed'::text, 'receipt_voided'::text, 'receipt_refunded'::text, 'receipt_partially_refunded'::text, 'warranty_expiring_30d'::text, 'warranty_expiring_7d'::text, 'warranty_expiring_today'::text, 'warranty_expired'::text, 'weekly_digest'::text, 'phone_linked'::text, 'phone_unlinked'::text, 'setup_email'::text, 'setup_password'::text])));

ALTER TABLE shop_integrations ADD CONSTRAINT shop_integrations_provider_check CHECK ((provider = ANY (ARRAY['shopify'::text, 'woocommerce'::text])));

ALTER TABLE shop_integrations ADD CONSTRAINT shop_integrations_default_warranty_months_check CHECK (((default_warranty_months >= 0) AND (default_warranty_months <= 120)));

ALTER TABLE shop_integrations ADD CONSTRAINT shop_integrations_pkey PRIMARY KEY (id);

ALTER TABLE shop_integrations ADD CONSTRAINT shop_integrations_webhook_token_key UNIQUE (webhook_token);

ALTER TABLE shop_integrations ADD CONSTRAINT shop_integrations_shop_id_provider_key UNIQUE (shop_id, provider);

ALTER TABLE ecom_webhook_events ADD CONSTRAINT ecom_webhook_events_provider_check CHECK ((provider = ANY (ARRAY['shopify'::text, 'woocommerce'::text])));

ALTER TABLE ecom_webhook_events ADD CONSTRAINT ecom_webhook_events_status_check CHECK ((status = ANY (ARRAY['processed'::text, 'ignored'::text, 'duplicate'::text, 'error'::text])));

ALTER TABLE ecom_webhook_events ADD CONSTRAINT ecom_webhook_events_pkey PRIMARY KEY (id);

ALTER TABLE api_rate_limit_events ADD CONSTRAINT api_rate_limit_events_pkey PRIMARY KEY (id);

ALTER TABLE receipt_items ADD CONSTRAINT receipt_items_serial_number_len_chk CHECK (((serial_number IS NULL) OR (char_length(serial_number) <= 80)));

ALTER TABLE shop_email_daily_usage ADD CONSTRAINT shop_email_daily_usage_sent_count_check CHECK ((sent_count >= 0));

ALTER TABLE shop_email_daily_usage ADD CONSTRAINT shop_email_daily_usage_brevo_count_check CHECK ((brevo_count >= 0));

ALTER TABLE shop_email_daily_usage ADD CONSTRAINT shop_email_daily_usage_pkey PRIMARY KEY (shop_id, usage_date);

ALTER TABLE receipt_item_links ADD CONSTRAINT receipt_item_links_pkey PRIMARY KEY (receipt_id, item_id);

ALTER TABLE receipt_item_links ADD CONSTRAINT receipt_item_links_item_id_unique UNIQUE (item_id);

ALTER TABLE shop_leads ADD CONSTRAINT shop_leads_status_check CHECK ((status = ANY (ARRAY['new'::text, 'contacted'::text, 'imported'::text, 'archived'::text])));

ALTER TABLE shop_leads ADD CONSTRAINT shop_leads_pkey PRIMARY KEY (id);

ALTER TABLE shops ADD CONSTRAINT shops_plan_check CHECK ((plan = ANY (ARRAY['starter'::text, 'founding_pro'::text, 'pro'::text])));

ALTER TABLE shops ADD CONSTRAINT shops_daily_email_limit_check CHECK (((daily_email_limit >= 0) AND (daily_email_limit <= 5000)));

ALTER TABLE items ADD CONSTRAINT items_pkey PRIMARY KEY (id);

ALTER TABLE profiles ADD CONSTRAINT profiles_pkey PRIMARY KEY (id);

ALTER TABLE receipts ADD CONSTRAINT receipts_pkey PRIMARY KEY (id);

ALTER TABLE shops ADD CONSTRAINT shops_pkey PRIMARY KEY (id);

ALTER TABLE business_receipts ADD CONSTRAINT valid_status CHECK ((status = ANY (ARRAY['pending'::text, 'verified'::text])));

ALTER TABLE business_receipts ADD CONSTRAINT business_receipts_pkey PRIMARY KEY (id);

ALTER TABLE receipt_items ADD CONSTRAINT receipt_items_qty_check CHECK ((qty > (0)::numeric));

ALTER TABLE receipt_items ADD CONSTRAINT receipt_items_unit_price_check CHECK ((unit_price >= (0)::numeric));

ALTER TABLE receipt_items ADD CONSTRAINT receipt_items_vat_rate_check CHECK (((vat_rate >= (0)::numeric) AND (vat_rate <= (100)::numeric)));

ALTER TABLE receipt_items ADD CONSTRAINT receipt_items_warranty_months_check CHECK ((warranty_months >= 0));

ALTER TABLE receipt_items ADD CONSTRAINT receipt_items_pkey PRIMARY KEY (id);

ALTER TABLE business_receipts ADD CONSTRAINT receipt_number_unique UNIQUE (receipt_number);

ALTER TABLE verify_attempts ADD CONSTRAINT verify_attempts_pkey PRIMARY KEY (id);

ALTER TABLE pos_terminals ADD CONSTRAINT pos_terminals_pkey PRIMARY KEY (id);

ALTER TABLE pos_terminals ADD CONSTRAINT pos_terminals_shop_id_serial_number_key UNIQUE (shop_id, serial_number);

ALTER TABLE items ADD CONSTRAINT items_warranty_months_check CHECK ((warranty_months >= 0));

ALTER TABLE business_receipts ADD CONSTRAINT business_receipts_lifecycle_status_check CHECK ((lifecycle_status = ANY (ARRAY['active'::text, 'voided'::text, 'refunded'::text, 'partially_refunded'::text])));

ALTER TABLE business_receipts ADD CONSTRAINT business_receipts_refunded_amount_check CHECK (((refunded_amount >= (0)::numeric) AND (refunded_amount <= gross_total)));

ALTER TABLE receipt_items ADD CONSTRAINT receipt_items_refunded_qty_check CHECK (((refunded_qty >= 0) AND ((refunded_qty)::numeric <= qty)));

ALTER TABLE receipt_events ADD CONSTRAINT receipt_events_event_type_check CHECK ((event_type = ANY (ARRAY['voided'::text, 'refunded'::text, 'partially_refunded'::text])));

ALTER TABLE receipt_events ADD CONSTRAINT receipt_events_amount_delta_check CHECK ((amount_delta >= (0)::numeric));

ALTER TABLE receipt_events ADD CONSTRAINT receipt_events_pkey PRIMARY KEY (id);

ALTER TABLE shop_products ADD CONSTRAINT shop_products_pkey PRIMARY KEY (id);

ALTER TABLE profiles ADD CONSTRAINT profiles_phone_e164_chk CHECK (((phone IS NULL) OR (phone ~ '^\+[1-9][0-9]{6,14}$'::text)));

ALTER TABLE business_receipts ADD CONSTRAINT business_receipts_customer_phone_e164_chk CHECK (((customer_phone IS NULL) OR (customer_phone ~ '^\+[1-9][0-9]{6,14}$'::text)));

ALTER TABLE shop_products ADD CONSTRAINT shop_products_name_check CHECK (((length(TRIM(BOTH FROM name)) > 0) AND (length(name) <= 160)));

ALTER TABLE shop_products ADD CONSTRAINT shop_products_sku_check CHECK ((length(sku) <= 64));

ALTER TABLE shop_products ADD CONSTRAINT shop_products_price_check CHECK ((price >= (0)::numeric));

ALTER TABLE shop_products ADD CONSTRAINT shop_products_vat_rate_check CHECK (((vat_rate >= (0)::numeric) AND (vat_rate <= (100)::numeric)));

ALTER TABLE shop_products ADD CONSTRAINT shop_products_warranty_months_check CHECK (((warranty_months >= 0) AND (warranty_months <= 600)));

ALTER TABLE shop_products ADD CONSTRAINT shop_products_category_check CHECK ((length(category) <= 64));

ALTER TABLE notifications ADD CONSTRAINT notifications_severity_check CHECK ((severity = ANY (ARRAY['info'::text, 'success'::text, 'warning'::text, 'danger'::text])));

ALTER TABLE notifications ADD CONSTRAINT notifications_pkey PRIMARY KEY (id);

ALTER TABLE push_subscriptions ADD CONSTRAINT push_subscriptions_lang_check CHECK ((lang = ANY (ARRAY['ru'::text, 'en'::text])));

ALTER TABLE push_subscriptions ADD CONSTRAINT push_subscriptions_pkey PRIMARY KEY (id);

ALTER TABLE push_subscriptions ADD CONSTRAINT push_subscriptions_endpoint_key UNIQUE (endpoint);

ALTER TABLE shop_products ADD CONSTRAINT shop_products_item_kind_check CHECK ((item_kind = ANY (ARRAY['product'::text, 'service'::text])));

ALTER TABLE receipt_items ADD CONSTRAINT receipt_items_item_kind_check CHECK ((item_kind = ANY (ARRAY['product'::text, 'service'::text])));

ALTER TABLE items ADD CONSTRAINT items_item_kind_check CHECK ((item_kind = ANY (ARRAY['product'::text, 'service'::text])));

ALTER TABLE telegram_verify_tokens ADD CONSTRAINT telegram_verify_tokens_pkey PRIMARY KEY (token);

ALTER TABLE business_receipts ADD CONSTRAINT business_receipts_sig_version_check CHECK ((sig_version = ANY (ARRAY[1, 2])));

ALTER TABLE notifications ADD CONSTRAINT notifications_entity_type_check CHECK ((entity_type = ANY (ARRAY['business_receipt'::text, 'receipt_item'::text, 'item'::text, 'profile'::text])));

ALTER TABLE delete_account_attempts ADD CONSTRAINT delete_account_attempts_pkey PRIMARY KEY (id);

ALTER TABLE shops ADD CONSTRAINT shops_onboarding_state_is_object CHECK ((jsonb_typeof(onboarding_state) = 'object'::text));

ALTER TABLE items ADD CONSTRAINT items_warranty_days_range CHECK (((warranty_days >= 0) AND (warranty_days <= 3650)));

ALTER TABLE receipt_items ADD CONSTRAINT receipt_items_warranty_days_range CHECK (((warranty_days >= 0) AND (warranty_days <= 3650)));

ALTER TABLE shop_products ADD CONSTRAINT shop_products_warranty_days_range CHECK (((warranty_days >= 0) AND (warranty_days <= 3650)));

ALTER TABLE profiles ADD CONSTRAINT profiles_telegram_lang_check CHECK ((telegram_lang = ANY (ARRAY['en'::text, 'ru'::text, 'et'::text, 'de'::text, 'fr'::text, 'es'::text])));

ALTER TABLE telegram_verify_tokens ADD CONSTRAINT telegram_verify_tokens_lang_check CHECK ((lang = ANY (ARRAY['en'::text, 'ru'::text, 'et'::text, 'de'::text, 'fr'::text, 'es'::text])));

ALTER TABLE shops ADD CONSTRAINT shops_default_vat_rate_check CHECK (((default_vat_rate >= (0)::numeric) AND (default_vat_rate <= (100)::numeric)));

ALTER TABLE shop_api_keys ADD CONSTRAINT shop_api_keys_name_check CHECK (((char_length(btrim(name)) >= 1) AND (char_length(btrim(name)) <= 80)));

ALTER TABLE items ADD CONSTRAINT items_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);

ALTER TABLE ecom_webhook_events ADD CONSTRAINT ecom_webhook_events_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE;

ALTER TABLE profiles ADD CONSTRAINT profiles_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE;

ALTER TABLE receipt_item_links ADD CONSTRAINT receipt_item_links_receipt_id_fkey FOREIGN KEY (receipt_id) REFERENCES receipts(id) ON DELETE CASCADE;

ALTER TABLE receipts ADD CONSTRAINT receipts_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

ALTER TABLE receipts ADD CONSTRAINT receipts_item_id_fkey FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE SET NULL;

ALTER TABLE shops ADD CONSTRAINT shops_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE receipts ADD CONSTRAINT receipts_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES shops(id);

ALTER TABLE notifications ADD CONSTRAINT notifications_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

ALTER TABLE receipt_events ADD CONSTRAINT receipt_events_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE business_receipts ADD CONSTRAINT business_receipts_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES shops(id);

ALTER TABLE receipt_events ADD CONSTRAINT receipt_events_receipt_id_fkey FOREIGN KEY (receipt_id) REFERENCES business_receipts(id) ON DELETE RESTRICT;

ALTER TABLE shop_integrations ADD CONSTRAINT shop_integrations_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE;

ALTER TABLE shop_products ADD CONSTRAINT shop_products_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE;

ALTER TABLE delete_account_attempts ADD CONSTRAINT delete_account_attempts_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

ALTER TABLE business_receipts ADD CONSTRAINT business_receipts_customer_user_id_fkey FOREIGN KEY (customer_user_id) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE receipt_items ADD CONSTRAINT receipt_items_receipt_id_fkey FOREIGN KEY (receipt_id) REFERENCES business_receipts(id) ON DELETE CASCADE;

ALTER TABLE push_subscriptions ADD CONSTRAINT push_subscriptions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

ALTER TABLE shop_email_daily_usage ADD CONSTRAINT shop_email_daily_usage_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE;

ALTER TABLE items ADD CONSTRAINT items_source_receipt_item_id_fkey FOREIGN KEY (source_receipt_item_id) REFERENCES receipt_items(id) ON DELETE SET NULL;

ALTER TABLE receipt_item_links ADD CONSTRAINT receipt_item_links_item_id_fkey FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE;

ALTER TABLE receipt_item_links ADD CONSTRAINT receipt_item_links_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

ALTER TABLE pos_terminals ADD CONSTRAINT pos_terminals_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE;

ALTER TABLE shop_api_keys ADD CONSTRAINT shop_api_keys_shop_id_fkey FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE CASCADE;

ALTER TABLE telegram_verify_tokens ADD CONSTRAINT telegram_verify_tokens_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

CREATE INDEX idx_items_warranty_end_date ON public.items USING btree (warranty_end_date) WHERE (warranty_end_date IS NOT NULL);

CREATE INDEX idx_business_receipts_shop_purchase_date ON public.business_receipts USING btree (shop_id, purchase_date DESC);

CREATE INDEX idx_business_receipts_customer_phone ON public.business_receipts USING btree (customer_phone) WHERE (customer_phone IS NOT NULL);

CREATE INDEX idx_ecom_webhook_events_created_at ON public.ecom_webhook_events USING btree (created_at);

CREATE INDEX idx_receipt_events_actor_id ON public.receipt_events USING btree (actor_id);

CREATE INDEX idx_shop_leads_ip_created ON public.shop_leads USING btree (ip_hash, created_at DESC);

CREATE UNIQUE INDEX business_receipts_shop_idempotency_uidx ON public.business_receipts USING btree (shop_id, idempotency_key) WHERE (idempotency_key IS NOT NULL);

CREATE INDEX idx_receipt_items_item_name_trgm ON public.receipt_items USING gin (item_name gin_trgm_ops);

CREATE INDEX telegram_login_tokens_chat_pending_idx ON public.telegram_login_tokens USING btree (telegram_chat_id, expires_at DESC) WHERE ((status = 'pending'::text) AND (telegram_chat_id IS NOT NULL));

CREATE INDEX idx_shop_leads_created_at ON public.shop_leads USING btree (created_at DESC);

CREATE INDEX idx_telegram_login_tokens_expires_at ON public.telegram_login_tokens USING btree (expires_at);

CREATE INDEX idx_business_receipts_shop_lifecycle ON public.business_receipts USING btree (shop_id, lifecycle_status);

CREATE INDEX idx_api_rate_limit_created_at ON public.api_rate_limit_events USING btree (created_at);

CREATE INDEX idx_verify_attempts_ip_time ON public.verify_attempts USING btree (ip_hash, created_at DESC);

CREATE UNIQUE INDEX business_receipts_claim_token_uidx ON public.business_receipts USING btree (claim_token) WHERE (claim_token IS NOT NULL);

CREATE INDEX idx_business_receipts_shop_created ON public.business_receipts USING btree (shop_id, created_at DESC);

CREATE INDEX idx_receipts_user_id ON public.receipts USING btree (user_id);

CREATE INDEX idx_receipt_item_links_user_receipt ON public.receipt_item_links USING btree (user_id, receipt_id);

CREATE INDEX receipt_items_receipt_id_idx ON public.receipt_items USING btree (receipt_id);

CREATE INDEX idx_notifications_entity_active ON public.notifications USING btree (entity_type, entity_id) WHERE (dismissed_at IS NULL);

CREATE INDEX idx_notifications_user_created ON public.notifications USING btree (user_id, created_at DESC);

CREATE UNIQUE INDEX idx_shops_owner_unique ON public.shops USING btree (owner_id);

CREATE INDEX idx_receipt_items_warranty_end_date ON public.receipt_items USING btree (warranty_end_date) WHERE (warranty_end_date IS NOT NULL);

CREATE INDEX telegram_verify_tokens_user_id_idx ON public.telegram_verify_tokens USING btree (user_id);

CREATE INDEX idx_business_receipts_lifecycle ON public.business_receipts USING btree (shop_id, lifecycle_status, created_at DESC);

CREATE UNIQUE INDEX business_receipts_short_code_uidx ON public.business_receipts USING btree (short_code) WHERE (short_code IS NOT NULL);

CREATE INDEX idx_shop_products_shop_name ON public.shop_products USING btree (shop_id, name);

CREATE INDEX idx_business_receipts_customer_lifecycle ON public.business_receipts USING btree (customer_email, lifecycle_status, status_changed_at DESC);

CREATE INDEX idx_business_receipts_customer_user_id ON public.business_receipts USING btree (customer_user_id) WHERE (customer_user_id IS NOT NULL);

CREATE INDEX idx_ecom_webhook_events_shop_provider_created ON public.ecom_webhook_events USING btree (shop_id, provider, created_at DESC);

CREATE INDEX idx_shop_integrations_shop_id ON public.shop_integrations USING btree (shop_id);

CREATE UNIQUE INDEX idx_notifications_dedupe ON public.notifications USING btree (user_id, dedupe_key) WHERE (dedupe_key IS NOT NULL);

CREATE INDEX business_receipts_shop_external_order_idx ON public.business_receipts USING btree (shop_id, external_order_id) WHERE (external_order_id IS NOT NULL);

CREATE INDEX shop_api_keys_shop_id_created_idx ON public.shop_api_keys USING btree (shop_id, created_at DESC);

CREATE INDEX idx_business_receipts_shop_pos ON public.business_receipts USING btree (shop_id, pos_terminal_id, created_at DESC) WHERE (pos_terminal_id IS NOT NULL);

CREATE INDEX telegram_verify_tokens_chat_pending_idx ON public.telegram_verify_tokens USING btree (telegram_chat_id, expires_at DESC) WHERE ((used_at IS NULL) AND (telegram_chat_id IS NOT NULL));

CREATE UNIQUE INDEX idx_business_receipts_fiscal_hash ON public.business_receipts USING btree (fiscal_hash);

CREATE INDEX idx_api_rate_limit_bucket_subject_created ON public.api_rate_limit_events USING btree (bucket, subject, created_at DESC);

CREATE UNIQUE INDEX profiles_telegram_chat_id_uidx ON public.profiles USING btree (telegram_chat_id) WHERE (telegram_chat_id IS NOT NULL);

CREATE INDEX idx_receipt_events_receipt_created ON public.receipt_events USING btree (receipt_id, created_at DESC);

CREATE INDEX idx_receipts_item_id ON public.receipts USING btree (item_id);

CREATE INDEX idx_notifications_user_unread ON public.notifications USING btree (user_id, created_at DESC) WHERE ((read_at IS NULL) AND (dismissed_at IS NULL));

CREATE INDEX idx_shop_email_daily_usage_date ON public.shop_email_daily_usage USING btree (usage_date);

CREATE INDEX idx_biz_receipts_email ON public.business_receipts USING btree (customer_email) WHERE (status = 'pending'::text);

CREATE INDEX idx_receipts_shop_id ON public.receipts USING btree (shop_id);

CREATE INDEX idx_delete_account_attempts_user_created ON public.delete_account_attempts USING btree (user_id, created_at DESC);

CREATE UNIQUE INDEX idx_items_user_source_receipt_item ON public.items USING btree (user_id, source_receipt_item_id) WHERE (source_receipt_item_id IS NOT NULL);

CREATE UNIQUE INDEX idx_profiles_phone_unique ON public.profiles USING btree (phone) WHERE ((phone IS NOT NULL) AND (btrim(phone) <> ''::text) AND (phone_verified = true));

CREATE INDEX idx_items_source_receipt_item_id ON public.items USING btree (source_receipt_item_id);

CREATE INDEX idx_push_subscriptions_user_id ON public.push_subscriptions USING btree (user_id);

CREATE INDEX idx_business_receipts_shop_payment ON public.business_receipts USING btree (shop_id, payment_method, created_at DESC);

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.items FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION handle_new_user();

CREATE TRIGGER trg_receipt_items_fill_purchase_date BEFORE INSERT ON public.receipt_items FOR EACH ROW EXECUTE FUNCTION receipt_items_fill_purchase_date();

CREATE TRIGGER business_receipts_protect_issued_fields BEFORE UPDATE ON public.business_receipts FOR EACH ROW EXECUTE FUNCTION business_receipts_protect_issued_fields();

CREATE TRIGGER trg_prevent_business_receipts_delete BEFORE DELETE ON public.business_receipts FOR EACH ROW EXECUTE FUNCTION prevent_receipt_delete();

CREATE TRIGGER trg_prevent_receipt_items_delete BEFORE DELETE ON public.receipt_items FOR EACH ROW EXECUTE FUNCTION prevent_receipt_delete();

CREATE TRIGGER trg_enforce_business_receipt_immutability BEFORE UPDATE ON public.business_receipts FOR EACH ROW EXECUTE FUNCTION enforce_business_receipt_immutability();

CREATE TRIGGER trg_enforce_receipt_item_immutability BEFORE UPDATE ON public.receipt_items FOR EACH ROW EXECUTE FUNCTION enforce_receipt_item_immutability();

CREATE TRIGGER trg_prevent_receipt_events_mutation BEFORE DELETE OR UPDATE ON public.receipt_events FOR EACH ROW EXECUTE FUNCTION prevent_receipt_events_mutation();

CREATE TRIGGER trg_receipt_events_notify AFTER INSERT ON public.receipt_events FOR EACH ROW EXECUTE FUNCTION trg_notify_receipt_event();

CREATE TRIGGER trg_business_receipts_notify_bound AFTER INSERT OR UPDATE OF customer_user_id ON public.business_receipts FOR EACH ROW EXECUTE FUNCTION trg_notify_business_receipt_bound();

CREATE TRIGGER trg_items_notify_warranty_sync AFTER INSERT OR DELETE OR UPDATE OF warranty_end_date, warranty_months, purchase_date, name ON public.items FOR EACH ROW EXECUTE FUNCTION trg_notify_item_warranty_sync();

CREATE TRIGGER trg_notifications_dispatch_push AFTER INSERT ON public.notifications FOR EACH ROW EXECUTE FUNCTION trg_dispatch_notification_push();

CREATE TRIGGER trg_guard_profile_phone_verified BEFORE INSERT OR UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION guard_profile_phone_verified();

CREATE TRIGGER trg_sync_profile_email_from_auth AFTER UPDATE OF email ON auth.users FOR EACH ROW WHEN (((old.email)::text IS DISTINCT FROM (new.email)::text)) EXECUTE FUNCTION sync_profile_email_from_auth();

CREATE TRIGGER trg_notify_profile_phone_change AFTER UPDATE OF phone, phone_verified ON public.profiles FOR EACH ROW EXECUTE FUNCTION notify_profile_phone_change();

CREATE TRIGGER trg_auto_preconfirm_synthetic_email_change BEFORE UPDATE OF email_change ON auth.users FOR EACH ROW EXECUTE FUNCTION auto_preconfirm_synthetic_email_change();

CREATE TRIGGER enforce_shop_limit_before_insert BEFORE INSERT ON public.shops FOR EACH ROW EXECUTE FUNCTION trg_enforce_shop_limit();

CREATE TRIGGER trg_protect_shop_plan_columns BEFORE UPDATE ON public.shops FOR EACH ROW EXECUTE FUNCTION protect_shop_plan_columns();

ALTER TABLE shop_email_daily_usage ENABLE ROW LEVEL SECURITY;

ALTER TABLE receipt_item_links ENABLE ROW LEVEL SECURITY;

ALTER TABLE shop_leads ENABLE ROW LEVEL SECURITY;

ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;

ALTER TABLE receipts ENABLE ROW LEVEL SECURITY;

ALTER TABLE shops ENABLE ROW LEVEL SECURITY;

ALTER TABLE items ENABLE ROW LEVEL SECURITY;

ALTER TABLE verify_attempts ENABLE ROW LEVEL SECURITY;

ALTER TABLE pos_terminals ENABLE ROW LEVEL SECURITY;

ALTER TABLE delete_account_attempts ENABLE ROW LEVEL SECURITY;

ALTER TABLE receipt_items ENABLE ROW LEVEL SECURITY;

ALTER TABLE receipt_events ENABLE ROW LEVEL SECURITY;

ALTER TABLE shop_products ENABLE ROW LEVEL SECURITY;

ALTER TABLE business_receipts ENABLE ROW LEVEL SECURITY;

ALTER TABLE telegram_verify_tokens ENABLE ROW LEVEL SECURITY;

ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;

ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;

ALTER TABLE shop_integrations ENABLE ROW LEVEL SECURITY;

ALTER TABLE telegram_login_tokens ENABLE ROW LEVEL SECURITY;

ALTER TABLE shop_api_keys ENABLE ROW LEVEL SECURITY;

ALTER TABLE ecom_webhook_events ENABLE ROW LEVEL SECURITY;

ALTER TABLE api_rate_limit_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY notifications_select_own ON public.notifications AS PERMISSIVE FOR SELECT TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid)));

CREATE POLICY "Users can upload own receipts" ON storage.objects AS PERMISSIVE FOR INSERT TO public WITH CHECK (((bucket_id = 'receipts'::text) AND ((auth.uid())::text = (storage.foldername(name))[1])));

CREATE POLICY "Users can read own receipts" ON storage.objects AS PERMISSIVE FOR SELECT TO public USING (((bucket_id = 'receipts'::text) AND ((auth.uid())::text = (storage.foldername(name))[1])));

CREATE POLICY "Users can view own items" ON public.items AS PERMISSIVE FOR SELECT TO authenticated USING ((( SELECT auth.uid() AS uid) = user_id));

CREATE POLICY "Users can delete own receipts" ON storage.objects AS PERMISSIVE FOR DELETE TO public USING (((bucket_id = 'receipts'::text) AND ((auth.uid())::text = (storage.foldername(name))[1])));

CREATE POLICY "Users can update own items" ON public.items AS PERMISSIVE FOR UPDATE TO authenticated USING ((( SELECT auth.uid() AS uid) = user_id)) WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));

CREATE POLICY "Users can delete own items" ON public.items AS PERMISSIVE FOR DELETE TO authenticated USING ((( SELECT auth.uid() AS uid) = user_id));

CREATE POLICY notifications_update_own ON public.notifications AS PERMISSIVE FOR UPDATE TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid))) WITH CHECK ((user_id = ( SELECT auth.uid() AS uid)));

CREATE POLICY push_subscriptions_select_own ON public.push_subscriptions AS PERMISSIVE FOR SELECT TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid)));

CREATE POLICY push_subscriptions_insert_own ON public.push_subscriptions AS PERMISSIVE FOR INSERT TO authenticated WITH CHECK ((user_id = ( SELECT auth.uid() AS uid)));

CREATE POLICY push_subscriptions_update_own ON public.push_subscriptions AS PERMISSIVE FOR UPDATE TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid))) WITH CHECK ((user_id = ( SELECT auth.uid() AS uid)));

CREATE POLICY logos_public_select ON storage.objects AS PERMISSIVE FOR SELECT TO public USING ((bucket_id = 'shop-logos'::text));

CREATE POLICY "Enable select for users based on id" ON public.profiles AS PERMISSIVE FOR SELECT TO authenticated USING ((( SELECT auth.uid() AS uid) = id));

CREATE POLICY push_subscriptions_delete_own ON public.push_subscriptions AS PERMISSIVE FOR DELETE TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid)));

CREATE POLICY logos_owner_insert ON storage.objects AS PERMISSIVE FOR INSERT TO authenticated WITH CHECK (((bucket_id = 'shop-logos'::text) AND (EXISTS ( SELECT 1
   FROM shops s
  WHERE (((s.id)::text = (storage.foldername(objects.name))[1]) AND (s.owner_id = ( SELECT auth.uid() AS uid)))))));

CREATE POLICY logos_owner_update ON storage.objects AS PERMISSIVE FOR UPDATE TO authenticated USING (((bucket_id = 'shop-logos'::text) AND (EXISTS ( SELECT 1
   FROM shops s
  WHERE (((s.id)::text = (storage.foldername(objects.name))[1]) AND (s.owner_id = ( SELECT auth.uid() AS uid))))))) WITH CHECK (((bucket_id = 'shop-logos'::text) AND (EXISTS ( SELECT 1
   FROM shops s
  WHERE (((s.id)::text = (storage.foldername(objects.name))[1]) AND (s.owner_id = ( SELECT auth.uid() AS uid)))))));

CREATE POLICY logos_owner_delete ON storage.objects AS PERMISSIVE FOR DELETE TO authenticated USING (((bucket_id = 'shop-logos'::text) AND (EXISTS ( SELECT 1
   FROM shops s
  WHERE (((s.id)::text = (storage.foldername(objects.name))[1]) AND (s.owner_id = ( SELECT auth.uid() AS uid)))))));

CREATE POLICY shop_api_keys_owner_select ON public.shop_api_keys AS PERMISSIVE FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM shops s
  WHERE ((s.id = shop_api_keys.shop_id) AND (s.owner_id = ( SELECT auth.uid() AS uid))))));

CREATE POLICY shop_integrations_owner_all ON public.shop_integrations AS PERMISSIVE FOR ALL TO authenticated USING ((EXISTS ( SELECT 1
   FROM shops s
  WHERE ((s.id = shop_integrations.shop_id) AND (s.owner_id = ( SELECT auth.uid() AS uid)))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM shops s
  WHERE ((s.id = shop_integrations.shop_id) AND (s.owner_id = ( SELECT auth.uid() AS uid))))));

CREATE POLICY ecom_webhook_events_owner_select ON public.ecom_webhook_events AS PERMISSIVE FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM shops s
  WHERE ((s.id = ecom_webhook_events.shop_id) AND (s.owner_id = ( SELECT auth.uid() AS uid))))));

CREATE POLICY shop_owners_read_email_usage ON public.shop_email_daily_usage AS PERMISSIVE FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM shops s
  WHERE ((s.id = shop_email_daily_usage.shop_id) AND (s.owner_id = auth.uid())))));

CREATE POLICY "Users can insert own items" ON public.items AS PERMISSIVE FOR INSERT TO authenticated WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));

CREATE POLICY pos_terminals_select_own ON public.pos_terminals AS PERMISSIVE FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM shops
  WHERE ((shops.id = pos_terminals.shop_id) AND (shops.owner_id = ( SELECT auth.uid() AS uid))))));

CREATE POLICY pos_terminals_insert_own ON public.pos_terminals AS PERMISSIVE FOR INSERT TO authenticated WITH CHECK ((EXISTS ( SELECT 1
   FROM shops
  WHERE ((shops.id = pos_terminals.shop_id) AND (shops.owner_id = ( SELECT auth.uid() AS uid))))));

CREATE POLICY pos_terminals_update_own ON public.pos_terminals AS PERMISSIVE FOR UPDATE TO authenticated USING ((EXISTS ( SELECT 1
   FROM shops
  WHERE ((shops.id = pos_terminals.shop_id) AND (shops.owner_id = ( SELECT auth.uid() AS uid)))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM shops
  WHERE ((shops.id = pos_terminals.shop_id) AND (shops.owner_id = ( SELECT auth.uid() AS uid))))));

CREATE POLICY pos_terminals_delete_own ON public.pos_terminals AS PERMISSIVE FOR DELETE TO authenticated USING ((EXISTS ( SELECT 1
   FROM shops
  WHERE ((shops.id = pos_terminals.shop_id) AND (shops.owner_id = ( SELECT auth.uid() AS uid))))));

CREATE POLICY "Enable insert for users based on id" ON public.profiles AS PERMISSIVE FOR INSERT TO authenticated WITH CHECK ((( SELECT auth.uid() AS uid) = id));

CREATE POLICY "Enable update for users based on id" ON public.profiles AS PERMISSIVE FOR UPDATE TO authenticated USING ((( SELECT auth.uid() AS uid) = id)) WITH CHECK ((( SELECT auth.uid() AS uid) = id));

CREATE POLICY "Users can view own receipt item links" ON public.receipt_item_links AS PERMISSIVE FOR SELECT TO authenticated USING ((( SELECT auth.uid() AS uid) = user_id));

CREATE POLICY "Users can insert own receipt item links" ON public.receipt_item_links AS PERMISSIVE FOR INSERT TO authenticated WITH CHECK (((( SELECT auth.uid() AS uid) = user_id) AND (EXISTS ( SELECT 1
   FROM receipts r
  WHERE ((r.id = receipt_item_links.receipt_id) AND (r.user_id = ( SELECT auth.uid() AS uid))))) AND (EXISTS ( SELECT 1
   FROM items i
  WHERE ((i.id = receipt_item_links.item_id) AND (i.user_id = ( SELECT auth.uid() AS uid)))))));

CREATE POLICY "Users can delete own receipt item links" ON public.receipt_item_links AS PERMISSIVE FOR DELETE TO authenticated USING ((( SELECT auth.uid() AS uid) = user_id));

CREATE POLICY "Users can manage own receipts" ON public.receipts AS PERMISSIVE FOR ALL TO authenticated USING ((( SELECT auth.uid() AS uid) = user_id)) WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));

CREATE POLICY "Shop owners can read own products" ON public.shop_products AS PERMISSIVE FOR SELECT TO authenticated USING ((shop_id IN ( SELECT shops.id
   FROM shops
  WHERE (shops.owner_id = ( SELECT auth.uid() AS uid)))));

CREATE POLICY "Shop owners can insert own products" ON public.shop_products AS PERMISSIVE FOR INSERT TO authenticated WITH CHECK ((shop_id IN ( SELECT shops.id
   FROM shops
  WHERE (shops.owner_id = ( SELECT auth.uid() AS uid)))));

CREATE POLICY "Shop owners can update own products" ON public.shop_products AS PERMISSIVE FOR UPDATE TO authenticated USING ((shop_id IN ( SELECT shops.id
   FROM shops
  WHERE (shops.owner_id = ( SELECT auth.uid() AS uid))))) WITH CHECK ((shop_id IN ( SELECT shops.id
   FROM shops
  WHERE (shops.owner_id = ( SELECT auth.uid() AS uid)))));

CREATE POLICY "Shop owners can delete own products" ON public.shop_products AS PERMISSIVE FOR DELETE TO authenticated USING ((shop_id IN ( SELECT shops.id
   FROM shops
  WHERE (shops.owner_id = ( SELECT auth.uid() AS uid)))));

CREATE POLICY "Owners can view own shops" ON public.shops AS PERMISSIVE FOR SELECT TO authenticated USING ((owner_id = ( SELECT auth.uid() AS uid)));

CREATE POLICY owners_update_their_shop ON public.shops AS PERMISSIVE FOR UPDATE TO authenticated USING ((owner_id = ( SELECT auth.uid() AS uid))) WITH CHECK ((owner_id = ( SELECT auth.uid() AS uid)));

CREATE POLICY business_receipts_select ON public.business_receipts AS PERMISSIVE FOR SELECT TO authenticated USING (((customer_user_id = ( SELECT auth.uid() AS uid)) OR ((customer_user_id IS NULL) AND (((customer_email IS NOT NULL) AND (lower(btrim(customer_email)) = lower(COALESCE((( SELECT auth.jwt() AS jwt) ->> 'email'::text), ''::text)))) OR ((customer_phone IS NOT NULL) AND (customer_phone = ( SELECT current_user_phone() AS current_user_phone))))) OR (EXISTS ( SELECT 1
   FROM shops s
  WHERE ((s.id = business_receipts.shop_id) AND (s.owner_id = ( SELECT auth.uid() AS uid)))))));

CREATE POLICY receipt_items_select ON public.receipt_items AS PERMISSIVE FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM business_receipts br
  WHERE ((br.id = receipt_items.receipt_id) AND ((br.customer_user_id = ( SELECT auth.uid() AS uid)) OR ((br.customer_user_id IS NULL) AND (((br.customer_email IS NOT NULL) AND (lower(btrim(br.customer_email)) = lower(COALESCE((( SELECT auth.jwt() AS jwt) ->> 'email'::text), ''::text)))) OR ((br.customer_phone IS NOT NULL) AND (br.customer_phone = ( SELECT current_user_phone() AS current_user_phone))))) OR (EXISTS ( SELECT 1
           FROM shops s
          WHERE ((s.id = br.shop_id) AND (s.owner_id = ( SELECT auth.uid() AS uid))))))))));

CREATE POLICY receipt_events_select ON public.receipt_events AS PERMISSIVE FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM business_receipts br
  WHERE ((br.id = receipt_events.receipt_id) AND ((br.customer_user_id = ( SELECT auth.uid() AS uid)) OR ((br.customer_user_id IS NULL) AND (((br.customer_email IS NOT NULL) AND (lower(btrim(br.customer_email)) = lower(COALESCE((( SELECT auth.jwt() AS jwt) ->> 'email'::text), ''::text)))) OR ((br.customer_phone IS NOT NULL) AND (br.customer_phone = ( SELECT current_user_phone() AS current_user_phone))))) OR (EXISTS ( SELECT 1
           FROM shops s
          WHERE ((s.id = br.shop_id) AND (s.owner_id = ( SELECT auth.uid() AS uid))))))))));

REVOKE ALL ON TABLE shop_email_daily_usage FROM PUBLIC,anon,authenticated,service_role;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE shop_email_daily_usage TO authenticated;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE shop_email_daily_usage TO service_role;

REVOKE ALL ON TABLE receipt_item_links FROM PUBLIC,anon,authenticated,service_role;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE receipt_item_links TO anon;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE receipt_item_links TO authenticated;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE receipt_item_links TO service_role;

REVOKE ALL ON TABLE shop_leads FROM PUBLIC,anon,authenticated,service_role;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE shop_leads TO anon;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE shop_leads TO authenticated;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE shop_leads TO service_role;

REVOKE ALL ON SEQUENCE receipt_number_seq FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,UPDATE,USAGE ON SEQUENCE receipt_number_seq TO anon;
GRANT SELECT,UPDATE,USAGE ON SEQUENCE receipt_number_seq TO authenticated;
GRANT SELECT,UPDATE,USAGE ON SEQUENCE receipt_number_seq TO service_role;

REVOKE ALL ON TABLE profiles FROM PUBLIC,anon,authenticated,service_role;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE profiles TO anon;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE profiles TO authenticated;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE profiles TO service_role;

REVOKE ALL ON SEQUENCE verify_attempts_id_seq FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,UPDATE,USAGE ON SEQUENCE verify_attempts_id_seq TO anon;
GRANT SELECT,UPDATE,USAGE ON SEQUENCE verify_attempts_id_seq TO authenticated;
GRANT SELECT,UPDATE,USAGE ON SEQUENCE verify_attempts_id_seq TO service_role;

REVOKE ALL ON TABLE receipts FROM PUBLIC,anon,authenticated,service_role;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE receipts TO anon;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE receipts TO authenticated;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE receipts TO service_role;

REVOKE ALL ON TABLE shops FROM PUBLIC,anon,authenticated,service_role;
GRANT DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE shops TO anon;
GRANT DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE shops TO authenticated;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE shops TO service_role;

REVOKE ALL ON SEQUENCE items_id_seq FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,UPDATE,USAGE ON SEQUENCE items_id_seq TO anon;
GRANT SELECT,UPDATE,USAGE ON SEQUENCE items_id_seq TO authenticated;
GRANT SELECT,UPDATE,USAGE ON SEQUENCE items_id_seq TO service_role;

REVOKE ALL ON SEQUENCE delete_account_attempts_id_seq FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,UPDATE,USAGE ON SEQUENCE delete_account_attempts_id_seq TO anon;
GRANT SELECT,UPDATE,USAGE ON SEQUENCE delete_account_attempts_id_seq TO authenticated;
GRANT SELECT,UPDATE,USAGE ON SEQUENCE delete_account_attempts_id_seq TO service_role;

REVOKE ALL ON TABLE items FROM PUBLIC,anon,authenticated,service_role;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE items TO anon;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE items TO authenticated;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE items TO service_role;

REVOKE ALL ON TABLE verify_attempts FROM PUBLIC,anon,authenticated,service_role;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE verify_attempts TO service_role;

REVOKE ALL ON TABLE pos_terminals FROM PUBLIC,anon,authenticated,service_role;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE pos_terminals TO anon;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE pos_terminals TO authenticated;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE pos_terminals TO service_role;

REVOKE ALL ON TABLE delete_account_attempts FROM PUBLIC,anon,authenticated,service_role;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE delete_account_attempts TO service_role;

REVOKE ALL ON TABLE receipt_items FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE receipt_items TO anon;
GRANT SELECT,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE receipt_items TO authenticated;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE receipt_items TO service_role;

REVOKE ALL ON TABLE receipt_events FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE receipt_events TO anon;
GRANT SELECT,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE receipt_events TO authenticated;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE receipt_events TO service_role;

REVOKE ALL ON TABLE shop_products FROM PUBLIC,anon,authenticated,service_role;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE shop_products TO anon;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE shop_products TO authenticated;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE shop_products TO service_role;

REVOKE ALL ON TABLE business_receipts FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE business_receipts TO anon;
GRANT SELECT,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE business_receipts TO authenticated;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE business_receipts TO service_role;

REVOKE ALL ON TABLE telegram_verify_tokens FROM PUBLIC,anon,authenticated,service_role;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE telegram_verify_tokens TO anon;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE telegram_verify_tokens TO authenticated;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE telegram_verify_tokens TO service_role;

REVOKE ALL ON TABLE push_subscriptions FROM PUBLIC,anon,authenticated,service_role;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE push_subscriptions TO authenticated;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE push_subscriptions TO service_role;

REVOKE ALL ON TABLE notifications FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON TABLE notifications TO authenticated;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE notifications TO service_role;

REVOKE ALL ON TABLE shop_integrations FROM PUBLIC,anon,authenticated,service_role;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE shop_integrations TO anon;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE shop_integrations TO authenticated;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE shop_integrations TO service_role;

REVOKE ALL ON TABLE telegram_login_tokens FROM PUBLIC,anon,authenticated,service_role;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE telegram_login_tokens TO service_role;

REVOKE ALL ON TABLE shop_api_keys FROM PUBLIC,anon,authenticated,service_role;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE shop_api_keys TO service_role;

REVOKE ALL ON TABLE ecom_webhook_events FROM PUBLIC,anon,authenticated,service_role;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE ecom_webhook_events TO anon;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE ecom_webhook_events TO authenticated;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE ecom_webhook_events TO service_role;

REVOKE ALL ON SEQUENCE api_rate_limit_events_id_seq FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,UPDATE,USAGE ON SEQUENCE api_rate_limit_events_id_seq TO anon;
GRANT SELECT,UPDATE,USAGE ON SEQUENCE api_rate_limit_events_id_seq TO authenticated;
GRANT SELECT,UPDATE,USAGE ON SEQUENCE api_rate_limit_events_id_seq TO service_role;

REVOKE ALL ON TABLE api_rate_limit_events FROM PUBLIC,anon,authenticated,service_role;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE api_rate_limit_events TO anon;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE api_rate_limit_events TO authenticated;
GRANT INSERT,SELECT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN ON TABLE api_rate_limit_events TO service_role;

GRANT SELECT (id,logo_path,address,currency,created_at,shop_name,public_key,owner_id,country,tax_id) ON shops TO anon;

GRANT SELECT (id,owner_id,shop_name,tax_id,address,created_at,public_key,logo_path,country,currency,contact_email,contact_phone,onboarding_state,default_vat_rate,plan,daily_email_limit,warranty_terms) ON shops TO authenticated;

GRANT UPDATE (contact_email,warranty_terms,logo_path,address,contact_phone,country,tax_id,default_vat_rate,currency,shop_name,onboarding_state) ON shops TO authenticated;

GRANT UPDATE (read_at,dismissed_at) ON notifications TO authenticated;

GRANT SELECT (id,shop_id,name,key_prefix,scopes,last_used_at,revoked_at,created_at) ON shop_api_keys TO authenticated;

INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types) VALUES ('receipts','receipts','f','10485760','{image/jpeg,image/png,image/gif,image/webp,application/pdf}');

INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types) VALUES ('shop-logos','shop-logos','t','2097152','{image/png,image/jpeg}');

INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types) VALUES ('lead-pricelists','lead-pricelists','f','10485760','{image/jpeg,image/png,image/webp,application/pdf,text/csv,text/plain,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet}');

ALTER PUBLICATION supabase_realtime ADD TABLE public.business_receipts;

ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications;

SELECT cron.schedule('valuon-daily-warranty-notifications', '0 8 * * *', 'SELECT public.generate_warranty_notifications();');

SELECT cron.schedule('valuon-weekly-notifications-cleanup', '0 3 * * 0', 'SELECT public.cleanup_old_notifications();');

SELECT cron.schedule('valuon-weekly-digest-notifications', '0 9 * * 1', 'SELECT public.generate_weekly_digest_notifications();');

SELECT cron.schedule('valuon-nightly-service-cleanup', '30 3 * * *', 'SELECT public.cleanup_service_tables();');
