-- Harden Valuon Pass: cover FK indexes, drop FOR UPDATE from read-only status,
-- protect delivery_channel from post-issue mutation, and add read-only rate limit check.

create index if not exists buyer_passes_shop_idx on public.buyer_passes (shop);
create index if not exists buyer_passes_actor_idx on public.buyer_passes (actor);

create or replace function public.is_rate_limited(
    p_bucket text,
    p_subject text,
    p_limit integer default 60,
    p_window interval default '00:01:00'::interval
) returns boolean
language sql
security definer
set search_path = ''
as $$
    select count(*) >= p_limit
    from public.api_rate_limit_events
    where bucket = p_bucket
      and subject = p_subject
      and created_at > now() - p_window;
$$;

revoke all on function public.is_rate_limited(text, text, integer, interval) from public, anon, authenticated;
grant execute on function public.is_rate_limited(text, text, integer, interval) to service_role;

create or replace function public.buyer_pass_action(p_actor uuid, p_action text, p jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
    v public.buyer_passes;
    shop_id_arg uuid := (p->>'shop_id')::uuid;
    shop_name_arg text;
    masked text;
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

create or replace function public.issue_buyer_pass_receipt(p_actor uuid, p_binding uuid, p_draft uuid, p_digest text, p jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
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
            2::smallint,k,null,v.buyer,p->>'p_short_code',null,null);
        perform set_config('valuon.setting_delivery_channel', 'on', true);
        update public.business_receipts set delivery_channel='buyer_pass' where id=(result->>'id')::uuid returning * into r;
        perform set_config('valuon.setting_delivery_channel', '', true);
        insert into public.buyer_pass_issues values(r.id,p_binding,p_draft,p_digest);
        update public.buyer_passes set state='consumed',receipt=r.id,token_hash=null where id=v.id;
    end if;
    return jsonb_build_object('id',r.id,'receipt_number',r.receipt_number,'status',r.status,'sig_version',r.sig_version,
        'net_total',r.net_total,'vat_amount',r.vat_amount,'gross_total',r.gross_total,'currency',r.currency,
        'pos_serial',r.pos_serial,'short_code',r.short_code,'fiscal_hash',r.fiscal_hash,
        'delivery_channel','buyer_pass','idempotent_replay',result is null);
end $$;

revoke all on function public.buyer_pass_action(uuid,text,jsonb),public.issue_buyer_pass_receipt(uuid,uuid,uuid,text,jsonb)
    from public,anon,authenticated;
grant execute on function public.buyer_pass_action(uuid,text,jsonb),public.issue_buyer_pass_receipt(uuid,uuid,uuid,text,jsonb)
    to service_role;

create or replace function public.business_receipts_protect_issued_fields()
returns trigger
language plpgsql
set search_path to 'public', 'pg_temp'
as $function$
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
  then
    raise exception 'business_receipts: issued receipts are immutable except for status';
  end if;
  return new;
end;
$function$;

create or replace function public.enforce_business_receipt_immutability()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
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
