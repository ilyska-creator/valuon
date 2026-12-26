begin;
alter table auth.users disable trigger on_auth_user_created;
insert into auth.users(id) values ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');
alter table auth.users enable trigger on_auth_user_created;
insert into public.shops(owner_id,shop_name,tax_id,address) values(auth.uid(),'Demo','TEST','Demo');
do $$
declare
    a uuid := auth.uid();
    b uuid := 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
    s uuid := (select id from public.shops where owner_id=a limit 1);
    d uuid := gen_random_uuid();
    v jsonb;
    link jsonb;
    sale jsonb;
    args jsonb;
begin
    assert not has_function_privilege('authenticated','public.buyer_pass_action(uuid,text,jsonb)','execute');
    assert not has_function_privilege('authenticated','public.is_rate_limited(text,text,integer,interval)','execute');
    v := public.buyer_pass_action(b,'create','{"token_hash":"test","code_mac":"123"}');
    assert public.buyer_pass_action(a,'status',v) is null;
    args := jsonb_build_object('shop_id',s,'draft',d,'digest','test','amount',18,'currency','EUR','code_mac','123');
    assert public.buyer_pass_action(b,'resolve',args) is null;
    link := public.buyer_pass_action(a,'resolve',args);
    assert link->>'binding' is not null;
    assert public.buyer_pass_action(a,'resolve',args||jsonb_build_object('draft',gen_random_uuid())) is null;
    args := jsonb_build_object('p_shop_id',s,'p_idempotency_key','pass-test-key','p_net_total',15,
      'p_vat_amount',3,'p_gross_total',18,'p_currency','EUR','p_purchase_date',now(),'p_payment_method','card',
      'p_fiscal_hash','test-pass','p_shop_name','test','p_tax_id','test','p_address','test','p_country','EE',
      'p_items','[{"item_name":"Test","qty":1,"unit_price":15,"discount_rate":0,"vat_rate":20,"net_total":15,"vat_amount":3,"gross_total":18,"sort_order":0}]'::jsonb);
    sale := public.issue_buyer_pass_receipt(a,(link->>'binding')::uuid,d,'test',args);
    assert sale->>'id' is not null and not (sale ? 'customer_user_id');
    assert (public.buyer_pass_action(b,'status',v)->>'receipt')=sale->>'id';
    assert (public.issue_buyer_pass_receipt(a,(link->>'binding')::uuid,d,'test',args)->>'id')=sale->>'id';
    assert (select count(*) from public.notifications where user_id=b and type='receipt_issued'
       and entity_id=sale->>'id')=1;
    assert exists(select from public.business_receipts where id=(sale->>'id')::uuid and customer_user_id=b
       and customer_email is null and claim_token is null and status='verified' and delivery_channel='buyer_pass');
    begin
        update public.business_receipts set delivery_channel=null where id=(sale->>'id')::uuid;
        raise exception 'delivery_channel mutation accepted';
    exception when raise_exception then
        if sqlerrm not like '%immutable%' and sqlerrm not like '%RECEIPT_IMMUTABLE%' then raise; end if;
    end;
    begin
        perform public.issue_buyer_pass_receipt(a,(link->>'binding')::uuid,d,'test',args||'{"p_idempotency_key":"second"}');
        raise exception 'duplicate accepted';
    exception when raise_exception then
        if sqlerrm<>'pass_unavailable' then raise; end if;
    end;
    v := public.buyer_pass_action(b,'create','{"token_hash":"other","code_mac":"999"}');
    perform public.buyer_pass_action(b,'revoke',v);
    assert public.buyer_pass_action(a,'resolve',jsonb_build_object('shop_id',s,'draft',d,'code_mac','999','digest','test')) is null;
    v := public.buyer_pass_action(b,'create','{"token_hash":"old","code_mac":"555"}');
    update public.buyer_passes set expires_at=now()-interval '1 second' where id=(v->>'id')::uuid;
    assert public.buyer_pass_action(b,'status',v)->>'state'='expired';
    assert public.buyer_pass_action(a,'resolve',jsonb_build_object('shop_id',s,'draft',d,'code_mac','555','digest','test')) is null;
end $$;
rollback;
