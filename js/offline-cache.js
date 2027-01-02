// Lightweight IndexedDB read-only snapshot cache for Dashboard offline mode.
// Stores the latest items & receipts per userId so buyers can open receipts,
// view warranty status, and show QR codes even without an internet connection.
// Cleared automatically on logout / SIGNED_OUT / account deletion.

const DB_NAME = 'valuon-offline-v1';
const STORE_NAME = 'snapshots';
const DB_VERSION = 1;

let dbPromise = null;

function openOfflineDb() {
    if (typeof indexedDB === 'undefined') return Promise.resolve(null);
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve) => {
        try {
            const req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(STORE_NAME)) {
                    db.createObjectStore(STORE_NAME, { keyPath: 'k' });
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => {
                dbPromise = null;
                resolve(null);
            };
        } catch (_) {
            dbPromise = null;
            resolve(null);
        }
    });
    return dbPromise;
}

// F05: Strip internal business refund/void reasons from buyer offline snapshots
// without deleting user receipts, drafts, attachments, or pending operations.
export function stripInternalReceiptReasons(payload) {
    if (!payload || typeof payload !== 'object') {
        return { payload, mutated: false };
    }
    let mutated = false;
    const sanitizeReceipt = (row) => {
        if (!row || typeof row !== 'object') return row;
        let rowChanged = false;
        const copy = { ...row };
        if ('status_reason' in copy) {
            delete copy.status_reason;
            rowChanged = true;
        }
        if ('statusReason' in copy) {
            delete copy.statusReason;
            rowChanged = true;
        }
        if (Array.isArray(copy.receipt_events)) {
            let eventsChanged = false;
            const cleanEvents = copy.receipt_events.map((ev) => {
                if (!ev || typeof ev !== 'object') return ev;
                if ('reason' in ev) {
                    eventsChanged = true;
                    const evCopy = { ...ev };
                    delete evCopy.reason;
                    return evCopy;
                }
                return ev;
            });
            if (eventsChanged) {
                copy.receipt_events = cleanEvents;
                rowChanged = true;
            }
        }
        if (rowChanged) mutated = true;
        return rowChanged ? copy : row;
    };

    if (Array.isArray(payload.businessReceipts)) {
        const cleanList = payload.businessReceipts.map(sanitizeReceipt);
        if (mutated) {
            return { payload: { ...payload, businessReceipts: cleanList }, mutated: true };
        }
    }
    return { payload, mutated: false };
}

export async function saveOfflineSnapshot(userId, key, payload) {
    if (!userId || !key) return false;
    const cleanPayload = key === 'receipts_split'
        ? stripInternalReceiptReasons(payload).payload
        : payload;
    try {
        const db = await openOfflineDb();
        if (!db) return false;
        return await new Promise((resolve) => {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            tx.objectStore(STORE_NAME).put({
                k: `${userId}:${key}`,
                userId: String(userId),
                payload: cleanPayload,
                savedAt: Date.now(),
            });
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
            tx.onabort = () => resolve(false);
        });
    } catch (_) {
        return false;
    }
}

export async function loadOfflineSnapshot(userId, key) {
    if (!userId || !key) return null;
    try {
        const db = await openOfflineDb();
        if (!db) return null;
        const result = await new Promise((resolve) => {
            const tx = db.transaction(STORE_NAME, 'readonly');
            const req = tx.objectStore(STORE_NAME).get(`${userId}:${key}`);
            req.onsuccess = () => {
                const row = req.result;
                if (!row || !row.payload) {
                    resolve(null);
                    return;
                }
                resolve({ payload: row.payload, savedAt: row.savedAt || 0 });
            };
            req.onerror = () => resolve(null);
        });
        if (!result) return null;
        if (key === 'receipts_split') {
            const { payload: sanitized, mutated } = stripInternalReceiptReasons(result.payload);
            if (mutated) {
                // Scrub previously cached internal reasons in place without touching personal receipts/drafts.
                saveOfflineSnapshot(userId, key, sanitized).catch(() => {});
                return { payload: sanitized, savedAt: result.savedAt };
            }
        }
        return result;
    } catch (_) {
        return null;
    }
}

export async function removeOfflineSnapshot(userId, key) {
    if (!userId || !key) return false;
    return writeSnapshotRemoval(store => store.delete(`${userId}:${key}`));
}

export async function clearOfflineSnapshots() {
    return writeSnapshotRemoval(store => store.clear());
}

async function writeSnapshotRemoval(remove) {
    try {
        const db = await openOfflineDb();
        if (!db) return false;
        return await new Promise((resolve) => {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            remove(tx.objectStore(STORE_NAME));
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
            tx.onabort = () => resolve(false);
        });
    } catch (_) {
        return false;
    }
}

// Keep the timestamp outside replaceable list markup so sorting cannot erase it.
export function showSnapshotStatus(root, snapshot, template) {
    const id = root.id + '-snapshot';
    document.getElementById(id)?.remove();
    if (!snapshot) return;
    const notice = document.createElement('p');
    notice.id = id;
    notice.className = 'snapshot-notice';
    notice.setAttribute('role', 'status');
    const lang = window.getValuonLang?.() || 'en';
    const t = window.dashboardTranslations?.[lang] || {};
    const when = snapshot.savedAt ? new Date(snapshot.savedAt).toLocaleString(lang) : '—';
    notice.textContent = (template || t.snapshot_status || 'Saved data may be incomplete. Last synced {time}').replace('{time}', when);
    root.before(notice);
}

// A filtered refresh may never replace the cached first page. Remove just this
// receipt and its outdated totals, without racing a separate IndexedDB read/write.
export async function invalidatePersonalReceipt(userId, receiptId) {
    if (!userId || !receiptId) return false;
    try {
        const db = await openOfflineDb();
        if (!db) return false;
        return await new Promise(resolve => {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            const store = tx.objectStore(STORE_NAME);
            const req = store.get(`${userId}:receipts_split`);
            req.onsuccess = () => {
                const row = req.result;
                if (!Array.isArray(row?.payload?.personalReceipts)) return;
                row.payload.personalReceipts = row.payload.personalReceipts.filter(r => String(r.id) !== String(receiptId));
                row.payload.personalSummary = null;
                store.put(row);
            };
            tx.oncomplete = () => resolve(true);
            tx.onerror = tx.onabort = () => resolve(false);
        });
    } catch (_) {
        return false;
    }
}

// Patch a single confirmed personal receipt into the cached offline snapshot
// without replacing the rest of the cached feed (critical for search/offline/refresh errors).
export async function upsertPersonalReceiptSnapshot(userId, receipt) {
    if (!userId || !receipt || receipt.id == null) return false;
    const targetId = String(receipt.id);
    try {
        const db = await openOfflineDb();
        if (!db) return false;
        return await new Promise(resolve => {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            const store = tx.objectStore(STORE_NAME);
            const req = store.get(`${userId}:receipts_split`);
            req.onsuccess = () => {
                const row = req.result;
                if (!Array.isArray(row?.payload?.personalReceipts)) return;
                const list = row.payload.personalReceipts.slice();
                const idx = list.findIndex(r => String(r?.id) === targetId);
                if (idx >= 0) {
                    list[idx] = receipt;
                } else {
                    list.unshift(receipt);
                }
                row.payload.personalReceipts = list;
                row.payload.personalSummary = null;
                row.savedAt = Date.now();
                store.put(row);
            };
            tx.oncomplete = () => resolve(true);
            tx.onerror = tx.onabort = () => resolve(false);
        });
    } catch (_) {
        return false;
    }
}
