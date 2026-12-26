// Only display fields for the saved ledger and its read-only detail panel.
const RECEIPT_FIELDS = [
    'id', 'delivery_channel', 'receipt_number', 'status', 'lifecycle_status', 'status_changed_at',
    'refunded_amount', 'purchase_date', 'created_at', 'claimed_at', 'gross_total',
    'net_total', 'vat_amount', 'currency', 'payment_method', 'pos_serial',
];
const ITEM_FIELDS = [
    'id', 'item_name', 'item_kind', 'qty', 'unit_price', 'vat_rate', 'warranty_months',
    'warranty_days', 'discount_rate', 'category', 'net_total', 'vat_amount',
    'gross_total', 'sort_order', 'refunded_qty',
];

function copyDisplayFields(record, fields) {
    return Object.fromEntries(fields.flatMap(field => {
        const value = record?.[field];
        return value === null || ['string', 'number', 'boolean'].includes(typeof value) ? [[field, value]] : [];
    }));
}

export function buildBusinessReceiptSnapshot(shopId, rows, total, limit) {
    const receipts = rows.slice(0, limit).map(row => ({
        ...copyDisplayFields(row, RECEIPT_FIELDS),
        savedWalkInPending: Boolean(row.savedWalkInPending || (
            row.claim_token && !row.customer_user_id && !row.customer_email && !row.customer_phone
        )),
        receipt_items: Array.isArray(row.receipt_items)
            ? row.receipt_items.map(item => copyDisplayFields(item, ITEM_FIELDS))
            : [],
    })).filter(row => row.id);
    return { shopId, rows: receipts, total: Math.max(receipts.length, Number(total) || 0) };
}
