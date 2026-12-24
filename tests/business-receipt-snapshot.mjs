import assert from 'node:assert/strict';
import { buildBusinessReceiptSnapshot } from '../js/business-receipt-snapshot.js';

const row = {
    id: 'r1', shop_id: 'store', status: 'pending', lifecycle_status: 'partially_refunded',
    gross_total: 12, refunded_amount: 2, status_reason: 'private note',
    claim_token: 'private-token', fiscal_hash: 'signature', short_code: 'code',
    download_url: 'private-url', shop_api_key: 'private-key',
    receipt_items: [{ id: 'i1', qty: 2, refunded_qty: 1, item_name: 'Part', serial_number: 'private-serial' }],
};
const snapshot = buildBusinessReceiptSnapshot('store', [row, { id: 'r2' }], 8, 1);
assert.deepEqual(snapshot, {
    shopId: 'store', total: 8,
    rows: [{
        id: 'r1', status: 'pending', lifecycle_status: 'partially_refunded', gross_total: 12,
        refunded_amount: 2, savedWalkInPending: true,
        receipt_items: [{ id: 'i1', item_name: 'Part', qty: 2, refunded_qty: 1 }],
    }],
});
assert.deepEqual(buildBusinessReceiptSnapshot('store', snapshot.rows, snapshot.total, 1), snapshot);
const other = buildBusinessReceiptSnapshot('other-store', [{ ...row, customer_email: 'buyer@example.test' }], 1, 25);
assert.equal(other.rows[0].savedWalkInPending, false);
assert.equal('customer_email' in other.rows[0], false);
