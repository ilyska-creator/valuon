import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    fetchCatalogCurrencyImpact,
    buildCatalogPriceExamples,
    decideCatalogCurrencyConfirm,
} from '../js/catalog-currency-confirm.js';
import { evaluateCartCurrencyConflict } from '../js/cart-currency-guard.js';

// ============================================================================
// Permanent regression suite for A1.2 (Stage 2.4.1):
// Catalogue currency change confirmation before first receipt.
// Covers all 24 required scenarios + 6-language localization.
// ============================================================================

function makeMockCatalogClient({ totalCount = 0, sampleRows = [], countErr = null, sampleErr = null }) {
    return {
        from(table) {
            assert.equal(table, 'shop_products');
            let isHead = false;
            const chain = {
                select(_cols, opts) {
                    if (opts?.head) isHead = true;
                    return chain;
                },
                eq() { return chain; },
                order() { return chain; },
                limit() { return chain; },
                then(resolve) {
                    if (isHead) {
                        resolve({ count: countErr ? null : totalCount, error: countErr });
                    } else {
                        resolve({ data: sampleErr ? null : sampleRows, error: sampleErr });
                    }
                },
            };
            return chain;
        },
    };
}

// 1. Empty catalog, no receipts -> save_directly (zero extra friction)
{
    const client = makeMockCatalogClient({ totalCount: 0, sampleRows: [] });
    const impact = await fetchCatalogCurrencyImpact(client, 'shop-1');
    assert.equal(impact.ok, true);
    assert.equal(impact.count, 0);
    const dec = decideCatalogCurrencyConfirm({ oldCurrency: 'EUR', newCurrency: 'GBP', hasReceipts: false, impact });
    assert.equal(dec.action, 'save_directly');
}

// 2. Single-item catalog -> require_confirm with 1 real example
{
    const client = makeMockCatalogClient({
        totalCount: 1,
        sampleRows: [{ id: 'p1', name: 'iPhone Screen Replacement', price: 150, is_active: true }],
    });
    const impact = await fetchCatalogCurrencyImpact(client, 'shop-1');
    assert.equal(impact.ok, true);
    assert.equal(impact.count, 1);
    const dec = decideCatalogCurrencyConfirm({ oldCurrency: 'EUR', newCurrency: 'GBP', hasReceipts: false, impact });
    assert.equal(dec.action, 'require_confirm');
    assert.equal(dec.count, 1);
    const ex = buildCatalogPriceExamples(dec.items, 'EUR', 'GBP', 'en');
    assert.equal(ex.length, 1);
    assert.equal(ex[0].name, 'iPhone Screen Replacement');
    assert.ok(ex[0].fromFormatted.includes('150'));
    assert.ok(ex[0].toFormatted.includes('150'));
    assert.notEqual(ex[0].fromFormatted, ex[0].toFormatted);
}

// 3. 30-item catalog -> uses authoritative totalCount=30, caps examples at 3 real items
{
    const client = makeMockCatalogClient({
        totalCount: 30,
        sampleRows: [
            { id: 'p1', name: 'iPhone Screen Replacement', price: 150, is_active: true },
            { id: 'p2', name: 'Battery Replacement', price: 80, is_active: true },
            { id: 'p3', name: 'Diagnostics', price: 25, is_active: true },
            { id: 'p4', name: 'Extra 4th item', price: 10, is_active: true },
        ],
    });
    const impact = await fetchCatalogCurrencyImpact(client, 'shop-1');
    assert.equal(impact.count, 30);
    assert.equal(impact.items.length, 3);
    const dec = decideCatalogCurrencyConfirm({ oldCurrency: 'EUR', newCurrency: 'GBP', hasReceipts: false, impact });
    assert.equal(dec.action, 'require_confirm');
    assert.equal(dec.count, 30);
    assert.equal(dec.items.length, 3);
}

// 4. Catalog with archived/hidden items (is_active: false) still triggers confirmation
{
    const client = makeMockCatalogClient({
        totalCount: 2,
        sampleRows: [{ id: 'p-arch', name: 'Archived Service', price: 60, is_active: false }],
    });
    const impact = await fetchCatalogCurrencyImpact(client, 'shop-1');
    assert.equal(impact.ok, true);
    assert.equal(impact.count, 2);
    const dec = decideCatalogCurrencyConfirm({ oldCurrency: 'EUR', newCurrency: 'USD', hasReceipts: false, impact });
    assert.equal(dec.action, 'require_confirm');
    assert.equal(dec.count, 2);
}

// 5 & 6. Existing first receipt (or all refunded) -> locked_after_receipts
{
    const dec = decideCatalogCurrencyConfirm({
        oldCurrency: 'EUR',
        newCurrency: 'GBP',
        hasReceipts: true,
        impact: null,
    });
    assert.equal(dec.action, 'locked_after_receipts');
}

// 7. Changing other settings without changing currency -> save_directly (no confirmation)
{
    const dec = decideCatalogCurrencyConfirm({
        oldCurrency: 'EUR',
        newCurrency: 'EUR',
        hasReceipts: false,
        impact: null,
    });
    assert.equal(dec.action, 'save_directly');
}

// 12 & 13. Numeric values preserved, zero auto-conversion, zero-decimal currency (JPY) precision respected
{
    const exJpy = buildCatalogPriceExamples(
        [{ id: 'p1', name: 'Repair', price: 150 }],
        'EUR',
        'JPY',
        'en',
    );
    assert.equal(exJpy[0].price, 150);
    assert.ok(exJpy[0].fromFormatted.includes('150.00'));
    assert.ok(exJpy[0].toFormatted.includes('150') && !exJpy[0].toFormatted.includes('150.00'), `JPY should format with 0 decimals, got ${exJpy[0].toFormatted}`);
}

// 15. Catalog fetch error -> NEVER treated as empty catalog!
{
    const clientErr = makeMockCatalogClient({ countErr: { message: 'network_down' } });
    const impactErr = await fetchCatalogCurrencyImpact(clientErr, 'shop-1');
    assert.equal(impactErr.ok, false);
    const dec = decideCatalogCurrencyConfirm({ oldCurrency: 'EUR', newCurrency: 'GBP', hasReceipts: false, impact: impactErr });
    assert.equal(dec.action, 'error_loading_catalog');
}

// 8, 9, 10, 11, 14, 16, 17, 18, 22, 23. Structural & wiring checks on settings, catalog, HTML
{
    const settingsSrc = readFileSync('js/business-settings.js', 'utf8');
    const catalogSrc = readFileSync('js/business-catalog.js', 'utf8');
    const panelSrc = readFileSync('js/business-panel.js', 'utf8');
    const htmlSrc = readFileSync('business.html', 'utf8');

    assert.match(htmlSrc, /id="currency-change-confirm-modal"/);
    assert.match(htmlSrc, /id="currency-confirm-checkbox"/);
    assert.match(htmlSrc, /id="submit-currency-confirm-btn"[^>]*disabled/);
    assert.match(settingsSrc, /attachModalA11y\(currencyConfirmModal/);
    assert.match(settingsSrc, /if \(currencyConfirmSubmitting \|\| !currencyConfirmCheck\?\.checked\) return;/);
    assert.match(settingsSrc, /bizPatch\.confirm_catalog_currency_change = true;/);
    assert.match(settingsSrc, /bizPatch\.expected_current_currency = prevShopCurrency;/);
    assert.match(settingsSrc, /bizPatch\.expected_catalog_count = decision\.count;/);
    assert.match(settingsSrc, /CATALOG_CHANGED_DURING_CONFIRM/);
    assert.match(settingsSrc, /CURRENCY_CHANGED_CONCURRENTLY/);
    assert.match(settingsSrc, /open-business-catalog/);
    assert.match(panelSrc, /window\.addEventListener\('open-business-catalog'/);
    assert.match(catalogSrc, /productFormOpenedCurrency/);
    assert.match(catalogSrc, /window\.addEventListener\('business-shop-updated'/);
}

// 19, 20, 21. Compatibility with open Regular Cashier & Quick POS carts (Stage 2.4)
{
    const cartConflict = evaluateCartCurrencyConflict({
        cartCurrency: 'EUR',
        shopCurrency: 'GBP',
        hasItems: true,
        hasMonetary: true,
    });
    assert.equal(cartConflict.conflict, true);
    assert.equal(cartConflict.nextCartCurrency, 'EUR');
}

// 24. All 6 locales (EN, RU, ET, DE, FR, ES)
{
    const requiredKeys = [
        'currency_confirm_title',
        'currency_confirm_desc_one',
        'currency_confirm_desc_many',
        'currency_confirm_note',
        'currency_confirm_checkbox',
        'currency_confirm_submit_btn',
        'currency_changed_review_toast',
        'currency_review_catalogue_btn',
        'currency_catalog_check_failed',
        'currency_concurrent_change_err',
        'currency_product_form_changed',
    ];
    for (const lang of ['en', 'ru', 'et', 'de', 'fr', 'es']) {
        const dict = JSON.parse(readFileSync(`i18n/${lang}/business.json`, 'utf8'));
        for (const key of requiredKeys) {
            assert.ok(typeof dict[key] === 'string' && dict[key].trim().length > 0, `Missing ${lang}/business.json key: ${key}`);
        }
        assert.ok(dict.currency_confirm_desc_many.includes('{count}') && dict.currency_confirm_desc_many.includes('{from}'));
        assert.ok(dict.currency_confirm_note.includes('{to}'));
        assert.ok(dict.currency_changed_review_toast.includes('{to}'));
    }
}

console.log('PASS catalog-currency-confirm.mjs (24 scenarios + 6 locales)');
