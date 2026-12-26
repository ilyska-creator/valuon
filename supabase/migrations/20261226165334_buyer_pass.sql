-- Pass credentials are only accessible through the authenticated Edge handler.
create table public.buyer_passes (
    id uuid primary key default gen_random_uuid(),
    buyer uuid not null references auth.users on delete cascade,
    token_hash text unique,
    code_mac text unique,
    expires_at timestamptz not null default (clock_timestamp() + interval '5 minutes'),
    state text not null default 'active' check(state in ('active','bound','consumed','revoked')),
    shop uuid references public.shops on delete cascade,
    actor uuid references auth.users on delete cascade,
    draft uuid,
    binding uuid unique,
    digest text,
    amount numeric,
    currency text,
    receipt uuid unique references public.business_receipts,
    check ((state='consumed') = (receipt is not null)),
    check (state not in ('bound','consumed') or (binding is not null and draft is not null and digest is not null))
);
create unique index buyer_pass_one_active on public.buyer_passes(buyer) where state in ('active','bound');
create index buyer_pass_expiry on public.buyer_passes(expires_at);
create table public.buyer_pass_issues (
    receipt uuid primary key references public.business_receipts,
    binding uuid unique not null,
    draft uuid not null,
    digest text not null
);
alter table public.buyer_passes enable row level security;
alter table public.buyer_pass_issues enable row level security;
revoke all on public.buyer_passes, public.buyer_pass_issues from public, anon, authenticated;
alter table public.business_receipts add column delivery_channel text
    check(delivery_channel is null or (delivery_channel='buyer_pass' and customer_email is null
        and customer_phone is null and claim_token is null));

create function public.buyer_pass_action(p_actor uuid, p_action text, p jsonb)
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
    elsif p_action in ('status','revoke') then
        select * into v from public.buyer_passes where id=(p->>'id')::uuid and buyer=p_actor for update;
        if not found then return null; end if;
        if p_action='revoke' and v.state in ('active','bound') then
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

create function public.issue_buyer_pass_receipt(p_actor uuid, p_binding uuid, p_draft uuid, p_digest text, p jsonb)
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
        update public.business_receipts set delivery_channel='buyer_pass' where id=(result->>'id')::uuid returning * into r;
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
select cron.schedule('valuon-pass-cleanup','* * * * *',$job$
    delete from public.buyer_passes where id in (
        select id from public.buyer_passes where expires_at<clock_timestamp()-interval '10 minutes'
        and (state<>'consumed' or expires_at<clock_timestamp()-interval '24 hours')
        order by expires_at limit 2000 for update skip locked
    )
$job$);
