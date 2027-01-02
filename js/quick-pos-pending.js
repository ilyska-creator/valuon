// Persistent pending-issue state and safe recovery for Quick POS.
// - Each pending operation is stored under its own unique key:
//     valuon_qpos_pending:${userId}:${shopId}:${idempotencyKey}
//   so concurrent tabs can NEVER overwrite or delete each other's operations.
// - Uses Web Locks API (`navigator.locks`) when available to prevent simultaneous
//   in-flight issuance for the same (userId, shopId) across tabs, with a safe fallback.
// - Stores only minimal non-PII operational metadata (never customer email/phone/IMEI or tokens).
// - Uses strictly read-only SELECT under RLS for status checks; PUT cancellation is explicit only.

import {
    AUTHORITATIVE_RECEIPT_SELECT,
    buildAuthoritativeIssuedReceipt,
    resolveAuthoritativeIssuedReceipt,
} from './receipt-issue-utils.js?v=202701020458';

export const QPOS_PENDING_PREFIX = 'valuon_qpos_pending:';
export const QPOS_RESOLUTION_PREFIX = 'valuon_qpos_resolution:';
export const QPOS_LOCK_PREFIX = 'valuon_qpos_issue:';
export const QPOS_PENDING_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const QPOS_RESOLUTION_TTL_MS = 10 * 60 * 1000;

const DEFINITIVE_REJECTION_CODES = new Set([
    'bad_request',
    'validation_failed',
    'no_items',
    'too_many_items',
    'invalid_purchase_date',
    'invalid_payment_method',
    'invalid_pos_terminal',
    'location_archived',
    'invalid_idempotency_key',
    'unauthorized',
    'forbidden',
    'staff_access_revoked',
    'location_access_revoked',
    'shop_not_found',
    'shop_key_missing',
    'signing_failed',
    'currency_mismatch',
    'invalid_currency',
]);

function getDefaultStorage() {
    try {
        return typeof window !== 'undefined' ? window.localStorage : null;
    } catch (_) {
        return null;
    }
}

function getDefaultLocks() {
    try {
        return typeof navigator !== 'undefined' && navigator?.locks && typeof navigator.locks.request === 'function'
            ? navigator.locks
            : null;
    } catch (_) {
        return null;
    }
}

function classifyStorageError(err) {
    const name = String(err?.name || '');
    if (name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED' || err?.code === 22 || err?.code === 1014) {
        return 'quota_exceeded';
    }
    if (name === 'SecurityError') {
        return 'security_error';
    }
    return 'write_failed';
}

export function buildQuickPosPendingPrefix(userId, shopId) {
    const uid = String(userId || '').trim();
    const sid = String(shopId || '').trim();
    if (!uid || !sid) return null;
    return `${QPOS_PENDING_PREFIX}${uid}:${sid}:`;
}

export function buildQuickPosPendingKey(userId, shopId, idempotencyKey) {
    const prefix = buildQuickPosPendingPrefix(userId, shopId);
    const idem = String(idempotencyKey || '').trim();
    if (!prefix || !idem) return null;
    return `${prefix}${idem}`;
}

export function buildQuickPosResolutionPrefix(userId, shopId) {
    const uid = String(userId || '').trim();
    const sid = String(shopId || '').trim();
    if (!uid || !sid) return null;
    return `${QPOS_RESOLUTION_PREFIX}${uid}:${sid}:`;
}

export function buildQuickPosResolutionKey(userId, shopId, idempotencyKey) {
    const prefix = buildQuickPosResolutionPrefix(userId, shopId);
    const idem = String(idempotencyKey || '').trim();
    if (!prefix || !idem) return null;
    return `${prefix}${idem}`;
}

/**
 * Broadcast a confirmed cross-tab resolution ('issued' or 'cancelled') for an exact
 * idempotencyKey so sibling tabs can safely clear only the matching cart (on 'issued')
 * or unlock while keeping cart items (on 'cancelled'). Stores zero customer PII.
 */
export function saveQuickPosResolution(resolution, storage = getDefaultStorage()) {
    if (!storage || typeof storage.setItem !== 'function' || !resolution || typeof resolution !== 'object') {
        return { ok: false, reason: 'storage_unavailable' };
    }
    const outcome = resolution.outcome === 'issued'
        ? 'issued'
        : (resolution.outcome === 'cancelled' ? 'cancelled' : null);
    const key = buildQuickPosResolutionKey(resolution.userId, resolution.shopId, resolution.idempotencyKey);
    if (!key || !outcome) {
        return { ok: false, reason: 'invalid_context' };
    }
    const clean = {
        v: 1,
        userId: String(resolution.userId).trim(),
        shopId: String(resolution.shopId).trim(),
        idempotencyKey: String(resolution.idempotencyKey).trim(),
        outcome,
        fingerprint: String(resolution.fingerprint || ''),
        receiptId: resolution.receiptId ? String(resolution.receiptId) : null,
        receiptNumber: resolution.receiptNumber != null ? String(resolution.receiptNumber) : null,
        resolvedAt: Date.now(),
    };
    try {
        storage.setItem(key, JSON.stringify(clean));
        return { ok: true, key, record: clean };
    } catch (err) {
        return { ok: false, reason: classifyStorageError(err) };
    }
}

export function loadQuickPosResolution(userId, shopId, idempotencyKey, storage = getDefaultStorage(), nowMs = Date.now()) {
    if (!storage || typeof storage.getItem !== 'function') return null;
    const key = buildQuickPosResolutionKey(userId, shopId, idempotencyKey);
    if (!key) return null;
    try {
        const raw = storage.getItem(key);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') {
            try { storage.removeItem?.(key); } catch (_) { /* ignore */ }
            return null;
        }
        if (
            String(parsed.userId || '') !== String(userId).trim()
            || String(parsed.shopId || '') !== String(shopId).trim()
            || String(parsed.idempotencyKey || '') !== String(idempotencyKey).trim()
            || (parsed.outcome !== 'issued' && parsed.outcome !== 'cancelled')
        ) {
            return null;
        }
        const resolvedAt = Number(parsed.resolvedAt) || 0;
        if (resolvedAt > 0 && nowMs - resolvedAt > QPOS_RESOLUTION_TTL_MS) {
            try { storage.removeItem?.(key); } catch (_) { /* ignore */ }
            return null;
        }
        return parsed;
    } catch (_) {
        try { storage.removeItem?.(key); } catch (__) { /* ignore */ }
        return null;
    }
}

/**
 * Reconcile a tab's in-memory pending operation against cross-tab localStorage updates.
 *
 * Rules:
 * - Confirmed 'issued' resolution for currentPending.idempotencyKey -> unlock and clear cart
 *   ONLY if the current cart matches the resolved operation's fingerprint (or is empty).
 * - Confirmed 'cancelled' resolution for currentPending.idempotencyKey -> unlock and KEEP cart.
 * - Deletion of the pending key from localStorage WITHOUT a confirmed resolution does NOT
 *   prove issuance or cancellation -> keep the operation locked in 'unknown' state until checked.
 */
export function reconcileQuickPosCrossTabState({
    userId,
    shopId,
    currentPending = null,
    currentCartFingerprint = null,
    storage = getDefaultStorage(),
    ignoredKeys = null,
    nowMs = Date.now(),
} = {}) {
    if (!userId || !shopId) {
        return { action: 'idle', pending: null, shouldClearCart: false };
    }

    if (currentPending?.idempotencyKey) {
        const key = String(currentPending.idempotencyKey);
        const resolution = loadQuickPosResolution(userId, shopId, key, storage, nowMs);
        if (resolution) {
            const nextIgnored = new Set(ignoredKeys ? Array.from(ignoredKeys) : []);
            nextIgnored.add(key);
            const nextPending = loadQuickPosPending(userId, shopId, storage, { nowMs, ignoredKeys: nextIgnored });
            if (resolution.outcome === 'issued') {
                const targetFp = resolution.fingerprint || currentPending.fingerprint || '';
                const shouldClearCart = Boolean(
                    currentCartFingerprint && targetFp && currentCartFingerprint === targetFp
                );
                return {
                    action: 'resolved_issued',
                    idempotencyKey: key,
                    receiptId: resolution.receiptId,
                    receiptNumber: resolution.receiptNumber,
                    shouldClearCart,
                    pending: nextPending,
                };
            }
            return {
                action: 'resolved_cancelled',
                idempotencyKey: key,
                shouldClearCart: false,
                pending: nextPending,
            };
        }

        const stillStored = loadQuickPosPending(userId, shopId, storage, {
            idempotencyKey: key,
            nowMs,
            ignoredKeys,
        });
        if (stillStored) {
            return { action: 'keep_pending', pending: stillStored, shouldClearCart: false };
        }

        // Key disappeared from localStorage without a confirmed resolution:
        // keep lock in 'unknown' state so this tab cannot accidentally double-issue!
        return {
            action: 'keep_locked_unknown',
            pending: { ...currentPending, status: 'unknown' },
            shouldClearCart: false,
        };
    }

    const adopted = loadQuickPosPending(userId, shopId, storage, { nowMs, ignoredKeys });
    if (adopted) {
        return { action: 'adopted_pending', pending: adopted, shouldClearCart: false };
    }
    return { action: 'idle', pending: null, shouldClearCart: false };
}

/**
 * Deterministic non-reversible 64-bit hex fingerprint (dual FNV-1a) of the canonical
 * issue payload so we can detect cart/payment/email/location/terminal changes without
 * persisting any customer PII into localStorage.
 */
export function hashQuickPosFingerprint(payload) {
    const str = typeof payload === 'string' ? payload : JSON.stringify(payload || {});
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < str.length; i++) {
        const c = str.charCodeAt(i);
        h1 ^= c;
        h1 = Math.imul(h1, 0x01000193);
        h2 ^= c ^ (i & 0xff);
        h2 = Math.imul(h2, 0x85ebca6b);
    }
    return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

function parsePendingEntry(raw, expectedUserId, expectedShopId, nowMs) {
    if (!raw || typeof raw !== 'string') return { valid: false, corrupted: true };
    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch (_) {
        return { valid: false, corrupted: true };
    }
    if (!parsed || typeof parsed !== 'object') return { valid: false, corrupted: true };
    const uid = String(parsed.userId || '').trim();
    const sid = String(parsed.shopId || '').trim();
    const idem = String(parsed.idempotencyKey || '').trim();
    if (!uid || !sid || !idem) return { valid: false, corrupted: true };
    if (expectedUserId && uid !== String(expectedUserId).trim()) return { valid: false, corrupted: false };
    if (expectedShopId && sid !== String(expectedShopId).trim()) return { valid: false, corrupted: false };
    const createdAt = Number(parsed.createdAt) || 0;
    if (createdAt > 0 && nowMs - createdAt > QPOS_PENDING_TTL_MS) {
        return { valid: false, expired: true };
    }
    return { valid: true, record: parsed };
}

/**
 * Persist a pending operation under its own unique (userId, shopId, idempotencyKey) key.
 * Returns `{ ok: true, key, record }` or `{ ok: false, reason }` — callers MUST check `ok`
 * before initiating a new network issuance request.
 */
export function saveQuickPosPending(record, storage = getDefaultStorage()) {
    if (!storage || typeof storage.setItem !== 'function') {
        return { ok: false, reason: 'storage_unavailable' };
    }
    if (!record || typeof record !== 'object') {
        return { ok: false, reason: 'invalid_context' };
    }
    const key = buildQuickPosPendingKey(record.userId, record.shopId, record.idempotencyKey);
    if (!key) {
        return { ok: false, reason: 'invalid_context' };
    }

    const now = Date.now();
    const clean = {
        v: 2,
        userId: String(record.userId).trim(),
        shopId: String(record.shopId).trim(),
        locationId: record.locationId ? String(record.locationId).trim() : null,
        posTerminalId: record.posTerminalId ? String(record.posTerminalId).trim() : null,
        idempotencyKey: String(record.idempotencyKey).trim(),
        purchaseDate: String(record.purchaseDate || ''),
        fingerprint: String(record.fingerprint || ''),
        status: record.status === 'sending' ? 'sending' : 'unknown',
        createdAt: Number.isFinite(Number(record.createdAt)) ? Number(record.createdAt) : now,
        updatedAt: now,
        itemCount: Math.max(0, Math.trunc(Number(record.itemCount) || 0)),
        grossTotal: Number.isFinite(Number(record.grossTotal)) ? Number(record.grossTotal) : 0,
        currency: String(record.currency || 'EUR').trim().toUpperCase(),
        paymentMethod: String(record.paymentMethod || 'card').trim().toLowerCase(),
    };

    try {
        storage.setItem(key, JSON.stringify(clean));
        return { ok: true, key, record: clean };
    } catch (err) {
        return { ok: false, reason: classifyStorageError(err) };
    }
}

/**
 * Update the status of an EXISTING pending operation bound to its exact idempotencyKey.
 * If the operation was already cleared (e.g. resolved in another tab), refuses to resurrect it
 * and never touches any other operation's key.
 */
export function updateQuickPosPendingStatus(userId, shopId, idempotencyKey, status, storage = getDefaultStorage()) {
    if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') {
        return { ok: false, reason: 'storage_unavailable' };
    }
    const key = buildQuickPosPendingKey(userId, shopId, idempotencyKey);
    if (!key) return { ok: false, reason: 'invalid_context' };

    let raw;
    try {
        raw = storage.getItem(key);
    } catch (err) {
        return { ok: false, reason: classifyStorageError(err) };
    }
    if (!raw) {
        return { ok: false, reason: 'not_found' };
    }
    const check = parsePendingEntry(raw, userId, shopId, Date.now());
    if (!check.valid) {
        return { ok: false, reason: 'corrupted' };
    }
    return saveQuickPosPending({ ...check.record, status: status === 'sending' ? 'sending' : 'unknown' }, storage);
}

/**
 * List all active pending operations for (userId, shopId), newest first.
 * Tolerates storage read errors and corrupted records without throwing.
 */
export function listQuickPosPending(userId, shopId, storage = getDefaultStorage(), { nowMs = Date.now(), ignoredKeys = null } = {}) {
    if (!storage || typeof storage.key !== 'function' || typeof storage.getItem !== 'function') return [];
    const prefix = buildQuickPosPendingPrefix(userId, shopId);
    if (!prefix) return [];

    const results = [];
    const keysToScan = [];
    try {
        const len = Number(storage.length) || 0;
        for (let i = 0; i < len; i++) {
            const k = storage.key(i);
            if (k && k.startsWith(prefix)) keysToScan.push(k);
        }
    } catch (_) {
        return [];
    }

    for (const k of keysToScan) {
        let raw;
        try {
            raw = storage.getItem(k);
        } catch (_) {
            continue;
        }
        const check = parsePendingEntry(raw, userId, shopId, nowMs);
        if (!check.valid) {
            if (check.corrupted || check.expired) {
                try { storage.removeItem?.(k); } catch (_) { /* ignore */ }
            }
            continue;
        }
        if (ignoredKeys && ignoredKeys.has(check.record.idempotencyKey)) {
            continue;
        }
        results.push(check.record);
    }

    results.sort((a, b) => (Number(b.updatedAt || b.createdAt) || 0) - (Number(a.updatedAt || a.createdAt) || 0));
    return results;
}

/**
 * Load a specific pending operation (when `idempotencyKey` is given) or the most recent
 * active pending operation for (userId, shopId).
 */
export function loadQuickPosPending(userId, shopId, storage = getDefaultStorage(), opts = {}) {
    const { idempotencyKey = null, nowMs = Date.now(), ignoredKeys = null } = opts || {};
    if (idempotencyKey) {
        if (!storage || typeof storage.getItem !== 'function') return null;
        if (ignoredKeys && ignoredKeys.has(String(idempotencyKey).trim())) return null;
        const key = buildQuickPosPendingKey(userId, shopId, idempotencyKey);
        if (!key) return null;
        try {
            const raw = storage.getItem(key);
            if (!raw) return null;
            const check = parsePendingEntry(raw, userId, shopId, nowMs);
            if (!check.valid) {
                if (check.corrupted || check.expired) {
                    try { storage.removeItem?.(key); } catch (_) { /* ignore */ }
                }
                return null;
            }
            return check.record;
        } catch (_) {
            return null;
        }
    }
    const list = listQuickPosPending(userId, shopId, storage, { nowMs, ignoredKeys });
    return list[0] || null;
}

/**
 * Check whether `userId` has ANY active pending Quick POS operation across any shop.
 * Used before voluntary sign-out so we never expose another user's pending state.
 */
export function hasUserPendingQuickPos(userId, storage = getDefaultStorage(), nowMs = Date.now()) {
    const uid = String(userId || '').trim();
    if (!uid || !storage || typeof storage.key !== 'function' || typeof storage.getItem !== 'function') return false;
    const userPrefix = `${QPOS_PENDING_PREFIX}${uid}:`;
    try {
        const len = Number(storage.length) || 0;
        for (let i = 0; i < len; i++) {
            const k = storage.key(i);
            if (!k || !k.startsWith(userPrefix)) continue;
            try {
                const raw = storage.getItem(k);
                const check = parsePendingEntry(raw, uid, null, nowMs);
                if (check.valid) return true;
            } catch (_) { /* ignore individual read error */ }
        }
    } catch (_) {
        return false;
    }
    return false;
}

/**
 * Remove ONLY the pending record for the exact (userId, shopId, idempotencyKey).
 * Never removes another tab's operation.
 */
export function clearQuickPosPending(userId, shopId, idempotencyKey, storage = getDefaultStorage()) {
    if (!storage || typeof storage.removeItem !== 'function') {
        return { ok: false, reason: 'storage_unavailable' };
    }
    const key = buildQuickPosPendingKey(userId, shopId, idempotencyKey);
    if (!key) {
        return { ok: false, reason: 'invalid_context' };
    }
    try {
        storage.removeItem(key);
        return { ok: true, key };
    } catch (err) {
        return { ok: false, reason: classifyStorageError(err) };
    }
}

export function clearAllQuickPosPending(storage = getDefaultStorage()) {
    if (!storage || typeof storage.key !== 'function' || typeof storage.removeItem !== 'function') return 0;
    let removed = 0;
    try {
        const keys = [];
        for (let i = 0; i < storage.length; i++) {
            const k = storage.key(i);
            if (k && (k.startsWith(QPOS_PENDING_PREFIX) || k.startsWith(QPOS_RESOLUTION_PREFIX))) keys.push(k);
        }
        for (const k of keys) {
            try {
                storage.removeItem(k);
                removed += 1;
            } catch (_) { /* continue removing others */ }
        }
    } catch (_) { /* ignore */ }
    return removed;
}

/**
 * Acquire an exclusive per-(userId, shopId) cross-tab lock via Web Locks API (`ifAvailable: true`).
 * Prevents two tabs of the same employee in the same shop from starting concurrent issuances,
 * without blocking different employees, different shops, or different devices.
 * Falls back cleanly when Web Locks API is unavailable.
 */
export async function acquireQuickPosIssueLock(userId, shopId, fn, locksApi = getDefaultLocks()) {
    const uid = String(userId || '').trim();
    const sid = String(shopId || '').trim();
    if (!uid || !sid) {
        return { acquired: false, reason: 'invalid_context' };
    }
    if (!locksApi || typeof locksApi.request !== 'function') {
        const result = await fn();
        return { acquired: true, result };
    }
    const lockName = `${QPOS_LOCK_PREFIX}${uid}:${sid}`;
    return await locksApi.request(lockName, { mode: 'exclusive', ifAvailable: true }, async (lock) => {
        if (!lock) {
            return { acquired: false, reason: 'lock_busy' };
        }
        const result = await fn();
        return { acquired: true, result };
    });
}

/**
 * Extract HTTP status and Edge Function error code from Supabase FunctionsHttpError
 * / FunctionsFetchError / FunctionsRelayError or plain response objects.
 */
export async function extractEdgeInvokeError(data, error) {
    let status = null;
    let code = null;
    let expectedCurrency = null;
    let receivedCurrency = null;
    let receiptExists = null;

    if (data && typeof data === 'object') {
        if (typeof data.error === 'string' && data.error.trim()) code = data.error.trim();
        if (typeof data.expected_currency === 'string' && data.expected_currency.trim()) {
            expectedCurrency = data.expected_currency.trim().toUpperCase();
        }
        if (typeof data.received_currency === 'string' && data.received_currency.trim()) {
            receivedCurrency = data.received_currency.trim().toUpperCase();
        }
        if (typeof data.receipt_exists === 'boolean') {
            receiptExists = data.receipt_exists;
        }
    }

    const ctx = error?.context;
    if (ctx && typeof ctx === 'object') {
        if (typeof ctx.status === 'number' && Number.isFinite(ctx.status)) {
            status = ctx.status;
        }
        if ((!code || !expectedCurrency || receiptExists === null) && typeof ctx.json === 'function') {
            try {
                const body = await (typeof ctx.clone === 'function' ? ctx.clone().json() : ctx.json());
                if (body && typeof body === 'object') {
                    if (!code && typeof body.error === 'string' && body.error.trim()) {
                        code = body.error.trim();
                    }
                    if (!expectedCurrency && typeof body.expected_currency === 'string' && body.expected_currency.trim()) {
                        expectedCurrency = body.expected_currency.trim().toUpperCase();
                    }
                    if (!receivedCurrency && typeof body.received_currency === 'string' && body.received_currency.trim()) {
                        receivedCurrency = body.received_currency.trim().toUpperCase();
                    }
                    if (receiptExists === null && typeof body.receipt_exists === 'boolean') {
                        receiptExists = body.receipt_exists;
                    }
                }
            } catch (_) { /* non-JSON body */ }
        }
    }

    if (!code && typeof error?.code === 'string' && error.code.trim()) {
        code = error.code.trim();
    }

    const isNetwork = Boolean(error) && status === null && !code;
    return { status, code, isNetwork, expectedCurrency, receivedCurrency, receiptExists };
}

/**
 * Classify the outcome of an `issue-receipt` POST response.
 */
export function classifyQuickPosIssueOutcome({
    data,
    error,
    status = null,
    code = null,
    hadPriorPending = false,
    receiptExists = null,
}) {
    if (!error && data && data.id) {
        return { outcome: 'confirmed', status: 200, code: null };
    }
    if (status === 409 && code === 'receipt_issue_cancelled') {
        return { outcome: 'cancelled', status, code };
    }
    // If the server explicitly reports that a receipt ALREADY exists for this
    // idempotency_key (e.g. 409 currency_mismatch with receipt_exists: true),
    // NEVER treat it as a definitive rejection and NEVER clear pending state.
    if (code === 'currency_mismatch' && receiptExists === true) {
        return { outcome: 'unknown', status, code, receiptExists: true };
    }
    if (hadPriorPending) {
        return { outcome: 'unknown', status, code, ...(receiptExists !== null ? { receiptExists } : {}) };
    }
    if (code && DEFINITIVE_REJECTION_CODES.has(code)) {
        return { outcome: 'rejected', status, code, ...(receiptExists !== null ? { receiptExists } : {}) };
    }
    if (status === 400 || status === 401 || status === 403 || status === 404) {
        return { outcome: 'rejected', status, code };
    }
    return { outcome: 'unknown', status, code };
}

/**
 * Strictly READ-ONLY status check for a pending Quick POS operation via RLS.
 * Never cancels an in-flight receipt, never sends email, never consumes quota.
 */
export async function checkQuickPosPendingStatus(client, pending, { shop = null, location = null } = {}) {
    if (!client || !pending?.shopId || !pending?.idempotencyKey) {
        return { state: 'error', error: 'invalid_pending' };
    }
    try {
        const { data, error } = await client
            .from('business_receipts')
            .select(AUTHORITATIVE_RECEIPT_SELECT)
            .eq('shop_id', pending.shopId)
            .eq('idempotency_key', pending.idempotencyKey)
            .maybeSingle();

        if (error) {
            const errCode = String(error.code || '');
            const errStatus = Number(error.status || 0);
            if (errCode === '42501' || errStatus === 401 || errStatus === 403) {
                return { state: 'forbidden', error };
            }
            return { state: 'error', error };
        }
        if (data && data.id) {
            const receipt = buildAuthoritativeIssuedReceipt(data, { shop, location });
            return { state: 'found', receipt };
        }
        return { state: 'not_found' };
    } catch (error) {
        return { state: 'error', error };
    }
}

/**
 * Explicit user-confirmed cancellation of a pending Quick POS operation via PUT.
 * If the in-flight request already committed on the server, returns `{ state: 'found', receipt }`
 * instead of cancelling.
 */
export async function cancelQuickPosPendingAttempt(client, pending, { shop = null, location = null } = {}) {
    if (!client || !pending?.shopId || !pending?.idempotencyKey) {
        return { state: 'unknown', status: null, code: null };
    }
    try {
        let { data, error } = await client.functions.invoke('issue-receipt', {
            method: 'PUT',
            body: {
                shop_id: pending.shopId,
                idempotency_key: pending.idempotencyKey,
            },
        });

        if (error && error.context?.status === 401 && client.auth?.refreshSession) {
            try {
                const { data: refreshed } = await client.auth.refreshSession();
                if (refreshed?.session) {
                    ({ data, error } = await client.functions.invoke('issue-receipt', {
                        method: 'PUT',
                        body: {
                            shop_id: pending.shopId,
                            idempotency_key: pending.idempotencyKey,
                        },
                    }));
                }
            } catch (_) { /* fall through */ }
        }

        const { status, code } = await extractEdgeInvokeError(data, error);

        if ((!error && data?.issue_cancelled === true) || (status === 409 && code === 'receipt_issue_cancelled')) {
            return { state: 'cancelled', status, code };
        }
        if (!error && data?.id) {
            const receipt = await resolveAuthoritativeIssuedReceipt(client, data, { shop, location });
            return { state: 'found', receipt };
        }
        if (status === 403 || code === 'staff_access_revoked' || code === 'location_access_revoked' || code === 'forbidden') {
            return { state: 'forbidden', status, code };
        }
        if (status === 401 || code === 'unauthorized') {
            return { state: 'unauthorized', status, code };
        }
        return { state: 'unknown', status, code };
    } catch (error) {
        return { state: 'unknown', status: null, code: null, error };
    }
}
