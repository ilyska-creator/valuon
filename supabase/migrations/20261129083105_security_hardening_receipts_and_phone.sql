-- Security hardening:
-- 1. Receipt signature v2 support (sig_version, allocate_receipt_number, updated issue_business_receipt & verify_get_receipt)
-- 2. Strict verified-only phone policy (INSERT+UPDATE trigger, cleanup unverified phones, partial unique index, verified-only find_profile_by_contact)

-- ============================================================================
-- 1. Receipt signature v2 support
-- ============================================================================

ALTER TABLE public.business_receipts
    ADD COLUMN IF NOT EXISTS sig_version smallint NOT NULL DEFAULT 1
        CHECK (sig_version IN (1, 2));

CREATE OR REPLACE FUNCTION public.allocate_receipt_number()
RETURNS bigint
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
    SELECT nextval('public.receipt_number_seq'::regclass);
$$;

REVOKE ALL ON FUNCTION public.allocate_receipt_number() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.allocate_receipt_number() TO service_role;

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
    p_sig_version smallint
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
    receipt_number, sig_version,
    shop_id, customer_email, net_total, vat_amount, gross_total,
    purchase_date, payment_method, status, fiscal_hash,
    shop_name, tax_id, address, logo_path, country, currency,
    pos_terminal_id, pos_serial
  ) values (
    coalesce(p_receipt_number, nextval('public.receipt_number_seq'::regclass)),
    coalesce(p_sig_version, 1),
    p_shop_id, p_customer_email, p_net_total, p_vat_amount, p_gross_total,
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
    text, text, text, text, text, text, text, text, text, uuid, text, jsonb,
    bigint, smallint
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.issue_business_receipt(
    uuid, text, numeric, numeric, numeric, timestamp with time zone,
    text, text, text, text, text, text, text, text, text, uuid, text, jsonb,
    bigint, smallint
) TO service_role;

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
            'net_total', ri.net_total,
            'vat_amount', ri.vat_amount,
            'gross_total', ri.gross_total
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
            'purchase_date', v_receipt.purchase_date,
            'payment_method', v_receipt.payment_method,
            'pos_serial', v_receipt.pos_serial,
            'status', v_receipt.status,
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
$function$;

REVOKE ALL ON FUNCTION public.verify_get_receipt(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_get_receipt(text) TO service_role;

-- ============================================================================
-- 2. Strict verified-only phone policy
-- ============================================================================

CREATE OR REPLACE FUNCTION public.guard_profile_phone_verified()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
            RETURN NEW;
        END IF;

        -- UPDATE
        NEW.phone_verified := OLD.phone_verified;
        NEW.telegram_chat_id := OLD.telegram_chat_id;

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
$$;

CREATE OR REPLACE TRIGGER trg_guard_profile_phone_verified
    BEFORE INSERT OR UPDATE ON public.profiles
    FOR EACH ROW
    EXECUTE FUNCTION public.guard_profile_phone_verified();

REVOKE ALL ON FUNCTION public.guard_profile_phone_verified() FROM PUBLIC, anon, authenticated;

-- Clear any legacy unverified phone numbers so they cannot squat/block real owners
UPDATE public.profiles
SET phone = NULL
WHERE phone IS NOT NULL
  AND phone_verified = false;

-- Enforce uniqueness for verified phone numbers at the database level
CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_phone_unique
    ON public.profiles USING btree (phone)
    WHERE ((phone IS NOT NULL) AND (btrim(phone) <> ''::text) AND (phone_verified = true));

-- Only match profiles by verified phone (never unverified phone or user_metadata)
CREATE OR REPLACE FUNCTION public.find_profile_by_contact(
    p_email text DEFAULT NULL::text,
    p_phone text DEFAULT NULL::text
)
RETURNS TABLE(id uuid, email text, phone text)
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $function$
    SELECT
        u.id,
        COALESCE(NULLIF(trim(p.email), ''), u.email) AS email,
        CASE
            WHEN p.phone_verified = true THEN NULLIF(trim(p.phone), '')
            ELSE NULL
        END AS phone
    FROM auth.users u
    LEFT JOIN public.profiles p ON p.id = u.id
    WHERE
        (p_phone IS NOT NULL AND trim(p_phone) <> '' AND p.phone = trim(p_phone) AND p.phone_verified = true)
        OR
        (p_email IS NOT NULL AND trim(p_email) <> '' AND (
            lower(u.email) = lower(trim(p_email))
            OR lower(p.email) = lower(trim(p_email))
        ))
    LIMIT 1;
$function$;

REVOKE ALL ON FUNCTION public.find_profile_by_contact(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_profile_by_contact(text, text) TO service_role;
