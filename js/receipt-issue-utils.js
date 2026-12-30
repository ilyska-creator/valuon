// Authoritative post-issue receipt assembly & read-only fallback hydration.
// Shared by Regular POS (business-cashier.js), Quick POS (business-quick-pos.js),
// and PDF download (business-panel.js).

export const AUTHORITATIVE_RECEIPT_ITEM_SELECT =
    'item_name, item_kind, sku, serial_number, qty, unit_price, vat_rate, discount_rate, net_total, vat_amount, gross_total, warranty_months, warranty_days, category, sort_order';

export const AUTHORITATIVE_RECEIPT_SELECT =
    `id, delivery_channel, receipt_number, purchase_date, payment_method, currency, shop_id, shop_name, address, location_id, location_name, location_phone, location_email, location_receipt_code, issued_by_name, issued_by_role, sig_version, seller_snapshot, warranty_terms, status, customer_email, customer_phone, customer_user_id, fiscal_hash, net_total, vat_amount, gross_total, pos_serial, short_code, claim_token, claim_expires_at, receipt_items(${AUTHORITATIVE_RECEIPT_ITEM_SELECT})`;

function toFiniteNumber(value, fallback = 0) {
    const num = Number(value);
    return Number.isFinite(num) ? num : fallback;
}

function toNonNegativeInt(value, fallback = 0) {
    const num = Number(value);
    if (!Number.isFinite(num) || num < 0) return fallback;
    return Math.trunc(num);
}

/**
 * Normalize authoritative server receipt items into the canonical 14-field shape,
 * sorted by sort_order ASC. Never recalculates financial values from local cart state.
 */
export function normalizeServerReceiptItems(rawItems) {
    if (!Array.isArray(rawItems)) return [];
    return rawItems
        .filter((it) => Boolean(it && typeof it === 'object'))
        .map((it, idx) => {
            const skuRaw = typeof it.sku === 'string'
                ? it.sku.trim().slice(0, 80)
                : '';
            const serialRaw = typeof it.serial_number === 'string'
                ? it.serial_number.trim().slice(0, 80)
                : '';
            const categoryRaw = typeof it.category === 'string'
                ? it.category.trim()
                : '';
            const warrantyDays = toNonNegativeInt(it.warranty_days, 0);
            const warrantyMonths = warrantyDays > 0 ? 0 : toNonNegativeInt(it.warranty_months, 0);
            const sortOrder = it.sort_order !== undefined && it.sort_order !== null && Number.isFinite(Number(it.sort_order))
                ? Math.trunc(Number(it.sort_order))
                : idx;

            return {
                item_name: String(it.item_name ?? '').trim(),
                item_kind: it.item_kind === 'service' ? 'service' : 'product',
                sku: skuRaw || null,
                serial_number: serialRaw || null,
                qty: toFiniteNumber(it.qty, 0),
                unit_price: toFiniteNumber(it.unit_price, 0),
                vat_rate: toFiniteNumber(it.vat_rate, 0),
                discount_rate: toFiniteNumber(it.discount_rate ?? it.discount, 0),
                net_total: toFiniteNumber(it.net_total, 0),
                vat_amount: toFiniteNumber(it.vat_amount, 0),
                gross_total: toFiniteNumber(it.gross_total, 0),
                warranty_months: warrantyMonths,
                warranty_days: warrantyDays,
                category: categoryRaw || null,
                sort_order: sortOrder,
            };
        })
        .sort((a, b) => a.sort_order - b.sort_order);
}

/**
 * Read-only lookup of a saved receipt + its saved receipt_items under RLS.
 * Used only as a backward-compatible fallback when an older server response omits items,
 * or when retrying item load before PDF generation. Never creates receipts or sends email.
 */
export async function fetchAuthoritativeReceiptById(client, receiptId) {
    if (!client || !receiptId) return null;
    try {
        const { data, error } = await client
            .from('business_receipts')
            .select(AUTHORITATIVE_RECEIPT_SELECT)
            .eq('id', receiptId)
            .maybeSingle();
        if (error || !data) return null;
        return data;
    } catch (_) {
        return null;
    }
}

function hasUsableItems(list) {
    return Array.isArray(list) && list.length > 0;
}

/**
 * Assemble the authoritative post-issue receipt object from the server response
 * (and optional read-only DB fallback).
 *
 * Strictly enforces:
 *   - Server items and server totals always win; never reconstructs from local cart.
 *   - Historical seller_snapshot (when present) is never overwritten by live shop settings.
 *   - Hidden contacts (null) are strictly preserved and never replaced by live shop contacts.
 *   - On idempotent_replay, incoming request payload fields never overwrite saved receipt fields.
 */
export function buildAuthoritativeIssuedReceipt(issued, {
    shop = null,
    location = null,
    requestBody = null,
    fallbackReceipt = null,
} = {}) {
    const src = (issued && typeof issued === 'object') ? issued : {};
    const fb = (fallbackReceipt && typeof fallbackReceipt === 'object') ? fallbackReceipt : null;
    const isReplay = src.idempotent_replay === true;

    const rawServerItems = hasUsableItems(src.items)
        ? src.items
        : (hasUsableItems(src.receipt_items)
            ? src.receipt_items
            : (hasUsableItems(fb?.receipt_items) ? fb.receipt_items : null));
    const receiptItems = rawServerItems ? normalizeServerReceiptItems(rawServerItems) : [];
    const itemsUnloaded = receiptItems.length === 0;

    const sellerSnapshot = (src.seller_snapshot && typeof src.seller_snapshot === 'object')
        ? src.seller_snapshot
        : ((fb?.seller_snapshot && typeof fb.seller_snapshot === 'object') ? fb.seller_snapshot : null);
    const hasSnapshot = Boolean(sellerSnapshot);
    const snapLoc = hasSnapshot ? (sellerSnapshot.location || {}) : null;
    const snapBiz = hasSnapshot ? (sellerSnapshot.business || {}) : null;

    const resolvedLocationPhone = hasSnapshot
        ? (snapLoc?.phone ?? null)
        : ('location_phone' in src
            ? (src.location_phone ?? null)
            : (fb && 'location_phone' in fb
                ? (fb.location_phone ?? null)
                : (location?.phone_mode === 'hidden'
                    ? null
                    : (location?.effective_phone ?? location?.contact_phone ?? shop?.contact_phone ?? null))));

    const resolvedLocationEmail = hasSnapshot
        ? (snapLoc?.email ?? null)
        : ('location_email' in src
            ? (src.location_email ?? null)
            : (fb && 'location_email' in fb
                ? (fb.location_email ?? null)
                : (location?.email_mode === 'hidden'
                    ? null
                    : (location?.effective_email ?? location?.contact_email ?? shop?.contact_email ?? null))));

    const resolvedAddress = hasSnapshot
        ? (snapLoc?.address ?? src.address ?? fb?.address ?? null)
        : (src.address ?? fb?.address ?? location?.address ?? shop?.address ?? null);

    const resolvedShopName = hasSnapshot
        ? (src.shop_name ?? fb?.shop_name ?? snapBiz?.name ?? shop?.shop_name ?? null)
        : (src.shop_name ?? fb?.shop_name ?? shop?.shop_name ?? null);

    const deliveryChannel = src.delivery_channel ?? fb?.delivery_channel ?? undefined;
    const isBuyerPass = deliveryChannel === 'buyer_pass';

    const resolvedCustomerEmail = isBuyerPass
        ? null
        : ('customer_email' in src
            ? (src.customer_email ?? null)
            : (fb && 'customer_email' in fb
                ? (fb.customer_email ?? null)
                : (isReplay ? null : (requestBody?.customer_email ?? null))));

    const resolvedCustomerPhone = isBuyerPass
        ? null
        : ('customer_phone' in src
            ? (src.customer_phone ?? null)
            : (fb && 'customer_phone' in fb
                ? (fb.customer_phone ?? null)
                : (isReplay ? null : (requestBody?.customer_phone ?? null))));

    const resolvedLocationId = src.location_id ?? fb?.location_id ?? (isReplay ? null : (requestBody?.location_id ?? null));
    const resolvedLocationName = src.location_name ?? fb?.location_name ?? (hasSnapshot ? (snapLoc?.name ?? null) : (location?.name ?? null));

    const netTotal = src.net_total !== undefined && src.net_total !== null
        ? Number(src.net_total)
        : (fb?.net_total !== undefined && fb?.net_total !== null ? Number(fb.net_total) : 0);
    const vatAmount = src.vat_amount !== undefined && src.vat_amount !== null
        ? Number(src.vat_amount)
        : (fb?.vat_amount !== undefined && fb?.vat_amount !== null ? Number(fb.vat_amount) : 0);
    const grossTotal = src.gross_total !== undefined && src.gross_total !== null
        ? Number(src.gross_total)
        : (fb?.gross_total !== undefined && fb?.gross_total !== null ? Number(fb.gross_total) : 0);

    const resolvedCurrency = src.currency ?? fb?.currency ?? snapBiz?.currency ?? shop?.currency ?? 'EUR';
    const resolvedPaymentMethod = src.payment_method ?? fb?.payment_method ?? (isReplay ? null : (requestBody?.payment_method ?? null));
    const resolvedPurchaseDate = src.purchase_date ?? fb?.purchase_date ?? (isReplay ? null : (requestBody?.purchase_date ?? null));

    return {
        id: src.id ?? fb?.id ?? null,
        delivery_channel: deliveryChannel,
        receipt_number: src.receipt_number ?? fb?.receipt_number ?? null,
        location_id: resolvedLocationId,
        location_name: resolvedLocationName,
        location_receipt_code: src.location_receipt_code ?? fb?.location_receipt_code ?? null,
        location_phone: resolvedLocationPhone,
        location_email: resolvedLocationEmail,
        address: resolvedAddress,
        issued_by_name: src.issued_by_name ?? fb?.issued_by_name ?? null,
        issued_by_role: src.issued_by_role ?? fb?.issued_by_role ?? null,
        sig_version: src.sig_version ?? fb?.sig_version ?? (hasSnapshot ? 4 : 3),
        seller_snapshot: sellerSnapshot,
        warranty_terms: src.warranty_terms ?? fb?.warranty_terms ?? null,
        short_code: src.short_code ?? fb?.short_code ?? null,
        customer_email: resolvedCustomerEmail,
        customer_phone: resolvedCustomerPhone,
        customer_user_id: isBuyerPass ? null : (src.customer_user_id ?? fb?.customer_user_id ?? null),
        walk_in: !isBuyerPass && !resolvedCustomerEmail && !resolvedCustomerPhone,
        email_sent: Boolean(src.email_sent),
        email_reason: src.email_reason ?? (isReplay ? 'delivery_unknown' : null),
        claim_token: src.claim_token ?? fb?.claim_token ?? null,
        claim_expires_at: src.claim_expires_at ?? fb?.claim_expires_at ?? null,
        payment_method: resolvedPaymentMethod,
        purchase_date: resolvedPurchaseDate,
        currency: resolvedCurrency,
        status: src.status ?? fb?.status ?? null,
        net_total: netTotal,
        vat_amount: vatAmount,
        gross_total: grossTotal,
        fiscal_hash: src.fiscal_hash ?? fb?.fiscal_hash ?? null,
        pos_serial: src.pos_serial ?? fb?.pos_serial ?? null,
        shop_id: src.shop_id ?? fb?.shop_id ?? shop?.id ?? null,
        shop_name: resolvedShopName,
        idempotent_replay: isReplay,
        items_unloaded: itemsUnloaded,
        receipt_items: receiptItems,
    };
}

/**
 * Resolve the authoritative post-issue receipt.
 * Zero extra network requests when the server response already includes `items`.
 * Falls back to a single read-only DB lookup if an older server omitted `items`.
 */
export async function resolveAuthoritativeIssuedReceipt(client, issued, context = {}) {
    if (hasUsableItems(issued?.items) || hasUsableItems(issued?.receipt_items)) {
        return buildAuthoritativeIssuedReceipt(issued, context);
    }
    const fallbackReceipt = issued?.id
        ? await fetchAuthoritativeReceiptById(client, issued.id)
        : null;
    return buildAuthoritativeIssuedReceipt(issued, { ...context, fallbackReceipt });
}

/**
 * Prepare a receipt for PDF download:
 * - If `receipt_items` are already present: returns immediately (0 extra DB calls).
 * - Otherwise attempts a single read-only DB hydration by `receipt.id`.
 * - If items are still unavailable AND `receipt.items_unloaded === true` (newly issued
 *   receipt whose items failed to load): blocks PDF generation so we never render a
 *   misleading fallback row with shop name + grand total.
 * - If `receipt.items_unloaded !== true` (genuine historical/legacy document without
 *   line items): preserves existing legacy PDF behavior.
 */
export async function prepareReceiptForPdfDownload(client, receipt, shop = null) {
    if (!receipt || typeof receipt !== 'object') {
        return { ok: false, reason: 'missing_receipt', receipt: null };
    }
    if (hasUsableItems(receipt.receipt_items)) {
        return { ok: true, receipt };
    }

    if (receipt.id && client) {
        const hydrated = await fetchAuthoritativeReceiptById(client, receipt.id);
        if (hydrated && hasUsableItems(hydrated.receipt_items)) {
            const merged = buildAuthoritativeIssuedReceipt(receipt, { shop, fallbackReceipt: hydrated });
            receipt.receipt_items = merged.receipt_items;
            receipt.items_unloaded = false;
            return { ok: true, receipt: merged };
        }
    }

    if (receipt.items_unloaded === true) {
        return { ok: false, reason: 'items_unloaded', receipt };
    }

    return { ok: true, receipt };
}

/**
 * Determine whether an issue-receipt error requires verifying live access via
 * `get_my_business_context` (4.2.84 / 4.2.85):
 * - 404 / `shop_not_found` (may happen when a staff member was suspended/removed,
 *   but must NEVER be treated as proof of revocation without checking context)
 * - 403 / `staff_access_revoked` or `location_access_revoked`
 * - 400 / `location_archived`
 */
export function shouldVerifyAccessOnIssueError(status, code) {
    const codeStr = String(code || '').trim().toLowerCase();
    if (
        codeStr === 'shop_not_found'
        || codeStr === 'staff_access_revoked'
        || codeStr === 'location_access_revoked'
        || codeStr === 'location_archived'
    ) {
        return true;
    }
    return status === 404;
}

/**
 * Verify live shop and location access via `get_my_business_context` RPC.
 * Never treats a failed RPC check as proof of revoked access.
 *
 * Returns one of:
 * - `{ ok: false, status: 'check_failed', error }`
 * - `{ ok: true, status: 'access_revoked', membership: null, memberships, pendingInvites, activeLocations: [], hasLocationAccess: false }`
 * - `{ ok: true, status: 'location_revoked', membership, memberships, pendingInvites, activeLocations, hasLocationAccess: false }`
 * - `{ ok: true, status: 'active', membership, memberships, pendingInvites, activeLocations, hasLocationAccess: true }`
 */
export async function verifyShopAccessFromContext(client, expectedShopId, expectedLocationId = null) {
    if (!client || typeof client.rpc !== 'function') {
        return { ok: false, status: 'check_failed', error: new Error('missing_rpc_client') };
    }
    try {
        const res = await client.rpc('get_my_business_context');
        if (!res || res.error || !res.data || !Array.isArray(res.data.memberships)) {
            return { ok: false, status: 'check_failed', error: res?.error || new Error('invalid_business_context') };
        }
        const memberships = res.data.memberships;
        const pendingInvites = Array.isArray(res.data.pending_invites) ? res.data.pending_invites : [];
        const membership = expectedShopId
            ? (memberships.find((m) => String(m?.shop?.id || '') === String(expectedShopId)) || null)
            : (memberships[0] || null);

        if (!membership) {
            return {
                ok: true,
                status: 'access_revoked',
                membership: null,
                memberships,
                pendingInvites,
                activeLocations: [],
                hasLocationAccess: false,
            };
        }

        const rawLocations = Array.isArray(membership.locations) ? membership.locations : [];
        const activeLocations = rawLocations.filter((l) => l && !l.archived_at);
        const targetLoc = expectedLocationId ? String(expectedLocationId) : '';
        const hasLocationAccess = targetLoc
            ? activeLocations.some((l) => String(l.id) === targetLoc)
            : activeLocations.length > 0 || rawLocations.length === 0;

        if (!hasLocationAccess) {
            return {
                ok: true,
                status: 'location_revoked',
                membership,
                memberships,
                pendingInvites,
                activeLocations,
                hasLocationAccess: false,
            };
        }

        return {
            ok: true,
            status: 'active',
            membership,
            memberships,
            pendingInvites,
            activeLocations,
            hasLocationAccess: true,
        };
    } catch (error) {
        return { ok: false, status: 'check_failed', error };
    }
}

/**
 * Resolve the localized warning key and interpolation params for a revoked/archived
 * Quick POS location (4.2.84 / 4.2.86). Uses dedicated unnamed keys when the
 * location name is unknown so the UI never displays awkward placeholder text.
 */
export function resolveRevokedLocationWarning({ name = '', reason = 'revoked', hasAvailableLocations = true } = {}) {
    const cleanName = String(name || '').trim();
    const isArchived = reason === 'archived';
    if (!hasAvailableLocations) {
        return cleanName
            ? { key: 'qpos_loc_unavailable_none', params: { name: cleanName } }
            : { key: 'qpos_loc_unavailable_none_unnamed', params: null };
    }
    if (isArchived) {
        return cleanName
            ? { key: 'qpos_loc_archived_blocked', params: { name: cleanName } }
            : { key: 'qpos_loc_archived_blocked_unnamed', params: null };
    }
    return cleanName
        ? { key: 'qpos_loc_revoked_blocked', params: { name: cleanName } }
        : { key: 'qpos_loc_revoked_blocked_unnamed', params: null };
}
