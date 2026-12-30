import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    buildConfirmedPersonalReceipt,
    upsertReceiptInList,
    applyConfirmedPersonalReceiptToSnapshot,
    shouldBlockPersonalReceiptEdit,
} from '../js/personal-receipt-sync.js';

function makeLampReceipt() {
    return {
        id: 'rec-lamp-1',
        receipt_name: 'Lamp receipt',
        store_name: 'IKEA',
        amount: 23,
        currency: 'EUR',
        purchase_date: '2026-12-01',
        revision: 1,
        file_path: 'user-1/lamp-1.png',
        file_url: 'https://example.test/storage/v1/object/sign/receipts/user-1/lamp-1.png?token=old1',
        file_type: 'image/png',
        attachments: [
            { path: 'user-1/lamp-1.png', url: 'https://example.test/storage/v1/object/sign/receipts/user-1/lamp-1.png?token=old1', type: 'image/png', name: 'lamp-1.png' },
            { path: 'user-1/lamp-2.png', url: 'https://example.test/storage/v1/object/sign/receipts/user-1/lamp-2.png?token=old2', type: 'image/png', name: 'lamp-2.png' },
        ],
        item_id: 7,
        items: { id: 7, name: 'Lamp' },
        receipt_item_links: [{ item_id: 7, items: { id: 7, name: 'Lamp' } }],
    };
}

function stripLinks(rec) {
    const out = { ...rec };
    delete out.file_url;
    if (Array.isArray(out.attachments)) {
        out.attachments = out.attachments.map(({ url, ...rest }) => rest);
    }
    return out;
}

// 1. 4.2.66 Scenario A: Confirmed save followed by personal_receipt_page_v2 failure.
// Feed, inspector card, offline snapshot, and re-opened edit form must all show:
// "Lamp changed", €99, 1 PNG, no link to Lamp, and revision=null (blocking stale save until reloaded).
{
    const original = makeLampReceipt();
    const otherReceipt = { id: 'rec-other-2', receipt_name: 'Desk', amount: 120, revision: 3 };
    let feedList = [original, otherReceipt];
    let offlineSnapshot = {
        businessReceipts: [{ id: 'biz-1' }],
        personalReceipts: [stripLinks(original), otherReceipt],
        personalSummary: { total: 2, months: [] },
    };

    const updatePayload = {
        receipt_name: 'Lamp changed',
        store_name: 'IKEA',
        amount: 99,
        purchase_date: '2026-12-01',
        currency: 'EUR',
        file_path: 'user-1/lamp-1.png',
        file_url: 'https://example.test/storage/v1/object/sign/receipts/user-1/lamp-1.png?token=fresh1',
        file_type: 'image/png',
        attachments: [{ path: 'user-1/lamp-1.png', type: 'image/png', name: 'lamp-1.png' }],
    };
    const finalAttachments = [
        { path: 'user-1/lamp-1.png', url: updatePayload.file_url, type: 'image/png', name: 'lamp-1.png' },
    ];

    const confirmed = buildConfirmedPersonalReceipt({
        existing: original,
        receiptId: original.id,
        payload: updatePayload,
        finalAttachments,
        linkedIds: [],
        availableItemsById: new Map([['7', { id: 7, name: 'Lamp' }]]),
    });

    const invalidatedIds = new Set([String(original.id)]);
    feedList = upsertReceiptInList(feedList, confirmed);
    offlineSnapshot = applyConfirmedPersonalReceiptToSnapshot(offlineSnapshot, stripLinks(confirmed));

    // Simulate personal_receipt_page_v2 failing and displaySavedReceipts falling back to offlineSnapshot:
    const recoveredFeed = offlineSnapshot.personalReceipts;
    assert.equal(recoveredFeed.length, 2);
    assert.equal(offlineSnapshot.personalSummary, null);
    assert.deepEqual(offlineSnapshot.businessReceipts, [{ id: 'biz-1' }]);
    assert.equal(recoveredFeed[1].id, 'rec-other-2');

    // Check all three representations: live feed list, inspector/card record, and re-opened edit form record
    for (const viewRec of [feedList[0], recoveredFeed[0]]) {
        assert.equal(viewRec.receipt_name, 'Lamp changed');
        assert.equal(viewRec.amount, 99);
        assert.equal(viewRec.attachments.length, 1);
        assert.equal(viewRec.attachments[0].path, 'user-1/lamp-1.png');
        assert.equal(viewRec.item_id, null);
        assert.equal(viewRec.items, null);
        assert.deepEqual(viewRec.receipt_item_links, []);
        assert.equal(viewRec.revision, null);
        assert.equal(shouldBlockPersonalReceiptEdit(viewRec, invalidatedIds), true,
            'Edit must be blocked with warning until fresh server revision is loaded');
    }
    // Ensure signed URLs were stripped from offline snapshot
    assert.equal(recoveredFeed[0].file_url, undefined);
    assert.equal(recoveredFeed[0].attachments[0].url, undefined);
}

// 2. 4.2.66 Scenario B: Edit from search, sync returns fresh revision=2, then network disconnects.
// Snapshot must keep other receipts AND have the fresh "Lamp changed" with revision=2.
{
    const original = makeLampReceipt();
    const otherReceipt = { id: 'rec-other-2', receipt_name: 'Desk', amount: 120, revision: 3 };
    let offlineSnapshot = {
        businessReceipts: [],
        personalReceipts: [stripLinks(original), otherReceipt],
        personalSummary: { total: 2, months: [] },
    };

    const serverRefreshed = {
        ...original,
        receipt_name: 'Lamp changed',
        amount: 99,
        revision: 2,
        attachments: [{ path: 'user-1/lamp-1.png', type: 'image/png', name: 'lamp-1.png' }],
        item_id: null,
        items: null,
        receipt_item_links: [],
    };
    offlineSnapshot = applyConfirmedPersonalReceiptToSnapshot(offlineSnapshot, stripLinks(serverRefreshed));

    assert.equal(offlineSnapshot.personalReceipts.length, 2);
    assert.equal(offlineSnapshot.personalReceipts[0].receipt_name, 'Lamp changed');
    assert.equal(offlineSnapshot.personalReceipts[0].amount, 99);
    assert.equal(offlineSnapshot.personalReceipts[0].revision, 2);
    assert.equal(offlineSnapshot.personalReceipts[0].attachments.length, 1);
    assert.equal(offlineSnapshot.personalReceipts[0].item_id, null);
    assert.equal(offlineSnapshot.personalReceipts[1].id, 'rec-other-2');

    // Once authoritative revision=2 is loaded and invalidatedIds cleared, editing is unblocked:
    assert.equal(shouldBlockPersonalReceiptEdit(offlineSnapshot.personalReceipts[0], new Set()), false);
}

// 3. 4.2.66 & 4.2.67 Wiring guards in js/receipts.js and js/offline-cache.js
{
    const receiptsSrc = readFileSync(new URL('../js/receipts.js', import.meta.url), 'utf8');
    const cacheSrc = readFileSync(new URL('../js/offline-cache.js', import.meta.url), 'utf8');

    assert.match(cacheSrc, /export async function upsertPersonalReceiptSnapshot\(/, 'offline-cache.js must export upsertPersonalReceiptSnapshot');
    assert.match(receiptsSrc, /from '\.\/personal-receipt-sync\.js\?v=/, 'receipts.js must import personal-receipt-sync.js');
    assert.match(receiptsSrc, /await applyConfirmedPersonalReceipt\(userId, client, confirmedReceipt\)/, 'persistReceipt must apply confirmed receipt locally and to offline snapshot');
    assert.match(receiptsSrc, /shouldBlockPersonalReceiptEdit\(rec, invalidatedPersonalReceiptIds\)/, 'openEdit must block stale/unversioned receipts');
    assert.match(receiptsSrc, /expected_revision:\s*baseline\.revision/, 'save_personal_receipt must preserve expected_revision protection');
    assert.match(receiptsSrc, /RECEIPT_VERSION_CONFLICT/, 'receipts.js must handle RECEIPT_VERSION_CONFLICT');
    assert.match(receiptsSrc, /blockEdit\('receipt_edit_conflict'\)/, 'receipts.js must block stale form on RECEIPT_VERSION_CONFLICT');
    assert.match(receiptsSrc, /await applyConfirmedPersonalReceipt\(userId, client, data, \{ keepFreshRevision: true \}\)/, 'reloadEdit must sync fresh server revision into local feed and snapshot');
}
