// Catalog currency confirmation helper for A1.2 (Stage 2.4.1).
// Product rule: ONE BUSINESS — ONE CURRENCY.
// Before the first receipt, changing currency when the catalog already contains
// items (including hidden/inactive items) requires explicit owner confirmation.
// Prices are NEVER auto-converted.

import { normalizeCartCurrency, formatMoneyInCurrency } from './cart-currency-guard.js?v=202701020402';

/**
 * Fetch authoritative total count of ALL catalog items (active + hidden/archived)
 * and up to 3 real item examples from Supabase.
 * Never treats a fetch error as an empty catalog.
 */
export async function fetchCatalogCurrencyImpact(client, shopId) {
    if (!client || !shopId) {
        return { ok: false, count: null, fingerprint: null, items: [], error: 'missing_context' };
    }
    try {
        // Preferred single-snapshot server RPC: returns authoritative currency, exact count,
        // deterministic server-side catalog fingerprint (covering id, price, is_active, name),
        // and up to 3 real item examples from one consistent snapshot without downloading the full catalog.
        if (typeof client.rpc === 'function') {
            const { data, error } = await client.rpc('get_shop_catalog_currency_impact', {
                p_shop_id: shopId,
            });
            if (!error && data && typeof data === 'object' && typeof data.count === 'number') {
                const rawItems = Array.isArray(data.items) ? data.items : [];
                return {
                    ok: true,
                    currency: normalizeCartCurrency(data.currency),
                    count: data.count,
                    fingerprint: typeof data.fingerprint === 'string' && data.fingerprint.trim()
                        ? data.fingerprint.trim()
                        : null,
                    items: rawItems.slice(0, 3).map((row) => ({
                        id: row.id,
                        name: String(row.name || '').trim(),
                        price: Number.isFinite(Number(row.price)) ? Number(row.price) : 0,
                        is_active: row.is_active !== false,
                    })),
                };
            }
            // Only fall back to direct table queries when the RPC is not yet deployed (42883 / PGRST202).
            const errCode = String(error?.code || '');
            const errMsg = String(error?.message || '');
            const isMissingRpc = errCode === '42883' || errCode === 'PGRST202' || errMsg.includes('Could not find the function');
            if (error && !isMissingRpc) {
                return { ok: false, count: null, fingerprint: null, items: [], error };
            }
        }

        const [countRes, sampleRes] = await Promise.all([
            client
                .from('shop_products')
                .select('id', { count: 'exact', head: true })
                .eq('shop_id', shopId),
            client
                .from('shop_products')
                .select('id, name, price, is_active')
                .eq('shop_id', shopId)
                .order('is_active', { ascending: false })
                .order('price', { ascending: false })
                .order('name', { ascending: true })
                .limit(3),
        ]);

        if (countRes?.error) {
            return { ok: false, count: null, fingerprint: null, items: [], error: countRes.error };
        }
        if (sampleRes?.error) {
            return { ok: false, count: null, fingerprint: null, items: [], error: sampleRes.error };
        }

        const rawItems = Array.isArray(sampleRes?.data) ? sampleRes.data : [];
        const totalCount = typeof countRes?.count === 'number' && Number.isFinite(countRes.count)
            ? countRes.count
            : rawItems.length;

        return {
            ok: true,
            currency: null,
            count: totalCount,
            fingerprint: null,
            items: rawItems.slice(0, 3).map((row) => ({
                id: row.id,
                name: String(row.name || '').trim(),
                price: Number.isFinite(Number(row.price)) ? Number(row.price) : 0,
                is_active: row.is_active !== false,
            })),
        };
    } catch (error) {
        return { ok: false, count: null, fingerprint: null, items: [], error };
    }
}

/**
 * Format up to 3 real catalog examples showing before -> after currency symbols
 * while preserving numeric amounts and respecting each currency's decimal precision.
 */
export function buildCatalogPriceExamples(items, fromCurrency, toCurrency, lang = 'en') {
    const from = normalizeCartCurrency(fromCurrency) || 'EUR';
    const to = normalizeCartCurrency(toCurrency) || 'EUR';
    if (!Array.isArray(items) || items.length === 0) return [];
    return items.slice(0, 3).map((it) => {
        const price = Number.isFinite(Number(it?.price)) ? Number(it.price) : 0;
        return {
            id: it?.id || null,
            name: String(it?.name || '').trim(),
            price,
            fromFormatted: formatMoneyInCurrency(price, from, lang),
            toFormatted: formatMoneyInCurrency(price, to, lang),
        };
    });
}

/**
 * Decide whether saving business settings requires the catalog currency confirmation modal.
 */
export function decideCatalogCurrencyConfirm({
    oldCurrency,
    newCurrency,
    hasReceipts = false,
    impact = null,
}) {
    const oldCurr = normalizeCartCurrency(oldCurrency);
    const newCurr = normalizeCartCurrency(newCurrency);

    if (!newCurr || !oldCurr || oldCurr === newCurr) {
        return { action: 'save_directly' };
    }
    if (hasReceipts) {
        return { action: 'locked_after_receipts' };
    }
    if (!impact || impact.ok !== true || typeof impact.count !== 'number') {
        return { action: 'error_loading_catalog' };
    }
    if (impact.count === 0) {
        return { action: 'save_directly' };
    }
    return {
        action: 'require_confirm',
        count: impact.count,
        fingerprint: impact.fingerprint || null,
        fromCurrency: impact.currency || oldCurr,
        toCurrency: newCurr,
        items: Array.isArray(impact.items) ? impact.items.slice(0, 3) : [],
    };
}
