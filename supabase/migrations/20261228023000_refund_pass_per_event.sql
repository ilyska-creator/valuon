-- Track Valuon Pass verification accurately per refund/void event:
-- 1. Keep receipt_events strictly append-only (no historical row mutation).
-- 2. Switch business_receipts.refund_pass_verified from sticky OR to strict ALL (AND)
--    across lifecycle events in both change_receipt_lifecycle and api_change_receipt_lifecycle,
--    so legacy clients never show "Buyer verified" when any refund was unverified.
-- 3. Expose per-event refund_events in verify_get_receipt (public-safe fields only) and
--    receipt_events in buyer_receipt_page (20 rows per page, using idx_receipt_events_receipt_created).

create or replace function public.change_receipt_lifecycle(
    p_receipt_id uuid,
    p_action text,
    p_reason text,
    p_items jsonb default null,
    p_pass_binding uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := auth.uid();
  v_reason text := btrim(coalesce(p_reason, ''));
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
  v_pass_verified boolean := false;
  v_all_pass_verified boolean := false;
begin
  if v_uid is null then
    raise exception 'UNAUTHENTICATED';
  end if;

  if p_action not in ('void', 'refund') then
    raise exception 'INVALID_ACTION: expected void or refund';
  end if;

  if length(v_reason) < 1 or length(v_reason) > 300 then
    raise exception 'INVALID_REASON: reason must be between 1 and 300 characters';
  end if;

  select br.*
  into v_receipt
  from public.business_receipts br
  join public.shops s on s.id = br.shop_id
  where br.id = p_receipt_id
    and s.owner_id = v_uid
  for update of br;

  if not found then
    raise exception 'RECEIPT_NOT_FOUND_OR_FORBIDDEN';
  end if;

  if v_receipt.lifecycle_status in ('voided', 'refunded') then
    raise exception 'RECEIPT_ALREADY_CLOSED';
  end if;

  if p_pass_binding is not null then
    update public.refund_pass_verifications
       set consumed_at = clock_timestamp()
     where binding = p_pass_binding
       and receipt_id = p_receipt_id
       and shop_id = v_receipt.shop_id
       and actor_id = v_uid
       and consumed_at is null
       and expires_at > clock_timestamp();
    if not found then
      raise exception 'BUYER_PASS_INVALID_OR_EXPIRED';
    end if;
    v_pass_verified := true;
  end if;

  -- === BRANCH 1: VOID (only active and <= 24 hours) ===
  if p_action = 'void' then
    if v_receipt.lifecycle_status <> 'active' then
      raise exception 'VOID_NOT_ALLOWED_AFTER_PARTIAL_REFUND';
    end if;

    if v_now > v_receipt.created_at + interval '24 hours' then
      raise exception 'VOID_WINDOW_EXPIRED';
    end if;

    update public.business_receipts
    set lifecycle_status = 'voided',
        status_changed_at = v_now,
        status_reason = v_reason,
        refunded_amount = 0,
        refund_pass_verified = v_pass_verified
    where id = p_receipt_id;

    insert into public.receipt_events (
      receipt_id, event_type, actor_id, reason, amount_delta, items_snapshot, pass_verified, created_at
    ) values (
      p_receipt_id, 'voided', v_uid, v_reason, 0, null, v_pass_verified, v_now
    );

    return jsonb_build_object(
      'receipt_id', p_receipt_id,
      'lifecycle_status', 'voided',
      'refunded_amount', 0,
      'status_changed_at', v_now,
      'buyer_pass_verified', v_pass_verified
    );
  end if;

  -- === BRANCH 2: FULL OR PARTIAL REFUND ===
  select count(*) into v_total_items_count
  from public.receipt_items
  where receipt_id = p_receipt_id;

  if p_items is null then
    for v_item in
      select *
      from public.receipt_items
      where receipt_id = p_receipt_id
      order by sort_order, id
      for update
    loop
      v_already := coalesce(v_item.refunded_qty, 0);
      v_remaining := v_item.qty - v_already;
      if v_remaining <= 0 then
        continue;
      end if;

      v_line_delta := greatest(0, v_item.gross_total - round(v_item.gross_total * v_already / v_item.qty, 2));
      v_delta_total := v_delta_total + v_line_delta;

      update public.receipt_items
      set refunded_qty = v_item.qty
      where id = v_item.id;

      v_snapshot := v_snapshot || jsonb_build_array(jsonb_build_object(
        'item_id', v_item.id,
        'item_name', v_item.item_name,
        'qty', v_remaining,
        'amount_delta', v_line_delta
      ));
    end loop;

    v_new_status := 'refunded';
    v_new_refunded_amount := v_receipt.gross_total;
    if v_total_items_count = 0 then
      v_delta_total := greatest(0, v_receipt.gross_total - coalesce(v_receipt.refunded_amount, 0));
    end if;
  else
    if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
      raise exception 'INVALID_ITEMS: at least one item must be selected for refund';
    end if;

    for v_req in
      select
        (elem->>'item_id')::uuid as item_id,
        sum((elem->>'qty')::integer) as req_qty,
        min((elem->>'qty')::integer) as min_qty
      from jsonb_array_elements(p_items) as elem
      group by (elem->>'item_id')::uuid
    loop
      if v_req.item_id is null or v_req.min_qty is null or v_req.min_qty <= 0 then
        raise exception 'INVALID_REFUND_QTY';
      end if;

      select *
      into v_item
      from public.receipt_items
      where id = v_req.item_id
        and receipt_id = p_receipt_id
      for update;

      if not found then
        raise exception 'RECEIPT_ITEM_NOT_FOUND';
      end if;

      v_already := coalesce(v_item.refunded_qty, 0);
      v_remaining := v_item.qty - v_already;

      if v_req.req_qty > v_remaining then
        raise exception 'INVALID_REFUND_QTY: exceeds remaining quantity';
      end if;

      v_line_delta := greatest(
        0,
        round(v_item.gross_total * (v_already + v_req.req_qty) / v_item.qty, 2)
          - round(v_item.gross_total * v_already / v_item.qty, 2)
      );

      v_delta_total := v_delta_total + v_line_delta;

      update public.receipt_items
      set refunded_qty = v_already + v_req.req_qty
      where id = v_item.id;

      v_snapshot := v_snapshot || jsonb_build_array(jsonb_build_object(
        'item_id', v_item.id,
        'item_name', v_item.item_name,
        'qty', v_req.req_qty,
        'amount_delta', v_line_delta
      ));
    end loop;

    select count(*) into v_still_active_count
    from public.receipt_items
    where receipt_id = p_receipt_id
      and coalesce(refunded_qty, 0) < qty;

    if v_still_active_count = 0 then
      v_new_status := 'refunded';
      v_new_refunded_amount := v_receipt.gross_total;
    else
      v_new_status := 'partially_refunded';
      v_new_refunded_amount := least(
        v_receipt.gross_total,
        coalesce(v_receipt.refunded_amount, 0) + v_delta_total
      );
    end if;
  end if;

  v_all_pass_verified := v_pass_verified
    and not exists (
      select 1
        from public.receipt_events e
       where e.receipt_id = p_receipt_id
         and e.event_type in ('partially_refunded', 'refunded', 'voided')
         and coalesce(e.pass_verified, false) = false
    );

  update public.business_receipts
  set lifecycle_status = v_new_status,
      status_changed_at = v_now,
      status_reason = v_reason,
      refunded_amount = v_new_refunded_amount,
      refund_pass_verified = v_all_pass_verified
  where id = p_receipt_id;

  insert into public.receipt_events (
    receipt_id, event_type, actor_id, reason, amount_delta, items_snapshot, pass_verified, created_at
  ) values (
    p_receipt_id, v_new_status, v_uid, v_reason, v_delta_total, v_snapshot, v_pass_verified, v_now
  );

  return jsonb_build_object(
    'receipt_id', p_receipt_id,
    'lifecycle_status', v_new_status,
    'refunded_amount', v_new_refunded_amount,
    'amount_delta', v_delta_total,
    'status_changed_at', v_now,
    'buyer_pass_verified', v_pass_verified
  );
end;
$function$;

create or replace function public.api_change_receipt_lifecycle(
  p_shop_id uuid,
  p_actor_id uuid,
  p_receipt_id uuid,
  p_action text,
  p_reason text,
  p_items jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_reason text := btrim(coalesce(p_reason, ''));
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
begin
  if p_action not in ('void', 'refund') then
    raise exception 'INVALID_ACTION: expected void or refund';
  end if;

  if length(v_reason) < 1 or length(v_reason) > 300 then
    raise exception 'INVALID_REASON: reason must be between 1 and 300 characters';
  end if;

  select br.*
  into v_receipt
  from public.business_receipts br
  where br.id = p_receipt_id
    and br.shop_id = p_shop_id
  for update of br;

  if not found then
    raise exception 'RECEIPT_NOT_FOUND_OR_FORBIDDEN';
  end if;

  if v_receipt.lifecycle_status in ('voided', 'refunded') then
    raise exception 'RECEIPT_ALREADY_CLOSED';
  end if;

  if p_action = 'void' then
    if v_receipt.lifecycle_status <> 'active' then
      raise exception 'VOID_NOT_ALLOWED_AFTER_PARTIAL_REFUND';
    end if;

    if v_now > v_receipt.created_at + interval '24 hours' then
      raise exception 'VOID_WINDOW_EXPIRED';
    end if;

    update public.business_receipts
    set lifecycle_status = 'voided',
        status_changed_at = v_now,
        status_reason = v_reason,
        refunded_amount = 0,
        refund_pass_verified = false
    where id = p_receipt_id;

    insert into public.receipt_events (
      receipt_id, event_type, actor_id, reason, amount_delta, items_snapshot, pass_verified, created_at
    ) values (
      p_receipt_id, 'voided', p_actor_id, v_reason, 0, null, false, v_now
    );

    return jsonb_build_object(
      'receipt_id', p_receipt_id,
      'lifecycle_status', 'voided',
      'refunded_amount', 0,
      'status_changed_at', v_now
    );
  end if;

  select count(*) into v_total_items_count
  from public.receipt_items
  where receipt_id = p_receipt_id;

  if p_items is null then
    for v_item in
      select *
      from public.receipt_items
      where receipt_id = p_receipt_id
      order by sort_order, id
      for update
    loop
      v_already := coalesce(v_item.refunded_qty, 0);
      v_remaining := v_item.qty - v_already;
      if v_remaining <= 0 then
        continue;
      end if;

      v_line_delta := greatest(0, v_item.gross_total - round(v_item.gross_total * v_already / v_item.qty, 2));
      v_delta_total := v_delta_total + v_line_delta;

      update public.receipt_items
      set refunded_qty = v_item.qty
      where id = v_item.id;

      v_snapshot := v_snapshot || jsonb_build_array(jsonb_build_object(
        'item_id', v_item.id,
        'item_name', v_item.item_name,
        'qty', v_remaining,
        'amount_delta', v_line_delta
      ));
    end loop;

    v_new_status := 'refunded';
    v_new_refunded_amount := v_receipt.gross_total;
    if v_total_items_count = 0 then
      v_delta_total := greatest(0, v_receipt.gross_total - coalesce(v_receipt.refunded_amount, 0));
    end if;
  else
    if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
      raise exception 'INVALID_ITEMS: at least one item must be selected for refund';
    end if;

    for v_req in
      select
        (elem->>'item_id')::uuid as item_id,
        sum((elem->>'qty')::integer) as req_qty,
        min((elem->>'qty')::integer) as min_qty
      from jsonb_array_elements(p_items) as elem
      group by (elem->>'item_id')::uuid
    loop
      if v_req.item_id is null or v_req.min_qty is null or v_req.min_qty <= 0 then
        raise exception 'INVALID_REFUND_QTY';
      end if;

      select *
      into v_item
      from public.receipt_items
      where id = v_req.item_id
        and receipt_id = p_receipt_id
      for update;

      if not found then
        raise exception 'RECEIPT_ITEM_NOT_FOUND';
      end if;

      v_already := coalesce(v_item.refunded_qty, 0);
      v_remaining := v_item.qty - v_already;

      if v_req.req_qty > v_remaining then
        raise exception 'INVALID_REFUND_QTY: exceeds remaining quantity';
      end if;

      v_line_delta := greatest(
        0,
        round(v_item.gross_total * (v_already + v_req.req_qty) / v_item.qty, 2)
          - round(v_item.gross_total * v_already / v_item.qty, 2)
      );

      v_delta_total := v_delta_total + v_line_delta;

      update public.receipt_items
      set refunded_qty = v_already + v_req.req_qty
      where id = v_item.id;

      v_snapshot := v_snapshot || jsonb_build_array(jsonb_build_object(
        'item_id', v_item.id,
        'item_name', v_item.item_name,
        'qty', v_req.req_qty,
        'amount_delta', v_line_delta
      ));
    end loop;

    select count(*) into v_still_active_count
    from public.receipt_items
    where receipt_id = p_receipt_id
      and coalesce(refunded_qty, 0) < qty;

    if v_still_active_count = 0 then
      v_new_status := 'refunded';
      v_new_refunded_amount := v_receipt.gross_total;
    else
      v_new_status := 'partially_refunded';
      v_new_refunded_amount := least(
        v_receipt.gross_total,
        coalesce(v_receipt.refunded_amount, 0) + v_delta_total
      );
    end if;
  end if;

  update public.business_receipts
  set lifecycle_status = v_new_status,
      status_changed_at = v_now,
      status_reason = v_reason,
      refunded_amount = v_new_refunded_amount,
      refund_pass_verified = false
  where id = p_receipt_id;

  insert into public.receipt_events (
    receipt_id, event_type, actor_id, reason, amount_delta, items_snapshot, pass_verified, created_at
  ) values (
    p_receipt_id, v_new_status, p_actor_id, v_reason, v_delta_total, v_snapshot, false, v_now
  );

  return jsonb_build_object(
    'receipt_id', p_receipt_id,
    'lifecycle_status', v_new_status,
    'refunded_amount', v_new_refunded_amount,
    'amount_delta', v_delta_total,
    'status_changed_at', v_now
  );
end;
$function$;

create or replace function public.verify_get_receipt(
    p_fiscal_hash text default null,
    p_short_code text default null
)
returns table(found boolean, receipt jsonb, shop jsonb)
language plpgsql
security definer
set search_path to ''
as $function$
declare
    v_receipt public.business_receipts%rowtype;
    v_shop_name text;
    v_shop_tax_id text;
    v_shop_public_key text;
    v_shop_logo_path text;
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

create or replace function public.buyer_receipt_page(
    p_search text,
    p_sort text,
    p_tz text,
    p_cursor jsonb
)
returns jsonb
language sql
stable
set search_path to ''
as $function$
WITH base AS (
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
        CASE (coalesce(purchased,created_at) AT TIME ZONE p_tz)::date
            WHEN (now() AT TIME ZONE p_tz)::date THEN 'today'
            WHEN (now() AT TIME ZONE p_tz)::date - 1 THEN 'yesterday'
            ELSE coalesce(to_char(coalesce(purchased,created_at) AT TIME ZONE p_tz,'YYYY-MM'),'nodate')
        END AS month,
        CASE WHEN p_sort IN ('price_asc','price_desc') AND coalesce(amount,0)<=0 THEN 1 ELSE 0 END AS missing,
        CASE WHEN amount>0 AND p_sort='price_asc' THEN amount WHEN amount>0 AND p_sort='price_desc' THEN -amount ELSE 0 END AS price,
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
    SELECT p.*, to_jsonb(r) || jsonb_build_object(
        'receipt_items', coalesce((SELECT jsonb_agg(i ORDER BY i.sort_order,i.id)
            FROM public.receipt_items i WHERE i.receipt_id=r.id),'[]'::jsonb),
        'receipt_events', coalesce((SELECT jsonb_agg(jsonb_build_object(
            'id', e.id,
            'event_type', e.event_type,
            'reason', e.reason,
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
