import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import {
    buildAuthoritativeIssuedReceipt,
    resolveAuthoritativeIssuedReceipt,
    prepareReceiptForPdfDownload,
    normalizeServerReceiptItems,
} from '../js/receipt-issue-utils.js';
import { buildReceiptCard } from '../js/receipt-template.js';

/**
 * End-to-end authoritative issue-receipt regression suite.
 * Executes the REAL supabase/functions/issue-receipt/index.ts handler against PGlite
 * (real PostgreSQL RPCs, triggers, receipt_items table, seller_snapshot, RBAC)
 * and feeds real responses through js/receipt-issue-utils.js.
 */
export async function testAuthoritativeIssueReceipt(db) {
    const owner = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    const manager = crypto.randomUUID();
    const cashier = crypto.randomUUID();
    const shopId = crypto.randomUUID();
    const keys = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
    const privateKey = Buffer.from(await crypto.subtle.exportKey('pkcs8', keys.privateKey)).toString('base64');

    let emailSendCount = 0;
    // Fault-injection hooks for testing P1 fail-closed replay read failures
    const faults = {
        skipFastPathOnce: false,
        failByKeyOnce: false,
        failByIdOnce: false,
        omitEmbeddedItemsOnce: false,
        failReceiptItemsSelectOnce: false,
    };

    await db.exec('BEGIN; ALTER TABLE auth.users DISABLE TRIGGER on_auth_user_created');
    try {
        await db.query('INSERT INTO auth.users(id, email) VALUES ($1, $2), ($3, $4)', [
            manager, 'manager@test.local', cashier, 'cashier@test.local',
        ]);
        await db.query('INSERT INTO public.profiles(id, email) VALUES ($1, $2), ($3, $4) ON CONFLICT (id) DO NOTHING', [
            manager, 'manager@test.local',
            cashier, 'cashier@test.local',
        ]);
        await db.query(
            `INSERT INTO public.shops(id, owner_id, shop_name, tax_id, address, country, currency, contact_phone, contact_email, private_key, warranty_terms)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
            [shopId, owner, 'London Fix Studio', 'GB123456789', '10 Baker St, London', 'GB', 'GBP', '+442071112222', 'shop@londonfix.test', privateKey, '90-day repair warranty']
        );

        // Fetch auto-created default location and configure prefix + hidden contacts test location
        const { rows: locRows } = await db.query(
            'SELECT id, name, address FROM public.shop_locations WHERE shop_id=$1 ORDER BY is_default DESC, created_at ASC LIMIT 1',
            [shopId]
        );
        const mainLocId = locRows[0].id;
        await db.query(
            `UPDATE public.shop_locations SET name='London Main', address='10 Baker St, London', receipt_prefix='LON' WHERE id=$1`,
            [mainLocId]
        );

        // Create second location with hidden phone & email
        const hiddenLocId = crypto.randomUUID();
        await db.query(
            `INSERT INTO public.shop_locations(id, shop_id, name, address, phone_mode, email_mode, contact_phone, contact_email, receipt_prefix)
             VALUES ($1, $2, 'Soho Branch', '22 Soho Sq, London', 'hidden', 'hidden', '+442079999999', 'secret@soho.test', 'SOH')`,
            [hiddenLocId, shopId]
        );

        // Create active POS terminal for London Main
        const posId = crypto.randomUUID();
        await db.query(
            `INSERT INTO public.pos_terminals(id, shop_id, location_id, name, serial_number, is_active)
             VALUES ($1, $2, $3, 'Counter 1', 'POS-LON-01', true)`,
            [posId, shopId, mainLocId]
        );

        // Add Manager and Cashier memberships + location assignments
        const managerMemberId = crypto.randomUUID();
        const cashierMemberId = crypto.randomUUID();
        await db.query(
            `INSERT INTO public.shop_members(id, shop_id, user_id, role, status, display_name)
             VALUES ($1,$2,$3,'manager','active','Alex Manager'), ($4,$2,$5,'cashier','active','Sam Cashier')`,
            [managerMemberId, shopId, manager, cashierMemberId, cashier]
        );
        await db.query(
            `INSERT INTO public.shop_member_locations(member_id, location_id, shop_id) VALUES ($1,$2,$4), ($3,$2,$4)`,
            [managerMemberId, mainLocId, cashierMemberId, shopId]
        );

        const client = {
            auth: { getUser: async (id) => ({ data: { user: { id } } }) },
            from(table) {
                const filters = {};
                return {
                    select() { return this; },
                    eq(key, value) { filters[key] = value; return this; },
                    is(key, value) { filters[key] = value; return this; },
                    order() { return this; },
                    limit() { return this; },
                    async single() {
                        assert.equal(table, 'shops');
                        const { rows } = await db.query(
                            'SELECT id, shop_name, tax_id, address, country, currency, logo_path, contact_email, contact_phone, daily_email_limit, warranty_terms, owner_id, private_key FROM public.shops WHERE id=$1',
                            [filters.id]
                        );
                        return { data: rows[0] ?? null, error: null };
                    },
                    async maybeSingle() {
                        if (table === 'shop_locations') {
                            const { rows } = filters.id
                                ? await db.query('SELECT id, name, address, contact_phone, contact_email, archived_at FROM public.shop_locations WHERE id=$1 AND shop_id=$2', [filters.id, filters.shop_id])
                                : await db.query('SELECT id, name, address, contact_phone, contact_email, archived_at FROM public.shop_locations WHERE shop_id=$1 AND archived_at IS NULL ORDER BY is_default DESC, created_at ASC LIMIT 1', [filters.shop_id]);
                            return { data: rows[0] ?? null, error: null };
                        }
                        if (table === 'pos_terminals') {
                            const { rows } = await db.query(
                                'SELECT id, serial_number, is_active, location_id FROM public.pos_terminals WHERE id=$1 AND shop_id=$2',
                                [filters.id, filters.shop_id]
                            );
                            return { data: rows[0] ?? null, error: null };
                        }
                        if (table === 'profiles') {
                            return { data: null, error: null };
                        }
                        if (table === 'business_receipts') {
                            if (!filters.id && faults.skipFastPathOnce) {
                                faults.skipFastPathOnce = false;
                                return { data: null, error: null };
                            }
                            if (!filters.id && faults.failByKeyOnce) {
                                faults.failByKeyOnce = false;
                                return { data: null, error: { message: 'injected_by_key_read_error', code: '57014' } };
                            }
                            if (filters.id && faults.failByIdOnce) {
                                faults.failByIdOnce = false;
                                return { data: null, error: { message: 'injected_by_id_read_error', code: '57014' } };
                            }
                            const { rows } = filters.id
                                ? await db.query('SELECT * FROM public.business_receipts WHERE id=$1', [filters.id])
                                : await db.query('SELECT * FROM public.business_receipts WHERE shop_id=$1 AND idempotency_key=$2', [filters.shop_id, filters.idempotency_key]);
                            const row = rows[0] ? { ...rows[0] } : null;
                            if (row) {
                                if (faults.omitEmbeddedItemsOnce) {
                                    faults.omitEmbeddedItemsOnce = false;
                                } else {
                                    const { rows: itemRows } = await db.query(
                                        'SELECT item_name, item_kind, serial_number, sku, qty, unit_price, vat_rate, discount_rate, net_total, vat_amount, gross_total, warranty_months, warranty_days, category, sort_order FROM public.receipt_items WHERE receipt_id=$1 ORDER BY sort_order ASC',
                                        [row.id]
                                    );
                                    row.receipt_items = itemRows;
                                }
                            }
                            return { data: row, error: null };
                        }
                        return { data: null, error: null };
                    },
                    async then(resolve, reject) {
                        try {
                            if (table === 'shop_locations') {
                                const { rows } = await db.query(
                                    'SELECT id, name, address, contact_phone, contact_email, archived_at FROM public.shop_locations WHERE shop_id=$1 AND archived_at IS NULL ORDER BY is_default DESC, created_at ASC LIMIT 1',
                                    [filters.shop_id]
                                );
                                resolve({ data: rows, error: null });
                                return;
                            }
                            if (table === 'receipt_items') {
                                if (faults.failReceiptItemsSelectOnce) {
                                    faults.failReceiptItemsSelectOnce = false;
                                    resolve({ data: null, error: { message: 'injected_receipt_items_read_error', code: '57014' } });
                                    return;
                                }
                                const { rows } = await db.query(
                                    'SELECT item_name, item_kind, serial_number, sku, qty, unit_price, vat_rate, discount_rate, net_total, vat_amount, gross_total, warranty_months, warranty_days, category, sort_order FROM public.receipt_items WHERE receipt_id=$1 ORDER BY sort_order ASC',
                                    [filters.receipt_id]
                                );
                                resolve({ data: rows, error: null });
                                return;
                            }
                            resolve({ data: [], error: null });
                        } catch (err) {
                            reject(err);
                        }
                    },
                };
            },
            async rpc(name, args = {}) {
                const params = Object.keys(args).map((key, i) => `${key} => $${i + 1}`);
                if (name === 'resolve_shop_actor_info' || name === 'find_profile_by_contact') {
                    const { rows } = await db.query(`SELECT * FROM public.${name}(${params.join(',')})`, Object.values(args));
                    return { data: rows, error: null };
                }
                const { rows } = await db.query(`SELECT public.${name}(${params.join(',')}) AS value`, Object.values(args));
                return { data: rows[0]?.value ?? null, error: null };
            },
        };

        let handler;
        const runtime = { env: { get: (k) => (k === 'RECEIPT_SIG_VERSION' ? '4' : 'test-only') }, serve: (fn) => { handler = fn; } };
        const source = readFileSync('supabase/functions/issue-receipt/index.ts', 'utf8')
            .replace(/^import[\s\S]*?;\s*$/gm, '');
        const shared = await Promise.all(['cors', 'buyer-pass', 'receipt-money', 'receipt-signature', 'issue-receipt-response', 'currency'].map(
            (path) => import(`../supabase/functions/_shared/${path}.ts`)
        ));
        const sendReceiptEmailWithQuota = async () => {
            emailSendCount += 1;
            return { sent: true, provider: 'mock', reason: null, quota: { used: emailSendCount, limit: 30 } };
        };
        const bindings = Object.assign({ Deno: runtime, createClient: () => client, sendReceiptEmailWithQuota }, ...shared);
        globalThis.Deno = runtime;
        new Function(...Object.keys(bindings), stripTypeScriptTypes(source))(...Object.values(bindings));

        async function invoke(user, body, method = 'POST') {
            await db.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [user]);
            const response = await handler(new Request('https://example.test/issue-receipt', {
                method,
                headers: { Authorization: `Bearer ${user}` },
                body: JSON.stringify(body),
            }));
            const data = await response.json();
            return { status: response.status, data };
        }

        const nowIso = new Date().toISOString();
        const complexItems = [
            { item_name: 'Screen Replacement', item_kind: 'service', serial_number: 'IMEI-0001', qty: 1, unit_price: 19.99, vat_rate: 20, warranty_months: 0, warranty_days: 90, discount: 0, category: 'svc_screen' },
            { item_name: 'Battery Pack', item_kind: 'product', qty: 3, unit_price: 19.99, vat_rate: 20, warranty_months: 12, warranty_days: 0, discount: 12.5, category: 'parts' },
            { item_name: 'Cable 5% VAT', item_kind: 'product', qty: 1, unit_price: 4.30, vat_rate: 5, warranty_months: 0, warranty_days: 30, discount: 0, category: 'accessories' },
            { item_name: 'Case Incl VAT', item_kind: 'product', qty: 2, unit_price: 16.6583, price_incl_vat: true, entered_price: 19.99, vat_rate: 20, warranty_months: 6, warranty_days: 0, discount: 0, category: 'accessories' },
            { item_name: 'Free Diagnostics', item_kind: 'service', qty: 1, unit_price: 10.00, vat_rate: 0, warranty_months: 0, warranty_days: 0, discount: 0, category: 'svc_diag' },
        ];

        // 1. Regular POS issue (Owner, email delivery, mixed VAT, incl/excl, fractional discount, boundary rounding)
        const idem1 = `reg_${crypto.randomUUID()}`;
        const regBody = {
            shop_id: shopId,
            location_id: mainLocId,
            idempotency_key: idem1,
            purchase_date: nowIso,
            payment_method: 'card',
            pos_terminal_id: posId,
            customer_email: 'buyer1@test.local',
            items: complexItems,
        };
        const resReg = await invoke(owner, regBody);
        assert.equal(resReg.status, 200, JSON.stringify(resReg.data));
        assert.equal(emailSendCount, 1);
        assert.equal(Array.isArray(resReg.data.items), true);
        assert.equal(resReg.data.items.length, 5);
        assert.equal(resReg.data.currency, 'GBP');
        assert.equal(resReg.data.payment_method, 'card');
        assert.equal(resReg.data.pos_serial, 'POS-LON-01');
        assert.equal(resReg.data.issued_by_role, 'owner');
        assert.equal(resReg.data.sig_version, 4);
        assert.ok(resReg.data.location_receipt_code?.startsWith('LON-'));
        assert.ok(resReg.data.seller_snapshot);

        // Verify saved DB items match response.items field-for-field
        const { rows: dbItems1 } = await db.query(
            'SELECT item_name, item_kind, serial_number, sku, qty, unit_price, vat_rate, discount_rate, net_total, vat_amount, gross_total, warranty_months, warranty_days, category, sort_order FROM public.receipt_items WHERE receipt_id=$1 ORDER BY sort_order ASC',
            [resReg.data.id]
        );
        assert.deepEqual(resReg.data.items, normalizeServerReceiptItems(dbItems1));

        // Verify zero extra DB calls when server response already includes items
        let fallbackCalls = 0;
        const countingClient = {
            from() {
                fallbackCalls += 1;
                return client.from('business_receipts');
            },
        };
        const regAuthReceipt = await resolveAuthoritativeIssuedReceipt(countingClient, resReg.data, {
            shop: { id: shopId, shop_name: 'London Fix Studio', currency: 'GBP' },
            requestBody: regBody,
        });
        assert.equal(fallbackCalls, 0, 'Must not make extra DB query when server response includes items');
        assert.deepEqual(regAuthReceipt.receipt_items, resReg.data.items);
        assert.equal(regAuthReceipt.items_unloaded, false);

        // 2. Quick POS issue with identical items (walk-in) -> identical items & totals
        const idem2 = `qpos_${crypto.randomUUID()}`;
        const qposBody = {
            shop_id: shopId,
            location_id: mainLocId,
            idempotency_key: idem2,
            purchase_date: nowIso,
            payment_method: 'card',
            pos_terminal_id: posId,
            walk_in: true,
            items: complexItems,
        };
        const resQpos = await invoke(owner, qposBody);
        assert.equal(resQpos.status, 200, JSON.stringify(resQpos.data));
        assert.deepEqual(resQpos.data.items, resReg.data.items, 'Quick POS and Regular POS must produce identical authoritative items');
        assert.equal(resQpos.data.net_total, resReg.data.net_total);
        assert.equal(resQpos.data.vat_amount, resReg.data.vat_amount);
        assert.equal(resQpos.data.gross_total, resReg.data.gross_total);

        // 3. Idempotent replay with DIFFERENT incoming items & email must return ORIGINAL saved items & not re-send email
        const mutatedReplayBody = {
            ...regBody,
            customer_email: 'attacker-or-new@test.local',
            payment_method: 'cash',
            items: [{ item_name: 'MUTATED ITEM', qty: 99, unit_price: 999, vat_rate: 0, warranty_months: 0, discount: 0, category: 'other' }],
        };
        const resReplay = await invoke(owner, mutatedReplayBody);
        assert.equal(resReplay.status, 200, JSON.stringify(resReplay.data));
        assert.equal(resReplay.data.idempotent_replay, true);
        assert.equal(resReplay.data.id, resReg.data.id);
        assert.equal(resReplay.data.fiscal_hash, resReg.data.fiscal_hash);
        assert.equal(resReplay.data.customer_email, 'buyer1@test.local');
        assert.equal(resReplay.data.payment_method, 'card');
        assert.deepEqual(resReplay.data.items, resReg.data.items, 'Replay must return saved DB items, never mutated payload items');
        assert.equal(emailSendCount, 1, 'Idempotent replay must NOT re-send email or consume quota');

        // 4. Timeout recovery via PUT with same idempotency_key returns saved receipt + saved items
        const resPutRecover = await invoke(owner, { shop_id: shopId, idempotency_key: idem1 }, 'PUT');
        assert.equal(resPutRecover.status, 200, JSON.stringify(resPutRecover.data));
        assert.equal(resPutRecover.data.id, resReg.data.id);
        assert.equal(resPutRecover.data.idempotent_replay, true);
        assert.deepEqual(resPutRecover.data.items, resReg.data.items);
        assert.equal(emailSendCount, 1, 'PUT recovery must NOT re-send email');

        // 5. Hidden contacts location -> phone & email stay strictly null even if live shop/location objects have contacts
        const idemHidden = `hid_${crypto.randomUUID()}`;
        const resHidden = await invoke(owner, {
            shop_id: shopId,
            location_id: hiddenLocId,
            idempotency_key: idemHidden,
            purchase_date: nowIso,
            payment_method: 'cash',
            pos_terminal_id: null,
            walk_in: true,
            items: [{ item_name: 'Repair', qty: 1, unit_price: 50, vat_rate: 20, warranty_months: 3, discount: 0, category: 'other' }],
        });
        assert.equal(resHidden.status, 200, JSON.stringify(resHidden.data));
        assert.equal(resHidden.data.location_phone, null);
        assert.equal(resHidden.data.location_email, null);
        assert.equal(resHidden.data.seller_snapshot.location.phone, null);
        assert.equal(resHidden.data.seller_snapshot.location.email, null);

        const hiddenAuth = await resolveAuthoritativeIssuedReceipt(countingClient, resHidden.data, {
            shop: { id: shopId, shop_name: 'NEW LIVE NAME', address: 'NEW LIVE ADDR', contact_phone: '+44999', contact_email: 'live@new.test', currency: 'GBP' },
            location: { id: hiddenLocId, contact_phone: '+44888', contact_email: 'loc@new.test' },
        });
        assert.equal(hiddenAuth.location_phone, null, 'Hidden phone must never be replaced by live shop/location phone');
        assert.equal(hiddenAuth.location_email, null, 'Hidden email must never be replaced by live shop/location email');
        assert.equal(hiddenAuth.shop_name, 'London Fix Studio', 'Historical shop_name must not be overwritten by live settings');
        assert.equal(hiddenAuth.address, '22 Soho Sq, London', 'Historical seller_snapshot address must not be overwritten by live settings');

        // 6. Staff roles: Manager & Cashier issuance
        const resManager = await invoke(manager, {
            shop_id: shopId, location_id: mainLocId, idempotency_key: `mgr_${crypto.randomUUID()}`,
            purchase_date: nowIso, payment_method: 'card', pos_terminal_id: posId, walk_in: true,
            items: [{ item_name: 'Glass', qty: 1, unit_price: 25, vat_rate: 20, warranty_months: 1, discount: 0, category: 'other' }],
        });
        assert.equal(resManager.status, 200, JSON.stringify(resManager.data));
        assert.equal(resManager.data.issued_by_role, 'manager');
        assert.equal(resManager.data.issued_by_name, 'Alex Manager');
        assert.equal(resManager.data.items.length, 1);

        const resCashier = await invoke(cashier, {
            shop_id: shopId, location_id: mainLocId, idempotency_key: `csh_${crypto.randomUUID()}`,
            purchase_date: nowIso, payment_method: 'cash', pos_terminal_id: posId, walk_in: true,
            items: [{ item_name: 'Case', qty: 2, unit_price: 10, vat_rate: 20, warranty_months: 0, discount: 0, category: 'other' }],
        });
        assert.equal(resCashier.status, 200, JSON.stringify(resCashier.data));
        assert.equal(resCashier.data.issued_by_role, 'cashier');
        assert.equal(resCashier.data.issued_by_name, 'Sam Cashier');
        assert.equal(resCashier.data.items.length, 1);

        // 7. Shop settings changed AFTER issuance -> re-opened & replayed receipt keeps historical seller_snapshot
        await db.query(
            `UPDATE public.shops SET shop_name='Renamed Shop Ltd', address='99 New Rd', contact_phone='+441111111111', contact_email='new@renamed.test' WHERE id=$1`,
            [shopId]
        );
        const resReplayAfterEdit = await invoke(owner, { shop_id: shopId, idempotency_key: idem1 }, 'PUT');
        assert.equal(resReplayAfterEdit.status, 200);
        assert.equal(resReplayAfterEdit.data.shop_name, 'London Fix Studio');
        assert.equal(resReplayAfterEdit.data.address, '10 Baker St, London');
        assert.equal(resReplayAfterEdit.data.seller_snapshot.business.name, 'London Fix Studio');
        assert.deepEqual(resReplayAfterEdit.data.items, resReg.data.items);

        // 8. Backward compatibility: new frontend talking to OLD server (omits `items`) -> 1 read-only DB fetch recovers exact items
        const oldServerPayload = { ...resReg.data };
        delete oldServerPayload.items;
        let oldServerFallbackCalls = 0;
        const fallbackClient = {
            from(tbl) {
                oldServerFallbackCalls += 1;
                return client.from(tbl);
            },
        };
        const recoveredFromOldServer = await resolveAuthoritativeIssuedReceipt(fallbackClient, oldServerPayload, {
            shop: { id: shopId, shop_name: 'Renamed Shop Ltd', currency: 'GBP' },
        });
        assert.equal(oldServerFallbackCalls, 1, 'Old server response without items must trigger exactly one read-only DB lookup');
        assert.equal(recoveredFromOldServer.items_unloaded, false);
        assert.deepEqual(recoveredFromOldServer.receipt_items, resReg.data.items);

        // 9. Old server + fallback DB error -> preserves confirmed receipt metadata without faking items
        const failingClient = {
            from() {
                return {
                    select() { return this; },
                    eq() { return this; },
                    async maybeSingle() { return { data: null, error: { message: 'network_down' } }; },
                };
            },
        };
        const degraded = await resolveAuthoritativeIssuedReceipt(failingClient, oldServerPayload, {
            shop: { id: shopId, shop_name: 'London Fix Studio', currency: 'GBP' },
        });
        assert.equal(degraded.id, resReg.data.id);
        assert.equal(degraded.gross_total, resReg.data.gross_total);
        assert.equal(degraded.items_unloaded, true);
        assert.deepEqual(degraded.receipt_items, []);

        // 10. Legacy receipt without seller_snapshot (sig_version = 2)
        const legacyReceipt = buildAuthoritativeIssuedReceipt({
            id: 'legacy-1',
            receipt_number: 100001,
            sig_version: 2,
            seller_snapshot: null,
            location_phone: null,
            location_email: null,
            shop_name: 'Old Shop',
            address: '1 Old St',
            currency: 'EUR',
            net_total: 10,
            vat_amount: 2,
            gross_total: 12,
            status: 'verified',
            items: [{ item_name: 'Legacy Part', qty: 1, unit_price: 10, vat_rate: 20, discount_rate: 0, net_total: 10, vat_amount: 2, gross_total: 12, warranty_months: 12, warranty_days: 0, sort_order: 0 }],
        }, {
            shop: { id: shopId, shop_name: 'Renamed Shop Ltd', contact_phone: '+44999', contact_email: 'leak@test' },
        });
        assert.equal(legacyReceipt.sig_version, 2);
        assert.equal(legacyReceipt.seller_snapshot, null);
        assert.equal(legacyReceipt.location_phone, null);
        assert.equal(legacyReceipt.location_email, null);
        assert.equal(legacyReceipt.shop_name, 'Old Shop');
        assert.equal(legacyReceipt.receipt_items.length, 1);

        // 11. P1 Regression: internal RPC idempotent_replay=true with controlled read errors
        const countReceipts = async () => Number((await db.query('SELECT count(*)::int AS c FROM public.business_receipts WHERE shop_id=$1', [shopId])).rows[0].c);
        const receiptCountBeforeP1 = await countReceipts();
        const emailCountBeforeP1 = emailSendCount;

        // 11a. Fast-path misses (concurrent commit), RPC returns idempotent_replay=true,
        // first SELECT (by key) fails, second SELECT (by id) succeeds -> returns original saved items, 0 emails, 0 new rows.
        faults.skipFastPathOnce = true;
        faults.failByKeyOnce = true;
        const resP1FallbackById = await invoke(owner, mutatedReplayBody);
        assert.equal(resP1FallbackById.status, 200, JSON.stringify(resP1FallbackById.data));
        assert.equal(resP1FallbackById.data.idempotent_replay, true);
        assert.equal(resP1FallbackById.data.id, resReg.data.id);
        assert.equal(resP1FallbackById.data.gross_total, resReg.data.gross_total);
        assert.deepEqual(resP1FallbackById.data.items, resReg.data.items, 'Fallback-by-id must return original saved items, never mutated payload');
        assert.equal(emailSendCount, emailCountBeforeP1, 'Must NOT send email on internal RPC replay');
        assert.equal(await countReceipts(), receiptCountBeforeP1, 'Must NOT create duplicate receipt row');

        // 11b. Fast-path misses, RPC returns idempotent_replay=true, BOTH SELECTs fail ->
        // MUST fail closed with 503 issue_unknown, NEVER fall through to sendReceiptEmailWithQuota or buildFreshIssueResponse!
        faults.skipFastPathOnce = true;
        faults.failByKeyOnce = true;
        faults.failByIdOnce = true;
        const resP1BothFail = await invoke(owner, mutatedReplayBody);
        assert.equal(resP1BothFail.status, 503, JSON.stringify(resP1BothFail.data));
        assert.equal(resP1BothFail.data.error, 'issue_unknown');
        assert.equal(emailSendCount, emailCountBeforeP1, 'Both-SELECT-fail must NOT send email or consume quota');
        assert.equal(await countReceipts(), receiptCountBeforeP1, 'Both-SELECT-fail must NOT create duplicate receipt');

        // 11c. Saved receipt exists, but receipt_items read fails transiently -> 503 issue_unknown, 0 emails
        faults.omitEmbeddedItemsOnce = true;
        faults.failReceiptItemsSelectOnce = true;
        const resP1ItemsFail = await invoke(owner, mutatedReplayBody);
        assert.equal(resP1ItemsFail.status, 503, JSON.stringify(resP1ItemsFail.data));
        assert.equal(resP1ItemsFail.data.error, 'issue_unknown');
        assert.equal(emailSendCount, emailCountBeforeP1, 'Unreadable receipt_items must NOT trigger email');

        // 11d. Subsequent recovery attempt succeeds and returns the exact original saved document & items
        const resP1Recovered = await invoke(owner, mutatedReplayBody);
        assert.equal(resP1Recovered.status, 200, JSON.stringify(resP1Recovered.data));
        assert.equal(resP1Recovered.data.idempotent_replay, true);
        assert.equal(resP1Recovered.data.id, resReg.data.id);
        assert.deepEqual(resP1Recovered.data.items, resReg.data.items);
        assert.equal(emailSendCount, emailCountBeforeP1);
        assert.equal(await countReceipts(), receiptCountBeforeP1);

        // 12. P2 Regression: PDF preparation & unloaded-items guards
        const liveShopStub = { id: shopId, shop_name: 'London Fix Studio', currency: 'GBP' };

        // 12a. Valid receipt with items -> ok, 0 extra DB calls
        let pdfDbCalls = 0;
        const countingPdfClient = {
            from(tbl) {
                pdfDbCalls += 1;
                return client.from(tbl);
            },
        };
        const pdfOk = await prepareReceiptForPdfDownload(countingPdfClient, regAuthReceipt, liveShopStub);
        assert.equal(pdfOk.ok, true);
        assert.equal(pdfDbCalls, 0);

        // 12b. Degraded receipt (items_unloaded: true) + network error on retry -> blocked, PDF generator NOT called
        const degradedCopy = { ...degraded, receipt_items: [] };
        const pdfBlockedNet = await prepareReceiptForPdfDownload(failingClient, degradedCopy, liveShopStub);
        assert.equal(pdfBlockedNet.ok, false);
        assert.equal(pdfBlockedNet.reason, 'items_unloaded');
        assert.throws(
            () => buildReceiptCard(degradedCopy, liveShopStub),
            (err) => err?.code === 'RECEIPT_ITEMS_UNLOADED',
            'buildReceiptCard must refuse to generate fallback shop-name row when items_unloaded === true'
        );

        // 12c. Degraded receipt (items_unloaded: true) + DB returns empty receipt_items[] -> still blocked
        const emptyItemsClient = {
            from() {
                return {
                    select() { return this; },
                    eq() { return this; },
                    async maybeSingle() { return { data: { ...oldServerPayload, receipt_items: [] }, error: null }; },
                };
            },
        };
        const pdfBlockedEmpty = await prepareReceiptForPdfDownload(emptyItemsClient, degradedCopy, liveShopStub);
        assert.equal(pdfBlockedEmpty.ok, false);
        assert.equal(pdfBlockedEmpty.reason, 'items_unloaded');

        // 12d. Connection recovers -> retry loads saved items, clears items_unloaded, allows PDF (0 duplicate receipts/emails)
        const pdfRecovered = await prepareReceiptForPdfDownload(countingPdfClient, degradedCopy, liveShopStub);
        assert.equal(pdfRecovered.ok, true);
        assert.equal(pdfDbCalls, 1);
        assert.equal(degradedCopy.items_unloaded, false);
        assert.deepEqual(degradedCopy.receipt_items, resReg.data.items);
        assert.equal(emailSendCount, emailCountBeforeP1);
        assert.equal(await countReceipts(), receiptCountBeforeP1);

        // 12e. Genuine historical legacy receipt without line items (items_unloaded !== true) -> still allowed
        const legacyNoItems = { id: null, receipt_number: 100002, sig_version: 1, net_total: 20, vat_amount: 0, gross_total: 20, receipt_items: [] };
        const pdfLegacy = await prepareReceiptForPdfDownload(failingClient, legacyNoItems, liveShopStub);
        assert.equal(pdfLegacy.ok, true);

        // 12f. Localization parity for pdf_items_temporarily_unavailable across all 6 languages (business + dashboard)
        for (const lang of ['en', 'ru', 'de', 'es', 'et', 'fr']) {
            const bizDict = JSON.parse(readFileSync(`i18n/${lang}/business.json`, 'utf8'));
            const dashDict = JSON.parse(readFileSync(`i18n/${lang}/dashboard.json`, 'utf8'));
            assert.ok(bizDict.pdf_items_temporarily_unavailable, `${lang}/business.json missing pdf_items_temporarily_unavailable`);
            assert.ok(dashDict.pdf_items_temporarily_unavailable, `${lang}/dashboard.json missing pdf_items_temporarily_unavailable`);
        }

        // 13. Static guards: Regular POS and Quick POS must not reconstruct receipt_items from cart/form
        const cashierSrc = readFileSync('js/business-cashier.js', 'utf8');
        assert.match(cashierSrc, /resolveAuthoritativeIssuedReceipt\(/);
        assert.ok(!cashierSrc.includes('receipt_items: reqItems.map('), 'business-cashier.js must not reconstruct receipt_items from reqItems');

        const qposSrc = readFileSync('js/business-quick-pos.js', 'utf8');
        assert.match(qposSrc, /resolveAuthoritativeIssuedReceipt\(/);
        assert.ok(!qposSrc.includes('const builtItems = cartSnapshot.map('), 'business-quick-pos.js must not reconstruct builtItems from cartSnapshot');

        const panelSrc = readFileSync('js/business-panel.js', 'utf8');
        assert.match(panelSrc, /prepareReceiptForPdfDownload\(/, 'handleDownloadBizPdf must guard via prepareReceiptForPdfDownload');

        const genSrc = readFileSync('js/receipt-generator.js', 'utf8');
        assert.match(genSrc, /receipt\?\.items_unloaded === true/, 'downloadReceiptPDF must guard against items_unloaded');

        // 14. 4.2.22: Two identical-name services with SKUs A01/A02 + manual item without SKU remain distinguishable
        // via authoritative response and DB storage, while serial_number stays untouched.
        const skuPayloadItems = [
            { item_name: 'Service A', item_kind: 'service', sku: 'A01', qty: 1, unit_price: 120, vat_rate: 0, discount: 0, warranty_months: 0, warranty_days: 0 },
            { item_name: 'Service A', item_kind: 'service', sku: 'A02', qty: 1, unit_price: 120, vat_rate: 0, discount: 0, warranty_months: 0, warranty_days: 0 },
            { item_name: 'Manual Service', item_kind: 'service', qty: 1, unit_price: 40, vat_rate: 0, discount: 0, warranty_months: 0, warranty_days: 0 },
        ];
        const resSku = await invoke(owner, {
            shop_id: shopId,
            location_id: mainLocId,
            idempotency_key: `sku4222_${crypto.randomUUID()}`,
            purchase_date: nowIso,
            payment_method: 'card',
            pos_terminal_id: posId,
            walk_in: true,
            items: skuPayloadItems,
        });
        assert.equal(resSku.status, 200, JSON.stringify(resSku.data));
        assert.equal(resSku.data.items.length, 3);
        assert.equal(resSku.data.items[0].item_name, 'Service A');
        assert.equal(resSku.data.items[0].sku, 'A01');
        assert.equal(resSku.data.items[0].serial_number, null);
        assert.equal(resSku.data.items[1].item_name, 'Service A');
        assert.equal(resSku.data.items[1].sku, 'A02');
        assert.equal(resSku.data.items[1].serial_number, null);
        assert.equal(resSku.data.items[2].item_name, 'Manual Service');
        assert.equal(resSku.data.items[2].sku, null);
        assert.equal(resSku.data.items[2].serial_number, null);
    } finally {
        await db.exec('ROLLBACK');
    }
}
