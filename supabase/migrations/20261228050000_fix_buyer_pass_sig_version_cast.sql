-- Fix smallint literal cast in issue_buyer_pass_receipt (coalesce(smallint, 3) promoted to integer)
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
            coalesce((p->>'p_sig_version')::smallint, 3::smallint),k,null,v.buyer,p->>'p_short_code',null,null,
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
