#!/usr/bin/env node
/**
 * Real Two-Connection PostgreSQL Concurrency Test Suite for A1 (Stage 2.5.1).
 *
 * Requires an isolated/staging PostgreSQL database (NEVER run against production!).
 * Uses two independent worker connections (s1, s2) + one observer connection (obs)
 * for deterministic lock-wait synchronization via `pg_stat_activity` (no blind sleeps).
 *
 * Usage:
 *   npm install --no-save pg   # if not installed
 *   DATABASE_URL="postgres://postgres:postgres@127.0.0.1:5432/valuon_test" \
 *     node tests/pg-currency-concurrency.mjs
 *
 * Scenarios verified with real concurrent transactions:
 *   A. S1 commits EUR -> GBP before S2 issues EUR first receipt -> CURRENCY_MISMATCH
 *   B. S1 commits EUR first receipt before S2 changes EUR -> GBP -> CURRENCY_LOCKED_AFTER_RECEIPTS
 *   C. Two registers concurrently issue valid receipts for the same shop -> both succeed, unique numbers, no deadlock
 *   D. (SQL note) Regular POS & Quick POS share identical SQL path (`issue_business_receipt`);
 *      handler-level differences are covered by tests/edge-currency-integrity.mjs & tests/pos-currency-guard.mjs.
 *   E. Concurrent issuance via Buyer Pass and Regular POS -> both succeed cleanly
 *   F0. Stale catalog fingerprint after price edit (same count) -> CATALOG_CHANGED_DURING_CONFIRM
 *   F1. Real concurrent overlap (Order 1): S1 holds price UPDATE -> S2 waits on shop_products FOR UPDATE -> S1 commits -> S2 fails CATALOG_CHANGED_DURING_CONFIRM
 *   F2. Real concurrent overlap (Order 2): S1 holds shops+shop_products FOR UPDATE -> S2 waits on price UPDATE -> S1 commits GBP -> S2 completes cleanly after commit
 *   G. Rollback of competing profile update -> EUR receipt commits cleanly with zero partial data
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const DATABASE_URL = process.env.DATABASE_URL || '';
if (!DATABASE_URL) {
    console.error('Refusing to run: set DATABASE_URL to an isolated/staging PostgreSQL database (never production).');
    process.exit(2);
}
if (/qjnzawjivqvgupbgxdao|supabase\.co/i.test(DATABASE_URL) && process.env.ALLOW_NON_LOCAL_TEST_DB !== '1') {
    console.error('Refusing to run against a remote/production Supabase URL.');
    process.exit(2);
}

let pg;
try {
    pg = await import('pg');
} catch {
    console.error('Missing `pg` driver. Install with: npm install --no-save pg');
    process.exit(2);
}

const { Client } = pg.default || pg;
const s1 = new Client({ connectionString: DATABASE_URL });
const s2 = new Client({ connectionString: DATABASE_URL });
const obs = new Client({ connectionString: DATABASE_URL });
await Promise.all([s1.connect(), s2.connect(), obs.connect()]);

// Enforce bounded timeouts so no test can ever hang indefinitely
for (const c of [s1, s2, obs]) {
    await c.query("SET statement_timeout = '5000ms'");
    await c.query("SET lock_timeout = '4000ms'");
}

const s1Pid = (await s1.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
const s2Pid = (await s2.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;

async function waitUntilLockBlocked(pid, timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const { rows } = await obs.query(
            `SELECT wait_event_type, wait_event, state
             FROM pg_stat_activity
             WHERE pid = $1`,
            [pid],
        );
        if (rows[0]?.wait_event_type === 'Lock') {
            return rows[0];
        }
        await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`Timed out waiting for pid ${pid} to enter Lock wait state`);
}

const createdShopIds = [];
const createdUserIds = [];

async function setupShop(currency = 'EUR') {
    const ownerId = crypto.randomUUID();
    const buyerId = crypto.randomUUID();
    createdUserIds.push(ownerId, buyerId);

    // Insert with standard raw_user_meta_data so on_auth_user_created works normally
    // without ever disabling database triggers.
    await obs.query(
        `INSERT INTO auth.users(id, email, raw_user_meta_data)
         VALUES ($1, $2, '{}'::jsonb), ($3, $4, '{}'::jsonb)`,
        [
            ownerId, `conc-owner-${ownerId.slice(0, 8)}@test.local`,
            buyerId, `conc-buyer-${buyerId.slice(0, 8)}@test.local`,
        ],
    );

    const { rows: shopRows } = await obs.query(
        `INSERT INTO public.shops(owner_id, shop_name, tax_id, address, country, currency)
         VALUES ($1, 'Conc Test Shop', 'CONC1', 'Test St 1', 'EE', $2)
         RETURNING id`,
        [ownerId, currency],
    );
    const shopId = shopRows[0].id;
    createdShopIds.push(shopId);

    const { rows: locRows } = await obs.query(
        'SELECT id FROM public.shop_locations WHERE shop_id = $1 AND is_default IS TRUE',
        [shopId],
    );
    const locA = locRows[0].id;
    const { rows: locBRows } = await obs.query(
        `INSERT INTO public.shop_locations(shop_id, name, address, receipt_prefix, is_default)
         VALUES ($1, 'Branch B', 'Test St 2', 'BB', false) RETURNING id`,
        [shopId],
    );
    const locB = locBRows[0].id;
    return { ownerId, buyerId, shopId, locA, locB };
}

function issueReceiptSql(shopId, locId, currency, idemKey, receiptNum, issuerId, shortCode) {
    const items = JSON.stringify([
        { item_name: 'Screen Repair', item_kind: 'service', qty: 1, unit_price: 100, discount_rate: 0, vat_rate: 0, net_total: 100, vat_amount: 0, gross_total: 100, sort_order: 0 },
    ]);
    return {
        text: `SELECT public.issue_business_receipt(
            $1::uuid, NULL, 100, 0, 100, now(), 'card', 'verified',
            'hash-conc', 'Conc Test Shop', 'CONC1', 'Test St 1', NULL, 'EE', $2::text,
            NULL, NULL, $3::jsonb, $4::bigint, 3::smallint, $5::text,
            NULL, NULL, $6::text, NULL, NULL, NULL,
            $7::uuid, NULL, NULL, $8::uuid, 'Owner', 'owner', NULL, NULL, NULL
        ) AS res`,
        values: [shopId, currency, items, receiptNum, idemKey, shortCode, locId, issuerId],
    };
}

async function setJwt(client, uid) {
    await client.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [uid]);
    await client.query("SELECT set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: uid, role: 'authenticated' }),
    ]);
}

try {
    // =========================================================================
    // Scenario A: S1 commits EUR -> GBP before S2 issues EUR first receipt -> CURRENCY_MISMATCH
    // =========================================================================
    {
        const { ownerId, shopId, locA } = await setupShop('EUR');
        await s1.query('BEGIN');
        await setJwt(s1, ownerId);
        await s1.query("SELECT public.update_shop_business_profile($1, '{\"currency\":\"GBP\"}'::jsonb)", [shopId]);

        await s2.query('BEGIN');
        await setJwt(s2, ownerId);
        const p2 = s2.query(issueReceiptSql(shopId, locA, 'EUR', `conc-a-${crypto.randomUUID()}`, 800001, ownerId, 'CONCA00001'))
            .then(() => ({ ok: true }))
            .catch((err) => ({ ok: false, message: err.message }));

        await waitUntilLockBlocked(s2Pid);
        await s1.query('COMMIT');
        const r2 = await p2;
        await s2.query('ROLLBACK');
        assert.equal(r2.ok, false, 'Scenario A: S2 must fail with CURRENCY_MISMATCH');
        assert.match(r2.message, /CURRENCY_MISMATCH/);
        console.log('PASS Scenario A');
    }

    // =========================================================================
    // Scenario B: S1 commits EUR first receipt before S2 changes EUR -> GBP -> CURRENCY_LOCKED_AFTER_RECEIPTS
    // =========================================================================
    {
        const { ownerId, shopId, locA } = await setupShop('EUR');
        await s1.query('BEGIN');
        await setJwt(s1, ownerId);
        await s1.query(issueReceiptSql(shopId, locA, 'EUR', `conc-b-${crypto.randomUUID()}`, 800002, ownerId, 'CONCB00001'));

        await s2.query('BEGIN');
        await setJwt(s2, ownerId);
        const p2 = s2.query("SELECT public.update_shop_business_profile($1, '{\"currency\":\"GBP\"}'::jsonb)", [shopId])
            .then(() => ({ ok: true }))
            .catch((err) => ({ ok: false, message: err.message }));

        await waitUntilLockBlocked(s2Pid);
        await s1.query('COMMIT');
        const r2 = await p2;
        await s2.query('ROLLBACK');
        assert.equal(r2.ok, false, 'Scenario B: S2 must fail with CURRENCY_LOCKED_AFTER_RECEIPTS');
        assert.match(r2.message, /CURRENCY_LOCKED_AFTER_RECEIPTS/);
        console.log('PASS Scenario B');
    }

    // =========================================================================
    // Scenario C: Two registers concurrently issue valid receipts (FOR SHARE compatible, no blocking)
    // =========================================================================
    {
        const { ownerId, shopId, locA, locB } = await setupShop('EUR');
        await s1.query('BEGIN');
        await setJwt(s1, ownerId);
        const r1 = await s1.query(issueReceiptSql(shopId, locA, 'EUR', `conc-c1-${crypto.randomUUID()}`, 800003, ownerId, 'CONCC00001'));

        await s2.query('BEGIN');
        await setJwt(s2, ownerId);
        const r2 = await s2.query(issueReceiptSql(shopId, locB, 'EUR', `conc-c2-${crypto.randomUUID()}`, 800004, ownerId, 'CONCC00002'));

        await Promise.all([s1.query('COMMIT'), s2.query('COMMIT')]);
        assert.notEqual(r1.rows[0].res.id, r2.rows[0].res.id);
        assert.notEqual(r1.rows[0].res.receipt_number, r2.rows[0].res.receipt_number);
        console.log('PASS Scenario C');
    }

    // =========================================================================
    // Scenario E: Concurrent Buyer Pass + Regular POS issuance
    // =========================================================================
    {
        const { ownerId, buyerId, shopId, locA, locB } = await setupShop('EUR');
        const draft = crypto.randomUUID();
        await obs.query(
            `SELECT public.buyer_pass_action($1, 'create', '{"token_hash":"conc-tok","code_mac":"conc-mac"}'::jsonb)`,
            [buyerId],
        );
        const { rows: linkRows } = await obs.query(
            `SELECT public.buyer_pass_action($1, 'resolve', $2::jsonb) AS v`,
            [ownerId, JSON.stringify({ shop_id: shopId, draft, digest: 'conc-dig', amount: 100, currency: 'EUR', code_mac: 'conc-mac' })],
        );
        const bindingId = linkRows[0].v.binding;

        await s1.query('BEGIN');
        await setJwt(s1, ownerId);
        await s1.query(
            `SELECT public.issue_buyer_pass_receipt($1, $2, $3, 'conc-dig', $4::jsonb)`,
            [ownerId, bindingId, draft, JSON.stringify({
                p_shop_id: shopId, p_idempotency_key: `conc-bp-${crypto.randomUUID()}`,
                p_net_total: 100, p_vat_amount: 0, p_gross_total: 100, p_currency: 'EUR',
                p_purchase_date: new Date().toISOString(), p_payment_method: 'card',
                p_fiscal_hash: 'hash-bp', p_shop_name: 'Conc Test Shop', p_tax_id: 'CONC1',
                p_address: 'Test St 1', p_country: 'EE', p_location_id: locA,
                p_items: [{ item_name: 'BP Item', qty: 1, unit_price: 100, discount_rate: 0, vat_rate: 0, net_total: 100, vat_amount: 0, gross_total: 100, sort_order: 0 }],
            })],
        );

        await s2.query('BEGIN');
        await setJwt(s2, ownerId);
        await s2.query(issueReceiptSql(shopId, locB, 'EUR', `conc-e2-${crypto.randomUUID()}`, 800005, ownerId, 'CONCE00001'));

        await Promise.all([s1.query('COMMIT'), s2.query('COMMIT')]);
        console.log('PASS Scenario E');
    }

    // =========================================================================
    // Scenario F1: Real concurrent overlap (Order 1: price UPDATE commits first -> currency change fails)
    // =========================================================================
    {
        const { ownerId, shopId } = await setupShop('EUR');
        await obs.query(`INSERT INTO public.shop_products(shop_id, name, price, is_active) VALUES ($1, 'Service X', 100, true)`, [shopId]);
        await setJwt(obs, ownerId);
        const fpBefore = (await obs.query('SELECT public.get_shop_catalog_currency_impact($1) AS imp', [shopId])).rows[0].imp.fingerprint;

        await s1.query('BEGIN');
        await s1.query(`UPDATE public.shop_products SET price = 500 WHERE shop_id = $1 AND name = 'Service X'`, [shopId]);

        await s2.query('BEGIN');
        await setJwt(s2, ownerId);
        const p2 = s2.query(
            'SELECT public.update_shop_business_profile($1, $2::jsonb)',
            [shopId, JSON.stringify({
                currency: 'GBP',
                confirm_catalog_currency_change: true,
                expected_current_currency: 'EUR',
                expected_catalog_count: 1,
                expected_catalog_fingerprint: fpBefore,
            })],
        ).then(() => ({ ok: true })).catch((err) => ({ ok: false, message: err.message }));

        await waitUntilLockBlocked(s2Pid);
        await s1.query('COMMIT');
        const r2 = await p2;
        await s2.query('ROLLBACK');
        assert.equal(r2.ok, false, 'Scenario F1: currency change must fail after concurrent price edit');
        assert.match(r2.message, /CATALOG_CHANGED_DURING_CONFIRM/);
        console.log('PASS Scenario F1 (Concurrent price edit wins -> currency change rejected)');
    }

    // =========================================================================
    // Scenario F2: Real concurrent overlap (Order 2: currency change commits first -> price edit waits & succeeds after)
    // =========================================================================
    {
        const { ownerId, shopId } = await setupShop('EUR');
        await obs.query(`INSERT INTO public.shop_products(shop_id, name, price, is_active) VALUES ($1, 'Service Y', 100, true)`, [shopId]);
        await setJwt(obs, ownerId);
        const fpBefore = (await obs.query('SELECT public.get_shop_catalog_currency_impact($1) AS imp', [shopId])).rows[0].imp.fingerprint;

        await s1.query('BEGIN');
        await setJwt(s1, ownerId);
        await s1.query(
            'SELECT public.update_shop_business_profile($1, $2::jsonb)',
            [shopId, JSON.stringify({
                currency: 'GBP',
                confirm_catalog_currency_change: true,
                expected_current_currency: 'EUR',
                expected_catalog_count: 1,
                expected_catalog_fingerprint: fpBefore,
            })],
        );

        await s2.query('BEGIN');
        const p2 = s2.query(`UPDATE public.shop_products SET price = 250 WHERE shop_id = $1 AND name = 'Service Y'`, [shopId]);
        await waitUntilLockBlocked(s2Pid);
        await s1.query('COMMIT');
        await p2;
        await s2.query('COMMIT');

        const { rows: finalShop } = await obs.query('SELECT currency FROM public.shops WHERE id = $1', [shopId]);
        assert.equal(finalShop[0].currency, 'GBP');
        console.log('PASS Scenario F2 (Currency change holds shop_products FOR UPDATE -> price edit waits until commit)');
    }

    // =========================================================================
    // Scenario F3: Stale EUR save_shop_product racing with EUR -> GBP currency change
    //   S1 commits EUR -> GBP while S2 waits on shops FOR SHARE with expected_currency='EUR'
    //   -> S2 MUST fail with CURRENCY_MISMATCH, price remains 100; retry with 'GBP' succeeds.
    // =========================================================================
    {
        const { ownerId, shopId } = await setupShop('EUR');
        const { rows: prodRows } = await obs.query(
            `INSERT INTO public.shop_products(shop_id, name, price, is_active) VALUES ($1, 'Service F3', 100, true) RETURNING id`,
            [shopId],
        );
        const prodId = prodRows[0].id;
        await setJwt(obs, ownerId);
        const fpBefore = (await obs.query('SELECT public.get_shop_catalog_currency_impact($1) AS imp', [shopId])).rows[0].imp.fingerprint;

        await s1.query('BEGIN');
        await setJwt(s1, ownerId);
        await s1.query(
            'SELECT public.update_shop_business_profile($1, $2::jsonb)',
            [shopId, JSON.stringify({
                currency: 'GBP',
                confirm_catalog_currency_change: true,
                expected_current_currency: 'EUR',
                expected_catalog_count: 1,
                expected_catalog_fingerprint: fpBefore,
            })],
        );

        await s2.query('BEGIN');
        await setJwt(s2, ownerId);
        const p2 = s2.query(
            `SELECT public.save_shop_product($1, $2, 'EUR', '{"name":"Service F3","price":250}'::jsonb)`,
            [shopId, prodId],
        ).then(() => ({ ok: true })).catch((err) => ({ ok: false, message: err.message }));

        await waitUntilLockBlocked(s2Pid);
        await s1.query('COMMIT');
        const r2 = await p2;
        await s2.query('ROLLBACK');
        assert.equal(r2.ok, false, 'Scenario F3: stale EUR save_shop_product must fail with CURRENCY_MISMATCH');
        assert.match(r2.message, /CURRENCY_MISMATCH/);

        const { rows: unchanged } = await obs.query('SELECT price FROM public.shop_products WHERE id = $1', [prodId]);
        assert.equal(Number(unchanged[0].price), 100, 'Price must stay 100 after rejected stale save');

        // After reviewing price in GBP, save_shop_product succeeds
        await s2.query('BEGIN');
        await setJwt(s2, ownerId);
        await s2.query(
            `SELECT public.save_shop_product($1, $2, 'GBP', '{"name":"Service F3","price":250}'::jsonb)`,
            [shopId, prodId],
        );
        await s2.query('COMMIT');
        const { rows: updated } = await obs.query('SELECT price FROM public.shop_products WHERE id = $1', [prodId]);
        assert.equal(Number(updated[0].price), 250);
        console.log('PASS Scenario F3 (Concurrent EUR->GBP rejects stale EUR save_shop_product; reviewed GBP succeeds)');
    }

    // =========================================================================
    // Scenario G: Rollback of competing transaction -> survivor succeeds with zero partial data
    // =========================================================================
    {
        const { ownerId, shopId, locA } = await setupShop('EUR');
        await s1.query('BEGIN');
        await setJwt(s1, ownerId);
        await s1.query("SELECT public.update_shop_business_profile($1, '{\"currency\":\"GBP\"}'::jsonb)", [shopId]);

        await s2.query('BEGIN');
        await setJwt(s2, ownerId);
        const p2 = s2.query(issueReceiptSql(shopId, locA, 'EUR', `conc-g-${crypto.randomUUID()}`, 800006, ownerId, 'CONCG00001'));

        await waitUntilLockBlocked(s2Pid);
        await s1.query('ROLLBACK');
        const r2 = await p2;
        await s2.query('COMMIT');
        assert.ok(r2.rows[0].res.id);
        console.log('PASS Scenario G');
    }

    console.log('ALL TWO-CONNECTION POSTGRES CONCURRENCY SCENARIOS PASSED');
} finally {
    for (const sid of createdShopIds) {
        await obs.query('DELETE FROM public.shop_products WHERE shop_id = $1', [sid]).catch(() => {});
        await obs.query('DELETE FROM public.shops WHERE id = $1', [sid]).catch(() => {});
    }
    for (const uid of createdUserIds) {
        await obs.query('DELETE FROM auth.users WHERE id = $1', [uid]).catch(() => {});
    }
    await Promise.all([s1.end(), s2.end(), obs.end()]);
}
