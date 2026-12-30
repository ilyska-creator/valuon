// Pure helpers for syncing confirmed personal receipt saves into local memory,
// offline snapshots, and edit-modal revision guards without losing fresh changes
// when a follow-up personal_receipt_page_v2 refresh fails or runs under search.

function extractExistingLinkedItems(rec) {
    const out = [];
    const seen = new Set();
    if (Array.isArray(rec?.receipt_item_links)) {
        for (const link of rec.receipt_item_links) {
            const it = link?.items;
            const id = it?.id ?? link?.item_id;
            if (it && id != null && !seen.has(String(id))) {
                seen.add(String(id));
                out.push({ ...it, id });
            }
        }
    }
    if (rec?.items && rec.item_id != null && !seen.has(String(rec.item_id))) {
        seen.add(String(rec.item_id));
        out.push({ ...rec.items, id: rec.item_id });
    }
    return out;
}

export function buildConfirmedPersonalReceipt({
    existing = null,
    receiptId,
    payload,
    finalAttachments = [],
    linkedIds = [],
    availableItemsById = null,
    normalizeReceipt = null,
}) {
    const existingById = new Map(
        extractExistingLinkedItems(existing).map((it) => [String(it.id), it])
    );

    const linkedItems = (Array.isArray(linkedIds) ? linkedIds : []).map((rawId) => {
        const key = String(rawId);
        const found = availableItemsById?.get?.(key) || existingById.get(key);
        if (found) return { ...found, id: found.id ?? (Number.isFinite(Number(rawId)) ? Number(rawId) : rawId) };
        const num = Number(rawId);
        return { id: Number.isFinite(num) ? num : rawId };
    });

    const primaryItem = linkedItems[0] || null;
    const cleanAttachments = (Array.isArray(finalAttachments) ? finalAttachments : []).map((att) => ({
        path: att?.path || '',
        ...(att?.url ? { url: att.url } : {}),
        type: att?.type || '',
        name: att?.name || '',
    }));

    const base = {
        ...(existing || {}),
        id: receiptId,
        receipt_name: payload?.receipt_name ?? existing?.receipt_name ?? '',
        store_name: payload?.store_name ?? existing?.store_name ?? '',
        amount: payload?.amount ?? null,
        purchase_date: payload?.purchase_date ?? null,
        currency: payload?.currency ?? existing?.currency ?? 'EUR',
        file_path: payload?.file_path ?? '',
        file_url: payload?.file_url ?? '',
        file_type: payload?.file_type ?? '',
        attachments: cleanAttachments,
        item_id: primaryItem ? primaryItem.id : null,
        items: primaryItem,
        receipt_item_links: linkedItems.map((it) => ({ item_id: it.id, items: it })),
        // Server increments revision inside save_personal_receipt and does not return it.
        // Clear revision until authoritative reload so re-opening Edit blocks stale saves.
        revision: null,
    };

    return typeof normalizeReceipt === 'function' ? normalizeReceipt(base) : base;
}

export function upsertReceiptInList(list, receipt) {
    const safeList = Array.isArray(list) ? list.slice() : [];
    if (!receipt || receipt.id == null) return safeList;
    const targetId = String(receipt.id);
    const idx = safeList.findIndex((r) => String(r?.id) === targetId);
    if (idx >= 0) {
        safeList[idx] = receipt;
    } else {
        safeList.unshift(receipt);
    }
    return safeList;
}

export function applyConfirmedPersonalReceiptToSnapshot(snapshotPayload, strippedReceipt) {
    if (!snapshotPayload || !Array.isArray(snapshotPayload.personalReceipts) || !strippedReceipt || strippedReceipt.id == null) {
        return snapshotPayload;
    }
    return {
        ...snapshotPayload,
        personalReceipts: upsertReceiptInList(snapshotPayload.personalReceipts, strippedReceipt),
        personalSummary: null,
    };
}

export function shouldBlockPersonalReceiptEdit(rec, invalidatedIds = null) {
    if (!rec) return true;
    const rev = Number(rec.revision);
    if (!Number.isFinite(rev) || rev <= 0) return true;
    if (invalidatedIds && rec.id != null && invalidatedIds.has(String(rec.id))) return true;
    return false;
}

export function filterDeletedReceipts(list, deletedIds) {
    const safeList = Array.isArray(list) ? list : [];
    if (!deletedIds || deletedIds.size === 0) return safeList.slice();
    return safeList.filter((r) => r != null && !deletedIds.has(String(r.id)));
}

export function removePersonalReceiptFromSnapshot(snapshotPayload, receiptId) {
    if (!snapshotPayload || !Array.isArray(snapshotPayload.personalReceipts) || receiptId == null) {
        return snapshotPayload;
    }
    const targetId = String(receiptId);
    return {
        ...snapshotPayload,
        personalReceipts: snapshotPayload.personalReceipts.filter((r) => String(r?.id) !== targetId),
        personalSummary: null,
    };
}

export function resolveAttachmentsViewerSyncAction({
    viewerReceiptId,
    loadedPersonalReceipts = [],
    hasSearch = false,
    hasNextPage = false,
    isOfflineOrError = false,
}) {
    if (viewerReceiptId == null || String(viewerReceiptId).trim() === '') return 'noop';
    if (isOfflineOrError) return 'keep';
    const targetId = String(viewerReceiptId);
    const present = Array.isArray(loadedPersonalReceipts)
        && loadedPersonalReceipts.some((r) => String(r?.id) === targetId);
    if (present) return 'keep';
    if (!hasSearch && !hasNextPage) return 'close';
    return 'verify_single';
}

export function reconcileEditConflictAttachments({
    latestReceipt,
    attemptedUploadedPaths = [],
    removedPaths = [],
    expectedFinalPaths = [],
}) {
    const liveOrdered = [];
    if (latestReceipt && typeof latestReceipt === 'object') {
        if (Array.isArray(latestReceipt.attachments) && latestReceipt.attachments.length > 0) {
            for (const a of latestReceipt.attachments) {
                if (a?.path) liveOrdered.push(String(a.path));
            }
        } else if (latestReceipt.file_path) {
            liveOrdered.push(String(latestReceipt.file_path));
        }
    }
    const liveSet = new Set(liveOrdered);
    if (latestReceipt?.file_path) liveSet.add(String(latestReceipt.file_path));

    const cleanUploaded = [...new Set(
        (Array.isArray(attemptedUploadedPaths) ? attemptedUploadedPaths : []).filter((p) => typeof p === 'string' && p)
    )];
    const cleanRemoved = [...new Set(
        (Array.isArray(removedPaths) ? removedPaths : []).filter((p) => typeof p === 'string' && p)
    )];
    const cleanExpected = (Array.isArray(expectedFinalPaths) ? expectedFinalPaths : []).filter((p) => typeof p === 'string' && p);

    const unreferencedUploaded = cleanUploaded.filter((p) => !liveSet.has(p));
    const allUploadedCommitted = cleanUploaded.length > 0 && unreferencedUploaded.length === 0;
    const expectedMatchesLive = cleanExpected.length > 0
        && cleanExpected.length === liveOrdered.length
        && cleanExpected.every((p, idx) => p === liveOrdered[idx]);

    if (allUploadedCommitted && expectedMatchesLive) {
        return {
            outcome: 'already_committed',
            uploadedToRemove: [],
            oldToRemove: cleanRemoved.filter((p) => !liveSet.has(p)),
            livePaths: liveOrdered,
        };
    }

    return {
        outcome: 'conflict',
        uploadedToRemove: unreferencedUploaded,
        oldToRemove: [],
        livePaths: liveOrdered,
    };
}
