import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    buildFilteredSortedItemsList,
    findItemIndexInList,
    getInspectorNavState,
    resolveInspectorStep,
} from '../js/dashboard-items-list.js';
import {
    calculateDaysLeft,
    isNoWarranty,
    parseLocalDate,
} from '../js/warranty-utils.js';

function getStatusInfo(daysLeft) {
    if (daysLeft === null || daysLeft === undefined) return { class: 'none' };
    if (daysLeft < 0) return { class: 'expired' };
    if (daysLeft <= 7) return { class: 'urgent' };
    if (daysLeft <= 30) return { class: 'warning' };
    return { class: 'active' };
}

function isoOffsetDays(deltaDays) {
    const d = new Date();
    d.setDate(d.getDate() + deltaDays);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
}

const activeEnd = isoOffsetDays(180);
const expiredEnd = isoOffsetDays(-10);
const purchaseDate = isoOffsetDays(-30);

const deps = {
    isNoWarranty,
    calculateDaysLeft,
    getStatusInfo,
    parseLocalDate,
};

// 15 personal items: Item 1 .. Item 15 with prices 1 .. 15, same purchase date so default order is stable 1..15
function make15MineItems({ item2Expired = false } = {}) {
    return Array.from({ length: 15 }, (_, i) => {
        const n = i + 1;
        return {
            id: `mine-${n}`,
            name: `Item ${n}`,
            price: n,
            currency: 'EUR',
            purchase_date: purchaseDate,
            warranty_months: 12,
            warranty_end_date: (item2Expired && n === 2) ? expiredEnd : activeEnd,
        };
    });
}

// 1. Search "Item 1" -> Item 1, Item 10, Item 11..15; Next from Item 1 must open Item 10 (not Item 2)
{
    const mineItems = make15MineItems();
    for (const tab of ['mine', 'all']) {
        const list = buildFilteredSortedItemsList({
            tab,
            mineItems,
            verifiedItems: [],
            search: 'Item 1',
            statusFilter: 'all',
            sortMode: 'newest',
            ...deps,
        });
        assert.deepEqual(
            list.map((it) => it.name),
            ['Item 1', 'Item 10', 'Item 11', 'Item 12', 'Item 13', 'Item 14', 'Item 15'],
            `${tab}: search "Item 1" should return only matching items`
        );

        const navAtFirst = getInspectorNavState(list, 'mine', 'mine-1', tab);
        assert.equal(navAtFirst.idx, 0);
        assert.equal(navAtFirst.total, 7);
        assert.equal(navAtFirst.prevDisabled, true);
        assert.equal(navAtFirst.nextDisabled, false);

        const stepNext = resolveInspectorStep(list, 'mine', 'mine-1', 1, tab);
        assert.equal(stepNext?.item.name, 'Item 10', `${tab}: Next from Item 1 must open Item 10`);
        assert.equal(stepNext?.kind, 'mine');

        const stepBack = resolveInspectorStep(list, 'mine', 'mine-10', -1, tab);
        assert.equal(stepBack?.item.name, 'Item 1', `${tab}: Prev from Item 10 must return to Item 1`);

        const navAtLast = getInspectorNavState(list, 'mine', 'mine-15', tab);
        assert.equal(navAtLast.idx, 6);
        assert.equal(navAtLast.prevDisabled, false);
        assert.equal(navAtLast.nextDisabled, true);
        assert.equal(resolveInspectorStep(list, 'mine', 'mine-15', 1, tab), null);
    }
}

// 2. Status filter excluding Item 2 -> Next from Item 1 must open Item 3
{
    const mineItems = make15MineItems({ item2Expired: true });
    for (const tab of ['mine', 'all']) {
        const list = buildFilteredSortedItemsList({
            tab,
            mineItems,
            verifiedItems: [],
            search: '',
            statusFilter: 'active',
            sortMode: 'newest',
            ...deps,
        });
        assert.equal(list.length, 14);
        assert.equal(findItemIndexInList(list, 'mine', 'mine-2', tab), -1, `${tab}: Item 2 must be excluded`);

        const stepNext = resolveInspectorStep(list, 'mine', 'mine-1', 1, tab);
        assert.equal(stepNext?.item.name, 'Item 3', `${tab}: Next from Item 1 must skip filtered-out Item 2 and open Item 3`);

        const stepBack = resolveInspectorStep(list, 'mine', 'mine-3', -1, tab);
        assert.equal(stepBack?.item.name, 'Item 1', `${tab}: Prev from Item 3 must return to Item 1`);
    }
}

// 3. Sort by price_desc -> Item 15 is first (prev disabled, next enabled -> Item 14); Item 1 is last (next disabled)
// Also verify stepping past ITEMS_PAGE_SIZE (12) reaches items 13..15 (Item 3..Item 1)
{
    const mineItems = make15MineItems();
    for (const tab of ['mine', 'all']) {
        const list = buildFilteredSortedItemsList({
            tab,
            mineItems,
            verifiedItems: [],
            search: '',
            statusFilter: 'all',
            sortMode: 'price_desc',
            ...deps,
        });
        assert.equal(list[0].name, 'Item 15');
        assert.equal(list[1].name, 'Item 14');
        assert.equal(list[14].name, 'Item 1');

        const navFirst = getInspectorNavState(list, 'mine', 'mine-15', tab);
        assert.equal(navFirst.idx, 0);
        assert.equal(navFirst.prevDisabled, true);
        assert.equal(navFirst.nextDisabled, false, `${tab}: Item 15 is first in price_desc, next arrow must be enabled`);

        const stepFrom15 = resolveInspectorStep(list, 'mine', 'mine-15', 1, tab);
        assert.equal(stepFrom15?.item.name, 'Item 14');
        assert.equal(stepFrom15?.nextIdx, 1);

        // Stepping across page size boundary (index 11 -> index 12)
        const stepAcrossPage = resolveInspectorStep(list, 'mine', 'mine-4', 1, tab);
        assert.equal(stepAcrossPage?.idx, 11);
        assert.equal(stepAcrossPage?.nextIdx, 12);
        assert.equal(stepAcrossPage?.item.name, 'Item 3');

        const navLast = getInspectorNavState(list, 'mine', 'mine-1', tab);
        assert.equal(navLast.idx, 14);
        assert.equal(navLast.prevDisabled, false);
        assert.equal(navLast.nextDisabled, true);
        assert.equal(resolveInspectorStep(list, 'mine', 'mine-1', 1, tab), null);
        assert.equal(resolveInspectorStep(list, 'mine', 'mine-1', -1, tab)?.item.name, 'Item 2');
    }
}

// 4. Verified tab sorting, filtering, and search
{
    const verifiedItems = [
        { id: 'v-1', item_name: 'Cable 1', gross_total: 10, currency: 'EUR', purchase_date: purchaseDate, warranty_months: 12, warranty_end_date: activeEnd },
        { id: 'v-2', item_name: 'Cable 2', gross_total: 30, currency: 'EUR', purchase_date: purchaseDate, warranty_months: 12, warranty_end_date: expiredEnd },
        { id: 'v-3', item_name: 'Cable 10', gross_total: 20, currency: 'EUR', purchase_date: purchaseDate, warranty_months: 12, warranty_end_date: activeEnd },
    ];
    const sortedVerified = buildFilteredSortedItemsList({
        tab: 'verified',
        mineItems: make15MineItems(),
        verifiedItems,
        search: '',
        statusFilter: 'active',
        sortMode: 'price_desc',
        ...deps,
    });
    assert.deepEqual(sortedVerified.map((it) => it.id), ['v-3', 'v-1']);
    const navV3 = getInspectorNavState(sortedVerified, 'verified', 'v-3', 'verified');
    assert.equal(navV3.prevDisabled, true);
    assert.equal(navV3.nextDisabled, false);
    assert.equal(resolveInspectorStep(sortedVerified, 'verified', 'v-3', 1, 'verified')?.item.id, 'v-1');
    // Mine item is not in verified tab
    assert.equal(findItemIndexInList(sortedVerified, 'mine', 'mine-1', 'verified'), -1);
}

// 5. Combined "all" tab with mixed verified + mine items AND colliding IDs
{
    const mineItems = [
        { id: 'shared-1', name: 'Personal Shared', price: 50, currency: 'EUR', purchase_date: purchaseDate, warranty_months: 12, warranty_end_date: activeEnd },
        { id: 'mine-top', name: 'Personal Top', price: 300, currency: 'EUR', purchase_date: purchaseDate, warranty_months: 12, warranty_end_date: activeEnd },
    ];
    const verifiedItems = [
        { id: 'shared-1', item_name: 'Verified Shared', gross_total: 150, currency: 'EUR', purchase_date: purchaseDate, warranty_months: 12, warranty_end_date: activeEnd },
    ];

    const allList = buildFilteredSortedItemsList({
        tab: 'all',
        mineItems,
        verifiedItems,
        search: '',
        statusFilter: 'all',
        sortMode: 'price_desc',
        ...deps,
    });

    // Order by price_desc: mine-top (300), verified shared-1 (150), mine shared-1 (50)
    assert.deepEqual(
        allList.map((it) => `${it._isVerified ? 'verified' : 'mine'}:${it.id}`),
        ['mine:mine-top', 'verified:shared-1', 'mine:shared-1']
    );

    const navVerShared = getInspectorNavState(allList, 'verified', 'shared-1', 'all');
    assert.equal(navVerShared.idx, 1);
    assert.equal(navVerShared.prevDisabled, false);
    assert.equal(navVerShared.nextDisabled, false);

    const stepDown = resolveInspectorStep(allList, 'verified', 'shared-1', 1, 'all');
    assert.equal(stepDown?.kind, 'mine');
    assert.equal(stepDown?.item.id, 'shared-1');
    assert.equal(stepDown?.nextIdx, 2);

    const stepUp = resolveInspectorStep(allList, 'verified', 'shared-1', -1, 'all');
    assert.equal(stepUp?.kind, 'mine');
    assert.equal(stepUp?.item.id, 'mine-top');
    assert.equal(stepUp?.nextIdx, 0);

    const navMineShared = getInspectorNavState(allList, 'mine', 'shared-1', 'all');
    assert.equal(navMineShared.idx, 2);
    assert.equal(navMineShared.prevDisabled, false);
    assert.equal(navMineShared.nextDisabled, true);

    const stepBackFromMineShared = resolveInspectorStep(allList, 'mine', 'shared-1', -1, 'all');
    assert.equal(stepBackFromMineShared?.kind, 'verified');
    assert.equal(stepBackFromMineShared?.item.id, 'shared-1');
}

// 6. Wiring checks in js/dashboard-items.js
{
    const src = readFileSync(new URL('../js/dashboard-items.js', import.meta.url), 'utf8');
    assert.match(src, /from '\.\/dashboard-items-list\.js\?v=/, 'dashboard-items.js must import dashboard-items-list.js');
    assert.match(src, /buildFilteredSortedItemsList\(/, 'getFilteredActiveItemsList must delegate to buildFilteredSortedItemsList');
    assert.match(src, /if \(tab === 'all' && nextIdx >= visibleAllItemsLimit\)/, 'stepItemPassInspector must expand visibleAllItemsLimit for Show more');
    assert.match(src, /#items-grid-all \.mine-item-card\[data-item-id="\$\{escapedNextId\}"\]\[data-item-kind="\$\{nextKind\}"\]/, 'stepItemPassInspector must match both id and kind in all tab');
    assert.match(src, /openItemPassInspector\(nextKind, next\)/, 'stepItemPassInspector must pass resolved nextKind for mixed all tab');
}
