// Shared deterministic monetary calculations for Regular POS and Quick POS.
// Mirrors the canonical server contract in:
//   - supabase/functions/_shared/receipt-money.ts
//   - supabase/functions/issue-receipt/index.ts

/**
 * Convert a decimal currency value to integer minor units (cents/pence),
 * compensating for IEEE-754 multiplication error at decimal half-cent boundaries.
 */
export function toCents(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return 0;
    const cents = num * 100;
    return Math.round(cents + Math.abs(cents) * Number.EPSILON) || 0;
}

/**
 * Convert integer minor units (cents/pence) back to a decimal currency value.
 */
export function fromCents(cents) {
    const n = Math.trunc(Number(cents) || 0);
    return n === 0 ? 0 : n / 100;
}

/**
 * Round a currency amount to 2 decimal places using the canonical server rule.
 */
export function round2(value) {
    return fromCents(toCents(value));
}

/**
 * Normalize a percentage rate (VAT or discount) to [0, 100].
 */
export function clampPercent(value) {
    const num = Number(value);
    if (!Number.isFinite(num) || num < 0) return 0;
    if (num > 100) return 100;
    return num;
}

/**
 * Calculate canonical monetary values for a single receipt line item.
 *
 * Accepts camelCase (client) or snake_case (server/API) input properties:
 *   - qty: positive number (invalid/<=0 treated as 0)
 *   - enteredPrice / entered_price: price entered by user or catalog
 *   - unitPrice / unit_price: net unit price (or raw price when enteredPrice omitted)
 *   - priceInclVat / price_incl_vat: boolean
 *   - vatRate / vat_rate: percentage 0..100
 *   - discount / discount_rate: percentage 0..100
 *
 * Guarantees netTotalCents + vatAmountCents === grossTotalCents.
 */
export function calculateReceiptLine(input = {}) {
    const rawQty = Number(input.qty);
    const qty = Number.isFinite(rawQty) && rawQty > 0 ? rawQty : 0;
    const vatRate = clampPercent(input.vatRate ?? input.vat_rate);
    const discount = clampPercent(input.discount ?? input.discount_rate);
    const priceInclVat = (input.priceInclVat ?? input.price_incl_vat) === true;

    const rawEntered = Number(input.enteredPrice ?? input.entered_price);
    const rawUnit = Number(input.unitPrice ?? input.unit_price);
    const hasEntered = Number.isFinite(rawEntered) && rawEntered > 0;
    const hasUnit = Number.isFinite(rawUnit) && rawUnit > 0;
    const enteredPrice = hasEntered ? rawEntered : (hasUnit ? rawUnit : 0);
    const baseUnitPrice = hasUnit ? rawUnit : enteredPrice;

    let unitPrice;
    let discountAmountCents;
    let displayDiscountAmountCents;
    let netTotalCents;
    let vatAmountCents;
    let grossTotalCents;

    if (priceInclVat && vatRate > 0 && enteredPrice > 0) {
        const vatFactor = 1 + vatRate / 100;
        unitPrice = Math.round((enteredPrice / vatFactor) * 10000) / 10000;
        const baseGrossCents = toCents(qty * enteredPrice);
        const grossDiscountCents = toCents(fromCents(baseGrossCents) * (discount / 100));
        grossTotalCents = baseGrossCents - grossDiscountCents;
        netTotalCents = toCents(fromCents(grossTotalCents) / vatFactor);
        vatAmountCents = grossTotalCents - netTotalCents;
        discountAmountCents = toCents(fromCents(grossDiscountCents) / vatFactor);
        displayDiscountAmountCents = grossDiscountCents;
    } else {
        unitPrice = baseUnitPrice;
        const baseTotalCents = toCents(qty * unitPrice);
        discountAmountCents = toCents(fromCents(baseTotalCents) * (discount / 100));
        displayDiscountAmountCents = discountAmountCents;
        netTotalCents = baseTotalCents - discountAmountCents;
        vatAmountCents = toCents(fromCents(netTotalCents) * (vatRate / 100));
        grossTotalCents = netTotalCents + vatAmountCents;
    }

    return {
        qty,
        enteredPrice,
        unitPrice,
        priceInclVat,
        vatRate,
        discount,
        discountAmountCents,
        displayDiscountAmountCents,
        netTotalCents,
        vatAmountCents,
        grossTotalCents,
        discountAmount: fromCents(discountAmountCents),
        displayDiscountAmount: fromCents(displayDiscountAmountCents),
        netTotal: fromCents(netTotalCents),
        vatAmount: fromCents(vatAmountCents),
        grossTotal: fromCents(grossTotalCents),
    };
}

/**
 * Sum already-calculated line items in integer minor units.
 * Guarantees netTotalCents + vatAmountCents === grossTotalCents.
 */
export function calculateReceiptTotals(lines = []) {
    let netTotalCents = 0;
    let vatAmountCents = 0;
    let discountTotalCents = 0;
    let displayDiscountTotalCents = 0;

    for (const line of lines || []) {
        if (!line) continue;
        const netC = Number.isInteger(line.netTotalCents)
            ? line.netTotalCents
            : toCents(line.netTotal ?? line.net_total ?? 0);
        const vatC = Number.isInteger(line.vatAmountCents)
            ? line.vatAmountCents
            : toCents(line.vatAmount ?? line.vat_amount ?? 0);
        const discC = Number.isInteger(line.discountAmountCents)
            ? line.discountAmountCents
            : toCents(line.discountAmount ?? line.discount_amount ?? 0);
        const dispDiscC = Number.isInteger(line.displayDiscountAmountCents)
            ? line.displayDiscountAmountCents
            : (line.displayDiscountAmount !== undefined
                ? toCents(line.displayDiscountAmount)
                : discC);

        netTotalCents += netC;
        vatAmountCents += vatC;
        discountTotalCents += discC;
        displayDiscountTotalCents += dispDiscC;
    }

    const grossTotalCents = netTotalCents + vatAmountCents;

    return {
        netTotalCents,
        vatAmountCents,
        grossTotalCents,
        discountTotalCents,
        displayDiscountTotalCents,
        netTotal: fromCents(netTotalCents),
        vatAmount: fromCents(vatAmountCents),
        grossTotal: fromCents(grossTotalCents),
        discountTotal: fromCents(discountTotalCents),
        displayDiscountTotal: fromCents(displayDiscountTotalCents),
    };
}

/**
 * Calculate all lines and document totals from raw item inputs.
 */
export function calculateReceipt(rawItems = []) {
    const items = (rawItems || []).map((item) => calculateReceiptLine(item));
    const totals = calculateReceiptTotals(items);
    return { items, totals };
}

/**
 * Check whether a numeric price can be represented unambiguously with 2 decimal places.
 */
export function hasExactTwoDecimals(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return false;
    return Math.abs(num * 100 - Math.round(num * 100)) < 1e-6;
}

/**
 * Format the compact quantity & unit-price summary for receipt previews without
 * back-calculating gross / qty (which causes arithmetic contradictions like
 * "3 × £23.99" next to "£71.96").
 *
 * Uses the original entered unit price with explicit VAT inclusion/exclusion
 * when representable at 2 decimal places; otherwise shows only quantity (and
 * discount if any) so the displayed multiplication never contradicts the total.
 */
export function formatReceiptLineQtySummary(line, options = {}) {
    if (!line) return '';
    const qty = Number(line.qty) || 0;
    const discount = clampPercent(line.discount ?? line.discount_rate);
    const vatRate = clampPercent(line.vatRate ?? line.vat_rate);
    const priceInclVat = (line.priceInclVat ?? line.price_incl_vat) === true;
    const enteredPrice = Number(line.enteredPrice ?? line.entered_price ?? line.unitPrice ?? line.unit_price ?? 0);
    const formatMoney = typeof options.formatMoney === 'function'
        ? options.formatMoney
        : (v) => Number(v || 0).toFixed(2);
    const plusVatTemplate = options.plusVatTemplate || '+{rate}% VAT';
    const inclVatTemplate = options.inclVatTemplate || 'incl. {rate}% VAT';

    const formatRate = (r) => String(Number(r.toFixed(4)));
    const discText = discount > 0 ? `−${formatRate(discount)}%` : '';

    if (qty <= 1) {
        return discText;
    }

    if (!Number.isFinite(enteredPrice) || enteredPrice < 0 || !hasExactTwoDecimals(enteredPrice)) {
        return discText ? `×${qty} (${discText})` : `×${qty}`;
    }

    const base = `${qty} × ${formatMoney(enteredPrice)}`;
    const rateStr = formatRate(vatRate);

    if (vatRate <= 0) {
        return discText ? `${base} (${discText})` : base;
    }

    if (priceInclVat) {
        const inclText = inclVatTemplate.replace('{rate}', rateStr);
        return discText
            ? `${base} (${discText}, ${inclText})`
            : `${base} (${inclText})`;
    }

    const plusText = plusVatTemplate.replace('{rate}', rateStr);
    return discText
        ? `${base} (${discText}) ${plusText}`
        : `${base} ${plusText}`;
}
