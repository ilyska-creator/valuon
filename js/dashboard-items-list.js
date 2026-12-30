export const APPROX_EUR_RATES = {
    EUR: 1, USD: 0.92, GBP: 1.17, CHF: 1.06, PLN: 0.23, SEK: 0.088, NOK: 0.086,
    DKK: 0.134, CZK: 0.04, HUF: 0.0025, RON: 0.2, BGN: 0.51, RSD: 0.0085,
    RUB: 0.01, UAH: 0.022, KZT: 0.0019, BYN: 0.28, GEL: 0.34, AMD: 0.0024,
    AZN: 0.54, UZS: 0.000072, MDL: 0.052, KGS: 0.0105, TRY: 0.026,
    JPY: 0.006, CNY: 0.13, KRW: 0.00067, INR: 0.011, THB: 0.027, VND: 0.000036,
    IDR: 0.000058, MYR: 0.21, PHP: 0.016, CAD: 0.66, AUD: 0.60, NZD: 0.54,
    AED: 0.25, SAR: 0.25, QAR: 0.25, ILS: 0.25, EGP: 0.019, ZAR: 0.05,
    BRL: 0.16, MXN: 0.046, CLP: 0.00095, COP: 0.00022, PEN: 0.25, ISK: 0.0066,
};

export function matchesItemSearch(item, isVerified, searchQuery) {
    const query = String(searchQuery || '').trim().toLowerCase();
    if (!query) return true;
    const fields = isVerified
        ? [item.item_name, item.name, item.shop_name, item.category, item.serial_number, item.receipt_number]
        : [item.name, item.brand, item.store_name, item.serial_number, item.location, item.type];
    return fields.some((v) => v && String(v).toLowerCase().includes(query));
}

export function matchesItemStatusFilter(item, statusFilter, { isNoWarranty, calculateDaysLeft, getStatusInfo }) {
    if (!statusFilter || statusFilter === 'all') return true;
    if (isNoWarranty(item)) return false;
    const daysLeft = calculateDaysLeft(item.warranty_end_date);
    const status = getStatusInfo(daysLeft);
    if (statusFilter === 'warning') {
        return status?.class === 'warning' || status?.class === 'urgent';
    }
    return status?.class === statusFilter;
}

export function getItemDateTs(item, parseLocalDate) {
    const raw = item?.purchase_date || item?.created_at;
    if (!raw) return 0;
    const dt = (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.trim()))
        ? parseLocalDate(raw)
        : new Date(raw);
    const ms = dt ? dt.getTime() : NaN;
    return Number.isFinite(ms) ? ms : 0;
}

export function sortDashboardItems(items, mode, isVerified, { isNoWarranty, calculateDaysLeft, parseLocalDate }) {
    const copy = [...(items || [])];
    const getPrice = (it) => {
        const verified = isVerified === 'mixed' ? Boolean(it._isVerified) : Boolean(isVerified);
        const val = parseFloat(verified ? it.gross_total : it.price);
        if (!Number.isFinite(val) || val <= 0) return null;
        const cur = String(it.currency || 'EUR').trim().toUpperCase();
        const rate = APPROX_EUR_RATES[cur] || 1;
        return val * rate;
    };

    copy.sort((a, b) => {
        if (mode === 'warranty_asc') {
            const noA = isNoWarranty(a);
            const noB = isNoWarranty(b);
            const daysA = noA ? null : calculateDaysLeft(a.warranty_end_date);
            const daysB = noB ? null : calculateDaysLeft(b.warranty_end_date);
            const bucketA = noA ? 2 : (daysA >= 0 ? 0 : 1);
            const bucketB = noB ? 2 : (daysB >= 0 ? 0 : 1);
            if (bucketA !== bucketB) return bucketA - bucketB;
            if (bucketA === 0 && daysA !== daysB) return daysA - daysB;
            if (bucketA === 1 && daysA !== daysB) return daysB - daysA;
            return getItemDateTs(b, parseLocalDate) - getItemDateTs(a, parseLocalDate);
        }
        if (mode === 'price_desc' || mode === 'price_asc') {
            const pa = getPrice(a);
            const pb = getPrice(b);
            if (pa === null && pb === null) return getItemDateTs(b, parseLocalDate) - getItemDateTs(a, parseLocalDate);
            if (pa === null) return 1;
            if (pb === null) return -1;
            if (pa !== pb) return mode === 'price_desc' ? pb - pa : pa - pb;
            return getItemDateTs(b, parseLocalDate) - getItemDateTs(a, parseLocalDate);
        }
        return getItemDateTs(b, parseLocalDate) - getItemDateTs(a, parseLocalDate);
    });
    return copy;
}

export function getListItemKind(item, fallbackKind = 'mine') {
    if (item && typeof item._isVerified === 'boolean') {
        return item._isVerified ? 'verified' : 'mine';
    }
    return fallbackKind === 'verified' ? 'verified' : 'mine';
}

export function buildFilteredSortedItemsList({
    tab = 'all',
    mineItems = [],
    verifiedItems = [],
    search = '',
    statusFilter = 'all',
    sortMode = 'newest',
    isNoWarranty,
    calculateDaysLeft,
    getStatusInfo,
    parseLocalDate,
}) {
    const mineSrc = Array.isArray(mineItems) ? mineItems : [];
    const verifiedSrc = Array.isArray(verifiedItems) ? verifiedItems : [];
    const statusDeps = { isNoWarranty, calculateDaysLeft, getStatusInfo };
    const sortDeps = { isNoWarranty, calculateDaysLeft, parseLocalDate };

    if (tab === 'mine') {
        const filtered = mineSrc.filter((it) =>
            matchesItemSearch(it, false, search) && matchesItemStatusFilter(it, statusFilter, statusDeps)
        );
        return sortDashboardItems(filtered, sortMode, false, sortDeps);
    }

    if (tab === 'verified') {
        const filtered = verifiedSrc.filter((it) =>
            matchesItemSearch(it, true, search) && matchesItemStatusFilter(it, statusFilter, statusDeps)
        );
        return sortDashboardItems(filtered, sortMode, true, sortDeps);
    }

    const combined = [
        ...verifiedSrc
            .filter((it) => matchesItemSearch(it, true, search) && matchesItemStatusFilter(it, statusFilter, statusDeps))
            .map((it) => ({ ...it, _isVerified: true })),
        ...mineSrc
            .filter((it) => matchesItemSearch(it, false, search) && matchesItemStatusFilter(it, statusFilter, statusDeps))
            .map((it) => ({ ...it, _isVerified: false })),
    ];
    return sortDashboardItems(combined, sortMode, 'mixed', sortDeps);
}

export function findItemIndexInList(list, kind, id, tab = kind) {
    if (!Array.isArray(list) || id == null) return -1;
    const targetKind = kind === 'verified' ? 'verified' : 'mine';
    const targetId = String(id);
    return list.findIndex((x) => getListItemKind(x, tab) === targetKind && String(x.id) === targetId);
}

export function getInspectorNavState(list, kind, id, tab = kind) {
    const safeList = Array.isArray(list) ? list : [];
    const idx = findItemIndexInList(safeList, kind, id, tab);
    return {
        idx,
        total: safeList.length,
        prevDisabled: idx <= 0,
        nextDisabled: idx === -1 || idx >= safeList.length - 1,
        current: idx >= 0 ? safeList[idx] : null,
    };
}

export function resolveInspectorStep(list, kind, id, delta, tab = kind) {
    const safeList = Array.isArray(list) ? list : [];
    const idx = findItemIndexInList(safeList, kind, id, tab);
    if (idx === -1) return null;
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= safeList.length) return null;
    const item = safeList[nextIdx];
    return {
        idx,
        nextIdx,
        total: safeList.length,
        item,
        kind: getListItemKind(item, tab),
    };
}
