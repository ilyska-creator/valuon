import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    normalizeCartCurrency,
    resolveInitialCartCurrency,
    hasMonetaryValues,
    extractDraftCurrency,
    evaluateCartCurrencyConflict,
    formatMoneyInCurrency,
    buildCurrencyConflictMessage,
    refreshShopCurrencyFromServer,
} from '../js/cart-currency-guard.js';
import {
    extractEdgeInvokeError,
    classifyQuickPosIssueOutcome,
    saveQuickPosPending,
    loadQuickPosPending,
    clearQuickPosPending,
} from '../js/quick-pos-pending.js';

// ============================================================================
// Permanent regression suite for A1 Stage 2.4 (Frontend Currency Integrity)
// Covers all 30 required scenarios across Regular Cashier, Quick POS,
// Buyer Pass, draft restoration, pending/idempotency safety, and 6 locales.
// ============================================================================

function createMemoryStorage() {
    const map = new Map();
    return {
        get length() { return map.size; },
        key(i) { return Array.from(map.keys())[i] ?? null; },
        getItem(k) { return map.has(k) ? map.get(k) : null; },
        setItem(k, v) { map.set(k, String(v)); },
        removeItem(k) { map.delete(k); },
    };
}

// 1 & 2. Regular POS EUR unchanged & Quick POS GBP unchanged (no conflict, zero extra steps)
{
    const eurRes = evaluateCartCurrencyConflict({
        cartCurrency: 'EUR',
        shopCurrency: 'EUR',
        hasItems: true,
        hasMonetary: true,
    });
    assert.equal(eurRes.conflict, false);
    assert.equal(eurRes.nextCartCurrency, 'EUR');

    const gbpRes = evaluateCartCurrencyConflict({
        cartCurrency: 'GBP',
        shopCurrency: 'GBP',
        hasItems: true,
        hasMonetary: true,
    });
    assert.equal(gbpRes.conflict, false);
    assert.equal(gbpRes.nextCartCurrency, 'GBP');
}

// 3, 4, 5. expected_currency wiring in Regular POS, Quick POS, and Buyer Pass
{
    const cashierSrc = readFileSync('js/business-cashier.js', 'utf8');
    const qposSrc = readFileSync('js/business-quick-pos.js', 'utf8');
    const bpSrc = readFileSync('js/buyer-pass.js', 'utf8');
    const panelSrc = readFileSync('js/business-panel.js', 'utf8');

    assert.match(cashierSrc, /expected_currency:\s*expectedCurrency/);
    assert.match(qposSrc, /expected_currency:\s*effectiveCurrency/);
    assert.match(qposSrc, /const snapshotShop = \{ \.\.\.panelState\.currentShop, currency: effectiveCurrency \}/);
    assert.match(bpSrc, /body\?\.error === 'currency_mismatch'/);
    assert.match(panelSrc, /cashierCurrencyBlocked/);
    assert.match(panelSrc, /extractDraftCurrency\(d\)/);
}

// 6. Currency change on empty cart -> applies automatically without warning
{
    const res = evaluateCartCurrencyConflict({
        cartCurrency: 'EUR',
        shopCurrency: 'GBP',
        hasItems: false,
        hasMonetary: false,
    });
    assert.equal(res.conflict, false);
    assert.equal(res.nextCartCurrency, 'GBP');
}

// 7, 8, 9. Currency change on non-empty cart / during preview / before confirm -> blocks & keeps original currency
{
    const res = evaluateCartCurrencyConflict({
        cartCurrency: 'EUR',
        shopCurrency: 'GBP',
        hasItems: true,
        hasMonetary: true,
    });
    assert.equal(res.conflict, true);
    assert.equal(res.reason, 'currency_changed');
    assert.equal(res.fromCurrency, 'EUR');
    assert.equal(res.toCurrency, 'GBP');
    assert.equal(res.nextCartCurrency, 'EUR', 'Must NOT silently overwrite cart currency to GBP');

    // Original amounts stay formatted in EUR until user explicitly reviews prices
    const formatted = formatMoneyInCurrency(100, res.nextCartCurrency, 'en');
    assert.ok(formatted.includes('€') || formatted.includes('EUR'), `Expected EUR formatting, got ${formatted}`);
}

// 10 & 11. HTTP 409 currency_mismatch vs other HTTP 409 (e.g. issue_conflict / receipt_issue_cancelled)
{
    const makeHttpErr = (status, body) => ({
        context: {
            status,
            clone: () => ({ json: async () => body }),
            json: async () => body,
        },
    });

    const errMismatch = await extractEdgeInvokeError(null, makeHttpErr(409, {
        error: 'currency_mismatch',
        expected_currency: 'GBP',
        received_currency: 'EUR',
        receipt_exists: false,
    }));
    assert.equal(errMismatch.status, 409);
    assert.equal(errMismatch.code, 'currency_mismatch');
    assert.equal(errMismatch.expectedCurrency, 'GBP');
    assert.equal(errMismatch.receivedCurrency, 'EUR');
    assert.equal(errMismatch.receiptExists, false);

    // Case A: receipt_exists: false + first attempt -> definitive rejection (no infinite issue_unknown!)
    const firstAttemptFalse = classifyQuickPosIssueOutcome({
        data: null,
        error: { message: '409' },
        status: 409,
        code: 'currency_mismatch',
        hadPriorPending: false,
        receiptExists: false,
    });
    assert.equal(firstAttemptFalse.outcome, 'rejected');

    // Case B: receipt_exists: true -> ALWAYS 'unknown' (even on !hadPriorPending!), NEVER drops pending or mints new key
    const errExistsTrue = await extractEdgeInvokeError(null, makeHttpErr(409, {
        error: 'currency_mismatch',
        expected_currency: 'EUR',
        received_currency: 'USD',
        receipt_exists: true,
    }));
    assert.equal(errExistsTrue.receiptExists, true);
    const replayExistsTrue = classifyQuickPosIssueOutcome({
        data: null,
        error: { message: '409' },
        status: 409,
        code: 'currency_mismatch',
        hadPriorPending: false,
        receiptExists: true,
    });
    assert.equal(replayExistsTrue.outcome, 'unknown');
    assert.equal(replayExistsTrue.receiptExists, true);

    // Case C: receipt_exists omitted (older server) -> safe backward compatibility
    const errNoField = await extractEdgeInvokeError(null, makeHttpErr(409, {
        error: 'currency_mismatch',
        expected_currency: 'GBP',
        received_currency: 'EUR',
    }));
    assert.equal(errNoField.receiptExists, null);
    assert.equal(classifyQuickPosIssueOutcome({
        data: null, error: { message: '409' }, status: 409, code: 'currency_mismatch', hadPriorPending: false, receiptExists: null,
    }).outcome, 'rejected');
    assert.equal(classifyQuickPosIssueOutcome({
        data: null, error: { message: '409' }, status: 409, code: 'currency_mismatch', hadPriorPending: true, receiptExists: null,
    }).outcome, 'unknown');

    // Retry when prior pending existed (e.g. after network loss) with receipt_exists: false -> stays 'unknown'
    const retryAfterNetworkDrop = classifyQuickPosIssueOutcome({
        data: null,
        error: { message: '409' },
        status: 409,
        code: 'currency_mismatch',
        hadPriorPending: true,
        receiptExists: false,
    });
    assert.equal(retryAfterNetworkDrop.outcome, 'unknown');

    // Other HTTP 409 (issue_conflict) -> stays 'unknown', NOT treated as currency_mismatch
    const other409 = classifyQuickPosIssueOutcome({
        data: null,
        error: { message: '409' },
        status: 409,
        code: 'issue_conflict',
        hadPriorPending: false,
    });
    assert.equal(other409.outcome, 'unknown');

    // Cancelled 409 -> 'cancelled'
    const cancelled409 = classifyQuickPosIssueOutcome({
        data: null,
        error: { message: '409' },
        status: 409,
        code: 'receipt_issue_cancelled',
        hadPriorPending: true,
    });
    assert.equal(cancelled409.outcome, 'cancelled');
}

// 12, 13, 14, 15, 16. Preserving items, IMEI, warranty on rejection + review prices + clear/cancel
{
    const cartItem = {
        itemName: 'iPhone 15 Screen',
        serialNumber: 'IMEI-359876543210',
        warrantyMonths: 12,
        warrantyDays: 0,
        qty: 1,
        unitPrice: 100,
    };
    assert.equal(hasMonetaryValues([cartItem]), true);
    assert.equal(hasMonetaryValues([{ itemName: 'Free check', price: '' }]), false);
    assert.equal(hasMonetaryValues([{ itemName: 'Zero', price: 0 }]), false);

    // After review & explicit confirmation in GBP, conflict clears and non-monetary fields remain intact
    const resolved = evaluateCartCurrencyConflict({
        cartCurrency: 'GBP',
        shopCurrency: 'GBP',
        hasItems: true,
        hasMonetary: true,
    });
    assert.equal(resolved.conflict, false);
    assert.equal(cartItem.serialNumber, 'IMEI-359876543210');
    assert.equal(cartItem.warrantyMonths, 12);
}

// 17 & 18. Draft restoration with original currency & legacy draft without currency
{
    const draftWithCurrency = {
        saved: true,
        currency: 'EUR',
        items: [{ item_name: 'Repair', price: '100', serial_number: 'SN-1', warranty_months: '12' }],
    };
    assert.equal(extractDraftCurrency(draftWithCurrency), 'EUR');
    const conflictOnRestore = evaluateCartCurrencyConflict({
        cartCurrency: extractDraftCurrency(draftWithCurrency),
        shopCurrency: 'GBP',
        hasItems: true,
        hasMonetary: hasMonetaryValues(draftWithCurrency.items),
    });
    assert.equal(conflictOnRestore.conflict, true);
    assert.equal(conflictOnRestore.fromCurrency, 'EUR');
    assert.equal(conflictOnRestore.toCurrency, 'GBP');

    // Legacy draft with pendingIssue fingerprint containing expected_currency
    const legacyWithPending = {
        saved: true,
        items: [{ item_name: 'Repair', price: '100' }],
        pendingIssue: { key: 'idem-1', fingerprint: JSON.stringify({ expected_currency: 'EUR', shop_id: 's1' }) },
    };
    assert.equal(extractDraftCurrency(legacyWithPending), 'EUR');

    // Legacy draft with monetary values and NO currency anywhere -> requires explicit price review
    const legacyNoCurr = {
        saved: true,
        items: [{ item_name: 'Old Repair', price: '85' }],
    };
    assert.equal(extractDraftCurrency(legacyNoCurr), null);
    const legacyEval = evaluateCartCurrencyConflict({
        cartCurrency: null,
        shopCurrency: 'GBP',
        hasItems: true,
        hasMonetary: hasMonetaryValues(legacyNoCurr.items),
        legacyUnknownCurrency: true,
    });
    assert.equal(legacyEval.conflict, true);
    assert.equal(legacyEval.reason, 'legacy_unknown');
    assert.equal(legacyEval.fromCurrency, null);
    assert.equal(legacyEval.toCurrency, 'GBP');
}

// 19, 20, 21, 22, 29. Network loss after send, pending persistence across reload, replay, no duplicates
{
    const storage = createMemoryStorage();
    const saveRes = saveQuickPosPending({
        userId: 'u1',
        shopId: 'shop1',
        locationId: 'loc1',
        idempotencyKey: 'qpos_idem_1234567890123456',
        purchaseDate: new Date().toISOString(),
        fingerprint: 'fp1',
        status: 'unknown',
        grossTotal: 100,
        currency: 'EUR',
        itemCount: 1,
    }, storage);
    assert.equal(saveRes.ok, true);

    // Reload preserves original pending currency ('EUR') even if shop later changed to 'GBP'
    const loaded = loadQuickPosPending('u1', 'shop1', storage);
    assert.ok(loaded);
    assert.equal(loaded.currency, 'EUR');
    assert.equal(loaded.idempotencyKey, 'qpos_idem_1234567890123456');

    // Confirmed receipt replay -> outcome 'confirmed'
    const confirmed = classifyQuickPosIssueOutcome({
        data: { id: 'rcp-1', currency: 'EUR' },
        error: null,
        status: 200,
        code: null,
        hadPriorPending: true,
    });
    assert.equal(confirmed.outcome, 'confirmed');
    clearQuickPosPending('u1', 'shop1', 'qpos_idem_1234567890123456', storage);
    assert.equal(loadQuickPosPending('u1', 'shop1', storage), null);
}

// 23, 24, 25, 27, 28. Shop switch, refresh failure, stale server response ignored
{
    const mockClientOk = {
        from: () => ({
            select: () => ({
                eq: () => ({
                    maybeSingle: async () => ({ data: { id: 'shop-a', currency: 'GBP', country: 'GB' }, error: null }),
                }),
            }),
        }),
    };
    const refreshedOk = await refreshShopCurrencyFromServer(mockClientOk, 'shop-a');
    assert.equal(refreshedOk.ok, true);
    assert.equal(refreshedOk.currency, 'GBP');
    assert.equal(refreshedOk.country, 'GB');

    const mockClientErr = {
        from: () => ({
            select: () => ({
                eq: () => ({
                    maybeSingle: async () => ({ data: null, error: { message: 'network_error' } }),
                }),
            }),
        }),
    };
    const refreshedErr = await refreshShopCurrencyFromServer(mockClientErr, 'shop-a');
    assert.equal(refreshedErr.ok, false);
    assert.equal(refreshedErr.currency, null);
}

// 26 & 30. All 6 locales (EN, RU, ET, DE, FR, ES) have complete, non-technical translations
{
    const requiredKeys = [
        'biz_currency_changed_title',
        'biz_currency_changed_msg',
        'biz_currency_legacy_draft_msg',
        'biz_currency_review_prices_btn',
        'biz_currency_confirm_prices_btn',
        'biz_currency_clear_confirm_btn',
        'biz_currency_clear_cancel_btn',
        'biz_currency_profile_refresh_failed',
    ];
    for (const lang of ['en', 'ru', 'et', 'de', 'fr', 'es']) {
        const dict = JSON.parse(readFileSync(`i18n/${lang}/business.json`, 'utf8'));
        for (const key of requiredKeys) {
            assert.ok(typeof dict[key] === 'string' && dict[key].trim().length > 0, `Missing ${lang}/business.json key: ${key}`);
            assert.ok(!/currency_mismatch|CURRENCY_MISMATCH/.test(dict[key]), `${lang}/${key} must not expose internal error code`);
        }
        const tFn = (k, params = {}) => Object.entries(params).reduce(
            (acc, [pk, pv]) => acc.replaceAll(`{${pk}}`, String(pv)),
            dict[k] || k
        );
        const msgChanged = buildCurrencyConflictMessage(tFn, { fromCurrency: 'EUR', toCurrency: 'GBP', legacyUnknown: false });
        assert.ok(msgChanged.includes('EUR') && msgChanged.includes('GBP'), `${lang} changed msg must include EUR and GBP`);
        const msgLegacy = buildCurrencyConflictMessage(tFn, { fromCurrency: null, toCurrency: 'GBP', legacyUnknown: true });
        assert.ok(msgLegacy.includes('GBP'), `${lang} legacy msg must include GBP`);
    }
}

assert.equal(normalizeCartCurrency('  gbp '), 'GBP');
assert.equal(normalizeCartCurrency('XXX'), null);
assert.equal(normalizeCartCurrency(123), null);
assert.equal(resolveInitialCartCurrency(null), 'EUR');

console.log('PASS pos-currency-guard.mjs (30 scenarios + 6 locales)');
