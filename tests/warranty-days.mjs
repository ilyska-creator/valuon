import {
    getWarrantyTotalDays as days, calculateDaysLeft, formatWarrantyDuration,
    extractActivePartnerWarrantyItems as active,
} from '../js/warranty-utils.js';
import assert from 'node:assert/strict';
for (const [date,months,total] of [['2024-01-31',1,29],['2025-01-31',1,28],['2024-02-29',12,365],['2023-03-01',12,366],['2023-01-01',24,731],['2025-03-01',1,31]]) {
    assert.equal(days({purchase_date:date,warranty_months:months}),total);
}
assert.equal(days({purchase_date:'2026-03-28',warranty_end_date:'2026-03-30',warranty_months:1}),2);
assert.equal(days({warranty_days:14}),14);
assert.equal(days({warranty_months:0}),0);
assert.equal(days({purchase_date:'2026-10-24',warranty_end_date:'2026-10-26'}), 2);
assert.equal(days({purchase_date:'2026-01-31',warranty_months:1,warranty_days:14}), 14);
assert.equal(calculateDaysLeft('2025-02-29'), -999);
assert.equal(formatWarrantyDuration({warranty_days:1}, {long:true}), '1 day');
assert.equal(formatWarrantyDuration({warranty_months:12}, {monthsShort:'мес.'}), '12 мес.');

const line = {
    id:'part', item_name:'Cable', qty:3, refunded_qty:1,
    warranty_months:1, warranty_end_date:'2024-02-29',
};
const receipt = {
    id:'sale', shop_name:'Workshop', purchase_date:'2024-01-31',
    lifecycle_status:'partially_refunded',
    receipt_items:[
        line,
        {...line, id:'returned', refunded_qty:3},
        {...line, id:'no-warranty', warranty_months:0, warranty_end_date:null},
        {...line, id:'repair', qty:1, refunded_qty:0, item_name:'Repair',
            warranty_months:0, warranty_days:14, warranty_end_date:'2024-02-14'},
    ],
};
const rows = active([receipt, {...receipt, lifecycle_status:'voided'},
    {...receipt, lifecycle_status:'refunded'}]);
assert.deepEqual(rows.map(r => [r.id, r.receipt_id, r.active_qty, days(r)]), [
    ['part', 'sale', 2, 29],
    ['repair', 'sale', 1, 14],
]);
console.log('Warranty tests passed');
