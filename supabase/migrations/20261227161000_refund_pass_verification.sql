-- Add shop-level strict Valuon Pass refund toggle and owner verification for refunds

alter table public.shops
    add column if not exists require_pass_for_refund boolean not null default false;

grant select (require_pass_for_refund), update (require_pass_for_refund) on public.shops to authenticated;

create table if not exists public.refund_pass_verifications (
    binding uuid primary key default gen_random_uuid(),
    receipt_id uuid not null references public.business_receipts(id) on delete cascade,
    shop_id uuid not null references public.shops(id) on delete cascade,
    actor_id uuid not null references auth.users(id) on delete cascade,
    buyer_id uuid not null references auth.users(id) on delete cascade,
    expires_at timestamptz not null default (clock_timestamp() + interval '5 minutes'),
    consumed_at timestamptz,
    created_at timestamptz not null default clock_timestamp()
);

create index if not exists refund_pass_verifications_receipt_idx
    on public.refund_pass_verifications (receipt_id);
create index if not exists refund_pass_verifications_expires_idx
    on public.refund_pass_verifications (expires_at);

alter table public.refund_pass_verifications enable row level security;
revoke all on public.refund_pass_verifications from public, anon, authenticated;

create or replace function public.buyer_pass_action(p_actor uuid, p_action text, p jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
    v public.buyer_passes;
    r public.business_receipts;
    shop_id_arg uuid := (p->>'shop_id')::uuid;
    receipt_id_arg uuid := (p->>'receipt_id')::uuid;
    shop_name_arg text;
    masked text;
    ver_binding uuid;
    ver_expires timestamptz;
begin
    if p_action='create' then
        perform pg_advisory_xact_lock(hashtextextended('pass:'||p_actor::text,0));
        select * into v from public.buyer_passes where buyer=p_actor and state in ('active','bound') for update;
        if found then
            if v.expires_at>clock_timestamp() and (v.state='bound' or not coalesce((p->>'replace')::boolean,false)) then
                return jsonb_build_object('id',v.id,'state',v.state,'existing',true);
            end if;
            update public.buyer_passes set state='revoked',token_hash=null where id=v.id;
        end if;
        insert into public.buyer_passes(buyer,token_hash,code_mac)
        values(p_actor,p->>'token_hash',p->>'code_mac') returning * into v;
    elsif p_action='status' then
        select * into v from public.buyer_passes where id=(p->>'id')::uuid and buyer=p_actor;
        if not found then return null; end if;
        select shop_name into shop_name_arg from public.shops where id=v.shop;
    elsif p_action='revoke' then
        select * into v from public.buyer_passes where id=(p->>'id')::uuid and buyer=p_actor for update;
        if not found then return null; end if;
        if v.state in ('active','bound') then
            update public.buyer_passes set state='revoked',token_hash=null where id=v.id returning * into v;
        end if;
        select shop_name into shop_name_arg from public.shops where id=v.shop;
    elsif p_action='verify_owner' then
        if shop_id_arg is null or receipt_id_arg is null then return null; end if;
        if not exists(select from public.shops where id=shop_id_arg and owner_id=p_actor) then return null; end if;
        select * into r from public.business_receipts where id=receipt_id_arg and shop_id=shop_id_arg;
        if not found then return null; end if;
        if r.customer_user_id is null then
            return jsonb_build_object('error','receipt_not_linked');
        end if;
        select * into v from public.buyer_passes where
            (token_hash=p->>'token_hash' or code_mac=p->>'code_mac') for update;
        if not found or v.state<>'active' or v.expires_at<=clock_timestamp() then return null; end if;
        if v.buyer <> r.customer_user_id then
            return jsonb_build_object('error','pass_owner_mismatch');
        end if;
        update public.buyer_passes set state='revoked',token_hash=null where id=v.id;
        insert into public.refund_pass_verifications(receipt_id,shop_id,actor_id,buyer_id)
        values(r.id,shop_id_arg,p_actor,v.buyer)
        returning binding,expires_at into ver_binding,ver_expires;
        select left(trim(first_name),24)||coalesce(' '||left(nullif(trim(last_name),''),1)||'.','')
        into masked from public.profiles where id=v.buyer;
        return jsonb_build_object(
            'binding',ver_binding,
            'verified',true,
            'name',coalesce(nullif(masked,''),'Valuon'),
            'expires',ver_expires,
            'now',clock_timestamp()
        );
    elsif p_action in ('resolve','release') then
        if not exists(select from public.shops where id=shop_id_arg and owner_id=p_actor) then return null; end if;
        if p_action='release' then
            update public.buyer_passes set state='revoked',token_hash=null
            where actor=p_actor and shop=shop_id_arg and draft=(p->>'draft')::uuid
              and binding=(p->>'binding')::uuid and state='bound' returning * into v;
            if not found then return null; end if;
            return jsonb_build_object('state','revoked');
        end if;
        select * into v from public.buyer_passes where
            (token_hash=p->>'token_hash' or code_mac=p->>'code_mac') for update;
        if not found or v.expires_at<=clock_timestamp() then return null; end if;
        if v.state='active' then
            update public.buyer_passes set state='bound',shop=shop_id_arg,actor=p_actor,
                draft=(p->>'draft')::uuid,binding=gen_random_uuid(),digest=p->>'digest',
                amount=(p->>'amount')::numeric,currency=p->>'currency'
            where id=v.id returning * into v;
        elsif v.state<>'bound' or v.shop<>shop_id_arg or v.actor<>p_actor
            or v.draft is distinct from (p->>'draft')::uuid or v.digest is distinct from p->>'digest' then
            return null;
        end if;
        select left(trim(first_name),24)||coalesce(' '||left(nullif(trim(last_name),''),1)||'.','')
        into masked from public.profiles where id=v.buyer;
        return jsonb_build_object('binding',v.binding,'name',coalesce(nullif(masked,''),'Valuon'),
            'expires',v.expires_at,'now',clock_timestamp(),'amount',v.amount,'currency',v.currency);
    else
        return null;
    end if;
    return jsonb_build_object('id',v.id,'state',case when v.state in ('active','bound')
        and v.expires_at<=clock_timestamp() then 'expired' else v.state end,
        'expires',v.expires_at,'now',clock_timestamp(),'shop',shop_name_arg,
        'receipt',v.receipt,'amount',v.amount,'currency',v.currency);
end $$;

revoke all on function public.buyer_pass_action(uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.buyer_pass_action(uuid,text,jsonb) to service_role;

drop function if exists public.manual_refund_once(uuid, text, jsonb, uuid);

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
    v_pass_verified boolean := false;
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

    if p_pass_binding is not null then
        update public.refund_pass_verifications
           set consumed_at = clock_timestamp()
         where binding = p_pass_binding
           and receipt_id = p_receipt_id
           and shop_id = v_shop_id
           and actor_id = auth.uid()
           and consumed_at is null
           and expires_at > clock_timestamp();
        if not found then raise exception 'BUYER_PASS_INVALID_OR_EXPIRED'; end if;
        v_pass_verified := true;
    elsif v_require_pass and v_customer_user_id is not null then
        raise exception 'BUYER_PASS_REQUIRED';
    end if;

    response := public.change_receipt_lifecycle(p_receipt_id, 'refund', p_reason, p_items);
    if v_pass_verified then
        response := response || '{"buyer_pass_verified":true}'::jsonb;
    end if;

    insert into public.manual_refund_requests(receipt_id, operation_id, items, result)
      values (p_receipt_id, p_operation_id, p_items, response);
    return response;
end;
$$;

revoke all on function public.manual_refund_once(uuid, text, jsonb, uuid, uuid) from public, anon;
grant execute on function public.manual_refund_once(uuid, text, jsonb, uuid, uuid) to authenticated;
