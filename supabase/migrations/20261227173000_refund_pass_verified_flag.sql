-- Persist buyer Valuon Pass verification on refunds and voids so Business Panel,
-- Buyer Wallet, and public /verify can display a "Buyer verified (Valuon Pass)" badge.

alter table public.business_receipts
    add column if not exists refund_pass_verified boolean not null default false;

alter table public.receipt_events
    add column if not exists pass_verified boolean not null default false;

-- Backfill receipts that already have a consumed Valuon Pass refund verification
update public.business_receipts b
   set refund_pass_verified = true
 where coalesce(b.refund_pass_verified, false) = false
   and exists (
       select 1
         from public.refund_pass_verifications v
        where v.receipt_id = b.id
          and v.consumed_at is not null
   );

drop function if exists public.change_receipt_lifecycle(uuid, text, text, jsonb);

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
        refund_pass_verified = coalesce(refund_pass_verified, false) or v_pass_verified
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

  update public.business_receipts
  set lifecycle_status = v_new_status,
      status_changed_at = v_now,
      status_reason = v_reason,
      refunded_amount = v_new_refunded_amount,
      refund_pass_verified = coalesce(refund_pass_verified, false) or v_pass_verified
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

revoke all on function public.change_receipt_lifecycle(uuid, text, text, jsonb, uuid) from public, anon;
grant execute on function public.change_receipt_lifecycle(uuid, text, text, jsonb, uuid) to authenticated;

create or replace function public.manual_refund_once(
    p_receipt_id uuid,
    p_reason text,
    p_items jsonb,
    p_operation_id uuid,
    p_pass_binding uuid default null
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    previous public.manual_refund_requests%rowtype;
    response jsonb;
    v_shop_id uuid;
    v_customer_user_id uuid;
    v_require_pass boolean;
begin
    select b.shop_id, b.customer_user_id, coalesce(s.require_pass_for_refund, false)
      into v_shop_id, v_customer_user_id, v_require_pass
      from public.business_receipts b
      join public.shops s on s.id = b.shop_id
      where b.id = p_receipt_id and s.owner_id = auth.uid()
      for update of b;
    if not found then raise exception 'RECEIPT_NOT_FOUND_OR_FORBIDDEN'; end if;

    select * into previous from public.manual_refund_requests
      where receipt_id = p_receipt_id and operation_id = p_operation_id;
    if found then
        if previous.items is distinct from p_items then raise exception 'REFUND_REQUEST_CHANGED'; end if;
        return previous.result || '{"idempotent_replay":true}'::jsonb;
    end if;

    if p_operation_id is null or jsonb_typeof(p_items) is distinct from 'array'
       or jsonb_array_length(p_items) = 0 then raise exception 'INVALID_REFUND_REQUEST'; end if;

    if exists (
        select 1 from jsonb_to_recordset(p_items) as req(item_id uuid, expected_qty integer)
        left join public.receipt_items i on i.id = req.item_id and i.receipt_id = p_receipt_id
        where i.id is null or req.expected_qty is distinct from coalesce(i.refunded_qty, 0)
    ) then raise exception 'REFUND_STATE_CHANGED'; end if;

    if p_pass_binding is null and v_require_pass and v_customer_user_id is not null then
        raise exception 'BUYER_PASS_REQUIRED';
    end if;

    response := public.change_receipt_lifecycle(p_receipt_id, 'refund', p_reason, p_items, p_pass_binding);

    insert into public.manual_refund_requests(receipt_id, operation_id, items, result)
      values (p_receipt_id, p_operation_id, p_items, response);
    return response;
end;
$$;

revoke all on function public.manual_refund_once(uuid, text, jsonb, uuid, uuid) from public, anon;
grant execute on function public.manual_refund_once(uuid, text, jsonb, uuid, uuid) to authenticated;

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
            'refund_pass_verified', coalesce(v_receipt.refund_pass_verified, false),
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
