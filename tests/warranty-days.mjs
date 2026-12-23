import {getWarrantyTotalDays as days} from '../js/warranty-utils.js';
import assert from 'node:assert/strict';
for (const [date,months,total] of [['2024-01-31',1,29],['2025-01-31',1,28],['2024-02-29',12,365],['2023-03-01',12,366],['2023-01-01',24,731],['2025-03-01',1,31]]) {
    assert.equal(days({purchase_date:date,warranty_months:months}),total);
}
assert.equal(days({purchase_date:'2026-03-28',warranty_end_date:'2026-03-30',warranty_months:1}),2);
assert.equal(days({warranty_days:14}),14);
assert.equal(days({warranty_months:0}),0);
console.log('Warranty tests passed');
