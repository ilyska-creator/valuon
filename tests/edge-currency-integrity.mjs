import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

/**
 * Permanent Edge Functions regression suite for A1 (Stage 2.3):
 * Tests REAL handlers of:
 *   - supabase/functions/issue-receipt/index.ts
 *   - supabase/functions/v1-receipts/index.ts
 *   - supabase/functions/ecom-webhook/index.ts
 * against isolated PGlite with real PostgreSQL RPCs & triggers (Stage 2.2).
 */

async function computeHmacBase64(secret, rawBody) {
    const key = await crypto.subtle.importKey(
        'raw',
        new TextEncoder().encode(secret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
    );
    const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody));
    return Buffer.from(sig).toString('base64');
}

async function sha256Hex(value) {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    return Buffer.from(hash).toString('hex');
}

function createSupabaseAdapter(db, hooks = {}) {
    return {
        auth: {
            getUser: async (id) => ({ data: { user: { id } }, error: null }),
        },
        from(table) {
            const filters = [];
            let insertPayload = null;
            let updatePayload = null;
            let orderCol = null;
            let limitVal = null;

            const buildWhere = (startIdx = 1) => {
                const clauses = [];
                const values = [];
                let idx = startIdx;
                for (const f of filters) {
                    if (f.op === 'is') {
                        clauses.push(`${f.key} IS ${f.value === null ? 'NULL' : 'NOT NULL'}`);
                    } else {
                        clauses.push(`${f.key} = $${idx++}`);
                        values.push(f.value);
                    }
                }
                return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', values };
            };

            const execute = async (mode) => {
                if (insertPayload !== null) {
                    if (table === 'ecom_webhook_events' && hooks.failWebhookLogOnce) {
                        hooks.failWebhookLogOnce = false;
                        return { data: null, error: { message: 'injected_webhook_log_write_error', code: '57014' } };
                    }
                    const cols = Object.keys(insertPayload);
                    const vals = Object.values(insertPayload);
                    const placeholders = cols.map((_, i) => `$${i + 1}`).join(', ');
                    const { rows } = await db.query(
                        `INSERT INTO public.${table} (${cols.join(', ')}) VALUES (${placeholders}) RETURNING *`,
                        vals,
                    );
                    return { data: mode === 'single' ? rows[0] ?? null : rows, error: null };
                }

                if (updatePayload !== null) {
                    const setCols = Object.keys(updatePayload);
                    const setVals = Object.values(updatePayload);
                    const setSql = setCols.map((c, i) => `${c} = $${i + 1}`).join(', ');
                    const { where, values } = buildWhere(setCols.length + 1);
                    const { rows } = await db.query(
                        `UPDATE public.${table} SET ${setSql} ${where} RETURNING *`,
                        [...setVals, ...values],
                    );
                    return { data: mode === 'single' ? rows[0] ?? null : rows, error: null };
                }

                const { where, values } = buildWhere(1);
                const orderSql = orderCol ? `ORDER BY ${orderCol}` : '';
                const limitSql = limitVal ? `LIMIT ${limitVal}` : '';
                const { rows } = await db.query(
                    `SELECT * FROM public.${table} ${where} ${orderSql} ${limitSql}`,
                    values,
                );

                if (table === 'business_receipts' && rows.length > 0) {
                    for (const row of rows) {
                        const { rows: items } = await db.query(
                            'SELECT id, item_name, item_kind, serial_number, sku, qty, refunded_qty, unit_price, vat_rate, discount_rate, net_total, vat_amount, gross_total, warranty_months, warranty_days, category, sort_order, currency FROM public.receipt_items WHERE receipt_id=$1 ORDER BY sort_order ASC',
                            [row.id],
                        );
                        row.receipt_items = items;
                    }
                }

                if (mode === 'single') return { data: rows[0] ?? null, error: rows[0] ? null : { message: 'not_found' } };
                if (mode === 'maybeSingle') return { data: rows[0] ?? null, error: null };
                return { data: rows, error: null };
            };

            const builder = {
                select() { return builder; },
                insert(obj) { insertPayload = obj; return builder; },
                update(obj) { updatePayload = obj; return builder; },
                eq(key, value) { filters.push({ op: 'eq', key, value }); return builder; },
                is(key, value) { filters.push({ op: 'is', key, value }); return builder; },
                order(col, opts) { orderCol = `${col} ${opts?.ascending === false ? 'DESC' : 'ASC'}`; return builder; },
                limit(n) { limitVal = Number(n) || null; return builder; },
                single() { return execute('single'); },
                maybeSingle() { return execute('maybeSingle'); },
                then(resolve, reject) { execute('many').then(resolve, reject); },
            };
            return builder;
        },
        async rpc(name, args = {}) {
            if (hooks.beforeRpc) {
                await hooks.beforeRpc(name, args);
            }
            const params = Object.keys(args).map((key, i) => `${key} => $${i + 1}`);
            await db.exec('SAVEPOINT edge_rpc_sp');
            try {
                if (name === 'resolve_shop_actor_info' || name === 'find_profile_by_contact') {
                    const { rows } = await db.query(`SELECT * FROM public.${name}(${params.join(',')})`, Object.values(args));
                    await db.exec('RELEASE SAVEPOINT edge_rpc_sp');
                    return { data: rows, error: null };
                }
                const { rows } = await db.query(`SELECT public.${name}(${params.join(',')}) AS value`, Object.values(args));
                await db.exec('RELEASE SAVEPOINT edge_rpc_sp');
                return { data: rows[0]?.value ?? null, error: null };
            } catch (err) {
                await db.exec('ROLLBACK TO SAVEPOINT edge_rpc_sp');
                await db.exec('RELEASE SAVEPOINT edge_rpc_sp');
                return {
                    data: null,
                    error: { message: err.message, code: err.code || '' },
                };
            }
        },
    };
}

async function loadEdgeHandler(filePath, extraBindings) {
    let handler;
    const runtime = {
        env: {
            get: (k) => (k === 'RECEIPT_SIG_VERSION' ? '4' : 'test-only'),
        },
        serve: (fn) => { handler = fn; },
    };
    const source = readFileSync(filePath, 'utf8').replace(/^import[\s\S]*?;\s*$/gm, '');
    const shared = await Promise.all(
        ['cors', 'buyer-pass', 'receipt-money', 'receipt-signature', 'issue-receipt-response', 'currency', 'ip']
            .map((p) => import(`../supabase/functions/_shared/${p}.ts`)),
    );
    const bindings = Object.assign({ Deno: runtime }, ...shared, extraBindings);
    globalThis.Deno = runtime;
    new Function(...Object.keys(bindings), stripTypeScriptTypes(source))(...Object.values(bindings));
    return handler;
}

export async function testEdgeCurrencyIntegrity(db) {
    const ownerEur = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    const ownerGbp = crypto.randomUUID();
    const ownerRace = crypto.randomUUID();
    const buyerId = crypto.randomUUID();

    const shopEurId = crypto.randomUUID();
    const shopGbpId = crypto.randomUUID();
    const shopRaceId = crypto.randomUUID();

    const keys = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
    const privateKey = Buffer.from(await crypto.subtle.exportKey('pkcs8', keys.privateKey)).toString('base64');

    const apiKeyEur = 'vl_live_eur_test_key_0123456789abcdef';
    const apiKeyEurHash = await sha256Hex(apiKeyEur);
    const shopifyToken = 'tok_shopify_currency_test_123456';
    const shopifySecret = 'shpss_currency_test_secret';
    const wcToken = 'tok_wc_currency_test_1234567890';
    const wcSecret = 'wc_currency_test_secret';

    let emailSendCount = 0;
    const hooks = { failWebhookLogOnce: false, beforeRpc: null };

    await db.exec('BEGIN; ALTER TABLE auth.users DISABLE TRIGGER on_auth_user_created');
    try {
        await db.query('INSERT INTO auth.users(id, email) VALUES ($1,$2),($3,$4),($5,$6)', [
            ownerGbp, 'owner-gbp@test.local',
            ownerRace, 'owner-race@test.local',
            buyerId, 'buyer-edge@test.local',
        ]);

        await db.query(
            `INSERT INTO public.shops(id, owner_id, shop_name, tax_id, address, country, currency, private_key, default_vat_rate)
             VALUES
               ($1, $2, 'Euro Shop', 'EE100', 'Viru 1', 'EE', 'EUR', $7, 20),
               ($3, $4, 'British Shop', 'GB100', 'Oxford 1', 'GB', 'GBP', $7, 20),
               ($5, $6, 'Race Shop', 'EE200', 'Narva 1', 'EE', 'EUR', $7, 20)`,
            [shopEurId, ownerEur, shopGbpId, ownerGbp, shopRaceId, ownerRace, privateKey],
        );

        await db.query(
            `INSERT INTO public.shop_api_keys(shop_id, name, key_prefix, key_hash)
             VALUES ($1, 'CI Key', 'vl_live_eur_', $2)`,
            [shopEurId, apiKeyEurHash],
        );

        await db.query(
            `INSERT INTO public.shop_integrations(shop_id, provider, webhook_token, signing_secret, default_warranty_months, is_active)
             VALUES
               ($1, 'shopify', $2, $3, 24, true),
               ($1, 'woocommerce', $4, $5, 24, true)`,
            [shopEurId, shopifyToken, shopifySecret, wcToken, wcSecret],
        );

        const client = createSupabaseAdapter(db, hooks);
        const sendReceiptEmailWithQuota = async () => {
            emailSendCount += 1;
            return { sent: true, provider: 'mock', reason: null, quota: { used: emailSendCount, limit: 30 } };
        };

        const issueHandler = await loadEdgeHandler('supabase/functions/issue-receipt/index.ts', {
            createClient: () => client,
            sendReceiptEmailWithQuota,
        });
        const v1Handler = await loadEdgeHandler('supabase/functions/v1-receipts/index.ts', {
            createClient: () => client,
            sendReceiptEmailWithQuota,
        });
        const webhookHandler = await loadEdgeHandler('supabase/functions/ecom-webhook/index.ts', {
            createClient: () => client,
            sendReceiptEmailWithQuota,
        });

        const invokeIssue = async (userId, body, method = 'POST') => {
            await db.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [userId]);
            const res = await issueHandler(new Request('https://example.test/issue-receipt', {
                method,
                headers: { Authorization: `Bearer ${userId}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            }));
            return { status: res.status, data: await res.json() };
        };

        const invokeV1 = async (path, body, method = 'POST', extraHeaders = {}) => {
            await db.query("SELECT set_config('request.jwt.claim.sub', '', true)");
            const res = await v1Handler(new Request(`https://example.test/functions/v1/v1-receipts${path}`, {
                method,
                headers: { Authorization: `Bearer ${apiKeyEur}`, 'Content-Type': 'application/json', ...extraHeaders },
                body: body !== undefined ? JSON.stringify(body) : undefined,
            }));
            return { status: res.status, data: await res.json() };
        };

        const invokeWebhook = async (provider, token, secret, topic, payload) => {
            await db.query("SELECT set_config('request.jwt.claim.sub', '', true)");
            const raw = JSON.stringify(payload);
            const sig = await computeHmacBase64(secret, raw);
            const headers = provider === 'shopify'
                ? { 'Content-Type': 'application/json', 'x-shopify-topic': topic, 'x-shopify-hmac-sha256': sig }
                : { 'Content-Type': 'application/json', 'x-wc-webhook-topic': topic, 'x-wc-webhook-signature': sig };
            const res = await webhookHandler(new Request(`https://example.test/functions/v1/ecom-webhook/${provider}/${token}`, {
                method: 'POST',
                headers,
                body: raw,
            }));
            return { status: res.status, data: await res.json() };
        };

        const nowIso = new Date().toISOString();
        const baseItems = [{ item_name: 'Screen Repair', item_kind: 'service', qty: 1, unit_price: 100, vat_rate: 0, discount: 0, warranty_months: 12, warranty_days: 0 }];

        // =====================================================================
        // 1 & 25. Regular POS EUR -> EUR (with expected_currency + legacy without it)
        // =====================================================================
        const idemPos1 = `pos_eur_${crypto.randomUUID()}`;
        const r1 = await invokeIssue(ownerEur, {
            shop_id: shopEurId,
            idempotency_key: idemPos1,
            purchase_date: nowIso,
            payment_method: 'card',
            pos_terminal_id: null,
            expected_currency: 'eur',
            customer_email: 'c1@test.local',
            items: baseItems,
        });
        assert.equal(r1.status, 200, JSON.stringify(r1.data));
        assert.equal(r1.data.currency, 'EUR');
        assert.equal(emailSendCount, 1);

        // Legacy client without expected_currency continues working
        const rLegacy = await invokeIssue(ownerEur, {
            shop_id: shopEurId,
            idempotency_key: `pos_leg_${crypto.randomUUID()}`,
            purchase_date: nowIso,
            payment_method: 'cash',
            pos_terminal_id: null,
            walk_in: true,
            items: baseItems,
        });
        assert.equal(rLegacy.status, 200, JSON.stringify(rLegacy.data));
        assert.equal(rLegacy.data.currency, 'EUR');

        // =====================================================================
        // 2. Quick POS GBP -> GBP
        // =====================================================================
        const rGbp = await invokeIssue(ownerGbp, {
            shop_id: shopGbpId,
            idempotency_key: `qpos_gbp_${crypto.randomUUID()}`,
            purchase_date: nowIso,
            payment_method: 'card',
            pos_terminal_id: null,
            expected_currency: 'GBP',
            walk_in: true,
            items: baseItems,
        });
        assert.equal(rGbp.status, 200, JSON.stringify(rGbp.data));
        assert.equal(rGbp.data.currency, 'GBP');

        // =====================================================================
        // 3 & 23. Stale cart EUR -> GBP rejected with HTTP 409, zero side effects
        // =====================================================================
        const emailsBefore = emailSendCount;
        const { rows: gbpCntBefore } = await db.query('SELECT count(*)::int AS c FROM public.business_receipts WHERE shop_id=$1', [shopGbpId]);
        const rStale = await invokeIssue(ownerGbp, {
            shop_id: shopGbpId,
            idempotency_key: `qpos_stale_${crypto.randomUUID()}`,
            purchase_date: nowIso,
            payment_method: 'card',
            pos_terminal_id: null,
            expected_currency: 'EUR',
            customer_email: 'should-not-email@test.local',
            items: baseItems,
        });
        assert.equal(rStale.status, 409, JSON.stringify(rStale.data));
        assert.equal(rStale.data.error, 'currency_mismatch');
        assert.equal(rStale.data.expected_currency, 'GBP');
        assert.equal(rStale.data.received_currency, 'EUR');
        assert.equal(emailSendCount, emailsBefore, 'No email must be sent on currency_mismatch');
        const { rows: gbpCntAfter } = await db.query('SELECT count(*)::int AS c FROM public.business_receipts WHERE shop_id=$1', [shopGbpId]);
        assert.equal(gbpCntAfter[0].c, gbpCntBefore[0].c, 'No receipt may be created on currency_mismatch');

        // =====================================================================
        // 4. Currency changed between profile SELECT and RPC -> DB CURRENCY_MISMATCH -> HTTP 409 with FRESH currency
        // =====================================================================
        hooks.beforeRpc = async (name) => {
            if (name === 'issue_business_receipt') {
                hooks.beforeRpc = null;
                // Simulate concurrent owner changing shop currency EUR -> GBP before first receipt commits
                await db.query("UPDATE public.shops SET currency = 'GBP' WHERE id = $1", [shopRaceId]);
            }
        };
        const rRace = await invokeIssue(ownerRace, {
            shop_id: shopRaceId,
            idempotency_key: `race_first_${crypto.randomUUID()}`,
            purchase_date: nowIso,
            payment_method: 'card',
            pos_terminal_id: null,
            expected_currency: 'EUR',
            customer_email: 'race@test.local',
            items: baseItems,
        });
        assert.equal(rRace.status, 409, JSON.stringify(rRace.data));
        assert.equal(rRace.data.error, 'currency_mismatch');
        assert.equal(rRace.data.expected_currency, 'GBP', 'Must re-read and return fresh shop currency GBP, not stale EUR');
        assert.equal(rRace.data.received_currency, 'EUR');
        assert.equal(emailSendCount, emailsBefore);
        const { rows: raceCnt } = await db.query('SELECT count(*)::int AS c FROM public.business_receipts WHERE shop_id=$1', [shopRaceId]);
        assert.equal(raceCnt[0].c, 0, 'No receipt may be created when RPC raises CURRENCY_MISMATCH');

        // =====================================================================
        // 20. Idempotent replay (compatible succeeds; mismatched currency rejected with 409)
        // =====================================================================
        const rReplayOk = await invokeIssue(ownerEur, {
            shop_id: shopEurId,
            idempotency_key: idemPos1,
            purchase_date: nowIso,
            payment_method: 'card',
            pos_terminal_id: null,
            expected_currency: 'EUR',
            customer_email: 'c1@test.local',
            items: baseItems,
        });
        assert.equal(rReplayOk.status, 200);
        assert.equal(rReplayOk.data.id, r1.data.id);

        const rReplayMismatch = await invokeIssue(ownerEur, {
            shop_id: shopEurId,
            idempotency_key: idemPos1,
            purchase_date: nowIso,
            payment_method: 'card',
            pos_terminal_id: null,
            expected_currency: 'USD',
            customer_email: 'c1@test.local',
            items: baseItems,
        });
        assert.equal(rReplayMismatch.status, 409);
        assert.equal(rReplayMismatch.data.error, 'currency_mismatch');
        assert.equal(rReplayMismatch.data.expected_currency, 'EUR');
        assert.equal(rReplayMismatch.data.received_currency, 'USD');

        // =====================================================================
        // 5 & 6. Buyer Pass: matching currency succeeds; mismatched currency rejected cleanly
        // =====================================================================
        const bpCreate = await invokeIssue(buyerId, { pass_action: 'create' });
        assert.equal(bpCreate.status, 200);
        const bpDraftBad = crypto.randomUUID();
        const bpResolveBad = await invokeIssue(ownerEur, {
            pass_action: 'resolve',
            shop_id: shopEurId,
            draft: bpDraftBad,
            code: bpCreate.data.code,
            purchase_date: nowIso,
            payment_method: 'card',
            pos_terminal_id: null,
            expected_currency: 'USD',
            items: baseItems,
        });
        assert.equal(bpResolveBad.status, 409);
        assert.equal(bpResolveBad.data.error, 'currency_mismatch');
        assert.equal(bpResolveBad.data.expected_currency, 'EUR');
        assert.equal(bpResolveBad.data.received_currency, 'USD');

        // Pass is still unused — resolve with matching EUR succeeds and issues cleanly
        const bpDraftOk = crypto.randomUUID();
        const bpResolveOk = await invokeIssue(ownerEur, {
            pass_action: 'resolve',
            shop_id: shopEurId,
            draft: bpDraftOk,
            code: bpCreate.data.code,
            purchase_date: nowIso,
            payment_method: 'card',
            pos_terminal_id: null,
            expected_currency: 'EUR',
            items: baseItems,
        });
        assert.equal(bpResolveOk.status, 200, JSON.stringify(bpResolveOk.data));
        assert.ok(bpResolveOk.data.binding);

        // Attempt issue with wrong expected_currency -> 409, binding NOT consumed, buyer gets NO notification
        const bpIssueBad = await invokeIssue(ownerEur, {
            shop_id: shopEurId,
            draft: bpDraftOk,
            pass_binding_id: bpResolveOk.data.binding,
            idempotency_key: `bp_bad_${crypto.randomUUID()}`,
            purchase_date: nowIso,
            payment_method: 'card',
            pos_terminal_id: null,
            expected_currency: 'USD',
            items: baseItems,
        });
        assert.equal(bpIssueBad.status, 409);
        assert.equal(bpIssueBad.data.error, 'currency_mismatch');
        const { rows: notifBeforeBp } = await db.query('SELECT count(*)::int AS c FROM public.notifications WHERE user_id=$1', [buyerId]);
        assert.equal(notifBeforeBp[0].c, 0, 'Buyer must receive no notification on failed Buyer Pass currency check');

        // Now issue with matching EUR -> 200, binding consumed, buyer receives receipt
        const bpIssueOk = await invokeIssue(ownerEur, {
            shop_id: shopEurId,
            draft: bpDraftOk,
            pass_binding_id: bpResolveOk.data.binding,
            idempotency_key: `bp_ok_${crypto.randomUUID()}`,
            purchase_date: nowIso,
            payment_method: 'card',
            pos_terminal_id: null,
            expected_currency: 'EUR',
            items: baseItems,
        });
        assert.equal(bpIssueOk.status, 200, JSON.stringify(bpIssueOk.data));
        assert.equal(bpIssueOk.data.currency, 'EUR');
        const { rows: notifAfterBp } = await db.query('SELECT count(*)::int AS c FROM public.notifications WHERE user_id=$1', [buyerId]);
        assert.equal(notifAfterBp[0].c, 1);

        // =====================================================================
        // 7, 8, 9, 10, 11, 20, 24. REST API v1-receipts
        // =====================================================================
        const v1NoCurr = await invokeV1('/', {
            items: [{ item_name: 'API Item 1', qty: 1, unit_price: 25 }],
            idempotency_key: `v1_nocurr_${crypto.randomUUID()}`,
        });
        assert.equal(v1NoCurr.status, 201, JSON.stringify(v1NoCurr.data));
        assert.equal(v1NoCurr.data.currency, 'EUR');

        const v1IdemKey = `v1_match_${crypto.randomUUID()}`;
        const v1Match = await invokeV1('/', {
            currency: 'EUR',
            items: [{ item_name: 'API Item 2', qty: 1, unit_price: 40 }],
            idempotency_key: v1IdemKey,
        });
        assert.equal(v1Match.status, 201, JSON.stringify(v1Match.data));
        assert.equal(v1Match.data.currency, 'EUR');

        // Whitespace + lowercase currency normalized
        const v1Norm = await invokeV1('/', {
            currency: '  eur  ',
            items: [{ item_name: 'API Item 3', qty: 1, unit_price: 15 }],
            idempotency_key: `v1_norm_${crypto.randomUUID()}`,
        });
        assert.equal(v1Norm.status, 201, JSON.stringify(v1Norm.data));
        assert.equal(v1Norm.data.currency, 'EUR');

        // Mismatched currency -> HTTP 422
        const v1EmailsBefore = emailSendCount;
        const v1Mismatch = await invokeV1('/', {
            currency: 'USD',
            customer_email: 'api-fail@test.local',
            items: [{ item_name: 'API USD Item', qty: 1, unit_price: 99 }],
            idempotency_key: `v1_usd_${crypto.randomUUID()}`,
        });
        assert.equal(v1Mismatch.status, 422, JSON.stringify(v1Mismatch.data));
        assert.equal(v1Mismatch.data.error, 'currency_mismatch');
        assert.equal(v1Mismatch.data.expected_currency, 'EUR');
        assert.equal(v1Mismatch.data.received_currency, 'USD');
        assert.equal(emailSendCount, v1EmailsBefore);

        // Invalid types & formats -> HTTP 400 invalid_currency
        for (const badCurr of [123, {}, ['EUR'], 'EU', 'EURO', 'XXX', '   ']) {
            const rBad = await invokeV1('/', {
                currency: badCurr,
                items: [{ item_name: 'Bad Curr', qty: 1, unit_price: 10 }],
            });
            assert.equal(rBad.status, 400, `Expected 400 for currency=${JSON.stringify(badCurr)}, got ${rBad.status}`);
            assert.equal(rBad.data.error, 'invalid_currency');
        }

        // Idempotent replay with same key (compatible -> 200; mismatched -> 422)
        const v1ReplayOk = await invokeV1('/', {
            currency: 'EUR',
            items: [{ item_name: 'API Item 2', qty: 1, unit_price: 40 }],
            idempotency_key: v1IdemKey,
        });
        assert.equal(v1ReplayOk.status, 200);
        assert.equal(v1ReplayOk.data.idempotent_replay, true);
        assert.equal(v1ReplayOk.data.id, v1Match.data.id);

        const v1ReplayBad = await invokeV1('/', {
            currency: 'USD',
            items: [{ item_name: 'API Item 2', qty: 1, unit_price: 40 }],
            idempotency_key: v1IdemKey,
        });
        assert.equal(v1ReplayBad.status, 422);
        assert.equal(v1ReplayBad.data.error, 'currency_mismatch');

        // Refund of previously issued valid receipt continues working
        const v1Refund = await invokeV1(`/${v1Match.data.id}/refund`, {
            reason: 'Customer return',
        });
        assert.equal(v1Refund.status, 200, JSON.stringify(v1Refund.data));

        // =====================================================================
        // 12, 13, 14, 19, 21, 22. Shopify webhooks
        // =====================================================================
        const shopifyOkPayload = {
            id: 5001,
            currency: 'EUR',
            email: 'shopper1@test.local',
            taxes_included: true,
            line_items: [{ id: 101, name: 'Headphones', quantity: 1, price: '80.00' }],
        };
        const shOk = await invokeWebhook('shopify', shopifyToken, shopifySecret, 'orders/paid', shopifyOkPayload);
        assert.equal(shOk.status, 200, JSON.stringify(shOk.data));
        assert.equal(shOk.data.ok, true);
        assert.equal(shOk.data.duplicate, false);

        // Redelivery of already-processed Shopify order -> duplicate: true, no error
        const shRedeliver = await invokeWebhook('shopify', shopifyToken, shopifySecret, 'orders/paid', shopifyOkPayload);
        assert.equal(shRedeliver.status, 200);
        assert.equal(shRedeliver.data.ok, true);
        assert.equal(shRedeliver.data.duplicate, true);

        // Shopify multi-currency customer (presentment_currency=USD, shop currency=EUR -> line_items.price is EUR shop money!)
        const shPres = await invokeWebhook('shopify', shopifyToken, shopifySecret, 'orders/paid', {
            id: 5002,
            currency: 'EUR',
            presentment_currency: 'USD',
            taxes_included: true,
            line_items: [{ id: 102, name: 'Speaker', quantity: 1, price: '120.00' }],
        });
        assert.equal(shPres.status, 200, JSON.stringify(shPres.data));
        assert.equal(shPres.data.ok, true);
        assert.equal(shPres.data.duplicate, false);

        // Shopify mismatched currency (USD order on EUR shop) -> 200 skipped + error persisted, no receipt, no email, no PII in error_message
        const shEmailsBefore = emailSendCount;
        const shUsdPayload = {
            id: 5003,
            currency: 'USD',
            email: 'private-buyer@secret.test',
            taxes_included: false,
            line_items: [{ id: 103, name: 'US Gadget', quantity: 1, price: '95.00' }],
        };
        const shUsd = await invokeWebhook('shopify', shopifyToken, shopifySecret, 'orders/paid', shUsdPayload);
        assert.equal(shUsd.status, 200, JSON.stringify(shUsd.data));
        assert.equal(shUsd.data.ok, false);
        assert.equal(shUsd.data.skipped, true);
        assert.equal(shUsd.data.reason, 'currency_mismatch');
        assert.equal(shUsd.data.expected_currency, 'EUR');
        assert.equal(shUsd.data.received_currency, 'USD');
        assert.equal(emailSendCount, shEmailsBefore, 'No email on Shopify currency_mismatch');

        const { rows: shUsdReceipts } = await db.query(
            "SELECT count(*)::int AS c FROM public.business_receipts WHERE shop_id=$1 AND external_order_id='shopify:5003'",
            [shopEurId],
        );
        assert.equal(shUsdReceipts[0].c, 0);

        const { rows: shUsdEvents } = await db.query(
            "SELECT status, error_message FROM public.ecom_webhook_events WHERE shop_id=$1 AND external_order_id='shopify:5003'",
            [shopEurId],
        );
        assert.equal(shUsdEvents.length, 1);
        assert.equal(shUsdEvents[0].status, 'error');
        assert.match(shUsdEvents[0].error_message, /USD/);
        assert.match(shUsdEvents[0].error_message, /EUR/);
        assert.ok(!shUsdEvents[0].error_message.includes('private-buyer@secret.test'), 'Error message must not leak buyer PII');

        // Redelivery of rejected currency_mismatch webhook -> 200 duplicate:true, NO duplicate error row flood
        const shUsdRetry = await invokeWebhook('shopify', shopifyToken, shopifySecret, 'orders/paid', shUsdPayload);
        assert.equal(shUsdRetry.status, 200);
        assert.equal(shUsdRetry.data.ok, false);
        assert.equal(shUsdRetry.data.skipped, true);
        assert.equal(shUsdRetry.data.duplicate, true);
        const { rows: shUsdEventsAfter } = await db.query(
            "SELECT count(*)::int AS c FROM public.ecom_webhook_events WHERE shop_id=$1 AND external_order_id='shopify:5003'",
            [shopEurId],
        );
        assert.equal(shUsdEventsAfter[0].c, 1, 'Redelivery must not flood duplicate error rows');

        // DB persistence failure when logging currency_mismatch -> MUST return 503 (never swallow/confirm 200!)
        hooks.failWebhookLogOnce = true;
        const shLogFail = await invokeWebhook('shopify', shopifyToken, shopifySecret, 'orders/paid', {
            id: 5004,
            currency: 'USD',
            line_items: [{ id: 104, name: 'Fail Log Item', quantity: 1, price: '50.00' }],
        });
        assert.equal(shLogFail.status, 503, 'Must return 503 when error event persistence fails');
        assert.equal(shLogFail.data.error, 'webhook_event_log_failed');

        // =====================================================================
        // 15, 16, 17, 18. WooCommerce webhooks + missing & invalid currency
        // =====================================================================
        const wcOk = await invokeWebhook('woocommerce', wcToken, wcSecret, 'order.updated', {
            id: 7001,
            status: 'completed',
            currency: 'EUR',
            billing: { email: 'wc1@test.local' },
            line_items: [{ name: 'WC Item', quantity: 1, total: '60.00', total_tax: '12.00' }],
        });
        assert.equal(wcOk.status, 200, JSON.stringify(wcOk.data));
        assert.equal(wcOk.data.ok, true);

        const wcMismatch = await invokeWebhook('woocommerce', wcToken, wcSecret, 'order.updated', {
            id: 7002,
            status: 'completed',
            currency: 'GBP',
            billing: { email: 'wc-gbp@test.local' },
            line_items: [{ name: 'WC GBP Item', quantity: 1, total: '60.00', total_tax: '12.00' }],
        });
        assert.equal(wcMismatch.status, 200);
        assert.equal(wcMismatch.data.ok, false);
        assert.equal(wcMismatch.data.skipped, true);
        assert.equal(wcMismatch.data.reason, 'currency_mismatch');

        // Missing currency in order (must NOT silently default to EUR!)
        const wcMissing = await invokeWebhook('woocommerce', wcToken, wcSecret, 'order.updated', {
            id: 7003,
            status: 'completed',
            line_items: [{ name: 'WC No Currency', quantity: 1, total: '30.00', total_tax: '0.00' }],
        });
        assert.equal(wcMissing.status, 200);
        assert.equal(wcMissing.data.ok, false);
        assert.equal(wcMissing.data.skipped, true);
        assert.equal(wcMissing.data.reason, 'missing_currency');

        // Invalid currency format in order
        const shInvalid = await invokeWebhook('shopify', shopifyToken, shopifySecret, 'orders/paid', {
            id: 5005,
            currency: 'BAD1',
            line_items: [{ id: 105, name: 'Bad Curr Item', quantity: 1, price: '10.00' }],
        });
        assert.equal(shInvalid.status, 200);
        assert.equal(shInvalid.data.ok, false);
        assert.equal(shInvalid.data.skipped, true);
        assert.equal(shInvalid.data.reason, 'invalid_currency');

        const { rows: badOrderReceipts } = await db.query(
            "SELECT count(*)::int AS c FROM public.business_receipts WHERE shop_id=$1 AND external_order_id IN ('wc:7002','wc:7003','shopify:5004','shopify:5005')",
            [shopEurId],
        );
        assert.equal(badOrderReceipts[0].c, 0, 'No receipts may exist for any currency-rejected webhook orders');
    } finally {
        delete globalThis.Deno;
        await db.exec('ROLLBACK');
    }
}
