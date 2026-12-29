export const WARRANTY_LIMITS = Object.freeze({
    months: 1200,
    days: 3650,
});

export function validateWarrantyInput(rawValue, unit = 'months') {
    const normUnit = unit === 'days' ? 'days' : 'months';
    const max = WARRANTY_LIMITS[normUnit];
    const str = rawValue === null || rawValue === undefined ? '' : String(rawValue).trim();
    if (str === '') {
        return { ok: true, value: 0, unit: normUnit, warrantyMonths: 0, warrantyDays: 0, max };
    }
    if (!/^\d+$/.test(str)) {
        return { ok: false, reason: 'invalid', unit: normUnit, max };
    }
    const num = Number(str);
    if (!Number.isSafeInteger(num) || num < 0) {
        return { ok: false, reason: 'invalid', unit: normUnit, max };
    }
    if (num > max) {
        return { ok: false, reason: 'exceeds_max', unit: normUnit, max };
    }
    return {
        ok: true,
        value: num,
        unit: normUnit,
        warrantyMonths: normUnit === 'months' ? num : 0,
        warrantyDays: normUnit === 'days' ? num : 0,
        max,
    };
}

export function parseLocalDate(dateInput) {
    if (dateInput instanceof Date) {
        return Number.isNaN(dateInput.getTime()) ? null : new Date(dateInput.getFullYear(), dateInput.getMonth(), dateInput.getDate());
    }
    if (typeof dateInput === 'string') {
        const trimmed = dateInput.trim();
        const isoDateMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s]00:00(?::00(?:\.\d+)?)?(?:Z|[+-]00:?00)?$)/);
        if (isoDateMatch) {
            const year = Number(isoDateMatch[1]);
            const month = Number(isoDateMatch[2]);
            const day = Number(isoDateMatch[3]);
            const dt = new Date(year, month - 1, day);
            if (dt.getFullYear() === year && dt.getMonth() === month - 1 && dt.getDate() === day) return dt;
            return null;
        }
        const parsed = new Date(trimmed);
        return Number.isNaN(parsed.getTime()) ? null : new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
    }
    const parsed = new Date(dateInput);
    return Number.isNaN(parsed.getTime()) ? null : new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
}

export function calculateDaysLeft(warrantyEndDate) {
    let endUtcMs;

    if (warrantyEndDate instanceof Date) {
        if (Number.isNaN(warrantyEndDate.getTime())) return -999;
        endUtcMs = Date.UTC(warrantyEndDate.getFullYear(), warrantyEndDate.getMonth(), warrantyEndDate.getDate());
    } else if (typeof warrantyEndDate === 'string') {
        const trimmed = warrantyEndDate.trim();
        const isoDateMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s]00:00(?::00(?:\.\d+)?)?(?:Z|[+-]00:?00)?$)/);
        if (isoDateMatch) {
            const year = Number(isoDateMatch[1]);
            const month = Number(isoDateMatch[2]);
            const day = Number(isoDateMatch[3]);
            const check = new Date(year, month - 1, day);
            if (check.getFullYear() !== year || check.getMonth() !== month - 1 || check.getDate() !== day) return -999;
            endUtcMs = Date.UTC(year, month - 1, day);
        } else {
            const parsed = new Date(trimmed);
            if (Number.isNaN(parsed.getTime())) return -999;
            endUtcMs = Date.UTC(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
        }
    } else {
        return -999;
    }

    const now = new Date();
    const todayUtcMs = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    const days = Math.round((endUtcMs - todayUtcMs) / 86400000);
    return Number.isFinite(days) ? days : -999;
}

export function isNoWarranty(item) {
    if (!item) return true;
    const days = Number(item.warranty_days);
    const months = Number(item.warranty_months);
    const hasDays = Number.isFinite(days) && days > 0;
    const hasMonths = Number.isFinite(months) && months > 0;
    if (!hasDays && !hasMonths) return true;
    if (!item.warranty_end_date) return true;
    if (
        item.purchase_date &&
        String(item.purchase_date).slice(0, 10) === String(item.warranty_end_date).slice(0, 10)
    ) {
        return true;
    }
    return false;
}

export function getWarrantyTotalDays(item) {
    const start = item?.purchase_date && parseLocalDate(item.purchase_date);
    const end = item?.warranty_end_date && parseLocalDate(item.warranty_end_date);
    const utc = d => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
    if (start && end) return Math.max(0, (utc(end) - utc(start)) / 86400000);

    const days = Number(item?.warranty_days);
    if (Number.isFinite(days) && days > 0) return days;
    const months = Number(item?.warranty_months);
    if (!start || !Number.isInteger(months) || months <= 0) return 0;
    // Match PostgreSQL calendar months, clamping Jan 31 to the last day of February.
    const target = start.getMonth() + months;
    const last = new Date(Date.UTC(start.getFullYear(), target + 1, 0)).getUTCDate();
    const until = Date.UTC(start.getFullYear(), target, Math.min(last, start.getDate()));
    return Number.isFinite(until) ? (until - utc(start)) / 86400000 : 0;
}

export function formatWarrantyDuration(item, { monthsShort = 'mo', daysShort = 'd', long = false } = {}) {
    const days = Math.trunc(Number(item?.warranty_days ?? item?.warrantyDays ?? 0) || 0);
    if (days > 0) {
        if (long) return days === 1 ? '1 day' : `${days} days`;
        return `${days} ${daysShort}`;
    }
    const months = Math.trunc(Number(item?.warranty_months ?? item?.warrantyMonths ?? 0) || 0);
    if (months > 0) {
        if (long) return months === 1 ? '1 month' : `${months} months`;
        return `${months} ${monthsShort}`;
    }
    return '';
}

export function extractActivePartnerWarrantyItems(receipts) {
    const result = [];
    (receipts || []).forEach((receipt) => {
        const lc = receipt?.lifecycle_status || 'active';
        if (lc === 'voided' || lc === 'refunded') return;
        const lineItems = Array.isArray(receipt?.receipt_items) ? receipt.receipt_items : [];
        lineItems.forEach((it) => {
            const origQty = Math.max(1, parseInt(it?.qty, 10) || 1);
            const refQty = Math.max(0, parseInt(it?.refunded_qty, 10) || 0);
            const activeQty = origQty - refQty;
            if (activeQty <= 0) return;

            const candidate = {
                warranty_months: it.warranty_months,
                warranty_days: it.warranty_days,
                purchase_date: receipt.purchase_date,
                warranty_end_date: it.warranty_end_date,
            };
            if (isNoWarranty(candidate)) return;

            result.push({
                id: it.id,
                receipt_id: receipt.id,
                name: it.item_name || '',
                shop_name: receipt.shop_name || '',
                purchase_date: receipt.purchase_date || null,
                warranty_months: it.warranty_months,
                warranty_days: it.warranty_days || 0,
                warranty_end_date: it.warranty_end_date,
                active_qty: activeQty,
                is_partner: true,
            });
        });
    });
    return result;
}

