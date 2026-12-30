// Reliable personal receipt deletion and attachment storage cleanup helpers.
// Handles:
// - 4.2.61: verifying storage.remove() empty/partial/dropped responses so "Receipt deleted"
//   is only shown once every attachment is confirmed removed or verified absent (404).
// - 4.2.62: persisting pending cleanup paths per userId in localStorage before DB DELETE
//   so retries after a lost response or page reload still remove orphaned files.
// - 4.2.63: optimistic revision guard on DELETE (preserving concurrent edits on conflict)
//   and merging all DELETE ... RETURNING attachment paths before storage cleanup.

export const RECEIPT_DELETE_CLEANUP_PREFIX = 'valuon_receipt_delete_cleanup:';
const CLEANUP_TTL_MS = 14 * 24 * 60 * 60 * 1000;

function getStorage(explicitStorage) {
    if (explicitStorage !== undefined) return explicitStorage;
    try {
        return typeof window !== 'undefined' ? window.localStorage : null;
    } catch (_) {
        return null;
    }
}

export function sanitizeUserReceiptPaths(userId, rawPaths) {
    const uid = String(userId || '').trim();
    if (!uid || !Array.isArray(rawPaths)) return [];
    const prefix = `${uid}/`;
    const out = [];
    const seen = new Set();
    for (const raw of rawPaths) {
        if (typeof raw !== 'string') continue;
        const p = raw.trim();
        if (!p || !p.startsWith(prefix)) continue;
        if (p.includes('..') || p.includes('\\')) continue;
        if (p.length <= prefix.length) continue;
        if (!seen.has(p)) {
            seen.add(p);
            out.push(p);
        }
    }
    return out;
}

export function collectReceiptAttachmentPaths(userId, rec) {
    if (!rec || typeof rec !== 'object') return [];
    const raw = [];
    if (rec.file_path) raw.push(rec.file_path);
    if (Array.isArray(rec.attachments)) {
        for (const a of rec.attachments) {
            if (a?.path) raw.push(a.path);
        }
    }
    return sanitizeUserReceiptPaths(userId, raw);
}

function storageKeyForUser(userId) {
    return `${RECEIPT_DELETE_CLEANUP_PREFIX}${String(userId || '').trim()}`;
}

export function loadPendingDeleteCleanups(userId, explicitStorage, nowMs = Date.now()) {
    const uid = String(userId || '').trim();
    const storage = getStorage(explicitStorage);
    if (!uid || !storage) return [];
    try {
        const raw = storage.getItem(storageKeyForUser(uid));
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        const valid = [];
        const seenIds = new Set();
        for (const entry of parsed) {
            if (!entry || entry.receiptId == null) continue;
            const receiptId = String(entry.receiptId).trim();
            if (!receiptId || seenIds.has(receiptId)) continue;
            const updatedAt = Number(entry.updatedAt) || 0;
            if (updatedAt > 0 && nowMs - updatedAt > CLEANUP_TTL_MS) continue;
            const paths = sanitizeUserReceiptPaths(uid, entry.paths);
            if (paths.length === 0) continue;
            seenIds.add(receiptId);
            valid.push({
                receiptId,
                receiptName: typeof entry.receiptName === 'string' ? entry.receiptName.slice(0, 120) : '',
                paths,
                dbDeleted: entry.dbDeleted === true,
                updatedAt: updatedAt || nowMs,
            });
        }
        return valid;
    } catch (_) {
        return [];
    }
}

function writePendingDeleteCleanups(userId, entries, explicitStorage) {
    const uid = String(userId || '').trim();
    const storage = getStorage(explicitStorage);
    if (!uid || !storage) return false;
    const key = storageKeyForUser(uid);
    try {
        if (!Array.isArray(entries) || entries.length === 0) {
            storage.removeItem(key);
            return true;
        }
        storage.setItem(key, JSON.stringify(entries));
        return true;
    } catch (_) {
        return false;
    }
}

export function savePendingDeleteCleanup(userId, entry, explicitStorage, nowMs = Date.now()) {
    const uid = String(userId || '').trim();
    if (!uid || !entry || entry.receiptId == null) return false;
    const receiptId = String(entry.receiptId).trim();
    const cleanPaths = sanitizeUserReceiptPaths(uid, entry.paths);
    const existingList = loadPendingDeleteCleanups(uid, explicitStorage, nowMs);
    const idx = existingList.findIndex((e) => e.receiptId === receiptId);
    const prev = idx >= 0 ? existingList[idx] : null;
    const mergedPaths = entry.replacePaths === true
        ? cleanPaths
        : sanitizeUserReceiptPaths(uid, [...(prev?.paths || []), ...cleanPaths]);

    if (mergedPaths.length === 0) {
        return removePendingDeleteCleanup(uid, receiptId, explicitStorage, nowMs);
    }

    const nextEntry = {
        receiptId,
        receiptName: typeof entry.receiptName === 'string' && entry.receiptName
            ? entry.receiptName.slice(0, 120)
            : (prev?.receiptName || ''),
        paths: mergedPaths,
        dbDeleted: entry.dbDeleted === true || prev?.dbDeleted === true,
        updatedAt: nowMs,
    };

    const nextList = existingList.slice();
    if (idx >= 0) nextList[idx] = nextEntry;
    else nextList.push(nextEntry);
    return writePendingDeleteCleanups(uid, nextList, explicitStorage);
}

export function removePendingDeleteCleanup(userId, receiptId, explicitStorage, nowMs = Date.now()) {
    const uid = String(userId || '').trim();
    if (!uid || receiptId == null) return false;
    const targetId = String(receiptId).trim();
    const existingList = loadPendingDeleteCleanups(uid, explicitStorage, nowMs);
    const nextList = existingList.filter((e) => e.receiptId !== targetId);
    return writePendingDeleteCleanups(uid, nextList, explicitStorage);
}

function isObjectNotFoundError(err) {
    if (!err) return false;
    const status = Number(err.statusCode ?? err.status);
    if (status === 404) return true;
    const msg = String(err.message || err.error || '').toLowerCase();
    return msg.includes('not found') || msg.includes('no such object') || msg.includes('object_not_found');
}

export async function removeAndVerifyReceiptStorageFiles(storageBucket, userId, paths) {
    const batch = sanitizeUserReceiptPaths(userId, paths);
    if (batch.length === 0) {
        return { ok: true, removed: [], remaining: [], error: null };
    }

    let removedRows = null;
    let removeError = null;
    try {
        const res = await storageBucket.remove(batch);
        removedRows = res?.data ?? null;
        removeError = res?.error ?? null;
    } catch (err) {
        return { ok: false, removed: [], remaining: batch, error: err };
    }

    const removedNames = new Set();
    if (Array.isArray(removedRows)) {
        for (const row of removedRows) {
            const name = typeof row === 'string' ? row : row?.name;
            if (!name) continue;
            if (batch.includes(name)) {
                removedNames.add(name);
            } else {
                const prefixed = `${String(userId).trim()}/${name}`;
                if (batch.includes(prefixed)) removedNames.add(prefixed);
            }
        }
    }

    const unconfirmed = batch.filter((p) => !removedNames.has(p));

    if (removeError) {
        return {
            ok: false,
            removed: [...removedNames],
            remaining: unconfirmed.length > 0 ? unconfirmed : batch,
            error: removeError,
        };
    }

    if (unconfirmed.length === 0) {
        return { ok: true, removed: batch, remaining: [], error: null };
    }

    // storage.remove() returned [] or fewer items than requested without an error.
    // Never assume unconfirmed files are gone: verify each one explicitly via createSignedUrl.
    const confirmedAbsent = [];
    const stillPresent = [];
    for (const filePath of unconfirmed) {
        try {
            const check = await storageBucket.createSignedUrl(filePath, 60);
            if (!check?.error && check?.data?.signedUrl) {
                stillPresent.push(filePath);
            } else if (isObjectNotFoundError(check?.error)) {
                confirmedAbsent.push(filePath);
            } else {
                stillPresent.push(filePath);
            }
        } catch (_) {
            stillPresent.push(filePath);
        }
    }

    if (stillPresent.length === 0) {
        return {
            ok: true,
            removed: [...removedNames, ...confirmedAbsent],
            remaining: [],
            error: null,
        };
    }

    return {
        ok: false,
        removed: [...removedNames, ...confirmedAbsent],
        remaining: stillPresent,
        error: new Error('storage_remove_unconfirmed'),
    };
}

export async function executePersonalReceiptDelete({
    client,
    userId,
    receiptId,
    receiptName = '',
    expectedRevision = null,
    cachedPaths = [],
    storage,
}) {
    const uid = String(userId || '').trim();
    const idKey = String(receiptId || '').trim();
    if (!uid || !idKey) throw new Error('missing_delete_target');

    const existingEntry = loadPendingDeleteCleanups(uid, storage).find((e) => e.receiptId === idKey) || null;
    let pathsToRemove = sanitizeUserReceiptPaths(uid, [
        ...(existingEntry?.paths || []),
        ...(Array.isArray(cachedPaths) ? cachedPaths : []),
    ]);

    let dbDeleted = existingEntry?.dbDeleted === true;

    // Persist known paths BEFORE sending DELETE so a dropped response + page reload
    // never loses track of the orphaned attachment paths (4.2.62, 4.2.83).
    // If the receipt has attachments and the DB row has not been deleted yet, abort
    // before DELETE when browser storage cannot persist the cleanup queue.
    if (pathsToRemove.length > 0) {
        const persisted = savePendingDeleteCleanup(uid, {
            receiptId: idKey,
            receiptName: receiptName || existingEntry?.receiptName || '',
            paths: pathsToRemove,
            dbDeleted,
        }, storage);
        if (!persisted && !dbDeleted) {
            return {
                status: 'storage_unavailable',
                remainingPaths: pathsToRemove,
            };
        }
    }

    if (!dbDeleted) {
        let query = client
            .from('receipts')
            .delete()
            .eq('id', receiptId)
            .eq('user_id', uid);

        const revNum = Number(expectedRevision);
        const hasRevision = Number.isFinite(revNum) && revNum > 0;
        if (hasRevision) {
            query = query.eq('revision', revNum);
        }

        const { data: delReceipt, error: dbError } = await query
            .select('file_path, attachments')
            .maybeSingle();

        if (dbError) throw dbError;

        if (!delReceipt) {
            // 0 rows deleted: distinguish concurrent modification (4.2.63 conflict)
            // from already-deleted retry after a dropped response (4.2.62).
            const { data: stillThere, error: checkError } = await client
                .from('receipts')
                .select('id, revision, file_path, attachments')
                .eq('id', receiptId)
                .eq('user_id', uid)
                .maybeSingle();

            if (checkError) throw checkError;

            if (stillThere) {
                removePendingDeleteCleanup(uid, idKey, storage);
                return { status: 'conflict', latestReceipt: stillThere };
            }
            dbDeleted = true;
        } else {
            dbDeleted = true;
            const returnedPaths = collectReceiptAttachmentPaths(uid, delReceipt);
            pathsToRemove = sanitizeUserReceiptPaths(uid, [...pathsToRemove, ...returnedPaths]);
        }

        if (pathsToRemove.length > 0) {
            savePendingDeleteCleanup(uid, {
                receiptId: idKey,
                receiptName: receiptName || existingEntry?.receiptName || '',
                paths: pathsToRemove,
                dbDeleted: true,
                replacePaths: true,
            }, storage);
        }
    }

    if (pathsToRemove.length === 0) {
        removePendingDeleteCleanup(uid, idKey, storage);
        return { status: 'deleted', removedPaths: [] };
    }

    const cleanupRes = await removeAndVerifyReceiptStorageFiles(
        client.storage.from('receipts'),
        uid,
        pathsToRemove,
    );

    if (!cleanupRes.ok) {
        savePendingDeleteCleanup(uid, {
            receiptId: idKey,
            receiptName: receiptName || existingEntry?.receiptName || '',
            paths: cleanupRes.remaining,
            dbDeleted: true,
            replacePaths: true,
        }, storage);
        return {
            status: 'cleanup_incomplete',
            removedPaths: cleanupRes.removed,
            remainingPaths: cleanupRes.remaining,
            error: cleanupRes.error,
        };
    }

    removePendingDeleteCleanup(uid, idKey, storage);
    return { status: 'deleted', removedPaths: cleanupRes.removed };
}

export async function reconcilePendingDeleteCleanups({ client, userId, storage }) {
    const uid = String(userId || '').trim();
    if (!uid) return [];
    const entries = loadPendingDeleteCleanups(uid, storage);
    const actionable = [];

    for (const entry of entries) {
        if (entry.dbDeleted) {
            actionable.push(entry);
            continue;
        }
        if (!client) continue;
        try {
            const { data, error } = await client
                .from('receipts')
                .select('id')
                .eq('id', entry.receiptId)
                .eq('user_id', uid)
                .maybeSingle();
            if (error) continue;
            if (data?.id) {
                // DB delete did not commit — never remove files of a live receipt.
                removePendingDeleteCleanup(uid, entry.receiptId, storage);
            } else {
                // DB row is gone (response dropped after DELETE) — promote to actionable cleanup!
                const promoted = { ...entry, dbDeleted: true };
                savePendingDeleteCleanup(uid, promoted, storage);
                actionable.push(promoted);
            }
        } catch (_) {
            // Network error while checking — keep entry for next online reconciliation.
        }
    }

    return actionable;
}
