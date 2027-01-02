-- ============================================================================
-- F05: Privacy of Refund & Void Internal Reasons
--
-- Product rule:
--   All free-text refund/void reasons (business_receipts.status_reason and
--   receipt_events.reason) are internal business notes visible ONLY to
--   authorised shop staff (owner / manager / cashier per existing RBAC).
--   Buyers and unauthenticated guests MUST NOT receive internal reasons
--   through any server channel (direct table SELECT, RPC, verify, notifications).
--
--   Existing database rows in business_receipts.status_reason and
--   receipt_events.reason are preserved untouched.
-- ============================================================================

-- 1. Column-level SELECT lockdown on business_receipts (exclude status_reason)
--    and receipt_events (exclude reason) for anon and authenticated roles.
--    service_role and postgres retain full column access.
REVOKE SELECT ON public.business_receipts FROM anon, authenticated;
GRANT SELECT (
  id,
  shop_id,
  customer_email,
  net_total,
  vat_amount,
  gross_total,
  purchase_date,
  payment_method,
  status,
  fiscal_hash,
  created_at,
  shop_name,
  tax_id,
  address,
  receipt_number,
  logo_path,
  country,
  pos_terminal_id,
  pos_serial,
  currency,
  lifecycle_status,
  status_changed_at,
  refunded_amount,
  customer_phone,
  customer_user_id,
  sig_version,
  idempotency_key,
  claim_token,
  claim_expires_at,
  claimed_at,
  short_code,
  external_order_id,
  delivery_channel,
  refund_pass_verified,
  warranty_terms,
  location_id,
  location_name,
  location_receipt_code,
  issued_by_user_id,
  issued_by_name,
  issued_by_role,
  location_phone,
  location_email,
  seller_snapshot
) ON public.business_receipts TO authenticated;

REVOKE SELECT ON public.receipt_events FROM anon, authenticated;
GRANT SELECT (
  id,
  receipt_id,
  event_type,
  actor_id,
  amount_delta,
  items_snapshot,
  created_at,
  pass_verified,
  actor_name,
  actor_role
) ON public.receipt_events TO authenticated;


-- 2. Staff-only RPC for reading internal refund/void reasons strictly within
--    existing Owner / Manager / Cashier shop & location permissions.
CREATE OR REPLACE FUNCTION public.get_shop_receipt_internal_reasons(
  p_shop_id uuid,
  p_receipt_ids uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_receipt_reasons jsonb := '{}'::jsonb;
  v_event_reasons jsonb := '{}'::jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED' USING ERRCODE = '42501';
  END IF;

  IF NOT public.user_can_access_shop(p_shop_id, v_uid, ARRAY['owner', 'manager', 'cashier']) THEN
    RAISE EXCEPTION 'SHOP_NOT_FOUND_OR_FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  IF p_receipt_ids IS NULL OR coalesce(array_length(p_receipt_ids, 1), 0) = 0 THEN
    RETURN jsonb_build_object(
      'receipt_reasons', '{}'::jsonb,
      'event_reasons', '{}'::jsonb
    );
  END IF;

  WITH allowed_receipts AS (
    SELECT br.id, br.status_reason
    FROM public.business_receipts br
    WHERE br.shop_id = p_shop_id
      AND br.id = ANY(p_receipt_ids)
      AND (
        public.is_shop_owner(p_shop_id, v_uid)
        OR public.user_can_access_location(p_shop_id, br.location_id, v_uid, ARRAY['manager', 'cashier'])
      )
  )
  SELECT
    COALESCE(
      (
        SELECT jsonb_object_agg(ar.id::text, ar.status_reason)
        FROM allowed_receipts ar
        WHERE ar.status_reason IS NOT NULL AND btrim(ar.status_reason) <> ''
      ),
      '{}'::jsonb
    ),
    COALESCE(
      (
        SELECT jsonb_object_agg(re.id::text, re.reason)
        FROM public.receipt_events re
        JOIN allowed_receipts ar ON ar.id = re.receipt_id
        WHERE re.reason IS NOT NULL AND btrim(re.reason) <> ''
      ),
      '{}'::jsonb
    )
  INTO v_receipt_reasons, v_event_reasons;

  RETURN jsonb_build_object(
    'receipt_reasons', v_receipt_reasons,
    'event_reasons', v_event_reasons
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_shop_receipt_internal_reasons(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_shop_receipt_internal_reasons(uuid, uuid[]) TO authenticated, service_role;


-- 3. Buyer receipt pagination RPC: explicitly project non-internal columns
--    (no business_receipts.status_reason, no receipt_events.reason).
CREATE OR REPLACE FUNCTION public.buyer_receipt_page(
  p_search text,
  p_sort text,
  p_tz text,
  p_cursor jsonb
)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
WITH tz AS (
    SELECT coalesce(
        (SELECT name FROM pg_catalog.pg_timezone_names WHERE name = p_tz LIMIT 1),
        'UTC'
    ) AS name
), base AS (
    SELECT r.id, r.created_at, r.currency, r.purchase_date AS purchased,
        CASE WHEN r.lifecycle_status IN ('voided','refunded') OR r.gross_total <= 0 THEN NULL
             WHEN r.lifecycle_status='partially_refunded' THEN nullif(greatest(0,round(r.gross_total-coalesce(r.refunded_amount,0),2)),0)
             ELSE r.gross_total END AS amount,
        (coalesce(p_search,'')='' OR strpos(lower(r.shop_name),lower(p_search))>0 OR
         strpos('#rcp-'||r.receipt_number::text,lower(p_search))>0 OR strpos(lower(r.pos_serial),lower(p_search))>0 OR
         EXISTS (SELECT FROM public.receipt_items i WHERE i.receipt_id=r.id AND strpos(lower(i.item_name),lower(p_search))>0)
        ) AS matches
    FROM public.business_receipts r
    WHERE (SELECT auth.uid()) IS NOT NULL AND (
        r.customer_user_id=(SELECT auth.uid()) OR
        (r.customer_user_id IS NULL AND (
            lower(trim(r.customer_email))=nullif(lower(trim((SELECT auth.jwt())->>'email')),'') OR
            r.customer_phone=(SELECT public.current_user_phone())
        ))
    )
), filtered AS (
    SELECT id, currency, amount,
        CASE (coalesce(purchased,created_at) AT TIME ZONE (SELECT name FROM tz))::date
            WHEN (now() AT TIME ZONE (SELECT name FROM tz))::date THEN 'today'
            WHEN (now() AT TIME ZONE (SELECT name FROM tz))::date - 1 THEN 'yesterday'
            ELSE coalesce(to_char(coalesce(purchased,created_at) AT TIME ZONE (SELECT name FROM tz),'YYYY-MM'),'nodate')
        END AS month,
        CASE WHEN p_sort IN ('price_asc','price_desc') AND coalesce(amount,0)<=0 THEN 1 ELSE 0 END AS missing,
        CASE
            WHEN amount>0 AND p_sort='price_asc' THEN public.receipt_comparable_eur(amount, currency)
            WHEN amount>0 AND p_sort='price_desc' THEN -public.receipt_comparable_eur(amount, currency)
            ELSE 0
        END AS price,
        coalesce(extract(epoch from coalesce(purchased,created_at)),0) * CASE WHEN p_sort='oldest' THEN 1 ELSE -1 END AS stamp
    FROM base WHERE matches
), page AS (
    SELECT id,missing,price,stamp FROM filtered
    WHERE p_cursor IS NULL OR (missing,price,stamp,id) >
        ((p_cursor->>'missing')::int,(p_cursor->>'price')::numeric,(p_cursor->>'stamp')::numeric,(p_cursor->>'id')::uuid)
    ORDER BY missing,price,stamp,id LIMIT 21
), months AS (
    SELECT month,currency,count(*) AS n,count(*) FILTER(WHERE amount>0) AS paid,
           coalesce(sum(amount) FILTER(WHERE amount>0),0) AS amount
    FROM filtered GROUP BY month,currency
), details AS (
    SELECT p.*,
        jsonb_build_object(
            'id', r.id,
            'shop_id', r.shop_id,
            'customer_email', r.customer_email,
            'customer_phone', r.customer_phone,
            'customer_user_id', r.customer_user_id,
            'net_total', r.net_total,
            'vat_amount', r.vat_amount,
            'gross_total', r.gross_total,
            'purchase_date', r.purchase_date,
            'payment_method', r.payment_method,
            'status', r.status,
            'fiscal_hash', r.fiscal_hash,
            'created_at', r.created_at,
            'shop_name', r.shop_name,
            'tax_id', r.tax_id,
            'address', r.address,
            'receipt_number', r.receipt_number,
            'logo_path', r.logo_path,
            'country', r.country,
            'pos_terminal_id', r.pos_terminal_id,
            'pos_serial', r.pos_serial,
            'currency', r.currency,
            'lifecycle_status', r.lifecycle_status,
            'status_changed_at', r.status_changed_at,
            'refunded_amount', r.refunded_amount,
            'sig_version', r.sig_version,
            'short_code', r.short_code,
            'claimed_at', r.claimed_at,
            'delivery_channel', r.delivery_channel,
            'refund_pass_verified', r.refund_pass_verified,
            'warranty_terms', r.warranty_terms,
            'location_id', r.location_id,
            'location_name', r.location_name,
            'location_receipt_code', r.location_receipt_code,
            'location_phone', r.location_phone,
            'location_email', r.location_email,
            'seller_snapshot', r.seller_snapshot,
            'receipt_items', coalesce((SELECT jsonb_agg(i ORDER BY i.sort_order,i.id)
                FROM public.receipt_items i WHERE i.receipt_id=r.id),'[]'::jsonb),
            'receipt_events', coalesce((SELECT jsonb_agg(jsonb_build_object(
                'id', e.id,
                'event_type', e.event_type,
                'amount_delta', coalesce(e.amount_delta, 0),
                'pass_verified', coalesce(e.pass_verified, false),
                'created_at', e.created_at
            ) ORDER BY e.created_at ASC, e.id ASC)
                FROM public.receipt_events e
                WHERE e.receipt_id=r.id
                  AND e.event_type IN ('partially_refunded','refunded','voided')),'[]'::jsonb)
        ) AS receipt
    FROM (SELECT * FROM page ORDER BY missing,price,stamp,id LIMIT 20) p JOIN public.business_receipts r ON r.id=p.id
)
SELECT jsonb_build_object(
    'total',(SELECT count(*) FROM base),
    'matched',(SELECT count(*) FROM filtered),
    'months',coalesce((SELECT jsonb_agg(m) FROM months m),'[]'::jsonb),
    'more',(SELECT count(*)>20 FROM page),
    'rows',coalesce((SELECT jsonb_agg(to_jsonb(p) || jsonb_build_object('stamp',p.stamp::text)
        ORDER BY missing,price,stamp,id) FROM details p),'[]'::jsonb))
$function$;

REVOKE ALL ON FUNCTION public.buyer_receipt_page(text, text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.buyer_receipt_page(text, text, text, jsonb) TO authenticated, service_role;


-- 4. Public verify RPC: never return internal status_reason (keep key as NULL
--    for backward compatibility with older verify-receipt deployments).
CREATE OR REPLACE FUNCTION public.verify_get_receipt(
  p_fiscal_hash text DEFAULT NULL::text,
  p_short_code text DEFAULT NULL::text
)
RETURNS TABLE(found boolean, receipt jsonb, shop jsonb)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_receipt public.business_receipts%rowtype;
  v_shop_name text;
  v_shop_tax_id text;
  v_shop_public_key text;
  v_shop_logo_path text;
  v_shop_warranty_terms text;
  v_items jsonb;
  v_refund_events jsonb;
BEGIN
  IF nullif(btrim(coalesce(p_fiscal_hash, '')), '') IS NOT NULL THEN
    SELECT * INTO v_receipt FROM public.business_receipts WHERE fiscal_hash = p_fiscal_hash LIMIT 1;
  ELSIF nullif(btrim(coalesce(p_short_code, '')), '') IS NOT NULL THEN
    SELECT * INTO v_receipt FROM public.business_receipts WHERE short_code = p_short_code LIMIT 1;
  END IF;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::jsonb, NULL::jsonb;
    RETURN;
  END IF;

  SELECT shop_name, tax_id, public_key, logo_path, warranty_terms
  INTO v_shop_name, v_shop_tax_id, v_shop_public_key, v_shop_logo_path, v_shop_warranty_terms
  FROM public.shops WHERE id = v_receipt.shop_id;

  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'item_name', ri.item_name, 'item_kind', coalesce(ri.item_kind, 'product'),
      'serial_number', ri.serial_number, 'qty', ri.qty, 'unit_price', ri.unit_price,
      'discount_rate', coalesce(ri.discount_rate, 0), 'vat_rate', ri.vat_rate,
      'warranty_months', ri.warranty_months, 'warranty_days', coalesce(ri.warranty_days, 0),
      'net_total', ri.net_total, 'vat_amount', ri.vat_amount, 'gross_total', ri.gross_total,
      'refunded_qty', coalesce(ri.refunded_qty, 0)
    ) ORDER BY ri.sort_order
  ), '[]'::jsonb)
  INTO v_items FROM public.receipt_items ri WHERE ri.receipt_id = v_receipt.id;

  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'event_type', re.event_type, 'amount_delta', coalesce(re.amount_delta, 0),
      'pass_verified', coalesce(re.pass_verified, false), 'created_at', re.created_at
    ) ORDER BY re.created_at ASC, re.id ASC
  ), '[]'::jsonb)
  INTO v_refund_events FROM public.receipt_events re
  WHERE re.receipt_id = v_receipt.id AND re.event_type IN ('partially_refunded', 'refunded', 'voided');

  RETURN QUERY SELECT
    true,
    jsonb_build_object(
      'id', v_receipt.id,
      'sig_version', coalesce(v_receipt.sig_version, 1),
      'receipt_number', v_receipt.receipt_number,
      'shop_name', v_receipt.shop_name,
      'location_name', v_receipt.location_name,
      'location_phone', v_receipt.location_phone,
      'location_email', v_receipt.location_email,
      'location_receipt_code', v_receipt.location_receipt_code,
      'issued_by_name', v_receipt.issued_by_name,
      'seller_snapshot', v_receipt.seller_snapshot,
      'tax_id', CASE WHEN coalesce(v_receipt.sig_version, 1) >= 4 THEN v_receipt.tax_id ELSE coalesce(v_receipt.tax_id, v_shop_tax_id) END,
      'address', v_receipt.address,
      'country', v_receipt.country,
      'purchase_date', v_receipt.purchase_date,
      'payment_method', v_receipt.payment_method,
      'pos_serial', v_receipt.pos_serial,
      'status', v_receipt.status,
      'lifecycle_status', coalesce(v_receipt.lifecycle_status, 'active'),
      'status_changed_at', v_receipt.status_changed_at,
      'status_reason', NULL,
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
END;
$function$;

REVOKE ALL ON FUNCTION public.verify_get_receipt(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_get_receipt(text, text) TO service_role;


-- 5. Staff receipt search RPC: switch to SECURITY DEFINER with strict staff/location
--    RBAC so authorised staff can still search by internal status_reason while
--    buyers/non-staff receive zero rows and cannot probe internal reasons.
CREATE OR REPLACE FUNCTION public.search_shop_receipt_ids(
  p_shop_id uuid,
  p_status_filter text DEFAULT 'all'::text,
  p_search text DEFAULT NULL::text,
  p_date_from timestamp with time zone DEFAULT NULL::timestamp with time zone,
  p_date_to timestamp with time zone DEFAULT NULL::timestamp with time zone,
  p_payment_method text DEFAULT NULL::text,
  p_pos_terminal_id uuid DEFAULT NULL::uuid,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0,
  p_location_id uuid DEFAULT NULL::uuid,
  p_issued_by uuid DEFAULT NULL::uuid
)
RETURNS TABLE(receipt_id uuid, total_count bigint)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_is_owner boolean := false;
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
  IF v_uid IS NULL OR NOT public.user_can_access_shop(p_shop_id, v_uid, ARRAY['owner', 'manager', 'cashier']) THEN
    RETURN;
  END IF;
  v_is_owner := public.is_shop_owner(p_shop_id, v_uid);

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
        v_is_owner
        OR public.user_can_access_location(p_shop_id, br.location_id, v_uid, ARRAY['manager', 'cashier'])
      )
      AND (p_location_id IS NULL OR br.location_id = p_location_id)
      AND (p_issued_by IS NULL OR br.issued_by_user_id = p_issued_by)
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
        OR br.location_receipt_code ILIKE v_pattern ESCAPE '\'
        OR br.location_name ILIKE v_pattern ESCAPE '\'
        OR br.issued_by_name ILIKE v_pattern ESCAPE '\'
        OR (v_rcp_num IS NOT NULL AND br.receipt_number = v_rcp_num)
        OR EXISTS (
          SELECT 1
          FROM public.receipt_items ri
          WHERE ri.receipt_id = br.id
            AND (
              ri.item_name ILIKE v_pattern ESCAPE '\'
              OR ri.serial_number ILIKE v_pattern ESCAPE '\'
            )
        )
      )
  )
  SELECT m.id AS receipt_id, COUNT(*) OVER() AS total_count
  FROM matched m
  ORDER BY m.created_at DESC, m.id DESC
  LIMIT v_limit
  OFFSET v_offset;
END;
$function$;

REVOKE ALL ON FUNCTION public.search_shop_receipt_ids(uuid, text, text, timestamptz, timestamptz, text, uuid, integer, integer, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_shop_receipt_ids(uuid, text, text, timestamptz, timestamptz, text, uuid, integer, integer, uuid, uuid) TO authenticated, service_role;


-- 6. Buyer notification triggers: do NOT write internal reason into buyer notifications.
CREATE OR REPLACE FUNCTION public.trg_notify_receipt_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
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
$function$;

CREATE OR REPLACE FUNCTION public.trg_notify_business_receipt_bound()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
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
$function$;


-- 7. One-time irreversible scrubbing of internal 'reason' key from historical
--    buyer refund/void notifications in public.notifications.
--    Preserves all other notification payload fields and leaves
--    business_receipts.status_reason and receipt_events.reason untouched.
--    NOTE: Removing 'reason' from historical notifications.payload is irreversible
--    (rollback cannot restore previously removed notification payload keys).
UPDATE public.notifications
   SET payload = payload - 'reason'
 WHERE type IN ('receipt_voided', 'receipt_refunded', 'receipt_partially_refunded')
   AND payload ? 'reason';
