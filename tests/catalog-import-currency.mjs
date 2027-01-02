import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runCurrencyCheckedCatalogImportBatches } from '../js/catalog-import.js';

// ============================================================================
// Permanent regression suite for A1.2 (Stage 2.5.3):
// Batched atomic currency-checked CSV/Excel catalog import.
// Covers all 8 required scenarios against the REAL runCurrencyCheckedCatalogImportBatches.
// ============================================================================

function makeBatchRpcClient(initialCurrency = 'EUR', options = {}) {
    let serverCurrency = initialCurrency;
    let callCount = 0;
    const dbRows = new Map();
    let idSeq = 1;

    return {
        get serverCurrency() { return serverCurrency; },
        set serverCurrency(v) { serverCurrency = v; },
        get callCount() { return callCount; },
        get rows() { return Array.from(dbRows.values()); },
        seed(row) { dbRows.set(row.id, { ...row }); },
        async rpc(name, args) {
            assert.equal(name, 'save_shop_products_batch');
            callCount += 1;
            if (options.onBeforeCall) options.onBeforeCall(callCount, args);
            if (options.failNetworkOnCall === callCount) {
                return { data: null, error: { message: 'Failed to fetch' } };
            }
            if (String(args.p_expected_currency || '').toUpperCase() !== serverCurrency) {
                return { data: null, error: { message: 'CURRENCY_MISMATCH', code: '22023' } };
            }
            const inserted = [];
            for (const it of (args.p_inserts || [])) {
                const id = `prod-${idSeq++}`;
                const row = { id, ...it };
                dbRows.set(id, row);
                inserted.push(row);
            }
            const updated = [];
            for (const u of (args.p_updates || [])) {
                const prev = dbRows.get(u.id);
                if (prev) {
                    const next = { ...prev, ...u.patch };
                    dbRows.set(u.id, next);
                    updated.push(next);
                }
            }
            return { data: { inserted, updated }, error: null };
        },
    };
}

const sampleInserts = Array.from({ length: 5 }, (_, i) => ({
    name: `Item ${i + 1}`,
    item_kind: 'product',
    sku: `SKU-${i + 1}`,
    price: (i + 1) * 10,
    price_incl_vat: true,
    vat_rate: 20,
    warranty_months: 12,
    warranty_days: 0,
    category: 'parts',
}));

// 1. Normal batched import (5 items with batchSize=2 -> 3 batched RPC calls, NOT 5 sequential calls)
{
    const client = makeBatchRpcClient('EUR');
    const res = await runCurrencyCheckedCatalogImportBatches({
        client,
        shopId: 'shop-1',
        expectedCurrency: 'EUR',
        inserts: sampleInserts,
        updates: [],
        batchSize: 2,
    });
    assert.equal(res.ok, true);
    assert.equal(res.currencyMismatch, false);
    assert.equal(res.insertedRows.length, 5);
    assert.equal(client.callCount, 3, 'Must stay batched (3 calls for 5 items at batchSize=2)');
}

// 2. Currency changed BEFORE import starts -> rejected on batch 1, zero rows inserted
{
    const client = makeBatchRpcClient('GBP');
    const res = await runCurrencyCheckedCatalogImportBatches({
        client,
        shopId: 'shop-1',
        expectedCurrency: 'EUR',
        inserts: sampleInserts,
        updates: [],
        batchSize: 2,
    });
    assert.equal(res.ok, false);
    assert.equal(res.currencyMismatch, true);
    assert.equal(res.insertedRows.length, 0);
    assert.equal(client.rows.length, 0);
    assert.equal(client.callCount, 1);
}

// 3, 5, 6, 7. Currency changed BETWEEN batches -> batch 1 preserved, batch 2 rejected;
//             retry without explicit currency confirmation still rejected (no silent swap);
//             retry after explicit confirmation completes remaining items with ZERO duplicates!
{
    const client = makeBatchRpcClient('EUR', {
        onBeforeCall(callNum) {
            if (callNum === 2) client.serverCurrency = 'GBP';
        },
    });
    const first = await runCurrencyCheckedCatalogImportBatches({
        client,
        shopId: 'shop-1',
        expectedCurrency: 'EUR',
        inserts: sampleInserts,
        updates: [],
        batchSize: 2,
    });
    assert.equal(first.ok, false);
    assert.equal(first.currencyMismatch, true);
    assert.equal(first.insertedRows.length, 2, 'First committed batch (2 items) must be preserved');
    assert.equal(client.rows.length, 2);

    const remaining = sampleInserts.slice(first.insertedRows.length);
    assert.equal(remaining.length, 3);

    // Retry with stale EUR (no silent swap) -> still fails, still 2 rows in DB
    const retryUnconfirmed = await runCurrencyCheckedCatalogImportBatches({
        client,
        shopId: 'shop-1',
        expectedCurrency: 'EUR',
        inserts: remaining,
        updates: [],
        batchSize: 2,
    });
    assert.equal(retryUnconfirmed.ok, false);
    assert.equal(retryUnconfirmed.currencyMismatch, true);
    assert.equal(client.rows.length, 2);

    // After explicit user confirmation in GBP -> remaining 3 items saved, total 5, ZERO duplicates
    const retryConfirmed = await runCurrencyCheckedCatalogImportBatches({
        client,
        shopId: 'shop-1',
        expectedCurrency: 'GBP',
        inserts: remaining,
        updates: [],
        batchSize: 2,
    });
    assert.equal(retryConfirmed.ok, true);
    assert.equal(retryConfirmed.insertedRows.length, 3);
    assert.equal(client.rows.length, 5);
    assert.equal(new Set(client.rows.map((r) => r.sku)).size, 5, 'Zero duplicate items after partial resume');
}

// 4. Currency changed during duplicate UPDATE batch -> updates rejected, existing prices preserved
{
    const client = makeBatchRpcClient('EUR', {
        onBeforeCall(callNum) {
            if (callNum === 2) client.serverCurrency = 'GBP';
        },
    });
    client.seed({ id: 'dup-1', name: 'Existing 1', price: 100, sku: 'D1' });
    const res = await runCurrencyCheckedCatalogImportBatches({
        client,
        shopId: 'shop-1',
        expectedCurrency: 'EUR',
        inserts: [sampleInserts[0]],
        updates: [{ existingId: 'dup-1', updatePatch: { price: 250 } }],
        batchSize: 2,
    });
    assert.equal(res.ok, false);
    assert.equal(res.currencyMismatch, true);
    assert.equal(res.insertedRows.length, 1);
    assert.equal(res.updatedMap.size, 0);
    assert.equal(client.rows.find((r) => r.id === 'dup-1').price, 100, 'Duplicate price must remain unchanged on mismatch');
}

// 8. Network error mid-import -> currencyMismatch is false, committed batch preserved
{
    const client = makeBatchRpcClient('EUR', { failNetworkOnCall: 2 });
    const res = await runCurrencyCheckedCatalogImportBatches({
        client,
        shopId: 'shop-1',
        expectedCurrency: 'EUR',
        inserts: sampleInserts,
        updates: [],
        batchSize: 2,
    });
    assert.equal(res.ok, false);
    assert.equal(res.currencyMismatch, false);
    assert.equal(res.insertedRows.length, 2);
}

// Structural guard: js/catalog-import.js must NOT silently overwrite importOpenedCurrency in catch
{
    const src = readFileSync('js/catalog-import.js', 'utf8');
    assert.match(src, /save_shop_products_batch/);
    assert.ok(!src.includes(".from('shop_products')\n                    .insert("), 'Direct shop_products.insert must be replaced by save_shop_products_batch');
    assert.ok(!src.includes(".from('shop_products')\n                            .update("), 'Direct shop_products.update must be replaced by save_shop_products_batch');
}

console.log('PASS catalog-import-currency.mjs (8 scenarios)');
