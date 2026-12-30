import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    toCents,
    fromCents,
    round2,
    calculateReceiptLine,
    calculateReceiptTotals,
    calculateReceipt,
    hasExactTwoDecimals,
    formatReceiptLineQtySummary,
} from '../js/receipt-money.js';
import { round2 as serverRound2 } from '../supabase/functions/_shared/receipt-money.ts';

/**
 * Exact mirror of supabase/functions/issue-receipt/index.ts lines 486-540
 * using the actual server _shared/receipt-money.ts round2().
 */
function calculateServerReceipt(rawItems) {
    const computedItems = rawItems.map((it) => {
        const qty = Number(it.qty);
        let vatRate = Number(it.vat_rate);
        if (!Number.isFinite(vatRate) || vatRate < 0) vatRate = 0;
        if (vatRate > 100) vatRate = 100;
        let discount = Number(it.discount ?? 0);
        if (!Number.isFinite(discount) || discount < 0) discount = 0;
        if (discount > 100) discount = 100;

        const priceInclVat = it.price_incl_vat === true;
        const rawEnteredPrice = Number(it.entered_price);
        let unitPrice = Number(it.unit_price);
        let netTotal;
        let vatAmount;
        let grossTotal;

        if (priceInclVat && vatRate > 0 && Number.isFinite(rawEnteredPrice) && rawEnteredPrice > 0) {
            unitPrice = Math.round((rawEnteredPrice / (1 + vatRate / 100)) * 10000) / 10000;
            const baseGross = serverRound2(qty * rawEnteredPrice);
            const grossDiscount = serverRound2(baseGross * (discount / 100));
            grossTotal = serverRound2(baseGross - grossDiscount);
            netTotal = serverRound2(grossTotal / (1 + vatRate / 100));
            vatAmount = serverRound2(grossTotal - netTotal);
        } else {
            const baseTotal = serverRound2(qty * unitPrice);
            const discountAmount = serverRound2(baseTotal * (discount / 100));
            netTotal = serverRound2(baseTotal - discountAmount);
            vatAmount = serverRound2(netTotal * (vatRate / 100));
            grossTotal = serverRound2(netTotal + vatAmount);
        }

        return {
            qty,
            unit_price: unitPrice,
            vat_rate: vatRate,
            discount_rate: discount,
            net_total: netTotal,
            vat_amount: vatAmount,
            gross_total: grossTotal,
        };
    });

    const netTotal = serverRound2(computedItems.reduce((s, it) => s + it.net_total, 0));
    const vatAmount = serverRound2(computedItems.reduce((s, it) => s + it.vat_amount, 0));
    const grossTotal = serverRound2(netTotal + vatAmount);
    return { items: computedItems, totals: { netTotal, vatAmount, grossTotal } };
}

function assertMatchesServer(label, items, expectedTotals = null) {
    // 1. Regular POS shape (camelCase, unitPrice derived from enteredPrice)
    const regularCalc = calculateReceipt(items.map((it) => ({
        qty: it.qty,
        enteredPrice: it.price,
        unitPrice: it.price,
        priceInclVat: Boolean(it.inclVat),
        vatRate: it.vatRate,
        discount: it.discount ?? 0,
    })));

    // 2. Quick POS shape (cart item)
    const quickPosCalc = calculateReceipt(items.map((it) => ({
        qty: it.qty,
        enteredPrice: it.price,
        unitPrice: it.price,
        priceInclVat: Boolean(it.inclVat),
        vatRate: it.vatRate,
        discount: it.discount ?? 0,
    })));

    // 3. Server payload built from client lines
    const serverPayload = regularCalc.items.map((line) => ({
        qty: line.qty,
        unit_price: line.unitPrice,
        ...(line.priceInclVat ? { price_incl_vat: true, entered_price: line.enteredPrice } : {}),
        vat_rate: line.vatRate,
        discount: line.discount,
    }));
    const serverCalc = calculateServerReceipt(serverPayload);

    // Regular POS === Quick POS
    assert.deepEqual(quickPosCalc, regularCalc, `${label}: Quick POS and Regular POS must match`);

    // Line-level invariants and server parity
    let sumGrossCents = 0;
    for (let i = 0; i < regularCalc.items.length; i++) {
        const c = regularCalc.items[i];
        const s = serverCalc.items[i];
        assert.equal(c.netTotalCents + c.vatAmountCents, c.grossTotalCents, `${label}[${i}]: net + vat === gross (cents)`);
        assert.equal(c.unitPrice, s.unit_price, `${label}[${i}]: unitPrice === server`);
        assert.equal(c.netTotal, s.net_total, `${label}[${i}]: netTotal === server`);
        assert.equal(c.vatAmount, s.vat_amount, `${label}[${i}]: vatAmount === server`);
        assert.equal(c.grossTotal, s.gross_total, `${label}[${i}]: grossTotal === server`);
        sumGrossCents += c.grossTotalCents;
    }

    // Document-level invariants and server parity
    assert.equal(
        regularCalc.totals.netTotalCents + regularCalc.totals.vatAmountCents,
        regularCalc.totals.grossTotalCents,
        `${label}: totals net + vat === gross (cents)`
    );
    assert.equal(sumGrossCents, regularCalc.totals.grossTotalCents, `${label}: sum(line.gross) === total.gross`);
    assert.equal(regularCalc.totals.netTotal, serverCalc.totals.netTotal, `${label}: total net === server`);
    assert.equal(regularCalc.totals.vatAmount, serverCalc.totals.vatAmount, `${label}: total vat === server`);
    assert.equal(regularCalc.totals.grossTotal, serverCalc.totals.grossTotal, `${label}: total gross === server`);

    if (expectedTotals) {
        if (expectedTotals.netTotal !== undefined) {
            assert.equal(regularCalc.totals.netTotal, expectedTotals.netTotal, `${label}: expected netTotal`);
        }
        if (expectedTotals.vatAmount !== undefined) {
            assert.equal(regularCalc.totals.vatAmount, expectedTotals.vatAmount, `${label}: expected vatAmount`);
        }
        if (expectedTotals.grossTotal !== undefined) {
            assert.equal(regularCalc.totals.grossTotal, expectedTotals.grossTotal, `${label}: expected grossTotal`);
        }
    }

    return regularCalc;
}

// ============================================================================
// 1. Audit F01 Reproduction Cases
// ============================================================================

// Scenario 1A: 3 separate items at £19.99, qty 1 each, VAT 20%, excl VAT -> £71.97
assertMatchesServer(
    'F01 Scenario 1A: 3 separate items £19.99 x 1, VAT 20% excl',
    [
        { qty: 1, price: 19.99, vatRate: 20, inclVat: false },
        { qty: 1, price: 19.99, vatRate: 20, inclVat: false },
        { qty: 1, price: 19.99, vatRate: 20, inclVat: false },
    ],
    { netTotal: 59.97, vatAmount: 12.00, grossTotal: 71.97 }
);

// Scenario 1B: 1 item at £19.99, qty 3, VAT 20%, excl VAT -> £71.96
assertMatchesServer(
    'F01 Scenario 1B: 1 item £19.99 x 3, VAT 20% excl',
    [
        { qty: 3, price: 19.99, vatRate: 20, inclVat: false },
    ],
    { netTotal: 59.97, vatAmount: 11.99, grossTotal: 71.96 }
);

// Scenario 2: 1 item at £4.30, qty 1, VAT 5%, excl VAT -> £4.52
assertMatchesServer(
    'F01 Scenario 2: 1 item £4.30 x 1, VAT 5% excl',
    [
        { qty: 1, price: 4.30, vatRate: 5, inclVat: false },
    ],
    { netTotal: 4.30, vatAmount: 0.22, grossTotal: 4.52 }
);

// ============================================================================
// 2. VAT Rates (0%, 5%, 20%), Inclusive vs Exclusive, Mixed Rates
// ============================================================================

assertMatchesServer(
    'VAT 0% excl',
    [{ qty: 2, price: 14.95, vatRate: 0, inclVat: false }],
    { netTotal: 29.90, vatAmount: 0, grossTotal: 29.90 }
);

assertMatchesServer(
    'VAT 0% incl',
    [{ qty: 2, price: 14.95, vatRate: 0, inclVat: true }],
    { netTotal: 29.90, vatAmount: 0, grossTotal: 29.90 }
);

assertMatchesServer(
    'VAT 5% incl (£4.52)',
    [{ qty: 1, price: 4.52, vatRate: 5, inclVat: true }],
    { netTotal: 4.30, vatAmount: 0.22, grossTotal: 4.52 }
);

assertMatchesServer(
    'VAT 20% incl (3 x £23.99 separate)',
    [
        { qty: 1, price: 23.99, vatRate: 20, inclVat: true },
        { qty: 1, price: 23.99, vatRate: 20, inclVat: true },
        { qty: 1, price: 23.99, vatRate: 20, inclVat: true },
    ],
    { netTotal: 59.97, vatAmount: 12.00, grossTotal: 71.97 }
);

assertMatchesServer(
    'Mixed VAT rates (0%, 5%, 20%) and mixed incl/excl',
    [
        { qty: 1, price: 12.50, vatRate: 0, inclVat: false },
        { qty: 2, price: 4.30, vatRate: 5, inclVat: false },
        { qty: 3, price: 19.99, vatRate: 20, inclVat: false },
        { qty: 1, price: 49.99, vatRate: 20, inclVat: true },
    ]
);

// ============================================================================
// 3. Discounts (including boundary values) & Small / Boundary Prices
// ============================================================================

const discountMatrix = [0, 0.5, 5, 10, 12.5, 33.33, 50, 99.99, 100];
for (const discount of discountMatrix) {
    for (const inclVat of [false, true]) {
        for (const vatRate of [0, 5, 20]) {
            assertMatchesServer(
                `Discount ${discount}% incl=${inclVat} vat=${vatRate}%`,
                [
                    { qty: 1, price: 19.99, vatRate, inclVat, discount },
                    { qty: 3, price: 4.30, vatRate, inclVat, discount },
                ]
            );
        }
    }
}

// Boundary small prices & half-cent IEEE-754 boundaries
const boundaryPrices = [0, 0.01, 0.02, 0.03, 0.05, 0.07, 0.10, 0.33, 1.005, 2.675, 4.30, 9.99, 19.99, 99.99, 999.99];
for (const price of boundaryPrices) {
    for (const qty of [1, 2, 3, 7]) {
        for (const vatRate of [0, 5, 20]) {
            for (const inclVat of [false, true]) {
                assertMatchesServer(
                    `Boundary price=${price} qty=${qty} vat=${vatRate} incl=${inclVat}`,
                    [{ qty, price, vatRate, inclVat, discount: 0 }]
                );
            }
        }
    }
}

// ============================================================================
// 4. Cart Mutations (qty change, item removal) & Repeated Preview Idempotency
// ============================================================================

let cart = [
    { qty: 1, price: 19.99, vatRate: 20, inclVat: false },
    { qty: 1, price: 4.30, vatRate: 5, inclVat: false },
];
const step1 = assertMatchesServer('Cart step 1', cart, { netTotal: 24.29, vatAmount: 4.22, grossTotal: 28.51 });

// Repeated preview must yield identical results
const preview1 = calculateReceipt(cart.map((it) => ({
    qty: it.qty, enteredPrice: it.price, unitPrice: it.price, priceInclVat: it.inclVat, vatRate: it.vatRate, discount: 0,
})));
const preview2 = calculateReceipt(cart.map((it) => ({
    qty: it.qty, enteredPrice: it.price, unitPrice: it.price, priceInclVat: it.inclVat, vatRate: it.vatRate, discount: 0,
})));
assert.deepEqual(preview1, step1);
assert.deepEqual(preview2, step1);

// Increase qty on first item to 3
cart[0].qty = 3;
assertMatchesServer('Cart step 2 (qty -> 3)', cart, { netTotal: 64.27, vatAmount: 12.21, grossTotal: 76.48 });

// Remove second item
cart = [cart[0]];
assertMatchesServer('Cart step 3 (remove item)', cart, { netTotal: 59.97, vatAmount: 11.99, grossTotal: 71.96 });

// ============================================================================
// 5. Primitives & Clamping Sanity Checks
// ============================================================================

assert.equal(toCents(4.515), 452);
assert.equal(fromCents(452), 4.52);
assert.equal(round2(4.30 * 0.05), 0.22);
assert.equal(round2(0), 0);
assert.equal(round2(-0), 0);
assert.equal(calculateReceiptLine({ qty: 1, unitPrice: 10, vatRate: -5, discount: -10 }).vatRate, 0);
assert.equal(calculateReceiptLine({ qty: 1, unitPrice: 10, vatRate: 150, discount: 150 }).vatRate, 100);
assert.equal(calculateReceiptLine({ qty: 1, unitPrice: 10, vatRate: 150, discount: 150 }).discount, 100);
assert.equal(calculateReceiptTotals([]).grossTotal, 0);

// ============================================================================
// 6. Static Wiring Guards (Both POS screens must use js/receipt-money.js)
// ============================================================================

const panelSrc = readFileSync('js/business-panel.js', 'utf8');
assert.match(panelSrc, /from\s+['"]\.\/receipt-money\.js\?v=\d+['"]/, 'business-panel.js must import receipt-money.js');
assert.match(panelSrc, /calculateReceiptLine\(/, 'business-panel.js must use calculateReceiptLine');
assert.match(panelSrc, /calculateReceiptTotals\(/, 'business-panel.js must use calculateReceiptTotals');

const qposSrc = readFileSync('js/business-quick-pos.js', 'utf8');
assert.match(qposSrc, /from\s+['"]\.\/receipt-money\.js\?v=\d+['"]/, 'business-quick-pos.js must import receipt-money.js');
assert.match(qposSrc, /calculateReceiptLine\(/, 'business-quick-pos.js must use calculateReceiptLine');
assert.match(qposSrc, /calculateReceiptTotals\(/, 'business-quick-pos.js must use calculateReceiptTotals');
assert.match(qposSrc, /calculateReceipt\(/, 'business-quick-pos.js must use calculateReceipt');
assert.ok(!qposSrc.includes('Math.round(calcItemGross('), 'business-quick-pos.js must not re-round calcItemGross with Math.round');
assert.ok(!qposSrc.includes('price * qty * (1 + vat / 100)'), 'business-quick-pos.js must not compute unrounded float gross');
assert.ok(!qposSrc.includes('gross / it.qty'), 'business-quick-pos.js must not back-calculate unitGross via gross / qty');
assert.match(qposSrc, /formatReceiptLineQtySummary\(/, 'business-quick-pos.js must format preview qty/unit summary via formatReceiptLineQtySummary');

// ============================================================================
// 7. Preview Unit Price Display (No gross / qty Arithmetic Contradictions)
// ============================================================================

const fmtGbp = (n) => `£${Number(n).toFixed(2)}`;

// £19.99 x 3, VAT 20% exclusive -> £71.96 (must NOT show "3 × £23.99")
const line1999x3Excl = calculateReceiptLine({ qty: 3, enteredPrice: 19.99, unitPrice: 19.99, priceInclVat: false, vatRate: 20, discount: 0 });
assert.equal(line1999x3Excl.grossTotal, 71.96);
const summary1999x3Excl = formatReceiptLineQtySummary(line1999x3Excl, { formatMoney: fmtGbp });
assert.equal(summary1999x3Excl, '3 × £19.99 +20% VAT');
assert.ok(!summary1999x3Excl.includes('23.99'), 'Exclusive preview must never display misleading £23.99 unit gross');

// £19.99 x 3, VAT 20% inclusive -> £59.97
const line1999x3Incl = calculateReceiptLine({ qty: 3, enteredPrice: 19.99, unitPrice: 19.99, priceInclVat: true, vatRate: 20, discount: 0 });
assert.equal(line1999x3Incl.grossTotal, 59.97);
assert.equal(
    formatReceiptLineQtySummary(line1999x3Incl, { formatMoney: fmtGbp }),
    '3 × £19.99 (incl. 20% VAT)'
);

// £4.30 x 1, VAT 5% exclusive -> £4.52 (qty=1 has no qty multiplication)
const line430x1 = calculateReceiptLine({ qty: 1, enteredPrice: 4.30, unitPrice: 4.30, priceInclVat: false, vatRate: 5, discount: 0 });
assert.equal(line430x1.grossTotal, 4.52);
assert.equal(formatReceiptLineQtySummary(line430x1, { formatMoney: fmtGbp }), '');

// £4.30 x 3, VAT 5% exclusive -> £13.55
const line430x3 = calculateReceiptLine({ qty: 3, enteredPrice: 4.30, unitPrice: 4.30, priceInclVat: false, vatRate: 5, discount: 0 });
assert.equal(line430x3.grossTotal, 13.55);
assert.equal(
    formatReceiptLineQtySummary(line430x3, { formatMoney: fmtGbp }),
    '3 × £4.30 +5% VAT'
);

// Multiple units with discount (excl VAT, incl VAT, 0% VAT)
const lineDiscExcl = calculateReceiptLine({ qty: 3, enteredPrice: 19.99, unitPrice: 19.99, priceInclVat: false, vatRate: 20, discount: 10 });
assert.equal(lineDiscExcl.grossTotal, 64.76);
assert.equal(
    formatReceiptLineQtySummary(lineDiscExcl, { formatMoney: fmtGbp }),
    '3 × £19.99 (−10%) +20% VAT'
);

const lineDiscIncl = calculateReceiptLine({ qty: 3, enteredPrice: 19.99, unitPrice: 19.99, priceInclVat: true, vatRate: 20, discount: 10 });
assert.equal(lineDiscIncl.grossTotal, 53.97);
assert.equal(
    formatReceiptLineQtySummary(lineDiscIncl, { formatMoney: fmtGbp }),
    '3 × £19.99 (−10%, incl. 20% VAT)'
);

// VAT 0%
const lineVat0 = calculateReceiptLine({ qty: 3, enteredPrice: 19.99, unitPrice: 19.99, priceInclVat: false, vatRate: 0, discount: 0 });
assert.equal(lineVat0.grossTotal, 59.97);
assert.equal(formatReceiptLineQtySummary(lineVat0, { formatMoney: fmtGbp }), '3 × £19.99');

// Sub-cent entered unit price -> cannot be shown unambiguously at 2 decimals, show qty only
assert.equal(hasExactTwoDecimals(19.99), true);
assert.equal(hasExactTwoDecimals(1.005), false);
const lineSubCent = calculateReceiptLine({ qty: 3, enteredPrice: 1.005, unitPrice: 1.005, priceInclVat: false, vatRate: 0, discount: 0 });
assert.equal(lineSubCent.grossTotal, 3.02);
assert.equal(formatReceiptLineQtySummary(lineSubCent, { formatMoney: fmtGbp }), '×3');

// Localization parity across all 6 languages
for (const lang of ['en', 'ru', 'de', 'es', 'et', 'fr']) {
    const dict = JSON.parse(readFileSync(`i18n/${lang}/business.json`, 'utf8'));
    assert.ok(dict.qpos_unit_plus_vat?.includes('{rate}'), `${lang}/business.json missing qpos_unit_plus_vat`);
    assert.ok(dict.qpos_unit_incl_vat?.includes('{rate}'), `${lang}/business.json missing qpos_unit_incl_vat`);
}

console.log('PASS receipt-money.mjs');
