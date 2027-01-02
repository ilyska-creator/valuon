import { lazyPanel } from './lazy-panel.js?v=202701020458';
import { requireAuth } from './dashboard-auth.js?v=202701020458';
import { loadOfflineSnapshot, removeOfflineSnapshot, saveOfflineSnapshot, showSnapshotStatus } from './offline-cache.js?v=202701020458';
import { buildBusinessReceiptSnapshot } from './business-receipt-snapshot.js?v=202701020458';
import {
    normalizeCartCurrency,
    resolveInitialCartCurrency,
    hasMonetaryValues,
    extractDraftCurrency,
    formatMoneyInCurrency,
} from './cart-currency-guard.js?v=202701020458';
let _receiptGenMod = null;
let _receiptGenPromise = null;
function loadReceiptGenerator() {
    if (_receiptGenMod) return Promise.resolve(_receiptGenMod);
    if (!_receiptGenPromise) {
        _receiptGenPromise = import('./receipt-generator.js?v=202701020458').then((mod) => {
            _receiptGenMod = mod;
            return mod;
        });
    }
    return _receiptGenPromise;
}
import { escapeHtml, logError, pluralRu, copyTextToClipboard } from './security.js?v=202701020458';
import { attachModalA11y } from './modal-a11y.js?v=202701020458';
import { populateTimezoneSelect } from './timezone-utils.js?v=202701020458';
import {
    normalizePhone,
    splitPhone,
    formatPhoneDisplay,
    phoneDigitsKey,
    getDefaultPhoneCountry,
    populateDialCodeSelect,
    wirePhoneInputPair,
    escapeIlikePattern,
    quotePostgrestLiteral,
    fetchCurrentUserPhone
} from './phone-utils.js?v=202701020458';
import { createSegmentedIndicator } from './segmented-indicator.js?v=202701020458';
import { parseLocalDate, WARRANTY_LIMITS } from './warranty-utils.js?v=202701020458';
import { POS_STORAGE_PREFIX, POS_EXPLICIT_NONE, buildPosStorageKey } from './pos-terminal-utils.js?v=202701020458';
import { round2, calculateReceiptLine, calculateReceiptTotals } from './receipt-money.js?v=202701020458';
import { prepareReceiptForPdfDownload, verifyShopAccessFromContext } from './receipt-issue-utils.js?v=202701020458';
import { haptic, morphCopyButton, openQrFullscreen, attachSheetSwipeToDismiss, animateInspectorDrum, attachHoldToConfirm, resetHoldToConfirm } from './ui-effects.js?v=202701020458';

function toSafeIsoDate(raw) {
    if (!raw) return '';
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    }
    const dt = parseLocalDate(raw);
    if (!dt || Number.isNaN(dt.getTime())) return '';
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const d = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

let currentClient = null;
let currentShop = null;

async function initBusinessPanel() {
    if (typeof window.showToast !== 'function') {
        window.showToast = (msg, type = 'error') => {
            let container = document.getElementById('toast-container');
            if (!container) {
                container = document.createElement('div');
                container.id = 'toast-container';
                container.className = 'toast-container';
                document.body.appendChild(container);
            }
            const toast = document.createElement('div');
            toast.className = `toast ${type}`;
            toast.innerHTML = escapeHtml(msg);
            container.appendChild(toast);
            setTimeout(() => toast.remove(), 4000);
        };
    }

    let currentReceiptsList = [];
    let renderedReceiptsQueryKey = null;
    let receiptsQueryFailed = false;
    let activeInspectorReceiptId = null;
    let inspectorDisplayedReceipt = null;
    let inspectorRenderKey = null;
    let savedBusinessReceiptPage = null;
    let receiptPageRefreshing = false;
    let businessSessionActive = true;

    function syncBodyModalLock() {
        const hasModal = Array.from(document.querySelectorAll('.modal-overlay')).some((el) => {
            if (el.classList.contains('is-hidden') || el.hasAttribute('hidden')) return false;
            const st = window.getComputedStyle(el);
            return st.display !== 'none' && st.visibility !== 'hidden' && parseFloat(st.opacity || '1') > 0;
        });
        const hasDrawer = Boolean(document.querySelector('.biz-inspector-drawer.is-open'));
        document.documentElement.classList.toggle('modal-open', hasModal || hasDrawer);
    }
    const RECEIPTS_PAGE_SIZE = 25;
    const RECEIPTS_SELECT_FULL = 'id, delivery_channel, receipt_number, sig_version, warranty_terms, short_code, status, lifecycle_status, status_changed_at, refunded_amount, refund_pass_verified, purchase_date, customer_email, customer_phone, customer_user_id, claim_token, claim_expires_at, claimed_at, gross_total, net_total, vat_amount, currency, fiscal_hash, shop_id, created_at, shop_name, address, payment_method, pos_terminal_id, pos_serial, location_id, location_name, location_phone, location_email, location_receipt_code, seller_snapshot, issued_by_user_id, issued_by_name, issued_by_role, receipt_items(id, item_name, item_kind, sku, serial_number, qty, unit_price, vat_rate, warranty_months, warranty_days, discount_rate, category, net_total, vat_amount, gross_total, sort_order, refunded_qty), receipt_events(id, event_type, amount_delta, pass_verified, actor_name, actor_role, created_at)';
    const RECEIPTS_SELECT_NOPHONE = 'id, receipt_number, status, lifecycle_status, status_changed_at, refunded_amount, purchase_date, customer_email, gross_total, net_total, vat_amount, currency, fiscal_hash, shop_id, created_at, shop_name, payment_method, pos_terminal_id, pos_serial, receipt_items(id, item_name, item_kind, serial_number, qty, unit_price, vat_rate, warranty_months, net_total, vat_amount, gross_total, sort_order, refunded_qty)';
    const RECEIPTS_SELECT_LEGACY = 'id, receipt_number, status, purchase_date, customer_email, gross_total, net_total, vat_amount, currency, fiscal_hash, shop_id, created_at, shop_name, payment_method, receipt_items(id, item_name, qty, unit_price, vat_rate, warranty_months, net_total, vat_amount, gross_total, sort_order)';

    async function hydrateShopReceiptInternalReasons(sbClient, shopId, rows, signal) {
        if (!sbClient || !shopId || !Array.isArray(rows) || rows.length === 0) return rows;
        const targetIds = rows
            .filter((r) => r && r.id && ((r.lifecycle_status && r.lifecycle_status !== 'active') || (Array.isArray(r.receipt_events) && r.receipt_events.length > 0)))
            .map((r) => r.id);
        if (targetIds.length === 0) return rows;
        try {
            let call = sbClient.rpc('get_shop_receipt_internal_reasons', {
                p_shop_id: shopId,
                p_receipt_ids: targetIds,
            });
            if (signal && typeof call.abortSignal === 'function') {
                call = call.abortSignal(signal);
            }
            const { data, error } = await call;
            if (signal?.aborted) return rows;
            if (error || !data || typeof data !== 'object') return rows;
            const receiptReasons = (data.receipt_reasons && typeof data.receipt_reasons === 'object') ? data.receipt_reasons : {};
            const eventReasons = (data.event_reasons && typeof data.event_reasons === 'object') ? data.event_reasons : {};
            for (const r of rows) {
                if (!r || !r.id) continue;
                const rr = receiptReasons[String(r.id)];
                if (typeof rr === 'string' && rr.trim()) {
                    r.status_reason = rr;
                }
                if (Array.isArray(r.receipt_events)) {
                    for (const ev of r.receipt_events) {
                        if (!ev || !ev.id) continue;
                        const er = eventReasons[String(ev.id)];
                        if (typeof er === 'string' && er.trim()) {
                            ev.reason = er;
                        }
                    }
                }
            }
        } catch (err) {
            if (!signal?.aborted) logError('biz:hydrateInternalReasons', err);
        }
        return rows;
    }
    let receiptsTotalMatched = 0;
    let receiptsAllCount = 0;
    let isLoadingMoreReceipts = false;
    let isExportingReceipts = false;
    let receiptsQuerySeq = 0;
    let listRequest;
    function startListRequest() {
        listRequest?.abort();
        listRequest = new AbortController();
        return listRequest.signal;
    }
    let serverAnalyticsByPeriod = {};
    const RECEIPTS_CACHE_TTL_MS = 30_000;
    const receiptsPageCache = new Map();

    let chartPeriod = 'week';
    let chartPeriodOffset = 0;
    const historicalAnalytics = new Map();

    function getAnalyticsRefDate(period, offset = chartPeriodOffset) {
        const now = new Date();
        if (!offset) return now;
        if (period === 'week') {
            const d = new Date(now);
            d.setDate(d.getDate() + offset * 7);
            return d;
        }
        if (period === 'month') {
            return new Date(now.getFullYear(), now.getMonth() + offset, 1);
        }
        return new Date(now.getFullYear() + offset, 0, 1);
    }

    function analyticsCacheKey(shopId, period, offset) {
        const ref = getAnalyticsRefDate(period, offset);
        return `${shopId || ''}:${activeLocationId || 'all'}:${period}:${ref.toDateString()}`;
    }

    function activeAnalytics(period) {
        return chartPeriodOffset === 0 ? serverAnalyticsByPeriod[period]
            : historicalAnalytics.get(analyticsCacheKey(currentShop?.id, period, chartPeriodOffset));
    }

    function getActiveAnalyticsReceipts() {
        return chartPeriodOffset === 0 ? currentReceiptsList || [] : [];
    }

    let receiptFilter = 'all';
    let receiptSearchQuery = '';
    let receiptDatePreset = 'all';
    let receiptDateFrom = '';
    let receiptDateTo = '';
    let receiptPaymentFilter = '';
    let receiptPosFilter = '';
    let receiptIssuedByFilter = '';
    let shopStaffOptions = [];
    const expandedReceiptIds = new Set();

    function getActiveAdvancedFilterCount() {
        let n = 0;
        if (receiptDateFrom || receiptDateTo) n += 1;
        if (receiptPaymentFilter) n += 1;
        if (receiptPosFilter) n += 1;
        if (receiptIssuedByFilter) n += 1;
        return n;
    }

    function hasAnyReceiptFilter() {
        return receiptFilter !== 'all'
            || receiptSearchQuery.trim().length > 0
            || getActiveAdvancedFilterCount() > 0;
    }

    function formatPaymentMethodLabel(method, tObj, langOverride) {
        const key = String(method || '').trim().toLowerCase();
        const curLang = langOverride || (window.getValuonLang ? window.getValuonLang() : 'en');
        const t = tObj || (window.businessTranslations?.[curLang] || window.businessTranslations?.en || {});
        if (key === 'cash') return t.payment_cash || (curLang !== 'ru' ? 'Cash' : 'Наличные');
        if (key === 'card') return t.payment_card || (curLang !== 'ru' ? 'Card' : 'Карта');
        if (key === 'bank_transfer' || key === 'transfer') return t.payment_bank_transfer || (curLang !== 'ru' ? 'Bank transfer' : 'Банковский перевод');
        if (key === 'online') return t.payment_online || (curLang !== 'ru' ? 'Online' : 'Онлайн');
        if (key === 'other') return t.payment_other || (curLang !== 'ru' ? 'Other' : 'Другое');
        return method || '—';
    }

    function getPaymentMethodIcon(method) {
        const key = String(method || '').trim().toLowerCase();
        if (key === 'cash') return 'fa-money-bill-wave';
        if (key === 'bank_transfer' || key === 'transfer') return 'fa-building-columns';
        if (key === 'online') return 'fa-globe';
        return 'fa-credit-card';
    }

    function getLifecycleStatus(r) {
        return r?.lifecycle_status || 'active';
    }

    function isReceiptClosed(r) {
        const lc = getLifecycleStatus(r);
        return lc === 'voided' || lc === 'refunded';
    }

    function getNetReceiptRevenue(r) {
        if (isReceiptClosed(r)) return 0;
        const gross = parseFloat(r?.gross_total) || 0;
        if (getLifecycleStatus(r) === 'partially_refunded') {
            const ref = parseFloat(r?.refunded_amount) || 0;
            return Math.max(0, Math.round((gross - ref) * 100) / 100);
        }
        return gross;
    }

    function getVoidRemainingHours(r) {
        if (getLifecycleStatus(r) !== 'active' || !r?.created_at) return 0;
        const elapsedMs = Date.now() - new Date(r.created_at).getTime();
        const limitMs = 24 * 60 * 60 * 1000;
        if (elapsedMs > limitMs) return 0;
        return Math.max(1, Math.ceil((limitMs - elapsedMs) / (60 * 60 * 1000)));
    }

    function calcLineRefundAmount(item, deltaQty) {
        const qty = Math.max(1, parseInt(item.qty, 10) || 1);
        const already = Math.max(0, parseInt(item.refunded_qty, 10) || 0);
        const gross = parseFloat(item.gross_total) || 0;
        const safeDelta = Math.max(0, Math.min(qty - already, parseInt(deltaQty, 10) || 0));
        if (safeDelta <= 0) return 0;
        // Postgres rounds the cumulative refund in cents before subtracting
        // earlier refunds. Do the same without fractional floating-point ties.
        const grossCents = BigInt(Math.max(0, Math.round(gross * 100)));
        const units = BigInt(qty);
        const cumulative = count => (2n * grossCents * BigInt(count) + units) / (2n * units);
        return Number(cumulative(already + safeDelta) - cumulative(already)) / 100;
    }

    let lockedReceiptsMinHeight = 0;

    function lockReceiptsContainerHeight() {
        const container = document.querySelector('.receipts-list-container');
        if (!container) return;
        const currentH = container.getBoundingClientRect().height;
        if (currentH > lockedReceiptsMinHeight) {
            lockedReceiptsMinHeight = Math.round(currentH);
        }
        if (lockedReceiptsMinHeight > 0) {
            container.style.minHeight = `${lockedReceiptsMinHeight}px`;
        }
    }

    function releaseReceiptsContainerHeight() {
        const container = document.querySelector('.receipts-list-container');
        lockedReceiptsMinHeight = 0;
        if (container) {
            container.style.minHeight = '';
        }
    }

    function highlightMatch(rawText, query) {
        const text = rawText == null ? '' : String(rawText);
        const q = (query || '').trim();
        if (!q) return escapeHtml(text);
        const escapedPattern = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (!escapedPattern) return escapeHtml(text);
        try {
            const regex = new RegExp(`(${escapedPattern})`, 'ig');
            const parts = text.split(regex);
            if (parts.length <= 1) return escapeHtml(text);
            return parts.map((part, idx) =>
                idx % 2 === 1 ? `<mark class="search-hit">${escapeHtml(part)}</mark>` : escapeHtml(part)
            ).join('');
        } catch (_) {
            return escapeHtml(text);
        }
    }

    function highlightPhoneMatch(rawPhone, query) {
        const text = rawPhone == null ? '' : String(rawPhone);
        const q = (query || '').trim();
        if (!q) return escapeHtml(text);
        if (text.toLowerCase().includes(q.toLowerCase())) {
            return highlightMatch(text, q);
        }
        const qDigits = q.replace(/\D/g, '');
        if (qDigits.length < 2) return escapeHtml(text);
        const digitIndices = [];
        let digitsOnly = '';
        for (let i = 0; i < text.length; i++) {
            const ch = text[i];
            if (ch >= '0' && ch <= '9') {
                digitIndices.push(i);
                digitsOnly += ch;
            }
        }
        const matchPos = digitsOnly.indexOf(qDigits);
        if (matchPos === -1) return escapeHtml(text);
        let startIdx = digitIndices[matchPos];
        const endIdx = digitIndices[matchPos + qDigits.length - 1] + 1;
        if (q.startsWith('+') && startIdx > 0 && text[startIdx - 1] === '+') {
            startIdx -= 1;
        }
        return (
            escapeHtml(text.slice(0, startIdx)) +
            `<mark class="search-hit">${escapeHtml(text.slice(startIdx, endIdx))}</mark>` +
            escapeHtml(text.slice(endIdx))
        );
    }

    function isRenderedReceiptsQueryCurrent() {
        return !receiptPageRefreshing
            && !receiptsQueryFailed
            && renderedReceiptsQueryKey === getReceiptsCacheKey(currentShop?.id);
    }

    function updateExportMenuState(filteredCount, totalCount, t) {
        const currentLang = (window.getValuonLang ? window.getValuonLang() : (window.businessCurrentLang || 'en'));
        const bt = window.businessTranslations || {};
        const dict = t || bt[currentLang] || bt.en || {};
        const matched = typeof filteredCount === 'number' ? filteredCount : receiptsTotalMatched;
        const all = typeof totalCount === 'number' ? totalCount : Math.max(receiptsAllCount, matched);
        const exportBtn = document.getElementById('export-receipts-btn');
        const exportMenuEl = document.getElementById('export-receipts-menu');
        const xlsxBtn = document.getElementById('export-receipts-xlsx-btn');
        const csvBtn = document.getElementById('export-receipts-csv-btn');
        const scopeEl = document.getElementById('export-menu-scope');
        const isCurrent = isRenderedReceiptsQueryCurrent();
        const canExport = isManagerOrOwner();
        const hasReceipts = canExport && !savedBusinessReceiptPage && isCurrent && matched > 0;
        if (exportBtn) exportBtn.disabled = !hasReceipts || isExportingReceipts;
        if (xlsxBtn) xlsxBtn.disabled = !hasReceipts || isExportingReceipts;
        if (csvBtn) csvBtn.disabled = !hasReceipts || isExportingReceipts;
        if (!hasReceipts && exportMenuEl?.classList.contains('is-open')) {
            exportMenuEl.classList.remove('is-open');
            exportMenuEl.setAttribute('aria-hidden', 'true');
            exportBtn?.setAttribute('aria-expanded', 'false');
        }
        if (scopeEl) {
            if (!isCurrent && (receiptsQueryFailed || renderedReceiptsQueryKey !== getReceiptsCacheKey(currentShop?.id))) {
                scopeEl.textContent = dict.export_scope_stale || (currentLang !== 'ru' ? 'Results not updated' : 'Результаты не обновлены');
            } else {
                const isFiltered = hasAnyReceiptFilter();
                const tpl = isFiltered
                    ? (dict.export_scope_filtered || 'По фильтру: {n} из {total}')
                    : (dict.export_scope_all || 'Все чеки: {n}');
                scopeEl.textContent = tpl
                    .replace('{n}', String(matched))
                    .replace('{total}', String(all));
            }
        }
    }

    function renderReceiptCards(gridEl, receiptsList, options = {}) {
        const currentLang = (window.getValuonLang ? window.getValuonLang() : (window.businessCurrentLang || 'en'));
        const bt = window.businessTranslations || {};
        const t = bt[currentLang] || bt.en || {};
        const warrantySuffix = t.warranty_suffix || 'мес.';
        const warrantyDaysSuffix = t.warranty_days_suffix || (currentLang !== 'ru' ? 'd.' : 'дн.');
        const payMethodMap = {
            card: formatPaymentMethodLabel('card', t, currentLang),
            cash: formatPaymentMethodLabel('cash', t, currentLang),
            bank_transfer: formatPaymentMethodLabel('bank_transfer', t, currentLang),
            transfer: formatPaymentMethodLabel('transfer', t, currentLang),
            online: formatPaymentMethodLabel('online', t, currentLang),
            other: formatPaymentMethodLabel('other', t, currentLang),
        };

        const filtered = receiptsList || [];
        const matchedTotal = Math.max(receiptsTotalMatched, filtered.length);
        const shopTotal = Math.max(receiptsAllCount, matchedTotal);
        const searchQueryTrimmed = receiptSearchQuery.trim();
        const hasSearch = searchQueryTrimmed.length > 0;
        const hasAdvFilters = getActiveAdvancedFilterCount() > 0;

        updateExportMenuState(matchedTotal, shopTotal, t);

        const searchMetaEl = document.getElementById('receipt-search-meta');
        const searchCounterEl = document.getElementById('receipt-search-counter');
        if (searchMetaEl && searchCounterEl) {
            if ((hasSearch || hasAdvFilters) && shopTotal > 0) {
                const countTpl = t.search_results_count || (currentLang !== 'ru' ? 'Found: {found} of {total}' : 'Найдено: {found} из {total}');
                searchCounterEl.textContent = countTpl
                    .replace('{found}', String(matchedTotal))
                    .replace('{total}', String(shopTotal));
                searchMetaEl.style.display = 'flex';
            } else {
                searchMetaEl.style.display = 'none';
            }
        }

        const filteredEmptyMsg = document.getElementById('no-filtered-receipts-msg');
        if (filteredEmptyMsg) {
            const showEmpty = !!(shopTotal > 0 && filtered.length === 0);
            filteredEmptyMsg.style.display = showEmpty ? 'block' : 'none';
            if (showEmpty) {
                const iconEl = document.getElementById('no-filtered-receipts-icon');
                const titleEl = document.getElementById('no-filtered-receipts-title');
                const descEl = document.getElementById('no-filtered-receipts-desc');
                const resetBtn = document.getElementById('reset-receipt-filters-btn');
                if (iconEl) {
                    iconEl.innerHTML = hasSearch
                        ? '<i class="fa-solid fa-magnifying-glass"></i>'
                        : '<i class="fa-solid fa-filter"></i>';
                }
                if (titleEl) {
                    titleEl.setAttribute('data-i18n', hasSearch ? 'no_search_receipts_title' : 'no_filtered_receipts_title');
                    titleEl.textContent = hasSearch
                        ? (t.no_search_receipts_title || 'Ничего не найдено')
                        : (t.no_filtered_receipts_title || 'Нет чеков в этой категории');
                }
                if (descEl) {
                    descEl.setAttribute('data-i18n', hasSearch ? 'no_search_receipts_desc' : 'no_filtered_receipts_desc');
                    descEl.textContent = hasSearch
                        ? (t.no_search_receipts_desc || 'Попробуйте изменить поисковый запрос или выбрать другой фильтр.')
                        : (t.no_filtered_receipts_desc || 'Попробуйте выбрать другой фильтр.');
                }
                if (resetBtn) {
                    resetBtn.style.display = hasAnyReceiptFilter() ? 'inline-flex' : 'none';
                }
            }
        }

        if (filtered.length === 0) {
            gridEl.grid.innerHTML = '';
            gridEl.grid.style.display = 'none';
            return;
        }

        gridEl.grid.style.display = '';
        const locale = (window.getValuonLocale ? window.getValuonLocale(currentLang) : (currentLang === 'ru' ? 'ru-RU' : 'en-US'));
        const lcKeyMap = {
            voided: 'lifecycle_voided',
            refunded: 'lifecycle_refunded',
            partially_refunded: 'lifecycle_partially_refunded',
        };

        const headHtml = `
            <div class="receipt-ledger-head" aria-hidden="true">
                <div class="ledger-head-cell" data-i18n="ledger_col_receipt">${escapeHtml(t.ledger_col_receipt || 'Чек и клиент')}</div>
                <div class="ledger-head-cell" data-i18n="ledger_col_meta">${escapeHtml(t.ledger_col_meta || 'Дата и касса')}</div>
                <div class="ledger-head-cell" data-i18n="ledger_col_status">${escapeHtml(t.ledger_col_status || 'Статус')}</div>
                <div class="ledger-head-cell is-right" data-i18n="ledger_col_amount">${escapeHtml(t.ledger_col_amount || 'Сумма')}</div>
                <div class="ledger-head-cell is-right" data-i18n="ledger_col_actions">${escapeHtml(t.ledger_col_actions || 'Действия')}</div>
            </div>`;

        const animateRows = Boolean(options.animateRows);
        const appendBody = options.appendRows && gridEl.grid.querySelector('.receipt-ledger-body');

        const rowsHtml = (appendBody ? options.appendRows : filtered).map((r, rowIdx) => {
            const lc = getLifecycleStatus(r);
            const closed = lc === 'voided' || lc === 'refunded';
            const isPartial = lc === 'partially_refunded';
            const isVerified = r.status === 'verified';
            const isExpanded = expandedReceiptIds.has(String(r.id));
            const purchaseDateObj = r.purchase_date ? parseLocalDate(r.purchase_date) : null;
            const dateStr = purchaseDateObj ? purchaseDateObj.toLocaleDateString(locale) : '—';
            const dateTimeSource = r.created_at ? new Date(r.created_at) : purchaseDateObj;
            const dateTimeStr = dateTimeSource
                ? dateTimeSource.toLocaleString(locale, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
                : dateStr;

            const lineItems = Array.isArray(r.receipt_items) ? r.receipt_items : [];
            const receiptNum = r.receipt_number ? `#RCP-${r.receipt_number}` : `#${String(r.id).slice(0, 8).toUpperCase()}`;
            const itemsCount = lineItems.length;
            const payMethodVal = r.payment_method ? r.payment_method.toLowerCase() : '';
            const payMethod = payMethodMap[payMethodVal] || r.payment_method || '—';
            const currency = r.currency || currentShop?.currency || 'EUR';
            const grossVal = parseFloat(r.gross_total) || 0;
            const vatVal = parseFloat(r.vat_amount) || 0;
            const netSubtotalVal = r.net_total != null && Number.isFinite(parseFloat(r.net_total))
                ? parseFloat(r.net_total)
                : Math.max(0, Math.round((grossVal - vatVal) * 100) / 100);
            const refundedVal = parseFloat(r.refunded_amount) || 0;
            const netRevenueVal = getNetReceiptRevenue(r);

            // Compact status cell
            const isWalkInPending = !isVerified && (savedBusinessReceiptPage
                ? r.savedWalkInPending
                : !r.customer_user_id && !r.customer_email && !r.customer_phone && Boolean(r.claim_token));
            const bindingShortKey = isVerified ? 'status_verified_short' : (isWalkInPending ? 'status_walkin_short' : 'status_pending_short');
            const bindingShortText = t[bindingShortKey] || (isVerified ? 'Привязан' : (isWalkInPending ? 'QR, ожидает' : 'Ожидает'));
            const bindingFullKey = isVerified ? 'status_verified' : (isWalkInPending ? 'status_walkin_pending' : 'status_pending');
            const bindingFullText = t[bindingFullKey] || bindingShortText;

            let statusHtml = '';
            if (lc === 'active') {
                statusHtml = isVerified
                    ? `<span class="ledger-status-sub">${escapeHtml(bindingShortText)}</span>`
                    : `<span class="ledger-status-badge is-pending">${escapeHtml(bindingShortText)}</span>`;
            } else if (isPartial) {
                statusHtml = `
                    <span class="ledger-status-badge is-partial">${escapeHtml(t.lifecycle_partially_refunded_short || t.lifecycle_partially_refunded || 'Част. возврат')}</span>
                    <span class="ledger-status-sub">${escapeHtml(bindingShortText)}</span>`;
            } else if (lc === 'refunded') {
                statusHtml = `<span class="ledger-status-badge is-refunded">${escapeHtml(t.lifecycle_refunded || 'Возврат')}</span>`;
            } else {
                statusHtml = `<span class="ledger-status-badge is-voided">${escapeHtml(t.lifecycle_voided || 'Аннулирован')}</span>`;
            }

            // Meta cell (date + payment · register · location · staff)
            const subMetaParts = [escapeHtml(payMethod)];
            if (r.pos_serial) subMetaParts.push(highlightMatch(r.pos_serial, searchQueryTrimmed));
            if (r.location_name && (currentLocations.length > 1 || String(r.location_name).trim().toLowerCase() !== String(r.shop_name || '').trim().toLowerCase())) {
                subMetaParts.push(escapeHtml(r.location_name));
            }
            if (r.issued_by_name) {
                subMetaParts.push(escapeHtml(r.issued_by_name));
            }
            const subMetaHtml = subMetaParts.join(' <span class="ledger-dot" aria-hidden="true">·</span> ');

            // Amount cell
            const amountHtml = closed
                ? `<span class="ledger-amount-main is-struck">${escapeHtml(window.formatCurrency(grossVal, currency, currentLang))}</span>`
                : isPartial
                    ? `<span class="ledger-amount-main">${escapeHtml(window.formatCurrency(netRevenueVal, currency, currentLang))}</span>
                       <span class="ledger-amount-delta">−${escapeHtml(window.formatCurrency(refundedVal, currency, currentLang))}</span>`
                    : `<span class="ledger-amount-main">${escapeHtml(window.formatCurrency(grossVal, currency, currentLang))}</span>`;

            // Actions cell
            const manageBtnHtml = !savedBusinessReceiptPage && !closed ? `
                <button type="button" class="ledger-btn ledger-btn-refund btn-manage-lifecycle" data-id="${escapeHtml(r.id)}" data-i18n-title="lifecycle_manage_tooltip" title="${escapeHtml(t.lifecycle_manage_tooltip || 'Возврат / Аннулирование')}">
                    <i class="fa-solid fa-rotate-left" aria-hidden="true"></i>
                    <span data-i18n="lifecycle_manage_btn">${escapeHtml(t.lifecycle_manage_btn || 'Возврат')}</span>
                </button>` : '';

            const shareBtnTitle = isWalkInPending
                ? (t.walkin_show_qr_title || 'Показать QR покупателю')
                : (t.share_receipt_title || 'Поделиться ссылкой на чек');
            const shareBtnIcon = isWalkInPending ? 'fa-qrcode' : 'fa-share-nodes';
            const shareBtnHtml = r.fiscal_hash ? `
                <button type="button" class="ledger-btn ledger-btn-share btn-share-receipt" data-id="${escapeHtml(r.id)}" title="${escapeHtml(shareBtnTitle)}" aria-label="${escapeHtml(shareBtnTitle)}">
                    <i class="fa-solid ${shareBtnIcon}" aria-hidden="true"></i>
                </button>` : '';

            const downloadBtnHtml = savedBusinessReceiptPage ? '' : `
                <button type="button" class="ledger-btn ledger-btn-download btn-download-receipt" data-id="${escapeHtml(r.id)}" data-i18n-title="download_receipt_title" title="${escapeHtml(t.download_receipt_title || 'Скачать чек')}">
                    <i class="fa-solid fa-download" aria-hidden="true"></i>
                    <span data-i18n="download_btn">${escapeHtml(t.download_btn || 'Скачать')}</span>
                </button>`;

            // Expanded drawer — structured metadata grid
            const metaFields = [
                {
                    icon: isVerified ? 'fa-user-check' : 'fa-clock',
                    label: t.ledger_details_binding || 'Привязка',
                    value: bindingFullText,
                },
                {
                    icon: getPaymentMethodIcon(payMethodVal),
                    label: t.ledger_details_payment || 'Оплата',
                    value: payMethod,
                },
                {
                    icon: 'fa-calendar-day',
                    label: t.ledger_details_date || 'Дата и время',
                    value: dateTimeStr,
                    tabular: true,
                },
            ];
            if (r.pos_serial) {
                metaFields.push({
                    icon: 'fa-cash-register',
                    label: t.ledger_details_register || 'Касса',
                    value: r.pos_serial,
                    tabular: true,
                });
            }

            const drawerMetaGridHtml = `
                <div class="ledger-meta-grid">
                    ${metaFields.map(f => `
                        <div class="ledger-meta-cell">
                            <span class="ledger-meta-label"><i class="fa-solid ${f.icon}" aria-hidden="true"></i> ${escapeHtml(f.label)}</span>
                            <span class="ledger-meta-value${f.tabular ? ' is-tabular' : ''}">${escapeHtml(f.value)}</span>
                        </div>`).join('')}
                </div>`;

            // Expanded drawer — quick actions (Copy receipt #, Verify QR)
            const verifyHref = r.fiscal_hash
                ? `verify.html?from=business.html#sig=${encodeURIComponent(r.fiscal_hash)}`
                : 'verify.html?from=business.html';

            const drawerQuickActionsHtml = `
                <div class="ledger-quick-actions">
                    <button type="button" class="ledger-quick-btn btn-copy-receipt-num" data-receipt-num="${escapeHtml(receiptNum)}">
                        <i class="fa-regular fa-copy" aria-hidden="true"></i>
                        <span>${escapeHtml(t.ledger_action_copy || 'Копировать №')}</span>
                    </button>
                    ${savedBusinessReceiptPage ? '' : `<a href="${verifyHref}" class="ledger-quick-btn btn-verify-receipt">
                        <i class="fa-solid fa-qrcode" aria-hidden="true"></i>
                        <span>${escapeHtml(t.ledger_action_verify || 'Проверить QR')}</span>
                    </a>`}
                </div>`;

            // Expanded drawer — structured tabular items list
            const eachWord = t.ledger_unit_price_each || 'за шт.';
            const noWarrantyLabel = t.ledger_no_warranty || 'Без гарантии';

            const drawerItemsHtml = itemsCount > 0 ? `
                <div class="ledger-drawer-section">
                    <div class="ledger-items-table${closed ? ' is-struck' : ''}">
                        <div class="ledger-items-head" aria-hidden="true">
                            <span>${escapeHtml(t.ledger_col_item_name || 'Позиция')}</span>
                            <span class="is-right">${escapeHtml(t.ledger_col_item_qty || 'Кол-во')}</span>
                            <span class="is-right">${escapeHtml(t.ledger_col_item_warranty || 'Гарантия')}</span>
                            <span class="is-right">${escapeHtml(t.ledger_col_item_total || 'Сумма')}</span>
                        </div>
                        <ul class="ledger-items-list${closed ? ' is-struck' : ''}">
                            ${lineItems.map(it => {
                const qty = Math.max(1, parseInt(it.qty, 10) || 1);
                const refQty = Math.max(0, parseInt(it.refunded_qty, 10) || 0);
                const fullRef = !closed && refQty >= qty;
                const partRef = !closed && refQty > 0 && refQty < qty;
                const refPill = fullRef
                    ? `<span class="item-refund-pill">${escapeHtml(t.lifecycle_item_returned_badge || 'Возвращено')}</span>`
                    : partRef
                        ? `<span class="item-refund-pill partial">${escapeHtml((t.lifecycle_item_returned_short || '−{n} возвр.').replace('{n}', String(refQty)))}</span>`
                        : '';
                const wDays = Math.trunc(Number(it.warranty_days) || 0);
                const wMonths = Math.trunc(Number(it.warranty_months) || 0);
                const hasWarranty = (wDays > 0 || wMonths > 0) && !fullRef && !closed;
                const warrantyLabel = wDays > 0 ? `${wDays} ${warrantyDaysSuffix}` : `${wMonths} ${warrantySuffix}`;
                const warrantyHtml = hasWarranty
                    ? `<span class="ledger-item-warranty">${escapeHtml(warrantyLabel)}</span>`
                    : `<span class="ledger-item-warranty is-none">${escapeHtml(noWarrantyLabel)}</span>`;
                const lineGross = it.gross_total != null ? parseFloat(it.gross_total) : NaN;
                const unitPriceVal = it.unit_price != null && Number.isFinite(parseFloat(it.unit_price))
                    ? parseFloat(it.unit_price)
                    : (Number.isFinite(lineGross) ? lineGross / qty : NaN);
                const unitSubParts = [];
                if (qty > 1 && Number.isFinite(unitPriceVal)) {
                    unitSubParts.push(`${escapeHtml(window.formatCurrency(unitPriceVal, currency, currentLang))} ${escapeHtml(eachWord)}`);
                }
                const discVal = it.discount_rate != null ? parseFloat(it.discount_rate) : 0;
                if (Number.isFinite(discVal) && discVal > 0) {
                    unitSubParts.push(`−${escapeHtml(String(discVal))}%`);
                }
                const vatVal = it.vat_rate != null ? parseFloat(it.vat_rate) : NaN;
                if (Number.isFinite(vatVal) && vatVal > 0) {
                    const vatPrefix = window.t('csv_col_vat');
                    unitSubParts.push(`${vatPrefix} ${escapeHtml(String(vatVal))}%`);
                }
                if (it.serial_number && String(it.serial_number).trim()) {
                    unitSubParts.unshift(`<span class="ledger-item-serial">S/N: ${highlightMatch(String(it.serial_number).trim(), searchQueryTrimmed)}</span>`);
                }
                const unitSubHtml = unitSubParts.length
                    ? `<span class="ledger-item-unit">${unitSubParts.join(', ')}</span>`
                    : '';
                const linePriceHtml = Number.isFinite(lineGross)
                    ? `<span class="ledger-item-price">${escapeHtml(window.formatCurrency(lineGross, currency, currentLang))}</span>`
                    : `<span class="ledger-item-price">—</span>`;
                const svcBadgeHtml = it.item_kind === 'service'
                    ? `<span class="service-kind-badge">${escapeHtml(t.kind_service || (currentLang !== 'ru' ? 'Service' : 'Услуга'))}</span>`
                    : '';
                return `
                                <li class="ledger-item-row${fullRef ? ' item-row-refunded' : ''}">
                                    <div class="ledger-item-col-name">
                                        <div class="ledger-item-title-line">
                                            <span class="item-name">${highlightMatch(it.item_name, searchQueryTrimmed)}</span>
                                            ${svcBadgeHtml}
                                            ${refPill}
                                        </div>
                                        ${unitSubHtml}
                                    </div>
                                    <div class="ledger-item-col-qty">×${qty}</div>
                                    <div class="ledger-item-col-warranty">${warrantyHtml}</div>
                                    <div class="ledger-item-col-price">${linePriceHtml}</div>
                                </li>`;
            }).join('')}
                        </ul>
                    </div>
                </div>` : '';

            // Expanded drawer — lifecycle callout banner
            let lifecycleMetaHtml = '';
            if (lc !== 'active' && (r.status_reason || r.status_changed_at || refundedVal > 0)) {
                const changedStr = r.status_changed_at ? new Date(r.status_changed_at).toLocaleDateString(locale) : '';
                const reasonText = r.status_reason ? escapeHtml(r.status_reason) : '';
                const refSumText = (lc === 'partially_refunded' || lc === 'refunded') && refundedVal > 0
                    ? ` (−${escapeHtml(window.formatCurrency(refundedVal, currency, currentLang))})`
                    : '';
                lifecycleMetaHtml = `
                    <div class="receipt-lifecycle-meta is-${escapeHtml(lc)}">
                        <span><strong>${escapeHtml(t[lcKeyMap[lc]] || '')}</strong>${changedStr ? ` — ${escapeHtml(changedStr)}` : ''}${refSumText}</span>
                        ${reasonText ? `<span>${escapeHtml(t.lifecycle_reason_prefix || 'Причина:')} ${reasonText}</span>` : ''}
                    </div>`;
            }

            // Expanded drawer — financial summary (Net / VAT / Refunded / Total)
            const uniqueVatRates = [...new Set(
                lineItems
                    .map(it => (it.vat_rate != null && it.vat_rate !== '' ? Number(it.vat_rate) : null))
                    .filter(v => Number.isFinite(v))
            )];
            const vatRateSuffix = uniqueVatRates.length === 1 && uniqueVatRates[0] > 0 ? ` (${uniqueVatRates[0]}%)` : '';
            const summaryRefundRowHtml = refundedVal > 0
                ? `<div class="ledger-summary-row is-refund">
                       <span>${escapeHtml(t.ledger_summary_refunded || 'Возвращено')}</span>
                       <span>−${escapeHtml(window.formatCurrency(refundedVal, currency, currentLang))}</span>
                   </div>`
                : '';

            const drawerSummaryHtml = `
                <div class="ledger-summary-box">
                    <div class="ledger-summary-row">
                        <span>${escapeHtml(t.ledger_summary_net || 'Нетто')}</span>
                        <span>${escapeHtml(window.formatCurrency(netSubtotalVal, currency, currentLang))}</span>
                    </div>
                    <div class="ledger-summary-row">
                        <span>${escapeHtml(t.ledger_summary_vat || 'НДС')}${escapeHtml(vatRateSuffix)}</span>
                        <span>${escapeHtml(window.formatCurrency(vatVal, currency, currentLang))}</span>
                    </div>
                    ${summaryRefundRowHtml}
                    <div class="ledger-summary-row is-total">
                        <span>${escapeHtml(t.ledger_summary_total || 'Итого к учёту')}</span>
                        <span class="${closed ? 'is-struck' : ''}">${escapeHtml(window.formatCurrency(closed ? grossVal : netRevenueVal, currency, currentLang))}</span>
                    </div>
                </div>`;

            const animDelayStyle = animateRows && rowIdx < 12 ? ` style="--row-delay:${rowIdx * 26}ms"` : '';

            const rawCustomerEmail = (r.customer_email || '').trim();
            const customerEmail = /@telegram\.valuon\.local$/i.test(rawCustomerEmail) ? '' : rawCustomerEmail;
            const customerPhoneDisplay = r.customer_phone ? formatPhoneDisplay(r.customer_phone) : '';
            const customerContactHtml = customerEmail
                ? `<span class="ledger-customer-email" title="${escapeHtml(customerEmail)}">${highlightMatch(customerEmail, searchQueryTrimmed)}</span>` +
                (customerPhoneDisplay ? `<span class="ledger-customer-phone" title="${escapeHtml(customerPhoneDisplay)}">${highlightPhoneMatch(customerPhoneDisplay, searchQueryTrimmed)}</span>` : '')
                : (customerPhoneDisplay
                    ? `<span class="ledger-customer-email" title="${escapeHtml(customerPhoneDisplay)}"><i class="fa-solid fa-phone" aria-hidden="true" style="font-size:0.75em;margin-right:4px;opacity:0.7;"></i>${highlightPhoneMatch(customerPhoneDisplay, searchQueryTrimmed)}</span>`
                    : `<span class="ledger-customer-email">${r.delivery_channel === 'buyer_pass' ? 'Valuon Pass' : '—'}</span>`);

            return `
            <div class="receipt-ledger-item status-${escapeHtml(r.status)} lifecycle-${escapeHtml(lc)}${isExpanded ? ' is-expanded' : ''}${animateRows ? ' is-row-enter' : ''}"${animDelayStyle}
                 data-receipt-id="${escapeHtml(r.id)}"
                 data-receipt-status="${escapeHtml(r.status)}"
                 data-lifecycle-status="${escapeHtml(lc)}"
                 data-receipt-date="${escapeHtml(r.purchase_date)}">
                <div class="receipt-ledger-summary">
                    <div class="ledger-col-receipt" role="button" tabindex="0" aria-expanded="${isExpanded ? 'true' : 'false'}" aria-label="${escapeHtml(receiptNum)} — ${escapeHtml(t.ledger_expand_label || 'Показать детали чека')}">
                        <span class="ledger-chevron" aria-hidden="true"><i class="fa-solid fa-chevron-right"></i></span>
                        <div class="ledger-receipt-text">
                            <span class="ledger-receipt-num" title="${escapeHtml(receiptNum)}">${highlightMatch(receiptNum, searchQueryTrimmed)}${r.location_receipt_code ? ` <span class="ledger-loc-code">${escapeHtml(r.location_receipt_code)}</span>` : ''}</span>
                            ${customerContactHtml}
                        </div>
                    </div>
                    <div class="ledger-col-meta">
                        <span class="ledger-date receipt-date">${escapeHtml(dateStr)}</span>
                        <span class="ledger-submeta">${subMetaHtml}</span>
                    </div>
                    <div class="ledger-col-status">${statusHtml}</div>
                    <div class="ledger-col-amount">${amountHtml}</div>
                    <div class="ledger-col-actions">
                        ${manageBtnHtml}
                        ${shareBtnHtml}
                        ${downloadBtnHtml}
                    </div>
                </div>
                <div class="ledger-drawer" aria-hidden="${isExpanded ? 'false' : 'true'}"${isExpanded ? '' : ' inert'}>
                    <div class="ledger-drawer-inner">
                        <div class="ledger-drawer-content">
                            <div class="ledger-drawer-top">
                                ${drawerMetaGridHtml}
                                ${drawerQuickActionsHtml}
                            </div>
                            ${drawerItemsHtml}
                            <div class="ledger-drawer-footer">
                                ${lifecycleMetaHtml ? `<div class="ledger-drawer-footer-left">${lifecycleMetaHtml}</div>` : ''}
                                ${drawerSummaryHtml}
                            </div>
                        </div>
                    </div>
                </div>
            </div>`;
        }).join('');

        if (appendBody) {
            appendBody.insertAdjacentHTML('beforeend', rowsHtml);
        } else if (options.reconcile && gridEl.grid.querySelector('.receipt-ledger-item[data-receipt-id]')) {
            reconcileBusinessReceiptRows(gridEl.grid, rowsHtml);
        } else {
            gridEl.grid.innerHTML = `${headHtml}<div class="receipt-ledger-body">${rowsHtml}</div>`;
        }
        if (typeof syncInspectorAfterRender === 'function') {
            syncInspectorAfterRender();
        }
    }

    const auth = await requireAuth();
    if (!auth) return;

    const { user, client } = auth;
    currentClient = client;

    let businessMemberships = [];
    let pendingInvites = [];
    let currentMembership = null;
    let currentRole = 'owner';
    let currentLocations = [];
    let archivedLocations = [];
    let activeLocationId = null;

    const BIZ_SHOP_STORAGE_KEY = `valuon-biz-shop:${user.id}`;
    const BIZ_LOC_STORAGE_PREFIX = 'valuon-biz-loc:';

    function isOwnerRole() { return currentRole === 'owner'; }
    function isManagerOrOwner() { return currentRole === 'owner' || currentRole === 'manager'; }
    function isCashierRole() { return currentRole === 'cashier'; }

    function getActiveLocation() {
        if (!activeLocationId || !currentLocations.length) return null;
        return currentLocations.find((l) => String(l.id) === String(activeLocationId)) || null;
    }

    function getIssuingLocationId() {
        const issueSelect = document.getElementById('receipt-location-select');
        if (issueSelect && !issueSelect.closest('.is-hidden') && issueSelect.value) {
            return issueSelect.value;
        }
        if (activeLocationId && currentLocations.some((l) => String(l.id) === String(activeLocationId))) {
            return activeLocationId;
        }
        const def = currentLocations.find((l) => l.is_default) || currentLocations[0];
        return def?.id || null;
    }

    const cachedCtx = sessionStorage.getItem('current_shop_ctx');
    if (cachedCtx) {
        try {
            const parsed = JSON.parse(cachedCtx);
            if (parsed && parsed.user_id === user.id && parsed.shop?.id) {
                currentShop = parsed.shop;
                currentRole = parsed.role || 'owner';
                currentLocations = Array.isArray(parsed.locations) ? parsed.locations : [];
                activeLocationId = parsed.activeLocationId || (currentLocations.length === 1 ? currentLocations[0].id : null);
                currentMembership = parsed;
            } else {
                sessionStorage.removeItem('current_shop_ctx');
            }
        } catch (e) {
            logError('biz:parseCachedCtx', e);
        }
    }
    if (!currentShop) {
        const cachedShop = sessionStorage.getItem('current_shop');
        if (cachedShop) {
            try {
                const parsedShop = JSON.parse(cachedShop);
                if (parsedShop && parsedShop.owner_id === user.id) {
                    currentShop = parsedShop;
                    currentRole = 'owner';
                } else {
                    sessionStorage.removeItem('current_shop');
                    currentShop = null;
                }
            } catch (e) {
                logError('biz:parseCachedShop', e);
                currentShop = null;
            }
        }
    }

    // Read changing values at the time of use, including after a shop refresh.
    const panelState = {
        get currentReceiptsList() { return currentReceiptsList; },
        get receiptsAllCount() { return receiptsAllCount; },
        get chartPeriod() { return chartPeriod; },
        get chartPeriodOffset() { return chartPeriodOffset; },
        get currentShop() { return currentShop; },
        set currentShop(value) { currentShop = value; },
        get currentUserId() { return user?.id || null; },
        get currentMembership() { return currentMembership; },
        get currentRole() { return currentRole; },
        get currentLocations() { return currentLocations; },
        set currentLocations(value) {
            currentLocations = Array.isArray(value) ? value : [];
            if (currentMembership && typeof currentMembership === 'object') {
                currentMembership.locations = currentLocations;
            }
        },
        get activeLocationId() { return activeLocationId; },
        get receiptIssuedByFilter() { return receiptIssuedByFilter; },
        get issuingLocationId() { return getIssuingLocationId(); },
        get pendingInvites() { return pendingInvites; },
        get businessMemberships() { return businessMemberships; },
        get isOwnerRole() { return isOwnerRole(); },
        get isManagerOrOwner() { return isManagerOrOwner(); },
        get isCashierRole() { return isCashierRole(); },
        get currentShopProducts() { return currentShopProducts; },
        set currentShopProducts(value) {
            ++catalogLoadSeq;
            currentShopProducts = value;
            if (Array.isArray(value) && value.length > 0) {
                catalogLoadedOnce = true;
                catalogLastLoadedAt = Date.now();
                catalogLoadFailed = false;
            }
        },
        get catalogLoadedOnce() { return catalogLoadedOnce; },
        get catalogLastLoadedAt() { return catalogLastLoadedAt; },
        get catalogLoadFailed() { return catalogLoadFailed; },
        get pickerQuantities() { return pickerQuantities; },
        get currentClient() { return currentClient; },
        get receiptsTotalMatched() { return receiptsTotalMatched; },
        get isExportingReceipts() { return isExportingReceipts; },
        set isExportingReceipts(value) { isExportingReceipts = value; },
        get issuingClose() { return issuingClose; },
        set issuingClose(value) { issuingClose = value; },
        get guardVisible() { return guardVisible; },
        set guardVisible(value) { guardVisible = value; },
        get baselineDate() { return baselineDate; },
        set baselineDate(value) { baselineDate = value; },
        get lastIssuedReceipt() { return lastIssuedReceipt; },
        set lastIssuedReceipt(value) { lastIssuedReceipt = value; },
        get customerHistory() { return customerHistory; },
        get currentTerminals() { return currentTerminals; },
        getSavedPosTerminalId: (locId) => getSavedPosTerminalId(locId),
        savePosTerminalId: (id, locId) => savePosTerminalId(id, locId),
        posExplicitNone: '__none__',
        syncPosSelect: () => {
            renderTerminalsWidget();
            renderPosSelect();
            renderPosFilterSelect();
        },
        get terminalsLoadFailed() { return terminalsLoadFailed; },
        get terminalsLoading() { return terminalsLoading || Boolean(cashierTerminalsReady); },
        get allowIssueWithoutTerminal() { return allowIssueWithoutTerminal; },
        set allowIssueWithoutTerminal(value) {
            allowIssueWithoutTerminal = Boolean(value);
            syncCashierSubmitState();
        },
        reloadTerminals: () => (currentShop?.id ? loadTerminals(currentShop.id) : Promise.resolve(false)),
        get unavailableDraftTerminalId() { return unavailableDraftTerminalId; },
        get cashierTerminalsBlocked() {
            return Boolean(cashierTerminalsReady)
                || ((terminalsLoadFailed || Boolean(unavailableDraftTerminalId)) && !allowIssueWithoutTerminal);
        },
        get cashierAccessBlocked() { return cashierAccessBlocked; },
        set cashierAccessBlocked(value) {
            cashierAccessBlocked = Boolean(value);
            syncCashierSubmitState();
        },
        get cashierCurrencyBlocked() { return cashierCurrencyBlocked; },
        set cashierCurrencyBlocked(value) {
            cashierCurrencyBlocked = Boolean(value);
            syncCashierSubmitState();
        },
        get cashierCartCurrency() { return cashierCartCurrency; },
        set cashierCartCurrency(value) {
            cashierCartCurrency = normalizeCartCurrency(value);
        },
        get cashierDraftLegacyUnknownCurrency() { return cashierDraftLegacyUnknownCurrency; },
        set cashierDraftLegacyUnknownCurrency(value) {
            cashierDraftLegacyUnknownCurrency = Boolean(value);
        },
        verifyAndSyncBusinessAccess: (opts) => verifyAndSyncBusinessAccess(opts),
        get contactMode() { return contactMode; },
        get loadedDraftBaseline() { return loadedDraftBaseline; },
        set loadedDraftBaseline(value) { loadedDraftBaseline = value; },
        get resumedDraft() { return resumedDraft; },
        set resumedDraft(value) { resumedDraft = value; },
        get pendingIssueIdempotencyKey() { return pendingIssueIdempotencyKey; },
        set pendingIssueIdempotencyKey(value) { pendingIssueIdempotencyKey = value; },
        get pendingIssueFingerprint() { return pendingIssueFingerprint; },
        set pendingIssueFingerprint(value) { pendingIssueFingerprint = value; },
    };

    const analyticsPanel = lazyPanel(
        () => import('./business-analytics.js?v=202701020458'),
        () => ({
            panelState, getAnalyticsRefDate, activeAnalytics, getActiveAnalyticsReceipts,
            isReceiptClosed, getNetReceiptRevenue, calcLineRefundAmount, bizLang, bizT, navigateAnalyticsOffset,
            switchActiveLocation, filterReceiptsByStaff,
        })
    );

    const settingsPanel = lazyPanel(
        () => import('./business-settings.js?v=202701020458'),
        () => ({
            panelState, syncBodyModalLock, client, bizLang, bizT, updateShopInfo, wireClearButton,
            renderVatPresetChips,
        })
    );

    const integrationsPanel = lazyPanel(
        () => import('./business-integrations.js?v=202701020458'),
        () => ({
            panelState, syncBodyModalLock, client, bizLang,
        })
    );

    const catalogPanel = lazyPanel(
        () => import('./business-catalog.js?v=202701020458'),
        () => ({
            panelState, syncBodyModalLock, fmtMoney, renderItemCategoryOptions, isPricesInclVat,
            bizLang, bizT, catalogPickerModal, getCategoryIconClass, renderCatalogWidget,
            getPastReceiptProducts, renderKindSegmentedControl, renderCategoryChips, filterProducts,
            buildProductMetaText, renderCatalogPickerList, loadShopProducts,
        })
    );

    const refundsPanel = lazyPanel(
        () => import('./business-refunds.js?v=202701020458'),
        () => ({
            panelState, syncBodyModalLock, getLifecycleStatus, isReceiptClosed, getVoidRemainingHours,
            calcLineRefundAmount, user, client, stats, list, generateIssueIdempotencyKey,
            refreshDashboard,
        })
    );

    const loadXlsxExport = () => import('./xlsx-export.js?v=202701020458');
    const exportsPanel = lazyPanel(
        () => import('./business-exports.js?v=202701020458'),
        () => ({
            panelState, formatPaymentMethodLabel, getLifecycleStatus, getNetReceiptRevenue,
            updateExportMenuState, setExportMenuOpen, fetchReceiptsPage, currentReceiptPageFilters,
            hasCurrentReceiptPage: isRenderedReceiptsQueryCurrent,
            toSafeIsoDate, loadXlsxExport,
        })
    );

    const cashierPanel = lazyPanel(
        () => import('./business-cashier.js?v=202701020458'),
        () => ({
            panelState, syncBodyModalLock, formatPaymentMethodLabel, client, forms, modal, itemsList,
            guardEl, emailInput, emailGroup, phoneCountrySelect, phoneInput, modalBody, successScreen,
            submitLabelEl, expandClientSection, contactModeIndicator, getSavedShopContactMode,
            saveShopContactMode, getDefaultBizCountry, ensureBizPhoneSelect, setContactMode, fmtMoney,
            defaultDateString, collectFormData, isFormDirty, readDraft, syncDraftButton, clearDraft,
            saveDraft, applyDraft, resetItemRows, readItemRows, updateTotalPreview, bizLang, bizT,
            validateCustomerContactField, validateAllItemRows, clearAllValidationState,
            loadCustomerHistory, hideAutocomplete, cleanupWalkinClaimChannel, watchWalkinClaim,
            buildReceiptVerifyUrl, buildReceiptSharePayload, shareReceiptViaSystemOrCopy,
            handleDownloadBizPdf, stats, list, posSelect, renderPosSelect: renderCashierPosSelect,
            renderReceiptLocationSelect, loadTerminals,
            syncCashierSubmitState, catalogPickerModal,
            closeCatalogPickerModal, triggerOnboardingCelebrationIfPending, markOnboardingStep,
            renderShopOnboarding, generateIssueIdempotencyKey, resetPendingIssueKey, refreshDashboard,
            loadReceiptGenerator,
        })
    );

    const teamPanel = lazyPanel(
        () => import('./business-team.js?v=202701020458'),
        () => ({
            panelState, syncBodyModalLock, client, bizLang, refreshBusinessContext,
        })
    );

    const quickPosPanel = lazyPanel(
        () => import('./business-quick-pos.js?v=202701020458'),
        () => ({
            panelState, client, bizLang, bizT, fmtMoney, isPricesInclVat, getCategoryIconClass,
            buildReceiptVerifyUrl, buildReceiptSharePayload, loadReceiptGenerator,
            downloadReceiptWithState: handleDownloadBizPdf, renderView, views, loadShopProducts,
            openShareReceiptQrModal,
            refreshAfterIssue: () => currentShop?.id
                ? refreshDashboard(client, currentShop.id, stats, list, { warm: false })
                : Promise.resolve(),
        })
    );

    let catalogPreloadScheduled = false;
    let remainingPanelsScheduled = false;
    let panelOpenRequest = 0;
    let clearPanelBusy = null;
    let cashierTerminalsReady = null;
    let cashierPosPreference;
    let terminalsLoadSeq = 0;
    let terminalsLoadFailed = false;
    let terminalsLoading = false;
    let terminalsLoadedOnce = false;
    let allowIssueWithoutTerminal = false;
    let unavailableDraftTerminalId = null;
    let cashierAccessBlocked = false;
    let cashierCurrencyBlocked = false;
    let cashierCartCurrency = null;
    let cashierDraftLegacyUnknownCurrency = false;

    function openBusinessPanel(panel, open, { button } = {}) {
        const request = ++panelOpenRequest;
        clearPanelBusy?.();
        let clearBusy;
        if (button && !panel.current) {
            const icon = button.querySelector('i');
            const originalIcon = icon?.className;
            button.setAttribute('aria-busy', 'true');
            if (icon) icon.className = 'fa-solid fa-circle-notch fa-spin';
            clearBusy = clearPanelBusy = () => {
                if (clearPanelBusy !== clearBusy) return;
                button.removeAttribute('aria-busy');
                if (icon) icon.className = originalIcon;
                clearPanelBusy = null;
            };
        }
        const opening = panel.run(instance => {
            if (request === panelOpenRequest) return open(instance);
        });
        return clearBusy ? opening.finally(clearBusy) : opening;
    }

    const views = {
        shop: document.getElementById('create-shop-view'),
        dashboard: document.getElementById('shop-dashboard-view'),
        quickPos: document.getElementById('quick-pos-view'),
    };
    const loader = document.getElementById('app-loader');
    const forms = {
        shop: document.getElementById('create-shop-form'),
        receipt: document.getElementById('issue-receipt-form')
    };
    const modal = {
        el: document.getElementById('create-receipt-modal'),
        openBtn: document.getElementById('open-create-receipt-btn'),
        closeBtn: document.getElementById('close-receipt-modal'),
        cancelBtn: document.getElementById('cancel-receipt-modal')
    };
    const itemsList = document.getElementById('receipt-items-list');
    const catalogLinePrices = new WeakMap();
    const itemTemplate = document.getElementById('receipt-item-template');
    const addItemBtn = document.getElementById('add-item-row-btn');
    const totalPreviewEl = document.getElementById('receipt-total-preview-value');
    const totalDetailEl = document.getElementById('receipt-total-detail');
    const totalVatEl = document.getElementById('receipt-total-vat');
    const guardEl = document.getElementById('receipt-draft-guard');
    const emailInput = document.getElementById('customer-email');
    const emailGroup = document.getElementById('customer-email-group');
    const emailErrorEl = document.getElementById('customer-email-error');
    const autocompleteEl = document.getElementById('customer-autocomplete');
    const contactLabelEl = document.getElementById('customer-contact-label');
    const emailWrap = document.getElementById('customer-email-wrap');
    const phoneWrap = document.getElementById('customer-phone-wrap');
    const qrWrap = document.getElementById('customer-qr-wrap');
    const contactHintEl = document.getElementById('customer-contact-hint');
    const phoneCountrySelect = document.getElementById('customer-phone-country');
    const phoneInput = document.getElementById('customer-phone');
    const phoneAutocompleteEl = document.getElementById('customer-phone-autocomplete');
    const contactModeSwitchEl = document.querySelector('.contact-mode-switch');
    const contactModeIndicatorEl = document.getElementById('contact-mode-indicator');
    const contactModeBtns = [...document.querySelectorAll('.contact-mode-switch [data-contact-mode]')];
    const continueDraftBtn = document.getElementById('continue-draft-btn');
    const modalBody = document.getElementById('receipt-modal-body');
    const successScreen = document.getElementById('receipt-success-screen');
    const submitBtn = document.getElementById('issue-receipt-submit-btn');
    const submitLabelEl = document.getElementById('issue-receipt-submit-label');

    const clientChipEl = document.getElementById('receipt-client-chip');
    const clientChipText = document.getElementById('client-chip-text');
    const clientChipEditBtn = document.getElementById('client-chip-edit-btn');
    const clientExpandedEl = document.getElementById('receipt-client-expanded');

    function collapseClientSectionIfFilled() {
        if (contactMode === 'pass') return;
        if (window.innerWidth > 640 || !clientChipEl || !clientExpandedEl) return;
        const t = bizT();
        const isQr = contactMode === 'qr';
        const contactVal = isQr
            ? (t.customer_mode_qr_label || 'Walk-in QR')
            : (contactMode === 'phone' ? phoneInput?.value.trim() : emailInput?.value.trim());
        const isContactReady = isQr
            ? true
            : (contactMode === 'phone'
                ? Boolean(contactVal && normalizePhone(phoneCountrySelect?.value, contactVal))
                : Boolean(contactVal && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(contactVal)));
        if (isContactReady) {
            const payMethodSelect = forms.receipt?.querySelector('[name="payment_method"]');
            const payText = formatPaymentMethodLabel(payMethodSelect?.value || 'card', t, bizLang());
            if (clientChipText) clientChipText.textContent = `${contactVal}, ${payText}`;
            clientChipEl.classList.remove('is-hidden');
            clientExpandedEl.classList.add('is-collapsed');
        }
    }

    function expandClientSection() {
        if (!clientChipEl || !clientExpandedEl) return;
        clientChipEl.classList.add('is-hidden');
        clientExpandedEl.classList.remove('is-collapsed');
    }

    clientChipEditBtn?.addEventListener('click', () => {
        expandClientSection();
        if (contactMode === 'phone') {
            phoneInput?.focus();
        } else if (contactMode === 'email') {
            emailInput?.focus();
        }
    });

    const contactModeIndicator = createSegmentedIndicator(contactModeSwitchEl, contactModeIndicatorEl, {
        itemSelector: '[data-contact-mode]',
        activeClass: 'active'
    });

    function getDraftKey() {
        return `biz-receipt-draft:${user.id}:${currentShop?.id || 'none'}:${getIssuingLocationId() || 'default'}`;
    }
    const CONTACT_MODE_STORAGE_PREFIX = 'valuon-biz-contact-mode:';
    let issuingClose = false;
    let guardVisible = false;
    let baselineDate = '';
    let lastIssuedReceipt = null;
    let customerHistory = null;
    let customerHistoryPromise = null;
    let currentTerminals = [];
    let contactMode = 'email';
    let bizPhonePair = null;

    function getSavedShopContactMode() {
        if (!currentShop?.id) return 'email';
        try {
            const saved = localStorage.getItem(`${CONTACT_MODE_STORAGE_PREFIX}${currentShop.id}`);
            if (saved === 'phone' || saved === 'qr' || saved === 'pass') return saved;
            return 'email';
        } catch (_) {
            return 'email';
        }
    }

    function saveShopContactMode(mode) {
        if (!currentShop?.id) return;
        try {
            const normalized = (mode === 'phone' || mode === 'qr' || mode === 'pass') ? mode : 'email';
            localStorage.setItem(`${CONTACT_MODE_STORAGE_PREFIX}${currentShop.id}`, normalized);
        } catch (_) { /* ignore storage restrictions */ }
    }

    function getDefaultBizCountry() {
        if (currentShop?.country) {
            const byShopCountry = getDefaultPhoneCountry(currentShop.country, '');
            if (byShopCountry && String(currentShop.country).trim().toUpperCase() === byShopCountry) {
                return byShopCountry;
            }
        }
        if (currentShop?.contact_phone) {
            const parsed = splitPhone(currentShop.contact_phone);
            if (parsed?.matched && parsed.code) return parsed.code;
        }
        return getDefaultPhoneCountry(null, bizLang());
    }

    function ensureBizPhoneSelect(selectedCode) {
        if (!phoneCountrySelect) return;
        const lang = bizLang();
        const code = selectedCode || phoneCountrySelect.value || getDefaultBizCountry();
        populateDialCodeSelect(phoneCountrySelect, lang, code);
        if (selectedCode && Array.from(phoneCountrySelect.options).some((o) => o.value === selectedCode)) {
            phoneCountrySelect.value = selectedCode;
        }
        if (!bizPhonePair && phoneInput) {
            bizPhonePair = wirePhoneInputPair(phoneCountrySelect, phoneInput, {
                defaultCode: code,
                lang,
                onInput: () => {
                    if (emailGroup?.classList.contains('is-invalid')) validateCustomerContactField(true);
                    renderPhoneAutocomplete();
                }
            });
        } else {
            if (typeof CustomSelect !== 'undefined' && phoneCountrySelect._cs) {
                phoneCountrySelect._cs.refresh();
            }
            bizPhonePair?.updatePlaceholder();
        }
    }

    function setContactMode(mode, { focus = false, instant = false } = {}) {
        contactMode = (mode === 'phone' || mode === 'qr' || mode === 'pass') ? mode : 'email';
        if (emailGroup) emailGroup.dataset.contactMode = contactMode;
        const isPass = contactMode === 'pass';
        const passWrap = document.getElementById('customer-pass-wrap');
        passWrap.classList.toggle('is-active', isPass);
        passWrap.inert = !isPass;
        passWrap.setAttribute('aria-hidden', String(!isPass));
        if (submitLabelEl && !pendingIssueIdempotencyKey) {
            submitLabelEl.dataset.i18n = isPass ? 'vp_scan' : 'issue_receipt_submit';
            updateSubmitLabel();
        }
        const isEmail = contactMode === 'email';
        const isPhone = contactMode === 'phone';
        const isQr = contactMode === 'qr';
        const t = bizT();

        contactModeBtns.forEach((btn) => {
            const active = btn.dataset.contactMode === contactMode;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-selected', String(active));
        });
        contactModeIndicator.update(instant);

        if (emailWrap) {
            emailWrap.classList.toggle('is-active', isEmail);
            emailWrap.setAttribute('aria-hidden', String(!isEmail));
            emailWrap.inert = !isEmail;
        }
        if (phoneWrap) {
            phoneWrap.classList.toggle('is-active', isPhone);
            phoneWrap.setAttribute('aria-hidden', String(!isPhone));
            phoneWrap.inert = !isPhone;
        }
        if (qrWrap) {
            qrWrap.classList.toggle('is-active', isQr);
            qrWrap.setAttribute('aria-hidden', String(!isQr));
            qrWrap.inert = !isQr;
        }

        if (emailInput) emailInput.required = isEmail;
        if (phoneInput) phoneInput.required = isPhone;

        if (contactLabelEl) {
            if (isPass) {
                contactLabelEl.removeAttribute('for');
                contactLabelEl.removeAttribute('data-i18n');
                contactLabelEl.textContent = 'Valuon Pass';
            } else if (isQr) {
                contactLabelEl.removeAttribute('for');
                contactLabelEl.setAttribute('data-i18n', 'customer_qr_label');
                contactLabelEl.textContent = t.customer_qr_label || (bizLang() !== 'ru' ? 'Walk-in QR' : 'Выдача по QR');
            } else if (isPhone) {
                contactLabelEl.setAttribute('for', 'customer-phone');
                contactLabelEl.setAttribute('data-i18n', 'customer_phone_label');
                contactLabelEl.textContent = t.customer_phone_label || (bizLang() !== 'ru' ? 'Customer Phone' : 'Телефон покупателя');
            } else {
                contactLabelEl.setAttribute('for', 'customer-email');
                contactLabelEl.setAttribute('data-i18n', 'customer_email_label');
                contactLabelEl.textContent = t.customer_email_label || (bizLang() !== 'ru' ? 'Customer Email' : 'Email покупателя');
            }
        }

        if (contactHintEl) {
            contactHintEl.classList.toggle('is-hidden', isQr || isPass);
        }

        if (isPhone) ensureBizPhoneSelect();
        hideAutocomplete();
        setFieldError(emailGroup, emailErrorEl, '');

        if (focus) {
            if (isPhone) phoneInput?.focus();
            else if (isEmail) emailInput?.focus();
        }
    }

    contactModeBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
            if (btn.dataset.contactMode === contactMode) return;
            setContactMode(btn.dataset.contactMode, { focus: false });
            saveShopContactMode(contactMode);
        });
    });

    ensureBizPhoneSelect();

    function fmtMoney(v) {
        const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
        return window.formatCurrency(v, currentShop?.currency || 'EUR', lang);
    }

    function defaultDateString() {
        const now = new Date();
        const y = now.getFullYear();
        const m = String(now.getMonth() + 1).padStart(2, '0');
        const d = String(now.getDate()).padStart(2, '0');
        const h = String(now.getHours()).padStart(2, '0');
        const min = String(now.getMinutes()).padStart(2, '0');
        return `${y}-${m}-${d}T${h}:${min}`;
    }

    function collectFormData() {
        const fd = forms.receipt;
        if (!fd) return null;
        // A draft can contain incomplete or zero-valued fields. Do not normalize it as a sale.
        const items = Array.from(itemsList.querySelectorAll('[data-item-row]'), row => {
            const field = name => row.querySelector('[data-field="' + name + '"]')?.value ?? '';
            const days = field('warranty_unit') === 'days';
            const catalogPrice = getCatalogLinePrice(row);
            return {
                item_name: field('item_name'), item_kind: field('item_kind') || 'product',
                serial_number: field('serial_number'), qty: field('qty'), price: field('price'),
                vat_rate: field('vat_rate'), discount: field('discount'), category: field('category'),
                warranty_unit: days ? 'days' : 'months',
                warranty_months: days ? '' : field('warranty_months'),
                warranty_days: days ? field('warranty_months') : '',
                ...(row.dataset.catalogProductId ? { catalog_product_id: row.dataset.catalogProductId } : {}),
                ...(row.dataset.catalogSku ? { catalog_sku: row.dataset.catalogSku } : {}),
                ...(catalogPrice ? { catalog_price: catalogPrice } : {}),
            };
        });
        return {
            contact_mode: contactMode,
            email: contactMode === 'email' ? (fd.querySelector('[name="customer_email"]')?.value.trim() || '') : '',
            phone_country: (contactMode === 'phone' && phoneInput?.value.trim()) ? (phoneCountrySelect?.value || '') : '',
            phone_local: contactMode === 'phone' ? (phoneInput?.value.trim() || '') : '',
            payment: fd.querySelector('[name="payment_method"]').value || 'card',
            purchase_date: fd.querySelector('[name="purchase_date"]').value || '',
            location_id: fd.querySelector('[name="location_id"]')?.value || getIssuingLocationId() || '',
            pos_terminal_id: (cashierTerminalsReady || (terminalsLoadFailed && !allowIssueWithoutTerminal))
                ? (cashierPosPreference ?? getSavedPosTerminalId())
                : (unavailableDraftTerminalId && !allowIssueWithoutTerminal
                    ? unavailableDraftTerminalId
                    : (fd.querySelector('[name="pos_terminal_id"]')?.value || '')),
            prices_incl_vat: isPricesInclVat(),
            currency: cashierCartCurrency || (hasMonetaryValues(items) && !cashierDraftLegacyUnknownCurrency
                ? resolveInitialCartCurrency(currentShop?.currency)
                : null),
            items
        };
    }

    let loadedDraftBaseline = null;
    let resumedDraft = false;
    let activeDraftStorageKey = null;

    function normalizeDraftForDirtyCheck(state) {
        if (!state) return state;
        const copy = { ...state };
        // Switching between empty Email / Phone / QR tabs is not unsaved user input.
        if (!copy.email && !copy.phone_local) {
            delete copy.contact_mode;
            delete copy.phone_country;
        }
        return copy;
    }

    function isFormDirty(d = collectFormData()) {
        if (!d) return false;
        if (!loadedDraftBaseline) return draftHasContent(d);
        if (!resumedDraft && !draftHasContent(d)) return false;
        return JSON.stringify(normalizeDraftForDirtyCheck(d)) !== JSON.stringify(normalizeDraftForDirtyCheck(loadedDraftBaseline));
    }

    function readDraft() {
        try {
            const raw = sessionStorage.getItem(getDraftKey());
            return raw ? JSON.parse(raw) : null;
        } catch (e) {
            return null;
        }
    }

    function syncDraftButton() {
        if (!continueDraftBtn) return;
        const hasDraft = draftHasContent(readDraft());
        continueDraftBtn.classList.toggle('is-hidden', !hasDraft);
    }

    function clearDraft() {
        loadedDraftBaseline = null;
        resumedDraft = false;
        cashierCartCurrency = null;
        cashierDraftLegacyUnknownCurrency = false;
        cashierCurrencyBlocked = false;
        const currentKey = getDraftKey();
        try {
            sessionStorage.removeItem(currentKey);
            if (activeDraftStorageKey && activeDraftStorageKey !== currentKey) {
                sessionStorage.removeItem(activeDraftStorageKey);
            }
        } catch (e) { }
        activeDraftStorageKey = null;
        syncDraftButton();
        expandClientSection();
    }

    function saveDraft() {
        try {
            const d = collectFormData();
            if (!d || (!resumedDraft && !pendingIssueIdempotencyKey && !isFormDirty(d))) return 'empty';
            d.saved = true;
            if (pendingIssueIdempotencyKey) {
                d.pendingIssue = { key: pendingIssueIdempotencyKey, fingerprint: pendingIssueFingerprint };
            }
            const key = getDraftKey();
            activeDraftStorageKey = key;
            sessionStorage.setItem(key, JSON.stringify(d));
            syncDraftButton();
            return 'saved';
        } catch (e) {
            return 'error';
        }
    }

    function draftHasContent(d) {
        if (!d) return false;
        if (d.saved) return true;
        // Legacy drafts predate the saved flag.
        if (d.email) return true;
        if (d.phone_local) return true;
        if (d.payment && d.payment !== 'card') return true;
        const refDate = baselineDate || defaultDateString();
        if (d.purchase_date && d.purchase_date !== refDate) return true;
        if (Array.isArray(d.items)) {
            return d.items.some((it) => (
                (it.item_name && String(it.item_name).trim()) ||
                Number(it.price) > 0
            ));
        }
        return false;
    }

    function applyDraft(d) {
        if (!forms.receipt || !d) return;
        activeDraftStorageKey = getDraftKey();
        const draftCurr = extractDraftCurrency(d);
        if (draftCurr) {
            cashierCartCurrency = draftCurr;
            cashierDraftLegacyUnknownCurrency = false;
        } else if (hasMonetaryValues(d.items)) {
            cashierCartCurrency = null;
            cashierDraftLegacyUnknownCurrency = true;
        } else {
            cashierCartCurrency = null;
            cashierDraftLegacyUnknownCurrency = false;
        }
        loadSavedVatMode();
        renderReceiptLocationSelect(d.location_id || null);
        renderPosSelect();
        const mode = (d.contact_mode === 'phone' || d.contact_mode === 'qr' || d.contact_mode === 'pass') ? d.contact_mode : 'email';
        if (d.phone_country) ensureBizPhoneSelect(d.phone_country);
        else ensureBizPhoneSelect(getDefaultBizCountry());
        setContactMode(mode, { instant: true });
        if (d.email && emailInput) {
            emailInput.value = d.email;
        }
        if (d.phone_local && phoneInput) {
            phoneInput.value = d.phone_local;
            bizPhonePair?.formatCurrent();
        }
        if (d.payment) {
            forms.receipt.querySelector('[name="payment_method"]').value = d.payment;
        }
        const posEl = forms.receipt.querySelector('[name="pos_terminal_id"]');
        if (posEl && d.pos_terminal_id !== undefined) {
            posEl.value = d.pos_terminal_id || '';
        }
        if (typeof d.prices_incl_vat === 'boolean' && pricesInclVatCheckbox) {
            pricesInclVatCheckbox.checked = d.prices_incl_vat;
            syncVatModeLabels();
        }
        if (d.items && Array.isArray(d.items) && d.items.length) {
            itemsList.innerHTML = '';
            d.items.forEach((it) => {
                addItemRow();
                const row = itemsList.lastElementChild;
                if (!row) return;
                setRowItemKind(row, it.item_kind === 'service' ? 'service' : 'product');
                row.querySelector('[data-field="item_name"]').value = it.item_name || '';
                row.querySelector('[data-field="qty"]').value = it.qty ?? 1;
                row.querySelector('[data-field="price"]').value = it.price ?? '';
                row.querySelector('[data-field="vat_rate"]').value = it.vat_rate ?? '';
                if (it.catalog_product_id) row.dataset.catalogProductId = String(it.catalog_product_id);
                if (it.catalog_sku) row.dataset.catalogSku = String(it.catalog_sku);
                if (it.catalog_price) catalogLinePrices.set(row, it.catalog_price);
                const wDays = Math.trunc(Number(it.warranty_days) || 0);
                const wMonths = it.warranty_months ?? '';
                if (it.warranty_unit === 'days' || wDays > 0) {
                    setRowWarrantyUnit(row, 'days');
                    row.querySelector('[data-field="warranty_months"]').value = it.warranty_days ?? '';
                } else {
                    setRowWarrantyUnit(row, 'months');
                    row.querySelector('[data-field="warranty_months"]').value = wMonths;
                }
                syncRowWarrantyChips(row);
                row.querySelector('[data-field="discount"]').value = it.discount ?? '';
                const draftCatEl = row.querySelector('[data-field="category"]');
                if (draftCatEl) {
                    draftCatEl.value = it.category || '';
                    if (draftCatEl._cs) draftCatEl._cs.refresh();
                }
                const draftSerialEl = row.querySelector('[data-field="serial_number"]');
                if (draftSerialEl) {
                    draftSerialEl.value = it.serial_number || '';
                }
            });
            updateRemoveButtonsState();
            renumberRows();
        } else {
            resetItemRows();
        }
        loadedDraftBaseline = collectFormData();
    }

    // --- Динамические позиции чека ---------------------------------

    function categoryBlankLabel() {
        const t = bizT();
        return t.category_none || (bizLang() !== 'ru' ? 'No category' : 'Без категории');
    }

    function renderItemCategoryOptions(select, kind = 'product') {
        if (!select || typeof window.renderDeviceTypeOptions !== 'function') return;
        window.renderDeviceTypeOptions(select, bizLang(), { withIcons: true, blankLabel: categoryBlankLabel(), kind });
    }

    function setRowWarrantyUnit(row, unit) {
        if (!row) return;
        const norm = unit === 'days' ? 'days' : 'months';
        const hidden = row.querySelector('[data-field="warranty_unit"]');
        const input = row.querySelector('[data-field="warranty_months"]');
        if (hidden) hidden.value = norm;
        if (input) input.max = norm === 'days' ? String(WARRANTY_LIMITS.days) : String(WARRANTY_LIMITS.months);
        row.querySelectorAll('.item-warranty .warranty-unit-btn').forEach((btn) => {
            const active = btn.dataset.unit === norm;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-pressed', String(active));
        });
    }

    function syncRowWarrantyChips(row) {
        if (!row) return;
        const group = row.querySelector('.item-warranty');
        if (!group) return;
        const val = String(group.querySelector('[data-field="warranty_months"]')?.value || '').trim();
        const unit = group.querySelector('[data-field="warranty_unit"]')?.value === 'days' ? 'days' : 'months';
        group.querySelectorAll('.warranty-chip').forEach((c) => {
            const cUnit = c.dataset.unit === 'days' ? 'days' : 'months';
            const cVal = cUnit === 'days' ? c.dataset.days : c.dataset.months;
            const isZero = val === '0' && c.dataset.months === '0';
            c.classList.toggle('is-selected', isZero || (val !== '' && cUnit === unit && cVal === val));
        });
    }

    function setRowItemKind(row, rawKind, { animate = false, keepCategory = false } = {}) {
        if (!row) return;
        const kind = rawKind === 'service' ? 'service' : 'product';
        const t = bizT();
        const lang = bizLang();
        const kindInput = row.querySelector('[data-field="item_kind"]');
        if (kindInput) kindInput.value = kind;
        row.dataset.itemKind = kind;
        const toggleEl = row.querySelector('[data-item-kind-toggle]');
        if (toggleEl) toggleEl.dataset.kind = kind;
        row.querySelectorAll('[data-item-kind-toggle] .item-kind-btn').forEach((btn) => {
            const active = btn.dataset.kind === kind;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        const nameLabel = row.querySelector('.item-name > label');
        if (nameLabel) {
            nameLabel.setAttribute('data-i18n', kind === 'service' ? 'kind_service' : 'item_name_label');
            nameLabel.textContent = kind === 'service'
                ? (t.kind_service || (lang !== 'ru' ? 'Service' : 'Услуга'))
                : (t.item_name_label || (lang !== 'ru' ? 'Product' : 'Товар'));
        }
        const nameInput = row.querySelector('[data-field="item_name"]');
        if (nameInput) {
            nameInput.setAttribute('data-i18n-placeholder', kind === 'service' ? 'service_name_placeholder' : 'item_name_placeholder');
            nameInput.placeholder = kind === 'service'
                ? (t.service_name_placeholder || (lang !== 'ru' ? 'iPhone 15 Pro Screen Replacement' : 'Замена экрана iPhone 15 Pro'))
                : (t.item_name_placeholder || 'MacBook Air M2');
        }
        const warPresets = row.querySelector('.item-warranty .warranty-presets');
        if (warPresets) {
            const presets = kind === 'service'
                ? [{ v: 0, u: 'months' }, { v: 14, u: 'days' }, { v: 30, u: 'days' }, { v: 3, u: 'months' }, { v: 6, u: 'months' }, { v: 12, u: 'months' }]
                : [{ v: 0, u: 'months' }, { v: 14, u: 'days' }, { v: 30, u: 'days' }, { v: 12, u: 'months' }, { v: 24, u: 'months' }, { v: 36, u: 'months' }];
            const unitM = t.unit_m || (lang !== 'ru' ? 'm' : 'м');
            const unitD = t.unit_d || (lang !== 'ru' ? 'd' : 'д');
            warPresets.innerHTML = presets.map((p, idx) => {
                const attr = p.u === 'days' ? `data-days="${p.v}" data-unit="days"` : `data-months="${p.v}" data-unit="months"`;
                const label = p.v === 0 ? '0' : `${p.v}${p.u === 'days' ? unitD : unitM}`;
                return `<button type="button" class="warranty-chip${animate ? ' is-popping' : ''}"${animate ? ` style="animation-delay:${idx * 24}ms"` : ''} ${attr}>${label}</button>`;
            }).join('');
            syncRowWarrantyChips(row);
        }
        const catSelect = row.querySelector('[data-field="category"]');
        if (catSelect) {
            const prevCat = keepCategory ? catSelect.value : '';
            renderItemCategoryOptions(catSelect, kind);
            if (keepCategory && prevCat) catSelect.value = prevCat;
            if (catSelect._cs) catSelect._cs.refresh();
        }
        const acList = row.querySelector('[data-item-autocomplete]');
        if (acList && !acList.classList.contains('is-hidden')) {
            renderRowAutocomplete(row, nameInput?.value || '');
        }
    }

    function refreshItemCategorySelects() {
        if (!itemsList) return;
        itemsList.querySelectorAll('[data-item-row]').forEach((row) => {
            const kind = row.querySelector('[data-field="item_kind"]')?.value === 'service' ? 'service' : 'product';
            setRowItemKind(row, kind, { keepCategory: true });
        });
    }

    function addItemRow(focusName, { scroll = false } = {}) {
        if (!itemsList || !itemTemplate) return;
        const node = itemTemplate.content.firstElementChild.cloneNode(true);
        const priceSuffix = node.querySelector('.item-price .suffix-hint');
        if (priceSuffix) priceSuffix.textContent = window.currencySymbol(currentShop?.currency || 'EUR');
        const defaultVat = Number(currentShop?.default_vat_rate);
        const vatField = node.querySelector('[data-field="vat_rate"]');
        if (vatField && Number.isFinite(defaultVat) && defaultVat > 0) {
            vatField.value = String(defaultVat);
        }
        const categorySelect = node.querySelector('[data-field="category"]');
        renderItemCategoryOptions(categorySelect, 'product');
        node.dataset.itemKind = 'product';
        node.querySelector('[data-item-kind-toggle]')?.addEventListener('click', (e) => {
            const kindBtn = e.target.closest('.item-kind-btn');
            if (!kindBtn || kindBtn.classList.contains('is-active')) return;
            window.haptic?.('selection');
            setRowItemKind(node, kindBtn.dataset.kind, { animate: true });
        });
        node.classList.add('is-row-new');
        itemsList.appendChild(node);
        setTimeout(() => node.classList.remove('is-row-new'), 300);
        if (categorySelect && typeof CustomSelect !== 'undefined') CustomSelect.init(node);
        updateRemoveButtonsState();
        renumberRows();
        updateTotalPreview();

        // Smoothly scroll the newly added item into view only when explicitly requested
        if (scroll) {
            requestAnimationFrame(() => {
                node.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                node.classList.add('item-row-flash');
                setTimeout(() => node.classList.remove('item-row-flash'), 650);
            });
        }

        // Focus first field only on desktop
        if (focusName && window.innerWidth > 768) {
            const nameInput = node.querySelector('[data-field="item_name"]');
            if (nameInput) nameInput.focus();
        }
    }

    const pricesInclVatCheckbox = document.getElementById('receipt-prices-incl-vat');

    function getVatModeStorageKey() {
        return currentShop?.id ? `valuon_biz_vat_incl:${currentShop.id}` : 'valuon_biz_vat_incl:default';
    }

    function isPricesInclVat() {
        return Boolean(pricesInclVatCheckbox?.checked);
    }

    function getCatalogLinePrice(row) {
        const source = catalogLinePrices.get(row);
        if (!source || !Number.isFinite(source.price) || source.price < 0 ||
            typeof source.inclusive !== 'boolean') return null;
        const price = row.querySelector('[data-field="price"]')?.value;
        const vat = Number(row.querySelector('[data-field="vat_rate"]')?.value);
        return price === source.display && vat === source.vat ? source : null;
    }

    function displayCatalogLinePrice(row, price, vat, inclusive) {
        let displayed = price;
        if (vat > 0 && inclusive !== isPricesInclVat()) {
            const factor = 1 + vat / 100;
            const converted = inclusive ? price / factor : price * factor;
            displayed = Math.round(converted * 10000) / 10000;
        }
        const display = String(displayed);
        row.querySelector('[data-field="price"]').value = display;
        catalogLinePrices.set(row, { price, vat, inclusive, display });
    }

    function syncVatModeLabels() {
        if (!itemsList) return;
        const incl = isPricesInclVat();
        const lang = bizLang();
        const t = bizT();
        const key = incl ? 'price_label_incl' : 'price_label';
        const fallback = incl
            ? (window.t('price_label_incl'))
            : (window.t('price_label'));
        const text = t[key] || fallback;
        itemsList.querySelectorAll('[data-item-row] .item-price > label').forEach((lbl) => {
            lbl.setAttribute('data-i18n', key);
            lbl.textContent = text;
        });
    }

    function loadSavedVatMode() {
        if (!pricesInclVatCheckbox) return;
        try {
            const saved = localStorage.getItem(getVatModeStorageKey())
                ?? localStorage.getItem('valuon_biz_vat_incl:default');
            if (saved === '1' || saved === '0') {
                pricesInclVatCheckbox.checked = saved === '1';
            }
        } catch (_) { /* ignore */ }
        syncVatModeLabels();
    }

    // Restore immediately on init before shop finishes loading
    loadSavedVatMode();

    pricesInclVatCheckbox?.addEventListener('change', () => {
        try {
            const val = pricesInclVatCheckbox.checked ? '1' : '0';
            localStorage.setItem(getVatModeStorageKey(), val);
            localStorage.setItem('valuon_biz_vat_incl:default', val);
        } catch (_) { /* ignore */ }
        for (const row of itemsList?.querySelectorAll('[data-item-row]') || []) {
            const source = getCatalogLinePrice(row);
            if (source) displayCatalogLinePrice(row, source.price, source.vat, source.inclusive);
        }
        syncVatModeLabels();
        updateTotalPreview();
    });

    function renumberRows() {
        if (!itemsList) return;
        const rows = itemsList.querySelectorAll('[data-item-row]');
        rows.forEach((row, i) => {
            const idx = row.querySelector('[data-item-index]');
            if (idx) idx.textContent = String(i + 1);
        });
        syncVatModeLabels();
        const pill = document.getElementById('receipt-items-count');
        if (pill) {
            const count = String(rows.length);
            if (pill.textContent !== count) {
                pill.textContent = count;
                pill.classList.remove('bump');
                void pill.offsetWidth;
                pill.classList.add('bump');
            }
        }
    }

    function updateRemoveButtonsState() {
        if (!itemsList) return;
        const rows = itemsList.querySelectorAll('[data-item-row]');
        rows.forEach(row => {
            const btn = row.querySelector('.btn-remove-item');
            if (btn) btn.disabled = rows.length <= 1;
        });
    }

    function resetItemRows() {
        if (!itemsList) return;
        loadSavedVatMode();
        resetReceiptRowDeleteConfirm();
        itemsList.innerHTML = '';
        addItemRow();
        renumberRows();
    }

    function readItemRows() {
        if (!itemsList) return [];
        return [...itemsList.querySelectorAll('[data-item-row]')].map((row, index) => {
            const itemName = row.querySelector('[data-field="item_name"]').value.trim();
            const itemKind = row.querySelector('[data-field="item_kind"]')?.value === 'service' ? 'service' : 'product';
            const rawQty = Number(row.querySelector('[data-field="qty"]').value);
            const qty = Number.isFinite(rawQty) && rawQty > 0 ? Math.floor(rawQty) : 0;
            const rawPrice = parseFloat(row.querySelector('[data-field="price"]').value);
            const catalogPrice = getCatalogLinePrice(row);
            const enteredPrice = catalogPrice?.price ?? (Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : 0);
            const rawVatRate = parseFloat(row.querySelector('[data-field="vat_rate"]').value);
            const inclVat = catalogPrice?.inclusive ?? isPricesInclVat();
            const warrantyUnit = row.querySelector('[data-field="warranty_unit"]')?.value === 'days' ? 'days' : 'months';
            let rawWarranty = parseInt(row.querySelector('[data-field="warranty_months"]').value, 10);
            if (isNaN(rawWarranty) || rawWarranty < 1) rawWarranty = 0;
            const warrantyDays = warrantyUnit === 'days' ? Math.min(3650, rawWarranty) : 0;
            const warrantyMonths = warrantyUnit === 'months' ? Math.min(1200, rawWarranty) : 0;
            const rawDiscount = parseFloat(row.querySelector('[data-field="discount"]').value);
            const category = (row.querySelector('[data-field="category"]').value || '').trim();
            const serialNumber = (row.querySelector('[data-field="serial_number"]')?.value || '').trim().slice(0, 80);
            const catalogProductId = String(row.dataset.catalogProductId || '');
            const catalogSku = String(row.dataset.catalogSku || '');

            const lineMoney = calculateReceiptLine({
                qty,
                enteredPrice,
                unitPrice: enteredPrice,
                priceInclVat: inclVat,
                vatRate: rawVatRate,
                discount: rawDiscount,
            });

            return {
                itemName,
                itemKind,
                serialNumber,
                catalogProductId,
                catalogSku,
                qty: lineMoney.qty,
                enteredPrice: lineMoney.enteredPrice,
                unitPrice: lineMoney.unitPrice,
                priceInclVat: lineMoney.priceInclVat,
                vatRate: lineMoney.vatRate,
                warrantyMonths,
                warrantyDays,
                discount: lineMoney.discount,
                category,
                discountAmount: lineMoney.discountAmount,
                displayDiscountAmount: lineMoney.displayDiscountAmount,
                netTotal: lineMoney.netTotal,
                vatAmount: lineMoney.vatAmount,
                grossTotal: lineMoney.grossTotal,
                discountAmountCents: lineMoney.discountAmountCents,
                displayDiscountAmountCents: lineMoney.displayDiscountAmountCents,
                netTotalCents: lineMoney.netTotalCents,
                vatAmountCents: lineMoney.vatAmountCents,
                grossTotalCents: lineMoney.grossTotalCents,
                sortOrder: index,
            };
        });
    }

    let lastTotalPreviewStr = '';
    let lastTotalPreviewGross = 0;

    function renderRollingTotal(el, prevStr, nextStr, goingUp) {
        if (!el) return;
        const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (reduced || !prevStr) {
            el.textContent = nextStr;
            return;
        }
        el.textContent = '';
        const prevChars = Array.from(prevStr);
        const nextChars = Array.from(nextStr);
        const offset = nextChars.length - prevChars.length;
        const animCls = goingUp ? 'is-roll-up' : 'is-roll-down';
        let changedIdx = 0;

        nextChars.forEach((ch, idx) => {
            const prevCh = prevChars[idx - offset];
            const isDigit = /\d/.test(ch);
            if (!isDigit || prevCh === ch) {
                const span = document.createElement('span');
                span.className = 'pos-roll-char';
                span.textContent = ch;
                el.appendChild(span);
            } else {
                const slot = document.createElement('span');
                slot.className = 'pos-roll-slot';
                const inner = document.createElement('span');
                inner.className = `pos-roll-digit ${animCls}`;
                inner.style.animationDelay = `${Math.min(changedIdx, 5) * 18}ms`;
                inner.textContent = ch;
                slot.appendChild(inner);
                el.appendChild(slot);
                changedIdx++;
            }
        });
    }

    function updateTotalPreview() {
        if (!totalPreviewEl) return;
        const items = readItemRows();
        const itemsHaveMoney = hasMonetaryValues(items);
        if (!cashierCartCurrency && !cashierDraftLegacyUnknownCurrency && itemsHaveMoney) {
            cashierCartCurrency = resolveInitialCartCurrency(currentShop?.currency);
        } else if (!itemsHaveMoney && !pendingIssueIdempotencyKey && !cashierDraftLegacyUnknownCurrency) {
            cashierCartCurrency = null;
        }
        const activePreviewCurrency = cashierCartCurrency || resolveInitialCartCurrency(currentShop?.currency);
        const fmtCashierPreview = (v) => formatMoneyInCurrency(v, activePreviewCurrency, bizLang());
        const totals = calculateReceiptTotals(items);
        const gross = totals.grossTotal;
        const totalStr = fmtCashierPreview(gross);
        if (lastTotalPreviewStr !== totalStr) {
            const goingUp = gross >= lastTotalPreviewGross;
            renderRollingTotal(totalPreviewEl, lastTotalPreviewStr, totalStr, goingUp);
            lastTotalPreviewStr = totalStr;
            lastTotalPreviewGross = gross;
            const totalWrap = totalPreviewEl.closest('.receipt-total-preview');
            if (totalWrap) {
                totalWrap.classList.remove('is-total-updated');
                void totalWrap.offsetWidth;
                totalWrap.classList.add('is-total-updated');
            }
        }

        const gj = (window.getValuonLang ? window.getValuonLang() : 'en');
        const t = window.businessTranslations?.[gj] || {};
        const vatWord = t.vat_word || (gj !== 'ru' ? 'VAT:' : 'НДС:');

        if (itemsList) {
            // "Сумма" по позиции — это то, что реально заплатит покупатель за эту
            // строку, то есть С учётом налога (gross), а не только qty*price со
            // скидкой без налога. Раньше здесь пересчитывали заново без НДС —
            // из-за этого показанная сумма по строке не совпадала с тем, что в
            // итоге попадает в чек (netTotal+vatAmount). Берём готовые значения
            // из readItemRows(), чтобы расчёт был ровно один и тот же везде.
            const rows = itemsList.querySelectorAll('[data-item-row]');
            rows.forEach((row, i) => {
                const sub = row.querySelector('[data-row-subtotal]');
                const vatEl = row.querySelector('[data-row-vat]');
                const it = items[i];
                if (!it) return;

                if (sub) {
                    const str = fmtCashierPreview(it.grossTotal);
                    if (sub.textContent !== str) {
                        sub.textContent = str;
                        sub.classList.remove('pop');
                        void sub.offsetWidth;
                        sub.classList.add('pop');
                    }
                }

                if (vatEl) {
                    const vatStr = it.vatAmount > 0 ? `${vatWord} ${fmtMoney(it.vatAmount)}` : '';
                    if (vatEl.textContent !== vatStr) vatEl.textContent = vatStr;
                }
            });
        }

        if (totalDetailEl) {
            const filled = items.filter((it) => it.itemName || it.unitPrice > 0);
            const positions = filled.length;
            const totalQty = items.reduce((s, it) => s + it.qty, 0);
            const vat = totals.vatAmount;
            const discTotal = totals.displayDiscountTotal;
            const word = gj !== 'ru'
                ? (positions === 1 ? (t.units?.one || 'item') : (t.units?.many || 'items'))
                : (t.units
                    ? pluralRu(positions, t.units.one, t.units.few, t.units.many)
                    : pluralRu(positions, 'позиция', 'позиции', 'позиций'));
            const qWord = t.qty_word || (gj !== 'ru' ? 'pcs' : 'шт.');
            const discWord = t.discount_word || (gj !== 'ru' ? 'discount' : 'скидка');
            totalDetailEl.textContent = positions
                ? `${positions} ${word}, ${totalQty} ${qWord}${discTotal > 0 ? `, ${discWord} −${fmtMoney(discTotal)}` : ''}`
                : '';
            if (totalVatEl) {
                const vatStr = vat > 0 ? `${vatWord} ${fmtMoney(vat)}` : '';
                if (totalVatEl.textContent !== vatStr) {
                    totalVatEl.textContent = vatStr;
                    totalVatEl.classList.toggle('has-vat', vat > 0);
                    if (vat > 0) {
                        totalVatEl.classList.remove('is-vat-pulse');
                        void totalVatEl.offsetWidth;
                        totalVatEl.classList.add('is-vat-pulse');
                    }
                }
            }
        }

        updateSubmitLabel();
        syncTerminalLivePreview(items, totals);
    }

    function syncTerminalLivePreview(items, totalsOrGross) {
        const card = document.getElementById('terminal-live-receipt');
        if (!card) return;
        const shopNameEl = document.getElementById('terminal-preview-shop-name');
        const itemsWrap = document.getElementById('terminal-preview-items');
        const subEl = document.getElementById('terminal-preview-sub');
        const vatEl = document.getElementById('terminal-preview-vat');
        const vatRowEl = document.getElementById('terminal-preview-vat-row');
        const totEl = document.getElementById('terminal-preview-total');
        const metaEl = document.getElementById('terminal-preview-meta');

        if (shopNameEl) {
            const liveName = document.getElementById('display-shop-name')?.textContent?.trim();
            if (liveName && liveName !== 'Loading...') shopNameEl.textContent = liveName;
        }

        const gj = (window.getValuonLang ? window.getValuonLang() : 'en');
        const t = window.businessTranslations?.[gj] || {};
        const filled = (items || []).filter((it) => (it.itemName && it.itemName.trim()) || it.unitPrice > 0);
        const totals = (totalsOrGross && typeof totalsOrGross === 'object')
            ? totalsOrGross
            : calculateReceiptTotals(items);
        const net = totals.netTotal;
        const vat = totals.vatAmount;
        const gross = totals.grossTotal;

        if (itemsWrap) {
            if (!filled.length) {
                const emp = escapeHtml(t.terminal_empty_items || (gj === 'ru' ? 'Добавьте позицию, чтобы увидеть чек' : 'Add an item to preview the receipt'));
                itemsWrap.innerHTML = `<div class="terminal-live-empty">${emp}</div>`;
            } else {
                const dShort = t.days_short || (gj === 'ru' ? 'д' : 'd');
                const mShort = t.months_short || (gj === 'ru' ? 'мес' : 'mo');
                itemsWrap.innerHTML = filled.map((it) => {
                    const name = escapeHtml((it.itemName || '').trim() || (gj === 'ru' ? 'Позиция' : 'Item'));
                    const qtyPrefix = it.qty > 1 ? `<span class="terminal-live-qty">${it.qty}×</span> ` : '';
                    let wChip = '';
                    if (it.warrantyDays > 0) wChip = `<span class="terminal-live-w">${it.warrantyDays}${escapeHtml(dShort)}</span>`;
                    else if (it.warrantyMonths > 0) wChip = `<span class="terminal-live-w">${it.warrantyMonths}${escapeHtml(mShort)}</span>`;
                    return `
                        <div class="terminal-live-item">
                            <span class="terminal-live-item-name">${qtyPrefix}${name}${wChip}</span>
                            <span class="terminal-live-item-price tabular-nums">${escapeHtml(fmtMoney(it.grossTotal || 0))}</span>
                        </div>`;
                }).join('');
            }
        }

        if (subEl) subEl.textContent = fmtMoney(net);
        if (vatEl) vatEl.textContent = fmtMoney(vat);
        const vatLabelEl = document.getElementById('terminal-preview-vat-label');
        if (vatLabelEl) vatLabelEl.textContent = (t.vat_word || (gj === 'ru' ? 'НДС' : 'VAT')).replace(/:\s*$/, '');
        if (vatRowEl) vatRowEl.style.display = vat > 0 ? '' : 'none';
        if (totEl) totEl.textContent = fmtMoney(gross || 0);

        if (metaEl) {
            const activeModeBtn = document.querySelector('#create-receipt-modal .contact-mode-btn.active');
            const modeLabel = activeModeBtn ? activeModeBtn.textContent.trim() : 'Email';
            const paySelect = document.getElementById('receipt-payment-method');
            const payLabel = paySelect && paySelect.selectedOptions?.[0] ? paySelect.selectedOptions[0].textContent.trim() : '';
            metaEl.textContent = [modeLabel, payLabel].filter(Boolean).join(', ');
        }
    }

    (function bindTerminalEnhancements() {
        const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
        const searchKbd = document.getElementById('biz-search-kbd');
        if (searchKbd) searchKbd.textContent = isMac ? '⌘K' : 'Ctrl K';

        // Re-sync live preview when payment method or contact mode switches
        document.getElementById('receipt-payment-method')?.addEventListener('change', () => updateTotalPreview());
        document.querySelectorAll('#create-receipt-modal .contact-mode-btn').forEach((btn) => {
            btn.addEventListener('click', () => setTimeout(() => updateTotalPreview(), 0));
        });

        const bizConfirmModal = document.getElementById('biz-confirm-modal');
    const bizConfirmTitle = document.getElementById('biz-confirm-title');
    const bizConfirmMsg = document.getElementById('biz-confirm-message');
    const bizConfirmOkBtn = document.getElementById('biz-confirm-ok-btn');
    const bizConfirmOkLabel = document.getElementById('biz-confirm-ok-label');
    const bizConfirmCancelBtn = document.getElementById('biz-confirm-cancel-btn');
    let bizConfirmResolve = null;
    let bizConfirmRequiresHold = true;
    let bizConfirmCloseTimer = null;

    function finishBizConfirm(result) {
        if (!bizConfirmModal) return;
        const resolve = bizConfirmResolve;
        bizConfirmResolve = null;
        resetHoldToConfirm(bizConfirmOkBtn);
        if (bizConfirmCloseTimer) {
            clearTimeout(bizConfirmCloseTimer);
            bizConfirmCloseTimer = null;
        }
        if (!bizConfirmModal.classList.contains('is-hidden')) {
            bizConfirmModal.classList.add('closing');
            bizConfirmCloseTimer = setTimeout(() => {
                bizConfirmCloseTimer = null;
                bizConfirmModal.classList.add('is-hidden');
                bizConfirmModal.classList.remove('closing');
                bizConfirmModal.setAttribute('aria-hidden', 'true');
                syncBodyModalLock();
            }, 180);
        }
        resolve?.(Boolean(result));
    }

    if (bizConfirmModal) {
        bizConfirmCancelBtn?.addEventListener('click', () => finishBizConfirm(false));
        if (bizConfirmOkBtn) {
            attachHoldToConfirm(bizConfirmOkBtn, {
                duration: 1200,
                labelEl: bizConfirmOkLabel,
                getHintText: () => {
                    const t = bizT();
                    return t.hold_to_confirm_hint || (bizLang() !== 'ru' ? 'Hold 1.2s' : 'Удерживайте 1.2с');
                },
                canStart: () => Boolean(bizConfirmResolve && bizConfirmRequiresHold && !bizConfirmModal.classList.contains('is-hidden')),
                onConfirm: () => finishBizConfirm(true),
            });
            bizConfirmOkBtn.addEventListener('click', () => {
                if (bizConfirmResolve && !bizConfirmRequiresHold) {
                    finishBizConfirm(true);
                }
            });
        }
        bizConfirmModal.addEventListener('click', (e) => {
            if (e.target === bizConfirmModal || e.target.classList.contains('modal-backdrop')) finishBizConfirm(false);
        });
        attachModalA11y(bizConfirmModal, { mode: 'hidden', onClose: () => finishBizConfirm(false) });
    }

    window.valuonConfirm = ({ title, message, confirmLabel, cancelLabel, danger = false, hold = danger } = {}) => {
        if (!bizConfirmModal) {
            return Promise.resolve(typeof window.confirm === 'function' ? window.confirm(message || title || '') : true);
        }
        if (bizConfirmResolve) {
            const prevResolve = bizConfirmResolve;
            bizConfirmResolve = null;
            prevResolve(false);
        }
        if (bizConfirmCloseTimer) {
            clearTimeout(bizConfirmCloseTimer);
            bizConfirmCloseTimer = null;
        }
        resetHoldToConfirm(bizConfirmOkBtn);
        bizConfirmRequiresHold = Boolean(hold);
        const isRu = bizLang() === 'ru';
        const t = bizT();
        if (bizConfirmTitle) bizConfirmTitle.textContent = title || (isRu ? 'Подтвердите действие' : 'Confirm action');
        if (bizConfirmMsg) bizConfirmMsg.textContent = message || '';
        if (bizConfirmCancelBtn) bizConfirmCancelBtn.textContent = cancelLabel || (isRu ? 'Отмена' : 'Cancel');
        if (bizConfirmOkBtn) {
            const baseLabel = confirmLabel || (isRu ? 'Продолжить' : 'Continue');
            const holdHint = t.hold_to_confirm_hint || (isRu ? 'Удерживайте 1.2с' : 'Hold 1.2s');
            const labelTarget = bizConfirmOkLabel || bizConfirmOkBtn;
            labelTarget.textContent = bizConfirmRequiresHold ? `${baseLabel} · ${holdHint}` : baseLabel;
            bizConfirmOkBtn.classList.toggle('btn-danger', Boolean(danger));
            bizConfirmOkBtn.classList.toggle('btn-primary', !danger);
            bizConfirmOkBtn.classList.toggle('btn-hold-confirm', bizConfirmRequiresHold);
        }
        bizConfirmModal.classList.remove('closing', 'is-hidden');
        bizConfirmModal.setAttribute('aria-hidden', 'false');
        document.documentElement.classList.add('modal-open');
        requestAnimationFrame(() => bizConfirmCancelBtn?.focus?.());
        return new Promise((resolve) => {
            bizConfirmResolve = resolve;
        });
    };

    // Global shortcuts: Cmd/Ctrl+K -> search receipts; N -> Create Receipt; Q -> Quick POS; V -> Verify Receipt; ? -> Shortcuts popover (EN & RU layouts)
        const isAnyModalVisible = () => Array.from(document.querySelectorAll('.modal-overlay')).some((el) => {
            if (el.classList.contains('is-hidden')) return false;
            const st = window.getComputedStyle(el);
            return st.display !== 'none' && st.visibility !== 'hidden' && parseFloat(st.opacity || '1') > 0;
        });

        const shortcutsDock = document.getElementById('biz-shortcuts-dock');
        const shortcutsTrigger = document.getElementById('biz-shortcuts-trigger');
        const shortcutsPopover = document.getElementById('biz-shortcuts-popover');
        if (shortcutsPopover) {
            const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
            shortcutsPopover.querySelectorAll('[data-mod-key]').forEach((el) => {
                el.textContent = isMac ? '⌘' : 'Ctrl';
            });
        }

        const setShortcutsOpen = (open) => {
            if (!shortcutsPopover || !shortcutsTrigger) return;
            const next = Boolean(open);
            shortcutsPopover.classList.toggle('is-hidden', !next);
            shortcutsPopover.setAttribute('aria-hidden', next ? 'false' : 'true');
            shortcutsTrigger.setAttribute('aria-expanded', next ? 'true' : 'false');
            shortcutsDock?.classList.toggle('is-open', next);
        };

        shortcutsTrigger?.addEventListener('click', (e) => {
            e.stopPropagation();
            const isOpen = shortcutsPopover && !shortcutsPopover.classList.contains('is-hidden');
            setShortcutsOpen(!isOpen);
        });

        document.addEventListener('click', (e) => {
            if (!shortcutsPopover || shortcutsPopover.classList.contains('is-hidden')) return;
            if (shortcutsDock && shortcutsDock.contains(e.target)) return;
            setShortcutsOpen(false);
        });

        document.addEventListener('keydown', (e) => {
            const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
            const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable;
            const modalOpen = isAnyModalVisible();
            const quickPosActive = Boolean(document.getElementById('quick-pos-view')?.classList.contains('is-active'));

            if (e.key === 'Escape' && shortcutsPopover && !shortcutsPopover.classList.contains('is-hidden')) {
                e.preventDefault();
                setShortcutsOpen(false);
                return;
            }

            if (!isTyping && !modalOpen && !e.metaKey && !e.ctrlKey && !e.altKey && (e.key === '?' || (e.shiftKey && e.code === 'Slash'))) {
                if (shortcutsPopover && shortcutsDock && window.getComputedStyle(shortcutsDock).display !== 'none') {
                    e.preventDefault();
                    setShortcutsOpen(shortcutsPopover.classList.contains('is-hidden'));
                }
                return;
            }

            if ((e.metaKey || e.ctrlKey) && (e.code === 'KeyK' || String(e.key).toLowerCase() === 'k')) {
                if (modalOpen || quickPosActive) return;
                const searchInput = document.getElementById('receipt-search-input');
                if (!searchInput) return;
                e.preventDefault();
                setShortcutsOpen(false);
                const rect = searchInput.getBoundingClientRect();
                if (rect.top < 0 || rect.bottom > window.innerHeight) {
                    searchInput.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                }
                searchInput.focus({ preventScroll: true });
                searchInput.select?.();
                return;
            }

            if (isTyping || modalOpen || quickPosActive || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;

            if (e.code === 'KeyN' || String(e.key).toLowerCase() === 'n') {
                const openBtn = document.getElementById('open-create-receipt-btn');
                if (openBtn && !openBtn.disabled && openBtn.offsetParent !== null) {
                    e.preventDefault();
                    setShortcutsOpen(false);
                    openBtn.click();
                }
                return;
            }

            if (e.code === 'KeyQ' || String(e.key).toLowerCase() === 'q') {
                const qposBtn = document.getElementById('open-quick-pos-btn');
                if (qposBtn && !qposBtn.disabled && qposBtn.offsetParent !== null) {
                    e.preventDefault();
                    setShortcutsOpen(false);
                    qposBtn.click();
                }
                return;
            }

            if (e.code === 'KeyV' || String(e.key).toLowerCase() === 'v') {
                const verifyBtn = document.getElementById('open-verify-receipt-btn') || document.querySelector('#shop-dashboard-view .verify-btn');
                if (verifyBtn && verifyBtn.offsetParent !== null) {
                    e.preventDefault();
                    setShortcutsOpen(false);
                    verifyBtn.click();
                }
            }
        });
    })();

    function syncRowSplitSerialHint(row) {
        if (!row) return;
        const btn = row.querySelector('[data-split-serial-btn]');
        if (!btn) return;
        const rawQty = Math.floor(Number(row.querySelector('[data-field="qty"]')?.value || 0));
        const serialInput = row.querySelector('[data-field="serial_number"]');
        const hasSerialOrFocus = Boolean(serialInput && (serialInput.value.trim().length > 0 || document.activeElement === serialInput));
        const shouldShow = rawQty >= 2 && rawQty <= 20 && hasSerialOrFocus;
        btn.classList.toggle('is-hidden', !shouldShow);
        if (shouldShow) {
            const t = bizT();
            const tpl = t.btn_split_serial_rows || (bizLang() !== 'ru' ? 'Split into {n} rows (1 each)' : 'Разбить на {n} строк по 1 шт.');
            btn.innerHTML = `<i class="fa-solid fa-layer-group" aria-hidden="true"></i> <span>${escapeHtml(tpl.replace('{n}', String(rawQty)))}</span>`;
        }
    }

    function splitRowByQty(row) {
        if (!row || !itemsList) return;
        const qtyInput = row.querySelector('[data-field="qty"]');
        const count = Math.floor(Number(qtyInput?.value || 0));
        if (!Number.isFinite(count) || count < 2 || count > 20) return;

        const kind = row.querySelector('[data-field="item_kind"]')?.value === 'service' ? 'service' : 'product';
        const itemName = row.querySelector('[data-field="item_name"]')?.value || '';
        const priceVal = row.querySelector('[data-field="price"]')?.value || '';
        const vatVal = row.querySelector('[data-field="vat_rate"]')?.value || '';
        const catalogPrice = getCatalogLinePrice(row);
        const wUnit = row.querySelector('[data-field="warranty_unit"]')?.value === 'days' ? 'days' : 'months';
        const wVal = row.querySelector('[data-field="warranty_months"]')?.value || '';
        const discVal = row.querySelector('[data-field="discount"]')?.value || '';
        const catVal = row.querySelector('[data-field="category"]')?.value || '';
        const rawSerial = (row.querySelector('[data-field="serial_number"]')?.value || '').trim();
        const serialParts = rawSerial
            ? rawSerial.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean)
            : [];

        if (qtyInput) qtyInput.value = '1';
        const firstSerialInput = row.querySelector('[data-field="serial_number"]');
        if (firstSerialInput) firstSerialInput.value = serialParts[0] || '';
        syncRowSplitSerialHint(row);

        let insertAfter = row;
        let secondRowSerialInput = null;
        for (let i = 1; i < count; i++) {
            addItemRow(false, { scroll: false });
            const newRow = itemsList.lastElementChild;
            if (!newRow) break;
            if (insertAfter.nextSibling !== newRow) {
                itemsList.insertBefore(newRow, insertAfter.nextSibling);
            }
            setRowItemKind(newRow, kind);
            const nameEl = newRow.querySelector('[data-field="item_name"]');
            if (nameEl) nameEl.value = itemName;
            const qEl = newRow.querySelector('[data-field="qty"]');
            if (qEl) qEl.value = '1';
            const pEl = newRow.querySelector('[data-field="price"]');
            if (pEl) pEl.value = priceVal;
            const vEl = newRow.querySelector('[data-field="vat_rate"]');
            if (vEl) vEl.value = vatVal;
            if (catalogPrice) catalogLinePrices.set(newRow, catalogPrice);
            setRowWarrantyUnit(newRow, wUnit);
            const wEl = newRow.querySelector('[data-field="warranty_months"]');
            if (wEl) wEl.value = wVal;
            syncRowWarrantyChips(newRow);
            const dEl = newRow.querySelector('[data-field="discount"]');
            if (dEl) dEl.value = discVal;
            const cEl = newRow.querySelector('[data-field="category"]');
            if (cEl) {
                cEl.value = catVal;
                if (cEl._cs) cEl._cs.refresh();
            }
            const sEl = newRow.querySelector('[data-field="serial_number"]');
            if (sEl) {
                sEl.value = serialParts[i] || '';
                if (i === 1) secondRowSerialInput = sEl;
            }
            insertAfter = newRow;
        }

        haptic('selection');
        updateRemoveButtonsState();
        renumberRows();
        updateTotalPreview();
        scheduleDraftSave();
        if (secondRowSerialInput && window.innerWidth > 768) {
            secondRowSerialInput.focus();
        }
    }

    itemsList?.addEventListener('input', (e) => {
        updateTotalPreview();
        const row = e.target?.closest?.('[data-item-row]');
        if (row && (e.target.matches('[data-field="qty"]') || e.target.matches('[data-field="serial_number"]'))) {
            syncRowSplitSerialHint(row);
        }
    });
    itemsList?.addEventListener('focusin', (e) => {
        if (e.target?.matches?.('[data-field="serial_number"]')) {
            syncRowSplitSerialHint(e.target.closest('[data-item-row]'));
        }
    });
    itemsList?.addEventListener('focusout', (e) => {
        if (e.target?.matches?.('[data-field="serial_number"]')) {
            const row = e.target.closest('[data-item-row]');
            setTimeout(() => syncRowSplitSerialHint(row), 120);
        }
    });
    addItemBtn?.addEventListener('click', () => {
        addItemRow(true, { scroll: true });
    });
    let receiptRowDeleteConfirmBtn = null;
    let receiptRowDeleteConfirmTimer = null;

    function resetReceiptRowDeleteConfirm() {
        if (receiptRowDeleteConfirmTimer) {
            clearTimeout(receiptRowDeleteConfirmTimer);
            receiptRowDeleteConfirmTimer = null;
        }
        if (receiptRowDeleteConfirmBtn) {
            receiptRowDeleteConfirmBtn.classList.remove('is-confirming');
            receiptRowDeleteConfirmBtn.innerHTML = '<i class="fa-solid fa-trash"></i>';
            receiptRowDeleteConfirmBtn = null;
        }
    }

    itemsList?.addEventListener('click', (e) => {
        const splitBtn = e.target.closest('[data-split-serial-btn]');
        if (splitBtn) {
            e.preventDefault();
            splitRowByQty(splitBtn.closest('[data-item-row]'));
            return;
        }
        const unitBtn = e.target.closest('.item-warranty .warranty-unit-btn');
        if (unitBtn) {
            e.preventDefault();
            const row = unitBtn.closest('[data-item-row]');
            if (row) {
                setRowWarrantyUnit(row, unitBtn.dataset.unit === 'days' ? 'days' : 'months');
                syncRowWarrantyChips(row);
                const input = row.querySelector('[data-field="warranty_months"]');
                input?.dispatchEvent(new Event('change', { bubbles: true }));
            }
            return;
        }

        const chip = e.target.closest('.warranty-chip');
        if (chip) {
            e.preventDefault();
            const row = chip.closest('[data-item-row]');
            const group = chip.closest('.item-warranty') || chip.closest('.input-group');
            const input = group?.querySelector('[data-field="warranty_months"]');
            if (input) {
                const chipUnit = chip.dataset.unit === 'days' ? 'days' : 'months';
                const chipVal = chipUnit === 'days' ? (chip.dataset.days || '0') : (chip.dataset.months || '0');
                if (row) setRowWarrantyUnit(row, chipUnit);
                input.value = chipVal;
                if (row) syncRowWarrantyChips(row);
                input.dispatchEvent(new Event('input', { bubbles: true }));
                input.dispatchEvent(new Event('change', { bubbles: true }));
            }
            return;
        }

        const btn = e.target.closest('.btn-remove-item');
        if (!btn) return;
        const row = btn.closest('[data-item-row]');
        if (!row || row.classList.contains('is-removing')) return;
        if (itemsList.querySelectorAll('[data-item-row]').length <= 1) return;

        const hasRowContent = Boolean(
            String(row.querySelector('[data-field="item_name"]')?.value || '').trim()
            || String(row.querySelector('[data-field="price"]')?.value || '').trim()
        );
        if (hasRowContent && receiptRowDeleteConfirmBtn !== btn) {
            resetReceiptRowDeleteConfirm();
            receiptRowDeleteConfirmBtn = btn;
            const lang = bizLang();
            btn.classList.add('is-confirming');
            btn.innerHTML = `<i class="fa-solid fa-trash"></i><span>${escapeHtml(window.t('ui_delete'))}</span>`;
            receiptRowDeleteConfirmTimer = setTimeout(resetReceiptRowDeleteConfirm, 3000);
            return;
        }
        resetReceiptRowDeleteConfirm();

        // Замеряем реальную высоту строки, чтобы плавно схлопнуть именно её,
        // а не дёргать layout скачком — остальные позиции при этом сами
        // плавно "подтягиваются" вверх благодаря transition на max-height.
        const measuredHeight = row.getBoundingClientRect().height;
        row.style.maxHeight = measuredHeight + 'px';
        row.style.overflow = 'hidden';
        // Форсируем reflow, чтобы браузер зафиксировал стартовую высоту
        // перед тем как мы анимируем её в 0.
        // eslint-disable-next-line no-unused-expressions
        row.offsetHeight;

        row.classList.add('is-removing');

        let settled = false;
        const finishRemoval = () => {
            if (settled) return;
            settled = true;
            row.removeEventListener('transitionend', onTransitionEnd);
            row.remove();
            updateRemoveButtonsState();
            renumberRows();
            updateTotalPreview();
        };
        const onTransitionEnd = (ev) => {
            if (ev.target !== row || ev.propertyName !== 'max-height') return;
            finishRemoval();
        };
        row.addEventListener('transitionend', onTransitionEnd);
        // Фолбэк на случай если transitionend не сработает (например вкладка
        // была в фоне и анимации были заморожены браузером).
        setTimeout(finishRemoval, 360);

        requestAnimationFrame(() => {
            requestAnimationFrame(() => {
                row.style.maxHeight = '0px';
                row.classList.add('collapsed');
            });
        });
    });

    // --- Валидация в реальном времени -----------------------------

    function bizLang() {
        return (window.getValuonLang ? window.getValuonLang() : 'en');
    }
    function bizT() {
        return window.businessTranslations?.[bizLang()] || {};
    }

    function setFieldError(groupEl, errorEl, message) {
        if (!groupEl || !errorEl) return;
        if (message) {
            groupEl.classList.add('is-invalid');
            errorEl.textContent = message;
        } else {
            groupEl.classList.remove('is-invalid');
            errorEl.textContent = '';
        }
    }

    function validateCustomerContactField(showError) {
        if (contactMode === 'qr' || contactMode === 'pass') {
            setFieldError(emailGroup, emailErrorEl, '');
            return true;
        }
        const t = bizT();
        if (contactMode === 'phone') {
            const raw = phoneInput?.value.trim() || '';
            if (!raw) {
                if (showError) setFieldError(emailGroup, emailErrorEl, t.error_phone_required || (bizLang() !== 'ru' ? 'Enter customer phone number' : 'Введите номер телефона покупателя'));
                return false;
            }
            const normalized = normalizePhone(phoneCountrySelect?.value, raw);
            if (!normalized) {
                if (showError) setFieldError(emailGroup, emailErrorEl, t.error_phone_invalid || (bizLang() !== 'ru' ? 'Invalid phone number format' : 'Некорректный формат номера телефона'));
                return false;
            }
            setFieldError(emailGroup, emailErrorEl, '');
            return true;
        }

        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        const value = emailInput?.value.trim() || '';
        if (!value) {
            if (showError) setFieldError(emailGroup, emailErrorEl, t.error_email_required || (bizLang() !== 'ru' ? 'Enter customer email' : 'Введите email покупателя'));
            return false;
        }
        if (!emailRegex.test(value)) {
            if (showError) setFieldError(emailGroup, emailErrorEl, t.error_email_invalid || (bizLang() !== 'ru' ? 'Invalid email format' : 'Некорректный формат email'));
            return false;
        }
        setFieldError(emailGroup, emailErrorEl, '');
        return true;
    }

    function validateEmailField(showError) {
        return validateCustomerContactField(showError);
    }

    function validateItemRow(row, showError) {
        if (!row) return true;
        const errorEl = row.querySelector('[data-item-error]');
        const nameInput = row.querySelector('[data-field="item_name"]');
        const qtyInput = row.querySelector('[data-field="qty"]');
        const priceInput = row.querySelector('[data-field="price"]');
        const vatInput = row.querySelector('[data-field="vat_rate"]');
        const discountInput = row.querySelector('[data-field="discount"]');
        const warrantyInput = row.querySelector('[data-field="warranty_months"]');
        const t = bizT();
        const isEn = bizLang() !== 'ru';

        const name = nameInput?.value.trim() || '';
        const qtyRaw = qtyInput?.value.trim() || '';
        const qty = Number(qtyRaw);
        const priceRaw = priceInput?.value.trim() || '';
        const price = getCatalogLinePrice(row)?.price ?? Number(priceRaw);
        const vatRaw = vatInput?.value.trim() || '';
        const vat = vatRaw === '' ? 0 : Number(vatRaw);
        const discountRaw = discountInput?.value.trim() || '';
        const discount = discountRaw === '' ? 0 : Number(discountRaw);
        const warrantyUnit = row.querySelector('[data-field="warranty_unit"]')?.value === 'days' ? 'days' : 'months';
        const maxWarranty = warrantyUnit === 'days' ? 3650 : 1200;
        const warrantyRaw = warrantyInput?.value.trim() || '';
        const warranty = warrantyRaw === '' ? 0 : Number(warrantyRaw);

        let message = '';
        if (!name) {
            message = t.error_item_name || (isEn ? 'Enter a product name' : 'Укажите название товара');
        } else if (name.length > 200) {
            message = window.t('ui_product_name_must_be_200_characters');
        } else if (qtyRaw === '' || !Number.isInteger(qty) || qty < 1 || qty > 10000) {
            message = qty > 10000
                ? (window.t('ui_quantity_cannot_exceed_10_000'))
                : (t.error_item_qty || (isEn ? 'Quantity must be a whole number of at least 1' : 'Количество должно быть целым числом не меньше 1'));
        } else if (priceRaw === '' || !Number.isFinite(price) || price < 0 || price > 10000000) {
            message = price > 10000000
                ? (window.t('ui_price_cannot_exceed_10_000_000'))
                : (t.error_item_price || (isEn ? 'Enter a valid price (0 or more)' : 'Укажите корректную цену (не меньше 0)'));
        } else if (!Number.isFinite(vat) || vat < 0 || vat > 100) {
            message = t.error_item_vat || (isEn ? 'Tax rate must be between 0 and 100%' : 'Ставка налога должна быть от 0 до 100%');
        } else if (!Number.isFinite(discount) || discount < 0 || discount > 100) {
            message = t.error_item_discount || (isEn ? 'Discount must be between 0 and 100%' : 'Скидка должна быть от 0 до 100%');
        } else if (!Number.isInteger(warranty) || warranty < 0 || warranty > maxWarranty) {
            message = warrantyUnit === 'days'
                ? (t.error_item_warranty_days || (isEn ? 'Warranty must be between 0 and 3650 days' : 'Гарантия должна быть целым числом от 0 до 3650 дн.'))
                : (t.error_item_warranty || (isEn ? 'Warranty must be between 0 and 1200 months' : 'Гарантия должна быть целым числом от 0 до 1200 мес.'));
        }

        if (message) {
            if (showError) {
                row.classList.add('is-invalid');
                if (errorEl) errorEl.textContent = message;
            }
            return false;
        }
        row.classList.remove('is-invalid');
        if (errorEl) errorEl.textContent = '';
        return true;
    }

    function validateAllItemRows(showError) {
        if (!itemsList) return true;
        const rows = [...itemsList.querySelectorAll('[data-item-row]')];
        let allValid = true;
        rows.forEach((row) => {
            if (!validateItemRow(row, showError)) allValid = false;
        });
        return allValid;
    }

    function clearAllValidationState() {
        setFieldError(emailGroup, emailErrorEl, '');
        itemsList?.querySelectorAll('[data-item-row]').forEach((row) => {
            row.classList.remove('is-invalid');
            const err = row.querySelector('[data-item-error]');
            if (err) err.textContent = '';
        });
    }

    emailInput?.addEventListener('blur', () => {
        if (contactMode === 'email') validateCustomerContactField(true);
        setTimeout(hideAutocomplete, 120);
    });
    emailInput?.addEventListener('input', () => {
        if (emailGroup?.classList.contains('is-invalid')) validateCustomerContactField(true);
        renderAutocomplete();
    });
    emailInput?.addEventListener('focus', () => {
        renderAutocomplete();
    });

    phoneInput?.addEventListener('blur', () => {
        if (contactMode === 'phone') validateCustomerContactField(true);
        setTimeout(hideAutocomplete, 120);
    });
    phoneInput?.addEventListener('focus', () => {
        renderPhoneAutocomplete();
    });

    itemsList?.addEventListener('focusout', (e) => {
        const row = e.target.closest?.('[data-item-row]');
        if (!row) return;
        if (e.relatedTarget && row.contains(e.relatedTarget)) return;
        validateItemRow(row, true);
    });
    itemsList?.addEventListener('input', (e) => {
        if (e.target.matches('[data-field="warranty_months"]')) {
            const row = e.target.closest?.('[data-item-row]');
            if (row) syncRowWarrantyChips(row);
        }
        const row = e.target.closest?.('[data-item-row]');
        if (row && row.classList.contains('is-invalid')) validateItemRow(row, true);
        updateSubmitLabel();
    });

    // --- Автокомплит клиента ---------------------------------------

    async function loadCustomerHistory() {
        if (!currentShop) return { emails: [], phones: [] };
        if (customerHistory) return customerHistory;
        if (customerHistoryPromise) return customerHistoryPromise;
        customerHistoryPromise = (async () => {
            let res = await client
                .from('business_receipts')
                .select('customer_email, customer_phone, status')
                .eq('shop_id', currentShop.id)
                .order('created_at', { ascending: false })
                .limit(200);
            if (res.error && res.error.code === '42703') {
                res = await client
                    .from('business_receipts')
                    .select('customer_email, status')
                    .eq('shop_id', currentShop.id)
                    .order('created_at', { ascending: false })
                    .limit(200);
            }
            if (res.error || !res.data) {
                customerHistory = { emails: [], phones: [] };
                return customerHistory;
            }
            const seenEmails = new Map();
            const seenPhones = new Map();
            res.data.forEach((r) => {
                const cleanCustEmail = r.customer_email && !/@telegram\.valuon\.local$/i.test(r.customer_email) ? r.customer_email : '';
                if (cleanCustEmail && !seenEmails.has(cleanCustEmail)) {
                    seenEmails.set(cleanCustEmail, r.status);
                }
                if (r.customer_phone && !seenPhones.has(r.customer_phone)) {
                    seenPhones.set(r.customer_phone, { status: r.status, email: cleanCustEmail });
                }
            });
            customerHistory = {
                emails: [...seenEmails.entries()].map(([email, status]) => ({ email, status })),
                phones: [...seenPhones.entries()].map(([phone, meta]) => ({ phone, status: meta.status, email: meta.email }))
            };
            return customerHistory;
        })().catch(() => {
            customerHistory = { emails: [], phones: [] };
            return customerHistory;
        });
        return customerHistoryPromise;
    }

    function hideAutocomplete() {
        if (autocompleteEl) {
            autocompleteEl.classList.add('is-hidden');
            autocompleteEl.innerHTML = '';
        }
        if (phoneAutocompleteEl) {
            phoneAutocompleteEl.classList.add('is-hidden');
            phoneAutocompleteEl.innerHTML = '';
        }
    }

    async function renderAutocomplete() {
        if (!autocompleteEl || !emailInput || contactMode !== 'email') return;
        const query = emailInput.value.trim().toLowerCase();
        if (!query) { hideAutocomplete(); return; }
        const history = await loadCustomerHistory();
        if (emailInput.value.trim().toLowerCase() !== query) return;
        const matches = (history?.emails || [])
            .filter((c) => c.email.toLowerCase().includes(query) && c.email.toLowerCase() !== query)
            .slice(0, 5);
        if (matches.length === 0) { hideAutocomplete(); return; }
        autocompleteEl.innerHTML = matches.map((c) => (
            `<li role="option" data-email="${escapeHtml(c.email)}">
                <i class="fa-regular fa-user" aria-hidden="true"></i>
                <span>${escapeHtml(c.email)}</span>
                ${c.status === 'verified' ? '<i class="fa-solid fa-circle-check autocomplete-verified" aria-hidden="true"></i>' : ''}
            </li>`
        )).join('');
        autocompleteEl.classList.remove('is-hidden');
    }

    async function renderPhoneAutocomplete() {
        if (!phoneAutocompleteEl || !phoneInput || contactMode !== 'phone') return;
        const raw = phoneInput.value.trim();
        const digits = phoneDigitsKey(raw);
        if (digits.length < 2) { hideAutocomplete(); return; }
        const history = await loadCustomerHistory();
        if (phoneInput.value.trim() !== raw) return;
        const currentNorm = normalizePhone(phoneCountrySelect?.value, raw);
        const matches = (history?.phones || [])
            .filter((c) => {
                if (currentNorm && c.phone === currentNorm) return false;
                return phoneDigitsKey(c.phone).includes(digits);
            })
            .slice(0, 5);
        if (matches.length === 0) { hideAutocomplete(); return; }
        phoneAutocompleteEl.innerHTML = matches.map((c) => {
            const label = formatPhoneDisplay(c.phone);
            const subEmail = c.email ? `<span class="autocomplete-sub">${escapeHtml(c.email)}</span>` : '';
            return `<li role="option" data-phone="${escapeHtml(c.phone)}">
                <i class="fa-solid fa-phone" aria-hidden="true"></i>
                <span class="autocomplete-main">
                    <span class="autocomplete-primary">${escapeHtml(label)}</span>
                    ${subEmail}
                </span>
                ${c.status === 'verified' ? '<i class="fa-solid fa-circle-check autocomplete-verified" aria-hidden="true"></i>' : ''}
            </li>`;
        }).join('');
        phoneAutocompleteEl.classList.remove('is-hidden');
    }

    function selectEmailAutocompleteItem(item) {
        if (!item || !emailInput) return;
        emailInput.value = item.dataset.email;
        hideAutocomplete();
        validateCustomerContactField(false);
        emailInput.focus();
    }

    function selectPhoneAutocompleteItem(item) {
        if (!item || !phoneInput) return;
        if (bizPhonePair) {
            bizPhonePair.setFromE164(item.dataset.phone, getDefaultBizCountry());
        } else {
            const parts = splitPhone(item.dataset.phone, getDefaultBizCountry());
            if (phoneCountrySelect && parts.code) {
                phoneCountrySelect.value = parts.code;
                if (typeof CustomSelect !== 'undefined' && phoneCountrySelect._cs) {
                    phoneCountrySelect._cs.refresh();
                }
            }
            phoneInput.value = parts.local;
        }
        hideAutocomplete();
        validateCustomerContactField(false);
        phoneInput.focus();
    }

    function attachAutocompleteKeyboard(inputEl, listEl, onSelect) {
        if (!inputEl || !listEl) return;
        inputEl.addEventListener('keydown', (e) => {
            if (listEl.classList.contains('is-hidden')) return;
            const items = Array.from(listEl.querySelectorAll('li[role="option"]'));
            if (items.length === 0) return;

            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                const currentIdx = items.findIndex((li) => li.classList.contains('is-active'));
                const delta = e.key === 'ArrowDown' ? 1 : -1;
                const nextIdx = currentIdx === -1
                    ? (delta > 0 ? 0 : items.length - 1)
                    : (currentIdx + delta + items.length) % items.length;
                items.forEach((li, idx) => li.classList.toggle('is-active', idx === nextIdx));
                items[nextIdx].scrollIntoView({ block: 'nearest' });
            } else if (e.key === 'Enter') {
                const activeItem = listEl.querySelector('li[role="option"].is-active');
                if (activeItem) {
                    e.preventDefault();
                    onSelect(activeItem);
                }
            } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                hideAutocomplete();
            }
        });
    }

    autocompleteEl?.addEventListener('mousedown', (e) => {
        const item = e.target.closest('[data-email]');
        if (!item) return;
        e.preventDefault();
        selectEmailAutocompleteItem(item);
    });

    phoneAutocompleteEl?.addEventListener('mousedown', (e) => {
        const item = e.target.closest('[data-phone]');
        if (!item) return;
        e.preventDefault();
        selectPhoneAutocompleteItem(item);
    });

    attachAutocompleteKeyboard(emailInput, autocompleteEl, selectEmailAutocompleteItem);
    attachAutocompleteKeyboard(phoneInput, phoneAutocompleteEl, selectPhoneAutocompleteItem);

    document.addEventListener('click', (e) => {
        const emailOpen = autocompleteEl && !autocompleteEl.classList.contains('is-hidden');
        const phoneOpen = phoneAutocompleteEl && !phoneAutocompleteEl.classList.contains('is-hidden');
        if (!emailOpen && !phoneOpen) return;
        if (
            e.target === emailInput ||
            e.target === phoneInput ||
            autocompleteEl?.contains(e.target) ||
            phoneAutocompleteEl?.contains(e.target)
        ) return;
        hideAutocomplete();
    });

    // --- Динамическая сумма на кнопке отправки ----------------------

    function updateSubmitLabel() {
        if (!submitLabelEl) return;
        const t = bizT();
        const base = contactMode === 'pass' ? window.t('vp_scan') : t.issue_receipt_submit || (bizLang() !== 'ru' ? 'Issue Receipt' : 'Выписать чек');
        const gross = calculateReceiptTotals(readItemRows()).grossTotal;
        submitLabelEl.textContent = gross > 0 ? `${base} — ${fmtMoney(gross)}` : base;
    }

    // --- Экран успеха -------------------------------------------------
    let walkinClaimChannel = null;
    let walkinPollTimer = null;

    function cleanupWalkinClaimChannel() {
        if (walkinPollTimer) {
            clearInterval(walkinPollTimer);
            walkinPollTimer = null;
        }
        if (walkinClaimChannel) {
            try { client.removeChannel(walkinClaimChannel); } catch (_) { /* ignore */ }
            walkinClaimChannel = null;
        }
        window.ValuonIsland?.dismiss('walkin');
    }

    function watchWalkinClaim(receiptData, badgeEl, textEl, expiryNoteEl, onClaimed) {
        cleanupWalkinClaimChannel();
        if (!badgeEl || !textEl) return;
        const isWalkInUnclaimed = Boolean(receiptData?.claim_token && !receiptData?.customer_user_id);
        if (!isWalkInUnclaimed) {
            badgeEl.classList.add('is-hidden');
            badgeEl.classList.remove('is-claimed');
            expiryNoteEl?.classList.add('is-hidden');
            return;
        }
        const t = bizT();
        badgeEl.classList.remove('is-hidden', 'is-claimed');
        textEl.setAttribute('data-i18n', 'walkin_waiting_scan');
        textEl.textContent = t.walkin_waiting_scan || (bizLang() !== 'ru' ? 'Waiting for scan…' : 'Ожидает сканирования…');
        if (expiryNoteEl) {
            expiryNoteEl.textContent = t.walkin_expiry_note || (bizLang() !== 'ru' ? 'Can be linked to an account within 7 days' : 'Привязать к аккаунту можно в течение 7 дней');
            expiryNoteEl.classList.remove('is-hidden');
        }

        if (!receiptData.id) return;

        const walkinNum = receiptData.receipt_number
            ? `#RCP-${receiptData.receipt_number}`
            : `#${String(receiptData.id).slice(0, 8).toUpperCase()}`;
        window.ValuonIsland?.start('walkin', {
            text: window.t('issue_wait', { n: walkinNum }),
            icon: 'dot',
            priority: 12,
        });

        let handled = false;
        const handleClaimed = (row) => {
            if (handled) return;
            handled = true;
            const curT = bizT();
            const curLang = bizLang();
            badgeEl.classList.add('is-claimed');
            textEl.setAttribute('data-i18n', 'walkin_claimed_live');
            textEl.textContent = curT.walkin_claimed_live || (curLang !== 'ru' ? 'Customer claimed receipt' : 'Покупатель забрал чек');
            expiryNoteEl?.classList.add('is-hidden');
            haptic([10, 35, 16]);
            cleanupWalkinClaimChannel();

            const num = receiptData.receipt_number
                ? `#RCP-${receiptData.receipt_number}`
                : `#${String(receiptData.id).slice(0, 8).toUpperCase()}`;
            window.ValuonIsland?.done('walkin', window.t('issue_received', { n: num }));
            const toastTpl = curT.walkin_claimed_toast || (curLang !== 'ru' ? 'Receipt {num} linked to customer!' : 'Чек {num} привязан к аккаунту покупателя!');
            window.showToast?.(toastTpl.replace('{num}', num), 'success');

            if (typeof onClaimed === 'function') onClaimed(row);
        };

        // 1. Live Realtime subscription
        if (typeof client?.channel === 'function') {
            try {
                walkinClaimChannel = client
                    .channel(`walkin-claim-${receiptData.id}`)
                    .on(
                        'postgres_changes',
                        {
                            event: 'UPDATE',
                            schema: 'public',
                            table: 'business_receipts',
                            filter: `id=eq.${receiptData.id}`
                        },
                        (payload) => {
                            const row = payload?.new;
                            if (row && (row.customer_user_id || row.status === 'verified')) {
                                handleClaimed(row);
                            }
                        }
                    )
                    .subscribe();
            } catch (err) {
                logError('biz:walkinRealtime', err);
            }
        }

        // 2. Lightweight fallback poll every 2.5s while modal is open (in case WebSocket is blocked/delayed)
        walkinPollTimer = setInterval(async () => {
            if (handled) {
                cleanupWalkinClaimChannel();
                return;
            }
            try {
                const { data: fresh } = await client
                    .from('business_receipts')
                    .select('status, customer_user_id, customer_email')
                    .eq('id', receiptData.id)
                    .maybeSingle();
                if (fresh && (fresh.customer_user_id || fresh.status === 'verified')) {
                    handleClaimed(fresh);
                }
            } catch (_) { /* ignore transient poll errors */ }
        }, 2500);
    }

    let shareQrRenderSeq = 0;

    function buildReceiptVerifyUrl(receiptData, { includeClaim = true } = {}) {
        if (!receiptData) return null;
        const origin = (typeof window !== 'undefined' && window.location?.origin) ? window.location.origin : 'https://valuon.online';
        const isLocal = typeof window !== 'undefined' && (window.location?.hostname === 'localhost' || window.location?.hostname === '127.0.0.1');
        const hasClaim = includeClaim && Boolean(receiptData.claim_token && !receiptData.customer_user_id);
        if (receiptData.short_code) {
            const claimHash = hasClaim ? `#c=${encodeURIComponent(receiptData.claim_token)}` : '';
            return isLocal
                ? `${origin}/verify.html?r=${encodeURIComponent(receiptData.short_code)}${claimHash}`
                : `${origin}/r/${encodeURIComponent(receiptData.short_code)}${claimHash}`;
        }
        if (receiptData.fiscal_hash) {
            const verifyPath = isLocal ? '/verify.html' : '/verify';
            const claimSuffix = hasClaim ? `&claim=${encodeURIComponent(receiptData.claim_token)}` : '';
            return `${origin}${verifyPath}#sig=${encodeURIComponent(receiptData.fiscal_hash)}${claimSuffix}`;
        }
        return null;
    }

    function buildReceiptSharePayload(receiptData) {
        if (!receiptData) return null;
        let verifyUrl = buildReceiptVerifyUrl(receiptData, { includeClaim: true });
        if (!verifyUrl) {
            try {
                if (_receiptGenMod) {
                    const { data: qrData } = _receiptGenMod.buildQrPayload({
                        ...receiptData,
                        tax_id: currentShop?.tax_id,
                        shop_id: receiptData.shop_id || currentShop?.id
                    });
                    if (qrData && qrData.startsWith('http')) verifyUrl = qrData;
                }
            } catch (_) { /* ignore */ }
        }
        if (!verifyUrl) return null;

        const lang = bizLang();
        const shopName = receiptData.shop_name || currentShop?.shop_name || 'Valuon';
        const num = receiptData.receipt_number ? `#RCP-${receiptData.receipt_number}` : `#${String(receiptData.id || '').slice(0, 8).toUpperCase()}`;
        const currency = receiptData.currency || currentShop?.currency || 'EUR';
        const amountStr = typeof window.formatCurrency === 'function'
            ? window.formatCurrency(parseFloat(receiptData.gross_total) || 0, currency, lang)
            : `${(parseFloat(receiptData.gross_total) || 0).toFixed(2)} ${currency}`;

        const title = `${window.t('issue_title', { n: num })} — ${shopName}`;
        const text = lang !== 'ru'
            ? `Your digital receipt ${num} from ${shopName} (${amountStr}):`
            : `Ваш цифровой чек ${num} от ${shopName} (${amountStr}):`;

        const phoneDigits = String(receiptData.customer_phone || '').replace(/\D/g, '');
        const waBase = phoneDigits.length >= 7 ? `https://wa.me/${phoneDigits}` : 'https://wa.me/';
        const waUrl = `${waBase}?text=${encodeURIComponent(`${text} ${verifyUrl}`)}`;
        const tgUrl = `https://t.me/share/url?url=${encodeURIComponent(verifyUrl)}&text=${encodeURIComponent(text)}`;

        return { verifyUrl, title, text, waUrl, tgUrl };
    }

    async function shareReceiptViaSystemOrCopy(receiptData) {
        const payload = buildReceiptSharePayload(receiptData);
        if (!payload) return;
        const lang = bizLang();
        const t = bizT();
        if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
            try {
                await navigator.share({ title: payload.title, text: payload.text, url: payload.verifyUrl });
                return;
            } catch (err) {
                if (err?.name === 'AbortError') return;
            }
        }
        try {
            await copyTextToClipboard(payload.verifyUrl);
            window.showToast(t.share_link_copied || (lang !== 'ru' ? 'Receipt link copied' : 'Ссылка на чек скопирована'), 'success');
        } catch (_) {
            window.open(payload.waUrl, '_blank', 'noopener,noreferrer');
        }
    }

    async function handleDownloadBizPdf(btn, receipt, shop) {
        if (!receipt || !shop) return;
        if (btn?.disabled) return;
        const origHtml = btn ? btn.innerHTML : '';
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i>';
        }
        try {
            const prep = await prepareReceiptForPdfDownload(currentClient, receipt, shop);
            if (!prep.ok) {
                if (prep.reason === 'items_unloaded') {
                    window.showToast(
                        window.t('pdf_items_temporarily_unavailable'),
                        'warning'
                    );
                }
                return;
            }
            const { downloadReceiptPDF } = await loadReceiptGenerator();
            await downloadReceiptPDF(prep.receipt, shop);
        } catch (err) {
            logError('biz:downloadPdf', err);
            window.showToast(
                window.t('ui_failed_to_generate_receipt_pdf'),
                'error'
            );
        } finally {
            if (btn) {
                btn.innerHTML = origHtml;
                btn.disabled = false;
            }
        }
    }

    document.addEventListener('valuon:lang-applied', () => {
        updateSubmitLabel();
        renderTerminalsWidget();
        renderPosSelect();
        ensureBizPhoneSelect(phoneCountrySelect?.value || getDefaultBizCountry());
        setContactMode(contactMode, { instant: true });
    });

    const stats = {
        total: document.getElementById('total-receipts'),
        pending: document.getElementById('pending-receipts'),
        revenue: document.getElementById('total-revenue'),
        avgReceipt: document.getElementById('avg-receipt')
    };
    const list = {
        grid: document.getElementById('business-receipts-grid'),
        empty: document.getElementById('no-receipts-msg')
    };

    function applyRoleVisibility() {
        const isOwner = isOwnerRole();
        const isCashier = isCashierRole();
        const settingsBtn = document.getElementById('edit-shop-contacts-btn');
        const apiBtn = document.getElementById('open-shop-api-btn');
        const exportWrap = document.getElementById('shop-export-wrap');
        const analyticsSection = document.querySelector('.biz-unified-analytics');
        const terminalsBtn = document.getElementById('open-terminals-btn');
        const catalogBtn = document.getElementById('open-catalog-btn');
        const pickerOpenCatalogBtn = document.getElementById('picker-open-catalog-btn');
        const teamBtn = document.getElementById('open-team-btn');
        const teamTitleEl = document.getElementById('team-widget-title');
        const onboardingEl = document.getElementById('shop-onboarding-card');

        settingsBtn?.classList.toggle('is-hidden', !isOwner);
        apiBtn?.classList.toggle('is-hidden', !isOwner);
        exportWrap?.classList.toggle('is-hidden', isCashier);
        analyticsSection?.classList.toggle('is-hidden', isCashier);
        terminalsBtn?.classList.toggle('is-hidden', isCashier);
        catalogBtn?.classList.toggle('is-hidden', isCashier);
        pickerOpenCatalogBtn?.classList.toggle('is-hidden', isCashier);
        teamBtn?.classList.toggle('is-hidden', isCashier);
        if (teamTitleEl) {
            const isRu = bizLang() === 'ru';
            teamTitleEl.textContent = isOwner
                ? (isRu ? 'Команда и точки' : 'Team & Locations')
                : (isRu ? 'Команда' : 'Team');
        }
        if (!isOwner && onboardingEl) onboardingEl.classList.add('is-hidden');
    }

    function closeAllContextSwitchers() {
        document.querySelectorAll('.biz-switcher-menu:not(.is-hidden)').forEach((menu) => {
            menu.classList.add('is-hidden');
            const btn = menu.parentElement?.querySelector('.biz-switcher-trigger');
            if (btn) btn.setAttribute('aria-expanded', 'false');
            menu.parentElement?.classList.remove('is-open');
        });
    }

    function populateCustomSwitcher({ wrap, btn, labelEl, menu, items, activeValue, onSelect }) {
        if (!wrap || !btn || !labelEl || !menu) return;
        const activeItem = items.find((it) => String(it.value) === String(activeValue)) || items[0];
        labelEl.textContent = activeItem ? activeItem.label : '—';
        menu.replaceChildren();
        for (const it of items) {
            if (it.sectionLabel) {
                const sep = document.createElement('div');
                sep.className = 'biz-switcher-sep';
                sep.setAttribute('role', 'separator');
                menu.appendChild(sep);
                const head = document.createElement('div');
                head.className = 'biz-switcher-section-label';
                head.textContent = it.sectionLabel;
                menu.appendChild(head);
            }
            const isSelected = String(it.value) === String(activeValue);
            const optBtn = document.createElement('button');
            optBtn.type = 'button';
            optBtn.className = 'biz-switcher-option'
                + (isSelected ? ' is-selected' : '')
                + (it.archived ? ' is-archived' : '');
            optBtn.setAttribute('role', 'option');
            optBtn.setAttribute('aria-selected', String(isSelected));
            optBtn.innerHTML = `<span class="biz-switcher-option-text">${escapeHtml(it.label)}</span>`
                + (it.badge ? `<span class="biz-switcher-arch-badge">${escapeHtml(it.badge)}</span>` : '')
                + (it.meta ? `<span class="biz-switcher-option-meta">${escapeHtml(it.meta)}</span>` : '')
                + `<span class="biz-switcher-option-check" aria-hidden="true">${isSelected ? '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>' : ''}</span>`;
            optBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                closeAllContextSwitchers();
                if (!isSelected) onSelect(it.value);
            });
            menu.appendChild(optBtn);
            if (it.dividerAfter) {
                const sep = document.createElement('div');
                sep.className = 'biz-switcher-sep';
                sep.setAttribute('role', 'separator');
                menu.appendChild(sep);
            }
        }
    }

    function bindCustomSwitcherToggle(btnId, menuId) {
        const btn = document.getElementById(btnId);
        const menu = document.getElementById(menuId);
        if (!btn || !menu || btn.dataset.switcherBound) return;
        btn.dataset.switcherBound = '1';
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const willOpen = menu.classList.contains('is-hidden');
            closeAllContextSwitchers();
            if (willOpen) {
                menu.style.left = '';
                menu.style.right = '';
                menu.classList.remove('is-hidden');
                btn.setAttribute('aria-expanded', 'true');
                btn.parentElement?.classList.add('is-open');
                // Keep dropdown strictly inside viewport on narrow mobile screens (320-375px)
                const rect = menu.getBoundingClientRect();
                const vw = window.innerWidth || document.documentElement.clientWidth || 0;
                if (vw > 0 && rect.right > vw - 12) {
                    const overflow = Math.ceil(rect.right - (vw - 12));
                    const curLeft = parseFloat(getComputedStyle(menu).left) || 0;
                    menu.style.left = `${curLeft - overflow}px`;
                    const updated = menu.getBoundingClientRect();
                    if (updated.left < 12) {
                        menu.style.left = `${(parseFloat(menu.style.left) || 0) + (12 - updated.left)}px`;
                    }
                }
            }
        });
    }

    if (!window.__valuonBizSwitcherDocBound) {
        window.__valuonBizSwitcherDocBound = true;
        document.addEventListener('click', (e) => {
            if (!e.target.closest?.('.biz-switcher-pill')) closeAllContextSwitchers();
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') closeAllContextSwitchers();
        });
    }

    function renderContextSwitchers() {
        const roleBadge = document.getElementById('biz-role-badge');
        const switchersWrap = document.getElementById('biz-context-switchers');
        const shopWrap = document.getElementById('biz-shop-switcher-wrap');
        const shopBtn = document.getElementById('biz-shop-switcher-btn');
        const shopLabel = document.getElementById('biz-shop-switcher-label');
        const shopMenu = document.getElementById('biz-shop-switcher-menu');
        const locWrap = document.getElementById('biz-location-switcher-wrap');
        const locBtn = document.getElementById('biz-location-switcher-btn');
        const locLabel = document.getElementById('biz-location-switcher-label');
        const locMenu = document.getElementById('biz-location-switcher-menu');
        const isRu = bizLang() === 'ru';

        bindCustomSwitcherToggle('biz-shop-switcher-btn', 'biz-shop-switcher-menu');
        bindCustomSwitcherToggle('biz-location-switcher-btn', 'biz-location-switcher-menu');

        if (roleBadge) {
            if (currentRole && currentRole !== 'owner') {
                const roleLabels = isRu
                    ? { manager: 'Менеджер', cashier: 'Кассир' }
                    : { manager: 'Manager', cashier: 'Cashier' };
                roleBadge.textContent = roleLabels[currentRole] || currentRole;
                roleBadge.classList.remove('is-hidden');
            } else {
                roleBadge.textContent = '';
                roleBadge.classList.add('is-hidden');
            }
        }

        const showShops = businessMemberships.length >= 2;
        if (shopWrap) {
            shopWrap.classList.toggle('is-hidden', !showShops);
            if (showShops) {
                const items = businessMemberships
                    .filter((m) => m?.shop?.id)
                    .map((m) => ({ value: m.shop.id, label: m.shop.shop_name || 'Shop' }));
                populateCustomSwitcher({
                    wrap: shopWrap,
                    btn: shopBtn,
                    labelEl: shopLabel,
                    menu: shopMenu,
                    items,
                    activeValue: currentShop?.id || '',
                    onSelect: (val) => { void switchActiveShop(val); },
                });
            }
        }

        const showLocations = currentLocations.length >= 2 || archivedLocations.length > 0;
        if (locWrap) {
            locWrap.classList.toggle('is-hidden', !showLocations);
            if (showLocations) {
                const items = [];
                items.push({
                    value: '',
                    label: isRu ? 'Все точки' : 'All locations',
                    dividerAfter: currentLocations.length > 0 || archivedLocations.length > 0,
                });
                for (const loc of currentLocations) {
                    items.push({
                        value: loc.id,
                        label: loc.name || 'Location',
                        meta: loc.receipt_prefix ? String(loc.receipt_prefix) : '',
                    });
                }
                archivedLocations.forEach((archLoc, idx) => {
                    items.push({
                        value: archLoc.id,
                        label: archLoc.name || 'Location',
                        archived: true,
                        sectionLabel: idx === 0 ? (isRu ? 'Архив' : 'Archived') : '',
                        meta: archLoc.receipt_prefix ? String(archLoc.receipt_prefix) : '',
                    });
                });
                populateCustomSwitcher({
                    wrap: locWrap,
                    btn: locBtn,
                    labelEl: locLabel,
                    menu: locMenu,
                    items,
                    activeValue: activeLocationId || '',
                    onSelect: (val) => { void switchActiveLocation(val); },
                });
                const selectedArchived = activeLocationId
                    ? archivedLocations.find((l) => String(l.id) === String(activeLocationId))
                    : null;
                if (locBtn) {
                    let triggerBadge = locBtn.querySelector('.biz-switcher-arch-badge');
                    if (selectedArchived) {
                        if (!triggerBadge) {
                            triggerBadge = document.createElement('span');
                            triggerBadge.className = 'biz-switcher-arch-badge';
                            locLabel?.after(triggerBadge);
                        }
                        triggerBadge.textContent = isRu ? 'Архив' : 'Archived';
                    } else if (triggerBadge) {
                        triggerBadge.remove();
                    }
                }
                let archBanner = document.getElementById('biz-archived-loc-banner');
                if (selectedArchived) {
                    if (!archBanner && switchersWrap?.parentElement) {
                        archBanner = document.createElement('div');
                        archBanner.id = 'biz-archived-loc-banner';
                        archBanner.className = 'biz-archived-loc-banner';
                        archBanner.setAttribute('role', 'status');
                        switchersWrap.after(archBanner);
                    }
                    if (archBanner) {
                        const restoreLabel = isRu ? 'Восстановить' : 'Restore';
                        const restoreBtnHtml = currentRole === 'owner'
                            ? `<button type="button" class="biz-archived-restore-btn" data-restore-loc-id="${escapeHtml(selectedArchived.id)}">${escapeHtml(restoreLabel)}</button>`
                            : '';
                        archBanner.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0"><rect x="2" y="4" width="20" height="5" rx="1.5"/><path d="M4 9v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9"/><path d="M10 13h4"/></svg><span>${escapeHtml(
                            isRu
                                ? 'Архивная точка · Только история чеков и возвраты'
                                : 'Archived location · Receipt history and refunds only'
                        )}</span>${restoreBtnHtml}`;
                        const restoreBtn = archBanner.querySelector('.biz-archived-restore-btn');
                        restoreBtn?.addEventListener('click', () => {
                            const locId = restoreBtn.dataset.restoreLocId;
                            if (!locId) return;
                            openBusinessPanel(teamPanel, (t) => t.openForRestore(locId), { button: restoreBtn });
                        });
                        archBanner.classList.remove('is-hidden');
                    }
                } else if (archBanner) {
                    archBanner.classList.add('is-hidden');
                }
            } else {
                document.getElementById('biz-archived-loc-banner')?.classList.add('is-hidden');
            }
        }

        if (switchersWrap) {
            switchersWrap.classList.toggle('is-hidden', !showShops && !showLocations);
        }

        const isArchivedSelected = Boolean(getSelectedArchivedLocation());
        document.getElementById('open-create-receipt-btn')?.classList.toggle('is-archived-guarded', isArchivedSelected);
        document.getElementById('open-quick-pos-btn')?.classList.toggle('is-archived-guarded', isArchivedSelected);

        const teamCountEl = document.getElementById('team-count-label');
        if (teamCountEl) {
            const nLocs = currentLocations.length;
            teamCountEl.textContent = isRu
                ? `${nLocs} ${nLocs === 1 ? 'точка' : (nLocs >= 2 && nLocs <= 4 ? 'точки' : 'точек')}`
                : `${nLocs} ${nLocs === 1 ? 'location' : 'locations'}`;
        }
    }

    function renderPendingInvitesBanner() {
        const banner = document.getElementById('biz-pending-invites-banner');
        if (!banner) return;
        if (!Array.isArray(pendingInvites) || pendingInvites.length === 0) {
            banner.innerHTML = '';
            banner.classList.add('is-hidden');
            return;
        }
        const isRu = bizLang() === 'ru';
        const roleName = (r) => r === 'manager'
            ? (isRu ? 'Менеджер' : 'Manager')
            : (isRu ? 'Кассир' : 'Cashier');

        banner.innerHTML = pendingInvites.map((inv) => {
            const locs = inv.all_locations
                ? (isRu ? 'Все точки' : 'All locations')
                : (Array.isArray(inv.location_names) && inv.location_names.length ? inv.location_names.join(', ') : '');
            const title = isRu
                ? `Вас пригласили в ${escapeHtml(inv.shop_name)} как ${escapeHtml(roleName(inv.role))}`
                : `You've been invited to ${escapeHtml(inv.shop_name)} as ${escapeHtml(roleName(inv.role))}`;
            const meta = [
                locs ? (isRu ? `Точка: ${locs}` : `Location: ${locs}`) : '',
                inv.display_name ? (isRu ? `Имя на чеках: ${inv.display_name}` : `Name on receipts: ${inv.display_name}`) : '',
            ].filter(Boolean).join(' · ');
            return `<div class="biz-invite-card" data-pending-invite-id="${escapeHtml(inv.id)}">
                <div class="biz-invite-card-copy">
                    <div class="biz-invite-card-title">${title}</div>
                    ${meta ? `<div class="biz-invite-card-meta">${escapeHtml(meta)}</div>` : ''}
                </div>
                <button type="button" class="btn btn-primary btn-sm biz-accept-invite-btn" data-invite-id="${escapeHtml(inv.id)}" data-shop-id="${escapeHtml(inv.shop_id)}">
                    ${escapeHtml(isRu ? 'Принять приглашение' : 'Accept Invite')}
                </button>
            </div>`;
        }).join('');
        banner.classList.remove('is-hidden');

        banner.querySelectorAll('.biz-accept-invite-btn').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const inviteId = btn.dataset.inviteId;
                const targetShopId = btn.dataset.shopId;
                btn.disabled = true;
                try {
                    const { error } = await client.rpc('accept_shop_invite_by_id', { p_invite_id: inviteId });
                    if (error) throw error;
                    window.showToast(isRu ? 'Приглашение принято!' : 'Invitation accepted!', 'success');
                    await refreshBusinessContext(targetShopId);
                } catch (err) {
                    const msg = String(err?.message || '');
                    const friendly = msg.includes('EMAIL_NOT_CONFIRMED')
                        ? (isRu ? 'Сначала подтвердите ваш email' : 'Please confirm your email first')
                        : msg.includes('MEMBER_SUSPENDED')
                            ? (isRu ? 'Ваш доступ приостановлен владельцем' : 'Your access is suspended by the owner')
                            : msg.includes('INVITE_EXPIRED') || msg.includes('INVITE_REVOKED') || msg.includes('INVITER_NO_LONGER_AUTHORIZED')
                                ? (isRu ? 'Приглашение больше недействительно' : 'This invitation is no longer valid')
                                : (isRu ? 'Не удалось принять приглашение' : 'Could not accept invitation');
                    window.showToast(friendly, 'error');
                    btn.disabled = false;
                }
            });
        });
    }

    async function verifyAndSyncBusinessAccess({ shopId = null, locationId = null } = {}) {
        const targetShopId = shopId || currentShop?.id || null;
        const res = await verifyShopAccessFromContext(client, targetShopId, locationId);
        if (!res.ok) return res;

        businessMemberships = res.memberships;
        pendingInvites = res.pendingInvites;
        renderPendingInvitesBanner();

        if (res.status === 'access_revoked') {
            cashierAccessBlocked = false;
            cashierCurrencyBlocked = false;
            cashierCartCurrency = null;
            cashierDraftLegacyUnknownCurrency = false;
            cashierPanel.current?.forceClose?.();
            quickPosPanel.current?.close?.({ instant: true });
            const nextMembership = businessMemberships[0] || null;
            selectMembership(nextMembership);
            resetShopTransientState();
            receiptIssuedByFilter = '';
            if (!currentShop) {
                if (views.shop) renderView(views.shop);
            } else {
                updateShopInfo(currentShop);
                ensureBizPhoneSelect(getDefaultBizCountry());
                renderView(views.dashboard);
                await Promise.all([
                    loadInitialCashierTerminals(currentShop.id),
                    loadShopProducts(currentShop.id),
                    loadShopStaffFilterOptions(currentShop.id),
                    refreshDashboard(client, currentShop.id, stats, list, { warm: false }),
                ]);
            }
            return res;
        }

        // Active membership for this shop: sync locations (e.g. after branch access revocation)
        if (currentMembership && String(currentMembership?.shop?.id || '') === String(res.membership?.shop?.id || '')) {
            currentMembership.locations = res.activeLocations;
        }
        currentLocations = res.activeLocations;
        if (activeLocationId && !currentLocations.some((l) => String(l.id) === String(activeLocationId))
            && !archivedLocations.some((l) => String(l.id) === String(activeLocationId))) {
            activeLocationId = null;
        }
        persistCurrentContext();
        renderContextSwitchers();
        renderReceiptLocationSelect();
        if (currentShop?.id) {
            void loadTerminals(currentShop.id);
        }
        return res;
    }

    async function refreshBusinessContext(preferShopId = null) {
        try {
            const { data, error } = await client.rpc('get_my_business_context');
            if (error || !data) return;
            businessMemberships = Array.isArray(data.memberships) ? data.memberships : [];
            pendingInvites = Array.isArray(data.pending_invites) ? data.pending_invites : [];
            renderPendingInvitesBanner();

            const targetId = preferShopId || currentShop?.id || null;
            const chosen = (targetId && businessMemberships.find((m) => String(m?.shop?.id) === String(targetId)))
                || businessMemberships[0]
                || null;

            const shopChanged = String(chosen?.shop?.id || '') !== String(currentShop?.id || '');
            selectMembership(chosen);

            if (currentShop) {
                updateShopInfo(currentShop);
                ensureBizPhoneSelect(getDefaultBizCountry());
                if (shopChanged) {
                    resetShopTransientState();
                    receiptIssuedByFilter = '';
                }
                if (shopChanged || !views.dashboard?.classList.contains('is-active')) {
                    renderView(views.dashboard);
                }
                await Promise.all([
                    loadInitialCashierTerminals(currentShop.id),
                    loadShopProducts(currentShop.id),
                    loadShopStaffFilterOptions(currentShop.id),
                    refreshDashboard(client, currentShop.id, stats, list, { warm: false }),
                ]);
            }
        } catch (e) {
            logError('biz:refreshBusinessContext', e);
        }
    }

    function getSelectedArchivedLocation() {
        if (!activeLocationId || !archivedLocations.length) return null;
        return archivedLocations.find((l) => String(l.id) === String(activeLocationId)) || null;
    }

    let pickActiveLocCleanup = null;
    function openPickActiveLocationModal(archivedLoc, onPicked) {
        const pickerModal = document.getElementById('pick-active-location-modal');
        const titleEl = document.getElementById('pick-active-loc-title');
        const descEl = document.getElementById('pick-active-loc-desc');
        const listEl = document.getElementById('pick-active-loc-list');
        const closeBtn = document.getElementById('close-pick-active-loc-modal');
        const cancelBtn = document.getElementById('cancel-pick-active-loc-btn');
        if (!pickerModal || !listEl) return;
        if (pickActiveLocCleanup) pickActiveLocCleanup();

        const isRu = bizLang() === 'ru';
        const archName = archivedLoc?.name || (isRu ? 'Выбранная точка' : 'Selected location');
        if (titleEl) {
            titleEl.textContent = isRu ? 'Выберите активную точку' : 'Select an active location';
        }
        if (descEl) {
            descEl.textContent = currentLocations.length > 0
                ? (isRu
                    ? `${archName} находится в архиве. Для выдачи нового чека выберите действующую точку.`
                    : `${archName} is archived. Choose an active location to issue a new receipt.`)
                : (isRu
                    ? `${archName} находится в архиве, и у вас нет доступных активных точек для выдачи чеков.`
                    : `${archName} is archived and you have no active locations available to issue receipts.`);
        }
        if (cancelBtn) cancelBtn.textContent = isRu ? 'Отмена' : 'Cancel';

        const closePicker = () => {
            if (pickerModal.classList.contains('closing')) return;
            pickerModal.classList.add('closing');
            setTimeout(() => {
                pickerModal.classList.add('is-hidden');
                pickerModal.classList.remove('closing');
                pickerModal.setAttribute('aria-hidden', 'true');
                syncBodyModalLock();
                if (pickActiveLocCleanup) pickActiveLocCleanup();
            }, 180);
        };

        if (currentLocations.length > 0) {
            listEl.innerHTML = currentLocations.map((loc) => `
                <button type="button" class="pick-active-loc-item" data-pick-loc-id="${escapeHtml(loc.id)}">
                    <span class="pick-active-loc-item-main">
                        <span class="pick-active-loc-dot" aria-hidden="true"></span>
                        <span class="pick-active-loc-name">${escapeHtml(loc.name || 'Location')}</span>
                        ${loc.receipt_prefix ? `<span class="pick-active-loc-prefix">${escapeHtml(loc.receipt_prefix)}</span>` : ''}
                    </span>
                    <i class="fa-solid fa-chevron-right pick-active-loc-chevron" aria-hidden="true"></i>
                </button>`).join('');
            listEl.querySelectorAll('[data-pick-loc-id]').forEach((btn) => {
                btn.addEventListener('click', async () => {
                    const chosenId = btn.dataset.pickLocId;
                    if (!chosenId) return;
                    closePicker();
                    await switchActiveLocation(chosenId);
                    if (typeof onPicked === 'function') onPicked(chosenId);
                });
            });
        } else {
            listEl.innerHTML = '';
        }

        const handleOutside = (e) => {
            if (e.target === pickerModal || e.target.classList.contains('modal-backdrop')) closePicker();
        };
        const handleEsc = (e) => {
            if (e.key === 'Escape' && !pickerModal.classList.contains('is-hidden')) {
                e.stopPropagation();
                closePicker();
            }
        };
        closeBtn?.addEventListener('click', closePicker);
        cancelBtn?.addEventListener('click', closePicker);
        pickerModal.addEventListener('click', handleOutside);
        document.addEventListener('keydown', handleEsc, true);

        pickActiveLocCleanup = () => {
            closeBtn?.removeEventListener('click', closePicker);
            cancelBtn?.removeEventListener('click', closePicker);
            pickerModal.removeEventListener('click', handleOutside);
            document.removeEventListener('keydown', handleEsc, true);
            pickActiveLocCleanup = null;
        };

        pickerModal.classList.remove('closing', 'is-hidden');
        pickerModal.setAttribute('aria-hidden', 'false');
        document.documentElement.classList.add('modal-open');
    }

    function guardArchivedLocationIssue(proceedFn) {
        const selectedArchived = getSelectedArchivedLocation();
        if (!selectedArchived) {
            return proceedFn();
        }
        openPickActiveLocationModal(selectedArchived, () => proceedFn());
        return false;
    }

    function renderReceiptLocationSelect(overrideLocationId = null) {
        const group = document.getElementById('receipt-location-group');
        const sel = document.getElementById('receipt-location-select');
        if (!group || !sel) return;
        if (currentLocations.length < 2) {
            group.classList.add('is-hidden');
            sel.replaceChildren();
            if (currentLocations[0]?.id) {
                sel.appendChild(new Option(currentLocations[0].name || 'Main', currentLocations[0].id));
                sel.value = currentLocations[0].id;
            }
            return;
        }
        group.classList.remove('is-hidden');
        const validOverride = overrideLocationId && currentLocations.some((l) => String(l.id) === String(overrideLocationId))
            ? String(overrideLocationId)
            : null;
        const validActiveLoc = activeLocationId && currentLocations.some((l) => String(l.id) === String(activeLocationId))
            ? String(activeLocationId)
            : null;
        const preferred = validOverride
            || validActiveLoc
            || (currentLocations.find((l) => l.is_default)?.id || currentLocations[0]?.id || '');
        sel.replaceChildren();
        for (const loc of currentLocations) {
            sel.appendChild(new Option(loc.name || 'Location', loc.id));
        }
        if (preferred) sel.value = preferred;
        if (typeof CustomSelect !== 'undefined') {
            if (sel._cs) sel._cs.refresh();
            else CustomSelect.init(group);
        }
    }

    function persistCurrentContext() {
        if (!currentShop?.id) {
            sessionStorage.removeItem('current_shop_ctx');
            sessionStorage.removeItem('current_shop');
            return;
        }
        try {
            sessionStorage.setItem('current_shop', JSON.stringify(currentShop));
            sessionStorage.setItem('current_shop_ctx', JSON.stringify({
                user_id: user.id,
                shop: currentShop,
                role: currentRole,
                display_name: currentMembership?.display_name || null,
                all_locations: Boolean(currentMembership?.all_locations),
                locations: currentLocations,
                activeLocationId,
            }));
        } catch (_) { /* ignore storage quota */ }
    }

    async function loadArchivedLocations(shopId) {
        if (!shopId || !client) {
            archivedLocations = [];
            return;
        }
        try {
            const { data, error } = await client.rpc('get_shop_receipt_history_locations', { p_shop_id: shopId });
            if (error || String(currentShop?.id || '') !== String(shopId)) return;
            const rows = Array.isArray(data) ? data : [];
            archivedLocations = rows.filter((l) => Boolean(l?.archived_at));
            const canSwitchLocations = currentLocations.length >= 2 || archivedLocations.length > 0;
            if (!canSwitchLocations && activeLocationId) {
                // Never leave a hidden, unchangeable location filter active
                activeLocationId = null;
                try { localStorage.removeItem(`${BIZ_LOC_STORAGE_PREFIX}${shopId}`); } catch (_) { }
                persistCurrentContext();
            }
            renderContextSwitchers();
        } catch (_) { /* ignore */ }
    }

    function selectMembership(membership) {
        currentMembership = membership || null;
        currentShop = membership?.shop || null;
        currentRole = membership?.role || 'owner';
        currentLocations = Array.isArray(membership?.locations) ? membership.locations : [];
        archivedLocations = [];
        if (currentShop?.id) {
            try { localStorage.setItem(BIZ_SHOP_STORAGE_KEY, currentShop.id); } catch (_) { }
            let savedLoc = null;
            try { savedLoc = localStorage.getItem(`${BIZ_LOC_STORAGE_PREFIX}${currentShop.id}`); } catch (_) { }
            if (currentLocations.length <= 1) {
                // Keep history/search filter unscoped (null) when <= 1 active branch exists so
                // historical receipts of archived locations remain searchable for Owner, Manager, and Cashier.
                // getIssuingLocationId() always resolves to the active location for new receipts.
                activeLocationId = null;
            } else if (savedLoc && currentLocations.some((l) => String(l.id) === String(savedLoc))) {
                activeLocationId = savedLoc;
            } else {
                activeLocationId = null;
            }
            void loadArchivedLocations(currentShop.id);
        } else {
            activeLocationId = null;
        }
        persistCurrentContext();
        applyRoleVisibility();
        renderContextSwitchers();
        renderReceiptLocationSelect();
    }

    async function switchActiveLocation(nextLocId) {
        if (!currentShop?.id) return;
        const normalized = nextLocId ? String(nextLocId) : null;
        const validActive = currentLocations.some((l) => String(l.id) === normalized);
        const validArchived = archivedLocations.some((l) => String(l.id) === normalized);
        if (normalized && !validActive && !validArchived) return;
        if (String(normalized || '') !== String(activeLocationId || '') && quickPosPanel.current?.hasCartItems?.()) {
            const isRu = bizLang() === 'ru';
            const ok = await window.valuonConfirm({
                title: isRu ? 'Очистить корзину Quick POS?' : 'Clear Quick POS cart?',
                message: isRu
                    ? 'В Быстрой кассе есть незавершённый чек. Переключение точки очистит корзину.'
                    : 'You have an unfinished Quick POS receipt. Switching locations will clear the cart.',
                confirmLabel: isRu ? 'Переключить' : 'Switch location',
                danger: true,
            });
            if (!ok) return;
        }
        activeLocationId = normalized;
        try {
            localStorage.setItem(`${BIZ_LOC_STORAGE_PREFIX}${currentShop.id}`, normalized || '');
        } catch (_) { }
        persistCurrentContext();
        serverAnalyticsByPeriod = {};
        historicalAnalytics.clear();
        chartPeriodOffset = 0;
        receiptsPageCache.clear();
        updateShopInfo(currentShop);
        renderContextSwitchers();
        renderReceiptLocationSelect();
        renderTerminalsWidget();
        renderPosSelect();
        renderPosFilterSelect();
        syncDraftButton();
        quickPosPanel.current?.resetForLocationSwitch?.();
        await refreshDashboard(client, currentShop.id, stats, list, { warm: false });
    }

    function resetShopTransientState() {
        ++catalogLoadSeq;
        currentShopProducts = [];
        catalogLoadedOnce = false;
        catalogLastLoadedAt = 0;
        catalogLoadFailed = false;
        invalidateTerminalsLoad();
        currentTerminals = [];
        terminalsLoadFailed = false;
        terminalsLoadedOnce = false;
        allowIssueWithoutTerminal = false;
        unavailableDraftTerminalId = null;
        cashierPosPreference = undefined;
        serverAnalyticsByPeriod = {};
        historicalAnalytics.clear();
        chartPeriodOffset = 0;
        receiptsPageCache.clear();
        applyShopAnalyticsSummary(null, stats);
        const locInsightBody = document.getElementById('insight-locations-body');
        const staffInsightBody = document.getElementById('insight-staff-body');
        if (locInsightBody) locInsightBody.innerHTML = '';
        if (staffInsightBody) staffInsightBody.innerHTML = '';
        document.getElementById('analytics-team-insights-grid')?.classList.add('is-hidden');
        renderCatalogWidget();
        renderTerminalsWidget();
        renderPosSelect();
        renderPosFilterSelect();
        quickPosPanel.current?.resetForShopSwitch?.();
        teamPanel.current?.resetForShopSwitch?.();
        settingsPanel.current?.reset?.();
    }

    async function switchActiveShop(nextShopId) {
        const target = businessMemberships.find((m) => String(m?.shop?.id) === String(nextShopId));
        if (!target || target.shop.id === currentShop?.id) return;
        selectMembership(target);
        resetShopTransientState();
        updateShopInfo(currentShop);
        ensureBizPhoneSelect(getDefaultBizCountry());
        receiptIssuedByFilter = '';
        syncDraftButton();
        await Promise.all([
            loadInitialCashierTerminals(currentShop.id),
            loadShopProducts(currentShop.id),
            loadShopStaffFilterOptions(currentShop.id),
            refreshDashboard(client, currentShop.id, stats, list, { warm: false }),
        ]);
    }

    document.getElementById('biz-shop-switcher')?.addEventListener('change', (e) => {
        void switchActiveShop(e.target.value);
    });
    document.getElementById('biz-location-switcher')?.addEventListener('change', (e) => {
        void switchActiveLocation(e.target.value);
    });
    document.getElementById('receipt-location-select')?.addEventListener('change', () => {
        renderPosSelect();
        syncCashierSubmitState();
    });

    function updateShopInfo(shop) {
        const nameEl = document.getElementById('display-shop-name');
        const vatEl = document.getElementById('display-tax-id');
        const addrEl = document.getElementById('display-address');
        const countryEl = document.getElementById('display-country');
        const uiLang = (window.getValuonLang ? window.getValuonLang() : 'en');
        const activeLoc = getActiveLocation();

        if (nameEl) nameEl.textContent = shop.shop_name || 'Без названия';
        if (vatEl) {
            const hasTax = Boolean(shop.tax_id && String(shop.tax_id).trim());
            vatEl.textContent = hasTax ? shop.tax_id : '—';
            vatEl.closest('.shop-meta-item')?.classList.toggle('is-hidden', !hasTax);
        }
        if (addrEl) addrEl.textContent = (activeLoc?.address || shop.address) || '—';
        if (countryEl) {
            const cName = typeof window.countryName === 'function' ? window.countryName(shop.country, uiLang) : (shop.country || '—');
            countryEl.textContent = shop.country ? cName : '—';
        }
        const currencyEl = document.getElementById('display-currency');
        if (currencyEl) {
            currencyEl.textContent = shop.currency
                ? String(shop.currency).toUpperCase()
                : '—';
        }
        const phoneWrap = document.getElementById('display-contact-phone-wrap');
        const phoneEl = document.getElementById('display-contact-phone');
        if (phoneWrap && phoneEl) {
            const rawPhone = activeLoc
                ? (activeLoc.phone_mode === 'hidden'
                    ? ''
                    : String(activeLoc.effective_phone ?? (activeLoc.phone_mode === 'custom' ? activeLoc.contact_phone : shop.contact_phone) ?? '').trim())
                : String(shop.contact_phone || '').trim();
            if (rawPhone) {
                phoneEl.textContent = formatPhoneDisplay(rawPhone) || rawPhone;
                phoneWrap.classList.remove('is-hidden');
            } else {
                phoneEl.textContent = '';
                phoneWrap.classList.add('is-hidden');
            }
        }
        const emailWrap = document.getElementById('display-contact-email-wrap');
        const emailEl = document.getElementById('display-contact-email');
        if (emailWrap && emailEl) {
            const rawEmail = activeLoc
                ? (activeLoc.email_mode === 'hidden'
                    ? ''
                    : String(activeLoc.effective_email ?? (activeLoc.email_mode === 'custom' ? activeLoc.contact_email : shop.contact_email) ?? '').trim())
                : String(shop.contact_email || '').trim();
            if (rawEmail) {
                emailEl.textContent = rawEmail;
                emailWrap.classList.remove('is-hidden');
            } else {
                emailEl.textContent = '';
                emailWrap.classList.add('is-hidden');
            }
        }

        updateShopLogo(shop.logo_path);
    }

    function updateShopLogo(path) {
        const img = document.getElementById('shop-logo');
        const placeholder = document.getElementById('shop-logo-placeholder');
        if (!img || !placeholder) return;
        if (path) {
            const { data: { publicUrl } } = client.storage.from('shop-logos').getPublicUrl(path);
            img.onerror = () => {
                console.warn('[logo] failed to load:', publicUrl);
                img.style.display = 'none';
                placeholder.style.display = 'flex';
            };
            img.src = publicUrl;
            img.style.display = 'block';
            placeholder.style.display = 'none';
        } else {
            img.removeAttribute('src');
            img.style.display = 'none';
            placeholder.style.display = 'flex';
        }
    }

    // --- Кассовые аппараты (POS-терминалы) -------------------------

    const terminalsModal = document.getElementById('terminals-modal');
    const terminalsListEl = document.getElementById('terminals-list');
    const noTerminalsMsg = document.getElementById('no-terminals-msg');
    const terminalsCountLabel = document.getElementById('terminals-count-label');
    const terminalFormModal = document.getElementById('terminal-form-modal');
    const terminalForm = document.getElementById('terminal-form');
    const posSelect = document.getElementById('receipt-pos-select');
    const posSelectHint = document.getElementById('pos-select-hint');
    const posSelectError = document.getElementById('pos-select-error');
    const posSelectErrorText = document.getElementById('pos-select-error-text');
    const posSelectRetryBtn = document.getElementById('pos-select-retry-btn');
    const posAllowWithoutCb = document.getElementById('pos-allow-without-checkbox');
    const posAllowWithoutLabel = document.getElementById('pos-allow-without-label');
    const deleteTerminalModal = document.getElementById('delete-terminal-modal');
    let terminalsDeleteCleanup = null;

    function syncCashierSubmitState() {
        if (!submitBtn || issuingClose) return;
        submitBtn.disabled = Boolean(cashierAccessBlocked)
            || Boolean(cashierCurrencyBlocked)
            || Boolean(cashierTerminalsReady)
            || ((terminalsLoadFailed || Boolean(unavailableDraftTerminalId)) && !allowIssueWithoutTerminal);
    }

    function terminalCountText(n) {
        const t = bizT();
        const isEn = bizLang() !== 'ru';
        if (n === 0) return t.terminals_count_zero || (isEn ? 'No cash registers added' : 'Кассовые аппараты не добавлены');
        if (isEn) {
            const tpl = n === 1
                ? (t.terminals_count_one || '{n} cash register')
                : (t.terminals_count_many || '{n} cash registers');
            return tpl.replace('{n}', String(n));
        }
        const form = pluralRu(n, 'one', 'few', 'many');
        return (t['terminals_count_' + form] || '{n} кассовых аппаратов').replace('{n}', String(n));
    }

    function getVisibleTerminals(locationIdOverride) {
        const locId = locationIdOverride !== undefined ? locationIdOverride : activeLocationId;
        if (!locId) return currentTerminals;
        return currentTerminals.filter((term) => !term.location_id || String(term.location_id) === String(locId));
    }

    function invalidateTerminalsLoad() {
        ++terminalsLoadSeq;
        terminalsLoading = false;
        cashierTerminalsReady = null;
    }

    async function loadTerminals(shopId, preferredId) {
        if (!shopId || !businessSessionActive) return false;
        const seq = ++terminalsLoadSeq;
        const isCurrent = () => seq === terminalsLoadSeq && businessSessionActive && currentShop?.id === shopId;
        let ok = false;
        let stale = false;
        cashierTerminalsReady = null;
        terminalsLoading = true;
        renderTerminalsWidget();
        if (terminalsModal && !terminalsModal.classList.contains('is-hidden')) {
            renderTerminalsList();
        }
        syncCashierSubmitState();
        quickPosPanel.current?.refresh?.();
        try {
            const { data, error } = await client
                .from('pos_terminals')
                .select('id, name, serial_number, model, location, location_id, is_active, created_at')
                .eq('shop_id', shopId)
                .order('created_at', { ascending: true });
            if (error) throw error;
            if (!isCurrent()) {
                stale = true;
                return false;
            }
            currentTerminals = Array.isArray(data) ? data : [];
            terminalsLoadedOnce = true;
            terminalsLoadFailed = false;
            allowIssueWithoutTerminal = false;
            ok = true;
        } catch (e) {
            if (!isCurrent()) {
                stale = true;
                return false;
            }
            logError('biz:loadTerminals', e);
            currentTerminals = [];
            terminalsLoadFailed = true;
            allowIssueWithoutTerminal = false;
        } finally {
            if (isCurrent()) {
                terminalsLoading = false;
            }
        }
        if (stale || !isCurrent()) return false;
        renderTerminalsWidget();
        if (terminalsModal && !terminalsModal.classList.contains('is-hidden')) {
            renderTerminalsList();
        }
        renderPosSelect(preferredId);
        renderPosFilterSelect();
        syncCashierSubmitState();
        quickPosPanel.current?.refresh?.();
        return ok;
    }

    function loadInitialCashierTerminals(shopId) {
        if (!shopId || !businessSessionActive) return Promise.resolve(false);
        terminalsLoadFailed = false;
        allowIssueWithoutTerminal = false;
        const task = loadTerminals(shopId);
        const seq = terminalsLoadSeq;
        const readyTask = task.finally(() => {
            if (cashierTerminalsReady === readyTask) {
                cashierTerminalsReady = null;
            }
            if (seq !== terminalsLoadSeq || !businessSessionActive || currentShop?.id !== shopId) return;
            const preferredId = cashierPosPreference;
            cashierPosPreference = undefined;
            renderPosSelect(preferredId);
            renderTerminalsWidget();
            if (terminalsModal && !terminalsModal.classList.contains('is-hidden')) {
                renderTerminalsList();
            }
            quickPosPanel.current?.refresh?.();
            if (loadedDraftBaseline && !terminalsLoadFailed) {
                // Hydration isn't a user edit, including when restoring a draft.
                loadedDraftBaseline.pos_terminal_id = posSelect?.value || '';
            }
            syncCashierSubmitState();
        });
        cashierTerminalsReady = readyTask;
        syncCashierSubmitState();
        renderPosSelect();
        return readyTask;
    }

    function renderCashierPosSelect(preferredId) {
        cashierPosPreference = cashierTerminalsReady ? preferredId : undefined;
        if (!cashierTerminalsReady && preferredId === undefined) {
            unavailableDraftTerminalId = null;
            allowIssueWithoutTerminal = false;
        }
        renderPosSelect(preferredId);
        syncCashierSubmitState();
    }

    function renderPosFilterSelect() {
        const posGroup = document.getElementById('filter-pos-group');
        const posSelect = document.getElementById('filter-pos-terminal');
        if (!posSelect) return;
        const t = bizT();
        const prevVal = receiptPosFilter || posSelect.value || '';
        posSelect.innerHTML = '';
        const allOpt = document.createElement('option');
        allOpt.value = '';
        allOpt.setAttribute('data-i18n', 'filter_pos_all');
        allOpt.textContent = t.filter_pos_all || (bizLang() !== 'ru' ? 'All registers' : 'Все кассы');
        posSelect.appendChild(allOpt);
        const visibleTerms = getVisibleTerminals();
        for (const term of visibleTerms) {
            const opt = document.createElement('option');
            opt.value = term.id;
            opt.textContent = term.serial_number ? `${term.name} (${term.serial_number})` : term.name;
            posSelect.appendChild(opt);
        }
        if (prevVal && visibleTerms.some((x) => x.id === prevVal)) {
            posSelect.value = prevVal;
        } else {
            posSelect.value = '';
            receiptPosFilter = '';
        }
        if (posGroup) {
            posGroup.style.display = visibleTerms.length > 0 ? '' : 'none';
        }
        if (typeof CustomSelect !== 'undefined') {
            if (posSelect._cs) posSelect._cs.refresh();
            else if (posGroup) CustomSelect.init(posGroup);
        }
    }

    async function loadShopStaffFilterOptions(shopId) {
        if (!shopId || !isManagerOrOwner()) {
            shopStaffOptions = [];
            renderStaffFilterSelect();
            return;
        }
        try {
            const { data, error } = await client
                .from('shop_members')
                .select('user_id, display_name, role, status')
                .eq('shop_id', shopId)
                .order('created_at', { ascending: true });
            if (error || currentShop?.id !== shopId) return;
            shopStaffOptions = (data || []).filter((m) => m.user_id);
        } catch (_) {
            shopStaffOptions = [];
        }
        renderStaffFilterSelect();
    }

    function renderStaffFilterSelect() {
        const staffGroup = document.getElementById('filter-staff-group');
        const staffSel = document.getElementById('filter-staff-select');
        if (!staffSel) return;
        const t = bizT();
        const prevVal = receiptIssuedByFilter || staffSel.value || '';
        staffSel.innerHTML = '';
        const allOpt = document.createElement('option');
        allOpt.value = '';
        allOpt.setAttribute('data-i18n', 'filter_staff_all');
        allOpt.textContent = t.filter_staff_all || (bizLang() !== 'ru' ? 'All employees' : 'Все сотрудники');
        staffSel.appendChild(allOpt);
        const show = isManagerOrOwner() && shopStaffOptions.length > 1;
        if (show) {
            for (const m of shopStaffOptions) {
                const opt = document.createElement('option');
                opt.value = m.user_id;
                opt.textContent = m.display_name || m.role || 'Staff';
                staffSel.appendChild(opt);
            }
        }
        if (prevVal && show && shopStaffOptions.some((x) => String(x.user_id) === String(prevVal))) {
            staffSel.value = prevVal;
        } else {
            staffSel.value = '';
            receiptIssuedByFilter = '';
        }
        if (staffGroup) staffGroup.style.display = show ? '' : 'none';
        if (typeof CustomSelect !== 'undefined') {
            if (staffSel._cs) staffSel._cs.refresh();
            else if (staffGroup) CustomSelect.init(staffGroup);
        }
    }

    function filterReceiptsByStaff(userId) {
        const uid = String(userId || '').trim();
        if (!uid) return;
        const nextVal = receiptIssuedByFilter === uid ? '' : uid;
        receiptIssuedByFilter = nextVal;
        const staffSel = document.getElementById('filter-staff-select');
        if (staffSel) {
            if (nextVal && !Array.from(staffSel.options).some((o) => o.value === nextVal)) {
                const opt = document.createElement('option');
                opt.value = nextVal;
                opt.textContent = uid;
                staffSel.appendChild(opt);
            }
            staffSel.value = nextVal;
            staffSel._cs?.refresh();
        }
        updateAdvancedFiltersBadge();
        void loadReceiptsPage({ append: false, animateRows: true });
        analyticsPanel.run((p) => p.updateChart());
        if (nextVal) {
            document.querySelector('.receipts-list-container')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
    }

    document.getElementById('filter-staff-select')?.addEventListener('change', (e) => {
        receiptIssuedByFilter = String(e.target.value || '');
        updateAdvancedFiltersBadge();
        loadReceiptsPage({ append: false, animateRows: true });
        analyticsPanel.run((p) => p.updateChart());
    });

    function renderTerminalsWidget() {
        if (!terminalsCountLabel) return;
        const t = bizT();
        const isEn = bizLang() !== 'ru';
        if (terminalsLoading || (cashierTerminalsReady && !terminalsLoadedOnce && !terminalsLoadFailed)) {
            terminalsCountLabel.textContent = t.terminals_loading_short || (isEn ? 'Loading registers…' : 'Загрузка касс…');
            return;
        }
        if (terminalsLoadFailed && currentTerminals.length === 0) {
            terminalsCountLabel.textContent = t.terminals_unavailable_short || (isEn ? 'Registers unavailable' : 'Кассы недоступны');
            return;
        }
        const activeCount = getVisibleTerminals().filter((term) => term.is_active !== false).length;
        terminalsCountLabel.textContent = terminalCountText(activeCount);
    }

    function closeAllTerminalMenus() {
        terminalsListEl?.querySelectorAll('.terminal-actions-menu:not(.is-hidden)').forEach((menu) => {
            menu.classList.add('is-hidden');
            menu.closest('.terminal-menu-wrap')?.classList.remove('is-open');
            menu.closest('.terminal-menu-wrap')?.querySelector('.btn-terminal-menu')?.setAttribute('aria-expanded', 'false');
        });
    }

    document.addEventListener('click', (e) => {
        if (!e.target?.closest?.('.terminal-menu-wrap')) closeAllTerminalMenus();
    });

    function renderTerminalCardHtml(term, t, canManage) {
        const metaParts = [];
        if (term.model) metaParts.push(term.model);
        if (term.location) metaParts.push(term.location);
        const statusText = term.is_active
            ? (t.terminal_active || 'Active')
            : (t.terminal_inactive || 'Deactivated');
        const subText = metaParts.length
            ? `S/N: ${term.serial_number}; ${metaParts.join(', ')}`
            : `S/N: ${term.serial_number}`;
        return `
            <div class="terminal-card${term.is_active ? '' : ' is-inactive'}${canManage ? ' is-clickable' : ''}"${canManage ? ` role="button" tabindex="0" data-edit-terminal-id="${escapeHtml(term.id)}"` : ''}>
                <div class="terminal-card-icon"><i class="fa-solid fa-cash-register"></i></div>
                <div class="terminal-card-info">
                    <div class="terminal-card-top">
                        <strong class="terminal-card-name">${escapeHtml(term.name)}</strong>
                        <span class="terminal-badge ${term.is_active ? 'is-active' : 'is-inactive'}">${escapeHtml(statusText)}</span>
                    </div>
                    <span class="terminal-card-sub">${escapeHtml(subText)}</span>
                </div>
                ${canManage ? `<span class="terminal-card-chevron" aria-hidden="true"><i class="fa-solid fa-chevron-right"></i></span>` : ''}
            </div>`;
    }

    async function toggleTerminalActive(terminalId) {
        if (!currentShop) return;
        const term = currentTerminals.find((x) => String(x.id) === String(terminalId));
        if (!term) return;
        const t = bizT();
        const nextActive = !term.is_active;
        const isArchivedBranch = Boolean(
            term.location_id && !(Array.isArray(currentLocations) && currentLocations.some((l) => String(l.id) === String(term.location_id)))
        );
        if (nextActive && isArchivedBranch) {
            window.showToast(
                t.terminal_move_before_activate || (bizLang() !== 'ru'
                    ? 'Move this register to an active location before activating it'
                    : 'Сначала перенесите кассу в действующую точку, чтобы активировать её'),
                'warning'
            );
            return;
        }
        try {
            const { error } = await client
                .from('pos_terminals')
                .update({ is_active: nextActive })
                .eq('id', term.id)
                .eq('shop_id', currentShop.id);
            if (error) {
                if (String(error.message || '').includes('CANNOT_ACTIVATE_TERMINAL_IN_ARCHIVED_LOCATION')) {
                    window.showToast(
                        t.terminal_move_before_activate || (bizLang() !== 'ru'
                            ? 'Move this register to an active location before activating it'
                            : 'Сначала перенесите кассу в действующую точку, чтобы активировать её'),
                        'warning'
                    );
                    return;
                }
                throw error;
            }
            invalidateTerminalsLoad();
            term.is_active = nextActive;
            renderTerminalsWidget();
            renderTerminalsList();
            renderPosSelect();
            renderPosFilterSelect();
            syncCashierSubmitState();
            quickPosPanel.current?.refresh?.();
            window.showToast(
                nextActive
                    ? (t.terminal_activated || (bizLang() !== 'ru' ? 'Cash register activated' : 'Касса активирована'))
                    : (t.terminal_deactivated || (bizLang() !== 'ru' ? 'Cash register deactivated' : 'Касса деактивирована')),
                'success'
            );
        } catch (err) {
            logError('biz:toggleTerminalActive', err);
            window.showToast(
                t.terminal_save_error || (bizLang() !== 'ru' ? 'Failed to update cash register' : 'Не удалось обновить кассу'),
                'error'
            );
        }
    }

    function renderTerminalsList() {
        if (!terminalsListEl) return;
        const t = bizT();
        if (terminalsLoading || (cashierTerminalsReady && !terminalsLoadedOnce && !terminalsLoadFailed)) {
            if (noTerminalsMsg) noTerminalsMsg.style.display = 'none';
            terminalsListEl.innerHTML = Array.from({ length: 3 }, () => `
                <div class="terminal-card terminal-card--skel" aria-hidden="true">
                    <div class="terminal-card-left">
                        <div class="terminal-card-icon skel"></div>
                        <div class="terminal-card-info" style="gap:0.42rem;">
                            <div class="skel" style="height:13px;width:138px;border-radius:6px;"></div>
                            <div class="skel" style="height:11px;width:190px;border-radius:5px;"></div>
                        </div>
                    </div>
                </div>`).join('');
            return;
        }
        if (terminalsLoadFailed && currentTerminals.length === 0) {
            if (noTerminalsMsg) noTerminalsMsg.style.display = 'none';
            const isEn = bizLang() !== 'ru';
            const errMsg = t.terminals_load_error || (isEn ? 'Failed to load cash registers' : 'Не удалось загрузить кассовые аппараты');
            const retryTxt = window.t('ui_retry') || (isEn ? 'Try again' : 'Повторить');
            terminalsListEl.innerHTML = `
                <div class="empty-state error" style="text-align:center;padding:2rem 1rem;display:flex;flex-direction:column;align-items:center;gap:0.75rem;">
                    <p style="margin:0;color:var(--text-muted);">${escapeHtml(errMsg)}</p>
                    <button type="button" class="btn btn-outline btn-sm" id="retry-load-terminals-btn">
                        <i class="fa-solid fa-rotate-right" aria-hidden="true"></i>
                        <span>${escapeHtml(retryTxt)}</span>
                    </button>
                </div>`;
            const retryBtn = document.getElementById('retry-load-terminals-btn');
            retryBtn?.addEventListener('click', () => {
                if (!currentShop?.id) return;
                retryBtn.disabled = true;
                void loadTerminals(currentShop.id);
            }, { once: true });
            return;
        }
        if (currentTerminals.length === 0) {
            terminalsListEl.innerHTML = '';
            if (noTerminalsMsg) noTerminalsMsg.style.display = 'block';
            return;
        }
        if (noTerminalsMsg) noTerminalsMsg.style.display = 'none';

        const canManage = currentRole === 'owner' || currentRole === 'manager';
        const locList = Array.isArray(currentLocations) ? currentLocations : [];
        const locMap = new Map(locList.map((loc) => [String(loc.id), loc.name || 'Main']));
        const hasArchivedTerminals = currentTerminals.some((term) => term.location_id && !locMap.has(String(term.location_id)));
        const showGroups = locList.length > 1 || hasArchivedTerminals;

        if (!showGroups) {
            terminalsListEl.innerHTML = currentTerminals.map((term) => renderTerminalCardHtml(term, t, canManage)).join('');
        } else {
            const grouped = new Map();
            for (const loc of locList) {
                grouped.set(String(loc.id), []);
            }
            const archived = [];
            const unassigned = [];
            for (const term of currentTerminals) {
                const key = term.location_id ? String(term.location_id) : '';
                if (!key) {
                    unassigned.push(term);
                } else if (grouped.has(key)) {
                    grouped.get(key).push(term);
                } else {
                    archived.push(term);
                }
            }
            const chunks = [];
            for (const [locId, terms] of grouped.entries()) {
                if (terms.length === 0) continue;
                const locName = locMap.get(locId) || 'Location';
                chunks.push(`<div class="terminal-location-group-head"><span><i class="fa-solid fa-location-dot"></i>${escapeHtml(locName)}</span><span>${terms.length}</span></div>`);
                chunks.push(terms.map((term) => renderTerminalCardHtml(term, t, canManage)).join(''));
            }
            if (unassigned.length > 0) {
                const unassignedLabel = t.terminal_unassigned_branch || (bizLang() !== 'ru' ? 'All locations' : 'Все точки');
                chunks.push(`<div class="terminal-location-group-head"><span><i class="fa-solid fa-store"></i>${escapeHtml(unassignedLabel)}</span><span>${unassigned.length}</span></div>`);
                chunks.push(unassigned.map((term) => renderTerminalCardHtml(term, t, canManage)).join(''));
            }
            if (archived.length > 0) {
                const archivedLabel = t.terminal_archived_locations_group || (bizLang() !== 'ru' ? 'Archived locations' : 'Архивные точки');
                chunks.push(`<div class="terminal-location-group-head is-archived"><span><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="5" rx="1.5"/><path d="M4 9v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9"/><path d="M10 13h4"/></svg>${escapeHtml(archivedLabel)}</span><span>${archived.length}</span></div>`);
                chunks.push(archived.map((term) => renderTerminalCardHtml(term, t, canManage)).join(''));
            }
            terminalsListEl.innerHTML = chunks.join('');
        }

        terminalsListEl.querySelectorAll('.terminal-card.is-clickable').forEach((card) => {
            const openEdit = () => {
                const term = currentTerminals.find((x) => String(x.id) === String(card.dataset.editTerminalId));
                if (term) openTerminalForm(term);
            };
            card.addEventListener('click', openEdit);
            card.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    openEdit();
                }
            });
        });
    }

    function getPosStorageKey(locId) {
        if (!currentShop?.id) return '';
        const effLoc = locId !== undefined ? locId : getIssuingLocationId();
        return buildPosStorageKey({ userId: user?.id, shopId: currentShop.id, locationId: effLoc });
    }

    function getSavedPosTerminalId(locId) {
        if (!currentShop?.id) return '';
        try {
            const scopedKey = getPosStorageKey(locId);
            const scopedVal = scopedKey ? localStorage.getItem(scopedKey) : null;
            if (scopedVal !== null) return scopedVal;
            const effLoc = locId !== undefined ? locId : getIssuingLocationId();
            const legacyScoped = localStorage.getItem(`${POS_STORAGE_PREFIX}${currentShop.id}:${effLoc || 'default'}`);
            if (legacyScoped !== null) return legacyScoped;
            return localStorage.getItem(`${POS_STORAGE_PREFIX}${currentShop.id}`) || '';
        } catch (_) {
            return '';
        }
    }

    function savePosTerminalId(id, locId) {
        if (!currentShop?.id) return;
        try {
            const scopedKey = getPosStorageKey(locId);
            if (!scopedKey) return;
            if (id) localStorage.setItem(scopedKey, String(id));
            else localStorage.setItem(scopedKey, POS_EXPLICIT_NONE);
        } catch (_) { /* ignore storage restrictions */ }
    }

    if (posSelect) {
        posSelect.addEventListener('change', () => {
            if (cashierTerminalsReady || terminalsLoadFailed) return;
            const locId = getIssuingLocationId();
            if (unavailableDraftTerminalId && posSelect.value !== unavailableDraftTerminalId) {
                const chosen = posSelect.value;
                unavailableDraftTerminalId = null;
                allowIssueWithoutTerminal = false;
                savePosTerminalId(chosen, locId);
                renderPosSelect(chosen);
                syncCashierSubmitState();
                return;
            }
            savePosTerminalId(posSelect.value, locId);
        });
    }

    if (posSelectRetryBtn) {
        posSelectRetryBtn.addEventListener('click', () => {
            if (!currentShop?.id || cashierTerminalsReady) return;
            loadInitialCashierTerminals(currentShop.id);
        });
    }

    if (posAllowWithoutCb) {
        posAllowWithoutCb.addEventListener('change', () => {
            if (unavailableDraftTerminalId && !terminalsLoadFailed) {
                if (posAllowWithoutCb.checked) {
                    unavailableDraftTerminalId = null;
                    allowIssueWithoutTerminal = false;
                    renderPosSelect('');
                    syncCashierSubmitState();
                }
                return;
            }
            allowIssueWithoutTerminal = Boolean(posAllowWithoutCb.checked);
            renderPosSelect();
            syncCashierSubmitState();
        });
    }

    function renderPosSelect(preferredId) {
        if (!posSelect) return;
        const t = bizT();
        const isEn = bizLang() !== 'ru';
        if (cashierTerminalsReady) {
            posSelect.disabled = true;
            posSelect.replaceChildren(new Option(window.t('ui_loading'), ''));
            if (posSelectHint) posSelectHint.style.display = 'none';
            if (posSelectError) posSelectError.classList.add('is-hidden');
            posSelect._cs?.refresh();
            return;
        }
        if (terminalsLoadFailed) {
            posSelect.disabled = true;
            const label = allowIssueWithoutTerminal
                ? (t.pos_no_terminal || (isEn ? 'No register' : 'Без кассы'))
                : (t.pos_load_failed_option || (isEn ? 'Registers unavailable' : 'Кассы недоступны'));
            posSelect.replaceChildren(new Option(label, ''));
            posSelect.value = '';
            if (posSelectHint) posSelectHint.style.display = 'none';
            if (posSelectError) posSelectError.classList.remove('is-hidden');
            if (posSelectErrorText) {
                posSelectErrorText.textContent = t.pos_load_failed || (isEn ? 'Failed to load cash registers' : 'Не удалось загрузить список касс');
            }
            if (posSelectRetryBtn) {
                posSelectRetryBtn.style.display = '';
                posSelectRetryBtn.textContent = t.pos_load_retry || (isEn ? 'Retry' : 'Повторить');
                posSelectRetryBtn.disabled = false;
            }
            if (posAllowWithoutLabel) {
                posAllowWithoutLabel.textContent = t.pos_allow_without_terminal || (isEn ? 'Issue without a cash register' : 'Выпустить без кассы');
            }
            if (posAllowWithoutCb) posAllowWithoutCb.checked = allowIssueWithoutTerminal;
            posSelect._cs?.refresh();
            return;
        }
        const active = getVisibleTerminals(getIssuingLocationId()).filter((term) => term.is_active);
        if (preferredId !== undefined) {
            const pref = String(preferredId || '');
            if (pref && !active.some((term) => String(term.id) === pref)) {
                unavailableDraftTerminalId = pref;
                allowIssueWithoutTerminal = false;
            } else {
                unavailableDraftTerminalId = null;
                allowIssueWithoutTerminal = false;
            }
        } else if (unavailableDraftTerminalId && active.some((term) => String(term.id) === unavailableDraftTerminalId)) {
            unavailableDraftTerminalId = null;
            allowIssueWithoutTerminal = false;
        }

        if (unavailableDraftTerminalId && !allowIssueWithoutTerminal) {
            posSelect.disabled = false;
            posSelect.innerHTML = '';
            const inactiveTerm = currentTerminals.find((term) => String(term.id) === unavailableDraftTerminalId) || null;
            const termLabel = inactiveTerm
                ? (inactiveTerm.name + (inactiveTerm.serial_number ? ` (${inactiveTerm.serial_number})` : ''))
                : '';
            const deactSuffix = t.pos_terminal_deactivated_suffix || (isEn ? 'deactivated' : 'деактивирована');
            const missingOpt = document.createElement('option');
            missingOpt.value = unavailableDraftTerminalId;
            missingOpt.disabled = true;
            missingOpt.textContent = termLabel
                ? `${termLabel} — ${deactSuffix}`
                : (t.pos_load_failed_option || (isEn ? 'Registers unavailable' : 'Кассы недоступны'));
            posSelect.appendChild(missingOpt);

            const noTermOpt = document.createElement('option');
            noTermOpt.value = '';
            noTermOpt.textContent = t.pos_no_terminal || (isEn ? 'No register' : 'Без кассы');
            posSelect.appendChild(noTermOpt);

            active.forEach((term) => {
                const o = document.createElement('option');
                o.value = term.id;
                o.textContent = term.name + (term.serial_number ? ` (${term.serial_number})` : '');
                posSelect.appendChild(o);
            });
            posSelect.value = unavailableDraftTerminalId;

            if (posSelectHint) posSelectHint.style.display = 'none';
            if (posSelectError) posSelectError.classList.remove('is-hidden');
            if (posSelectRetryBtn) posSelectRetryBtn.style.display = 'none';
            if (posSelectErrorText) {
                posSelectErrorText.textContent = termLabel
                    ? (t.pos_draft_terminal_inactive || (isEn
                        ? 'The register from this draft ({name}) is deactivated. Select another register or confirm issuing without one.'
                        : 'Касса из черновика ({name}) деактивирована. Выберите другую кассу или подтвердите выпуск без кассы.')).replace('{name}', termLabel)
                    : (t.pos_draft_terminal_unavailable || (isEn
                        ? 'The register saved in this draft is no longer available. Select another register or confirm issuing without one.'
                        : 'Сохранённая в черновике касса больше недоступна. Выберите другую кассу или подтвердите выпуск без кассы.'));
            }
            if (posAllowWithoutLabel) {
                posAllowWithoutLabel.textContent = t.pos_allow_without_terminal || (isEn ? 'Issue without a cash register' : 'Выпустить без кассы');
            }
            if (posAllowWithoutCb) posAllowWithoutCb.checked = false;
            if (typeof CustomSelect !== 'undefined') CustomSelect.refreshAll();
            return;
        }

        if (posSelectError) posSelectError.classList.add('is-hidden');
        if (posSelectRetryBtn) posSelectRetryBtn.style.display = '';
        if (posAllowWithoutCb) posAllowWithoutCb.checked = false;
        posSelect.disabled = false;
        const issuingLocId = getIssuingLocationId();
        const savedRaw = getSavedPosTerminalId(issuingLocId);
        const savedId = savedRaw === POS_EXPLICIT_NONE ? '' : savedRaw;
        let targetValue;
        if (preferredId !== undefined) {
            targetValue = String(preferredId || '');
        } else {
            const currentVal = posSelect.value;
            if (currentVal && active.some((term) => String(term.id) === currentVal)) {
                targetValue = currentVal;
            } else if (savedRaw === POS_EXPLICIT_NONE) {
                targetValue = '';
            } else if (savedId && active.some((term) => String(term.id) === savedId)) {
                targetValue = savedId;
            } else if (active.length === 1) {
                targetValue = String(active[0].id);
            } else {
                targetValue = '';
            }
        }
        posSelect.innerHTML = '';

        if (active.length === 0) {
            const opt = document.createElement('option');
            opt.value = '';
            opt.textContent = t.pos_no_terminal || 'Без кассы';
            posSelect.appendChild(opt);
            posSelect.value = '';
            if (posSelectHint) posSelectHint.style.display = 'block';
        } else {
            const opt = document.createElement('option');
            opt.value = '';
            opt.textContent = t.pos_no_terminal || 'Без кассы';
            posSelect.appendChild(opt);
            active.forEach((term) => {
                const o = document.createElement('option');
                o.value = term.id;
                o.textContent = term.name + (term.serial_number ? ` (${term.serial_number})` : '');
                posSelect.appendChild(o);
            });
            if (posSelectHint) posSelectHint.style.display = 'none';
            posSelect.value = active.some((term) => String(term.id) === targetValue) ? targetValue : '';
        }

        if (typeof CustomSelect !== 'undefined') CustomSelect.refreshAll();
    }

    function openTerminalsModal() {
        if (!terminalsModal || !currentShop) return;
        if (!terminalsLoadedOnce && !terminalsLoading && !cashierTerminalsReady) {
            void loadTerminals(currentShop.id);
        }
        renderTerminalsList();
        terminalsModal.classList.remove('is-hidden');
        terminalsModal.setAttribute('aria-hidden', 'false');
        document.documentElement.classList.add('modal-open');
    }

    function closeTerminalsModal() {
        if (!terminalsModal || terminalsModal.classList.contains('closing')) return;
        terminalsModal?.querySelector('.modal-content')?.classList.remove('is-stacked-behind');
        terminalsModal.classList.add('closing');
        setTimeout(() => {
            terminalsModal.classList.remove('closing');
            terminalsModal.classList.add('is-hidden');
            terminalsModal.setAttribute('aria-hidden', 'true');
            syncBodyModalLock();
        }, 250);
    }

    let initialTerminalFormSnapshot = null;

    function readTerminalFormSnapshot() {
        if (!terminalForm) return '';
        const activeToggle = document.getElementById('terminal-active-toggle');
        return JSON.stringify({
            location_id: String(terminalForm.querySelector('[name="location_id"]')?.value || '').trim(),
            name: String(terminalForm.querySelector('[name="name"]')?.value || '').trim(),
            serial_number: String(terminalForm.querySelector('[name="serial_number"]')?.value || '').trim(),
            model: String(terminalForm.querySelector('[name="model"]')?.value || '').trim(),
            location: String(terminalForm.querySelector('[name="location"]')?.value || '').trim(),
            is_active: activeToggle ? Boolean(activeToggle.checked) : true,
        });
    }

    function syncTerminalActiveLock() {
        const activeToggle = document.getElementById('terminal-active-toggle');
        const lockHint = document.getElementById('terminal-archived-lock-hint');
        const branchSelect = document.getElementById('terminal-branch-select');
        const editId = String(document.getElementById('terminal-edit-id')?.value || '').trim();
        if (!activeToggle || !editId) return;
        const selectedLocId = String(branchSelect?.value || '').trim();
        const locs = Array.isArray(currentLocations) ? currentLocations : [];
        const isSelectedLocArchived = Boolean(selectedLocId && !locs.some((l) => String(l.id) === selectedLocId));
        const lockActivation = isSelectedLocArchived && !activeToggle.checked;
        activeToggle.disabled = lockActivation;
        lockHint?.classList.toggle('is-hidden', !lockActivation);
    }

    document.getElementById('terminal-branch-select')?.addEventListener('change', syncTerminalActiveLock);
    document.getElementById('terminal-form-delete-btn')?.addEventListener('click', () => {
        const editId = String(document.getElementById('terminal-edit-id')?.value || '').trim();
        if (!editId) return;
        openDeleteTerminalModal(editId);
    });

    function syncTerminalSaveBtnState() {
        if (!terminalForm) return;
        const submitBtn = terminalForm.querySelector('button[type="submit"]');
        if (!submitBtn) return;
        const editId = String(document.getElementById('terminal-edit-id')?.value || '').trim();
        const branchGroup = document.getElementById('terminal-branch-group');
        const branchVisible = Boolean(branchGroup && !branchGroup.classList.contains('is-hidden'));
        const branchVal = String(terminalForm.querySelector('[name="location_id"]')?.value || '').trim();
        const nameVal = String(terminalForm.querySelector('[name="name"]')?.value || '').trim();
        const serialVal = String(terminalForm.querySelector('[name="serial_number"]')?.value || '').trim();
        const requiredFilled = Boolean(nameVal && serialVal && (!branchVisible || branchVal));
        const isDirty = !editId || initialTerminalFormSnapshot === null || readTerminalFormSnapshot() !== initialTerminalFormSnapshot;
        submitBtn.disabled = !requiredFilled || !isDirty;
    }

    terminalForm?.addEventListener('input', syncTerminalSaveBtnState);
    terminalForm?.addEventListener('change', syncTerminalSaveBtnState);

    function openTerminalForm(editTerm = null) {
        if (!terminalFormModal) return;
        const term = (editTerm && typeof editTerm === 'object' && editTerm.id) ? editTerm : null;
        const t = bizT();
        terminalForm?.reset();
        terminalFormModal.querySelectorAll('.input-group').forEach((grp) => grp.classList.remove('is-invalid'));
        terminalFormModal.querySelectorAll('[data-terminal-error]').forEach((el) => { el.textContent = ''; });

        const headingEl = document.getElementById('terminal-form-heading');
        if (headingEl) {
            headingEl.textContent = term
                ? (t.terminal_edit_title || (bizLang() !== 'ru' ? 'Edit Cash Register' : 'Редактировать кассу'))
                : (t.terminal_form_title || (bizLang() !== 'ru' ? 'New Cash Register' : 'Новый кассовый аппарат'));
        }
        const headingIcon = terminalFormModal.querySelector('.modal-heading-icon i');
        if (headingIcon) {
            headingIcon.className = term ? 'fa-solid fa-pen' : 'fa-solid fa-plus';
        }

        const editIdEl = document.getElementById('terminal-edit-id');
        if (editIdEl) editIdEl.value = term ? String(term.id) : '';

        const branchGroup = document.getElementById('terminal-branch-group');
        const branchSelect = document.getElementById('terminal-branch-select');
        const locs = Array.isArray(currentLocations) ? currentLocations : [];
        const termIsArchivedBranch = Boolean(
            term && term.location_id && !locs.some((l) => String(l.id) === String(term.location_id))
        );

        if (branchSelect) {
            branchSelect.innerHTML = '';
            if (locs.length > 1 || termIsArchivedBranch) {
                if (!term && !activeLocationId) {
                    const ph = document.createElement('option');
                    ph.value = '';
                    ph.textContent = t.terminal_branch_placeholder || (bizLang() !== 'ru' ? 'Select location...' : 'Выберите точку...');
                    branchSelect.appendChild(ph);
                }
                if (termIsArchivedBranch) {
                    const archOpt = document.createElement('option');
                    archOpt.value = String(term.location_id);
                    archOpt.textContent = t.terminal_archived_branch_option || (bizLang() !== 'ru' ? 'Archived location (keep current)' : 'Архивная точка (оставить текущую)');
                    branchSelect.appendChild(archOpt);
                }
                for (const loc of locs) {
                    const opt = document.createElement('option');
                    opt.value = loc.id;
                    opt.textContent = loc.name || 'Main';
                    branchSelect.appendChild(opt);
                }
                if (term) {
                    if (termIsArchivedBranch) {
                        branchSelect.value = String(term.location_id);
                    } else if (term.location_id && locs.some((l) => String(l.id) === String(term.location_id))) {
                        branchSelect.value = String(term.location_id);
                    } else {
                        branchSelect.value = '';
                    }
                } else if (activeLocationId && locs.some((l) => String(l.id) === String(activeLocationId))) {
                    branchSelect.value = String(activeLocationId);
                } else {
                    branchSelect.value = '';
                }
                // Only Owner may transfer an existing terminal between branches
                branchSelect.disabled = Boolean(term && currentRole !== 'owner');
                branchGroup?.classList.remove('is-hidden');
            } else {
                const onlyLoc = locs[0] || null;
                if (onlyLoc) {
                    const opt = document.createElement('option');
                    opt.value = onlyLoc.id;
                    opt.textContent = onlyLoc.name || 'Main';
                    branchSelect.appendChild(opt);
                    branchSelect.value = onlyLoc.id;
                }
                branchSelect.disabled = false;
                branchGroup?.classList.add('is-hidden');
            }
            if (typeof CustomSelect !== 'undefined') {
                if (branchSelect._cs) branchSelect._cs.refresh();
                else if (branchGroup) CustomSelect.init(branchGroup);
            }
        }

        if (term && terminalForm) {
            const nameEl = terminalForm.querySelector('[name="name"]');
            const serialEl = terminalForm.querySelector('[name="serial_number"]');
            const modelEl = terminalForm.querySelector('[name="model"]');
            const locEl = terminalForm.querySelector('[name="location"]');
            if (nameEl) nameEl.value = term.name || '';
            if (serialEl) serialEl.value = term.serial_number || '';
            if (modelEl) modelEl.value = term.model || '';
            if (locEl) locEl.value = term.location || '';
        }

        const activeGroup = document.getElementById('terminal-active-group');
        const activeToggle = document.getElementById('terminal-active-toggle');
        const dangerZone = document.getElementById('terminal-form-danger-zone');
        if (term) {
            if (activeToggle) {
                activeToggle.checked = term.is_active !== false;
                activeToggle.disabled = false;
            }
            activeGroup?.classList.remove('is-hidden');
            dangerZone?.classList.toggle('is-hidden', currentRole !== 'owner');
            syncTerminalActiveLock();
        } else {
            if (activeToggle) {
                activeToggle.checked = true;
                activeToggle.disabled = false;
            }
            activeGroup?.classList.add('is-hidden');
            dangerZone?.classList.add('is-hidden');
            document.getElementById('terminal-archived-lock-hint')?.classList.add('is-hidden');
        }

        initialTerminalFormSnapshot = term ? readTerminalFormSnapshot() : null;
        syncTerminalSaveBtnState();

        terminalsModal?.querySelector('.modal-content')?.classList.add('is-stacked-behind');
        terminalFormModal.classList.remove('is-hidden');
        terminalFormModal.setAttribute('aria-hidden', 'false');
        document.documentElement.classList.add('modal-open');
        const nameField = terminalForm?.querySelector('#terminal-name');
        if (window.innerWidth > 768) {
            requestAnimationFrame(() => requestAnimationFrame(() => nameField?.focus()));
        }
    }

    function closeTerminalForm() {
        if (!terminalFormModal || terminalFormModal.classList.contains('closing')) return;
        terminalsModal?.querySelector('.modal-content')?.classList.remove('is-stacked-behind');
        terminalFormModal.classList.add('closing');
        setTimeout(() => {
            terminalFormModal.classList.remove('closing');
            terminalFormModal.classList.add('is-hidden');
            terminalFormModal.setAttribute('aria-hidden', 'true');
            syncBodyModalLock();
        }, 180);
    }

    function closeDeleteTerminalModal() {
        if (deleteTerminalModal?.classList.contains('is-hidden')) return;
        document.getElementById('cancel-delete-terminal-btn')?.click();
    }

    function validateTerminalForm() {
        const t = bizT();
        const branchEl = terminalForm?.querySelector('[name="location_id"]');
        const nameEl = terminalForm?.querySelector('[name="name"]');
        const serialEl = terminalForm?.querySelector('[name="serial_number"]');
        const focusAndToast = (el, msg) => {
            window.showToast(msg, 'warning');
            if (el) {
                requestAnimationFrame(() => {
                    const target = el._cs?.trigger || el;
                    try { target.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (_) {}
                    target.focus?.();
                });
            }
        };

        if (Array.isArray(currentLocations) && currentLocations.length > 0 && branchEl && !branchEl.disabled && !branchEl.value) {
            focusAndToast(branchEl, t.terminal_required_branch || (bizLang() !== 'ru' ? 'Select a location' : 'Выберите точку'));
            return false;
        }

        if (!nameEl?.value.trim()) {
            focusAndToast(nameEl, t.terminal_required_name || (bizLang() !== 'ru' ? 'Enter a register name' : 'Укажите название аппарата'));
            return false;
        }

        if (!serialEl?.value.trim()) {
            focusAndToast(serialEl, t.terminal_required_serial || (bizLang() !== 'ru' ? 'Enter a serial number' : 'Укажите серийный номер'));
            return false;
        }

        return true;
    }

    terminalForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!currentShop) return;
        if (!validateTerminalForm()) return;
        const btn = terminalForm.querySelector('button[type="submit"]');
        if (btn.disabled) return;
        const t = bizT();
        btn.disabled = true;
        const originalHTML = btn.innerHTML;
        btn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i> ' + (t.terminal_saving || (bizLang() !== 'ru' ? 'Saving...' : 'Сохранение...'));

        try {
            const fd = new FormData(terminalForm);
            const editId = String(fd.get('id') || '').trim();
            const branchSelect = document.getElementById('terminal-branch-select');
            const selectedLocationId = branchSelect && !branchSelect.disabled
                ? (String(branchSelect.value || '').trim() || null)
                : null;
            const payload = {
                name: String(fd.get('name') || '').trim(),
                serial_number: String(fd.get('serial_number') || '').trim(),
                model: String(fd.get('model') || '').trim() || null,
                location: String(fd.get('location') || '').trim() || null
            };

            let data = null;
            let error = null;

            if (editId) {
                const existingTerm = currentTerminals.find((x) => String(x.id) === String(editId));
                if (
                    selectedLocationId
                    && currentRole === 'owner'
                    && String(selectedLocationId) !== String(existingTerm?.location_id || '')
                ) {
                    payload.location_id = selectedLocationId;
                }
                const activeToggle = document.getElementById('terminal-active-toggle');
                if (activeToggle && Boolean(activeToggle.checked) !== Boolean(existingTerm?.is_active !== false)) {
                    payload.is_active = Boolean(activeToggle.checked);
                }
                const res = await client
                    .from('pos_terminals')
                    .update(payload)
                    .eq('id', editId)
                    .eq('shop_id', currentShop.id)
                    .select('id, name, serial_number, model, location, location_id, is_active, created_at')
                    .single();
                data = res.data;
                error = res.error;
            } else {
                const res = await client
                    .from('pos_terminals')
                    .insert([{
                        shop_id: currentShop.id,
                        location_id: selectedLocationId || currentLocations[0]?.id || null,
                        ...payload
                    }])
                    .select('id, name, serial_number, model, location, location_id, is_active, created_at')
                    .single();
                data = res.data;
                error = res.error;
            }

            if (error) {
                if (error.code === '23505') {
                    const serialEl = terminalForm.querySelector('[name="serial_number"]');
                    const grp = serialEl?.closest('.input-group');
                    const errEl = terminalForm.querySelector('[data-terminal-error="serial"]');
                    setFieldError(grp, errEl,
                        t.terminal_duplicate_serial || 'Аппарат с таким серийным номером уже существует');
                } else {
                    logError(editId ? 'biz:updateTerminal' : 'biz:createTerminal', error);
                    window.showToast(
                        t.terminal_save_error || (bizLang() !== 'ru' ? 'Failed to save cash register' : 'Ошибка сохранения кассового аппарата'),
                        'error'
                    );
                }
                return;
            }

            invalidateTerminalsLoad();
            if (editId) {
                const idx = currentTerminals.findIndex((x) => String(x.id) === String(editId));
                if (idx >= 0) currentTerminals[idx] = data;
                else currentTerminals.push(data);
            } else {
                currentTerminals.push(data);
            }
            renderTerminalsWidget();
            renderTerminalsList();
            renderPosSelect();
            renderPosFilterSelect();
            syncCashierSubmitState();
            quickPosPanel.current?.refresh?.();
            closeTerminalForm();
            window.showToast(
                editId
                    ? (t.terminal_updated || (bizLang() !== 'ru' ? 'Cash register updated' : 'Кассовый аппарат обновлён'))
                    : (t.terminal_saved || 'Кассовый аппарат добавлен'),
                'success'
            );
        } catch (err) {
            logError('biz:saveTerminalCatch', err);
            window.showToast(
                t.terminal_save_error || (bizLang() !== 'ru' ? 'Failed to save cash register' : 'Ошибка сохранения кассового аппарата'),
                'error'
            );
        } finally {
            btn.disabled = false;
            btn.innerHTML = originalHTML;
        }
    });

    let activeDeleteTerminalConfirm = null;
    const confirmDeleteTerminalBtn = document.getElementById('confirm-delete-terminal-btn');
    const confirmDeleteTerminalLabel = document.getElementById('confirm-delete-terminal-label');
    if (confirmDeleteTerminalBtn) {
        attachHoldToConfirm(confirmDeleteTerminalBtn, {
            duration: 1200,
            labelEl: confirmDeleteTerminalLabel || confirmDeleteTerminalBtn,
            getHintText: () => {
                const t = bizT();
                return t.hold_to_confirm_hint || (bizLang() !== 'ru' ? 'Hold 1.2s' : 'Удерживайте 1.2с');
            },
            canStart: () => Boolean(
                activeDeleteTerminalConfirm &&
                !confirmDeleteTerminalBtn.disabled &&
                deleteTerminalModal &&
                !deleteTerminalModal.classList.contains('is-hidden')
            ),
            onConfirm: () => {
                const fn = activeDeleteTerminalConfirm;
                if (typeof fn === 'function') fn();
            },
        });
    }

    function openDeleteTerminalModal(terminalId) {
        if (!deleteTerminalModal || !currentShop) return;
        if (terminalsDeleteCleanup) terminalsDeleteCleanup();
        const t = bizT();
        const confirmBtn = confirmDeleteTerminalBtn || document.getElementById('confirm-delete-terminal-btn');
        const labelEl = confirmDeleteTerminalLabel || document.getElementById('confirm-delete-terminal-label') || confirmBtn;
        const cancelBtn = document.getElementById('cancel-delete-terminal-btn');
        const openedFromForm = Boolean(terminalFormModal && !terminalFormModal.classList.contains('is-hidden'));
        if (openedFromForm) {
            terminalFormModal?.querySelector('.modal-content')?.classList.add('is-stacked-behind');
        } else {
            terminalsModal?.querySelector('.modal-content')?.classList.add('is-stacked-behind');
        }
        deleteTerminalModal.classList.remove('is-hidden');
        document.documentElement.classList.add('modal-open');

        const isRu = bizLang() === 'ru';
        const baseLabel = t.delete_btn || (isRu ? 'Удалить' : 'Delete');
        const holdHint = t.hold_to_confirm_hint || (isRu ? 'Удерживайте 1.2с' : 'Hold 1.2s');
        const holdLabel = `${baseLabel} · ${holdHint}`;

        resetHoldToConfirm(confirmBtn);
        confirmBtn.disabled = false;
        confirmBtn.classList.add('btn-hold-confirm');
        labelEl.textContent = holdLabel;

        const handleConfirm = async () => {
            if (confirmBtn.disabled) return;
            confirmBtn.disabled = true;
            activeDeleteTerminalConfirm = null;
            labelEl.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i>';
            try {
                const { data, error } = await client.rpc('manage_pos_terminal_delete_or_archive', {
                    p_terminal_id: terminalId
                });
                if (error) throw error;

                invalidateTerminalsLoad();
                if (data?.action === 'archived') {
                    const term = currentTerminals.find((x) => String(x.id) === String(terminalId));
                    if (term) term.is_active = false;
                    window.showToast(
                        t.terminal_in_use_deactivated || 'Касса используется в чеках — она деактивирована',
                        'warning'
                    );
                } else {
                    currentTerminals = currentTerminals.filter((x) => String(x.id) !== String(terminalId));
                    window.showToast(t.terminal_deleted || 'Кассовый аппарат удалён', 'success');
                }

                renderTerminalsWidget();
                renderTerminalsList();
                renderPosSelect();
                renderPosFilterSelect();
                syncCashierSubmitState();
                quickPosPanel.current?.refresh?.();
                handleCancel(true);
            } catch (e) {
                logError('biz:deleteTerminal', e);
                window.showToast(
                    t.terminal_delete_error || (bizLang() !== 'ru' ? 'Error deleting register' : 'Ошибка при удалении аппарата'),
                    'error'
                );
                resetHoldToConfirm(confirmBtn);
                confirmBtn.disabled = false;
                labelEl.textContent = holdLabel;
                activeDeleteTerminalConfirm = handleConfirm;
            }
        };

        const handleCancel = (alsoCloseForm = false) => {
            resetHoldToConfirm(confirmBtn);
            activeDeleteTerminalConfirm = null;
            terminalFormModal?.querySelector('.modal-content')?.classList.remove('is-stacked-behind');
            if (alsoCloseForm && terminalFormModal && !terminalFormModal.classList.contains('is-hidden')) {
                closeTerminalForm();
            } else if (!terminalFormModal || terminalFormModal.classList.contains('is-hidden')) {
                terminalsModal?.querySelector('.modal-content')?.classList.remove('is-stacked-behind');
            }
            if (deleteTerminalModal.classList.contains('closing')) return;
            deleteTerminalModal.classList.add('closing');
            setTimeout(() => {
                deleteTerminalModal.classList.add('is-hidden');
                deleteTerminalModal.classList.remove('closing');
                syncBodyModalLock();
                cleanup();
            }, 200);
        };

        const onCancelClick = () => handleCancel(false);

        const handleOutside = (e) => {
            if (e.target === deleteTerminalModal || e.target.classList.contains('modal-backdrop')) handleCancel(false);
        };

        const cleanup = () => {
            activeDeleteTerminalConfirm = null;
            cancelBtn.removeEventListener('click', onCancelClick);
            deleteTerminalModal.removeEventListener('click', handleOutside);
            terminalsDeleteCleanup = null;
        };

        activeDeleteTerminalConfirm = handleConfirm;
        cancelBtn.addEventListener('click', onCancelClick);
        deleteTerminalModal.addEventListener('click', handleOutside);
        terminalsDeleteCleanup = cleanup;
    }

    document.getElementById('open-terminals-btn')?.addEventListener('click', openTerminalsModal);
    document.getElementById('close-terminals-modal')?.addEventListener('click', closeTerminalsModal);
    document.getElementById('add-terminal-btn')?.addEventListener('click', () => openTerminalForm(null));
    document.getElementById('close-terminal-form')?.addEventListener('click', closeTerminalForm);
    document.getElementById('cancel-terminal-form')?.addEventListener('click', closeTerminalForm);
    terminalsModal?.addEventListener('click', (e) => {
        if (e.target === terminalsModal || e.target.classList.contains('modal-backdrop')) closeTerminalsModal();
    });
    terminalFormModal?.addEventListener('click', (e) => {
        if (e.target === terminalFormModal || e.target.classList.contains('modal-backdrop')) closeTerminalForm();
    });

    attachModalA11y(terminalsModal, {
        mode: 'hidden',
        onClose: () => {
            if (terminalFormModal?.classList.contains('is-hidden') && deleteTerminalModal?.classList.contains('is-hidden')) {
                closeTerminalsModal();
            }
        }
    });
    attachModalA11y(terminalFormModal, {
        mode: 'hidden',
        onClose: () => {
            if (deleteTerminalModal && !deleteTerminalModal.classList.contains('is-hidden')) return;
            closeTerminalForm();
        }
    });
    attachModalA11y(deleteTerminalModal, { mode: 'hidden', onClose: () => closeDeleteTerminalModal() });

    // === Product Catalog (Assortment) + Receipt Autocomplete + Multi-select Picker ===

    const catalogPickerModal = document.getElementById('catalog-picker-modal');
    const pickerListEl = document.getElementById('catalog-picker-list');
    const pickerEmptyEl = document.getElementById('picker-empty-msg');
    const pickerSearchInput = document.getElementById('picker-search-input');
    const pickerSearchClear = document.getElementById('picker-search-clear');
    const pickerKindChipsEl = document.getElementById('picker-kind-chips');
    const pickerCategoryChipsEl = document.getElementById('picker-category-chips');
    const pickerApplyBtn = document.getElementById('apply-catalog-picker');
    const pickerApplyLabel = document.getElementById('apply-catalog-picker-label');

    let currentShopProducts = [];

    let pickerSearchQuery = '';
    let pickerKindFilter = 'all';
    let pickerCategoryFilter = 'all';
    let pickerQuantities = new Map();

    function getCategoryLabel(code) {
        if (!code) return '';
        if (typeof window.getDeviceTypeLabel === 'function') {
            return window.getDeviceTypeLabel(code, bizLang()) || code;
        }
        return code;
    }

    function getCategoryIconClass(code) {
        if (code && window.DEVICE_ICONS && Object.prototype.hasOwnProperty.call(window.DEVICE_ICONS, code)) {
            return window.DEVICE_ICONS[code];
        }
        return 'fa-box';
    }

    function formatCatalogCount(n) {
        const t = bizT();
        const lang = bizLang();
        if (n === 0) return t.catalog_count_zero || (lang !== 'ru' ? 'No products' : 'Нет товаров');
        if (lang !== 'ru') {
            return (n === 1 ? (t.catalog_count_one || '{n} product') : (t.catalog_count_many || '{n} products')).replace('{n}', String(n));
        }
        const mod10 = n % 10;
        const mod100 = n % 100;
        if (mod10 === 1 && mod100 !== 11) return (t.catalog_count_one || '{n} товар').replace('{n}', String(n));
        if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return (t.catalog_count_few || '{n} товара').replace('{n}', String(n));
        return (t.catalog_count_many || '{n} товаров').replace('{n}', String(n));
    }

    function renderCatalogWidget() {
        const label = document.getElementById('catalog-count-label');
        if (label) label.textContent = formatCatalogCount(currentShopProducts.length);
    }

    let catalogLoadSeq = 0;
    let catalogLoadedOnce = false;
    let catalogLastLoadedAt = 0;
    let catalogLoadFailed = false;

    async function loadShopProducts(shopId) {
        const seq = ++catalogLoadSeq;
        if (!shopId || !currentClient) {
            currentShopProducts = [];
            renderCatalogWidget();
            return false;
        }
        try {
            const allProducts = [];
            const PAGE_SIZE = 1000;
            const MAX_PRODUCTS = 5000;
            for (let offset = 0; offset < MAX_PRODUCTS; offset += PAGE_SIZE) {
                const { data, error } = await currentClient
                    .from('shop_products')
                    .select('id, shop_id, name, item_kind, sku, price, price_incl_vat, vat_rate, warranty_months, warranty_days, category, is_active')
                    .eq('shop_id', shopId)
                    .eq('is_active', true)
                    .order('name', { ascending: true })
                    .range(offset, offset + PAGE_SIZE - 1);
                if (error) throw error;
                if (seq !== catalogLoadSeq || currentShop?.id !== shopId) return false;
                if (!Array.isArray(data) || data.length === 0) break;
                allProducts.push(...data);
                if (data.length < PAGE_SIZE) break;
            }
            if (seq !== catalogLoadSeq || currentShop?.id !== shopId) return false;
            currentShopProducts = allProducts;
            catalogLoadedOnce = true;
            catalogLastLoadedAt = Date.now();
            catalogLoadFailed = false;
            renderCatalogWidget();
            return true;
        } catch (err) {
            if (seq !== catalogLoadSeq) return false;
            if (currentShop?.id === shopId) catalogLoadFailed = true;
            logError('biz:loadShopProducts', err);
            return false;
        }
    }

    let recentUnfilteredReceipts = [];

    function getPastReceiptProducts() {
        const catalogNames = new Set(currentShopProducts.map(p => String(p.name || '').trim().toLowerCase()));
        const seen = new Map();
        const sourceReceipts = recentUnfilteredReceipts.length > 0 ? recentUnfilteredReceipts : (currentReceiptsList || []);
        for (const r of sourceReceipts) {
            const items = Array.isArray(r.receipt_items) ? r.receipt_items : [];
            for (const it of items) {
                const name = String(it.item_name || '').trim();
                if (!name) continue;
                const key = name.toLowerCase();
                if (catalogNames.has(key) || seen.has(key)) continue;
                const qty = Math.max(1, parseInt(it.qty, 10) || 1);
                const vatRate = Number.isFinite(parseFloat(it.vat_rate)) ? Math.max(0, parseFloat(it.vat_rate)) : 0;
                const discountRate = Number.isFinite(parseFloat(it.discount_rate)) ? Math.min(99.99, Math.max(0, parseFloat(it.discount_rate))) : 0;
                const discountFactor = 1 - discountRate / 100;
                const rawUnit = it.unit_price != null && Number.isFinite(parseFloat(it.unit_price))
                    ? parseFloat(it.unit_price)
                    : null;
                const grossTotal = it.gross_total != null && Number.isFinite(parseFloat(it.gross_total))
                    ? parseFloat(it.gross_total)
                    : null;
                const round2 = (v) => Math.round(v * 100) / 100;

                let price = 0;
                let priceInclVat = false;
                if (vatRate > 0 && grossTotal != null && discountFactor > 0) {
                    const grossUnit = grossTotal / (qty * discountFactor);
                    const grossUnit2 = round2(grossUnit);
                    const netUnit2 = rawUnit != null ? round2(rawUnit) : null;
                    const grossMatches = Math.abs(round2(grossUnit2 * qty * discountFactor) - round2(grossTotal)) < 0.005;
                    const netIsFractional = rawUnit != null && Math.abs(rawUnit - netUnit2) > 0.0001;
                    const netRecomputedGross = netUnit2 != null
                        ? round2(round2(netUnit2 * qty * discountFactor) * (1 + vatRate / 100))
                        : null;
                    const netMismatch = netRecomputedGross != null && Math.abs(netRecomputedGross - round2(grossTotal)) >= 0.005;
                    if (grossMatches && (netIsFractional || netMismatch || rawUnit == null)) {
                        price = grossUnit2;
                        priceInclVat = true;
                    } else if (netUnit2 != null) {
                        price = netUnit2;
                        priceInclVat = false;
                    } else {
                        price = grossUnit2;
                        priceInclVat = true;
                    }
                } else if (rawUnit != null) {
                    price = round2(rawUnit);
                } else if (grossTotal != null && discountFactor > 0) {
                    price = round2(grossTotal / (qty * discountFactor));
                }

                seen.set(key, {
                    id: `hist_${key}`,
                    name,
                    item_kind: it.item_kind === 'service' ? 'service' : 'product',
                    sku: '',
                    price: Math.max(0, price),
                    price_incl_vat: priceInclVat,
                    vat_rate: vatRate,
                    warranty_months: Math.max(0, parseInt(it.warranty_months, 10) || 0),
                    warranty_days: Math.max(0, parseInt(it.warranty_days, 10) || 0),
                    category: String(it.category || '').trim(),
                    _source: 'history',
                });
                if (seen.size >= 100) break;
            }
            if (seen.size >= 100) break;
        }
        return Array.from(seen.values());
    }

    function renderKindSegmentedControl(containerEl, activeKind, products, onSelect) {
        if (!containerEl) return;
        const list = products || [];
        const serviceCount = list.filter((p) => p.item_kind === 'service').length;
        if (serviceCount === 0) {
            containerEl.classList.add('is-hidden');
            containerEl.innerHTML = '';
            delete containerEl.dataset.activeKind;
            return;
        }
        const productCount = list.length - serviceCount;
        const t = bizT();
        const lang = bizLang();
        const opts = [
            { val: 'all', icon: 'fa-layer-group', label: t.kind_all || (lang !== 'ru' ? 'All' : 'Все'), count: list.length },
            { val: 'product', icon: 'fa-box', label: t.kind_products_plural || (lang !== 'ru' ? 'Products' : 'Товары'), count: productCount },
            { val: 'service', icon: 'fa-screwdriver-wrench', label: t.kind_services_plural || (lang !== 'ru' ? 'Services' : 'Услуги'), count: serviceCount },
        ];

        containerEl.classList.remove('is-hidden');
        // Reuse existing DOM nodes so the sliding thumb transitions smoothly on click
        const existingBtns = containerEl.querySelectorAll('.catalog-kind-seg-btn');
        if (existingBtns.length !== 3) {
            containerEl.innerHTML = `
                <span class="catalog-kind-thumb" aria-hidden="true"></span>
                ${opts.map((o) => `
                    <button type="button" class="catalog-kind-seg-btn" data-kind-val="${o.val}" aria-pressed="false">
                        <i class="fa-solid ${o.icon}" aria-hidden="true"></i>
                        <span class="catalog-kind-seg-label">${escapeHtml(o.label)}</span>
                        <span class="catalog-kind-seg-count">${o.count}</span>
                    </button>
                `).join('')}`;
        } else {
            opts.forEach((o, i) => {
                const btn = existingBtns[i];
                const lbl = btn.querySelector('.catalog-kind-seg-label');
                const cnt = btn.querySelector('.catalog-kind-seg-count');
                if (lbl) lbl.textContent = o.label;
                if (cnt) cnt.textContent = String(o.count);
            });
        }

        containerEl.dataset.activeKind = activeKind;
        containerEl.querySelectorAll('.catalog-kind-seg-btn').forEach((btn) => {
            const isAct = btn.dataset.kindVal === activeKind;
            btn.classList.toggle('is-active', isAct);
            btn.setAttribute('aria-pressed', isAct ? 'true' : 'false');
        });
        containerEl.onclick = (e) => {
            const btn = e.target.closest('.catalog-kind-seg-btn');
            if (!btn) return;
            const next = btn.dataset.kindVal || 'all';
            if (next === containerEl.dataset.activeKind) return;
            window.haptic?.('selection');
            onSelect(next);
        };
    }

    function renderCategoryChips(containerEl, activeCat, onSelect, sourceProducts = currentShopProducts, kindAccent = 'all') {
        if (!containerEl) return;
        const cats = [...new Set((sourceProducts || []).map(p => (p.category || '').trim()).filter(Boolean))];
        if (cats.length < 2) {
            containerEl.classList.add('is-hidden');
            containerEl.innerHTML = '';
            return;
        }
        const t = bizT();
        const lang = bizLang();
        const allLabel = t.catalog_filter_all_cats || (lang !== 'ru' ? 'All categories' : 'Все категории');
        containerEl.dataset.kindAccent = kindAccent;
        containerEl.innerHTML = [
            `<button type="button" class="catalog-cat-chip${activeCat === 'all' ? ' active' : ''}" data-cat="all">${escapeHtml(allLabel)}</button>`,
            ...cats.map(cat => `<button type="button" class="catalog-cat-chip${activeCat === cat ? ' active' : ''}" data-cat="${escapeHtml(cat)}"><i class="fa-solid ${getCategoryIconClass(cat)}" aria-hidden="true"></i> ${escapeHtml(getCategoryLabel(cat))}</button>`)
        ].join('');
        containerEl.classList.remove('is-hidden');
        containerEl.onclick = (e) => {
            const btn = e.target.closest('.catalog-cat-chip');
            if (!btn) return;
            onSelect(btn.dataset.cat || 'all');
        };
    }

    function filterProducts(products, query, catFilter) {
        const q = String(query || '').trim().toLowerCase();
        return (products || []).filter(p => {
            if (catFilter !== 'all' && (p.category || '').trim() !== catFilter) return false;
            if (!q) return true;
            return String(p.name || '').toLowerCase().includes(q)
                || String(p.sku || '').toLowerCase().includes(q);
        });
    }

    function buildProductMetaText(p) {
        const t = bizT();
        const lang = bizLang();
        const parts = [];
        if (p.sku) parts.push(`SKU: ${p.sku}`);
        if (Number(p.vat_rate) > 0) {
            const vatBase = `${t.vat_word || (lang !== 'ru' ? 'VAT:' : 'НДС:')} ${p.vat_rate}%`;
            const vatMode = p.price_incl_vat
                ? (lang !== 'ru' ? 'incl.' : 'вкл.')
                : (p._source === 'history' ? (lang !== 'ru' ? 'excl.' : 'без НДС') : '');
            parts.push(vatMode ? `${vatBase} (${vatMode})` : vatBase);
        }
        if (Number(p.warranty_days) > 0) parts.push(`${p.warranty_days} ${t.warranty_days_suffix || (lang !== 'ru' ? 'd.' : 'дн.')}`);
        else if (Number(p.warranty_months) > 0) parts.push(`${p.warranty_months} ${t.warranty_suffix || (lang !== 'ru' ? 'mo.' : 'мес.')}`);
        if (p.category) parts.push(getCategoryLabel(p.category));
        return parts.join(', ');
    }

    function openCatalogModal() {
        if (!isManagerOrOwner()) return;
        openBusinessPanel(catalogPanel, panel => panel.open());
    }
    const openCatalogBtn = document.getElementById('open-catalog-btn');
    openCatalogBtn?.addEventListener('click', openCatalogModal);
    bindPanelPreload(openCatalogBtn, catalogPanel);

    function getProductVatRate(product) {
        return Number(product.vat_rate ?? currentShop?.default_vat_rate) || 0;
    }

    // --- Helper: apply a catalog/history product to a receipt row ---
    function fillReceiptItemRow(row, prod, qty = null) {
        if (!row || !prod) return;
        setRowItemKind(row, prod.item_kind === 'service' ? 'service' : 'product');
        const nameEl = row.querySelector('[data-field="item_name"]');
        const qtyEl = row.querySelector('[data-field="qty"]');
        const priceEl = row.querySelector('[data-field="price"]');
        const vatEl = row.querySelector('[data-field="vat_rate"]');
        const warEl = row.querySelector('[data-field="warranty_months"]');
        const catEl = row.querySelector('[data-field="category"]');

        if (nameEl) nameEl.value = prod.name || '';
        if (prod.id && !String(prod.id).startsWith('hist_')) row.dataset.catalogProductId = String(prod.id);
        else delete row.dataset.catalogProductId;
        if (prod.sku) row.dataset.catalogSku = String(prod.sku);
        else delete row.dataset.catalogSku;
        if (qty !== null && qtyEl) qtyEl.value = String(Math.max(1, qty));
        const vat = getProductVatRate(prod);
        if (vatEl) vatEl.value = prod.vat_rate != null || vat > 0 ? String(vat) : '';
        const price = Number(prod.price);
        if (priceEl && prod.price != null && Number.isFinite(price)) {
            displayCatalogLinePrice(row, price, vat, Boolean(prod.price_incl_vat));
        } else if (priceEl) {
            priceEl.value = '';
            catalogLinePrices.delete(row);
        }
        if (warEl) {
            const pDays = Math.trunc(Number(prod.warranty_days) || 0);
            if (pDays > 0) {
                setRowWarrantyUnit(row, 'days');
                warEl.value = String(pDays);
            } else {
                setRowWarrantyUnit(row, 'months');
                warEl.value = prod.warranty_months != null ? String(prod.warranty_months) : '';
            }
            syncRowWarrantyChips(row);
        }
        if (catEl) {
            catEl.value = prod.category || '';
            if (catEl._cs) catEl._cs.refresh();
        }
        row.classList.remove('is-invalid');
        const errEl = row.querySelector('[data-item-error]');
        if (errEl) errEl.textContent = '';
        row.classList.remove('item-row-flash');
        void row.offsetWidth;
        row.classList.add('item-row-flash');
        setTimeout(() => row.classList.remove('item-row-flash'), 650);
        updateTotalPreview();
    }

    // --- Receipt Row Item-Name Autocomplete (Catalog + Past Receipts) ---
    function getItemAutocompleteCandidates(query, kind = 'product') {
        const q = String(query || '').trim().toLowerCase();
        const targetKind = kind === 'service' ? 'service' : 'product';
        const catalogPool = currentShopProducts.map(p => ({ ...p, _source: 'catalog' }));
        const historyPool = getPastReceiptProducts();
        const combined = [...catalogPool, ...historyPool].filter(
            (p) => (p.item_kind === 'service' ? 'service' : 'product') === targetKind
        );
        if (!q) return combined.slice(0, 6);
        const starts = [];
        const contains = [];
        for (const p of combined) {
            const n = String(p.name || '').toLowerCase();
            const s = String(p.sku || '').toLowerCase();
            if (n.startsWith(q) || (s && s.startsWith(q))) starts.push(p);
            else if (n.includes(q) || (s && s.includes(q))) contains.push(p);
        }
        return [...starts, ...contains].slice(0, 6);
    }

    function closeAllItemAutocompletes() {
        itemsList?.querySelectorAll('[data-item-autocomplete]').forEach(el => {
            el.classList.add('is-hidden');
        });
    }

    function renderRowAutocomplete(row, query) {
        const listEl = row?.querySelector('[data-item-autocomplete]');
        if (!listEl) return;
        const rowKind = row.querySelector('[data-field="item_kind"]')?.value === 'service' ? 'service' : 'product';
        const candidates = getItemAutocompleteCandidates(query, rowKind);
        if (candidates.length === 0) {
            listEl.classList.add('is-hidden');
            return;
        }
        const t = bizT();
        const lang = bizLang();
        listEl._candidates = candidates;
        listEl._activeIndex = -1;
        const svcLabel = t.kind_service || (lang !== 'ru' ? 'Service' : 'Услуга');
        listEl.innerHTML = candidates.map((p, idx) => {
            const isHist = p._source === 'history';
            const isSvc = p.item_kind === 'service';
            const badgeText = isHist
                ? (t.ac_source_history || (lang !== 'ru' ? 'Past receipts' : 'Из чеков'))
                : (t.ac_source_catalog || (lang !== 'ru' ? 'Catalog' : 'Каталог'));
            const svcBadge = isSvc ? `<span class="service-kind-badge">${escapeHtml(svcLabel)}</span>` : '';
            const meta = buildProductMetaText(p);
            return `
                <button type="button" class="item-ac-option" data-ac-idx="${idx}" role="option">
                    <span class="item-ac-main">
                        <span class="item-ac-name">${escapeHtml(p.name)}</span>
                        <span class="item-ac-meta">
                            ${svcBadge}
                            <span class="item-ac-badge${isHist ? ' is-history' : ''}">${escapeHtml(badgeText)}</span>
                            ${meta ? `<span>${escapeHtml(meta)}</span>` : ''}
                        </span>
                    </span>
                    <span class="item-ac-price">${escapeHtml(fmtMoney(p.price || 0))}</span>
                </button>`;
        }).join('');
        listEl.classList.remove('is-hidden');
    }

    let isPointerInItemAc = false;

    itemsList?.addEventListener('pointerdown', (e) => {
        isPointerInItemAc = Boolean(e.target.closest('[data-item-autocomplete]'));
    });

    itemsList?.addEventListener('focusin', (e) => {
        const input = e.target.closest('[data-field="item_name"]');
        if (!input) return;
        const row = input.closest('[data-item-row]');
        closeAllItemAutocompletes();
        renderRowAutocomplete(row, input.value);
    });

    itemsList?.addEventListener('input', (e) => {
        const input = e.target.closest('[data-field="item_name"]');
        if (!input) return;
        const row = input.closest('[data-item-row]');
        renderRowAutocomplete(row, input.value);
    });

    itemsList?.addEventListener('keydown', (e) => {
        const input = e.target.closest('[data-field="item_name"]');
        if (!input) return;
        const row = input.closest('[data-item-row]');
        const listEl = row?.querySelector('[data-item-autocomplete]');
        if (!listEl || listEl.classList.contains('is-hidden')) return;
        const opts = [...listEl.querySelectorAll('.item-ac-option')];
        if (!opts.length) return;

        if (e.key === 'ArrowDown') {
            e.preventDefault();
            listEl._activeIndex = (listEl._activeIndex + 1) % opts.length;
            opts.forEach((o, i) => o.classList.toggle('is-active', i === listEl._activeIndex));
            opts[listEl._activeIndex]?.scrollIntoView({ block: 'nearest' });
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            listEl._activeIndex = (listEl._activeIndex - 1 + opts.length) % opts.length;
            opts.forEach((o, i) => o.classList.toggle('is-active', i === listEl._activeIndex));
            opts[listEl._activeIndex]?.scrollIntoView({ block: 'nearest' });
        } else if (e.key === 'Enter' && listEl._activeIndex >= 0) {
            e.preventDefault();
            const prod = listEl._candidates?.[listEl._activeIndex];
            if (prod) {
                fillReceiptItemRow(row, prod);
                closeAllItemAutocompletes();
            }
        } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            closeAllItemAutocompletes();
        }
    });

    itemsList?.addEventListener('click', (e) => {
        const opt = e.target.closest('.item-ac-option');
        if (!opt) return;
        e.preventDefault();
        const listEl = opt.closest('[data-item-autocomplete]');
        const row = opt.closest('[data-item-row]');
        const idx = parseInt(opt.dataset.acIdx, 10);
        const prod = listEl?._candidates?.[idx];
        if (prod && row) {
            fillReceiptItemRow(row, prod);
            closeAllItemAutocompletes();
        }
    });

    itemsList?.addEventListener('focusout', (e) => {
        const input = e.target.closest('[data-field="item_name"]');
        if (!input) return;
        setTimeout(() => {
            if (isPointerInItemAc) {
                isPointerInItemAc = false;
                return;
            }
            if (!document.activeElement?.closest('[data-item-autocomplete]')) {
                closeAllItemAutocompletes();
            }
        }, 160);
    });

    document.addEventListener('pointerdown', (e) => {
        if (!e.target.closest('.item-name-autocomplete-wrap')) {
            closeAllItemAutocompletes();
        }
    });

    // --- Multi-Select Catalog Picker Modal inside Create Receipt ---
    let pickerCatalogReady = false;
    let pickerCatalogRequest = 0;
    const pickerSeenProducts = new Map();
    const pickerChangedItems = new Map();
    const pickerCatalogStatus = document.getElementById('catalog-picker-refresh-status');
    const pickerChangesEl = document.getElementById('catalog-picker-changes');

    function updatePickerCatalogStatus(key) {
        if (!pickerCatalogStatus) return;
        pickerCatalogStatus.classList.toggle('is-hidden', !key);
        if (key) pickerCatalogStatus.dataset.i18n = key;
        else delete pickerCatalogStatus.dataset.i18n;
        pickerCatalogStatus.textContent = key ? window.t(key) : '';
    }

    function renderPickerChangedItems() {
        if (!pickerChangesEl) return;
        if (pickerChangedItems.size === 0) {
            pickerChangesEl.classList.add('is-hidden');
            pickerChangesEl.innerHTML = '';
            return;
        }
        const t = bizT();
        const isEn = bizLang() !== 'ru';
        const removedTxt = t.catalog_picker_item_removed || (isEn ? 'Removed from catalog' : 'Удалена из каталога');
        const updatedMetaTxt = t.catalog_picker_item_updated_meta || (isEn ? 'Details updated' : 'Параметры изменены');
        const confirmTxt = t.catalog_picker_confirm_changes || (isEn ? 'Confirm updated items' : 'Подтвердить изменения');

        const rowsHtml = [...pickerChangedItems.values()].map((entry) => {
            const label = entry.sku ? `${entry.name} (${entry.sku})` : entry.name;
            let detailHtml;
            if (entry.removed) {
                detailHtml = `<span class="catalog-picker-change-removed">${escapeHtml(removedTxt)}</span>`;
            } else if (entry.oldPrice !== entry.newPrice) {
                detailHtml = `<span class="catalog-picker-change-price">
                    <span class="catalog-picker-change-old">${escapeHtml(fmtMoney(entry.oldPrice))}</span>
                    <span aria-hidden="true">→</span>
                    <span class="catalog-picker-change-new">${escapeHtml(fmtMoney(entry.newPrice))}</span>
                </span>`;
            } else {
                detailHtml = `<span class="catalog-picker-change-new">${escapeHtml(updatedMetaTxt)}</span>`;
            }
            return `<li class="catalog-picker-change-item">
                <span class="catalog-picker-change-name">${escapeHtml(label)}</span>
                ${detailHtml}
            </li>`;
        }).join('');

        pickerChangesEl.innerHTML = `
            <ul class="catalog-picker-changes-list">${rowsHtml}</ul>
            <div class="catalog-picker-changes-actions">
                <button type="button" class="btn btn-outline btn-sm" id="catalog-picker-confirm-changes-btn">
                    ${escapeHtml(confirmTxt)}
                </button>
            </div>`;
        pickerChangesEl.classList.remove('is-hidden');
        pickerChangesEl.querySelector('#catalog-picker-confirm-changes-btn')?.addEventListener('click', () => {
            pickerChangedItems.forEach((entry) => {
                if (!entry.removed && entry.newProduct) {
                    pickerSeenProducts.set(entry.id, {
                        product: { ...entry.newProduct },
                        snapshot: JSON.stringify(entry.newProduct),
                    });
                } else {
                    pickerSeenProducts.delete(entry.id);
                }
            });
            pickerChangedItems.clear();
            renderPickerChangedItems();
            updatePickerCatalogStatus('');
            updatePickerApplyButton();
        }, { once: true });
    }

    function updatePickerApplyButton() {
        if (!pickerApplyBtn || !pickerApplyLabel) return;
        let totalQty = 0;
        pickerQuantities.forEach(q => { totalQty += q; });
        pickerApplyBtn.disabled = !pickerCatalogReady || totalQty === 0 || pickerChangedItems.size > 0;
        const t = bizT();
        const lang = bizLang();
        if (totalQty > 0) {
            const tpl = t.catalog_picker_apply_count || (lang !== 'ru' ? 'Add to receipt ({n})' : 'Добавить в чек ({n})');
            pickerApplyLabel.textContent = tpl.replace('{n}', String(totalQty));
        } else {
            pickerApplyLabel.textContent = t.catalog_picker_apply || (lang !== 'ru' ? 'Add to receipt' : 'Добавить в чек');
        }
    }

    function renderCatalogPickerList({ animate = false } = {}) {
        if (!pickerListEl) return;
        const t = bizT();
        const lang = bizLang();
        const hasServices = currentShopProducts.some((p) => p.item_kind === 'service');
        if (!hasServices) pickerKindFilter = 'all';
        renderKindSegmentedControl(pickerKindChipsEl, pickerKindFilter, currentShopProducts, (next) => {
            pickerKindFilter = next;
            pickerCategoryFilter = 'all';
            renderCatalogPickerList({ animate: true });
        });

        const kindScoped = pickerKindFilter === 'all'
            ? currentShopProducts
            : currentShopProducts.filter((p) => (p.item_kind === 'service' ? 'service' : 'product') === pickerKindFilter);

        renderCategoryChips(pickerCategoryChipsEl, pickerCategoryFilter, (nextCat) => {
            if (nextCat === pickerCategoryFilter) return;
            pickerCategoryFilter = nextCat;
            renderCatalogPickerList({ animate: true });
        }, kindScoped, pickerKindFilter);

        const pool = currentShopProducts;
        if (pool.length === 0) {
            pickerListEl.innerHTML = '';
            pickerListEl.style.display = 'none';
            if (pickerEmptyEl) pickerEmptyEl.style.display = 'block';
            updatePickerApplyButton();
            return;
        }
        if (pickerEmptyEl) pickerEmptyEl.style.display = 'none';
        pickerListEl.style.display = '';

        const filtered = filterProducts(kindScoped, pickerSearchQuery, pickerCategoryFilter);
        if (filtered.length === 0) {
            pickerListEl.innerHTML = `<div class="empty-state" style="padding:1.5rem 0;"><p>${escapeHtml(window.t('ui_no_matching_items'))}</p></div>`;
            updatePickerApplyButton();
            return;
        }

        const svcLabel = t.kind_service || (lang !== 'ru' ? 'Service' : 'Услуга');
        filtered.forEach((p) => {
            if (!pickerChangedItems.has(p.id)) {
                pickerSeenProducts.set(p.id, { product: { ...p }, snapshot: JSON.stringify(p) });
            }
        });
        pickerListEl.innerHTML = filtered.map((p, idx) => {
            const qty = pickerQuantities.get(p.id) || 0;
            const isSvc = p.item_kind === 'service';
            const meta = buildProductMetaText(p);
            const iconCls = p.category ? getCategoryIconClass(p.category) : (isSvc ? 'fa-screwdriver-wrench' : 'fa-box');
            const svcBadge = isSvc ? ` <span class="service-kind-badge">${escapeHtml(svcLabel)}</span>` : '';
            const animAttr = animate ? ` style="animation-delay:${Math.min(idx, 8) * 20}ms"` : '';
            const controlsHtml = buildPickerControlsHtml(p.id, qty);
            return `
                <div class="catalog-item-card${qty > 0 ? ' is-picked' : ''}${animate ? ' is-entering' : ''}"${animAttr} data-picker-row="${escapeHtml(p.id)}">
                    <div class="catalog-item-left">
                        <span class="catalog-item-icon"><i class="fa-solid ${iconCls}" aria-hidden="true"></i></span>
                        <div class="catalog-item-info">
                            <span class="catalog-item-name" title="${escapeHtml(p.name)}">${escapeHtml(p.name)}${svcBadge}</span>
                            ${meta ? `<span class="catalog-item-meta">${escapeHtml(meta)}</span>` : ''}
                        </div>
                    </div>
                    <div class="catalog-item-right">
                        <span class="catalog-item-price">${escapeHtml(fmtMoney(p.price || 0))}</span>
                        <span class="picker-controls-slot">${controlsHtml}</span>
                    </div>
                </div>`;
        }).join('');
        if (animate) {
            setTimeout(() => {
                pickerListEl.querySelectorAll('.catalog-item-card.is-entering').forEach(el => {
                    el.classList.remove('is-entering');
                    el.style.animationDelay = '';
                });
            }, 420);
        }
        updatePickerApplyButton();
    }

    function buildPickerControlsHtml(id, qty) {
        if (qty > 0) {
            return `<div class="lifecycle-qty-stepper" data-picker-id="${escapeHtml(id)}">
                <button type="button" class="lifecycle-qty-btn" data-picker-delta="-1" aria-label="−">−</button>
                <span class="lifecycle-qty-val">${qty}</span>
                <button type="button" class="lifecycle-qty-btn" data-picker-delta="1" aria-label="+">+</button>
            </div>`;
        }
        return `<button type="button" class="picker-add-btn" data-picker-add="${escapeHtml(id)}" aria-label="+"><i class="fa-solid fa-plus"></i></button>`;
    }

    function updatePickerRowInPlace(rowEl, id, qty) {
        if (!rowEl) return;
        rowEl.classList.toggle('is-picked', qty > 0);
        const slot = rowEl.querySelector('.picker-controls-slot');
        if (slot) {
            const existingVal = slot.querySelector('.lifecycle-qty-val');
            if (qty > 0 && existingVal) {
                existingVal.textContent = String(qty);
                existingVal.classList.remove('is-popping');
                void existingVal.offsetWidth;
                existingVal.classList.add('is-popping');
            } else {
                slot.innerHTML = buildPickerControlsHtml(id, qty);
                const newVal = slot.querySelector('.lifecycle-qty-val');
                if (newVal) newVal.classList.add('is-popping');
            }
        }
        updatePickerApplyButton();
    }

    async function refreshCatalogPicker() {
        const request = ++pickerCatalogRequest;
        const shopId = currentShop?.id;
        const before = JSON.stringify(currentShopProducts);
        pickerCatalogReady = false;
        if (pickerListEl) pickerListEl.inert = true;
        updatePickerCatalogStatus('ui_loading');
        updatePickerApplyButton();

        const loaded = shopId && await loadShopProducts(shopId);
        if (request !== pickerCatalogRequest || currentShop?.id !== shopId) return false;
        pickerCatalogReady = Boolean(loaded);
        if (pickerListEl) pickerListEl.inert = !pickerCatalogReady;
        updatePickerCatalogStatus(loaded ? '' : 'catalog_picker_refresh_failed');
        if (loaded && JSON.stringify(currentShopProducts) !== before) renderCatalogPickerList({ animate: false });
        else updatePickerApplyButton();
        return pickerCatalogReady;
    }

    function openCatalogPickerModal() {
        if (!catalogPickerModal) return;
        pickerSearchQuery = '';
        pickerKindFilter = 'all';
        pickerCategoryFilter = 'all';
        pickerQuantities.clear();
        pickerSeenProducts.clear();
        pickerChangedItems.clear();
        renderPickerChangedItems();
        if (pickerSearchInput) pickerSearchInput.value = '';
        if (pickerSearchClear) pickerSearchClear.style.display = 'none';
        renderCatalogPickerList({ animate: true });
        modal.el?.querySelector('.modal-content')?.classList.add('is-stacked-behind');
        catalogPickerModal.classList.remove('is-hidden');
        catalogPickerModal.setAttribute('aria-hidden', 'false');
        document.documentElement.classList.add('modal-open');
        refreshCatalogPicker();
    }

    function closeCatalogPickerModal() {
        if (!catalogPickerModal || catalogPickerModal.classList.contains('is-hidden') || catalogPickerModal.classList.contains('closing')) return;
        ++pickerCatalogRequest;
        pickerCatalogReady = false;
        modal.el?.querySelector('.modal-content')?.classList.remove('is-stacked-behind');
        catalogPickerModal.classList.add('closing');
        setTimeout(() => {
            catalogPickerModal.classList.add('is-hidden');
            catalogPickerModal.classList.remove('closing');
            catalogPickerModal.setAttribute('aria-hidden', 'true');
            pickerQuantities.clear();
            pickerSeenProducts.clear();
            pickerChangedItems.clear();
            renderPickerChangedItems();
            syncBodyModalLock();
        }, 200);
    }

    pickerListEl?.addEventListener('click', (e) => {
        if (!pickerCatalogReady) return;
        const deltaBtn = e.target.closest('[data-picker-delta]');
        if (deltaBtn) {
            e.stopPropagation();
            const rowEl = deltaBtn.closest('[data-picker-row]');
            const id = deltaBtn.closest('[data-picker-id]')?.dataset.pickerId;
            if (!id) return;
            const delta = parseInt(deltaBtn.dataset.pickerDelta, 10) || 0;
            const next = Math.max(0, (pickerQuantities.get(id) || 0) + delta);
            if (next === 0) {
                pickerQuantities.delete(id);
                if (pickerChangedItems.delete(id)) {
                    renderPickerChangedItems();
                    if (pickerChangedItems.size === 0) updatePickerCatalogStatus('');
                }
            } else {
                pickerQuantities.set(id, next);
                if (!pickerSeenProducts.has(id)) {
                    const p = currentShopProducts.find((x) => x.id === id);
                    if (p) pickerSeenProducts.set(id, { product: { ...p }, snapshot: JSON.stringify(p) });
                }
            }
            updatePickerRowInPlace(rowEl, id, next);
            return;
        }
        const rowEl = e.target.closest('[data-picker-row]');
        if (rowEl) {
            const id = rowEl.dataset.pickerRow;
            const next = (pickerQuantities.get(id) || 0) + 1;
            pickerQuantities.set(id, next);
            if (!pickerSeenProducts.has(id)) {
                const p = currentShopProducts.find((x) => x.id === id);
                if (p) pickerSeenProducts.set(id, { product: { ...p }, snapshot: JSON.stringify(p) });
            }
            updatePickerRowInPlace(rowEl, id, next);
        }
    });

    pickerApplyBtn?.addEventListener('click', async () => {
        if (!pickerCatalogReady || !itemsList || pickerQuantities.size === 0 || pickerChangedItems.size > 0) return;
        const shown = new Map();
        for (const id of pickerQuantities.keys()) {
            const seen = pickerSeenProducts.get(id);
            if (seen) {
                shown.set(id, seen);
            } else {
                const p = currentShopProducts.find((x) => x.id === id);
                if (p) shown.set(id, { product: { ...p }, snapshot: JSON.stringify(p) });
            }
        }
        if (!await refreshCatalogPicker()) return;
        const byId = new Map(currentShopProducts.map(p => [p.id, p]));
        pickerChangedItems.clear();
        for (const [id, seen] of shown) {
            const fresh = byId.get(id);
            if (!fresh) {
                pickerQuantities.delete(id);
                pickerChangedItems.set(id, {
                    id,
                    name: seen.product?.name || '',
                    sku: seen.product?.sku || '',
                    oldPrice: Number(seen.product?.price) || 0,
                    newPrice: 0,
                    removed: true,
                    newProduct: null,
                });
            } else if (JSON.stringify(fresh) !== seen.snapshot) {
                pickerChangedItems.set(id, {
                    id,
                    name: fresh.name || seen.product?.name || '',
                    sku: fresh.sku || seen.product?.sku || '',
                    oldPrice: Number(seen.product?.price) || 0,
                    newPrice: Number(fresh.price) || 0,
                    removed: false,
                    newProduct: { ...fresh },
                });
            }
        }
        if (pickerChangedItems.size > 0) {
            renderCatalogPickerList({ animate: false });
            renderPickerChangedItems();
            updatePickerCatalogStatus('catalog_picker_products_updated');
            updatePickerApplyButton();
            return;
        }

        pickerQuantities.forEach((addQty, id) => {
            const prod = byId.get(id);
            if (!prod || addQty <= 0) return;

            const existingRows = [...itemsList.querySelectorAll('[data-item-row]')];
            const warrantyDays = Math.max(0, Math.trunc(Number(prod.warranty_days) || 0));
            const warrantyMonths = warrantyDays > 0 ? 0 : Math.max(0, Math.trunc(Number(prod.warranty_months) || 0));
            const name = String(prod.name || '').trim().toLowerCase();
            const itemKind = prod.item_kind === 'service' ? 'service' : 'product';
            const prodIdStr = String(prod.id || '');
            const matchIndex = readItemRows().findIndex(item =>
                item.itemName.toLowerCase() === name &&
                item.itemKind === itemKind &&
                item.enteredPrice === Number(prod.price) &&
                item.priceInclVat === Boolean(prod.price_incl_vat) &&
                item.vatRate === getProductVatRate(prod) &&
                item.warrantyDays === warrantyDays &&
                item.warrantyMonths === warrantyMonths &&
                item.category === (prod.category || '') &&
                item.discount === 0 &&
                !item.serialNumber &&
                (!item.catalogProductId || !prodIdStr || item.catalogProductId === prodIdStr)
            );
            const matchRow = existingRows[matchIndex];

            if (matchRow) {
                const qEl = matchRow.querySelector('[data-field="qty"]');
                const curQty = Math.max(1, parseInt(qEl?.value, 10) || 1);
                if (qEl) qEl.value = String(curQty + addQty);
                return;
            }

            const emptyFirst = existingRows.length === 1
                && !String(existingRows[0].querySelector('[data-field="item_name"]')?.value || '').trim()
                && !String(existingRows[0].querySelector('[data-field="price"]')?.value || '').trim();

            if (emptyFirst) {
                fillReceiptItemRow(existingRows[0], prod, addQty);
            } else {
                addItemRow(false, { scroll: false });
                const newRow = itemsList.lastElementChild;
                fillReceiptItemRow(newRow, prod, addQty);
            }
        });

        updateRemoveButtonsState();
        renumberRows();
        updateTotalPreview();
        closeCatalogPickerModal();
    });

    pickerSearchInput?.addEventListener('input', () => {
        pickerSearchQuery = pickerSearchInput.value || '';
        if (pickerSearchClear) pickerSearchClear.style.display = pickerSearchQuery ? 'inline-flex' : 'none';
        renderCatalogPickerList();
    });
    pickerSearchClear?.addEventListener('click', () => {
        if (pickerSearchInput) pickerSearchInput.value = '';
        pickerSearchQuery = '';
        pickerSearchClear.style.display = 'none';
        renderCatalogPickerList();
        pickerSearchInput?.focus();
    });

    document.getElementById('pick-catalog-items-btn')?.addEventListener('click', openCatalogPickerModal);
    document.getElementById('close-catalog-picker')?.addEventListener('click', closeCatalogPickerModal);
    document.getElementById('cancel-catalog-picker')?.addEventListener('click', closeCatalogPickerModal);
    document.getElementById('picker-open-catalog-btn')?.addEventListener('click', () => {
        if (!isManagerOrOwner()) return;
        closeCatalogPickerModal();
        setTimeout(openCatalogModal, 220);
    });
    catalogPickerModal?.addEventListener('click', (e) => {
        if (e.target === catalogPickerModal || e.target.classList.contains('modal-backdrop')) closeCatalogPickerModal();
    });
    attachModalA11y(catalogPickerModal, { mode: 'hidden', onClose: () => closeCatalogPickerModal() });

    // Registration form logo preview
    const regLogoInput = document.getElementById('reg-logo-input');
    const logoDropZone = document.getElementById('logo-drop-zone');
    const logoDropContent = document.getElementById('logo-drop-content');
    const logoDropPreview = document.getElementById('logo-drop-preview');
    const logoDropRemove = document.getElementById('logo-drop-remove');
    const logoPreviewImg = logoDropPreview?.querySelector('img');

    function getLogoLang() {
        const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
        return window.businessTranslations?.[lang] || {};
    }

    function validateLogoFile(file) {
        const t = getLogoLang();
        if (!file) return 'no file';
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
            window.showToast(t.logo_bad_format || 'Только PNG, JPG и WebP.', 'error');
            return false;
        }
        if (file.size > 2 * 1024 * 1024) {
            window.showToast(t.logo_too_large || 'Файл слишком большой. Максимум 2 МБ.', 'error');
            return false;
        }
        return true;
    }

    function showLogoPreview(file) {
        const valid = validateLogoFile(file);
        if (valid !== true) return;
        logoDropContent.style.display = 'none';
        logoDropPreview.style.display = 'flex';
        logoDropZone.classList.add('has-image');
        const reader = new FileReader();
        reader.onload = (e) => {
            logoPreviewImg.src = e.target.result;
        };
        reader.readAsDataURL(file);
    }

    function resetLogoDrop() {
        regLogoInput.value = '';
        logoDropContent.style.display = 'flex';
        logoDropPreview.style.display = 'none';
        logoDropZone.classList.remove('has-image');
    }

    logoDropZone?.addEventListener('click', () => regLogoInput?.click());

    logoDropZone?.addEventListener('dragover', (e) => {
        e.preventDefault();
        logoDropZone.style.borderColor = 'var(--primary)';
        logoDropZone.style.background = 'rgba(59, 130, 246, 0.05)';
    });

    logoDropZone?.addEventListener('dragleave', () => {
        logoDropZone.style.borderColor = '';
        logoDropZone.style.background = '';
    });

    logoDropZone?.addEventListener('drop', (e) => {
        e.preventDefault();
        logoDropZone.style.borderColor = '';
        logoDropZone.style.background = '';
        const file = e.dataTransfer?.files?.[0];
        if (!file) return;
        const valid = validateLogoFile(file);
        if (valid !== true) return;
        const dt = new DataTransfer();
        dt.items.add(file);
        regLogoInput.files = dt.files;
        showLogoPreview(file);
    });

    regLogoInput?.addEventListener('change', () => {
        const file = regLogoInput.files?.[0];
        if (file) {
            showLogoPreview(file);
        } else {
            resetLogoDrop();
        }
    });

    logoDropRemove?.addEventListener('click', (e) => {
        e.stopPropagation();
        resetLogoDrop();
    });

    const filterBar = document.getElementById('receipt-filter-bar');
    const filterIndicator = document.getElementById('receipt-filter-indicator');
    const receiptFilterIndicator = createSegmentedIndicator(filterBar, filterIndicator, {
        itemSelector: '.receipt-filter-btn',
    });

    // --- Shop Registration & Edit Contacts Phone/Email Wiring ---
    function wireClearButton(inputEl, clearBtnEl, onClear) {
        if (!inputEl || !clearBtnEl) return { sync: () => { } };
        const sync = () => {
            clearBtnEl.classList.toggle('is-hidden', !inputEl.value.trim());
        };
        inputEl.addEventListener('input', sync);
        inputEl.addEventListener('change', sync);
        clearBtnEl.addEventListener('click', () => {
            inputEl.value = '';
            sync();
            if (typeof onClear === 'function') onClear();
            inputEl.dispatchEvent(new Event('input', { bubbles: true }));
        });
        sync();
        return { sync };
    }

    const regContactEmailInput = document.getElementById('shop-contact-email');
    const regPhoneCountrySelect = document.getElementById('shop-phone-country');
    const regContactPhoneInput = document.getElementById('shop-contact-phone');
    const regEmailClear = wireClearButton(regContactEmailInput, document.getElementById('clear-shop-contact-email'));
    const regPhoneClear = wireClearButton(regContactPhoneInput, document.getElementById('clear-shop-contact-phone'));
    let regPhonePair = null;

    if (regPhoneCountrySelect && regContactPhoneInput) {
        const initCountry = getDefaultPhoneCountry(null, bizLang());
        populateDialCodeSelect(regPhoneCountrySelect, bizLang(), initCountry);
        regPhonePair = wirePhoneInputPair(regPhoneCountrySelect, regContactPhoneInput);
    }

    (async function prefillShopRegistrationDefaults() {
        if (regContactEmailInput && !regContactEmailInput.value && user?.email && !/@telegram\.valuon\.local$/i.test(user.email)) {
            regContactEmailInput.value = user.email;
            regEmailClear.sync();
        }
        if (!user?.id) return;
        let userCurrency = '';
        let userPhone = '';
        let profErr = null;
        try {
            const { data: prof, error } = await client
                .from('profiles')
                .select('currency, phone')
                .eq('id', user.id)
                .maybeSingle();
            profErr = error || null;
            if (prof?.currency) userCurrency = String(prof.currency).trim().toUpperCase();
            if (prof?.phone) userPhone = String(prof.phone).trim();
        } catch (e) {
            profErr = e;
        }

        if (!userPhone && profErr) {
            userPhone = (await fetchCurrentUserPhone(client, user.id)) || '';
        }
        if (!userPhone) {
            const metaPhone = user?.user_metadata?.phone || user?.phone || '';
            if (metaPhone) {
                userPhone = String(metaPhone).trim();
            } else {
                try {
                    const { data: { user: freshUser } } = await client.auth.getUser();
                    const freshPhone = freshUser?.user_metadata?.phone || freshUser?.phone || '';
                    if (freshPhone) userPhone = String(freshPhone).trim();
                } catch (_) { /* ignore */ }
            }
        }
        if (!userCurrency && profErr) {
            try {
                const { data: curProf } = await client
                    .from('profiles')
                    .select('currency')
                    .eq('id', user.id)
                    .maybeSingle();
                if (curProf?.currency) userCurrency = String(curProf.currency).trim().toUpperCase();
            } catch (_) { /* ignore */ }
        }
        if (!userCurrency && user?.user_metadata?.currency) {
            userCurrency = String(user.user_metadata.currency).trim().toUpperCase();
        }

        const shopCurrencySelect = document.getElementById('shop-currency');
        if (shopCurrencySelect && userCurrency) {
            const hasOpt = Array.from(shopCurrencySelect.options).some(o => o.value === userCurrency);
            if (hasOpt) {
                shopCurrencySelect.value = userCurrency;
                if (shopCurrencySelect._cs) shopCurrencySelect._cs.refresh();
            }
        }

        if (regPhoneCountrySelect && regContactPhoneInput && !regContactPhoneInput.value && userPhone) {
            const fallbackCountry = getDefaultPhoneCountry(null, bizLang());
            if (regPhonePair) {
                regPhonePair.setFromE164(userPhone, fallbackCountry);
                if (regPhoneCountrySelect._cs) regPhoneCountrySelect._cs.refresh();
            } else {
                const parsed = splitPhone(userPhone, fallbackCountry);
                if (parsed?.code) {
                    populateDialCodeSelect(regPhoneCountrySelect, bizLang(), parsed.code);
                    regPhoneCountrySelect.value = parsed.code;
                    if (regPhoneCountrySelect._cs) regPhoneCountrySelect._cs.refresh();
                }
                if (parsed?.local) {
                    regContactPhoneInput.value = parsed.local;
                }
            }
            regPhoneClear.sync();
        }
    })();

    const COUNTRY_DEFAULT_VAT = {
        EE: 24, DE: 19, FR: 20, ES: 21, IT: 22, NL: 21, BE: 21, AT: 20,
        PL: 23, CZ: 21, SK: 23, LV: 21, LT: 21, FI: 25.5, SE: 25, DK: 25,
        NO: 25, GB: 20, UK: 20, IE: 23, PT: 23, CH: 8.1, GR: 24, HU: 27,
        RO: 19, BG: 20, HR: 25, SI: 22, CY: 19, MT: 18, LU: 17,
        RU: 20, UA: 20, KZ: 12, BY: 20, US: 0, CA: 5, AU: 10, NZ: 15,
    };

    function getCountryDefaultVat(countryRaw) {
        const code = String(countryRaw || '').trim().toUpperCase();
        if (!code) return null;
        if (Object.prototype.hasOwnProperty.call(COUNTRY_DEFAULT_VAT, code)) {
            return COUNTRY_DEFAULT_VAT[code];
        }
        return null;
    }

    function renderVatPresetChips(containerEl, inputEl, countryRaw) {
        if (!containerEl || !inputEl) return;
        const countryVat = getCountryDefaultVat(countryRaw);
        const presets = [0];
        if (countryVat !== null && countryVat > 0) presets.push(countryVat);
        const syncActive = () => {
            const cur = parseFloat(String(inputEl.value || '').replace(',', '.'));
            containerEl.querySelectorAll('.vat-preset-chip').forEach((btn) => {
                const v = parseFloat(btn.dataset.vatVal);
                const match = (Number.isFinite(cur) && Math.abs(cur - v) < 0.01) || (inputEl.value === '' && v === 0);
                btn.classList.toggle('is-active', match);
            });
        };
        containerEl.innerHTML = '';
        presets.forEach((rate) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'vat-preset-chip';
            btn.dataset.vatVal = String(rate);
            btn.textContent = `${rate}%`;
            btn.addEventListener('click', () => {
                inputEl.value = String(rate);
                inputEl.dispatchEvent(new Event('input', { bubbles: true }));
                syncActive();
            });
            containerEl.appendChild(btn);
        });
        inputEl.removeEventListener('input', inputEl._vatChipSync || (() => {}));
        inputEl._vatChipSync = syncActive;
        inputEl.addEventListener('input', syncActive);
        syncActive();
    }

    const COUNTRY_DEFAULT_TIMEZONE = {
        GB: 'Europe/London', UK: 'Europe/London', IE: 'Europe/Dublin',
        DE: 'Europe/Berlin', FR: 'Europe/Paris', ES: 'Europe/Madrid',
        IT: 'Europe/Rome', NL: 'Europe/Amsterdam', BE: 'Europe/Brussels',
        AT: 'Europe/Vienna', CH: 'Europe/Zurich', PT: 'Europe/Lisbon',
        PL: 'Europe/Warsaw', CZ: 'Europe/Prague', SE: 'Europe/Stockholm',
        NO: 'Europe/Oslo', DK: 'Europe/Copenhagen', FI: 'Europe/Helsinki',
        EE: 'Europe/Tallinn', LV: 'Europe/Riga', LT: 'Europe/Vilnius',
        UA: 'Europe/Kyiv', US: 'America/New_York', CA: 'America/Toronto',
        AU: 'Australia/Sydney', AE: 'Asia/Dubai',
    };
    const getCountryDefaultTimezone = (countryCode) => {
        const key = String(countryCode || '').trim().toUpperCase();
        return COUNTRY_DEFAULT_TIMEZONE[key] || null;
    };

    const createShopCountrySelect = document.getElementById('shop-country');
    const createShopDefaultVatInput = document.getElementById('shop-default-vat');
    const createShopVatChipsEl = document.getElementById('create-shop-vat-chips');
    const createShopTzInput = document.getElementById('shop-timezone');
    let createVatManuallyEdited = false;
    let createTzManuallyEdited = false;

    createShopDefaultVatInput?.addEventListener('input', () => {
        createVatManuallyEdited = true;
    });
    createShopTzInput?.addEventListener('change', () => {
        createTzManuallyEdited = true;
    });

    if (createShopCountrySelect && createShopDefaultVatInput) {
        renderVatPresetChips(createShopVatChipsEl, createShopDefaultVatInput, createShopCountrySelect.value);
        createShopCountrySelect.addEventListener('change', () => {
            const suggested = getCountryDefaultVat(createShopCountrySelect.value);
            if (!createVatManuallyEdited && suggested !== null) {
                createShopDefaultVatInput.value = String(suggested);
            }
            const suggestedTz = getCountryDefaultTimezone(createShopCountrySelect.value);
            if (createShopTzInput && !createTzManuallyEdited && suggestedTz) {
                populateTimezoneSelect(createShopTzInput, {
                    currentValue: suggestedTz,
                    emptyLabel: bizLang() === 'ru' ? 'Не указан' : 'Not set',
                    container: createShopTzInput.parentElement,
                });
            }
            renderVatPresetChips(createShopVatChipsEl, createShopDefaultVatInput, createShopCountrySelect.value);
        });
    }

    const shopContactsBtn = document.getElementById('edit-shop-contacts-btn');
    bindPanelPreload(shopContactsBtn, settingsPanel);
    shopContactsBtn?.addEventListener('click', () => openBusinessPanel(settingsPanel, panel => panel.open('profile')));
    window.addEventListener('open-business-settings', (ev) => {
        const tab = ev?.detail?.tab || 'profile';
        openBusinessPanel(settingsPanel, panel => panel.open(tab));
    });
    window.addEventListener('open-business-catalog', () => {
        openCatalogModal();
    });
    window.addEventListener('business-shop-updated', () => {
        const shop = panelState.currentShop;
        if (shop && Array.isArray(panelState.currentLocations)) {
            panelState.currentLocations = panelState.currentLocations.map((loc) => ({
                ...loc,
                country: shop.country || loc.country,
                effective_phone: loc.phone_mode === 'hidden'
                    ? null
                    : (loc.phone_mode === 'custom' ? (loc.contact_phone || null) : (shop.contact_phone || null)),
                effective_email: loc.email_mode === 'hidden'
                    ? null
                    : (loc.email_mode === 'custom' ? (loc.contact_email || null) : (shop.contact_email || null)),
                effective_timezone: loc.timezone || shop.timezone || null,
            }));
            updateShopInfo(shop);
        }
    });

    const shopApiBtn = document.getElementById('open-shop-api-btn');
    bindPanelPreload(shopApiBtn, integrationsPanel);
    shopApiBtn?.addEventListener('click', () => openBusinessPanel(integrationsPanel, panel => panel.open()));

    const openQuickPosBtn = document.getElementById('open-quick-pos-btn');
    const isQuickPosHash = () => String(window.location.hash || '').trim().toLowerCase() === '#quick-pos';

    bindPanelPreload(openQuickPosBtn, quickPosPanel);
    openQuickPosBtn?.addEventListener('click', () => guardArchivedLocationIssue(
        () => openBusinessPanel(quickPosPanel, panel => panel.open({ instant: false, syncHash: true }))
    ));

    const syncQuickPosFromHash = () => {
        if (!businessSessionActive || !currentShop?.id) return;
        const wantQpos = isQuickPosHash();
        const isQposOpen = Boolean(views.quickPos?.classList.contains('is-active'))
            || document.documentElement.classList.contains('qpos-active');
        if (wantQpos && !isQposOpen) {
            if (getSelectedArchivedLocation()) {
                try {
                    history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
                } catch (_) { /* ignore */ }
                guardArchivedLocationIssue(() => openBusinessPanel(quickPosPanel, panel => panel.open({ instant: false, syncHash: true })));
                return;
            }
            void openBusinessPanel(quickPosPanel, panel => panel.open({ instant: false, syncHash: false }));
        } else if (!wantQpos && isQposOpen) {
            const closed = quickPosPanel.current?.close?.({ instant: false, syncHash: false });
            if (closed === false) {
                try {
                    history.pushState({ qpos: true }, '', `${window.location.pathname}${window.location.search}#quick-pos`);
                } catch (_) { /* ignore */ }
            }
        }
    };

    window.addEventListener('hashchange', syncQuickPosFromHash);
    window.addEventListener('popstate', syncQuickPosFromHash);

    const openTeamBtn = document.getElementById('open-team-btn');
    bindPanelPreload(openTeamBtn, teamPanel);
    openTeamBtn?.addEventListener('click', () => openBusinessPanel(teamPanel, panel => panel.open('staff')));

    // === Seller Quick-Start Onboarding Checklist & Share QR Modal ===
    const onboardingCard = document.getElementById('shop-onboarding-card');
    const onboardingBadge = document.getElementById('onboarding-progress-badge');
    const onboardingBar = document.getElementById('onboarding-progressbar');
    const onboardingFill = document.getElementById('onboarding-progress-fill');
    const onboardingCompleteBar = document.getElementById('onboarding-complete-bar');
    const onboardingStepCreate = document.getElementById('onboarding-step-create');
    const onboardingStepVerify = document.getElementById('onboarding-step-verify');
    const onboardingStepShare = document.getElementById('onboarding-step-share');
    const onboardingActionCreate = document.getElementById('onboarding-action-create');
    const onboardingActionVerify = document.getElementById('onboarding-action-verify');
    const onboardingActionShare = document.getElementById('onboarding-action-share');

    const shareQrModal = document.getElementById('share-receipt-qr-modal');
    const shareQrMeta = document.getElementById('share-qr-modal-meta');
    const shareQrImg = document.getElementById('share-modal-qr-img');
    const shareQrBox = document.getElementById('share-modal-qr-box');
    const shareQrNativeBtn = document.getElementById('share-modal-native-btn');
    const shareQrCopyBtn = document.getElementById('share-modal-copy-btn');
    const shareQrCopyLabel = document.getElementById('share-modal-copy-label');
    const shareQrTgBtn = document.getElementById('share-modal-tg-btn');
    const shareQrWaBtn = document.getElementById('share-modal-wa-btn');
    const shareQrOpenBtn = document.getElementById('share-modal-open-btn');
    const shareQrDownloadBtn = document.getElementById('share-modal-download-btn');
    let activeShareQrReceipt = null;
    let shareQrCopyTimer = null;
    let pendingOnboardingCelebration = false;
    let onboardingCelebrating = false;
    let onboardingAutoHideTimer = null;

    function launchOnboardingConfetti(anchorEl) {
        if (typeof window === 'undefined' || typeof document === 'undefined') return;
        if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

        const canvas = document.createElement('canvas');
        canvas.className = 'onboarding-confetti-canvas';
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = window.innerWidth;
        const h = window.innerHeight;
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        document.body.appendChild(canvas);

        const ctx = canvas.getContext('2d');
        if (!ctx) {
            canvas.remove();
            return;
        }
        ctx.scale(dpr, dpr);

        const rect = anchorEl?.getBoundingClientRect?.();
        const originX = (rect && rect.width > 0) ? (rect.left + rect.width / 2) : (w / 2);
        const originY = (rect && rect.height > 0 && rect.top < h && rect.bottom > 0)
            ? (rect.top + Math.min(rect.height * 0.45, 70))
            : Math.min(h * 0.28, 220);

        const colors = ['#2563eb', '#10b981', '#f59e0b', '#06b6d4', '#8b5cf6', '#34d399'];
        const particles = Array.from({ length: 56 }, (_, idx) => {
            const spread = (Math.random() - 0.5) * Math.PI * 1.15;
            const angle = -Math.PI / 2 + spread;
            const speed = 5.5 + Math.random() * 8.5;
            return {
                x: originX + (Math.random() - 0.5) * 40,
                y: originY + (Math.random() - 0.5) * 14,
                vx: Math.cos(angle) * speed,
                vy: Math.sin(angle) * speed - 1.5,
                w: 5 + Math.random() * 5,
                h: 3.5 + Math.random() * 4,
                color: colors[idx % colors.length],
                rot: Math.random() * Math.PI * 2,
                vrot: (Math.random() - 0.5) * 0.26,
                circle: idx % 5 === 0
            };
        });

        const start = performance.now();
        const duration = 1850;

        const tick = (now) => {
            const elapsed = now - start;
            if (elapsed >= duration) {
                canvas.remove();
                return;
            }
            const progress = elapsed / duration;
            const alpha = progress > 0.65 ? Math.max(0, 1 - (progress - 0.65) / 0.35) : 1;

            ctx.clearRect(0, 0, w, h);
            ctx.globalAlpha = alpha;

            for (const p of particles) {
                p.vx *= 0.985;
                p.vy = p.vy * 0.985 + 0.24;
                p.x += p.vx;
                p.y += p.vy;
                p.rot += p.vrot;

                ctx.save();
                ctx.translate(p.x, p.y);
                ctx.rotate(p.rot);
                ctx.fillStyle = p.color;
                if (p.circle) {
                    ctx.beginPath();
                    ctx.arc(0, 0, p.w * 0.42, 0, Math.PI * 2);
                    ctx.fill();
                } else {
                    ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
                }
                ctx.restore();
            }
            requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
    }

    function collapseAndDismissOnboarding() {
        if (onboardingAutoHideTimer) {
            clearTimeout(onboardingAutoHideTimer);
            onboardingAutoHideTimer = null;
        }
        pendingOnboardingCelebration = false;
        if (!onboardingCard || onboardingCard.classList.contains('is-hidden')) {
            onboardingCelebrating = false;
            updateShopOnboardingState({ dismissed: true });
            return;
        }
        const prefersReduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        if (prefersReduced) {
            onboardingCelebrating = false;
            onboardingCard.classList.remove('is-celebrating', 'is-collapsing');
            onboardingCard.classList.add('is-hidden');
            updateShopOnboardingState({ dismissed: true });
            return;
        }
        onboardingCard.style.maxHeight = `${onboardingCard.scrollHeight}px`;
        void onboardingCard.offsetHeight;
        onboardingCard.classList.add('is-collapsing');
        setTimeout(() => {
            onboardingCelebrating = false;
            onboardingCard.classList.add('is-hidden');
            onboardingCard.classList.remove('is-celebrating', 'is-collapsing');
            onboardingCard.style.maxHeight = '';
            updateShopOnboardingState({ dismissed: true });
        }, 420);
    }

    function triggerOnboardingCelebrationIfPending() {
        if (!pendingOnboardingCelebration || onboardingCelebrating) return;
        if (document.visibilityState !== 'visible') return;
        if (document.querySelector('.modal-overlay:not(.is-hidden)')) return;
        if (!onboardingCard || onboardingCard.classList.contains('is-hidden')) {
            pendingOnboardingCelebration = false;
            return;
        }

        pendingOnboardingCelebration = false;
        onboardingCelebrating = true;
        haptic([12, 35, 16, 40, 22]);
        onboardingCard.classList.add('is-celebrating');
        if (onboardingCompleteBar) onboardingCompleteBar.classList.remove('is-hidden');
        launchOnboardingConfetti(onboardingCard);

        if (onboardingAutoHideTimer) clearTimeout(onboardingAutoHideTimer);
        onboardingAutoHideTimer = setTimeout(() => {
            onboardingAutoHideTimer = null;
            collapseAndDismissOnboarding();
        }, 3000);
    }

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
            setTimeout(triggerOnboardingCelebrationIfPending, 180);
        }
    });

    function getShopOnboardingState() {
        const raw = currentShop?.onboarding_state;
        return (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
    }

    function getLatestReceiptForOnboarding() {
        return lastIssuedReceipt || recentUnfilteredReceipts[0] || currentReceiptsList[0] || null;
    }

    async function updateShopOnboardingState(patch) {
        if (!currentShop?.id || !isOwnerRole() || !patch || typeof patch !== 'object') return;
        const prev = getShopOnboardingState();
        const next = { ...prev, ...patch };
        currentShop = { ...currentShop, onboarding_state: next };
        try {
            sessionStorage.setItem('current_shop', JSON.stringify(currentShop));
        } catch (_) { /* ignore storage quota */ }
        renderShopOnboarding();
        try {
            const { error } = await client
                .from('shops')
                .update({ onboarding_state: next })
                .eq('id', currentShop.id);
            if (error) logError('biz:updateOnboardingState', error);
        } catch (err) {
            logError('biz:updateOnboardingStateCatch', err);
        }
    }

    function markOnboardingStep(stepKey) {
        if (!currentShop?.id || !isOwnerRole()) return;
        const state = getShopOnboardingState();
        if (state.dismissed === true) return;
        const latest = getLatestReceiptForOnboarding();
        const hasReceipt = Math.max(Number(receiptsAllCount) || 0, currentReceiptsList.length, latest ? 1 : 0) > 0;
        const wasComplete = hasReceipt && Boolean(state.verified_at) && Boolean(state.shared_at);

        let patch = null;
        if (stepKey === 'verified' && !state.verified_at) {
            patch = { verified_at: new Date().toISOString() };
        } else if (stepKey === 'shared' && !state.shared_at) {
            patch = { shared_at: new Date().toISOString() };
        }
        if (!patch) return;

        const nextState = { ...state, ...patch };
        const nowComplete = hasReceipt && Boolean(nextState.verified_at) && Boolean(nextState.shared_at);
        updateShopOnboardingState(patch);

        if (!wasComplete && nowComplete) {
            pendingOnboardingCelebration = true;
            setTimeout(triggerOnboardingCelebrationIfPending, 120);
        }
    }

    function renderShopOnboarding() {
        if (!onboardingCard) return;
        if (!currentShop?.id || !isOwnerRole()) {
            onboardingCard.classList.add('is-hidden');
            return;
        }
        const state = getShopOnboardingState();
        if (state.dismissed === true) {
            onboardingCard.classList.add('is-hidden');
            return;
        }
        const latest = getLatestReceiptForOnboarding();
        const totalCount = Math.max(Number(receiptsAllCount) || 0, currentReceiptsList.length, latest ? 1 : 0);

        // Auto-hide for established shops that predated the checklist
        if (totalCount >= 5 && !state.verified_at && !state.shared_at && state.dismissed === undefined) {
            onboardingCard.classList.add('is-hidden');
            return;
        }

        const step1Done = totalCount > 0;
        const step2Done = step1Done && Boolean(state.verified_at);
        const step3Done = step1Done && Boolean(state.shared_at);
        const doneCount = (step1Done ? 1 : 0) + (step2Done ? 1 : 0) + (step3Done ? 1 : 0);
        const pct = Math.round((doneCount / 3) * 100);

        onboardingCard.classList.remove('is-hidden');
        onboardingCard.classList.toggle('is-complete', doneCount === 3);

        if (onboardingBadge) onboardingBadge.textContent = `${doneCount} / 3`;
        if (onboardingBar) onboardingBar.setAttribute('aria-valuenow', String(doneCount));
        if (onboardingFill) onboardingFill.style.width = `${pct}%`;

        const applyStepState = (stepEl, btnEl, { done, locked, active }) => {
            if (stepEl) {
                stepEl.classList.toggle('is-done', done);
                stepEl.classList.toggle('is-locked', locked);
                stepEl.classList.toggle('is-active', active);
            }
            if (btnEl) {
                btnEl.disabled = locked;
                btnEl.classList.toggle('btn-primary', active);
                btnEl.classList.toggle('btn-outline', !active);
            }
        };

        applyStepState(onboardingStepCreate, onboardingActionCreate, {
            done: step1Done,
            locked: false,
            active: !step1Done
        });
        applyStepState(onboardingStepVerify, onboardingActionVerify, {
            done: step2Done,
            locked: !step1Done,
            active: step1Done && !step2Done
        });
        applyStepState(onboardingStepShare, onboardingActionShare, {
            done: step3Done,
            locked: !step1Done,
            active: step1Done && step2Done && !step3Done
        });

        if (onboardingCompleteBar) {
            onboardingCompleteBar.classList.toggle('is-hidden', doneCount < 3);
        }
    }

    function openShareReceiptQrModal(receipt) {
        if (!shareQrModal || !receipt) return;
        activeShareQrReceipt = receipt;
        const t = bizT();
        const num = receipt.receipt_number ? `#RCP-${receipt.receipt_number}` : `#${String(receipt.id || '').slice(0, 8).toUpperCase()}`;
        const receiptCurrency = receipt.currency || currentShop?.currency || 'EUR';
        const amountStr = typeof window.formatCurrency === 'function'
            ? window.formatCurrency(Number(receipt.gross_total) || 0, receiptCurrency, bizLang())
            : fmtMoney(receipt.gross_total || 0);
        if (shareQrMeta) shareQrMeta.textContent = `${num} — ${amountStr}`;

        try {
            const shareQrBoxEl = document.getElementById('share-modal-qr-box');
            const setShareQrError = (onRetry) => {
                if (!shareQrBoxEl) return;
                shareQrBoxEl.querySelector('.qr-load-error')?.remove();
                shareQrBoxEl.classList.toggle('has-qr-error', Boolean(onRetry));
                if (onRetry) shareQrBoxEl.classList.remove('is-qr-loading');
                if (!onRetry) return;
                const isEn = bizLang() !== 'ru';
                const errEl = document.createElement('div');
                errEl.className = 'qr-load-error';
                errEl.setAttribute('role', 'alert');
                errEl.innerHTML = `<i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                    <p>${escapeHtml(t.qr_load_error || (isEn ? "Couldn't load QR code" : 'Не удалось загрузить QR-код'))}</p>
                    <button type="button" class="btn btn-outline btn-sm qr-retry-btn">
                        <i class="fa-solid fa-rotate-right" aria-hidden="true"></i>
                        <span>${escapeHtml(window.t('ui_retry') || (isEn ? 'Try again' : 'Повторить'))}</span>
                    </button>`;
                errEl.addEventListener('click', (e) => e.stopPropagation());
                const retryBtn = errEl.querySelector('.qr-retry-btn');
                retryBtn?.addEventListener('click', (e) => {
                    e.stopPropagation();
                    retryBtn.disabled = true;
                    onRetry();
                }, { once: true });
                shareQrBoxEl.appendChild(errEl);
            };

            const loadShareQr = () => {
                if (shareQrImg) shareQrImg.removeAttribute('src');
                setShareQrError(null);
                shareQrBoxEl?.classList.add('is-qr-loading');
                const shareQrSeq = ++shareQrRenderSeq;
                loadReceiptGenerator().then((rg) => {
                    if (shareQrSeq !== shareQrRenderSeq) return;
                    const { data: qrData } = rg.buildQrPayload({
                        ...receipt,
                        tax_id: currentShop?.tax_id,
                        shop_id: receipt.shop_id || currentShop?.id
                    });
                    if (!shareQrImg || !qrData) {
                        setShareQrError(loadShareQr);
                        return;
                    }
                    const renderQr = () => {
                        if (shareQrSeq !== shareQrRenderSeq) return;
                        const url = rg.generateQRDataURL(qrData, 220);
                        if (url) {
                            shareQrImg.src = url;
                            shareQrBoxEl?.classList.remove('is-qr-loading');
                            setShareQrError(null);
                        } else {
                            setShareQrError(loadShareQr);
                        }
                    };
                    if (typeof qrcode !== 'undefined') renderQr();
                    else rg.ensureQrLibLoaded().then(renderQr).catch(() => {
                        if (shareQrSeq === shareQrRenderSeq) setShareQrError(loadShareQr);
                    });
                }).catch(() => {
                    if (shareQrSeq === shareQrRenderSeq) setShareQrError(loadShareQr);
                });
            };
            loadShareQr();

            const sharePayload = buildReceiptSharePayload(receipt);
            const verifyUrl = sharePayload?.verifyUrl || (receipt.fiscal_hash
                ? `${window.location.origin}/verify.html#sig=${encodeURIComponent(receipt.fiscal_hash)}`
                : null);

            if (shareQrOpenBtn) {
                // Merchant preview must NOT include claim_token so the cashier doesn't accidentally claim the buyer's walk-in receipt.
                const previewFallback = receipt.fiscal_hash
                    ? `${window.location.origin}/verify.html#sig=${encodeURIComponent(receipt.fiscal_hash)}`
                    : null;
                const openUrl = buildReceiptVerifyUrl(receipt, { includeClaim: false }) || previewFallback;
                if (openUrl) {
                    shareQrOpenBtn.href = openUrl;
                    shareQrOpenBtn.classList.remove('is-hidden');
                } else {
                    shareQrOpenBtn.classList.add('is-hidden');
                }
            }
            if (shareQrCopyBtn) {
                if (verifyUrl) {
                    shareQrCopyBtn.dataset.url = verifyUrl;
                    shareQrCopyBtn.classList.remove('is-hidden');
                } else {
                    shareQrCopyBtn.classList.add('is-hidden');
                }
                shareQrCopyBtn.classList.remove('copied');
                if (shareQrCopyLabel) shareQrCopyLabel.textContent = t.success_copy_link || (bizLang() !== 'ru' ? 'Copy' : 'Копировать');
            }
            if (shareQrNativeBtn) {
                const canNativeShare = Boolean(sharePayload && typeof navigator !== 'undefined' && typeof navigator.share === 'function');
                shareQrNativeBtn.classList.toggle('is-hidden', !canNativeShare);
            }
            if (shareQrTgBtn) {
                if (sharePayload) {
                    shareQrTgBtn.href = sharePayload.tgUrl;
                    shareQrTgBtn.classList.remove('is-hidden');
                } else {
                    shareQrTgBtn.classList.add('is-hidden');
                }
            }
            if (shareQrWaBtn) {
                if (sharePayload) {
                    shareQrWaBtn.href = sharePayload.waUrl;
                    shareQrWaBtn.classList.remove('is-hidden');
                } else {
                    shareQrWaBtn.classList.add('is-hidden');
                }
            }
        } catch (err) {
            logError('biz:openShareReceiptQrModal', err);
        }

        const shareWalkinBadge = document.getElementById('share-modal-walkin-badge');
        const shareWalkinText = document.getElementById('share-modal-walkin-text');
        const shareWalkinExpiryNote = document.getElementById('share-modal-walkin-expiry-note');
        const shareQrBox = shareQrModal.querySelector('.share-qr-box, .receipt-success-qr-box');
        shareQrBox?.classList.remove('is-claimed-flash');
        watchWalkinClaim(receipt, shareWalkinBadge, shareWalkinText, shareWalkinExpiryNote, () => {
            if (shareQrBox) {
                shareQrBox.classList.remove('is-claimed-flash');
                void shareQrBox.offsetWidth;
                shareQrBox.classList.add('is-claimed-flash');
            }
            if (currentShop?.id) {
                refreshDashboard(client, currentShop.id, stats, list).then(() => {
                    if (!receipt?.id) return;
                    const rowEl = document.querySelector(`.receipt-ledger-item[data-receipt-id="${CSS.escape(String(receipt.id))}"]`);
                    if (rowEl) {
                        rowEl.classList.add('is-live-flash');
                        setTimeout(() => rowEl.classList.remove('is-live-flash'), 1000);
                    }
                }).catch(() => {});
            }
        });

        shareQrModal.classList.remove('is-hidden');
        shareQrModal.setAttribute('aria-hidden', 'false');
        document.documentElement.classList.add('modal-open');
    }

    function closeShareReceiptQrModal() {
        if (!shareQrModal || shareQrModal.classList.contains('is-hidden') || shareQrModal.classList.contains('closing')) return;
        cleanupWalkinClaimChannel();
        shareQrModal.classList.add('closing');
        setTimeout(() => {
            shareQrModal.classList.add('is-hidden');
            shareQrModal.classList.remove('closing');
            shareQrModal.setAttribute('aria-hidden', 'true');
            syncBodyModalLock();
            triggerOnboardingCelebrationIfPending();
        }, 200);
    }

    document.getElementById('close-share-qr-modal')?.addEventListener('click', closeShareReceiptQrModal);
    document.getElementById('share-modal-done-btn')?.addEventListener('click', closeShareReceiptQrModal);
    shareQrModal?.addEventListener('click', (e) => {
        if (e.target === shareQrModal || e.target.classList.contains('modal-backdrop')) closeShareReceiptQrModal();
    });
    attachModalA11y(shareQrModal, { mode: 'hidden', onClose: closeShareReceiptQrModal });

    shareQrNativeBtn?.addEventListener('click', () => {
        if (activeShareQrReceipt) {
            shareReceiptViaSystemOrCopy(activeShareQrReceipt);
            markOnboardingStep('shared');
        }
    });
    shareQrTgBtn?.addEventListener('click', () => markOnboardingStep('shared'));
    shareQrWaBtn?.addEventListener('click', () => markOnboardingStep('shared'));
    shareQrOpenBtn?.addEventListener('click', () => markOnboardingStep('verified'));
    shareQrBox?.addEventListener('click', () => {
        const img = document.getElementById('share-modal-qr-img') || shareQrBox.querySelector('img');
        const metaText = document.getElementById('share-qr-modal-meta')?.textContent?.trim() || '';
        if (img?.src) {
            openQrFullscreen(img.src, metaText);
        }
    });
    shareQrCopyBtn?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const url = btn.dataset.url;
        if (!url) return;
        try {
            if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                await navigator.clipboard.writeText(url);
            } else {
                const ta = document.createElement('textarea');
                ta.value = url;
                ta.setAttribute('readonly', '');
                ta.style.position = 'fixed';
                ta.style.opacity = '0';
                document.body.appendChild(ta);
                ta.select();
                const ok = document.execCommand('copy');
                document.body.removeChild(ta);
                if (!ok) throw new Error('Clipboard copy failed');
            }
            const t = bizT();
            if (shareQrCopyLabel) shareQrCopyLabel.textContent = t.success_link_copied || (bizLang() !== 'ru' ? 'Copied!' : 'Скопировано!');
            btn.classList.add('copied');
            window.showToast?.(t.share_link_copied || (bizLang() !== 'ru' ? 'Receipt link copied!' : 'Ссылка на чек скопирована!'), 'success');
            markOnboardingStep('shared');
            if (shareQrCopyTimer) clearTimeout(shareQrCopyTimer);
            shareQrCopyTimer = setTimeout(() => {
                shareQrCopyTimer = null;
                if (shareQrCopyLabel) shareQrCopyLabel.textContent = bizT().success_copy_link || (bizLang() !== 'ru' ? 'Copy' : 'Копировать');
                btn.classList.remove('copied');
            }, 2000);
        } catch (err) {
            logError('biz:shareQrCopy', err);
        }
    });
    shareQrDownloadBtn?.addEventListener('click', async (e) => {
        if (activeShareQrReceipt && currentShop) {
            await handleDownloadBizPdf(e.currentTarget, activeShareQrReceipt, currentShop);
            markOnboardingStep('shared');
        }
    });

    onboardingActionCreate?.addEventListener('click', () => {
        modal.openBtn?.click();
    });
    onboardingActionVerify?.addEventListener('click', () => {
        const latest = getLatestReceiptForOnboarding();
        if (!latest) return;
        const verifyUrl = latest.fiscal_hash
            ? `${window.location.origin}/verify.html#sig=${encodeURIComponent(latest.fiscal_hash)}`
            : `${window.location.origin}/verify.html?from=business.html`;
        window.open(verifyUrl, '_blank', 'noopener,noreferrer');
        markOnboardingStep('verified');
    });
    onboardingActionShare?.addEventListener('click', () => {
        const latest = getLatestReceiptForOnboarding();
        if (!latest) return;
        openShareReceiptQrModal(latest);
    });
    document.getElementById('onboarding-dismiss-btn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        collapseAndDismissOnboarding();
    });
    const onboardingHeaderToggle = document.getElementById('onboarding-header-toggle');
    const toggleOnboardingExpanded = () => {
        if (!onboardingCard || !onboardingHeaderToggle) return;
        const next = !onboardingCard.classList.contains('is-expanded');
        onboardingCard.classList.toggle('is-expanded', next);
        onboardingHeaderToggle.setAttribute('aria-expanded', String(next));
    };
    onboardingHeaderToggle?.addEventListener('click', (e) => {
        if (e.target.closest('#onboarding-dismiss-btn')) return;
        toggleOnboardingExpanded();
    });
    onboardingHeaderToggle?.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        if (e.target.closest('#onboarding-dismiss-btn')) return;
        e.preventDefault();
        toggleOnboardingExpanded();
    });
    document.getElementById('onboarding-complete-dismiss-btn')?.addEventListener('click', () => {
        collapseAndDismissOnboarding();
    });

    let pendingIssueIdempotencyKey = null;
    let pendingIssueFingerprint = null;

    function generateIssueIdempotencyKey() {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
            return crypto.randomUUID();
        }
        const bytes = new Uint8Array(16);
        crypto.getRandomValues(bytes);
        return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    }

    function resetPendingIssueKey() {
        pendingIssueIdempotencyKey = null;
        pendingIssueFingerprint = null;
    }

    window.addEventListener('valuon:before-update', event => {
        if (issuingClose || refundsPanel.current?.submitting) {
            event.preventDefault();
            window.showToast(window.t('update_wait'), 'warning');
            return;
        }
        if (!modal.el || modal.el.classList.contains('is-hidden') || modal.el.classList.contains('closing')
            || (successScreen && !successScreen.classList.contains('is-hidden')) || !isFormDirty()) return;
        if (saveDraft() !== 'saved') {
            event.preventDefault();
            window.showToast(window.t('ui_could_not_save_the_draft'), 'error');
        }
    });

    function openCashier(resumeDraft) {
        const button = resumeDraft ? continueDraftBtn : modal.openBtn;
        return guardArchivedLocationIssue(() => openBusinessPanel(cashierPanel, panel => panel.toggleModal(true, { resumeDraft }), { button }));
    }

    modal.openBtn?.addEventListener('click', () => openCashier(false));
    continueDraftBtn?.addEventListener('click', () => openCashier(true));
    bindPanelPreload(modal.openBtn, cashierPanel);
    bindPanelPreload(continueDraftBtn, cashierPanel);

    const openFirstReceiptModal = () => {
        const openBtn = document.getElementById('open-create-receipt-btn');
        if (openBtn) openBtn.click();
    };
    const firstReceiptBtn = document.getElementById('create-first-receipt-btn');
    if (firstReceiptBtn) firstReceiptBtn.addEventListener('click', openFirstReceiptModal);
    const ghostReceiptCard = document.getElementById('ghost-create-receipt-card');
    if (ghostReceiptCard) ghostReceiptCard.addEventListener('click', openFirstReceiptModal);

    const initialShopTask = (async () => {
        if (currentShop?.id && allowsBackgroundPanelPreload()) cashierPanel.preload();
        try {
            let memberships = [];
            let invites = [];
            let ctxError = null;

            const ctxRes = await client.rpc('get_my_business_context');
            if (!businessSessionActive) return;

            if (ctxRes.error && (ctxRes.error.code === '42883' || ctxRes.error.code === 'PGRST202')) {
                // Defensive fallback if RPC is unavailable
                const { data: shopsList, error } = await client
                    .from('shops')
                    .select('id, shop_name, tax_id, address, country, currency, default_vat_rate, logo_path, public_key, owner_id, contact_email, contact_phone, warranty_terms, require_pass_for_refund, onboarding_state')
                    .eq('owner_id', user.id)
                    .order('created_at', { ascending: true })
                    .limit(1);
                if (!businessSessionActive) return;
                ctxError = error;
                const legacyShop = Array.isArray(shopsList) ? (shopsList[0] || null) : null;
                if (legacyShop) {
                    memberships = [{ shop: legacyShop, role: 'owner', display_name: 'Owner', all_locations: true, locations: [] }];
                }
            } else if (ctxRes.error) {
                ctxError = ctxRes.error;
            } else if (ctxRes.data) {
                memberships = Array.isArray(ctxRes.data.memberships) ? ctxRes.data.memberships : [];
                invites = Array.isArray(ctxRes.data.pending_invites) ? ctxRes.data.pending_invites : [];
            }

            if (ctxError && ctxError.code !== 'PGRST116') {
                window.showToast(window.t('ui_failed_to_load_shop_data_check'), 'error');

                if (currentShop) {
                    applyRoleVisibility();
                    renderContextSwitchers();
                    renderReceiptLocationSelect();
                    updateShopInfo(currentShop);
                    ensureBizPhoneSelect(getDefaultBizCountry());
                    if (isQuickPosHash()) {
                        void openBusinessPanel(quickPosPanel, panel => panel.open({ instant: true, syncHash: false }));
                    } else {
                        renderView(views.dashboard);
                    }
                    await refreshDashboard(client, currentShop.id, stats, list, { warm: navigator.onLine === false });
                } else if (views.shop) {
                    renderView(views.shop);
                }
            } else {
                businessMemberships = memberships;
                pendingInvites = invites;
                renderPendingInvitesBanner();

                let chosen = null;
                if (memberships.length > 0) {
                    let savedShopId = null;
                    try { savedShopId = localStorage.getItem(BIZ_SHOP_STORAGE_KEY); } catch (_) { }
                    chosen = (savedShopId && memberships.find((m) => String(m?.shop?.id) === String(savedShopId)))
                        || memberships[0];
                }

                selectMembership(chosen);

                if (!currentShop && views.shop) {
                    renderView(views.shop);
                } else if (currentShop) {
                    updateShopInfo(currentShop);
                    ensureBizPhoneSelect(getDefaultBizCountry());
                    const terminalsTask = loadInitialCashierTerminals(currentShop.id);
                    const startInQpos = isQuickPosHash();
                    if (startInQpos) {
                        void openBusinessPanel(quickPosPanel, panel => panel.open({ instant: true, syncHash: false }));
                    } else {
                        renderView(views.dashboard);
                    }
                    await Promise.all([
                        terminalsTask,
                        loadShopProducts(currentShop.id),
                        loadShopStaffFilterOptions(currentShop.id),
                        refreshDashboard(client, currentShop.id, stats, list, { warm: true })
                    ]);
                    if (startInQpos) {
                        quickPosPanel.current?.syncTopBar?.();
                    }
                } else {
                    renderView(views.dashboard);
                }
            }
        } catch (e) {
            if (!businessSessionActive) return;
            logError('biz:loadShop', e);
            if (currentShop) {
                applyRoleVisibility();
                renderContextSwitchers();
                renderReceiptLocationSelect();
                updateShopInfo(currentShop);
                await Promise.all([loadTerminals(currentShop.id), loadShopProducts(currentShop.id)]);
                renderView(views.dashboard);
                await refreshDashboard(client, currentShop.id, stats, list, { warm: navigator.onLine === false });
            } else if (views.shop) {
                renderView(views.shop);
            }
        }
    })();

    function bindPanelPreload(target, panel, selector) {
        const preload = event => {
            if (!selector || event.target.closest?.(selector)) panel.preload();
        };
        target?.addEventListener(selector ? 'pointerover' : 'pointerenter', preload);
        target?.addEventListener(selector ? 'focusin' : 'focus', preload);
        target?.addEventListener('pointerdown', preload);
    }

    function allowsBackgroundPanelPreload() {
        const connection = navigator.connection;
        return !connection?.saveData && !['slow-2g', '2g'].includes(connection?.effectiveType);
    }

    function schedulePanelPreload(preload) {
        const run = () => {
            if (allowsBackgroundPanelPreload() && currentShop?.id && views.dashboard?.classList.contains('is-active')) preload();
        };
        if (typeof window.requestIdleCallback === 'function') {
            window.requestIdleCallback(run);
        } else {
            setTimeout(run, 0);
        }
    }

    function preloadCatalogPanel() {
        if (catalogPreloadScheduled) return;
        catalogPreloadScheduled = true;
        schedulePanelPreload(() => catalogPanel.preload());
    }

    function preloadExportModules() {
        exportsPanel.preload();
        loadXlsxExport().catch(() => {});
    }

    function preloadRemainingPanels() {
        if (remainingPanelsScheduled) return;
        remainingPanelsScheduled = true;
        schedulePanelPreload(() => {
            if (isOwnerRole()) {
                settingsPanel.preload();
                integrationsPanel.preload();
            }
            refundsPanel.preload();
            if (isManagerOrOwner()) {
                preloadExportModules();
            }
        });
    }

    function renderView(targetView) {
        loader?.classList.add('is-hidden');
        Object.values(views).forEach(v => v?.classList.remove('is-active'));
        targetView?.classList.add('is-active');
        // Fetch chart code alongside dashboard data. Registration needs neither.
        if (targetView === views.dashboard && currentShop?.id) {
            syncDraftButton();
            if (allowsBackgroundPanelPreload()) cashierPanel.preload();
            if (isManagerOrOwner()) analyticsPanel.prepare();
            preloadCatalogPanel();
        }
    }

    if (forms.shop) {
        forms.shop.querySelectorAll('input[required], select[required], textarea[required]').forEach((field) => {
            field.addEventListener('invalid', () => {
                const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
                const msg = window.businessTranslations?.[lang]?.field_required
                    || (lang !== 'ru' ? 'Please fill out this field' : 'Заполните это поле');
                field.setCustomValidity(msg);
            });
            field.addEventListener('input', () => field.setCustomValidity(''));
            field.addEventListener('change', () => field.setCustomValidity(''));
        });

        const shopRegStep1 = document.getElementById('shop-reg-step-1');
        const shopRegStep2 = document.getElementById('shop-reg-step-2');
        const shopRegStepper = document.getElementById('shop-reg-stepper');
        const shopRegNextBtn = document.getElementById('shop-reg-next-btn');
        const shopRegBackBtn = document.getElementById('shop-reg-back-btn');
        const shopRegSkipBtn = document.getElementById('shop-reg-skip-btn');

        function setShopRegStep(step) {
            if (!shopRegStep1 || !shopRegStep2) return;
            const isStep2 = step === 2;
            shopRegStep1.classList.remove('is-dir-back');
            shopRegStep2.classList.remove('is-dir-back');
            if (!isStep2) shopRegStep1.classList.add('is-dir-back');
            shopRegStep1.classList.toggle('is-active', !isStep2);
            shopRegStep1.classList.toggle('is-hidden', isStep2);
            shopRegStep1.hidden = isStep2;
            shopRegStep2.classList.toggle('is-active', isStep2);
            shopRegStep2.classList.toggle('is-hidden', !isStep2);
            shopRegStep2.hidden = !isStep2;
            if (shopRegStepper) {
                shopRegStepper.classList.toggle('is-step-2', isStep2);
                const s1 = shopRegStepper.querySelector('[data-step-indicator="1"]');
                const s2 = shopRegStepper.querySelector('[data-step-indicator="2"]');
                const d1 = s1?.querySelector('.shop-step-dot');
                if (s1) {
                    s1.classList.toggle('is-active', !isStep2);
                    s1.classList.toggle('is-done', isStep2);
                }
                if (d1) d1.innerHTML = isStep2 ? '<i class="fa-solid fa-check" aria-hidden="true"></i>' : '1';
                if (s2) s2.classList.toggle('is-active', isStep2);
            }
            if (isStep2 && typeof CustomSelect !== 'undefined') {
                requestAnimationFrame(() => CustomSelect.refreshAll());
            }
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }

        function validateShopStep1() {
            const fd = new FormData(forms.shop);
            const rawShopName = String(fd.get('shop_name') || '').trim();
            const rawAddress = String(fd.get('address') || '').trim();
            const rawCountry = String(fd.get('country') || '').trim();
            const rawCurrency = String(fd.get('currency') || '').trim();

            if (!rawShopName) {
                window.showToast(window.t('ui_please_enter_your_store_name'), 'warning');
                forms.shop.querySelector('[name="shop_name"]')?.focus();
                return false;
            }
            if (!rawCountry) {
                window.showToast(window.t('ui_please_select_your_country'), 'warning');
                document.getElementById('shop-country')?.closest('.custom-select-wrapper')?.querySelector('.custom-select-trigger')?.focus();
                return false;
            }
            if (!rawCurrency) {
                window.showToast(window.t('ui_please_select_your_store_currency'), 'warning');
                document.getElementById('shop-currency')?.closest('.custom-select-wrapper')?.querySelector('.custom-select-trigger')?.focus();
                return false;
            }
            if (!rawAddress) {
                window.showToast(window.t('ui_please_enter_your_legal_address'), 'warning');
                forms.shop.querySelector('[name="address"]')?.focus();
                return false;
            }
            const dpaCheckbox = document.getElementById('shop-dpa-agree');
            if (dpaCheckbox && !dpaCheckbox.checked) {
                window.showToast(
                    window.t('ui_please_accept_the_terms_of_service'),
                    'error'
                );
                dpaCheckbox.focus();
                return false;
            }
            return true;
        }

        // Prefill timezone (prefer selected business country default, fallback to browser timezone)
        const regTzInput = document.getElementById('shop-timezone');
        if (regTzInput) {
            let initialTz = regTzInput.value || getCountryDefaultTimezone(createShopCountrySelect?.value) || '';
            if (!initialTz) {
                try {
                    initialTz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
                } catch (_) { /* ignore */ }
            }
            populateTimezoneSelect(regTzInput, {
                currentValue: initialTz,
                emptyLabel: bizLang() === 'ru' ? 'Не указан' : 'Not set',
                container: regTzInput.parentElement,
            });
        }
        const regLegalNameSame = document.getElementById('reg-legal-name-same');
        const regLegalNameGroup = document.getElementById('reg-legal-name-group');
        const regLegalAddrSame = document.getElementById('reg-legal-addr-same');
        const regLegalAddrGroup = document.getElementById('reg-legal-addr-group');
        regLegalNameSame?.addEventListener('change', () => {
            regLegalNameGroup?.classList.toggle('is-hidden', regLegalNameSame.checked);
        });
        regLegalAddrSame?.addEventListener('change', () => {
            regLegalAddrGroup?.classList.toggle('is-hidden', regLegalAddrSame.checked);
        });

        shopRegNextBtn?.addEventListener('click', () => {
            if (validateShopStep1()) setShopRegStep(2);
        });
        shopRegBackBtn?.addEventListener('click', () => setShopRegStep(1));
        shopRegSkipBtn?.addEventListener('click', () => {
            const emailEl = document.getElementById('shop-contact-email');
            const phoneEl = document.getElementById('shop-contact-phone');
            const logoEl = document.getElementById('reg-logo-input');
            if (emailEl) emailEl.value = '';
            if (phoneEl) phoneEl.value = '';
            if (logoEl) logoEl.value = '';
            forms.shop.requestSubmit();
        });

        forms.shop.addEventListener('submit', async (e) => {
            e.preventDefault();
            const step1El = document.getElementById('shop-reg-step-1');
            if (step1El && !step1El.hidden && step1El.classList.contains('is-active')) {
                if (validateShopStep1()) setShopRegStep(2);
                return;
            }
            const btn = e.target.querySelector('button[type="submit"]');

            if (btn.disabled) return;
            btn.disabled = true;
            const originalHTML = btn.innerHTML;
            const createLang = (window.getValuonLang ? window.getValuonLang() : 'en');
            btn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i> ' + (window.businessTranslations?.[createLang]?.registering_shop || (createLang !== 'ru' ? 'Creating...' : 'Создание...'));

            try {
                const fd = new FormData(e.target);

                const rawShopName = String(fd.get('shop_name') || '').trim();
                const rawAddress = String(fd.get('address') || '').trim();
                const rawCountry = String(fd.get('country') || '').trim();
                const rawCurrency = String(fd.get('currency') || '').trim();
                if (!rawShopName) {
                    window.showToast(window.t('ui_please_enter_your_store_name'), 'warning');
                    e.target.querySelector('[name="shop_name"]')?.focus();
                    btn.disabled = false;
                    btn.innerHTML = originalHTML;
                    return;
                }
                if (!rawCountry) {
                    window.showToast(window.t('ui_please_select_your_country'), 'warning');
                    document.getElementById('shop-country')?.closest('.custom-select-wrapper')?.querySelector('.custom-select-trigger')?.focus();
                    btn.disabled = false;
                    btn.innerHTML = originalHTML;
                    return;
                }
                if (!rawCurrency) {
                    window.showToast(window.t('ui_please_select_your_store_currency'), 'warning');
                    document.getElementById('shop-currency')?.closest('.custom-select-wrapper')?.querySelector('.custom-select-trigger')?.focus();
                    btn.disabled = false;
                    btn.innerHTML = originalHTML;
                    return;
                }
                if (!rawAddress) {
                    window.showToast(window.t('ui_please_enter_your_legal_address'), 'warning');
                    e.target.querySelector('[name="address"]')?.focus();
                    btn.disabled = false;
                    btn.innerHTML = originalHTML;
                    return;
                }

                const rawWebsite = String(fd.get('website') || '').trim();
                if (rawWebsite && !/^https?:\/\/[^\s/$.?#][^\s]*$/i.test(rawWebsite)) {
                    window.showToast(window.t('ui_invalid_website_url') || 'Website must start with http:// or https://', 'warning');
                    document.getElementById('shop-website')?.focus();
                    btn.disabled = false;
                    btn.innerHTML = originalHTML;
                    return;
                }
                const rawTimezone = String(fd.get('timezone') || '').trim();
                const rawBusinessType = String(fd.get('business_type') || '').trim();
                const rawRegNumber = String(fd.get('registration_number') || '').trim();
                const rawVatNumber = String(fd.get('vat_number') || '').trim();
                const legalNameSame = document.getElementById('reg-legal-name-same')?.checked !== false;
                const legalAddrSame = document.getElementById('reg-legal-addr-same')?.checked !== false;
                const rawCustomLegalName = String(fd.get('legal_name') || '').trim();
                const rawCustomLegalAddr = String(fd.get('registered_address') || '').trim();
                const includeLegalCopy = Boolean(
                    rawBusinessType || rawRegNumber || rawVatNumber ||
                    (!legalNameSame && rawCustomLegalName) || (!legalAddrSame && rawCustomLegalAddr)
                );
                const legalPayload = includeLegalCopy ? {
                    business_type: rawBusinessType || null,
                    legal_name: legalNameSame ? rawShopName : (rawCustomLegalName || null),
                    registered_address: legalAddrSame ? rawAddress : (rawCustomLegalAddr || null),
                    registration_number: rawRegNumber || null,
                    vat_number: rawVatNumber || null,
                } : undefined;

                // Validate logo up front (uploaded after the shop exists, since
                // the storage path is keyed by shop id)
                const LOGO_MIME_TO_EXT = {
                    'image/png': 'png',
                    'image/jpeg': 'jpg',
                    'image/webp': 'webp',
                };
                const logoFile = fd.get('logo');
                if (logoFile && logoFile.size && logoFile.size > 0) {
                    if (logoFile.size > 2 * 1024 * 1024) {
                        window.showToast(window.t('logo_too_large'), 'error');
                        btn.disabled = false;
                        btn.innerHTML = originalHTML;
                        return;
                    }
                    if (!Object.prototype.hasOwnProperty.call(LOGO_MIME_TO_EXT, logoFile.type)) {
                        window.showToast(window.t('ui_only_png_and_jpg_are_allowed'), 'error');
                        btn.disabled = false;
                        btn.innerHTML = originalHTML;
                        return;
                    }
                }

                const rawContactEmail = String(fd.get('contact_email') || '').trim().toLowerCase();
                const rawContactPhoneLocal = String(fd.get('contact_phone') || '').trim();
                let normalizedShopPhone = '';
                if (rawContactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(rawContactEmail)) {
                    window.showToast(window.t('ui_enter_a_valid_shop_contact_email'), 'error');
                    btn.disabled = false;
                    btn.innerHTML = originalHTML;
                    return;
                }
                if (rawContactPhoneLocal) {
                    normalizedShopPhone = normalizePhone(regPhoneCountrySelect?.value, rawContactPhoneLocal) || '';
                    if (!normalizedShopPhone) {
                        window.showToast(window.t('ui_enter_a_valid_shop_contact_phone'), 'error');
                        btn.disabled = false;
                        btn.innerHTML = originalHTML;
                        return;
                    }
                }

                const dpaCheckbox = document.getElementById('shop-dpa-agree');
                if (dpaCheckbox && !dpaCheckbox.checked) {
                    window.showToast(
                        window.t('ui_please_accept_the_terms_of_service'),
                        'error'
                    );
                    btn.disabled = false;
                    btn.innerHTML = originalHTML;
                    return;
                }

                const rawCreateVat = String(fd.get('default_vat_rate') ?? '').trim().replace(',', '.');
                const createDefaultVat = rawCreateVat === '' ? 0 : Number(rawCreateVat);
                if (!Number.isFinite(createDefaultVat) || createDefaultVat < 0 || createDefaultVat > 100) {
                    window.showToast(
                        window.t('ui_default_vat_must_be_between_0'),
                        'warning'
                    );
                    createShopDefaultVatInput?.focus();
                    btn.disabled = false;
                    btn.innerHTML = originalHTML;
                    return;
                }

                // Key generation + insert happen server-side (Edge Function
                // create-shop): the private signing key is never generated in,
                // or sent to, the browser — not even once.
                const { data: created, error: createError } = await client.functions.invoke('create-shop', {
                    body: {
                        shop_name: rawShopName,
                        address: rawAddress,
                        country: rawCountry || null,
                        currency: rawCurrency || 'EUR',
                        contact_phone: normalizedShopPhone || null,
                        contact_email: rawContactEmail || null,
                        website: rawWebsite || null,
                        timezone: rawTimezone || null,
                        default_vat_rate: Math.round(createDefaultVat * 100) / 100,
                        dpa_accepted: true,
                        dpa_version: '2026-12',
                        ...(legalPayload ? { legal: legalPayload } : {}),
                    },
                });

                if (createError || !created?.shop) {
                    let code = null;
                    try { code = (await createError.context.json())?.error; } catch (_) { /* no body */ }
                    const createMsg = code === 'dpa_not_accepted'
                        ? (window.t('ui_please_accept_the_data_processing_agreement'))
                        : code === 'validation_failed'
                            ? (window.t('ui_fill_in_all_required_fields'))
                            : (window.t('ui_creation_error'));
                    window.showToast(createMsg, 'error');
                    logError('biz:createShop', createError || code);
                    btn.disabled = false;
                    btn.innerHTML = originalHTML;
                    return;
                }

                let newShop = created.shop;

                // Upload logo now that the shop exists
                let logoUploadFailed = false;
                if (logoFile && logoFile.size && logoFile.size > 0) {
                    try {
                        const ext = LOGO_MIME_TO_EXT[logoFile.type];
                        if (ext) {
                            const filePath = `${newShop.id}/logo.${ext}`;
                            const { error: upErr } = await client.storage
                                .from('shop-logos')
                                .upload(filePath, logoFile, { upsert: false, contentType: logoFile.type });
                            if (!upErr) {
                                const { error: logoDbErr } = await client.from('shops').update({ logo_path: filePath }).eq('id', newShop.id);
                                if (!logoDbErr) {
                                    newShop = { ...newShop, logo_path: filePath };
                                } else {
                                    logoUploadFailed = true;
                                    logError('biz:logoDbUpdate', logoDbErr);
                                }
                            } else {
                                logoUploadFailed = true;
                                logError('biz:logoUpload', upErr);
                            }
                        }
                    } catch (logoEx) {
                        logoUploadFailed = true;
                        logError('biz:logoUploadCatch', logoEx);
                    }
                }

                if (logoUploadFailed) {
                    window.showToast(
                        window.t('ui_store_created_but_logo_upload_failed'),
                        'warning'
                    );
                } else {
                    window.showToast(window.t('ui_store_created_with_cryptographic_signature'), 'success');
                }

                const newMembership = {
                    shop: newShop,
                    role: 'owner',
                    display_name: 'Owner',
                    all_locations: true,
                    locations: created.default_location ? [created.default_location] : [],
                };
                businessMemberships = [newMembership, ...businessMemberships.filter((m) => m?.shop?.id !== newShop.id)];
                selectMembership(newMembership);
                updateShopInfo(newShop);
                ensureBizPhoneSelect(getDefaultBizCountry());
                await Promise.all([loadTerminals(newShop.id), loadShopProducts(newShop.id)]);
                renderView(views.dashboard);
                await refreshDashboard(client, newShop.id, stats, list);
            } catch (err) {
                logError('biz:createShop', err);
                window.showToast(
                    window.t('ui_failed_to_create_store_please_try'),
                    'error'
                );
            } finally {
                btn.disabled = false;
                btn.innerHTML = originalHTML;
            }
        });
    }

    function openLifecycleModal(receipt) {
        if (!businessSessionActive || savedBusinessReceiptPage || receiptPageRefreshing) return;
        openBusinessPanel(refundsPanel, panel => {
            if (businessSessionActive && !savedBusinessReceiptPage && !receiptPageRefreshing) panel.open(receipt);
        });
    }

    // Filter bar & card action delegation (bound once, survives language switches)
    let filterFadeTimer = null;

    function updateReceiptFilterCounts(receipts) {
        const all = receipts || [];
        const activeCnt = all.filter(r => getLifecycleStatus(r) === 'active').length;
        const closedCnt = all.filter(r => getLifecycleStatus(r) !== 'active').length;
        const setCnt = (id, val) => {
            const el = document.getElementById(id);
            if (el) el.textContent = String(val);
        };
        setCnt('filter-count-all', all.length);
        setCnt('filter-count-active', activeCnt);
        setCnt('filter-count-closed', closedCnt);
        receiptFilterIndicator.update(true);
    }

    function triggerReceiptsTabSlide(direction) {
        if (!direction) return;
        const enterCls = direction === 'right' ? 'is-receipts-enter-right' : 'is-receipts-enter-left';
        const filteredEmptyEl = document.getElementById('no-filtered-receipts-msg');
        [list.grid, filteredEmptyEl].forEach((el) => {
            if (!el) return;
            el.classList.remove('is-receipts-enter-right', 'is-receipts-enter-left');
            void el.offsetWidth;
            el.classList.add(enterCls);
        });
    }

    if (filterBar) {
        const filterOrder = ['all', 'active', 'closed'];
        filterBar.addEventListener('click', (e) => {
            const btn = e.target.closest('.receipt-filter-btn');
            if (!btn) return;
            const nextFilter = btn.dataset.receiptFilter || 'all';
            if (nextFilter === receiptFilter) return;
            const prevIdx = filterOrder.indexOf(receiptFilter);
            const nextIdx = filterOrder.indexOf(nextFilter);
            const slideDir = nextIdx > prevIdx ? 'right' : 'left';
            haptic('light');
            receiptFilter = nextFilter;
            filterBar.querySelectorAll('.receipt-filter-btn').forEach(b => {
                const active = b === btn;
                b.classList.toggle('active', active);
                b.setAttribute('aria-selected', String(active));
            });
            receiptFilterIndicator.update(false);

            if (filterFadeTimer) clearTimeout(filterFadeTimer);
            releaseReceiptsContainerHeight();
            const cacheHit = getCachedReceiptsPage(currentShop?.id);
            if (cacheHit) {
                // Instant switch from SWR cache with directional slide + silent background revalidation
                loadReceiptsPage({ append: false, animateRows: true });
                triggerReceiptsTabSlide(slideDir);
                return;
            }
            if (list.grid) {
                list.grid.classList.add('filter-fade-out');
                filterFadeTimer = setTimeout(async () => {
                    await loadReceiptsPage({ append: false, animateRows: true, showSkeleton: true });
                    releaseReceiptsContainerHeight();
                    list.grid?.classList.remove('filter-fade-out');
                    triggerReceiptsTabSlide(slideDir);
                }, 70);
            } else {
                loadReceiptsPage({ append: false, animateRows: true, showSkeleton: true });
            }
        });
    }

    // Search input wiring with debounce, height stabilization (no scroll jump), and smooth row enter
    const searchInput = document.getElementById('receipt-search-input');
    const searchClearBtn = document.getElementById('receipt-search-clear');
    const searchResetInlineBtn = document.getElementById('receipt-search-reset-inline');
    const resetFiltersEmptyBtn = document.getElementById('reset-receipt-filters-btn');
    const toggleFiltersBtn = document.getElementById('toggle-receipt-filters-btn');
    const filtersBadgeEl = document.getElementById('receipt-filters-badge');
    const advFiltersPanel = document.getElementById('receipt-advanced-filters');
    const datePresetsWrap = document.getElementById('receipt-date-presets');
    const datePresetIndicatorEl = document.getElementById('receipt-date-preset-indicator');
    const datePresetBtns = [...document.querySelectorAll('.receipt-date-preset')];
    const filterDateFromInput = document.getElementById('filter-date-from');
    const filterDateToInput = document.getElementById('filter-date-to');
    const filterPaymentSelect = document.getElementById('filter-payment-method');
    const filterPosSelect = document.getElementById('filter-pos-terminal');
    const clearAdvFiltersBtn = document.getElementById('clear-advanced-filters-btn');
    let searchDebounceTimer = null;
    let advFiltersSettleTimer = null;

    if (advFiltersPanel && typeof CustomSelect !== 'undefined') {
        CustomSelect.init(advFiltersPanel);
    }

    const datePresetIndicator = createSegmentedIndicator(datePresetsWrap, datePresetIndicatorEl, {
        itemSelector: '.receipt-date-preset',
        activeClass: 'active'
    });

    function formatLocalYmd(d) {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    }

    const activeFilterChipsEl = document.getElementById('receipt-active-chips');

    function renderActiveFilterChips() {
        if (!activeFilterChipsEl) return;
        const t = bizT();
        const chips = [];

        if (receiptDatePreset && receiptDatePreset !== 'all') {
            let dateLabel = '';
            if (receiptDatePreset === 'today') dateLabel = t.filter_period_today || 'Today';
            else if (receiptDatePreset === '7d') dateLabel = t.filter_period_7d || '7 days';
            else if (receiptDatePreset === 'month') dateLabel = t.filter_period_month || 'This month';
            else {
                const from = receiptDateFrom || '…';
                const to = receiptDateTo || '…';
                dateLabel = `${from} — ${to}`;
            }
            chips.push({ key: 'date', label: `${t.filter_period_label || 'Period'}: ${dateLabel}` });
        }

        if (receiptPaymentFilter) {
            const payLabel = formatPaymentMethodLabel(receiptPaymentFilter);
            chips.push({ key: 'payment', label: `${t.payment_method_label || 'Payment'}: ${payLabel}` });
        }

        if (receiptPosFilter) {
            const opt = filterPosSelect?.querySelector(`option[value="${CSS.escape(receiptPosFilter)}"]`);
            const posLabel = opt?.textContent?.trim() || receiptPosFilter;
            chips.push({ key: 'pos', label: `${t.pos_select_label || 'Register'}: ${posLabel}` });
        }

        if (receiptIssuedByFilter) {
            const staffSel = document.getElementById('filter-staff-select');
            const opt = staffSel?.querySelector(`option[value="${CSS.escape(receiptIssuedByFilter)}"]`);
            const staffLabel = opt?.textContent?.trim() || receiptIssuedByFilter;
            chips.push({ key: 'staff', label: `${t.filter_staff_label || (bizLang() === 'ru' ? 'Сотрудник' : 'Employee')}: ${staffLabel}` });
        }

        if (chips.length === 0) {
            activeFilterChipsEl.classList.add('is-hidden');
            activeFilterChipsEl.innerHTML = '';
            return;
        }

        const clearLabel = t.filter_clear_btn || 'Clear';
        activeFilterChipsEl.classList.remove('is-hidden');
        activeFilterChipsEl.innerHTML = chips.map((c) => `
            <span class="receipt-active-chip">
                <span>${escapeHtml(c.label)}</span>
                <button type="button" class="receipt-active-chip-rm" data-clear-filter="${escapeHtml(c.key)}" aria-label="${escapeHtml(clearLabel)}">&times;</button>
            </span>
        `).join('') + (chips.length > 1
            ? `<button type="button" class="receipt-active-chips-clear" data-clear-filter="all">${escapeHtml(clearLabel)}</button>`
            : '');
    }

    activeFilterChipsEl?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-clear-filter]');
        if (!btn) return;
        const key = btn.dataset.clearFilter;
        if (key === 'all') {
            clearAdvancedFiltersState();
        } else if (key === 'date') {
            receiptDatePreset = 'all';
            receiptDateFrom = '';
            receiptDateTo = '';
            if (filterDateFromInput) {
                filterDateFromInput.value = '';
                filterDateFromInput._cdp?.syncDisplay();
            }
            if (filterDateToInput) {
                filterDateToInput.value = '';
                filterDateToInput._cdp?.syncDisplay();
            }
            syncDatePresetButtons(false);
            updateAdvancedFiltersBadge();
        } else if (key === 'payment') {
            receiptPaymentFilter = '';
            if (filterPaymentSelect) {
                filterPaymentSelect.value = '';
                filterPaymentSelect._cs?.refresh();
            }
            updateAdvancedFiltersBadge();
        } else if (key === 'pos') {
            receiptPosFilter = '';
            if (filterPosSelect) {
                filterPosSelect.value = '';
                filterPosSelect._cs?.refresh();
            }
            updateAdvancedFiltersBadge();
        } else if (key === 'staff') {
            receiptIssuedByFilter = '';
            const staffSel = document.getElementById('filter-staff-select');
            if (staffSel) {
                staffSel.value = '';
                staffSel._cs?.refresh();
            }
            updateAdvancedFiltersBadge();
        }
        loadReceiptsPage({ append: false, animateRows: true });
    });

    function updateAdvancedFiltersBadge() {
        const count = getActiveAdvancedFilterCount();
        if (filtersBadgeEl) {
            filtersBadgeEl.textContent = String(count);
            filtersBadgeEl.classList.toggle('is-hidden', count === 0);
        }
        clearAdvFiltersBtn?.classList.toggle('is-hidden', count === 0);
        toggleFiltersBtn?.classList.toggle('has-active', count > 0);
        renderActiveFilterChips();
    }

    function syncDatePresetButtons(instant = false) {
        let hasActive = false;
        datePresetBtns.forEach((btn) => {
            const active = btn.dataset.datePreset === receiptDatePreset;
            if (active) hasActive = true;
            btn.classList.toggle('active', active);
        });
        if (datePresetIndicatorEl) {
            datePresetIndicatorEl.style.opacity = hasActive ? '' : '0';
        }
        if (hasActive) {
            datePresetIndicator.update(instant);
        }
    }

    function clearAdvancedFiltersState() {
        receiptDatePreset = 'all';
        receiptDateFrom = '';
        receiptDateTo = '';
        receiptPaymentFilter = '';
        receiptPosFilter = '';
        receiptIssuedByFilter = '';
        const staffSelReset = document.getElementById('filter-staff-select');
        if (staffSelReset) {
            staffSelReset.value = '';
            staffSelReset._cs?.refresh();
        }
        if (filterDateFromInput) {
            filterDateFromInput.value = '';
            filterDateFromInput._cdp?.syncDisplay();
        }
        if (filterDateToInput) {
            filterDateToInput.value = '';
            filterDateToInput._cdp?.syncDisplay();
        }
        if (filterPaymentSelect) {
            filterPaymentSelect.value = '';
            filterPaymentSelect._cs?.refresh();
        }
        if (filterPosSelect) {
            filterPosSelect.value = '';
            filterPosSelect._cs?.refresh();
        }
        syncDatePresetButtons(false);
        updateAdvancedFiltersBadge();
    }

    function applyDatePreset(preset) {
        receiptDatePreset = preset;
        const now = new Date();
        if (preset === 'today') {
            const today = formatLocalYmd(now);
            receiptDateFrom = today;
            receiptDateTo = today;
        } else if (preset === '7d') {
            const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
            receiptDateFrom = formatLocalYmd(start);
            receiptDateTo = formatLocalYmd(now);
        } else if (preset === 'month') {
            const start = new Date(now.getFullYear(), now.getMonth(), 1);
            receiptDateFrom = formatLocalYmd(start);
            receiptDateTo = formatLocalYmd(now);
        } else {
            receiptDateFrom = '';
            receiptDateTo = '';
        }
        if (filterDateFromInput) {
            filterDateFromInput.value = receiptDateFrom;
            filterDateFromInput._cdp?.syncDisplay();
        }
        if (filterDateToInput) {
            filterDateToInput.value = receiptDateTo;
            filterDateToInput._cdp?.syncDisplay();
        }
        syncDatePresetButtons(false);
        updateAdvancedFiltersBadge();
        loadReceiptsPage({ append: false, animateRows: true });
    }

    function setAdvancedFiltersOpen(open) {
        if (!advFiltersPanel || !toggleFiltersBtn) return;
        if (advFiltersSettleTimer) {
            clearTimeout(advFiltersSettleTimer);
            advFiltersSettleTimer = null;
        }
        advFiltersPanel.classList.toggle('is-open', open);
        advFiltersPanel.setAttribute('aria-hidden', String(!open));
        advFiltersPanel.inert = !open;
        toggleFiltersBtn.setAttribute('aria-expanded', String(open));
        toggleFiltersBtn.classList.toggle('is-open', open);
        if (open) {
            requestAnimationFrame(() => syncDatePresetButtons(true));
            advFiltersSettleTimer = setTimeout(() => {
                if (advFiltersPanel.classList.contains('is-open')) {
                    advFiltersPanel.classList.add('is-settled');
                }
            }, 270);
        } else {
            advFiltersPanel.classList.remove('is-settled');
        }
    }

    toggleFiltersBtn?.addEventListener('click', () => {
        if (!advFiltersPanel) return;
        const willOpen = !advFiltersPanel.classList.contains('is-open');
        setAdvancedFiltersOpen(willOpen);
    });

    datePresetBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
            applyDatePreset(btn.dataset.datePreset || 'all');
        });
    });

    const onCustomDateChange = () => {
        receiptDateFrom = filterDateFromInput?.value || '';
        receiptDateTo = filterDateToInput?.value || '';
        receiptDatePreset = (receiptDateFrom || receiptDateTo) ? 'custom' : 'all';
        syncDatePresetButtons();
        updateAdvancedFiltersBadge();
        loadReceiptsPage({ append: false, animateRows: true });
    };
    filterDateFromInput?.addEventListener('change', onCustomDateChange);
    filterDateToInput?.addEventListener('change', onCustomDateChange);

    filterPaymentSelect?.addEventListener('change', () => {
        receiptPaymentFilter = filterPaymentSelect.value || '';
        updateAdvancedFiltersBadge();
        loadReceiptsPage({ append: false, animateRows: true });
    });

    filterPosSelect?.addEventListener('change', () => {
        receiptPosFilter = filterPosSelect.value || '';
        updateAdvancedFiltersBadge();
        loadReceiptsPage({ append: false, animateRows: true });
    });

    clearAdvFiltersBtn?.addEventListener('click', () => {
        if (getActiveAdvancedFilterCount() === 0) return;
        clearAdvancedFiltersState();
        releaseReceiptsContainerHeight();
        loadReceiptsPage({ append: false, animateRows: true });
    });

    function resetSearchAndFilters(focusSearch = false) {
        if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
        if (searchInput) searchInput.value = '';
        receiptSearchQuery = '';
        if (searchClearBtn) searchClearBtn.style.display = 'none';
        clearAdvancedFiltersState();
        if (receiptFilter !== 'all' && filterBar) {
            receiptFilter = 'all';
            filterBar.querySelectorAll('.receipt-filter-btn').forEach(b => {
                const active = b.dataset.receiptFilter === 'all';
                b.classList.toggle('active', active);
                b.setAttribute('aria-selected', String(active));
            });
            receiptFilterIndicator.update();
        }
        releaseReceiptsContainerHeight();
        loadReceiptsPage({ append: false, animateRows: true });
        if (focusSearch && searchInput) searchInput.focus();
    }

    if (searchInput) {
        const executeSearch = (immediate = false) => {
            const nextQuery = searchInput.value || '';
            if (nextQuery.trim() !== receiptSearchQuery.trim()) {
                ++receiptsQuerySeq;
                listRequest?.abort();
                discardSavedBusinessReceipts();
            }
            if (searchClearBtn) {
                searchClearBtn.style.display = nextQuery.length > 0 ? 'inline-flex' : 'none';
            }
            const run = async () => {
                receiptSearchQuery = nextQuery;
                await loadReceiptsPage({ append: false, animateRows: true });
                releaseReceiptsContainerHeight();
            };
            if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
            if (immediate) {
                run();
            } else {
                searchDebounceTimer = setTimeout(run, 280);
            }
        };

        searchInput.addEventListener('input', () => executeSearch(false));
        searchInput.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && searchInput.value) {
                e.preventDefault();
                searchInput.value = '';
                executeSearch(true);
            }
        });

        if (searchClearBtn) {
            searchClearBtn.addEventListener('click', () => {
                searchInput.value = '';
                executeSearch(true);
                searchInput.focus();
            });
        }
    }

    searchResetInlineBtn?.addEventListener('click', () => {
        resetSearchAndFilters(true);
    });

    resetFiltersEmptyBtn?.addEventListener('click', () => resetSearchAndFilters(false));

    // Release locked height gracefully if the user scrolls back above the receipts section
    window.addEventListener('scroll', () => {
        if (lockedReceiptsMinHeight <= 0) return;
        if (hasAnyReceiptFilter()) return;
        const container = document.querySelector('.receipts-list-container');
        if (!container) return;
        if (container.getBoundingClientRect().top > 120) {
            releaseReceiptsContainerHeight();
        }
    }, { passive: true });

    // Export dropdown menu wiring
    const exportWrap = document.getElementById('shop-export-wrap');
    const exportTriggerBtn = document.getElementById('export-receipts-btn');
    const exportMenu = document.getElementById('export-receipts-menu');

    function setExportMenuOpen(open) {
        if (!exportMenu || !exportTriggerBtn) return;
        exportMenu.classList.toggle('is-open', open);
        exportTriggerBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
        exportMenu.setAttribute('aria-hidden', open ? 'false' : 'true');
        if (open) preloadExportModules();
    }

    if (exportTriggerBtn && exportMenu) {
        bindPanelPreload(exportTriggerBtn, exportsPanel);
        exportTriggerBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (exportTriggerBtn.disabled) return;
            const isOpen = exportMenu.classList.contains('is-open');
            setExportMenuOpen(!isOpen);
        });

        document.addEventListener('click', (e) => {
            if (!exportMenu.classList.contains('is-open')) return;
            if (exportWrap && !exportWrap.contains(e.target)) {
                setExportMenuOpen(false);
            }
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && exportMenu.classList.contains('is-open')) {
                setExportMenuOpen(false);
                exportTriggerBtn.focus();
            }
        });
    }

    document.getElementById('export-receipts-xlsx-btn')?.addEventListener('click', () => exportsPanel.run(panel => panel.xlsx()));
    document.getElementById('export-receipts-csv-btn')?.addEventListener('click', () => exportsPanel.run(panel => panel.csv()));

    // ===== Stripe Payments-style Receipt Inspector Side Drawer =====
    const inspectorEls = {
        backdrop: document.getElementById('receipt-inspector-backdrop'),
        drawer: document.getElementById('receipt-inspector-drawer'),
        num: document.getElementById('inspector-receipt-num'),
        copyBtn: document.getElementById('inspector-copy-num-btn'),
        badge: document.getElementById('inspector-status-badge'),
        buyer: document.getElementById('inspector-buyer-sub'),
        prevBtn: document.getElementById('inspector-prev-btn'),
        nextBtn: document.getElementById('inspector-next-btn'),
        closeBtn: document.getElementById('inspector-close-btn'),
        body: document.getElementById('inspector-body'),
        foot: document.getElementById('inspector-foot'),
    };

    function syncInspectorRowHighlight() {
        const rows = document.querySelectorAll('#business-receipts-grid .receipt-ledger-item');
        rows.forEach((row) => {
            const isSel = activeInspectorReceiptId !== null && String(row.dataset.receiptId) === String(activeInspectorReceiptId);
            row.classList.toggle('is-selected', isSel);
        });
    }

    function syncInspectorNavButtons() {
        if (!inspectorEls.prevBtn || !inspectorEls.nextBtn) return;
        const idx = currentReceiptsList.findIndex((r) => String(r.id) === String(activeInspectorReceiptId));
        inspectorEls.prevBtn.disabled = idx <= 0;
        inspectorEls.nextBtn.disabled = idx === -1 || idx >= currentReceiptsList.length - 1;
    }

    function summarizeBizRefundPass(r) {
        const raw = Array.isArray(r?.receipt_events) ? r.receipt_events : [];
        const events = raw
            .filter((ev) => ev && typeof ev === 'object')
            .map((ev) => ({
                id: ev.id || null,
                event_type: String(ev.event_type || ''),
                reason: typeof ev.reason === 'string' ? ev.reason : '',
                amount_delta: Number(ev.amount_delta) || 0,
                pass_verified: Boolean(ev.pass_verified),
                actor_name: typeof ev.actor_name === 'string' ? ev.actor_name : '',
                actor_role: typeof ev.actor_role === 'string' ? ev.actor_role : '',
                created_at: ev.created_at || null,
            }))
            .filter((ev) => ev.event_type === 'partially_refunded' || ev.event_type === 'refunded' || ev.event_type === 'voided')
            .sort((a, b) => (Date.parse(a.created_at || '') || 0) - (Date.parse(b.created_at || '') || 0));

        const flag = Boolean(r?.refund_pass_verified);
        if (events.length === 0) {
            return { events, mode: flag ? 'all' : 'none', verifiedAmount: 0, totalRefunded: parseFloat(r?.refunded_amount) || 0 };
        }
        const verifiedEvents = events.filter((ev) => ev.pass_verified);
        if (verifiedEvents.length === 0) {
            return { events, mode: flag ? 'legacy' : 'none', verifiedAmount: 0, totalRefunded: parseFloat(r?.refunded_amount) || 0 };
        }
        if (verifiedEvents.length === events.length) {
            return { events, mode: 'all', verifiedAmount: parseFloat(r?.refunded_amount) || 0, totalRefunded: parseFloat(r?.refunded_amount) || 0 };
        }
        const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
        const verifiedAmount = round2(verifiedEvents.reduce((sum, ev) => sum + (ev.amount_delta > 0 ? ev.amount_delta : 0), 0));
        const eventsTotal = round2(events.reduce((sum, ev) => sum + (ev.amount_delta > 0 ? ev.amount_delta : 0), 0));
        const totalRefunded = round2(parseFloat(r?.refunded_amount) || eventsTotal);
        return { events, mode: 'partial', verifiedAmount, totalRefunded };
    }

    function renderReceiptInspectorContent(r, readOnly = Boolean(savedBusinessReceiptPage)) {
        inspectorDisplayedReceipt = r;
        inspectorRenderKey = JSON.stringify([readOnly, bizLang(), r]);
        if (!r || !inspectorEls.drawer) return;
        const currentLang = bizLang();
        const isRu = currentLang === 'ru';
        const locale = isRu ? 'ru-RU' : 'en-US';
        const t = bizT();

        const num = r.receipt_number ? `#${String(r.receipt_number).replace(/^#/, '')}` : `#${String(r.id || '').slice(0, 8)}`;
        const currency = r.currency || currentShop?.currency || 'EUR';
        const grossVal = parseFloat(r.gross_total) || 0;
        const netVal = parseFloat(r.net_total);
        const vatVal = parseFloat(r.vat_amount);
        const refundedVal = parseFloat(r.refunded_amount) || 0;
        const lc = String(r.lifecycle_status || 'active').toLowerCase();
        const closed = lc === 'voided' || lc === 'refunded';
        const isPartial = lc === 'partially_refunded';
        const isClaimed = Boolean(r.customer_user_id || r.claimed_at || r.status === 'claimed' || r.status === 'verified');
        const isWalkInPending = !isClaimed && !r.customer_email && !r.customer_phone && !closed;

        if (inspectorEls.num) inspectorEls.num.textContent = num;
        if (inspectorEls.copyBtn) inspectorEls.copyBtn.dataset.copyNum = num;

        // Status pill
        let statusTone = 'is-verified';
        let statusLabel = t.status_verified || (isRu ? 'Привязан' : 'Linked');
        if (lc === 'voided') {
            statusTone = 'is-voided';
            statusLabel = t.lifecycle_status_voided || (isRu ? 'Аннулирован' : 'Voided');
        } else if (lc === 'refunded') {
            statusTone = 'is-refunded';
            statusLabel = t.lifecycle_status_refunded || (isRu ? 'Возврат' : 'Refunded');
        } else if (isPartial) {
            statusTone = 'is-partial';
            statusLabel = t.lifecycle_status_partially_refunded || (isRu ? 'Част. возврат' : 'Partial refund');
        } else if (!isClaimed) {
            statusTone = 'is-pending';
            statusLabel = t.status_pending || (isRu ? 'Ожидает' : 'Pending');
        }
        if (inspectorEls.badge) {
            inspectorEls.badge.innerHTML = `<span class="biz-inspector-status-pill ${statusTone}">${escapeHtml(statusLabel)}</span>`;
        }

        const buyerLine = savedBusinessReceiptPage ? '—' : (
            [r.customer_email, r.customer_phone].filter(Boolean).join(', ') || (r.delivery_channel === 'buyer_pass' ? 'Valuon Pass' : window.t('ui_walk_in_customer'))
        );
        if (inspectorEls.buyer) inspectorEls.buyer.textContent = buyerLine;

        // Hero + Meta grid
        const fmtCur = (v) => window.formatCurrency(v, currency, currentLang);
        const netRevenueVal = Math.max(0, grossVal - refundedVal);
        const amountDisplay = closed
            ? `<span class="biz-inspector-amount is-struck">${escapeHtml(fmtCur(grossVal))}</span>`
            : isPartial
                ? `<span class="biz-inspector-amount">${escapeHtml(fmtCur(netRevenueVal))}</span><span class="ledger-amount-delta">−${escapeHtml(fmtCur(refundedVal))}</span>`
                : `<span class="biz-inspector-amount">${escapeHtml(fmtCur(grossVal))}</span>`;

        const taxParts = [];
        if (Number.isFinite(netVal) && netVal > 0) taxParts.push(`${window.t('csv_col_net')} ${fmtCur(netVal)}`);
        if (Number.isFinite(vatVal) && vatVal > 0) taxParts.push(`${window.t('csv_col_vat')} ${fmtCur(vatVal)}`);

        const payMap = {
            card: t.pay_card || (isRu ? 'Карта' : 'Card'),
            cash: t.pay_cash || (isRu ? 'Наличные' : 'Cash'),
            online: t.pay_online || (isRu ? 'Онлайн' : 'Online'),
            bank_transfer: t.pay_transfer || (isRu ? 'Перевод' : 'Bank transfer'),
            other: t.pay_other || (isRu ? 'Другое' : 'Other'),
        };
        const payLabel = payMap[r.payment_method] || r.payment_method || '—';
        const registerLabel = r.pos_serial || (window.t('ui_not_specified'));
        const sigLabel = r.fiscal_hash
            ? `Ed25519 ${String(r.fiscal_hash).slice(0, 8)}…`
            : (window.t('ui_unsigned'));

        const purchaseDt = r.purchase_date || r.created_at;
        const purchaseStr = purchaseDt
            ? new Date(purchaseDt).toLocaleString(locale, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
            : '—';

        const bizPassSummary = summarizeBizRefundPass(r);
        const passVerifiedLabel = t.refund_pass_verified_badge || (isRu ? 'Подтверждено покупателем (Valuon Pass)' : 'Buyer verified (Valuon Pass)');
        const passLegacyLabel = t.refund_pass_verified_legacy || (isRu ? 'Valuon Pass использовался для этого чека (операция не указана)' : 'Valuon Pass used for this receipt (operation not specified)');

        // Lifecycle banner
        let lifecycleHtml = '';
        if (lc !== 'active' && (r.status_reason || r.status_changed_at || refundedVal > 0)) {
            const changedStr = r.status_changed_at ? new Date(r.status_changed_at).toLocaleDateString(locale) : '';
            const refPart = (lc === 'refunded' || isPartial) && refundedVal > 0 ? ` (−${escapeHtml(fmtCur(refundedVal))})` : '';
            let passVerifiedBadgeHtml = '';
            if (bizPassSummary.mode === 'all') {
                passVerifiedBadgeHtml = `<span class="biz-pass-verified-badge"><i class="fa-solid fa-shield-halved" aria-hidden="true"></i> ${escapeHtml(passVerifiedLabel)}</span>`;
            } else if (bizPassSummary.mode === 'partial') {
                const partialTpl = t.refund_pass_verified_partial || (isRu ? 'С Valuon Pass подтверждено {verified} из {total}' : 'Valuon Pass verified: {verified} of {total}');
                const partialText = partialTpl
                    .replace('{verified}', fmtCur(bizPassSummary.verifiedAmount))
                    .replace('{total}', fmtCur(bizPassSummary.totalRefunded));
                passVerifiedBadgeHtml = `<span class="biz-pass-verified-badge is-partial"><i class="fa-solid fa-shield-halved" aria-hidden="true"></i> ${escapeHtml(partialText)}</span>`;
            } else if (bizPassSummary.mode === 'legacy') {
                passVerifiedBadgeHtml = `<span class="biz-pass-verified-badge is-legacy"><i class="fa-solid fa-shield-halved" aria-hidden="true"></i> ${escapeHtml(passLegacyLabel)}</span>`;
            }
            lifecycleHtml = `
                <div class="receipt-lifecycle-meta is-${escapeHtml(lc)}">
                    <span><strong>${escapeHtml(statusLabel)}</strong>${changedStr ? ` — ${escapeHtml(changedStr)}` : ''}${refPart}</span>
                    ${r.status_reason ? `<span>${escapeHtml(t.lifecycle_reason_prefix || (isRu ? 'Причина:' : 'Reason:'))} ${escapeHtml(r.status_reason)}</span>` : ''}
                    ${passVerifiedBadgeHtml}
                </div>`;
        }

        // Line items
        const items = Array.isArray(r.receipt_items) ? [...r.receipt_items].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)) : [];
        const itemsHtml = items.length ? `
            <div>
                <div class="biz-inspector-section-title">${escapeHtml(t.ledger_items_title || (isRu ? 'Позиции' : 'Items'))} (${items.length})</div>
                <div class="biz-inspector-items">
                    ${items.map((it) => {
                        const qty = Math.max(1, parseInt(it.qty, 10) || 1);
                        const refQty = Math.max(0, parseInt(it.refunded_qty, 10) || 0);
                        const isItemVoided = lc === 'voided';
                        const fullRef = !isItemVoided && (lc === 'refunded' || refQty >= qty);
                        const partRef = !isItemVoided && !fullRef && refQty > 0;
                        const lineGross = parseFloat(it.gross_total);
                        const wDays = Math.trunc(Number(it.warranty_days) || 0);
                        const wMonths = Math.trunc(Number(it.warranty_months) || 0);
                        const wText = wDays > 0
                            ? `${wDays} ${window.t('unit_d')} ${window.t('ui_warranty')}`
                            : wMonths > 0
                                ? `${wMonths} ${window.t('unit_m')} ${window.t('ui_warranty')}`
                                : (window.t('ledger_no_warranty'));
                        const sn = it.serial_number && String(it.serial_number).trim();
                        const snChip = sn
                            ? `<button type="button" class="biz-inspector-serial-chip" data-copy-serial="${escapeHtml(sn)}" title="${escapeHtml(window.t('ui_copy_s_n'))}">S/N: ${escapeHtml(sn)}</button>`
                            : '';
                        const svcTag = it.item_kind === 'service'
                            ? `<span class="service-kind-badge">${escapeHtml(t.kind_service || (isRu ? 'Услуга' : 'Service'))}</span>`
                            : '';
                        let refPill = '';
                        if (isItemVoided) {
                            refPill = `<span class="item-refund-pill">${escapeHtml(t.lifecycle_voided || (isRu ? 'Аннулирован' : 'Voided'))}</span>`;
                        } else if (fullRef) {
                            refPill = `<span class="item-refund-pill">${escapeHtml(t.lifecycle_item_returned_badge || (isRu ? 'Возвращено' : 'Returned'))}</span>`;
                        } else if (partRef) {
                            const shortTpl = t.lifecycle_item_returned_short || (isRu ? '−{n} возвр.' : '−{n} ret.');
                            refPill = `<span class="item-refund-pill partial">${escapeHtml(shortTpl.replace('{n}', String(refQty)))}</span>`;
                        }
                        const rowCls = (fullRef || isItemVoided)
                            ? ' is-refunded'
                            : (partRef ? ' is-partial-refund' : '');
                        return `
                            <div class="biz-inspector-item${rowCls}">
                                <div style="min-width:0;flex:1;">
                                    <div class="biz-inspector-item-name">
                                        <span class="biz-inspector-item-title">${escapeHtml(it.item_name || '')} × ${qty}</span>
                                        ${svcTag}
                                        ${refPill}
                                    </div>
                                    <div class="biz-inspector-item-sub">
                                        <span>${escapeHtml(wText)}</span>
                                        ${snChip}
                                    </div>
                                </div>
                                <div class="biz-inspector-item-price">${Number.isFinite(lineGross) ? escapeHtml(fmtCur(lineGross)) : '—'}</div>
                            </div>`;
                    }).join('')}
                </div>
            </div>` : '';

        // Stripe Event Timeline (newest first)
        const events = [];
        if (lc !== 'active') {
            if (bizPassSummary.events.length > 0) {
                const newestFirst = [...bizPassSummary.events].reverse();
                newestFirst.forEach((ev, idx) => {
                    const evTime = ev.created_at
                        ? new Date(ev.created_at).toLocaleString(locale, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
                        : '';
                    const evLabel = ev.event_type === 'voided'
                        ? (t.lifecycle_voided || (isRu ? 'Аннулирован' : 'Voided'))
                        : (ev.event_type === 'partially_refunded'
                            ? (t.lifecycle_partially_refunded || (isRu ? 'Частичный возврат' : 'Partial Refund'))
                            : (t.lifecycle_refunded || (isRu ? 'Возврат' : 'Refunded')));
                    const evExtra = ev.amount_delta > 0 ? ` (−${fmtCur(ev.amount_delta)})` : '';
                    const actorTag = ev.actor_name
                        ? (ev.actor_role ? `${ev.actor_name} (${t[`team_role_${ev.actor_role}`] || ev.actor_role})` : ev.actor_name)
                        : '';
                    const isLegacyNode = idx === 0 && bizPassSummary.mode === 'legacy';
                    events.push({
                        dot: ev.event_type === 'voided' || ev.event_type === 'refunded' ? 'is-error' : 'is-warning',
                        title: `${evLabel}${evExtra}`,
                        meta: [evTime, actorTag, ev.reason].filter(Boolean).join(' — ') || '—',
                        badge: ev.pass_verified ? passVerifiedLabel : (isLegacyNode ? passLegacyLabel : ''),
                        badgeTone: (!ev.pass_verified && isLegacyNode) ? 'is-legacy' : '',
                    });
                });
            } else {
                const evTime = r.status_changed_at
                    ? new Date(r.status_changed_at).toLocaleString(locale, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
                    : '';
                const evExtra = refundedVal > 0 ? ` (−${fmtCur(refundedVal)})` : '';
                events.push({
                    dot: lc === 'voided' || lc === 'refunded' ? 'is-error' : 'is-warning',
                    title: `${statusLabel}${evExtra}`,
                    meta: [evTime, r.status_reason].filter(Boolean).join(' — ') || '—',
                    badge: r.refund_pass_verified ? passVerifiedLabel : '',
                });
            }
        }
        if (isClaimed) {
            const claimedStr = r.claimed_at
                ? new Date(r.claimed_at).toLocaleString(locale, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
                : purchaseStr;
            events.push({
                dot: 'is-success',
                title: window.t('ui_linked_to_buyer_valuon_wallet'),
                meta: [claimedStr, r.customer_email || r.customer_phone].filter(Boolean).join(' — '),
            });
        } else if (!closed) {
            events.push({
                dot: 'is-warning',
                title: window.t('ui_awaiting_buyer_qr_email_claim'),
                meta: r.customer_email || r.customer_phone || (window.t('ui_via_qr')),
            });
        }
        if (r.fiscal_hash) {
            events.push({
                dot: 'is-success',
                title: window.t('ui_signed_with_ed25519_registry_key'),
                meta: `${purchaseStr} (${String(r.fiscal_hash).slice(0, 14)}…)`,
            });
        }
        const issuerTag = r.issued_by_name
            ? (r.issued_by_role ? `${r.issued_by_name} (${t[`team_role_${r.issued_by_role}`] || r.issued_by_role})` : r.issued_by_name)
            : '';
        events.push({
            dot: '',
            title: window.t('ui_receipt_issued'),
            meta: [purchaseStr, issuerTag, r.location_name || '', r.pos_serial ? `POS ${r.pos_serial}` : ''].filter(Boolean).join(' · '),
        });

        const timelineHtml = `
            <div>
                <div class="biz-inspector-section-title">${escapeHtml(window.t('ui_event_timeline'))}</div>
                <div class="biz-inspector-timeline">
                    ${events.map((ev) => `
                        <div class="biz-tl-node">
                            <span class="biz-tl-dot ${ev.dot}"></span>
                            <div class="biz-tl-title">${escapeHtml(ev.title)}</div>
                            <div class="biz-tl-meta">${escapeHtml(ev.meta)}</div>
                            ${ev.badge ? `<div class="biz-tl-badge"><span class="biz-pass-verified-badge${ev.badgeTone ? ` ${ev.badgeTone}` : ''}"><i class="fa-solid fa-shield-halved" aria-hidden="true"></i> ${escapeHtml(ev.badge)}</span></div>` : ''}
                        </div>
                    `).join('')}
                </div>
            </div>`;

        if (inspectorEls.body) {
            inspectorEls.body.innerHTML = `
                <div class="biz-inspector-hero">
                    <div class="biz-inspector-amount-row">
                        <div style="display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;">${amountDisplay}</div>
                        ${taxParts.length ? `<span class="biz-inspector-tax-note">${escapeHtml(taxParts.join(', '))}</span>` : ''}
                    </div>
                    <div class="biz-inspector-meta-grid">
                        <div class="biz-inspector-meta-item">
                            <div class="biz-inspector-meta-label">${escapeHtml(t.ledger_details_payment || (isRu ? 'Оплата' : 'Payment'))}</div>
                            <div class="biz-inspector-meta-val">${escapeHtml(payLabel)}</div>
                        </div>
                        <div class="biz-inspector-meta-item">
                            <div class="biz-inspector-meta-label">${escapeHtml(t.ledger_details_register || (isRu ? 'Касса' : 'Register S/N'))}</div>
                            <div class="biz-inspector-meta-val is-mono">${escapeHtml(registerLabel)}</div>
                        </div>
                        <div class="biz-inspector-meta-item">
                            <div class="biz-inspector-meta-label">${escapeHtml(t.ledger_details_date || (isRu ? 'Дата' : 'Date'))}</div>
                            <div class="biz-inspector-meta-val is-mono">${escapeHtml(purchaseStr)}</div>
                        </div>
                        ${r.location_name ? `<div class="biz-inspector-meta-item">
                            <div class="biz-inspector-meta-label">${escapeHtml(t.ledger_details_location || (isRu ? 'Точка' : 'Location'))}</div>
                            <div class="biz-inspector-meta-val">${escapeHtml(r.location_name)}${r.location_receipt_code ? ` <span class="is-mono">(${escapeHtml(r.location_receipt_code)})</span>` : ''}</div>
                        </div>` : ''}
                        ${r.issued_by_name ? `<div class="biz-inspector-meta-item">
                            <div class="biz-inspector-meta-label">${escapeHtml(t.ledger_details_issued_by || (isRu ? 'Выписал' : 'Issued by'))}</div>
                            <div class="biz-inspector-meta-val">${escapeHtml(r.issued_by_name)}${r.issued_by_role ? ` · ${escapeHtml(t[`team_role_${r.issued_by_role}`] || r.issued_by_role)}` : ''}</div>
                        </div>` : ''}
                        ${savedBusinessReceiptPage ? '' : `<div class="biz-inspector-meta-item">
                            <div class="biz-inspector-meta-label">${escapeHtml(window.t('ui_signature'))}</div>
                            <div class="biz-inspector-meta-val is-mono${r.fiscal_hash ? ' is-verified' : ''}">${escapeHtml(sigLabel)}</div>
                        </div>`}
                    </div>
                </div>
                ${lifecycleHtml}
                ${itemsHtml}
                ${timelineHtml}
            `;
        }

        // Footer actions
        if (inspectorEls.foot) {
            const refundBtn = !readOnly && !closed ? `
                <button type="button" class="btn btn-outline" id="inspector-refund-btn">
                    <i class="fa-solid fa-rotate-left" aria-hidden="true"></i>
                    <span>${escapeHtml(t.lifecycle_manage_btn || (isRu ? 'Возврат' : 'Refund'))}</span>
                </button>` : '';
            const shareBtn = !readOnly && r.fiscal_hash ? `
                <button type="button" class="btn btn-outline biz-ins-btn-icon" id="inspector-share-btn" title="${escapeHtml(isWalkInPending ? (t.walkin_show_qr_title || 'QR') : (t.share_receipt_title || 'Share'))}" aria-label="Share">
                    <i class="fa-solid ${isWalkInPending ? 'fa-qrcode' : 'fa-share-nodes'}" aria-hidden="true"></i>
                </button>` : '';
            const dlBtn = readOnly ? '' : `
                <button type="button" class="btn btn-primary" id="inspector-download-btn">
                    <i class="fa-solid fa-download" aria-hidden="true"></i>
                    <span>${escapeHtml(t.download_btn || (isRu ? 'Скачать PDF' : 'Download PDF'))}</span>
                </button>`;

            inspectorEls.foot.innerHTML = `${refundBtn}${shareBtn}${dlBtn}`;

            const inspectorRefundBtn = inspectorEls.foot.querySelector('#inspector-refund-btn');
            bindPanelPreload(inspectorRefundBtn, refundsPanel);
            inspectorRefundBtn?.addEventListener('click', () => {
                openLifecycleModal(r);
            });
            inspectorEls.foot.querySelector('#inspector-share-btn')?.addEventListener('click', () => {
                openShareReceiptQrModal(r);
            });
            inspectorEls.foot.querySelector('#inspector-download-btn')?.addEventListener('click', async (ev) => {
                if (currentShop) await handleDownloadBizPdf(ev.currentTarget, r, currentShop);
            });
        }

        syncInspectorRowHighlight();
        syncInspectorNavButtons();
    }

    function openReceiptInspector(receipt) {
        if (!receipt || !inspectorEls.drawer) return;
        const isSwitchingReceipt = String(activeInspectorReceiptId) !== String(receipt.id);
        activeInspectorReceiptId = String(receipt.id);
        renderReceiptInspectorContent(receipt);
        if (isSwitchingReceipt && inspectorEls.body) {
            inspectorEls.body.scrollTop = 0;
        }
        inspectorEls.drawer.classList.add('is-open');
        inspectorEls.drawer.setAttribute('aria-hidden', 'false');
        inspectorEls.backdrop?.classList.add('is-open');
        inspectorEls.backdrop?.setAttribute('aria-hidden', 'false');
        document.documentElement.classList.add('modal-open');
    }

    function closeReceiptInspector() {
        if (activeInspectorReceiptId === null) return;
        activeInspectorReceiptId = null;
        inspectorDisplayedReceipt = null;
        inspectorRenderKey = null;
        inspectorEls.drawer?.classList.remove('is-open');
        inspectorEls.drawer?.setAttribute('aria-hidden', 'true');
        inspectorEls.backdrop?.classList.remove('is-open');
        inspectorEls.backdrop?.setAttribute('aria-hidden', 'true');
        syncBodyModalLock();
        syncInspectorRowHighlight();
    }

    if (inspectorEls.drawer) {
        attachModalA11y(inspectorEls.drawer, {
            mode: 'is-open',
            backdrop: inspectorEls.backdrop,
            onClose: closeReceiptInspector,
            swipeToDismiss: false,
        });
    }

    function syncInspectorAfterRender() {
        if (activeInspectorReceiptId === null) return;
        const fresh = currentReceiptsList.find((r) => String(r.id) === String(activeInspectorReceiptId));
        const receipt = fresh || inspectorDisplayedReceipt;
        const readOnly = Boolean(savedBusinessReceiptPage || !fresh);
        if (receipt && inspectorRenderKey !== JSON.stringify([readOnly, bizLang(), receipt])) {
            const scrollTop = inspectorEls.body?.scrollTop || 0;
            renderReceiptInspectorContent(receipt, readOnly);
            if (inspectorEls.body) inspectorEls.body.scrollTop = scrollTop;
        } else {
            syncInspectorRowHighlight();
            syncInspectorNavButtons();
        }
    }

    async function refreshReceiptOutsideCurrentList(client, shopId, signal) {
        const receiptId = activeInspectorReceiptId;
        if (!receiptId || currentReceiptsList.some(r => String(r.id) === receiptId)) return;
        try {
            const { data, error } = await client
                .from('business_receipts')
                .select(RECEIPTS_SELECT_FULL)
                .eq('shop_id', shopId)
                .eq('id', receiptId)
                .maybeSingle()
                .abortSignal(signal);
            if (signal.aborted || currentShop?.id !== shopId || activeInspectorReceiptId !== receiptId) return;
            if (error) throw error;
            if (data) {
                await hydrateShopReceiptInternalReasons(client, shopId, [data], signal);
                if (signal.aborted || currentShop?.id !== shopId || activeInspectorReceiptId !== receiptId) return;
                const scrollTop = inspectorEls.body?.scrollTop || 0;
                renderReceiptInspectorContent(data, false);
                if (inspectorEls.body) inspectorEls.body.scrollTop = scrollTop;
            } else {
                closeReceiptInspector();
            }
        } catch (error) {
            if (!signal.aborted) logError('biz:refreshOpenReceipt', error);
        }
    }

    function stepInspectorReceipt(delta) {
        if (activeInspectorReceiptId === null) return;
        const idx = currentReceiptsList.findIndex((r) => String(r.id) === String(activeInspectorReceiptId));
        if (idx === -1) return;
        const next = currentReceiptsList[idx + delta];
        if (!next) return;
        animateInspectorDrum(inspectorEls.body, delta, () => {
            openReceiptInspector(next);
        });
        const row = document.querySelector(`#business-receipts-grid .receipt-ledger-item[data-receipt-id="${CSS.escape(String(next.id))}"]`);
        row?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    inspectorEls.closeBtn?.addEventListener('click', closeReceiptInspector);
    inspectorEls.backdrop?.addEventListener('click', closeReceiptInspector);
    attachSheetSwipeToDismiss(inspectorEls.drawer, inspectorEls.backdrop, closeReceiptInspector, { bodyEl: inspectorEls.body });
    inspectorEls.prevBtn?.addEventListener('click', () => stepInspectorReceipt(-1));
    inspectorEls.nextBtn?.addEventListener('click', () => stepInspectorReceipt(1));

    let inspectorCopyTimer = null;
    inspectorEls.copyBtn?.addEventListener('click', async () => {
        const num = inspectorEls.copyBtn.dataset.copyNum || '';
        if (!num) return;
        try {
            await copyTextToClipboard(num);
            inspectorEls.copyBtn.classList.add('is-copied');
            inspectorEls.copyBtn.innerHTML = '<i class="fa-solid fa-check" aria-hidden="true"></i>';
            const currentLang = bizLang();
            const t = bizT();
            const tpl = t.ledger_copied_toast || (currentLang !== 'ru' ? 'Receipt {num} copied' : 'Номер чека {num} скопирован');
            window.showToast(tpl.replace('{num}', num), 'success');
            clearTimeout(inspectorCopyTimer);
            inspectorCopyTimer = setTimeout(() => {
                if (!inspectorEls.copyBtn) return;
                inspectorEls.copyBtn.classList.remove('is-copied');
                inspectorEls.copyBtn.innerHTML = '<i class="fa-regular fa-copy" aria-hidden="true"></i>';
            }, 1500);
        } catch (err) {
            logError('biz:inspectorCopyNum', err);
        }
    });

    window.addEventListener('lang-changed', () => {
        if (activeInspectorReceiptId !== null) {
            syncInspectorAfterRender();
        }
    });

    inspectorEls.body?.addEventListener('click', async (e) => {
        const snBtn = e.target.closest('.biz-inspector-serial-chip[data-copy-serial]');
        if (!snBtn) return;
        const serial = snBtn.dataset.copySerial || '';
        if (!serial) return;
        try {
            await copyTextToClipboard(serial);
            const prev = snBtn.textContent;
            snBtn.textContent = window.t('copied') || 'Copied';
            snBtn.style.color = 'var(--success)';
            setTimeout(() => {
                snBtn.textContent = prev;
                snBtn.style.color = '';
            }, 1400);
        } catch (_) { /* ignore */ }
    });

    document.addEventListener('keydown', (e) => {
        if (activeInspectorReceiptId === null) return;
        // Let modals opened on top of the drawer (Refund, Share QR) handle Escape first
        const topModalOpen = Array.from(document.querySelectorAll('.modal-overlay')).some((el) => {
            if (el.classList.contains('is-hidden') || el.hasAttribute('hidden')) return false;
            const st = window.getComputedStyle(el);
            return st.display !== 'none' && st.visibility !== 'hidden' && parseFloat(st.opacity || '1') > 0;
        });
        if (topModalOpen) return;

        if (e.key === 'Escape') {
            e.preventDefault();
            closeReceiptInspector();
            return;
        }
        const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
        if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
        if (e.key === 'ArrowUp') {
            e.preventDefault();
            stepInspectorReceipt(-1);
        } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            stepInspectorReceipt(1);
        }
    });

    function toggleLedgerRow(summaryEl) {
        const itemEl = summaryEl?.closest('.receipt-ledger-item');
        if (!itemEl) return;
        const receiptId = itemEl.dataset.receiptId;
        if (inspectorEls.drawer && receiptId) {
            if (String(activeInspectorReceiptId) === String(receiptId)) {
                closeReceiptInspector();
                return;
            }
            const receipt = currentReceiptsList.find((r) => String(r.id) === String(receiptId));
            if (receipt) {
                openReceiptInspector(receipt);
                return;
            }
        }
        // Fallback if inspector DOM is unavailable
        const willExpand = !itemEl.classList.contains('is-expanded');
        itemEl.classList.toggle('is-expanded', willExpand);
        const toggleTrigger = itemEl.querySelector('.ledger-col-receipt');
        if (toggleTrigger) toggleTrigger.setAttribute('aria-expanded', willExpand ? 'true' : 'false');
        const drawerEl = itemEl.querySelector('.ledger-drawer');
        if (drawerEl) {
            drawerEl.setAttribute('aria-hidden', willExpand ? 'false' : 'true');
            drawerEl.inert = !willExpand;
        }
        if (receiptId) {
            if (willExpand) expandedReceiptIds.add(String(receiptId));
            else expandedReceiptIds.delete(String(receiptId));
        }
    }

    if (list.grid) {
        bindPanelPreload(list.grid, refundsPanel, '.btn-manage-lifecycle');
        list.grid.addEventListener('click', async (e) => {
            const copyBtn = e.target.closest('.btn-copy-receipt-num');
            if (copyBtn) {
                e.stopPropagation();
                const num = copyBtn.dataset.receiptNum || '';
                if (!num) return;
                const currentLang = (window.getValuonLang ? window.getValuonLang() : (window.businessCurrentLang || 'en'));
                const t = window.businessTranslations?.[currentLang] || window.businessTranslations?.en || {};
                try {
                    await copyTextToClipboard(num);
                    morphCopyButton(copyBtn, 1800);
                    const textEl = copyBtn.querySelector('span');
                    const prevText = textEl?.textContent || '';
                    if (textEl) textEl.textContent = t.ledger_action_copied || (currentLang !== 'ru' ? 'Copied' : 'Скопировано');
                    const toastTpl = t.ledger_copied_toast || (currentLang !== 'ru' ? 'Receipt {num} copied' : 'Номер чека {num} скопирован');
                    window.showToast(toastTpl.replace('{num}', num), 'success');
                    setTimeout(() => {
                        if (textEl) textEl.textContent = prevText || t.ledger_action_copy || 'Копировать №';
                    }, 1800);
                } catch (err) {
                    logError('biz:copyReceiptNum', err);
                }
                return;
            }

            const manageBtn = e.target.closest('.btn-manage-lifecycle');
            if (manageBtn) {
                const receiptId = manageBtn.dataset.id;
                const receipt = currentReceiptsList.find(r => String(r.id) === String(receiptId));
                if (receipt) openLifecycleModal(receipt);
                return;
            }

            const shareBtn = e.target.closest('.btn-share-receipt');
            if (shareBtn) {
                e.stopPropagation();
                const receiptId = shareBtn.dataset.id;
                const receipt = currentReceiptsList.find(r => String(r.id) === String(receiptId));
                if (receipt) {
                    openShareReceiptQrModal(receipt);
                }
                return;
            }

            const dlBtn = e.target.closest('.btn-download-receipt');
            if (dlBtn) {
                e.stopPropagation();
                const receiptId = dlBtn.dataset.id;
                const receipt = currentReceiptsList.find(r => String(r.id) === String(receiptId));
                if (receipt && currentShop) {
                    await handleDownloadBizPdf(dlBtn, receipt, currentShop);
                } else {
                    window.showToast(window.t('ui_receipt_data_not_found'), 'error');
                }
                return;
            }

            const summaryEl = e.target.closest('.receipt-ledger-summary');
            if (summaryEl) {
                toggleLedgerRow(summaryEl);
            }
        });

        list.grid.addEventListener('keydown', (e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            if (e.target.closest('button, a, input')) return;
            const summaryEl = e.target.closest('.receipt-ledger-summary');
            if (summaryEl) {
                e.preventDefault();
                toggleLedgerRow(summaryEl);
            }
        });
    }

    function getBrowserTimeZone() {
        try {
            return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
        } catch (_) {
            return 'UTC';
        }
    }

    async function fetchShopAnalytics(sbClient, shopId, period, offset = 0) {
        const generation = serverAnalyticsByPeriod;
        if (!sbClient || !shopId) return null;
        try {
            const { data, error } = await sbClient.rpc('get_shop_analytics_at', {
                p_offset: offset,
                p_shop_id: shopId,
                p_period: period || 'week',
                p_tz: getBrowserTimeZone(),
                p_location_id: activeLocationId || null,
            });
            if (error || !data?.buckets || !data?.prev_buckets || !data?.insights) return null;
            if (generation !== serverAnalyticsByPeriod) return null;
            if (offset === 0) serverAnalyticsByPeriod[period || 'week'] = data;
            else historicalAnalytics.set(analyticsCacheKey(shopId, period, offset), data);
            return data;
        } catch (err) {
            logError('biz:getShopAnalytics', err);
            return null;
        }
    }

    function buildFilterDateBounds(dateFrom, dateTo) {
        let fromIso = null;
        let toIso = null;
        if (dateFrom && /^\d{4}-\d{2}-\d{2}$/.test(dateFrom)) {
            const [y, m, d] = dateFrom.split('-').map(Number);
            fromIso = new Date(y, m - 1, d, 0, 0, 0, 0).toISOString();
        }
        if (dateTo && /^\d{4}-\d{2}-\d{2}$/.test(dateTo)) {
            const [y, m, d] = dateTo.split('-').map(Number);
            toIso = new Date(y, m - 1, d, 23, 59, 59, 999).toISOString();
        }
        return { fromIso, toIso };
    }

    function applyServerReceiptFilters(query, {
        filter = 'all',
        search = '',
        dateFrom = '',
        dateTo = '',
        paymentMethod = '',
        posTerminalId = '',
        hasPhoneCol = true,
        hasLifecycleCol = true,
        matchedItemReceiptIds = []
    } = {}) {
        let q = query;
        if (hasLifecycleCol) {
            if (filter === 'active') {
                q = q.or('lifecycle_status.eq.active,lifecycle_status.is.null');
            } else if (filter === 'closed') {
                q = q.in('lifecycle_status', ['partially_refunded', 'refunded', 'voided']);
            }
        }
        const { fromIso, toIso } = buildFilterDateBounds(dateFrom, dateTo);
        if (fromIso) q = q.gte('purchase_date', fromIso);
        if (toIso) q = q.lte('purchase_date', toIso);
        if (paymentMethod) {
            if (paymentMethod === 'bank_transfer') {
                q = q.in('payment_method', ['bank_transfer', 'transfer']);
            } else {
                q = q.eq('payment_method', paymentMethod);
            }
        }
        if (posTerminalId) {
            q = q.eq('pos_terminal_id', posTerminalId);
        }
        const trimmed = String(search || '').trim();
        if (trimmed) {
            const escaped = escapeIlikePattern(trimmed);
            const quotedPattern = quotePostgrestLiteral(`*${escaped}*`);
            const clauses = [
                `customer_email.ilike.${quotedPattern}`,
                `pos_serial.ilike.${quotedPattern}`,
            ];
            if (hasPhoneCol) {
                clauses.push(`customer_phone.ilike.${quotedPattern}`);
                const phoneDigits = trimmed.replace(/\D/g, '');
                if (phoneDigits.length >= 3 && phoneDigits !== trimmed) {
                    clauses.push(`customer_phone.ilike.${quotePostgrestLiteral(`*${phoneDigits}*`)}`);
                }
            }
            const rcpDigits = trimmed.replace(/^#?(?:rcp-?)?/i, '').trim();
            if (/^\d+$/.test(rcpDigits)) {
                clauses.push(`receipt_number.eq.${rcpDigits}`);
            }
            if (Array.isArray(matchedItemReceiptIds) && matchedItemReceiptIds.length > 0) {
                const safeIds = matchedItemReceiptIds
                    .map((id) => String(id).trim())
                    .filter((id) => /^[0-9a-f-]+$/i.test(id));
                if (safeIds.length > 0) {
                    clauses.push(`id.in.(${safeIds.join(',')})`);
                }
            }
            q = q.or(clauses.join(','));
        }
        return q;
    }

    async function fetchReceiptsPage(sbClient, shopId, {
        signal,
        offset = 0,
        limit = RECEIPTS_PAGE_SIZE,
        filter = receiptFilter,
        search = receiptSearchQuery,
        dateFrom = receiptDateFrom,
        dateTo = receiptDateTo,
        paymentMethod = receiptPaymentFilter,
        posTerminalId = receiptPosFilter,
        locationId = activeLocationId,
        issuedBy = receiptIssuedByFilter
    } = {}) {
        const trimmedSearch = String(search || '').trim();
        const { fromIso, toIso } = buildFilterDateBounds(dateFrom, dateTo);

        // Primary path: single server-side RPC using pg_trgm across receipt_items + all filters (no 1000-row cap)
        try {
            const rpcRes = await sbClient.rpc('search_shop_receipt_ids', {
                p_shop_id: shopId,
                p_status_filter: filter || 'all',
                p_search: trimmedSearch || null,
                p_date_from: fromIso,
                p_date_to: toIso,
                p_payment_method: paymentMethod || null,
                p_pos_terminal_id: posTerminalId || null,
                p_location_id: locationId || null,
                p_issued_by: issuedBy || null,
                p_limit: limit,
                p_offset: offset,
            }).abortSignal(signal);
            if (signal?.aborted) throw signal.reason;
            if (!rpcRes.error && Array.isArray(rpcRes.data)) {
                if (rpcRes.data.length === 0) {
                    return { rows: [], total: 0 };
                }
                const pageIds = rpcRes.data.map((r) => r.receipt_id).filter(Boolean);
                const total = Number(rpcRes.data[0]?.total_count ?? pageIds.length);
                const runDetails = (selectCols) => sbClient
                    .from('business_receipts')
                    .select(selectCols)
                    .in('id', pageIds)
                    .order('sort_order', { referencedTable: 'receipt_items', ascending: true }).abortSignal(signal);
                let detRes = await runDetails(RECEIPTS_SELECT_FULL);
                if (detRes.error && detRes.error.code === '42703') {
                    detRes = await runDetails(RECEIPTS_SELECT_NOPHONE);
                }
                if (detRes.error && detRes.error.code === '42703') {
                    detRes = await runDetails(RECEIPTS_SELECT_LEGACY);
                }
                if (detRes.error) throw detRes.error;
                const byId = new Map((detRes.data || []).map((row) => [row.id, row]));
                const orderedRows = pageIds.map((id) => byId.get(id)).filter(Boolean);
                await hydrateShopReceiptInternalReasons(sbClient, shopId, orderedRows, signal);
                return { rows: orderedRows, total };
            }
            if (rpcRes.error && rpcRes.error.code !== '42883' && rpcRes.error.code !== 'PGRST202') {
                logError('biz:searchShopReceiptIdsRpc', rpcRes.error);
            }
        } catch (rpcErr) {
            if (signal?.aborted) throw rpcErr;
            logError('biz:searchShopReceiptIdsCatch', rpcErr);
        }

        // Fallback path if RPC is unavailable
        let matchedItemReceiptIds = [];
        if (trimmedSearch) {
            try {
                const escaped = escapeIlikePattern(trimmedSearch);
                const { data: matchedItems } = await sbClient
                    .from('receipt_items')
                    .select('receipt_id, business_receipts!inner(shop_id, created_at)')
                    .eq('business_receipts.shop_id', shopId)
                    .ilike('item_name', `%${escaped}%`)
                    .order('created_at', { ascending: false })
                    .limit(1000).abortSignal(signal);
                if (Array.isArray(matchedItems) && matchedItems.length > 0) {
                    matchedItemReceiptIds = [...new Set(matchedItems.map((it) => it.receipt_id).filter(Boolean))];
                }
            } catch (itemSearchErr) {
                logError('biz:searchReceiptItems', itemSearchErr);
            }
        }

        const runQuery = (selectCols, hasPhoneCol, hasLifecycleCol) => {
            let q = sbClient.from('business_receipts')
                .select(selectCols, { count: 'exact' })
                .eq('shop_id', shopId)
                .order('created_at', { ascending: false })
                .order('id', { ascending: false })
                .order('sort_order', { referencedTable: 'receipt_items', ascending: true })
                .range(offset, offset + limit - 1);
            q = applyServerReceiptFilters(q, {
                filter,
                search,
                dateFrom,
                dateTo,
                paymentMethod,
                posTerminalId,
                hasPhoneCol,
                hasLifecycleCol,
                matchedItemReceiptIds
            });
            return q.abortSignal(signal);
        };

        let res = await runQuery(RECEIPTS_SELECT_FULL, true, true);
        if (res.error && res.error.code === '42703') {
            res = await runQuery(RECEIPTS_SELECT_NOPHONE, false, true);
        }
        if (res.error && res.error.code === '42703') {
            res = await runQuery(RECEIPTS_SELECT_LEGACY, false, false);
        }
        if (res.error) throw res.error;
        const fallbackRows = res.data || [];
        await hydrateShopReceiptInternalReasons(sbClient, shopId, fallbackRows, signal);
        return {
            rows: fallbackRows,
            total: typeof res.count === 'number' ? res.count : fallbackRows.length,
        };
    }

    function updateLoadMoreUI() {
        const wrap = document.getElementById('receipts-load-more-wrap');
        const meta = document.getElementById('receipts-load-more-meta');
        const btn = document.getElementById('receipts-load-more-btn');
        if (!wrap) return;

        const shown = currentReceiptsList.length;
        const total = Math.max(shown, receiptsTotalMatched);
        const hasMore = !savedBusinessReceiptPage && shown > 0 && shown < total;

        if (!hasMore) {
            wrap.classList.add('is-hidden');
            return;
        }

        const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
        const t = window.businessTranslations?.[lang] || window.businessTranslations?.en || {};
        const tpl = t.load_more_meta || (lang !== 'ru' ? 'Showing {shown} of {total}' : 'Показано {shown} из {total}');
        if (meta) {
            meta.textContent = tpl.replace('{shown}', String(shown)).replace('{total}', String(total));
        }
        if (btn) {
            btn.disabled = isLoadingMoreReceipts || !isRenderedReceiptsQueryCurrent();
            const span = btn.querySelector('span');
            if (span) {
                span.textContent = isLoadingMoreReceipts
                    ? (window.t('ui_loading'))
                    : (t.load_more_receipts || (lang !== 'ru' ? 'Load more' : 'Загрузить ещё'));
            }
        }
        wrap.classList.remove('is-hidden');
    }

    function getReceiptsCacheKey(shopId) {
        return [
            shopId || '',
            activeLocationId || '',
            receiptIssuedByFilter || '',
            receiptFilter || 'all',
            String(receiptSearchQuery || '').trim(),
            receiptDateFrom || '',
            receiptDateTo || '',
            receiptPaymentFilter || '',
            receiptPosFilter || ''
        ].join('|');
    }

    function getCachedReceiptsPage(shopId) {
        if (!shopId) return null;
        const key = getReceiptsCacheKey(shopId);
        const entry = receiptsPageCache.get(key);
        if (!entry) return null;
        if (Date.now() - entry.ts > RECEIPTS_CACHE_TTL_MS) {
            receiptsPageCache.delete(key);
            return null;
        }
        return entry;
    }

    function setCachedReceiptsPage(shopId, rows, total) {
        if (!shopId) return;
        const key = getReceiptsCacheKey(shopId);
        receiptsPageCache.set(key, { rows: rows.slice(), total, ts: Date.now() });
        if (receiptsPageCache.size > 16) {
            const firstKey = receiptsPageCache.keys().next().value;
            if (firstKey !== undefined) receiptsPageCache.delete(firstKey);
        }
    }

    function buildReceiptsSignature(rows, total) {
        return JSON.stringify([total, rows]);
    }

    function reconcileBusinessReceiptRows(grid, html) {
        const body = grid.querySelector('.receipt-ledger-body');
        const oldRows = new Map(Array.from(body.children, row => [row.dataset.receiptId, row]));
        const template = document.createElement('template');
        template.innerHTML = html;
        let nextPosition = body.firstElementChild;
        for (const candidate of [...template.content.children]) {
            const id = candidate.dataset.receiptId;
            const row = oldRows.get(id) || candidate;
            if (row !== candidate) {
                oldRows.delete(id);
                candidate.classList.remove('is-row-enter');
                if (row.innerHTML !== candidate.innerHTML) row.replaceChildren(...candidate.childNodes);
                if (row.className !== candidate.className) row.className = candidate.className;
                row.dataset.receiptStatus = candidate.dataset.receiptStatus;
                row.dataset.lifecycleStatus = candidate.dataset.lifecycleStatus;
                row.dataset.receiptDate = candidate.dataset.receiptDate;
            }
            if (row !== nextPosition) body.insertBefore(row, nextPosition);
            nextPosition = row.nextElementSibling;
        }
        for (const row of oldRows.values()) row.remove();
    }

    function refreshLedgerInPlace(update) {
        const anchor = window.scrollY > 0 && [...list.grid.querySelectorAll('.receipt-ledger-item[data-receipt-id]')]
            .find(row => row.getClientRects().length && row.getBoundingClientRect().top >= 0);
        const top = anchor ? anchor.getBoundingClientRect().top : 0;
        update();
        if (anchor?.isConnected) {
            const offset = anchor.getBoundingClientRect().top - top;
            if (Math.abs(offset) > 1) window.scrollBy({ top: offset, behavior: 'instant' });
        }
    }

    function businessReceiptSnapshotKey(shopId) {
        return 'business_receipts_first:' + shopId;
    }

    function persistBusinessReceipts(shopId, rows, total) {
        if (!businessSessionActive || currentShop?.id !== shopId || hasAnyReceiptFilter()) return;
        const snapshot = buildBusinessReceiptSnapshot(shopId, rows, total, RECEIPTS_PAGE_SIZE);
        saveOfflineSnapshot(user.id, businessReceiptSnapshotKey(shopId), snapshot);
    }

    function paintSavedBusinessReceipts(shopId, snapshot) {
        if (snapshot?.payload?.shopId !== shopId || !Array.isArray(snapshot.payload.rows)) return false;
        const payload = buildBusinessReceiptSnapshot(shopId, snapshot.payload.rows, snapshot.payload.total, RECEIPTS_PAGE_SIZE);
        if (!payload.rows.length) return false;
        savedBusinessReceiptPage = { savedAt: snapshot.savedAt };
        showSnapshotStatus(list.grid, savedBusinessReceiptPage, bizT().ledger_saved_snapshot);
        applyReceiptsListToDOM(payload.rows, payload.total, { animateRows: false });
        return true;
    }

    function discardSavedBusinessReceipts() {
        if (!savedBusinessReceiptPage) return;
        savedBusinessReceiptPage = null;
        currentReceiptsList = [];
        receiptsTotalMatched = 0;
        receiptsQueryFailed = false;
        showSnapshotStatus(list.grid, null);
        showStaleReceiptsNotice(list.grid, null);
        list.grid.innerHTML = renderReceiptSkeletonCards(3);
        syncInspectorAfterRender();
        updateExportMenuState();
        updateLoadMoreUI();
    }

    function renderReceiptSkeletonCards(count = 5) {
        const t = bizT();
        const rowsHtml = Array.from({ length: count }).map((_, idx) => `
            <div class="receipt-ledger-item receipt-ledger-skel-item" aria-hidden="true">
                <div class="receipt-ledger-summary receipt-ledger-skel-summary">
                    <div class="ledger-col-receipt">
                        <span class="api-skel-block" style="width:12px;height:12px;border-radius:3px;flex-shrink:0;"></span>
                        <div style="display:flex;flex-direction:column;gap:6px;min-width:0;flex:1;">
                            <span class="api-skel-block" style="width:${96 + (idx % 2) * 18}px;height:14px;"></span>
                            <span class="api-skel-block" style="width:${132 + (idx % 3) * 24}px;height:11px;"></span>
                        </div>
                    </div>
                    <div class="ledger-col-meta" style="display:flex;flex-direction:column;gap:6px;">
                        <span class="api-skel-block" style="width:78px;height:13px;"></span>
                        <span class="api-skel-block" style="width:46px;height:11px;"></span>
                    </div>
                    <div class="ledger-col-status">
                        <span class="api-skel-block" style="width:62px;height:22px;border-radius:7px;"></span>
                    </div>
                    <div class="ledger-col-amount" style="display:flex;justify-content:flex-end;">
                        <span class="api-skel-block" style="width:${68 + (idx % 2) * 14}px;height:15px;"></span>
                    </div>
                    <div class="ledger-col-actions" style="display:flex;justify-content:flex-end;gap:6px;">
                        <span class="api-skel-block" style="width:74px;height:32px;border-radius:8px;"></span>
                        <span class="api-skel-block" style="width:32px;height:32px;border-radius:8px;"></span>
                        <span class="api-skel-block" style="width:88px;height:32px;border-radius:8px;"></span>
                    </div>
                </div>
            </div>
        `).join('');

        return `
            <div class="receipt-ledger-head" aria-hidden="true">
                <span class="ledger-head-cell">${escapeHtml(t.ledger_col_receipt || 'Receipt / Customer')}</span>
                <span class="ledger-head-cell">${escapeHtml(t.ledger_col_meta || 'Date & POS')}</span>
                <span class="ledger-head-cell">${escapeHtml(t.ledger_col_status || 'Status')}</span>
                <span class="ledger-head-cell is-right">${escapeHtml(t.ledger_col_amount || 'Amount')}</span>
                <span class="ledger-head-cell is-right">${escapeHtml(t.ledger_col_actions || 'Actions')}</span>
            </div>
            <div class="receipt-ledger-body">${rowsHtml}</div>
        `;
    }

    function applyReceiptsListToDOM(rows, total, { append = false, animateRows = true, reconcile = false } = {}) {
        renderedReceiptsQueryKey = getReceiptsCacheKey(currentShop?.id);
        receiptsQueryFailed = false;
        showStaleReceiptsNotice(list.grid, null);
        receiptsTotalMatched = total;
        let appendRows = null;
        if (append) {
            const existingIds = new Set(currentReceiptsList.map(r => String(r.id)));
            appendRows = rows.filter(r => !existingIds.has(String(r.id)));
            currentReceiptsList = currentReceiptsList.concat(appendRows);
        } else {
            currentReceiptsList = rows;
        }

        const emptyMsg = document.getElementById('no-receipts-msg');
        const locEmptyMsg = document.getElementById('no-location-receipts-msg');
        const hasSearchOrAdvFilter = receiptSearchQuery.trim().length > 0 || getActiveAdvancedFilterCount() > 0;
        if (receiptsAllCount === 0 && currentReceiptsList.length === 0 && !hasSearchOrAdvFilter) {
            list.grid.innerHTML = '';
            list.grid.style.display = 'none';
            const activeLoc = getActiveLocation();
            const isLocationEmpty = Boolean(activeLoc && currentLocations.length >= 2);
            if (isLocationEmpty && locEmptyMsg) {
                const isRu = bizLang() === 'ru';
                const titleEl = document.getElementById('loc-empty-title');
                const descEl = document.getElementById('loc-empty-desc');
                const allBtn = document.getElementById('loc-empty-all-locs-btn');
                const allLabel = document.getElementById('loc-empty-all-locs-label');
                const locName = activeLoc.name || (isRu ? 'этой точке' : 'this location');
                if (titleEl) {
                    titleEl.textContent = isRu
                        ? `В точке «${locName}» пока нет чеков`
                        : `No receipts in "${locName}" yet`;
                }
                if (descEl) {
                    descEl.textContent = isManagerOrOwner()
                        ? (isRu
                            ? 'Выпишите первый чек в этой точке или переключитесь на все точки.'
                            : 'Issue the first receipt at this location, or switch to all locations.')
                        : (isRu
                            ? 'Выпишите первый чек в этой точке.'
                            : 'Issue the first receipt at this location.');
                }
                if (allLabel) {
                    allLabel.textContent = isRu ? 'Показать все точки' : 'Show all locations';
                }
                if (allBtn) {
                    allBtn.style.display = isManagerOrOwner() ? '' : 'none';
                }
                if (emptyMsg) emptyMsg.style.display = 'none';
                locEmptyMsg.style.display = 'flex';
            } else {
                if (locEmptyMsg) locEmptyMsg.style.display = 'none';
                if (emptyMsg) emptyMsg.style.display = 'block';
            }
            updateLoadMoreUI();
            updateExportMenuState();
            return;
        }
        if (emptyMsg) emptyMsg.style.display = 'none';
        if (locEmptyMsg) locEmptyMsg.style.display = 'none';

        // Rows already use the active locale. A page-wide translation emits
        // business-lang-changed and rebuilds the charts on every search.
        renderReceiptCards(list, currentReceiptsList, { animateRows: !append && animateRows, reconcile, appendRows });
        updateLoadMoreUI();
        updateExportMenuState();
    }

    function currentReceiptPageFilters() {
        return {
            filter: receiptFilter, search: receiptSearchQuery,
            dateFrom: receiptDateFrom, dateTo: receiptDateTo,
            paymentMethod: receiptPaymentFilter, posTerminalId: receiptPosFilter,
            locationId: activeLocationId || null,
            issuedBy: receiptIssuedByFilter || null,
        };
    }

    async function fetchReceiptsPrefix(client, shopId, request, size) {
        const rows = new Map();
        let total = 0;
        for (let offset = 0; offset < size;) {
            // Keep the detail request's ID list short, including for large loaded prefixes.
            const limit = Math.min(100, size - offset);
            if (request.signal?.aborted) throw request.signal.reason;
            const page = await fetchReceiptsPage(client, shopId, { ...request, offset, limit });
            total = page.total;
            for (const row of page.rows) rows.set(String(row.id), row);
            offset += page.rows.length;
            if (page.rows.length < limit || offset >= total) break;
        }
        return { rows: [...rows.values()], total };
    }

    function showStaleReceiptsNotice(gridEl, onRetry) {
        if (!gridEl) return;
        const id = gridEl.id + '-stale';
        document.getElementById(id)?.remove();
        if (!onRetry) {
            gridEl.classList.remove('is-stale');
            return;
        }
        gridEl.classList.add('is-stale');
        const lang = bizLang();
        const isEn = lang !== 'ru';
        const t = bizT();
        const notice = document.createElement('div');
        notice.id = id;
        notice.className = 'ledger-stale-notice';
        notice.setAttribute('role', 'status');
        notice.innerHTML = `<span class="ledger-stale-notice-text">
                <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                <span>${escapeHtml(t.ledger_stale_query || (isEn ? "Couldn't update results for the current query — showing previous receipts." : 'Не удалось обновить список по текущему запросу — показаны предыдущие чеки.'))}</span>
            </span>
            <button type="button" class="btn btn-outline btn-sm biz-receipts-stale-retry-btn">
                <i class="fa-solid fa-rotate-right" aria-hidden="true"></i>
                <span>${escapeHtml(t.ledger_retry_search || (isEn ? 'Retry search' : 'Повторить поиск'))}</span>
            </button>`;
        const retryBtn = notice.querySelector('.biz-receipts-stale-retry-btn');
        retryBtn?.addEventListener('click', () => {
            retryBtn.disabled = true;
            onRetry();
        }, { once: true });
        gridEl.before(notice);
    }

    function renderReceiptsLoadError(gridEl, onRetry) {
        if (!gridEl) return;
        renderedReceiptsQueryKey = null;
        receiptsQueryFailed = true;
        showStaleReceiptsNotice(gridEl, null);
        gridEl.classList.remove('filter-fade-out');
        gridEl.style.display = '';
        gridEl.innerHTML = `<div class="empty-state error" style="grid-column:1 / -1;text-align:center;padding:2rem 1rem;display:flex;flex-direction:column;align-items:center;gap:0.75rem;">
            <p style="margin:0;color:var(--text-muted);">${escapeHtml(window.t('ui_data_load_error') || 'Data load error')}</p>
            <button type="button" class="btn btn-outline btn-sm biz-receipts-retry-btn">
                <i class="fa-solid fa-rotate-right" aria-hidden="true"></i>
                <span>${escapeHtml(window.t('ui_retry') || 'Try again')}</span>
            </button>
        </div>`;
        const retryBtn = gridEl.querySelector('.biz-receipts-retry-btn');
        retryBtn?.addEventListener('click', () => {
            retryBtn.disabled = true;
            onRetry();
        }, { once: true });
    }

    async function loadReceiptsPage({ append = false, animateRows = true, showSkeleton = false } = {}) {
        if (!businessSessionActive || !currentClient || !currentShop?.id) return;
        if (hasAnyReceiptFilter()) discardSavedBusinessReceipts();
        const shopId = currentShop.id;
        const queryKey = getReceiptsCacheKey(shopId);
        if (append && (savedBusinessReceiptPage || receiptPageRefreshing || renderedReceiptsQueryKey !== queryKey)) return;
        const seq = ++receiptsQuerySeq;
        const signal = startListRequest();
        const offset = append ? currentReceiptsList.length : 0;
        const boundary = append ? currentReceiptsList.at(-1)?.id : null;
        const request = { ...currentReceiptPageFilters(), signal };
        let cachedSig = null;
        let skelTimer = null;
        let skeletonShown = false;

        if (append) {
            isLoadingMoreReceipts = true;
            updateLoadMoreUI();
        } else {
            receiptsQueryFailed = false;
            showStaleReceiptsNotice(list.grid, null);
            const cached = getCachedReceiptsPage(currentShop.id);
            if (cached) {
                cachedSig = buildReceiptsSignature(cached.rows, cached.total);
                applyReceiptsListToDOM(cached.rows, cached.total, { append: false, animateRows });
            } else {
                updateExportMenuState();
                updateLoadMoreUI();
                if (showSkeleton && list.grid) {
                    skelTimer = setTimeout(() => {
                        if (seq !== receiptsQuerySeq || !list.grid) return;
                        skeletonShown = true;
                        list.grid.classList.remove('filter-fade-out');
                        list.grid.style.display = '';
                        const filteredEmptyMsg = document.getElementById('no-filtered-receipts-msg');
                        if (filteredEmptyMsg) filteredEmptyMsg.style.display = 'none';
                        list.grid.innerHTML = renderReceiptSkeletonCards(5);
                    }, 110);
                }
            }
        }

        try {
            let { rows, total } = await fetchReceiptsPage(currentClient, shopId, {
                ...request, offset: boundary ? offset - 1 : offset,
                limit: RECEIPTS_PAGE_SIZE + Number(Boolean(boundary)),
            });
            if (skelTimer) clearTimeout(skelTimer);
            if (seq !== receiptsQuerySeq || currentShop?.id !== shopId || queryKey !== getReceiptsCacheKey(shopId)) return;
            receiptPageRefreshing = false;

            if (boundary && String(rows[0]?.id) !== String(boundary)) {
                // A receipt entered or left the current query above the previous page boundary.
                ({ rows, total } = await fetchReceiptsPrefix(currentClient, shopId, request, offset + RECEIPTS_PAGE_SIZE));
                if (seq !== receiptsQuerySeq || currentShop?.id !== shopId || queryKey !== getReceiptsCacheKey(shopId)) return;
                setCachedReceiptsPage(shopId, rows, total);
                persistBusinessReceipts(shopId, rows, total);
                refreshLedgerInPlace(() => applyReceiptsListToDOM(rows, total, { reconcile: true }));
                return;
            }
            if (boundary) rows = rows.slice(1);

            if (!append) {
                setCachedReceiptsPage(shopId, rows, total);
                persistBusinessReceipts(shopId, rows, total);
                const nextSig = buildReceiptsSignature(rows, total);
                if (cachedSig !== null && cachedSig === nextSig) {
                    return;
                }
            }

            if (savedBusinessReceiptPage) {
                refreshLedgerInPlace(() => {
                    savedBusinessReceiptPage = null;
                    showSnapshotStatus(list.grid, null);
                    applyReceiptsListToDOM(rows, total, { animateRows: true, reconcile: true });
                });
            } else {
                applyReceiptsListToDOM(rows, total, { append, animateRows: cachedSig === null && animateRows });
            }
        } catch (err) {
            if (skelTimer) clearTimeout(skelTimer);
            if (seq !== receiptsQuerySeq) return;
            logError('biz:loadReceiptsPage', err);
            if (cachedSig === null) {
                window.showToast(window.t('toast_failed_to_load_receipts'), 'error');
                if (!append && list.grid) {
                    receiptsQueryFailed = true;
                    const retrySearch = () => {
                        loadReceiptsPage({ append: false, animateRows: true, showSkeleton: true });
                    };
                    if (skeletonShown || !list.grid.querySelector('.receipt-ledger-item[data-receipt-id]')) {
                        currentReceiptsList = [];
                        receiptsTotalMatched = 0;
                        renderReceiptsLoadError(list.grid, retrySearch);
                    } else {
                        showStaleReceiptsNotice(list.grid, retrySearch);
                    }
                    updateLoadMoreUI();
                    updateExportMenuState();
                }
            }
        } finally {
            if (skelTimer) clearTimeout(skelTimer);
            if (append) {
                isLoadingMoreReceipts = false;
                updateLoadMoreUI();
            }
        }
    }

    document.getElementById('receipts-load-more-btn')?.addEventListener('click', () => {
        if (!isLoadingMoreReceipts) loadReceiptsPage({ append: true, animateRows: false });
    });

    function applyShopAnalyticsSummary(analytics, statsEl = stats) {
        const statsCurrency = currentShop?.currency || 'EUR';
        if (analytics) {
            const totalCount = Number(analytics.total_count) || 0;
            const pendingCount = Number(analytics.pending_count) || 0;
            const totalRevenue = Number(analytics.total_revenue) || 0;
            const avgReceipt = Number(analytics.avg_receipt) || 0;
            receiptsAllCount = totalCount;

            if (statsEl?.total) window.animateCount(statsEl.total, totalCount);
            if (statsEl?.pending) window.animateCount(statsEl.pending, pendingCount);
            if (statsEl?.revenue) {
                window.animateAmount(statsEl.revenue, totalRevenue, null, statsCurrency);
            }
            if (statsEl?.avgReceipt) {
                window.animateAmount(statsEl.avgReceipt, avgReceipt, null, statsCurrency);
            }

            const setCnt = (id, n) => { const el = document.getElementById(id); if (el) el.textContent = String(n); };
            setCnt('filter-count-all', totalCount);
            setCnt('filter-count-active', Number(analytics.active_filter_count) || 0);
            setCnt('filter-count-closed', Number(analytics.closed_filter_count) || 0);
            receiptFilterIndicator.update(true);
        } else {
            // A single filtered page cannot stand in for all-time totals.
            if (statsEl?.total) statsEl.total.textContent = '—';
            if (statsEl?.pending) statsEl.pending.textContent = '—';
            if (statsEl?.revenue) statsEl.revenue.textContent = '—';
            if (statsEl?.avgReceipt) statsEl.avgReceipt.textContent = '—';
        }
    }

    async function refreshDashboard(client, shopId, statsEl, listEl, { warm = false } = {}) {
        if (!shopId || !businessSessionActive) return;

        const queryKey = getReceiptsCacheKey(shopId);
        const pageSize = !warm && !savedBusinessReceiptPage && renderedReceiptsQueryKey === queryKey
            ? Math.max(RECEIPTS_PAGE_SIZE, currentReceiptsList.length)
            : RECEIPTS_PAGE_SIZE;
        const snapshotKey = businessReceiptSnapshotKey(shopId);
        const openingReceiptLink = new URLSearchParams(window.location.search).has('receipt');
        const isLocationScoped = Boolean(activeLocationId && currentLocations.length > 1);
        const saved = warm && !hasAnyReceiptFilter() && !openingReceiptLink && !isLocationScoped
            ? loadOfflineSnapshot(user.id, snapshotKey)
            : null;
        if (!warm) {
            discardSavedBusinessReceipts();
            removeOfflineSnapshot(user.id, snapshotKey);
        }
        receiptPageRefreshing = true;
        receiptsQueryFailed = false;
        showStaleReceiptsNotice(listEl.grid, null);
        if (!listEl.grid.querySelector('.receipt-ledger-item[data-receipt-id]')) {
            listEl.grid.style.display = '';
            listEl.grid.innerHTML = renderReceiptSkeletonCards(3);
        }

        const emptyMsg = document.getElementById('no-receipts-msg');
        if (emptyMsg) emptyMsg.style.display = 'none';
        const locEmptyMsgLoading = document.getElementById('no-location-receipts-msg');
        if (locEmptyMsgLoading) locEmptyMsgLoading.style.display = 'none';
        const filteredEmptyMsg = document.getElementById('no-filtered-receipts-msg');
        if (filteredEmptyMsg) filteredEmptyMsg.style.display = 'none';
        updateLoadMoreUI();
        updateExportMenuState();

        serverAnalyticsByPeriod = {};
        historicalAnalytics.clear();
        receiptsPageCache.clear();
        const seq = ++receiptsQuerySeq;
        const signal = startListRequest();
        const queryIsCurrent = () => seq === receiptsQuerySeq && currentShop?.id === shopId
            && queryKey === getReceiptsCacheKey(shopId);
        let liveFinished = false;
        if (saved) {
            saved.then(snapshot => {
                if (!liveFinished && queryIsCurrent()) paintSavedBusinessReceipts(shopId, snapshot);
            }).catch(error => logError('biz:savedReceipts', error));
        }

        // Searching replaces only the list request. Statistics belong to the shop refresh.
        const generation = serverAnalyticsByPeriod;
        const statsTask = isCashierRole()
            ? client.rpc('get_shop_receipt_filter_counts', {
                p_shop_id: shopId,
                p_location_id: activeLocationId || null,
            }).then(({ data, error }) => {
                if (error || !data || generation !== serverAnalyticsByPeriod || currentShop?.id !== shopId) return;
                const setCnt = (id, n) => { const el = document.getElementById(id); if (el) el.textContent = String(n); };
                setCnt('filter-count-all', Number(data.total_count) || 0);
                setCnt('filter-count-active', Number(data.active_filter_count) || 0);
                setCnt('filter-count-closed', Number(data.closed_filter_count) || 0);
                receiptFilterIndicator.update(true);
            }).catch(error => logError('biz:cashierFilterCounts', error))
            : fetchShopAnalytics(client, shopId, chartPeriod, chartPeriodOffset).then(analytics => {
                if (generation !== serverAnalyticsByPeriod || currentShop?.id !== shopId) return;
                applyShopAnalyticsSummary(analytics, statsEl);
                updateChart();
                renderShopOnboarding();
            }).catch(error => logError('biz:dashboardStats', error));

        try {
            if (warm && navigator.onLine === false) throw new Error('Offline');
            const pageResult = await fetchReceiptsPrefix(client, shopId, { ...currentReceiptPageFilters(), signal }, pageSize);
            liveFinished = true;
            if (!queryIsCurrent()) return;

            const receipts = pageResult.rows || [];
            receiptPageRefreshing = false;
            setCachedReceiptsPage(shopId, receipts, pageResult.total);
            if (!hasAnyReceiptFilter()) {
                recentUnfilteredReceipts = receipts.slice(0, RECEIPTS_PAGE_SIZE);
                receiptsAllCount = pageResult.total;
                persistBusinessReceipts(shopId, receipts, pageResult.total);
            }

            refreshLedgerInPlace(() => {
                savedBusinessReceiptPage = null;
                showSnapshotStatus(listEl.grid, null);
                applyReceiptsListToDOM(receipts, pageResult.total, { animateRows: true, reconcile: true });
                if (!receipts.length) syncInspectorAfterRender();
                receiptFilterIndicator.update(true);
                renderShopOnboarding();
            });
            if (!warm) void refreshReceiptOutsideCurrentList(client, shopId, signal);
        } catch (e) {
            liveFinished = true;
            if (!queryIsCurrent()) return;
            const snapshot = saved ? await saved : null;
            if (!queryIsCurrent()) return;
            if (savedBusinessReceiptPage || paintSavedBusinessReceipts(shopId, snapshot)) return;
            currentReceiptsList = [];
            receiptsTotalMatched = 0;
            syncInspectorAfterRender();
            updateExportMenuState();
            logError('biz:refreshDashboard', e);
            window.showToast(window.t('ui_failed_to_update_data_try_again'), 'error');
            renderReceiptsLoadError(listEl.grid, () => {
                refreshDashboard(client, shopId, statsEl, listEl, { warm: false });
            });
        } finally {
            if (seq === receiptsQuerySeq) {
                receiptPageRefreshing = false;
                updateLoadMoreUI();
            }
            await statsTask;
            if (generation === serverAnalyticsByPeriod && currentShop?.id === shopId) {
                preloadRemainingPanels();
            }
        }
    }

    const themeBtn = document.getElementById('theme-toggle-btn');
    let themeTimer = null;
    const scheduleChartRedraw = () => {
        if (themeTimer) clearTimeout(themeTimer);
        themeTimer = setTimeout(updateChart, 150);
    };
    const syncBizThemeIcon = () => {
        const icon = themeBtn?.querySelector('i');
        if (!icon) return;
        const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
        icon.className = isDark ? 'fa-solid fa-sun' : 'fa-solid fa-moon';
    };
    if (themeBtn) {
        themeBtn.addEventListener('click', scheduleChartRedraw);
    }
    window.addEventListener('themeChange', () => {
        syncBizThemeIcon();
        scheduleChartRedraw();
    });
    window.addEventListener('storage', (e) => {
        if (e.key === 'valuon-theme') {
            if (e.newValue === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
            else document.documentElement.removeAttribute('data-theme');
            syncBizThemeIcon();
            scheduleChartRedraw();
        }
    });

    function updateChart() {
        if (currentShop?.id) analyticsPanel.run(panel => panel.updateChart());
    }

    const chartControlsEl = document.querySelector('.chart-controls');
    const chartPeriodIndicatorEl = document.getElementById('chart-period-indicator');
    const chartPeriodIndicator = createSegmentedIndicator(chartControlsEl, chartPeriodIndicatorEl, {
        itemSelector: '.chart-period-btn',
        activeClass: 'active'
    });

    async function navigateAnalyticsOffset(nextOffset, retry = false) {
        const clamped = Math.min(0, nextOffset);
        if (!retry && clamped === chartPeriodOffset) return;
        haptic('light');
        chartPeriodOffset = clamped;
        const seq = ++chartPeriodSeq;
        const retryBtn = document.getElementById('analytics-retry');
        if (retryBtn) retryBtn.disabled = true;
        let fetchedAnalytics = null;
        if (!activeAnalytics(chartPeriod)) {
            chartSectionEl?.classList.remove('is-analytics-entering');
            chartSectionEl?.classList.add('is-analytics-loading');
            fetchedAnalytics = await fetchShopAnalytics(currentClient, currentShop?.id, chartPeriod, clamped);
        }
        if (seq !== chartPeriodSeq) return;
        chartSectionEl?.classList.remove('is-analytics-loading');
        if (fetchedAnalytics) {
            applyShopAnalyticsSummary(fetchedAnalytics, stats);
            renderShopOnboarding();
        }
        updateChart();
    }

    document.getElementById('analytics-prev-btn')?.addEventListener('click', () => {
        navigateAnalyticsOffset(chartPeriodOffset - 1);
    });
    document.getElementById('analytics-next-btn')?.addEventListener('click', () => {
        navigateAnalyticsOffset(chartPeriodOffset + 1);
    });
    document.getElementById('analytics-today-btn')?.addEventListener('click', () => {
        navigateAnalyticsOffset(0);
    });

    const chartSectionEl = document.querySelector('.chart-section');
    const periodBtns = document.querySelectorAll('.chart-period-btn');
    let chartPeriodSeq = 0;
    periodBtns.forEach(btn => {
        btn.addEventListener('click', async () => {
            if (btn.dataset.period === chartPeriod && btn.classList.contains('active')) return;
            haptic('light');
            const seq = ++chartPeriodSeq;
            periodBtns.forEach(b => {
                const isActive = b === btn;
                b.classList.toggle('active', isActive);
                b.setAttribute('aria-selected', String(isActive));
            });
            chartPeriodIndicator.update(false);
            const nextPeriod = btn.dataset.period;
            chartPeriod = nextPeriod;
            chartPeriodOffset = 0;
            chartSectionEl?.classList.remove('is-analytics-loading');
            const needsFetch = Boolean(currentClient && currentShop?.id && !serverAnalyticsByPeriod[nextPeriod]);
            let fetchedAnalytics = null;
            if (needsFetch) {
                chartSectionEl?.classList.remove('is-analytics-entering');
                chartSectionEl?.classList.add('is-analytics-loading');
                try {
                    fetchedAnalytics = await fetchShopAnalytics(currentClient, currentShop.id, nextPeriod);
                } finally {
                    if (seq === chartPeriodSeq) {
                        chartSectionEl?.classList.remove('is-analytics-loading');
                    }
                }
                if (seq !== chartPeriodSeq || chartPeriod !== nextPeriod) return;
            }
            if (fetchedAnalytics) {
                applyShopAnalyticsSummary(fetchedAnalytics, stats);
                renderShopOnboarding();
            }
            updateChart();
            if (chartSectionEl) {
                chartSectionEl.classList.remove('is-analytics-entering');
                void chartSectionEl.offsetWidth;
                chartSectionEl.classList.add('is-analytics-entering');
            }
        });
    });

    document.getElementById('loc-empty-create-btn')?.addEventListener('click', () => {
        document.getElementById('open-create-receipt-btn')?.click();
    });
    document.getElementById('loc-empty-all-locs-btn')?.addEventListener('click', () => {
        void switchActiveLocation('');
    });

    window.addEventListener('business-lang-changed', () => {
        refreshItemCategorySelects();
        if (!currentShop) return;
        updateShopInfo(currentShop);
        applyRoleVisibility();
        renderContextSwitchers();
        renderReceiptLocationSelect();
        renderTerminalsWidget();
        renderPosSelect();
        renderCatalogWidget();
        catalogPanel.current?.translate();
        const locEmptyMsg = document.getElementById('no-location-receipts-msg');
        if (locEmptyMsg && locEmptyMsg.style.display !== 'none') {
            const activeLoc = getActiveLocation();
            if (activeLoc) {
                const isRu = bizLang() === 'ru';
                const titleEl = document.getElementById('loc-empty-title');
                const descEl = document.getElementById('loc-empty-desc');
                const allLabel = document.getElementById('loc-empty-all-locs-label');
                if (titleEl) titleEl.textContent = isRu ? `В точке «${activeLoc.name}» пока нет чеков` : `No receipts in "${activeLoc.name}" yet`;
                if (descEl) {
                    descEl.textContent = isManagerOrOwner()
                        ? (isRu ? 'Выпишите первый чек в этой точке или переключитесь на все точки.' : 'Issue the first receipt at this location, or switch to all locations.')
                        : (isRu ? 'Выпишите первый чек в этой точке.' : 'Issue the first receipt at this location.');
                }
                if (allLabel) allLabel.textContent = isRu ? 'Показать все точки' : 'Show all locations';
            }
        }
        if (terminalsModal && !terminalsModal.classList.contains('is-hidden')) {
            renderTerminalsList();
        }

        if (catalogPickerModal && !catalogPickerModal.classList.contains('is-hidden')) {
            renderCatalogPickerList();
            if (pickerChangedItems.size > 0) renderPickerChangedItems();
        }
        const curLang = (window.getValuonLang ? window.getValuonLang() : 'en');
        const curCurrency = currentShop?.currency || 'EUR';
        if (stats.revenue && stats.revenue.dataset.amountValue != null) {
            stats.revenue.textContent = window.formatCurrency(Number(stats.revenue.dataset.amountValue) || 0, curCurrency, curLang);
        }
        if (stats.avgReceipt && stats.avgReceipt.dataset.amountValue != null) {
            stats.avgReceipt.textContent = window.formatCurrency(Number(stats.avgReceipt.dataset.amountValue) || 0, curCurrency, curLang);
        }
        if (currentReceiptsList && currentReceiptsList.length > 0) {
            renderReceiptCards(list, currentReceiptsList, { animateRows: false });
        } else {
            updateExportMenuState();
        }
        if (receiptsQueryFailed && list.grid?.classList.contains('is-stale')) {
            showStaleReceiptsNotice(list.grid, () => {
                loadReceiptsPage({ append: false, animateRows: true, showSkeleton: true });
            });
        }
        updateLoadMoreUI();
        syncDraftButton();
        requestAnimationFrame(() => {
            receiptFilterIndicator.update(true);
            chartPeriodIndicator.update(true);
            contactModeIndicator.update(true);
        });
        refundsPanel.current?.translate();
        setTimeout(updateChart, 50);
    });

    // Desktop keyboard shortcut: Cmd/Ctrl + Enter to issue receipt from anywhere inside POS modal
    const kbdHintEl = document.getElementById('issue-receipt-kbd-hint');
    if (kbdHintEl) {
        const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
        kbdHintEl.textContent = isMac ? '⌘↵' : 'Ctrl↵';
    }
    document.addEventListener('keydown', (e) => {
        if (!(e.metaKey || e.ctrlKey) || e.key !== 'Enter' || e.repeat || e.altKey || e.shiftKey || e.isComposing) return;
        const posModal = document.getElementById('create-receipt-modal');
        if (!posModal || posModal.classList.contains('is-hidden')) return;
        // Ignore if a nested modal or close-draft guard is open on top
        const nestedOpen = document.querySelector('#catalog-picker-modal:not(.is-hidden), #terminals-modal:not(.is-hidden), #catalog-modal:not(.is-hidden), #receipt-lifecycle-modal:not(.is-hidden)');
        if (nestedOpen) return;
        const guardEl = document.getElementById('receipt-close-guard');
        if (guardEl && !guardEl.classList.contains('is-hidden')) return;
        // Ignore on success screen so cashier never accidentally dismisses/resubmits while customer scans QR
        const successEl = document.getElementById('receipt-success-screen');
        if (successEl && !successEl.classList.contains('is-hidden')) return;
        const btn = document.getElementById('issue-receipt-submit-btn');
        if (!btn || btn.disabled) return;
        e.preventDefault();
        if (forms.receipt && typeof forms.receipt.requestSubmit === 'function') {
            forms.receipt.requestSubmit(btn);
        } else {
            btn.click();
        }
    });

    window.addEventListener('valuon:dashboard-session-reset', () => {
        businessSessionActive = false;
        ++receiptsQuerySeq;
        ++panelOpenRequest;
        listRequest?.abort();
        currentShop = null;
        ++catalogLoadSeq;
        currentShopProducts = [];
        catalogLoadedOnce = false;
        catalogLastLoadedAt = 0;
        catalogLoadFailed = false;
        invalidateTerminalsLoad();
        currentTerminals = [];
        terminalsLoadFailed = false;
        terminalsLoadedOnce = false;
        allowIssueWithoutTerminal = false;
        unavailableDraftTerminalId = null;
        cashierPosPreference = undefined;
        currentReceiptsList = [];
        recentUnfilteredReceipts = [];
        savedBusinessReceiptPage = null;
        receiptsQueryFailed = false;
        receiptsTotalMatched = 0;
        receiptsPageCache.clear();
        closeReceiptInspector();
        inspectorEls.body?.replaceChildren();
        inspectorEls.foot?.replaceChildren();
        showSnapshotStatus(list.grid, null);
        showStaleReceiptsNotice(list.grid, null);
        list.grid.replaceChildren();
        updateExportMenuState();
        updateLoadMoreUI();
    });

    window.addEventListener('online', () => {
        if (savedBusinessReceiptPage) loadReceiptsPage({ animateRows: false });
    });

    await initialShopTask;
    // Handle deep-link from /verify ("Refund / Void" or "Open in Business")
    // Runs after all modals, lifecycle handlers, and search listeners are initialized.
    if (currentShop?.id) {
        const params = new URLSearchParams(window.location.search);
        const action = (params.get('action') || '').trim().toLowerCase();
        const receiptParam = (params.get('receipt') || '').trim();
        if (receiptParam) {
            try {
                params.delete('action');
                params.delete('receipt');
                const nextSearch = params.toString();
                const nextUrl = window.location.pathname + (nextSearch ? `?${nextSearch}` : '') + (window.location.hash || '');
                window.history.replaceState(null, '', nextUrl);
            } catch (_) { /* ignore */ }

            const applySearchFilter = (query) => {
                const inp = document.getElementById('receipt-search-input');
                if (!inp) return;
                inp.value = String(query);
                inp.dispatchEvent(new Event('input', { bubbles: true }));
                try { inp.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (_) { /* ignore */ }
            };

            const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(receiptParam);
            if (action === 'lifecycle' && isUuid) {
                try {
                    const { data: rec } = await client
                        .from('business_receipts')
                        .select(RECEIPTS_SELECT_FULL)
                        .eq('id', receiptParam)
                        .eq('shop_id', currentShop.id)
                        .maybeSingle();
                    if (rec?.id) {
                        await hydrateShopReceiptInternalReasons(client, currentShop.id, [rec]);
                        if (!isReceiptClosed(rec)) {
                            openLifecycleModal(rec);
                        } else if (rec.receipt_number) {
                            applySearchFilter(rec.receipt_number);
                        }
                    }
                } catch (err) {
                    logError('biz:deepLinkLifecycle', err);
                }
            } else {
                applySearchFilter(receiptParam);
            }
        }
    }
}

function renderShopCountrySelect() {
    const select = document.getElementById('shop-country');
    if (!select) return;
    const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
    renderCountryOptions(select, lang);
    if (typeof CustomSelect !== 'undefined') CustomSelect.refreshAll();
}

function renderShopCurrencySelect() {
    const select = document.getElementById('shop-currency');
    if (!select) return;
    const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
    window.renderCurrencyOptions(select, lang);
    if (typeof CustomSelect !== 'undefined') CustomSelect.refreshAll();
}

renderShopCountrySelect();
renderShopCurrencySelect();
window.addEventListener('business-lang-changed', renderShopCountrySelect);
window.addEventListener('business-lang-changed', renderShopCurrencySelect);
document.addEventListener('DOMContentLoaded', () => {
    renderShopCountrySelect();
    renderShopCurrencySelect();
    if (typeof window.applyBusinessTranslations === 'function') window.applyBusinessTranslations();
});

initBusinessPanel().catch(e => logError('init:bizPanel', e));
