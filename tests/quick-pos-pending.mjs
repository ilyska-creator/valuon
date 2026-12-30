import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    QPOS_PENDING_PREFIX,
    QPOS_RESOLUTION_PREFIX,
    buildQuickPosPendingKey,
    hashQuickPosFingerprint,
    saveQuickPosPending,
    updateQuickPosPendingStatus,
    saveQuickPosResolution,
    loadQuickPosResolution,
    reconcileQuickPosCrossTabState,
    listQuickPosPending,
    loadQuickPosPending,
    hasUserPendingQuickPos,
    clearQuickPosPending,
    clearAllQuickPosPending,
    acquireQuickPosIssueLock,
    extractEdgeInvokeError,
    classifyQuickPosIssueOutcome,
    checkQuickPosPendingStatus,
    cancelQuickPosPendingAttempt,
} from '../js/quick-pos-pending.js';

function createMemoryStorage() {
    const map = new Map();
    return {
        get length() { return map.size; },
        key(i) { return Array.from(map.keys())[i] ?? null; },
        getItem(k) { return map.has(k) ? map.get(k) : null; },
        setItem(k, v) { map.set(String(k), String(v)); },
        removeItem(k) { map.delete(String(k)); },
        clear() { map.clear(); },
        _dump() { return Object.fromEntries(map.entries()); },
    };
}

function createFakeLocks() {
    const held = new Set();
    return {
        async request(name, opts, cb) {
            if (opts?.ifAvailable && held.has(name)) {
                return await cb(null);
            }
            held.add(name);
            try {
                return await cb({ name });
            } finally {
                held.delete(name);
            }
        },
    };
}

const storage = createMemoryStorage();
const basePayload = {
    shop_id: 'shop-1',
    location_id: 'loc-london',
    payment_method: 'card',
    pos_terminal_id: 'pos-1',
    customer_email: 'private-buyer@example.com',
    items: [{ item_name: 'Screen', serial_number: 'IMEI-SECRET-999', qty: 1, unit_price: 19.99, vat_rate: 20 }],
};
const fp1 = hashQuickPosFingerprint(basePayload);
const idemA = 'qpos-idem-000000000000000A';
const idemB = 'qpos-idem-000000000000000B';
const iso1 = '2026-12-30T10:00:00.000Z';

// ============================================================================
// Scenario 1 & 4: Late clear of op A MUST NOT delete op B (two-tab race fix)
// ============================================================================
const saveA = saveQuickPosPending({
    userId: 'user-1', shopId: 'shop-1', idempotencyKey: idemA,
    purchaseDate: iso1, fingerprint: fp1, status: 'sending',
    itemCount: 1, grossTotal: 23.99, currency: 'GBP', paymentMethod: 'card',
}, storage);
const saveB = saveQuickPosPending({
    userId: 'user-1', shopId: 'shop-1', idempotencyKey: idemB,
    purchaseDate: iso1, fingerprint: fp1, status: 'sending',
    itemCount: 2, grossTotal: 47.98, currency: 'GBP', paymentMethod: 'card',
}, storage);
assert.equal(saveA.ok, true);
assert.equal(saveB.ok, true);
assert.equal(listQuickPosPending('user-1', 'shop-1', storage).length, 2);

// Non-PII check
const rawDump = JSON.stringify(storage._dump());
assert.ok(!rawDump.includes('private-buyer@example.com'), 'Must never persist customer email');
assert.ok(!rawDump.includes('IMEI-SECRET-999'), 'Must never persist customer IMEI');

// Tab A finishes and clears ONLY idemA -> idemB MUST survive intact!
const clearA = clearQuickPosPending('user-1', 'shop-1', idemA, storage);
assert.equal(clearA.ok, true);
assert.equal(loadQuickPosPending('user-1', 'shop-1', storage, { idempotencyKey: idemA }), null);
const activeAfterAClears = loadQuickPosPending('user-1', 'shop-1', storage);
assert.equal(activeAfterAClears?.idempotencyKey, idemB, 'Late clear of A must NOT delete B');

// ============================================================================
// Scenario 2: Late `unknown` result of op A MUST NOT overwrite B or resurrect A
// ============================================================================
const lateUpdateA = updateQuickPosPendingStatus('user-1', 'shop-1', idemA, 'unknown', storage);
assert.equal(lateUpdateA.ok, false);
assert.equal(lateUpdateA.reason, 'not_found');
assert.equal(loadQuickPosPending('user-1', 'shop-1', storage, { idempotencyKey: idemA }), null, 'Cleared A must not be resurrected');
assert.equal(loadQuickPosPending('user-1', 'shop-1', storage)?.idempotencyKey, idemB, 'B must remain untouched');

// Updating B to unknown works and only touches B
const updateB = updateQuickPosPendingStatus('user-1', 'shop-1', idemB, 'unknown', storage);
assert.equal(updateB.ok, true);
assert.equal(loadQuickPosPending('user-1', 'shop-1', storage, { idempotencyKey: idemB })?.status, 'unknown');

// ============================================================================
// Scenario 3: Simultaneous issuance start in two tabs (Web Locks API)
// ============================================================================
const fakeLocks = createFakeLocks();
let releaseTabA;
const tabAGate = new Promise((r) => { releaseTabA = r; });

const tabAPromise = acquireQuickPosIssueLock('user-1', 'shop-1', async () => {
    await tabAGate;
    return 'tab-a-done';
}, fakeLocks);

// Tab B (same user + same shop) is immediately rejected with lock_busy
const tabBResult = await acquireQuickPosIssueLock('user-1', 'shop-1', async () => 'tab-b-should-not-run', fakeLocks);
assert.equal(tabBResult.acquired, false);
assert.equal(tabBResult.reason, 'lock_busy');

// Different user OR different shop is NOT blocked!
const otherUserRes = await acquireQuickPosIssueLock('user-2', 'shop-1', async () => 'user-2-ok', fakeLocks);
assert.equal(otherUserRes.acquired, true);
assert.equal(otherUserRes.result, 'user-2-ok');
const otherShopRes = await acquireQuickPosIssueLock('user-1', 'shop-2', async () => 'shop-2-ok', fakeLocks);
assert.equal(otherShopRes.acquired, true);
assert.equal(otherShopRes.result, 'shop-2-ok');

releaseTabA();
const tabAResult = await tabAPromise;
assert.equal(tabAResult.acquired, true);
assert.equal(tabAResult.result, 'tab-a-done');

// Fallback when Web Locks API is unavailable (locksApi = null)
const fallbackLockRes = await acquireQuickPosIssueLock('user-1', 'shop-1', async () => 'fallback-ok', null);
assert.equal(fallbackLockRes.acquired, true);
assert.equal(fallbackLockRes.result, 'fallback-ok');

// ============================================================================
// Scenario 5: Reload after connection loss & FunctionsHttpError classification
// ============================================================================
const reloadedB = loadQuickPosPending('user-1', 'shop-1', storage);
assert.equal(reloadedB?.idempotencyKey, idemB);
assert.equal(reloadedB?.purchaseDate, iso1);
assert.equal(reloadedB?.status, 'unknown');

const netErr = await extractEdgeInvokeError(null, new Error('Failed to send a request'));
assert.equal(netErr.isNetwork, true);
assert.equal(classifyQuickPosIssueOutcome({ data: null, error: new Error('net'), ...netErr }).outcome, 'unknown');

const http503 = { context: { status: 503, async json() { return { error: 'issue_unknown' }; } } };
const p503 = await extractEdgeInvokeError(null, http503);
assert.equal(classifyQuickPosIssueOutcome({ data: null, error: http503, ...p503 }).outcome, 'unknown');

const http400 = { context: { status: 400, async json() { return { error: 'location_archived' }; } } };
const p400 = await extractEdgeInvokeError(null, http400);
assert.equal(classifyQuickPosIssueOutcome({ data: null, error: http400, ...p400, hadPriorPending: false }).outcome, 'rejected');
assert.equal(classifyQuickPosIssueOutcome({ data: null, error: http400, ...p400, hadPriorPending: true }).outcome, 'unknown');
assert.equal(classifyQuickPosIssueOutcome({ data: null, error: {}, status: 409, code: 'receipt_issue_cancelled', hadPriorPending: true }).outcome, 'cancelled');

// ============================================================================
// Scenario 6 & 7 & 14: Business switch, User switch, & Voluntary Logout Warning
// ============================================================================
saveQuickPosPending({
    userId: 'user-1', shopId: 'shop-2', idempotencyKey: 'qpos-shop2-key-0001',
    purchaseDate: iso1, fingerprint: 'fp-s2', status: 'sending',
}, storage);

// Business switch: shop-1 and shop-2 are completely isolated
assert.equal(loadQuickPosPending('user-1', 'shop-1', storage)?.idempotencyKey, idemB);
assert.equal(loadQuickPosPending('user-1', 'shop-2', storage)?.idempotencyKey, 'qpos-shop2-key-0001');

// User switch: user-2 NEVER sees user-1's pending ops
assert.equal(loadQuickPosPending('user-2', 'shop-1', storage), null);
assert.equal(hasUserPendingQuickPos('user-2', storage), false);

// Voluntary logout warning check: user-1 HAS unfinished op across shops
assert.equal(hasUserPendingQuickPos('user-1', storage), true);
// Sign out anyway -> clears ALL pending records so next user sees nothing
const wipedCount = clearAllQuickPosPending(storage);
assert.equal(wipedCount, 2);
assert.equal(hasUserPendingQuickPos('user-1', storage), false);

// ============================================================================
// Scenarios 8, 9, 10, 11, 12, 13: Storage Failures, Missing userId, Corrupted Entry
// ============================================================================
// 8. setItem throws QuotaExceededError and SecurityError
const quotaStorage = {
    ...createMemoryStorage(),
    setItem() { const e = new Error('Quota exceeded'); e.name = 'QuotaExceededError'; throw e; },
};
const quotaRes = saveQuickPosPending({
    userId: 'user-1', shopId: 'shop-1', idempotencyKey: idemA, purchaseDate: iso1, fingerprint: fp1,
}, quotaStorage);
assert.equal(quotaRes.ok, false);
assert.equal(quotaRes.reason, 'quota_exceeded');

const secStorage = {
    ...createMemoryStorage(),
    setItem() { const e = new Error('Access denied'); e.name = 'SecurityError'; throw e; },
};
const secRes = saveQuickPosPending({
    userId: 'user-1', shopId: 'shop-1', idempotencyKey: idemA, purchaseDate: iso1, fingerprint: fp1,
}, secStorage);
assert.equal(secRes.ok, false);
assert.equal(secRes.reason, 'security_error');

// 9. getItem throws -> graceful fallback, no crash
const throwGetStorage = {
    length: 1,
    key() { return buildQuickPosPendingKey('user-1', 'shop-1', idemA); },
    getItem() { throw new Error('Read failed'); },
    setItem() {},
    removeItem() {},
};
assert.equal(loadQuickPosPending('user-1', 'shop-1', throwGetStorage), null);
assert.deepEqual(listQuickPosPending('user-1', 'shop-1', throwGetStorage), []);
assert.equal(hasUserPendingQuickPos('user-1', throwGetStorage), false);
assert.equal(updateQuickPosPendingStatus('user-1', 'shop-1', idemA, 'unknown', throwGetStorage).ok, false);

// 10. removeItem throws -> clearQuickPosPending returns { ok: false }, ignoredKeys prevents stale block
const throwRemoveMap = new Map();
const throwRemoveStorage = {
    get length() { return throwRemoveMap.size; },
    key(i) { return Array.from(throwRemoveMap.keys())[i] ?? null; },
    getItem(k) { return throwRemoveMap.get(k) ?? null; },
    setItem(k, v) { throwRemoveMap.set(k, v); },
    removeItem() { throw new Error('Remove failed'); },
};
saveQuickPosPending({ userId: 'user-1', shopId: 'shop-1', idempotencyKey: idemA, purchaseDate: iso1, fingerprint: fp1 }, throwRemoveStorage);
const remRes = clearQuickPosPending('user-1', 'shop-1', idemA, throwRemoveStorage);
assert.equal(remRes.ok, false);
const ignored = new Set([idemA]);
assert.equal(loadQuickPosPending('user-1', 'shop-1', throwRemoveStorage, { ignoredKeys: ignored }), null, 'ignoredKeys must suppress unremovable stale entry');

// 11. Completely unavailable storage (null)
assert.equal(saveQuickPosPending({ userId: 'user-1', shopId: 'shop-1', idempotencyKey: idemA }, null).ok, false);
assert.equal(saveQuickPosPending({ userId: 'user-1', shopId: 'shop-1', idempotencyKey: idemA }, null).reason, 'storage_unavailable');
assert.equal(loadQuickPosPending('user-1', 'shop-1', null), null);
assert.equal(hasUserPendingQuickPos('user-1', null), false);

// 12. Missing userId
assert.equal(saveQuickPosPending({ userId: null, shopId: 'shop-1', idempotencyKey: idemA }, storage).reason, 'invalid_context');
assert.equal(saveQuickPosPending({ userId: '', shopId: 'shop-1', idempotencyKey: idemA }, storage).reason, 'invalid_context');
assert.equal((await acquireQuickPosIssueLock(null, 'shop-1', async () => 'no', fakeLocks)).acquired, false);

// 13. Corrupted entry in storage -> cleaned/ignored without hiding valid sibling entry
const corruptKey = buildQuickPosPendingKey('user-1', 'shop-1', 'corrupt-key-1');
storage.setItem(corruptKey, '{not valid json!!!');
saveQuickPosPending({ userId: 'user-1', shopId: 'shop-1', idempotencyKey: idemB, purchaseDate: iso1, fingerprint: fp1 }, storage);
const afterCorrupt = listQuickPosPending('user-1', 'shop-1', storage);
assert.equal(afterCorrupt.length, 1);
assert.equal(afterCorrupt[0].idempotencyKey, idemB);
assert.equal(storage.getItem(corruptKey), null, 'Corrupted entry should be purged');
clearQuickPosPending('user-1', 'shop-1', idemB, storage);

// ============================================================================
// Scenario 15: Two Sequential Identical Successful Sales
// ============================================================================
const sale1Key = 'qpos-seq-sale-000000000001';
const sale2Key = 'qpos-seq-sale-000000000002';
assert.equal(saveQuickPosPending({ userId: 'user-1', shopId: 'shop-1', idempotencyKey: sale1Key, purchaseDate: iso1, fingerprint: fp1, status: 'sending' }, storage).ok, true);
assert.equal(clearQuickPosPending('user-1', 'shop-1', sale1Key, storage).ok, true);
assert.equal(loadQuickPosPending('user-1', 'shop-1', storage), null);

// Identical payload immediately issued again with a new key
assert.equal(saveQuickPosPending({ userId: 'user-1', shopId: 'shop-1', idempotencyKey: sale2Key, purchaseDate: iso1, fingerprint: fp1, status: 'sending' }, storage).ok, true);
assert.equal(loadQuickPosPending('user-1', 'shop-1', storage)?.idempotencyKey, sale2Key);
assert.equal(clearQuickPosPending('user-1', 'shop-1', sale2Key, storage).ok, true);
assert.equal(loadQuickPosPending('user-1', 'shop-1', storage), null);

// ============================================================================
// Read-Only Status Check & Explicit PUT Cancellation Checks
// ============================================================================
const savedServerRow = {
    id: 'rcp-recovered-1',
    receipt_number: 100555,
    purchase_date: iso1,
    payment_method: 'card',
    currency: 'GBP',
    shop_id: 'shop-1',
    shop_name: 'London Fix',
    address: '10 Baker St',
    location_id: 'loc-london',
    location_name: 'London',
    location_phone: null,
    location_email: null,
    sig_version: 4,
    seller_snapshot: { version: 1, business: { name: 'London Fix', currency: 'GBP' }, location: { name: 'London', address: '10 Baker St', phone: null, email: null } },
    status: 'verified',
    net_total: 59.97,
    vat_amount: 12.00,
    gross_total: 71.97,
    fiscal_hash: 'sig-abc',
    receipt_items: [
        { item_name: 'Part A', item_kind: 'product', qty: 1, unit_price: 19.99, vat_rate: 20, discount_rate: 0, net_total: 19.99, vat_amount: 4.00, gross_total: 23.99, warranty_months: 3, warranty_days: 0, sort_order: 0 },
    ],
};

const foundClient = {
    from() { return { select() { return this; }, eq() { return this; }, async maybeSingle() { return { data: savedServerRow, error: null }; } }; },
};
const foundRes = await checkQuickPosPendingStatus(foundClient, { shopId: 'shop-1', idempotencyKey: idemB });
assert.equal(foundRes.state, 'found');
assert.equal(foundRes.receipt.id, 'rcp-recovered-1');

const cancelOkClient = {
    functions: { async invoke() { return { data: { issue_cancelled: true }, error: null }; } },
};
assert.equal((await cancelQuickPosPendingAttempt(cancelOkClient, { shopId: 'shop-1', idempotencyKey: idemB })).state, 'cancelled');

// ============================================================================
// 4.2.81 Regression: Cross-tab resolution sync & safe cart cleanup
// ============================================================================
{
    const xStorage = createMemoryStorage();
    const fpTestA = hashQuickPosFingerprint({ shop_id: 'shop-1', items: [{ item_name: 'Test A', qty: 1, unit_price: 12 }] });
    const fpOtherCart = hashQuickPosFingerprint({ shop_id: 'shop-1', items: [{ item_name: 'Test B', qty: 1, unit_price: 25 }] });
    const idem100002 = 'qpos-idem-4281-000000000001';

    // Step 1: Tab 1 saves unknown op for Test A (€12)
    saveQuickPosPending({
        userId: 'user-1', shopId: 'shop-1', idempotencyKey: idem100002,
        purchaseDate: iso1, fingerprint: fpTestA, status: 'unknown',
        itemCount: 1, grossTotal: 12, currency: 'EUR', paymentMethod: 'card',
    }, xStorage);
    const tab1Pending = loadQuickPosPending('user-1', 'shop-1', xStorage);
    assert.ok(tab1Pending);

    // Step 2a: If localStorage entry is deleted WITHOUT a confirmed resolution, Tab 1 MUST keep lock!
    clearQuickPosPending('user-1', 'shop-1', idem100002, xStorage);
    const unconfirmedDelete = reconcileQuickPosCrossTabState({
        userId: 'user-1', shopId: 'shop-1',
        currentPending: tab1Pending,
        currentCartFingerprint: fpTestA,
        storage: xStorage,
    });
    assert.equal(unconfirmedDelete.action, 'keep_locked_unknown', 'Deleting pending key alone must NOT unlock Tab 1');
    assert.equal(unconfirmedDelete.shouldClearCart, false);
    assert.equal(unconfirmedDelete.pending?.idempotencyKey, idem100002);
    assert.equal(unconfirmedDelete.pending?.status, 'unknown');

    // Step 2b: Tab 2 checks status, finds receipt #100002, writes 'issued' resolution and clears pending
    saveQuickPosResolution({
        userId: 'user-1', shopId: 'shop-1', idempotencyKey: idem100002,
        outcome: 'issued', fingerprint: fpTestA, receiptId: 'rcp-100002', receiptNumber: 100002,
    }, xStorage);
    assert.equal(loadQuickPosResolution('user-1', 'shop-1', idem100002, xStorage)?.outcome, 'issued');

    // Step 3: Tab 1 reconciles with matching cart -> unlocks AND clears Test A cart so #100003 cannot be double-issued!
    const tab1Reconciled = reconcileQuickPosCrossTabState({
        userId: 'user-1', shopId: 'shop-1',
        currentPending: tab1Pending,
        currentCartFingerprint: fpTestA,
        storage: xStorage,
    });
    assert.equal(tab1Reconciled.action, 'resolved_issued');
    assert.equal(tab1Reconciled.shouldClearCart, true, 'Matching cart must be cleared when issued in another tab');
    assert.equal(tab1Reconciled.receiptNumber, '100002');
    assert.equal(tab1Reconciled.pending, null);

    // Step 3b: If Tab 1 already has a DIFFERENT cart (fpOtherCart), it MUST NOT clear the new cart!
    const tab1DiffCart = reconcileQuickPosCrossTabState({
        userId: 'user-1', shopId: 'shop-1',
        currentPending: tab1Pending,
        currentCartFingerprint: fpOtherCart,
        storage: xStorage,
    });
    assert.equal(tab1DiffCart.action, 'resolved_issued');
    assert.equal(tab1DiffCart.shouldClearCart, false, 'Different cart must NOT be cleared');

    // Step 4: Confirmed cancellation in Tab 2 unlocks Tab 1 while PRESERVING cart items
    const idemCancelled = 'qpos-idem-4281-000000000002';
    const pendingCancelled = { userId: 'user-1', shopId: 'shop-1', idempotencyKey: idemCancelled, fingerprint: fpTestA, status: 'unknown' };
    saveQuickPosResolution({
        userId: 'user-1', shopId: 'shop-1', idempotencyKey: idemCancelled,
        outcome: 'cancelled', fingerprint: fpTestA,
    }, xStorage);
    const tab1Cancelled = reconcileQuickPosCrossTabState({
        userId: 'user-1', shopId: 'shop-1',
        currentPending: pendingCancelled,
        currentCartFingerprint: fpTestA,
        storage: xStorage,
    });
    assert.equal(tab1Cancelled.action, 'resolved_cancelled');
    assert.equal(tab1Cancelled.shouldClearCart, false, 'Cancelled attempt must preserve cart items');

    // Step 5: Logout cleanup clears BOTH pending and resolution keys
    const wipedAll = clearAllQuickPosPending(xStorage);
    assert.equal(wipedAll, 2);
    assert.equal(loadQuickPosResolution('user-1', 'shop-1', idem100002, xStorage), null);
}

// ============================================================================
// Wiring, 4.2.82 Logout Modal Visibility, & 6-Language Localization Guards
// ============================================================================
const qposSrc = readFileSync('js/business-quick-pos.js', 'utf8');
assert.match(qposSrc, /const saveRes = saveQuickPosPending\(/, 'business-quick-pos.js must check saveQuickPosPending result before network call');
assert.match(qposSrc, /if \(!saveRes\.ok\)/, 'business-quick-pos.js must abort issuance when storage save fails');
assert.match(qposSrc, /acquireQuickPosIssueLock\(/, 'business-quick-pos.js must coordinate cross-tab issuance via acquireQuickPosIssueLock');
assert.match(qposSrc, /updateQuickPosPendingStatus\(/, 'business-quick-pos.js must update pending status by exact idempotencyKey');
assert.match(qposSrc, /reconcileQuickPosCrossTabState\(/, 'business-quick-pos.js must reconcile cross-tab state via reconcileQuickPosCrossTabState');
assert.match(qposSrc, /saveQuickPosResolution\(/, 'business-quick-pos.js must broadcast confirmed resolution across tabs');

const authSrc = readFileSync('js/dashboard-auth.js', 'utf8');
assert.match(authSrc, /hasCurrentUserPendingQuickPos\(/, 'dashboard-auth.js must check current user pending ops before voluntary logout');
assert.match(authSrc, /promptPendingLogoutWarning\(/, 'dashboard-auth.js must warn user before voluntary logout with pending op');
assert.match(authSrc, /overlay\.className = 'modal-overlay active'/, '4.2.82: logout modal must open with standard active class for css/dashboard.css visibility');
assert.match(authSrc, /overlay\.classList\.remove\('active'\)/, '4.2.82: logout modal must close by removing active class');
assert.ok(authSrc.includes(QPOS_RESOLUTION_PREFIX), 'dashboard-auth.js must clear resolution keys on logout');

const bizKeys = [
    'qpos_pending_title', 'qpos_pending_desc', 'qpos_pending_not_found_desc',
    'qpos_pending_check_btn', 'qpos_pending_checking', 'qpos_pending_history_btn',
    'qpos_pending_cancel_btn', 'qpos_pending_cancel_confirm', 'qpos_pending_blocked_edit',
    'qpos_pending_recovered', 'qpos_pending_not_found_toast', 'qpos_pending_check_failed',
    'qpos_pending_cancelled', 'qpos_pending_cancel_failed',
    'qpos_pending_storage_error', 'qpos_pending_other_tab', 'qpos_pending_issued_other_tab',
    'logout_pending_title', 'logout_pending_desc', 'logout_pending_check_btn', 'logout_pending_signout_btn',
];
const dashKeys = ['logout_pending_title', 'logout_pending_desc', 'logout_pending_check_btn', 'logout_pending_signout_btn'];

for (const lang of ['en', 'ru', 'de', 'es', 'et', 'fr']) {
    const bizDict = JSON.parse(readFileSync(`i18n/${lang}/business.json`, 'utf8'));
    for (const k of bizKeys) assert.ok(bizDict[k], `${lang}/business.json missing ${k}`);
    const dashDict = JSON.parse(readFileSync(`i18n/${lang}/dashboard.json`, 'utf8'));
    for (const k of dashKeys) assert.ok(dashDict[k], `${lang}/dashboard.json missing ${k}`);
}

console.log('PASS quick-pos-pending.mjs');
