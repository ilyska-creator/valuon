// Shared cart/draft currency guard for Regular Cashier, Quick POS, and Buyer Pass.
// Product invariant: ONE BUSINESS — ONE CURRENCY.
// Never silently convert or relabel monetary values entered in an older currency.

const ISO_CURRENCY_RE = /^[A-Z]{3}$/;
const DISALLOWED_CURRENCIES = new Set(['XXX', 'ZZZ', 'AAA']);

export function normalizeCartCurrency(raw) {
    if (typeof raw !== 'string') return null;
    const s = raw.trim().toUpperCase();
    if (!ISO_CURRENCY_RE.test(s) || DISALLOWED_CURRENCIES.has(s)) return null;
    return s;
}

export function resolveInitialCartCurrency(shopCurrency) {
    return normalizeCartCurrency(shopCurrency) || 'EUR';
}

/**
 * Detect whether a cart or draft contains user-entered monetary values.
 * Supports both Regular Cashier rows ({ price }) and Quick POS items ({ unitPrice, enteredPrice }).
 */
export function hasMonetaryValues(items) {
    if (!Array.isArray(items) || items.length === 0) return false;
    return items.some((it) => {
        if (!it || typeof it !== 'object') return false;
        const candidates = [it.price, it.unitPrice, it.unit_price, it.enteredPrice, it.entered_price];
        return candidates.some((val) => {
            if (val === '' || val === null || val === undefined) return false;
            const n = Number(val);
            return Number.isFinite(n) && n > 0;
        });
    });
}

/**
 * Extract the original currency from a saved draft (supporting both new drafts
 * with explicit `currency` and legacy drafts that may carry a pendingIssue snapshot).
 */
export function extractDraftCurrency(draft) {
    if (!draft || typeof draft !== 'object') return null;
    const direct = normalizeCartCurrency(draft.currency ?? draft.cart_currency);
    if (direct) return direct;
    if (draft.pendingIssue?.fingerprint && typeof draft.pendingIssue.fingerprint === 'string') {
        try {
            const parsed = JSON.parse(draft.pendingIssue.fingerprint);
            const fromPending = normalizeCartCurrency(parsed?.expected_currency ?? parsed?.currency);
            if (fromPending) return fromPending;
        } catch (_) { /* ignore malformed legacy fingerprint */ }
    }
    return null;
}

/**
 * Evaluate whether the current cart/draft has a currency conflict against the
 * authoritative business currency.
 */
export function evaluateCartCurrencyConflict({
    cartCurrency,
    shopCurrency,
    hasItems = false,
    hasMonetary = false,
    legacyUnknownCurrency = false,
}) {
    const normShop = resolveInitialCartCurrency(shopCurrency);
    const normCart = normalizeCartCurrency(cartCurrency);

    if (!hasItems && !hasMonetary) {
        return {
            conflict: false,
            reason: null,
            fromCurrency: null,
            toCurrency: normShop,
            nextCartCurrency: normShop,
        };
    }

    if (legacyUnknownCurrency && !normCart && hasMonetary) {
        return {
            conflict: true,
            reason: 'legacy_unknown',
            fromCurrency: null,
            toCurrency: normShop,
            nextCartCurrency: null,
        };
    }

    if (normCart && normCart !== normShop) {
        return {
            conflict: true,
            reason: 'currency_changed',
            fromCurrency: normCart,
            toCurrency: normShop,
            nextCartCurrency: normCart,
        };
    }

    return {
        conflict: false,
        reason: null,
        fromCurrency: normCart || normShop,
        toCurrency: normShop,
        nextCartCurrency: normCart || normShop,
    };
}

/**
 * Format a numeric amount strictly in the given ISO currency code so stale
 * carts keep showing their original currency symbol until the user reviews prices.
 */
export function formatMoneyInCurrency(amount, currencyCode, lang = 'en') {
    const code = resolveInitialCartCurrency(currencyCode);
    const num = Number(amount);
    const safe = Number.isFinite(num) ? num : 0;
    try {
        return new Intl.NumberFormat(lang || 'en', {
            style: 'currency',
            currency: code,
        }).format(safe);
    } catch (_) {
        return `${safe.toFixed(2)} ${code}`;
    }
}

/**
 * Build a localized, user-facing currency conflict message without exposing
 * internal error codes (`currency_mismatch` / `CURRENCY_MISMATCH`).
 */
export function buildCurrencyConflictMessage(tFn, { fromCurrency, toCurrency, legacyUnknown = false }) {
    const to = resolveInitialCartCurrency(toCurrency);
    const from = normalizeCartCurrency(fromCurrency);
    if (legacyUnknown || !from) {
        const msg = typeof tFn === 'function' ? tFn('biz_currency_legacy_draft_msg', { to }) : '';
        if (msg && msg !== 'biz_currency_legacy_draft_msg') return msg;
        return `This draft was saved without currency information. Review your prices in ${to} before issuing this receipt.`;
    }
    const msg = typeof tFn === 'function' ? tFn('biz_currency_changed_msg', { from, to }) : '';
    if (msg && msg !== 'biz_currency_changed_msg') return msg;
    return `The business currency has changed from ${from} to ${to}. Review your prices before issuing this receipt.`;
}

/**
 * Re-fetch the authoritative currency for a shop from Supabase so the UI never
 * relies on stale cached values after a 409 currency_mismatch.
 */
export async function refreshShopCurrencyFromServer(client, shopId) {
    if (!client || !shopId) return { ok: false, currency: null };
    try {
        const { data, error } = await client
            .from('shops')
            .select('id, currency, country')
            .eq('id', shopId)
            .maybeSingle();
        if (error || !data) return { ok: false, currency: null, error };
        const currency = normalizeCartCurrency(data.currency);
        return {
            ok: Boolean(currency),
            currency,
            country: typeof data.country === 'string' ? data.country.trim().toUpperCase() : null,
        };
    } catch (error) {
        return { ok: false, currency: null, error };
    }
}
