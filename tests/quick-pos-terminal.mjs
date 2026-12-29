import assert from 'node:assert/strict';
import { WARRANTY_LIMITS, validateWarrantyInput } from '../js/warranty-utils.js';
import {
    POS_EXPLICIT_NONE,
    buildPosStorageKey,
    resolveEffectiveTerminalId,
} from '../js/pos-terminal-utils.js';

// ============================================================================
// 1. Unified WARRANTY_LIMITS & validateWarrantyInput regression matrix
// ============================================================================
assert.equal(WARRANTY_LIMITS.months, 1200);
assert.equal(WARRANTY_LIMITS.days, 3650);

const validCases = [
    ['0', 'days', 0, 0],
    ['30', 'days', 0, 30],
    ['90', 'days', 0, 90],
    ['180', 'days', 0, 180],
    ['3650', 'days', 0, 3650],
    ['1200', 'months', 1200, 0],
    ['', 'months', 0, 0],
    ['', 'days', 0, 0],
    [null, 'months', 0, 0],
];
for (const [val, unit, expM, expD] of validCases) {
    const res = validateWarrantyInput(val, unit);
    assert.equal(res.ok, true, `Expected valid for (${val}, ${unit})`);
    assert.equal(res.warrantyMonths, expM);
    assert.equal(res.warrantyDays, expD);
}

const invalidCases = [
    ['3651', 'days'],
    ['1201', 'months'],
    ['-1', 'months'],
    ['-1', 'days'],
    ['1.5', 'months'],
    ['1.5', 'days'],
    ['-0.4', 'months'],
    ['abc', 'months'],
];
for (const [val, unit] of invalidCases) {
    const res = validateWarrantyInput(val, unit);
    assert.equal(res.ok, false, `Expected invalid for (${val}, ${unit})`);
}

// ============================================================================
// 2. Real app POS selection logic (js/pos-terminal-utils.js) across 12 scenarios
// ============================================================================
function createPosSession() {
    const storage = new Map();
    const state = {
        userId: 'user-owner',
        shopId: 'shop-a',
        terminals: [
            { id: 'reg-lon-1', shop_id: 'shop-a', location_id: 'loc-lon', name: 'London Register 1', is_active: true },
            { id: 'reg-lon-2', shop_id: 'shop-a', location_id: 'loc-lon', name: 'London Register 2', is_active: true },
            { id: 'reg-man-1', shop_id: 'shop-a', location_id: 'loc-man', name: 'Manchester Register 1', is_active: true },
        ],
        selectedLocationId: 'loc-lon',
        selectedTerminalId: null,
        cart: [],
    };

    const getKey = (locId) => buildPosStorageKey({ userId: state.userId, shopId: state.shopId, locationId: locId });
    const getSaved = (locId) => storage.get(getKey(locId)) ?? '';
    const save = (id, locId) => {
        storage.set(getKey(locId), id ? String(id) : POS_EXPLICIT_NONE);
    };
    const shopTerms = () => state.terminals.filter((t) => t.shop_id === state.shopId);
    const getEffective = (locId) => resolveEffectiveTerminalId({
        terminals: shopTerms(),
        locationId: locId,
        selectedTerminalId: state.selectedTerminalId,
        savedRaw: getSaved(locId),
    });
    const selectTerminal = (val) => {
        state.selectedTerminalId = val;
        save(val, state.selectedLocationId);
    };
    const switchLocation = (nextLocId, confirmClear = true) => {
        if (state.cart.length > 0 && nextLocId !== state.selectedLocationId) {
            if (!confirmClear) return false;
            state.cart = [];
        }
        state.selectedLocationId = nextLocId;
        state.selectedTerminalId = null;
        return true;
    };
    const reopen = () => {
        state.selectedTerminalId = null;
    };
    const buildIssuePayload = () => ({
        shop_id: state.shopId,
        location_id: state.selectedLocationId,
        pos_terminal_id: getEffective(state.selectedLocationId) || null,
    });

    return { state, selectTerminal, switchLocation, reopen, buildIssuePayload };
}

const h = createPosSession();

// 1. London -> select Register 2
h.selectTerminal('reg-lon-2');
assert.deepEqual(h.buildIssuePayload(), { shop_id: 'shop-a', location_id: 'loc-lon', pos_terminal_id: 'reg-lon-2' });

// 2. Switch to Manchester (1 active register -> auto-selected)
h.switchLocation('loc-man');
assert.deepEqual(h.buildIssuePayload(), { shop_id: 'shop-a', location_id: 'loc-man', pos_terminal_id: 'reg-man-1' });

// 3. Return to London -> Register 2 restored
h.switchLocation('loc-lon');
assert.deepEqual(h.buildIssuePayload(), { shop_id: 'shop-a', location_id: 'loc-lon', pos_terminal_id: 'reg-lon-2' });

// 4. London -> explicitly choose No register
h.selectTerminal('');
assert.deepEqual(h.buildIssuePayload(), { shop_id: 'shop-a', location_id: 'loc-lon', pos_terminal_id: null });

// 5. Switch to Manchester -> Manchester Register 1 restored (NOT overwritten by London's No register)
h.switchLocation('loc-man');
assert.deepEqual(h.buildIssuePayload(), { shop_id: 'shop-a', location_id: 'loc-man', pos_terminal_id: 'reg-man-1' });

// 6. Switch to Liverpool (0 registers -> null)
h.switchLocation('loc-liv');
assert.deepEqual(h.buildIssuePayload(), { shop_id: 'shop-a', location_id: 'loc-liv', pos_terminal_id: null });

// 7. Return to London -> explicit No register preserved
h.switchLocation('loc-lon');
assert.deepEqual(h.buildIssuePayload(), { shop_id: 'shop-a', location_id: 'loc-lon', pos_terminal_id: null });

// 8. Close & reopen Quick POS -> explicit No register preserved
h.reopen();
assert.deepEqual(h.buildIssuePayload(), { shop_id: 'shop-a', location_id: 'loc-lon', pos_terminal_id: null });

// 9. Deactivate selected register -> unavailable register NOT used and NOT silently replaced by Register 1
h.selectTerminal('reg-lon-2');
h.state.terminals.find((t) => t.id === 'reg-lon-2').is_active = false;
h.reopen();
assert.deepEqual(h.buildIssuePayload(), { shop_id: 'shop-a', location_id: 'loc-lon', pos_terminal_id: null });

// 10. Switch location with filled cart & cancel -> cart and location preserved
h.state.cart = [{ itemName: 'Screen repair', qty: 1 }];
assert.equal(h.switchLocation('loc-man', false), false);
assert.equal(h.state.selectedLocationId, 'loc-lon');
assert.equal(h.state.cart.length, 1);

// 11. Switch business -> previous shop choice does not bleed
h.state.terminals.find((t) => t.id === 'reg-lon-2').is_active = true;
h.selectTerminal('reg-lon-2');
h.state.shopId = 'shop-b';
h.reopen();
assert.equal(h.buildIssuePayload().pos_terminal_id, null);

// 12. Switch user -> previous user choice does not bleed
h.state.shopId = 'shop-a';
h.state.userId = 'user-cashier';
h.reopen();
assert.equal(h.buildIssuePayload().pos_terminal_id, null);

console.log('PASS quick-pos-terminal.mjs');
