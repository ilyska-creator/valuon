import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    buildConfirmedPersonalReceipt,
    upsertReceiptInList,
    applyConfirmedPersonalReceiptToSnapshot,
    shouldBlockPersonalReceiptEdit,
    filterDeletedReceipts,
    removePersonalReceiptFromSnapshot,
    resolveAttachmentsViewerSyncAction,
    reconcileEditConflictAttachments,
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

// 3. 4.2.64: Delete followed by personal_receipt_page_v2 error & delete from search followed by offline reload
{
    const lamp = makeLampReceipt();
    const desk = { id: 'rec-desk-2', receipt_name: 'Desk', amount: 120, revision: 1 };
    const snapshotBeforeDelete = {
        businessReceipts: [{ id: 'biz-1' }],
        personalReceipts: [stripLinks(lamp), desk],
        personalSummary: { total: 2, months: [] },
    };

    const deletedIds = new Set([String(lamp.id)]);
    const snapshotAfterDelete = removePersonalReceiptFromSnapshot(snapshotBeforeDelete, lamp.id);
    assert.deepEqual(snapshotAfterDelete.personalReceipts.map((r) => r.id), ['rec-desk-2']);
    assert.equal(snapshotAfterDelete.personalSummary, null, 'Summary count must be invalidated on delete');

    // Even if a stale snapshot copy still contained the deleted receipt, deletedIds tombstone prevents resurrection:
    const recoveredFromStale = filterDeletedReceipts(snapshotBeforeDelete.personalReceipts, deletedIds);
    assert.deepEqual(recoveredFromStale.map((r) => r.id), ['rec-desk-2']);
    assert.equal(recoveredFromStale.length, 1);

    // Delete from search results + offline reload from cache: Lamp must not reappear
    const recoveredOffline = filterDeletedReceipts(snapshotAfterDelete.personalReceipts, deletedIds);
    assert.deepEqual(recoveredOffline.map((r) => r.id), ['rec-desk-2']);
}

// 4. 4.2.65: Cross-tab attachments viewer sync on delete vs temporary network error
{
    const lamp = makeLampReceipt();
    const desk = { id: 'rec-desk-2', receipt_name: 'Desk', amount: 120, revision: 1 };

    // Single page, no search, Lamp missing after refresh -> confirmed deleted -> close immediately
    assert.equal(
        resolveAttachmentsViewerSyncAction({
            viewerReceiptId: lamp.id,
            loadedPersonalReceipts: [desk],
            hasSearch: false,
            hasNextPage: false,
            isOfflineOrError: false,
        }),
        'close'
    );

    // Multi-page OR active search, Lamp missing -> must verify via fetchSingleReceipt before closing
    assert.equal(
        resolveAttachmentsViewerSyncAction({
            viewerReceiptId: lamp.id,
            loadedPersonalReceipts: [desk],
            hasSearch: false,
            hasNextPage: true,
            isOfflineOrError: false,
        }),
        'verify_single'
    );
    assert.equal(
        resolveAttachmentsViewerSyncAction({
            viewerReceiptId: lamp.id,
            loadedPersonalReceipts: [desk],
            hasSearch: true,
            hasNextPage: false,
            isOfflineOrError: false,
        }),
        'verify_single'
    );

    // Temporary network error / offline -> keep access to existing receipt
    assert.equal(
        resolveAttachmentsViewerSyncAction({
            viewerReceiptId: lamp.id,
            loadedPersonalReceipts: [],
            hasSearch: false,
            hasNextPage: false,
            isOfflineOrError: true,
        }),
        'keep'
    );

    // Receipt still present -> keep open
    assert.equal(
        resolveAttachmentsViewerSyncAction({
            viewerReceiptId: lamp.id,
            loadedPersonalReceipts: [lamp, desk],
            hasSearch: false,
            hasNextPage: false,
            isOfflineOrError: false,
        }),
        'keep'
    );
}

// 5. 4.2.58: Attachment replacement drop before headers, drop after body, and real two-tab conflict
{
    const p1 = 'user-1/png-1.png';
    const old2 = 'user-1/png-2-old.png';
    const new2 = 'user-1/png-2-new.png';
    const tab2New = 'user-1/png-2-tab2.png';

    // 5a: Drop before headers -> retry returns RECEIPT_VERSION_CONFLICT while DB already has [p1, new2]
    const afterBeforeHeadersDrop = reconcileEditConflictAttachments({
        latestReceipt: {
            id: 'rec-58',
            revision: 2,
            file_path: p1,
            attachments: [{ path: p1 }, { path: new2 }],
        },
        attemptedUploadedPaths: [new2],
        removedPaths: [old2],
        expectedFinalPaths: [p1, new2],
    });
    assert.equal(afterBeforeHeadersDrop.outcome, 'already_committed');
    assert.deepEqual(afterBeforeHeadersDrop.uploadedToRemove, [], 'Committed new2.png MUST NOT be deleted from storage');
    assert.deepEqual(afterBeforeHeadersDrop.oldToRemove, [old2], 'Replaced old2.png must be cleaned up');

    // 5b: Drop after body started -> retry from same form (reusing entry.uploaded without re-upload)
    // Pre-check sees revision=2 with [p1, new2] -> recognized as already_committed and cleans up old2.png
    const afterMidBodyDrop = reconcileEditConflictAttachments({
        latestReceipt: {
            id: 'rec-58',
            revision: 2,
            file_path: p1,
            attachments: [{ path: p1 }, { path: new2 }],
        },
        attemptedUploadedPaths: [new2],
        removedPaths: [old2],
        expectedFinalPaths: [p1, new2],
    });
    assert.equal(afterMidBodyDrop.outcome, 'already_committed');
    assert.deepEqual(afterMidBodyDrop.uploadedToRemove, []);
    assert.deepEqual(afterMidBodyDrop.oldToRemove, [old2]);

    // 5c: Real two-tab conflict — Tab 2 committed [p1, tab2New], Tab 1 tried to commit [p1, new2]
    const realConflict = reconcileEditConflictAttachments({
        latestReceipt: {
            id: 'rec-58',
            revision: 2,
            file_path: p1,
            attachments: [{ path: p1 }, { path: tab2New }],
        },
        attemptedUploadedPaths: [new2],
        removedPaths: [old2],
        expectedFinalPaths: [p1, new2],
    });
    assert.equal(realConflict.outcome, 'conflict');
    assert.deepEqual(realConflict.uploadedToRemove, [new2], 'Only Tab 1 unreferenced upload may be removed on real conflict');
    assert.deepEqual(realConflict.oldToRemove, [], 'Must NOT delete removedPaths on real conflict');

    // 5d: Safety — if old2 is still referenced in latestReceipt, never schedule it for removal
    const oldStillReferenced = reconcileEditConflictAttachments({
        latestReceipt: {
            id: 'rec-58',
            revision: 2,
            file_path: p1,
            attachments: [{ path: p1 }, { path: old2 }, { path: new2 }],
        },
        attemptedUploadedPaths: [new2],
        removedPaths: [old2],
        expectedFinalPaths: [p1, new2],
    });
    assert.equal(oldStillReferenced.outcome, 'conflict');
    assert.deepEqual(oldStillReferenced.uploadedToRemove, [], 'Referenced new2 must never be removed');
    assert.deepEqual(oldStillReferenced.oldToRemove, [], 'Referenced old2 must never be removed');
}

// 6. 4.2.58 & 4.2.64–4.2.67 Wiring guards in js/receipts.js and js/offline-cache.js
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
    assert.match(receiptsSrc, /deletedPersonalReceiptIds\.add\(idKey\)/, 'invalidateSavedReceipt must record deletedPersonalReceiptIds tombstone');
    assert.match(receiptsSrc, /filterDeletedReceipts\(/, 'displaySavedReceipts must filter out deletedPersonalReceiptIds');
    assert.match(receiptsSrc, /resolveAttachmentsViewerSyncAction\(/, 'loadAllReceipts must check attachments viewer against refreshed feed');
    assert.match(receiptsSrc, /if \(!attViewerItems\.length\) \{\s*setAttViewerActionState\(openBtn, dlBtn, ''\);/, 'syncCurrentAttDownloadBtn must disable download button when viewer is cleared');
    assert.match(receiptsSrc, /reconcileEditConflictAttachments\(/, 'receipts.js must verify uploaded paths against DB before cleanup on conflict');
    assert.match(receiptsSrc, /finalizeAlreadyCommittedEdit\(/, 'receipts.js must recover already-committed attachment replacement and clean up old file');
}
