import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    sanitizeUserReceiptPaths,
    loadPendingDeleteCleanups,
    executePersonalReceiptDelete,
    reconcilePendingDeleteCleanups,
} from '../js/personal-receipt-delete.js';

function createMemoryStorage() {
    const map = new Map();
    return {
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => { map.set(k, String(v)); },
        removeItem: (k) => { map.delete(k); },
        _map: map,
    };
}

function createMockEnv({ receipts = [], files = [], deleteBehavior = null, removeBehavior = null } = {}) {
    const dbRows = new Map(receipts.map((r) => [String(r.id), structuredClone(r)]));
    const storageFiles = new Set(files);
    const removeCalls = [];

    const client = {
        from(table) {
            assert.equal(table, 'receipts');
            const state = { op: 'select', filters: {} };
            const builder = {
                select() { return builder; },
                delete() { state.op = 'delete'; return builder; },
                eq(col, val) { state.filters[col] = val; return builder; },
                async maybeSingle() {
                    const id = String(state.filters.id);
                    const row = dbRows.get(id) || null;
                    const matchesUser = row && String(row.user_id) === String(state.filters.user_id);
                    const matchesRev = state.filters.revision === undefined || (row && Number(row.revision) === Number(state.filters.revision));

                    if (state.op === 'delete') {
                        if (typeof deleteBehavior === 'function') {
                            return await deleteBehavior({ dbRows, row, matchesUser, matchesRev, id, filters: state.filters });
                        }
                        if (row && matchesUser && matchesRev) {
                            dbRows.delete(id);
                            return { data: { file_path: row.file_path, attachments: row.attachments }, error: null };
                        }
                        return { data: null, error: null };
                    }

                    if (row && matchesUser) {
                        return { data: structuredClone(row), error: null };
                    }
                    return { data: null, error: null };
                },
            };
            return builder;
        },
        storage: {
            from(bucket) {
                assert.equal(bucket, 'receipts');
                return {
                    async remove(paths) {
                        removeCalls.push(paths.slice());
                        if (typeof removeBehavior === 'function') {
                            return await removeBehavior({ paths, storageFiles });
                        }
                        const removed = [];
                        for (const p of paths) {
                            if (storageFiles.delete(p)) removed.push({ name: p });
                        }
                        return { data: removed, error: null };
                    },
                    async createSignedUrl(path) {
                        if (storageFiles.has(path)) {
                            return { data: { signedUrl: `https://example.test/signed/${path}` }, error: null };
                        }
                        return { data: null, error: { statusCode: 404, message: 'Object not found' } };
                    },
                };
            },
        },
    };

    return { client, dbRows, storageFiles, removeCalls };
}

const UID = 'user-111';
const P1 = `${UID}/photo-1.png`;
const P2 = `${UID}/photo-2.png`;
const P3 = `${UID}/photo-3.png`;

// 1. Cross-user & traversal path isolation
{
    const clean = sanitizeUserReceiptPaths(UID, [
        `${UID}/ok.png`,
        'user-222/other.png',
        `${UID}/../user-222/escape.png`,
        `${UID}\\backslash.png`,
        `${UID}/`,
        '',
        null,
        `${UID}/ok.png`,
    ]);
    assert.deepEqual(clean, [`${UID}/ok.png`]);
}

// 2. 4.2.61-A: storage.remove() returns [] without error while BOTH PNGs remain in storage
{
    const ls = createMemoryStorage();
    let silentFail = true;
    const env = createMockEnv({
        receipts: [{
            id: 'r-61a', user_id: UID, revision: 1, receipt_name: 'Receipt 61A',
            file_path: P1, attachments: [{ path: P1 }, { path: P2 }],
        }],
        files: [P1, P2],
        removeBehavior: async ({ paths, storageFiles }) => {
            if (silentFail) return { data: [], error: null };
            const removed = [];
            for (const p of paths) if (storageFiles.delete(p)) removed.push({ name: p });
            return { data: removed, error: null };
        },
    });

    const first = await executePersonalReceiptDelete({
        client: env.client, userId: UID, receiptId: 'r-61a', receiptName: 'Receipt 61A',
        expectedRevision: 1, cachedPaths: [P1, P2], storage: ls,
    });
    assert.equal(first.status, 'cleanup_incomplete', 'Empty [] from storage.remove while files still exist must NOT report deleted');
    assert.deepEqual(first.remainingPaths, [P1, P2]);
    assert.equal(env.dbRows.has('r-61a'), false);
    assert.equal(env.storageFiles.size, 2);

    // Simulate page reload: reconcilePendingDeleteCleanups must surface the persisted cleanup entry
    const afterReload = await reconcilePendingDeleteCleanups({ client: env.client, userId: UID, storage: ls });
    assert.equal(afterReload.length, 1);
    assert.deepEqual(afterReload[0].paths, [P1, P2]);
    assert.equal(afterReload[0].dbDeleted, true);

    // Retry cleanup after reload when storage.remove now succeeds
    silentFail = false;
    const retry = await executePersonalReceiptDelete({
        client: env.client, userId: UID, receiptId: 'r-61a', cachedPaths: afterReload[0].paths, storage: ls,
    });
    assert.equal(retry.status, 'deleted');
    assert.equal(env.storageFiles.size, 0);
    assert.deepEqual(loadPendingDeleteCleanups(UID, ls), []);
}

// 3. 4.2.61-B: partial removal (only P1 deleted, P2 remains without error) -> retry deletes only P2
{
    const ls = createMemoryStorage();
    let partialOnly = true;
    const env = createMockEnv({
        receipts: [{
            id: 'r-61b', user_id: UID, revision: 1, file_path: P1, attachments: [{ path: P1 }, { path: P2 }],
        }],
        files: [P1, P2],
        removeBehavior: async ({ paths, storageFiles }) => {
            if (partialOnly) {
                storageFiles.delete(P1);
                return { data: [{ name: P1 }], error: null };
            }
            const removed = [];
            for (const p of paths) if (storageFiles.delete(p)) removed.push({ name: p });
            return { data: removed, error: null };
        },
    });

    const first = await executePersonalReceiptDelete({
        client: env.client, userId: UID, receiptId: 'r-61b', expectedRevision: 1, cachedPaths: [P1, P2], storage: ls,
    });
    assert.equal(first.status, 'cleanup_incomplete');
    assert.deepEqual(first.remainingPaths, [P2]);

    partialOnly = false;
    const retry = await executePersonalReceiptDelete({
        client: env.client, userId: UID, receiptId: 'r-61b', cachedPaths: [P2], storage: ls,
    });
    assert.equal(retry.status, 'deleted');
    assert.equal(env.storageFiles.size, 0);
    assert.deepEqual(env.removeCalls[1], [P2], 'Retry must only request removal of remaining path P2');
}

// 4. 4.2.61-C: dropped response during storage.remove() where files were actually deleted on server -> retry verifies 404 absence and succeeds
{
    const ls = createMemoryStorage();
    let dropOnce = true;
    const env = createMockEnv({
        receipts: [{
            id: 'r-61c', user_id: UID, revision: 1, file_path: P1, attachments: [{ path: P1 }, { path: P2 }],
        }],
        files: [P1, P2],
        removeBehavior: async ({ paths, storageFiles }) => {
            if (dropOnce) {
                dropOnce = false;
                // Server deleted both files before connection dropped
                paths.forEach((p) => storageFiles.delete(p));
                throw new TypeError('Failed to fetch');
            }
            // Retry gets [] because files are already absent
            return { data: [], error: null };
        },
    });

    const first = await executePersonalReceiptDelete({
        client: env.client, userId: UID, receiptId: 'r-61c', expectedRevision: 1, cachedPaths: [P1, P2], storage: ls,
    });
    assert.equal(first.status, 'cleanup_incomplete');
    assert.deepEqual(first.remainingPaths, [P1, P2]);

    const retry = await executePersonalReceiptDelete({
        client: env.client, userId: UID, receiptId: 'r-61c', cachedPaths: [P1, P2], storage: ls,
    });
    assert.equal(retry.status, 'deleted', 'Retry must confirm 404 absence of already-deleted files and complete');
    assert.deepEqual(loadPendingDeleteCleanups(UID, ls), []);
}

// 5. 4.2.62: dropped response AFTER DB DELETE, BEFORE storage cleanup -> retry immediately AND after reload
{
    // 5a: Immediate retry
    const lsA = createMemoryStorage();
    let dropDeleteOnce = true;
    const envA = createMockEnv({
        receipts: [{
            id: 'r-62a', user_id: UID, revision: 1, file_path: P1, attachments: [{ path: P1 }, { path: P2 }],
        }],
        files: [P1, P2],
        deleteBehavior: async ({ dbRows, id }) => {
            if (dropDeleteOnce) {
                dropDeleteOnce = false;
                dbRows.delete(id);
                throw new TypeError('Network lost after DELETE');
            }
            return { data: null, error: null };
        },
    });

    await assert.rejects(() => executePersonalReceiptDelete({
        client: envA.client, userId: UID, receiptId: 'r-62a', expectedRevision: 1, cachedPaths: [P1, P2], storage: lsA,
    }));
    assert.equal(envA.dbRows.has('r-62a'), false);
    assert.equal(envA.storageFiles.size, 2);

    const immediateRetry = await executePersonalReceiptDelete({
        client: envA.client, userId: UID, receiptId: 'r-62a', expectedRevision: 1, cachedPaths: [P1, P2], storage: lsA,
    });
    assert.equal(immediateRetry.status, 'deleted');
    assert.equal(envA.storageFiles.size, 0);

    // 5b: Reload before retry
    const lsB = createMemoryStorage();
    let dropDeleteB = true;
    const envB = createMockEnv({
        receipts: [{
            id: 'r-62b', user_id: UID, revision: 1, file_path: P1, attachments: [{ path: P1 }, { path: P2 }],
        }],
        files: [P1, P2],
        deleteBehavior: async ({ dbRows, id }) => {
            if (dropDeleteB) {
                dropDeleteB = false;
                dbRows.delete(id);
                throw new TypeError('Network lost after DELETE');
            }
            return { data: null, error: null };
        },
    });

    await assert.rejects(() => executePersonalReceiptDelete({
        client: envB.client, userId: UID, receiptId: 'r-62b', expectedRevision: 1, cachedPaths: [P1, P2], storage: lsB,
    }));

    const pendingAfterReload = await reconcilePendingDeleteCleanups({ client: envB.client, userId: UID, storage: lsB });
    assert.equal(pendingAfterReload.length, 1);
    assert.equal(pendingAfterReload[0].dbDeleted, true);
    assert.deepEqual(pendingAfterReload[0].paths, [P1, P2]);

    const retryAfterReload = await executePersonalReceiptDelete({
        client: envB.client, userId: UID, receiptId: 'r-62b', cachedPaths: pendingAfterReload[0].paths, storage: lsB,
    });
    assert.equal(retryAfterReload.status, 'deleted');
    assert.equal(envB.storageFiles.size, 0);
    assert.deepEqual(loadPendingDeleteCleanups(UID, lsB), []);

    // 5c: Safety — if DELETE failed BEFORE reaching DB (row still exists), reconciliation must drop pending entry and NEVER delete files
    const lsC = createMemoryStorage();
    const envC = createMockEnv({
        receipts: [{
            id: 'r-62c', user_id: UID, revision: 1, file_path: P1, attachments: [{ path: P1 }, { path: P2 }],
        }],
        files: [P1, P2],
        deleteBehavior: async () => { throw new TypeError('Offline before DELETE'); },
    });
    await assert.rejects(() => executePersonalReceiptDelete({
        client: envC.client, userId: UID, receiptId: 'r-62c', expectedRevision: 1, cachedPaths: [P1, P2], storage: lsC,
    }));
    const pendingLive = await reconcilePendingDeleteCleanups({ client: envC.client, userId: UID, storage: lsC });
    assert.equal(pendingLive.length, 0);
    assert.equal(envC.storageFiles.size, 2, 'Files of an existing receipt must never be queued for deletion');
}

// 6. 4.2.63: Tab 1 delays DELETE while Tab 2 adds 3rd photo (P3) and saves (revision 1 -> 2)
{
    // 6a: Conflict path (Tab 1 had expectedRevision=1) -> receipt & all 3 files preserved!
    const lsConflict = createMemoryStorage();
    const envConflict = createMockEnv({
        receipts: [{
            id: 'r-63a', user_id: UID, revision: 2, file_path: P1,
            attachments: [{ path: P1 }, { path: P2 }, { path: P3 }],
        }],
        files: [P1, P2, P3],
    });
    const resConflict = await executePersonalReceiptDelete({
        client: envConflict.client, userId: UID, receiptId: 'r-63a',
        expectedRevision: 1, cachedPaths: [P1, P2], storage: lsConflict,
    });
    assert.equal(resConflict.status, 'conflict');
    assert.equal(envConflict.dbRows.has('r-63a'), true, 'Updated receipt must remain in DB on conflict');
    assert.equal(envConflict.storageFiles.size, 3, 'All 3 attachments must remain in storage on conflict');
    assert.deepEqual(loadPendingDeleteCleanups(UID, lsConflict), []);

    // 6b: Successful delete path (no revision mismatch / after refresh) -> DELETE ... RETURNING returns all 3 files and all 3 are removed!
    const lsOk = createMemoryStorage();
    const envOk = createMockEnv({
        receipts: [{
            id: 'r-63b', user_id: UID, revision: 2, file_path: P1,
            attachments: [{ path: P1 }, { path: P2 }, { path: P3 }],
        }],
        files: [P1, P2, P3],
    });
    const resOk = await executePersonalReceiptDelete({
        client: envOk.client, userId: UID, receiptId: 'r-63b',
        expectedRevision: null, cachedPaths: [P1, P2], storage: lsOk,
    });
    assert.equal(resOk.status, 'deleted');
    assert.equal(envOk.dbRows.has('r-63b'), false);
    assert.equal(envOk.storageFiles.size, 0, 'All 3 files (including concurrently added P3 from RETURNING) must be removed');
}

// 7. 4.2.83: QuotaExceededError and unavailable browser storage MUST abort BEFORE DELETE and storage.remove()
{
    // 7a: QuotaExceededError on localStorage.setItem -> aborts before DELETE, preserves receipt & files; retry after recovery succeeds
    const backing = new Map();
    let quotaBlocked = true;
    const quotaStorage = {
        getItem: (k) => (backing.has(k) ? backing.get(k) : null),
        setItem: (k, v) => {
            if (quotaBlocked) {
                const err = new Error('QuotaExceededError');
                err.name = 'QuotaExceededError';
                throw err;
            }
            backing.set(k, String(v));
        },
        removeItem: (k) => { backing.delete(k); },
    };

    let deleteCalls = 0;
    const envQuota = createMockEnv({
        receipts: [{
            id: 'r-83a', user_id: UID, revision: 1, receipt_name: 'Lamp receipt',
            file_path: P1, attachments: [{ path: P1 }, { path: P2 }],
        }],
        files: [P1, P2],
        deleteBehavior: async ({ dbRows, row, matchesUser, matchesRev, id }) => {
            deleteCalls += 1;
            if (row && matchesUser && matchesRev) {
                dbRows.delete(id);
                return { data: { file_path: row.file_path, attachments: row.attachments }, error: null };
            }
            return { data: null, error: null };
        },
    });

    const blocked = await executePersonalReceiptDelete({
        client: envQuota.client, userId: UID, receiptId: 'r-83a', receiptName: 'Lamp receipt',
        expectedRevision: 1, cachedPaths: [P1, P2], storage: quotaStorage,
    });
    assert.equal(blocked.status, 'storage_unavailable');
    assert.deepEqual(blocked.remainingPaths, [P1, P2]);
    assert.equal(deleteCalls, 0, 'DELETE must NOT be called when localStorage throws QuotaExceededError');
    assert.equal(envQuota.removeCalls.length, 0, 'storage.remove() must NOT be called when localStorage throws QuotaExceededError');
    assert.equal(envQuota.dbRows.has('r-83a'), true, 'Receipt must remain in DB');
    assert.equal(envQuota.storageFiles.size, 2, 'Both PNGs must remain in storage');

    // Restore localStorage access and retry -> deletes DB row and both PNGs cleanly
    quotaBlocked = false;
    const recovered = await executePersonalReceiptDelete({
        client: envQuota.client, userId: UID, receiptId: 'r-83a', receiptName: 'Lamp receipt',
        expectedRevision: 1, cachedPaths: [P1, P2], storage: quotaStorage,
    });
    assert.equal(recovered.status, 'deleted');
    assert.equal(deleteCalls, 1);
    assert.equal(envQuota.dbRows.has('r-83a'), false);
    assert.equal(envQuota.storageFiles.size, 0);
    assert.deepEqual(loadPendingDeleteCleanups(UID, quotaStorage), []);

    // 7b: Completely unavailable browser storage (null) and SecurityError storage -> aborts before DELETE and storage.remove()
    const securityErrStorage = {
        getItem: () => { const e = new Error('SecurityError'); e.name = 'SecurityError'; throw e; },
        setItem: () => { const e = new Error('SecurityError'); e.name = 'SecurityError'; throw e; },
        removeItem: () => { const e = new Error('SecurityError'); e.name = 'SecurityError'; throw e; },
    };

    for (const [label, brokenStorage] of [['null', null], ['SecurityError', securityErrStorage]]) {
        let delCount = 0;
        const envBroken = createMockEnv({
            receipts: [{
                id: `r-83-${label}`, user_id: UID, revision: 1,
                file_path: P1, attachments: [{ path: P1 }, { path: P2 }],
            }],
            files: [P1, P2],
            deleteBehavior: async () => { delCount += 1; return { data: null, error: null }; },
        });
        const res = await executePersonalReceiptDelete({
            client: envBroken.client, userId: UID, receiptId: `r-83-${label}`,
            expectedRevision: 1, cachedPaths: [P1, P2], storage: brokenStorage,
        });
        assert.equal(res.status, 'storage_unavailable', `${label}: must return storage_unavailable`);
        assert.equal(delCount, 0, `${label}: DELETE must NOT be called`);
        assert.equal(envBroken.removeCalls.length, 0, `${label}: storage.remove() must NOT be called`);
        assert.equal(envBroken.dbRows.has(`r-83-${label}`), true);
        assert.equal(envBroken.storageFiles.size, 2);
    }
}

// 8. Wiring assertions in js/receipts.js
{
    const src = readFileSync(new URL('../js/receipts.js', import.meta.url), 'utf8');
    assert.match(src, /from '\.\/personal-receipt-delete\.js\?v=/, 'receipts.js must import personal-receipt-delete.js');
    assert.match(src, /reconcilePendingDeleteCleanups\(/, 'setupDeleteModal must reconcile pending cleanups on load/reload');
    assert.match(src, /renderPendingDeleteCleanupBanner\(/, 'receipts.js must render persistent cleanup retry banner');
    assert.match(src, /if \(res\.status === 'storage_unavailable'\)/, 'receipts.js must handle storage_unavailable before invalidating receipt');
    assert.match(src, /receipt_delete_storage_unavailable/, 'receipts.js must show localized warning on storage_unavailable');
    assert.match(src, /if \(res\.status === 'conflict'\)/, 'receipts.js must handle delete revision conflict');
    assert.match(src, /if \(res\.status === 'cleanup_incomplete'\)/, 'receipts.js must block success toast when storage cleanup is incomplete');
}
