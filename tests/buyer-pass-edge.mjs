import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

// Run the real Edge handler against PGlite. Substitute Auth and PostgREST transport only.
export async function testBuyerPass(db) {
    const owner = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    const buyer = crypto.randomUUID();
    const shop = crypto.randomUUID();
    const keys = await crypto.subtle.generateKey('Ed25519', true, ['sign','verify']);
    const privateKey = Buffer.from(await crypto.subtle.exportKey('pkcs8',keys.privateKey)).toString('base64');
    await db.exec('BEGIN; ALTER TABLE auth.users DISABLE TRIGGER on_auth_user_created');
    try {
        await db.query('INSERT INTO auth.users(id) VALUES ($1)', [buyer]);
        await db.query('INSERT INTO public.shops(id,owner_id,shop_name,tax_id,address) VALUES ($1,$2,$3,$4,$5)',
            [shop,owner,'Test','TEST','Test']);
        const client = {
            auth: { getUser: async id => ({data:{user:{id}}}) },
            from(table) {
                const filters = {};
                return {
                    select() { return this; },
                    eq(key, value) { filters[key] = value; return this; },
                    is(key, value) { filters[key] = value; return this; },
                    order() { return this; },
                    limit() { return this; },
                    async single() {
                        assert.equal(table,'shops');
                        return {data:{id:shop,owner_id:owner,shop_name:'Test',tax_id:'TEST',address:'Test',currency:'EUR',private_key:privateKey}};
                    },
                    async maybeSingle() {
                        if (table === 'shop_locations') {
                            const {rows} = await db.query(
                                'SELECT id, name, address, contact_phone, contact_email, archived_at FROM public.shop_locations WHERE shop_id=$1 AND archived_at IS NULL ORDER BY is_default DESC, created_at ASC LIMIT 1',
                                [filters.shop_id]
                            );
                            return {data:rows[0] ?? null};
                        }
                        if (table === 'business_receipts') {
                            const {rows} = filters.id
                                ? await db.query('SELECT * FROM public.business_receipts WHERE id=$1', [filters.id])
                                : await db.query('SELECT * FROM public.business_receipts WHERE shop_id=$1 AND idempotency_key=$2',
                                    [filters.shop_id,filters.idempotency_key]);
                            const row = rows[0] ?? null;
                            if (row) {
                                const {rows: itemRows} = await db.query(
                                    'SELECT item_name, item_kind, serial_number, qty, unit_price, vat_rate, discount_rate, net_total, vat_amount, gross_total, warranty_months, warranty_days, category, sort_order FROM public.receipt_items WHERE receipt_id=$1 ORDER BY sort_order ASC',
                                    [row.id]
                                );
                                row.receipt_items = itemRows;
                            }
                            return {data:row};
                        }
                        assert.equal(table,'business_receipts');
                    },
                    async then(resolve, reject) {
                        try {
                            if (table === 'receipt_items') {
                                const {rows} = await db.query(
                                    'SELECT item_name, item_kind, serial_number, qty, unit_price, vat_rate, discount_rate, net_total, vat_amount, gross_total, warranty_months, warranty_days, category, sort_order FROM public.receipt_items WHERE receipt_id=$1 ORDER BY sort_order ASC',
                                    [filters.receipt_id]
                                );
                                resolve({data:rows,error:null});
                                return;
                            }
                            resolve({data:null,error:null});
                        } catch (err) {
                            reject(err);
                        }
                    }
                };
            },
            async rpc(name, args = {}) {
                const params = Object.keys(args).map((key,i) => key + ' => $' + (i+1));
                if (name === 'resolve_shop_actor_info') {
                    const {rows} = await db.query('SELECT * FROM public.' + name + '(' + params.join(',') + ')', Object.values(args));
                    return {data:rows};
                }
                const {rows} = await db.query('SELECT public.' + name + '(' + params.join(',') + ') AS value', Object.values(args));
                return {data:rows[0].value};
            }
        };
        let handler;
        const runtime = { env:{get:()=>'test-only'},serve:fn=>{handler=fn;} };
        const source = readFileSync('supabase/functions/issue-receipt/index.ts','utf8')
            .replace(/^import[\s\S]*?;\s*$/gm,'');
        const shared = await Promise.all(['cors','buyer-pass','receipt-money','receipt-signature','issue-receipt-response','currency'].map(
            path=>import('../supabase/functions/_shared/'+path+'.ts')));
        const bindings = Object.assign({Deno:runtime,createClient:()=>client},...shared);
        globalThis.Deno = runtime;
        new Function(...Object.keys(bindings),stripTypeScriptTypes(source))(...Object.values(bindings));
        async function sendRaw(user, body, method='POST') {
            const response = await handler(new Request('https://example.test/issue-receipt',{
                method,headers:{Authorization:'Bearer '+user},body:JSON.stringify(body)
            }));
            const data = await response.json();
            return { status: response.status, headers: response.headers, data };
        }
        async function send(user, body, method='POST') {
            const { status, data } = await sendRaw(user, body, method);
            assert.equal(status,200,JSON.stringify(data.error));
            return data;
        }
        const pass = await send(buyer,{pass_action:'create'});
        assert.match(pass.code,/^\d{6}$/);
        assert.match(pass.token,/^[0-9a-f]{64}$/);
        const draft = {shop_id:shop,draft:crypto.randomUUID(),purchase_date:new Date().toISOString(),
            payment_method:'card',items:[{item_name:'Test',qty:1,unit_price:100,vat_rate:20,discount:0}]};
        const link = await send(owner,{...draft,pass_action:'resolve',code:pass.code});
        const qrLink = await send(owner,{...draft,pass_action:'resolve',token:pass.token});
        assert.equal(qrLink.binding,link.binding);
        const payload = {...draft,pass_binding_id:link.binding,idempotency_key:crypto.randomUUID()};
        const issued = await send(owner,payload);
        assert.ok(issued.fiscal_hash);
        assert.equal(issued.gross_total,120);
        assert.equal(issued.status,'verified');
        assert.equal(issued.customer_user_id,undefined);
        assert.equal(Array.isArray(issued.items), true);
        assert.equal(issued.items.length, 1);
        assert.equal(issued.items[0].gross_total, 120);
        const received = await send(buyer,{pass_action:'status',id:pass.id});
        assert.equal(received.receipt,issued.id);
        const replay = await send(owner,payload);
        assert.equal(replay.id,issued.id);
        assert.deepEqual(replay.items, issued.items);
        const cancelled = await send(owner,{shop_id:shop,idempotency_key:payload.idempotency_key},'PUT');
        assert.equal(cancelled.id,issued.id);
        assert.equal(cancelled.customer_user_id,null);
        assert.deepEqual(cancelled.items, issued.items);

        // Successful manual 6-digit resolves must NOT hit the 5/min failure cap.
        for (let i = 0; i < 6; i++) {
            const p = await send(buyer,{pass_action:'create',replace:true});
            const d = {...draft,draft:crypto.randomUUID()};
            const resolved = await send(owner,{...d,pass_action:'resolve',code:p.code});
            assert.ok(resolved.binding);
            await send(owner,{pass_action:'release',shop_id:shop,draft:d.draft,binding:resolved.binding});
        }
        // 5 consecutive invalid 6-digit codes trigger 429 with Retry-After on the 6th attempt.
        for (let i = 0; i < 5; i++) {
            const bad = await sendRaw(owner,{...draft,draft:crypto.randomUUID(),pass_action:'resolve',code:'00000'+i});
            assert.equal(bad.status,409);
        }
        const blocked = await sendRaw(owner,{...draft,draft:crypto.randomUUID(),pass_action:'resolve',code:'999999'});
        assert.equal(blocked.status,429);
        assert.equal(blocked.data.error,'rate_limited');
        assert.equal(blocked.headers.get('Retry-After'),'60');
    } finally {
        delete globalThis.Deno;
        await db.exec('ROLLBACK');
    }
}
