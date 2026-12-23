import { requireAuth } from './dashboard-auth.js?v=202612231902';
let _receiptGenMod = null;
let _receiptGenPromise = null;
function loadReceiptGenerator() {
    if (_receiptGenMod) return Promise.resolve(_receiptGenMod);
    if (!_receiptGenPromise) {
        _receiptGenPromise = import('./receipt-generator.js?v=202612231902').then((mod) => {
            _receiptGenMod = mod;
            return mod;
        });
    }
    return _receiptGenPromise;
}
import { escapeHtml, logError, pluralRu, copyTextToClipboard } from './security.js?v=202612231902';
import { attachModalA11y } from './modal-a11y.js?v=202612231902';
import {
    normalizePhone,
    splitPhone,
    formatPhoneDisplay,
    phoneDigitsKey,
    getDefaultPhoneCountry,
    populateDialCodeSelect,
    wirePhoneInputPair,
    getCustomerContactLines,
    getCustomerContactSummary,
    escapeIlikePattern,
    quotePostgrestLiteral,
    fetchCurrentUserPhone
} from './phone-utils.js?v=202612231902';
import { createSegmentedIndicator } from './segmented-indicator.js?v=202612231902';
import { parseLocalDate } from './warranty-utils.js?v=202612231902';
import { haptic, morphCopyButton, openQrFullscreen, attachHoldToConfirm, bindDelegatedHoldToConfirm, attachSheetSwipeToDismiss, animateInspectorDrum } from './ui-effects.js?v=202612231902';

const round2 = (v) => Math.round((v + Number.EPSILON) * 100) / 100;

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
    let activeInspectorReceiptId = null;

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
    const RECEIPTS_SELECT_FULL = 'id, receipt_number, short_code, status, lifecycle_status, status_changed_at, status_reason, refunded_amount, purchase_date, customer_email, customer_phone, customer_user_id, claim_token, claim_expires_at, claimed_at, gross_total, net_total, vat_amount, currency, fiscal_hash, shop_id, created_at, shop_name, payment_method, pos_terminal_id, pos_serial, receipt_items(id, item_name, item_kind, serial_number, qty, unit_price, vat_rate, warranty_months, warranty_days, discount_rate, category, net_total, vat_amount, gross_total, sort_order, refunded_qty)';
    const RECEIPTS_SELECT_NOPHONE = 'id, receipt_number, status, lifecycle_status, status_changed_at, status_reason, refunded_amount, purchase_date, customer_email, gross_total, net_total, vat_amount, currency, fiscal_hash, shop_id, created_at, shop_name, payment_method, pos_terminal_id, pos_serial, receipt_items(id, item_name, item_kind, serial_number, qty, unit_price, vat_rate, warranty_months, net_total, vat_amount, gross_total, sort_order, refunded_qty)';
    const RECEIPTS_SELECT_LEGACY = 'id, receipt_number, status, purchase_date, customer_email, gross_total, net_total, vat_amount, currency, fiscal_hash, shop_id, created_at, shop_name, payment_method, receipt_items(id, item_name, qty, unit_price, vat_rate, warranty_months, net_total, vat_amount, gross_total, sort_order)';
    let receiptsTotalMatched = 0;
    let receiptsAllCount = 0;
    let isLoadingMoreReceipts = false;
    let isExportingReceipts = false;
    let receiptsQuerySeq = 0;
    let serverAnalyticsByPeriod = {};
    const RECEIPTS_CACHE_TTL_MS = 30_000;
    const receiptsPageCache = new Map();
    let receiptsChartInstance = null;
    let revenueChartInstance = null;
    let unifiedChartInstance = null;
    let activeAnalyticsMetric = 'revenue';
    let chartLibPromise = null;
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
        return `${shopId || ''}:${period}:${ref.toDateString()}`;
    }

    function activeAnalytics(period) {
        return chartPeriodOffset === 0 ? serverAnalyticsByPeriod[period]
            : historicalAnalytics.get(analyticsCacheKey(currentShop?.id, period, chartPeriodOffset));
    }

    function getActiveAnalyticsReceipts() {
        return chartPeriodOffset === 0 ? currentReceiptsList || [] : [];
    }

    const crosshairPlugin = {
        id: 'crosshair',
        afterDraw: function (chart) {
            const active = chart.tooltip?._active?.[0];
            if (!active) return;
            const ctx = chart.ctx;
            const chartArea = chart.chartArea;
            const x = active.element.x;
            if (x < chartArea.left || x > chartArea.right) return;
            ctx.save();
            ctx.beginPath();
            ctx.setLineDash([4, 4]);
            ctx.strokeStyle = 'rgba(148, 163, 184, 0.4)';
            ctx.lineWidth = 1;
            ctx.moveTo(x, chartArea.top);
            ctx.lineTo(x, chartArea.bottom);
            ctx.stroke();
            ctx.restore();
        }
    };

    let receiptFilter = 'all';
    let receiptSearchQuery = '';
    let receiptDatePreset = 'all';
    let receiptDateFrom = '';
    let receiptDateTo = '';
    let receiptPaymentFilter = '';
    let receiptPosFilter = '';
    const expandedReceiptIds = new Set();

    function getActiveAdvancedFilterCount() {
        let n = 0;
        if (receiptDateFrom || receiptDateTo) n += 1;
        if (receiptPaymentFilter) n += 1;
        if (receiptPosFilter) n += 1;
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
        const prevCum = Math.round((gross * already / qty) * 100) / 100;
        const nextCum = (already + safeDelta >= qty)
            ? Math.round(gross * 100) / 100
            : Math.round((gross * (already + safeDelta) / qty) * 100) / 100;
        return Math.max(0, Math.round((nextCum - prevCum) * 100) / 100);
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

    function updateExportMenuState(filteredCount, totalCount, t) {
        const currentLang = (window.getValuonLang ? window.getValuonLang() : (window.businessCurrentLang || 'en'));
        const bt = window.businessTranslations || {};
        const dict = t || bt[currentLang] || bt.en || {};
        const matched = typeof filteredCount === 'number' ? filteredCount : receiptsTotalMatched;
        const all = typeof totalCount === 'number' ? totalCount : Math.max(receiptsAllCount, matched);
        const exportBtn = document.getElementById('export-receipts-btn');
        const xlsxBtn = document.getElementById('export-receipts-xlsx-btn');
        const csvBtn = document.getElementById('export-receipts-csv-btn');
        const scopeEl = document.getElementById('export-menu-scope');
        const hasReceipts = matched > 0;
        if (exportBtn) exportBtn.disabled = !hasReceipts || isExportingReceipts;
        if (xlsxBtn) xlsxBtn.disabled = !hasReceipts || isExportingReceipts;
        if (csvBtn) csvBtn.disabled = !hasReceipts || isExportingReceipts;
        if (scopeEl) {
            const isFiltered = hasAnyReceiptFilter();
            const tpl = isFiltered
                ? (dict.export_scope_filtered || 'По фильтру: {n} из {total}')
                : (dict.export_scope_all || 'Все чеки: {n}');
            scopeEl.textContent = tpl
                .replace('{n}', String(matched))
                .replace('{total}', String(all));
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

        const rowsHtml = filtered.map((r, rowIdx) => {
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
            const isWalkInPending = !isVerified && !r.customer_user_id && !r.customer_email && !r.customer_phone && Boolean(r.claim_token);
            const bindingShortKey = isVerified ? 'status_verified_short' : (isWalkInPending ? 'status_walkin_short' : 'status_pending_short');
            const bindingShortText = t[bindingShortKey] || (isVerified ? 'Привязан' : (isWalkInPending ? 'QR · ожидает' : 'Ожидает'));
            const bindingFullKey = isVerified ? 'status_verified' : (isWalkInPending ? 'status_walkin_pending' : 'status_pending');
            const bindingFullText = t[bindingFullKey] || bindingShortText;

            let statusHtml = '';
            if (lc === 'active') {
                const statusMod = isVerified ? 'is-linked' : 'is-pending';
                statusHtml = `<span class="ledger-status-badge ${statusMod}">${escapeHtml(bindingShortText)}</span>`;
            } else if (isPartial) {
                statusHtml = `
                    <span class="ledger-status-badge is-partial">${escapeHtml(t.lifecycle_partially_refunded_short || t.lifecycle_partially_refunded || 'Част. возврат')}</span>
                    <span class="ledger-status-sub">${escapeHtml(bindingShortText)}</span>`;
            } else if (lc === 'refunded') {
                statusHtml = `<span class="ledger-status-badge is-refunded">${escapeHtml(t.lifecycle_refunded || 'Возврат')}</span>`;
            } else {
                statusHtml = `<span class="ledger-status-badge is-voided">${escapeHtml(t.lifecycle_voided || 'Аннулирован')}</span>`;
            }

            // Meta cell (date + payment · register)
            const subMetaParts = [escapeHtml(payMethod)];
            if (r.pos_serial) subMetaParts.push(highlightMatch(r.pos_serial, searchQueryTrimmed));
            const subMetaHtml = subMetaParts.join(' <span class="ledger-dot" aria-hidden="true">·</span> ');

            // Amount cell
            const amountHtml = closed
                ? `<span class="ledger-amount-main is-struck">${escapeHtml(window.formatCurrency(grossVal, currency, currentLang))}</span>`
                : isPartial
                    ? `<span class="ledger-amount-main">${escapeHtml(window.formatCurrency(netRevenueVal, currency, currentLang))}</span>
                       <span class="ledger-amount-delta">−${escapeHtml(window.formatCurrency(refundedVal, currency, currentLang))}</span>`
                    : `<span class="ledger-amount-main">${escapeHtml(window.formatCurrency(grossVal, currency, currentLang))}</span>`;

            // Actions cell
            const manageBtnHtml = !closed ? `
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

            const downloadBtnHtml = `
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
                    <a href="${verifyHref}" class="ledger-quick-btn btn-verify-receipt">
                        <i class="fa-solid fa-qrcode" aria-hidden="true"></i>
                        <span>${escapeHtml(t.ledger_action_verify || 'Проверить QR')}</span>
                    </a>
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
                    const vatPrefix = currentLang !== 'ru' ? 'VAT' : 'НДС';
                    unitSubParts.push(`${vatPrefix} ${escapeHtml(String(vatVal))}%`);
                }
                if (it.serial_number && String(it.serial_number).trim()) {
                    unitSubParts.unshift(`<span class="ledger-item-serial">S/N: ${highlightMatch(String(it.serial_number).trim(), searchQueryTrimmed)}</span>`);
                }
                const unitSubHtml = unitSubParts.length
                    ? `<span class="ledger-item-unit">${unitSubParts.join(' · ')}</span>`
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
                    ? ` · −${escapeHtml(window.formatCurrency(refundedVal, currency, currentLang))}`
                    : '';
                lifecycleMetaHtml = `
                    <div class="receipt-lifecycle-meta is-${escapeHtml(lc)}">
                        <span><strong>${escapeHtml(t[lcKeyMap[lc]] || '')}</strong>${changedStr ? ` · ${escapeHtml(changedStr)}` : ''}${refSumText}</span>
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
                    : `<span class="ledger-customer-email">—</span>`);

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
                            <span class="ledger-receipt-num" title="${escapeHtml(receiptNum)}">${highlightMatch(receiptNum, searchQueryTrimmed)}</span>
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

        gridEl.grid.innerHTML = `${headHtml}<div class="receipt-ledger-body">${rowsHtml}</div>`;
        if (typeof syncInspectorAfterRender === 'function') {
            syncInspectorAfterRender();
        }
    }

    const auth = await requireAuth();
    if (!auth) return;

    const { user, client } = auth;
    currentClient = client;

    const cachedShop = sessionStorage.getItem('current_shop');
    if (cachedShop) {
        try {
            const parsedShop = JSON.parse(cachedShop);
            if (parsedShop && parsedShop.owner_id === user.id) {
                currentShop = parsedShop;
            } else {
                sessionStorage.removeItem('current_shop');
                currentShop = null;
            }
        } catch (e) {
            logError('biz:parseCachedShop', e);
            currentShop = null;
        }
    }

    const views = {
        shop: document.getElementById('create-shop-view'),
        dashboard: document.getElementById('shop-dashboard-view')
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
            if (clientChipText) clientChipText.textContent = `${contactVal} · ${payText}`;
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

    const DRAFT_KEY = `biz-receipt-draft:${user.id}`;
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
            if (saved === 'phone' || saved === 'qr') return saved;
            return 'email';
        } catch (_) {
            return 'email';
        }
    }

    function saveShopContactMode(mode) {
        if (!currentShop?.id) return;
        try {
            const normalized = (mode === 'phone' || mode === 'qr') ? mode : 'email';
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
        contactMode = (mode === 'phone' || mode === 'qr') ? mode : 'email';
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
            if (isQr) {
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
            contactHintEl.classList.toggle('is-hidden', isQr);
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
        const items = readItemRows()
            .filter((it) => it.itemName || it.enteredPrice > 0 || it.unitPrice > 0)
            .map((it) => ({
                item_name: it.itemName,
                item_kind: it.itemKind || 'product',
                serial_number: it.serialNumber || '',
                qty: it.qty || 1,
                price: it.enteredPrice,
                vat_rate: it.vatRate,
                warranty_months: it.warrantyMonths,
                warranty_days: it.warrantyDays,
                discount: it.discount,
                category: it.category
            }));
        return {
            contact_mode: contactMode,
            email: contactMode === 'email' ? (fd.querySelector('[name="customer_email"]')?.value.trim() || '') : '',
            phone_country: (contactMode === 'phone' && phoneInput?.value.trim()) ? (phoneCountrySelect?.value || '') : '',
            phone_local: contactMode === 'phone' ? (phoneInput?.value.trim() || '') : '',
            payment: fd.querySelector('[name="payment_method"]').value || 'card',
            purchase_date: fd.querySelector('[name="purchase_date"]').value || '',
            pos_terminal_id: fd.querySelector('[name="pos_terminal_id"]')?.value || '',
            prices_incl_vat: isPricesInclVat(),
            items
        };
    }

    function draftEquals(a, b) {
        if ((a.contact_mode || 'email') !== (b.contact_mode || 'email')) return false;
        if ((a.email || '') !== (b.email || '')) return false;
        if ((a.phone_local || '') !== (b.phone_local || '')) return false;
        if ((a.phone_local || b.phone_local) && (a.phone_country || '') !== (b.phone_country || '')) return false;
        if ((a.payment || 'card') !== (b.payment || 'card')) return false;
        if ((a.pos_terminal_id || '') !== (b.pos_terminal_id || '')) return false;
        if (Boolean(a.prices_incl_vat) !== Boolean(b.prices_incl_vat)) return false;
        if ((a.purchase_date || '') && (a.purchase_date || '') !== (b.purchase_date || '')) return false;
        const ai = a.items || [];
        const bi = b.items || [];
        if (ai.length !== bi.length) return false;
        for (let i = 0; i < ai.length; i++) {
            const x = ai[i];
            const y = bi[i];
            if ((x.item_name || '') !== (y.item_name || '')) return false;
            if ((x.item_kind || 'product') !== (y.item_kind || 'product')) return false;
            if ((x.serial_number || '') !== (y.serial_number || '')) return false;
            if ((Number(x.qty) || 0) !== (Number(y.qty) || 0)) return false;
            if ((Number(x.price) || 0) !== (Number(y.price) || 0)) return false;
            if ((Number(x.vat_rate) || 0) !== (Number(y.vat_rate) || 0)) return false;
            if ((Number(x.discount) || 0) !== (Number(y.discount) || 0)) return false;
            if ((Number(x.warranty_months) || 0) !== (Number(y.warranty_months) || 0)) return false;
            if ((Number(x.warranty_days) || 0) !== (Number(y.warranty_days) || 0)) return false;
            if ((x.category || '') !== (y.category || '')) return false;
        }
        return true;
    }

    let loadedDraftBaseline = null;

    function isFormDirty() {
        const d = collectFormData();
        if (!d) return false;
        if (loadedDraftBaseline && draftEquals(d, loadedDraftBaseline)) return false;
        return draftHasContent(d);
    }

    function readDraft() {
        try {
            const raw = sessionStorage.getItem(DRAFT_KEY);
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
        try { sessionStorage.removeItem(DRAFT_KEY); } catch (e) { }
        syncDraftButton();
        expandClientSection();
    }

    function saveDraft() {
        try {
            const d = collectFormData();
            if (!draftHasContent(d)) {
                sessionStorage.removeItem(DRAFT_KEY);
                syncDraftButton();
                return 'empty';
            }
            sessionStorage.setItem(DRAFT_KEY, JSON.stringify(d));
            syncDraftButton();
            return 'saved';
        } catch (e) {
            return 'error';
        }
    }

    function draftHasContent(d) {
        if (!d) return false;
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
        loadSavedVatMode();
        const mode = (d.contact_mode === 'phone' || d.contact_mode === 'qr') ? d.contact_mode : 'email';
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
                row.querySelector('[data-field="qty"]').value = it.qty || 1;
                row.querySelector('[data-field="price"]').value = it.price ?? '';
                row.querySelector('[data-field="vat_rate"]').value = it.vat_rate ?? '';
                const wDays = Math.trunc(Number(it.warranty_days) || 0);
                const wMonths = it.warranty_months ?? '';
                if (wDays > 0) {
                    setRowWarrantyUnit(row, 'days');
                    row.querySelector('[data-field="warranty_months"]').value = String(wDays);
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
        if (input) input.max = norm === 'days' ? '3650' : '600';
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

    function syncVatModeLabels() {
        if (!itemsList) return;
        const incl = isPricesInclVat();
        const lang = bizLang();
        const t = bizT();
        const key = incl ? 'price_label_incl' : 'price_label';
        const fallback = incl
            ? (lang !== 'ru' ? 'Price (incl. VAT)' : 'Цена (с НДС)')
            : (lang !== 'ru' ? 'Price (excl. VAT)' : 'Цена (без НДС)');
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
            const enteredPrice = Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : 0;
            let vatRate = parseFloat(row.querySelector('[data-field="vat_rate"]').value);
            if (isNaN(vatRate) || vatRate < 0) vatRate = 0;
            if (vatRate > 100) vatRate = 100;
            const inclVat = isPricesInclVat();
            const unitPrice = (inclVat && vatRate > 0 && enteredPrice > 0)
                ? Math.round((enteredPrice / (1 + vatRate / 100)) * 10000) / 10000
                : enteredPrice;
            const warrantyUnit = row.querySelector('[data-field="warranty_unit"]')?.value === 'days' ? 'days' : 'months';
            let rawWarranty = parseInt(row.querySelector('[data-field="warranty_months"]').value, 10);
            if (isNaN(rawWarranty) || rawWarranty < 1) rawWarranty = 0;
            const warrantyDays = warrantyUnit === 'days' ? Math.min(3650, rawWarranty) : 0;
            const warrantyMonths = warrantyUnit === 'months' ? Math.min(600, rawWarranty) : 0;
            let discount = parseFloat(row.querySelector('[data-field="discount"]').value);
            if (isNaN(discount) || discount < 0) discount = 0;
            if (discount > 100) discount = 100;
            const category = (row.querySelector('[data-field="category"]').value || '').trim();
            const serialNumber = (row.querySelector('[data-field="serial_number"]')?.value || '').trim().slice(0, 80);

            let discountAmount, netTotal, vatAmount, grossTotal;
            if (inclVat && vatRate > 0 && enteredPrice > 0) {
                const baseGross = round2(qty * enteredPrice);
                const grossDiscount = round2(baseGross * (discount / 100));
                grossTotal = round2(baseGross - grossDiscount);
                netTotal = round2(grossTotal / (1 + vatRate / 100));
                vatAmount = round2(grossTotal - netTotal);
                discountAmount = round2(grossDiscount / (1 + vatRate / 100));
            } else {
                const baseTotal = round2(qty * unitPrice);
                discountAmount = round2(baseTotal * (discount / 100));
                netTotal = round2(baseTotal - discountAmount);
                vatAmount = round2(netTotal * (vatRate / 100));
                grossTotal = round2(netTotal + vatAmount);
            }

            return { itemName, itemKind, serialNumber, qty, enteredPrice, unitPrice, priceInclVat: inclVat, vatRate, warrantyMonths, warrantyDays, discount, category, discountAmount, netTotal, vatAmount, grossTotal, sortOrder: index };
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
        const gross = items.reduce((sum, it) => sum + it.grossTotal, 0);
        const totalStr = fmtMoney(gross);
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
                    const str = fmtMoney(it.grossTotal);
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
            const vat = items.reduce((s, it) => s + it.vatAmount, 0);
            const discTotal = items.reduce((s, it) => s + it.discountAmount, 0);
            const word = gj !== 'ru'
                ? (positions === 1 ? (t.units?.one || 'item') : (t.units?.many || 'items'))
                : (t.units
                    ? pluralRu(positions, t.units.one, t.units.few, t.units.many)
                    : pluralRu(positions, 'позиция', 'позиции', 'позиций'));
            const qWord = t.qty_word || (gj !== 'ru' ? 'pcs' : 'шт.');
            const discWord = t.discount_word || (gj !== 'ru' ? 'discount' : 'скидка');
            totalDetailEl.textContent = positions
                ? `${positions} ${word} · ${totalQty} ${qWord}${discTotal > 0 ? ` · ${discWord} −${fmtMoney(discTotal)}` : ''}`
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
        syncTerminalLivePreview(items, gross);
    }

    function syncTerminalLivePreview(items, gross) {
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
        const vat = (items || []).reduce((s, it) => s + (it.vatAmount || 0), 0);
        const net = Math.max(0, (gross || 0) - vat);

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
            metaEl.textContent = [modeLabel, payLabel].filter(Boolean).join(' · ');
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

        // Global shortcuts: Cmd/Ctrl+K -> search receipts; N -> open Create Receipt modal (works on EN & RU layouts)
        const isAnyModalVisible = () => Array.from(document.querySelectorAll('.modal-overlay')).some((el) => {
            if (el.classList.contains('is-hidden')) return false;
            const st = window.getComputedStyle(el);
            return st.display !== 'none' && st.visibility !== 'hidden' && parseFloat(st.opacity || '1') > 0;
        });

        document.addEventListener('keydown', (e) => {
            const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
            const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable;
            const modalOpen = isAnyModalVisible();

            if ((e.metaKey || e.ctrlKey) && (e.code === 'KeyK' || String(e.key).toLowerCase() === 'k')) {
                if (modalOpen) return;
                const searchInput = document.getElementById('receipt-search-input');
                if (!searchInput) return;
                e.preventDefault();
                const rect = searchInput.getBoundingClientRect();
                if (rect.top < 0 || rect.bottom > window.innerHeight) {
                    searchInput.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                }
                searchInput.focus({ preventScroll: true });
                searchInput.select?.();
                return;
            }

            if (!isTyping && !modalOpen && !e.metaKey && !e.ctrlKey && !e.altKey && (e.code === 'KeyN' || String(e.key).toLowerCase() === 'n')) {
                const openBtn = document.getElementById('open-create-receipt-btn');
                if (openBtn && !openBtn.disabled && openBtn.offsetParent !== null) {
                    e.preventDefault();
                    openBtn.click();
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
            btn.innerHTML = `<i class="fa-solid fa-trash"></i><span>${escapeHtml(lang !== 'ru' ? 'Delete?' : 'Удалить?')}</span>`;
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
        if (contactMode === 'qr') {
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
        const price = Number(priceRaw);
        const vatRaw = vatInput?.value.trim() || '';
        const vat = vatRaw === '' ? 0 : Number(vatRaw);
        const discountRaw = discountInput?.value.trim() || '';
        const discount = discountRaw === '' ? 0 : Number(discountRaw);
        const warrantyUnit = row.querySelector('[data-field="warranty_unit"]')?.value === 'days' ? 'days' : 'months';
        const maxWarranty = warrantyUnit === 'days' ? 3650 : 600;
        const warrantyRaw = warrantyInput?.value.trim() || '';
        const warranty = warrantyRaw === '' ? 0 : Number(warrantyRaw);

        let message = '';
        if (!name) {
            message = t.error_item_name || (isEn ? 'Enter a product name' : 'Укажите название товара');
        } else if (name.length > 200) {
            message = isEn ? 'Product name must be 200 characters or fewer' : 'Название товара не должно превышать 200 символов';
        } else if (qtyRaw === '' || !Number.isInteger(qty) || qty < 1 || qty > 10000) {
            message = qty > 10000
                ? (isEn ? 'Quantity cannot exceed 10,000' : 'Количество не может превышать 10 000')
                : (t.error_item_qty || (isEn ? 'Quantity must be a whole number of at least 1' : 'Количество должно быть целым числом не меньше 1'));
        } else if (priceRaw === '' || !Number.isFinite(price) || price < 0 || price > 10000000) {
            message = price > 10000000
                ? (isEn ? 'Price cannot exceed 10,000,000' : 'Цена не может превышать 10 000 000')
                : (t.error_item_price || (isEn ? 'Enter a valid price (0 or more)' : 'Укажите корректную цену (не меньше 0)'));
        } else if (!Number.isFinite(vat) || vat < 0 || vat > 100) {
            message = t.error_item_vat || (isEn ? 'Tax rate must be between 0 and 100%' : 'Ставка налога должна быть от 0 до 100%');
        } else if (!Number.isFinite(discount) || discount < 0 || discount > 100) {
            message = t.error_item_discount || (isEn ? 'Discount must be between 0 and 100%' : 'Скидка должна быть от 0 до 100%');
        } else if (!Number.isInteger(warranty) || warranty < 0 || warranty > maxWarranty) {
            message = warrantyUnit === 'days'
                ? (t.error_item_warranty_days || (isEn ? 'Warranty must be between 0 and 3650 days' : 'Гарантия должна быть целым числом от 0 до 3650 дн.'))
                : (t.error_item_warranty || (isEn ? 'Warranty must be between 0 and 600 months' : 'Гарантия должна быть целым числом от 0 до 600 мес.'));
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
        const base = t.issue_receipt_submit || (bizLang() !== 'ru' ? 'Issue Receipt' : 'Выписать чек');
        const gross = readItemRows().reduce((sum, it) => sum + it.grossTotal, 0);
        submitLabelEl.textContent = gross > 0 ? `${base} · ${fmtMoney(gross)}` : base;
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
            text: bizLang() !== 'ru' ? `Walk-in ${walkinNum} · Waiting…` : `Walk-in ${walkinNum} · Ждём скан…`,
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
            window.ValuonIsland?.done('walkin', curLang !== 'ru' ? `${num} claimed!` : `Чек ${num} получен!`);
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

    let successQrRenderSeq = 0;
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

        const title = lang !== 'ru' ? `Receipt ${num} — ${shopName}` : `Чек ${num} — ${shopName}`;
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

    function showSuccessScreen(receiptData) {
        haptic([12, 40, 18]);
        lastIssuedReceipt = receiptData;
        renderShopOnboarding();
        const t = bizT();
        const numEl = document.getElementById('receipt-success-number');
        const emailEl = document.getElementById('receipt-success-email');
        const paymentEl = document.getElementById('receipt-success-payment');
        const itemsCountEl = document.getElementById('receipt-success-items-count');
        const statusEl = document.getElementById('receipt-success-status');
        const totalEl = document.getElementById('receipt-success-total');
        const qrImg = document.getElementById('receipt-success-qr-img');
        const copyBtn = document.getElementById('success-copy-url-btn');
        const openBtn = document.getElementById('success-open-url-btn');

        if (numEl) numEl.textContent = receiptData.receipt_number ? `#RCP-${receiptData.receipt_number}` : `#${String(receiptData.id).slice(0, 8).toUpperCase()}`;
        if (emailEl) {
            const contactLines = getCustomerContactLines(receiptData);
            emailEl.textContent = '';
            if (contactLines.length === 0) {
                emailEl.textContent = receiptData.claim_token
                    ? (t.customer_qr_label || (bizLang() !== 'ru' ? 'Walk-in QR' : 'Выдача по QR'))
                    : (bizLang() !== 'ru' ? 'Not specified' : 'Не указан');
            } else {
                contactLines.forEach((line, idx) => {
                    const part = document.createElement('span');
                    if (idx > 0) part.className = 'success-contact-sub';
                    part.textContent = line;
                    emailEl.appendChild(part);
                });
                if (receiptData.email_sent) {
                    const sentBadge = document.createElement('span');
                    sentBadge.className = 'success-email-sent-badge';
                    const sentLabel = t.success_email_sent || (bizLang() !== 'ru' ? 'Sent to email' : 'Отправлено на email');
                    sentBadge.innerHTML = `<i class="fa-solid fa-paper-plane" aria-hidden="true"></i> ${escapeHtml(sentLabel)}`;
                    emailEl.appendChild(sentBadge);
                }
            }
        }
        if (paymentEl) {
            paymentEl.textContent = formatPaymentMethodLabel(receiptData.payment_method || 'card', t, bizLang());
        }
        if (itemsCountEl) {
            const items = receiptData.receipt_items || [];
            const count = Array.isArray(items) ? items.length : 1;
            itemsCountEl.textContent = bizLang() !== 'ru'
                ? (count === 1 ? '1 item' : `${count} items`)
                : `${count} ${pluralRu(count, 'позиция', 'позиции', 'позиций')}`;
        }
        if (statusEl) {
            const isWalkInPending = receiptData.status !== 'verified' && Boolean(receiptData.claim_token);
            statusEl.textContent = receiptData.status === 'verified'
                ? (t.status_verified || (bizLang() !== 'ru' ? 'Linked to Customer' : 'Привязан к клиенту'))
                : (isWalkInPending
                    ? (t.status_walkin_pending || (bizLang() !== 'ru' ? 'Awaiting QR scan' : 'Ожидает сканирования QR'))
                    : (t.status_pending || (bizLang() !== 'ru' ? 'Awaiting Registration' : 'Ожидает регистрации')));
            statusEl.className = 'receipt-success-status-value ' + (receiptData.status === 'verified' ? 'status-ok' : 'status-wait');
        }
        if (totalEl) totalEl.textContent = fmtMoney(receiptData.gross_total || 0);

        const qrCardEl = successScreen?.querySelector('.receipt-success-qr-card');
        const walkinLiveBadge = document.getElementById('receipt-walkin-live-badge');
        const walkinLiveText = document.getElementById('receipt-walkin-live-text');
        const walkinExpiryNote = document.getElementById('receipt-walkin-expiry-note');
        const isWalkInReceipt = Boolean(receiptData.claim_token && !receiptData.customer_user_id);
        qrCardEl?.classList.toggle('is-walkin-qr', isWalkInReceipt);
        watchWalkinClaim(receiptData, walkinLiveBadge, walkinLiveText, walkinExpiryNote, (claimedRow) => {
            if (statusEl) {
                statusEl.textContent = bizT().status_verified || (bizLang() !== 'ru' ? 'Linked to Customer' : 'Привязан к клиенту');
                statusEl.className = 'receipt-success-status-value status-ok is-status-flip';
                const statusRow = statusEl.closest('.receipt-success-row');
                if (statusRow) {
                    statusRow.classList.remove('is-live-flash');
                    void statusRow.offsetWidth;
                    statusRow.classList.add('is-live-flash');
                    setTimeout(() => statusRow.classList.remove('is-live-flash'), 1000);
                }
            }
            if (emailEl && claimedRow?.customer_email && !/@telegram\.valuon\.local$/i.test(claimedRow.customer_email)) {
                emailEl.textContent = claimedRow.customer_email;
            }
            if (currentShop?.id) {
                refreshDashboard(client, currentShop.id, stats, list).then(() => {
                    if (!receiptData?.id) return;
                    const rowEl = document.querySelector(`.receipt-ledger-item[data-receipt-id="${CSS.escape(String(receiptData.id))}"]`);
                    if (rowEl) {
                        rowEl.classList.add('is-live-flash');
                        setTimeout(() => rowEl.classList.remove('is-live-flash'), 1000);
                    }
                }).catch(() => {});
            }
        });

        try {
            const shareFallback = buildReceiptSharePayload(receiptData);
            let verifyUrl = shareFallback?.verifyUrl || null;
            if (!verifyUrl && receiptData.fiscal_hash) {
                const origin = (typeof window !== 'undefined' && window.location?.origin) ? window.location.origin : 'https://valuon.online';
                verifyUrl = `${origin}/verify.html#sig=${encodeURIComponent(receiptData.fiscal_hash)}`;
            }

            if (qrImg) {
                qrImg.removeAttribute('src');
            }
            const qrSeq = ++successQrRenderSeq;
            loadReceiptGenerator().then((rg) => {
                if (qrSeq !== successQrRenderSeq) return;
                rg.ensurePdfLibsLoaded().catch(() => {});
                const { data: qrData } = rg.buildQrPayload({
                    ...receiptData,
                    tax_id: currentShop?.tax_id,
                    shop_id: receiptData.shop_id || currentShop?.id
                });
                if (qrImg && qrData) {
                    const renderQr = () => {
                        if (qrSeq !== successQrRenderSeq) return;
                        const qrDataUrl = rg.generateQRDataURL(qrData, 220);
                        if (qrDataUrl) qrImg.src = qrDataUrl;
                    };
                    if (typeof qrcode !== 'undefined') {
                        renderQr();
                    } else {
                        rg.ensureQrLibLoaded().then(renderQr).catch(() => {});
                    }
                }
            }).catch(() => {});

            if (openBtn) {
                // Merchant preview button must NOT include claim_token so the cashier doesn't accidentally claim the buyer's walk-in receipt.
                const previewFallback = receiptData.fiscal_hash
                    ? `${window.location.origin}/verify.html#sig=${encodeURIComponent(receiptData.fiscal_hash)}`
                    : null;
                const openUrl = buildReceiptVerifyUrl(receiptData, { includeClaim: false }) || previewFallback;
                if (openUrl) {
                    openBtn.href = openUrl;
                    openBtn.classList.remove('is-hidden');
                } else {
                    openBtn.classList.add('is-hidden');
                }
            }

            if (copyBtn) {
                if (verifyUrl) {
                    copyBtn.classList.remove('is-hidden');
                    copyBtn.dataset.url = verifyUrl;
                } else {
                    copyBtn.classList.add('is-hidden');
                }
            }

            const sharePayload = buildReceiptSharePayload(receiptData);
            const shareBtn = document.getElementById('success-share-btn');
            const waBtn = document.getElementById('success-wa-btn');
            const tgBtn = document.getElementById('success-tg-btn');
            if (shareBtn) {
                if (sharePayload && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
                    shareBtn.classList.remove('is-hidden');
                } else {
                    shareBtn.classList.add('is-hidden');
                }
            }
            if (waBtn) {
                if (sharePayload) {
                    waBtn.href = sharePayload.waUrl;
                    waBtn.classList.remove('is-hidden');
                } else {
                    waBtn.classList.add('is-hidden');
                }
            }
            if (tgBtn) {
                if (sharePayload) {
                    tgBtn.href = sharePayload.tgUrl;
                    tgBtn.classList.remove('is-hidden');
                } else {
                    tgBtn.classList.add('is-hidden');
                }
            }
        } catch (qrErr) {
            logError('biz:showSuccessScreen:qr', qrErr);
        }

        const prefersReduced = typeof window !== 'undefined'
            && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        const modalContent = modal.el?.querySelector('.modal-content');

        const morphHeight = (swapFn) => {
            if (!modalContent || prefersReduced) {
                swapFn();
                return;
            }
            const startH = modalContent.getBoundingClientRect().height;
            modalContent.classList.remove('is-morphing-height');
            modalContent.style.height = '';
            swapFn();
            const endH = modalContent.getBoundingClientRect().height;
            if (Math.abs(endH - startH) < 2) return;

            modalContent.style.height = `${startH}px`;
            void modalContent.offsetHeight;
            modalContent.classList.add('is-morphing-height');
            modalContent.style.height = `${endH}px`;

            let cleaned = false;
            const cleanup = () => {
                if (cleaned) return;
                cleaned = true;
                modalContent.classList.remove('is-morphing-height');
                modalContent.style.height = '';
            };
            modalContent.addEventListener('transitionend', (ev) => {
                if (ev.target === modalContent && ev.propertyName === 'height') cleanup();
            }, { once: true });
            setTimeout(cleanup, 360);
        };

        const revealSuccess = () => {
            morphHeight(() => {
                if (modalBody) {
                    modalBody.classList.remove('is-exiting', 'is-entering');
                    modalBody.classList.add('is-hidden');
                }
                document.getElementById('header-save-draft-btn')?.classList.add('is-hidden');
                if (successScreen) {
                    successScreen.classList.remove('is-hidden', 'is-exiting', 'is-visible');
                    void successScreen.offsetWidth;
                    successScreen.classList.add('is-visible');
                    if (modalContent) modalContent.scrollTop = 0;
                    successScreen.scrollTop = 0;
                }
            });
            successScreen?.querySelector('#success-download-btn')?.focus({ preventScroll: true });
        };

        if (modalBody && !modalBody.classList.contains('is-hidden') && !prefersReduced) {
            modalBody.classList.remove('is-entering');
            modalBody.classList.add('is-exiting');
            setTimeout(revealSuccess, 165);
        } else {
            revealSuccess();
        }
    }

    function hideSuccessScreen({ instant = true, onSwap = null } = {}) {
        const prefersReduced = typeof window !== 'undefined'
            && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        const modalContent = modal.el?.querySelector('.modal-content');

        const doReset = () => {
            cleanupWalkinClaimChannel();
            document.getElementById('receipt-walkin-live-badge')?.classList.add('is-hidden');
            document.getElementById('receipt-walkin-live-badge')?.classList.remove('is-claimed');
            document.getElementById('receipt-walkin-expiry-note')?.classList.add('is-hidden');
            successScreen?.querySelector('.receipt-success-qr-card')?.classList.remove('is-walkin-qr');
            successScreen?.classList.add('is-hidden');
            successScreen?.classList.remove('is-visible', 'is-exiting');
            if (modalBody) {
                modalBody.classList.remove('is-hidden', 'is-exiting');
                if (!instant && !prefersReduced) {
                    modalBody.classList.remove('is-entering');
                    void modalBody.offsetWidth;
                    modalBody.classList.add('is-entering');
                    setTimeout(() => modalBody.classList.remove('is-entering'), 320);
                }
            }
            document.getElementById('header-save-draft-btn')?.classList.remove('is-hidden');
            expandClientSection();

            const qrImg = document.getElementById('receipt-success-qr-img');
            if (qrImg) qrImg.removeAttribute('src');

            const copyBtn = document.getElementById('success-copy-url-btn');
            if (copyBtn) {
                delete copyBtn.dataset.url;
                copyBtn.classList.remove('copied');
                const labelEl = document.getElementById('success-copy-url-label');
                const iconEl = copyBtn.querySelector('i');
                const t = bizT();
                if (labelEl) labelEl.textContent = t.success_copy_link || (bizLang() !== 'ru' ? 'Copy' : 'Копировать');
                if (iconEl) iconEl.className = 'fa-solid fa-copy';
            }

            const openBtn = document.getElementById('success-open-url-btn');
            if (openBtn) openBtn.href = '#';
            const waBtn = document.getElementById('success-wa-btn');
            if (waBtn) { waBtn.href = '#'; waBtn.classList.add('is-hidden'); }
            const tgBtn = document.getElementById('success-tg-btn');
            if (tgBtn) { tgBtn.href = '#'; tgBtn.classList.add('is-hidden'); }
            document.getElementById('success-share-btn')?.classList.add('is-hidden');

            if (typeof onSwap === 'function') onSwap();
        };

        if (instant || prefersReduced || !successScreen || successScreen.classList.contains('is-hidden')) {
            doReset();
            return;
        }

        successScreen.classList.add('is-exiting');
        setTimeout(() => {
            if (!modalContent) {
                doReset();
                return;
            }
            const startH = modalContent.getBoundingClientRect().height;
            modalContent.classList.remove('is-morphing-height');
            modalContent.style.height = '';
            doReset();
            const endH = modalContent.getBoundingClientRect().height;
            if (Math.abs(endH - startH) < 2) return;

            modalContent.style.height = `${startH}px`;
            void modalContent.offsetHeight;
            modalContent.classList.add('is-morphing-height');
            modalContent.style.height = `${endH}px`;

            let cleaned = false;
            const cleanup = () => {
                if (cleaned) return;
                cleaned = true;
                modalContent.classList.remove('is-morphing-height');
                modalContent.style.height = '';
            };
            modalContent.addEventListener('transitionend', (ev) => {
                if (ev.target === modalContent && ev.propertyName === 'height') cleanup();
            }, { once: true });
            setTimeout(cleanup, 360);
        }, 165);
    }

    document.getElementById('success-share-btn')?.addEventListener('click', () => {
        if (lastIssuedReceipt) {
            shareReceiptViaSystemOrCopy(lastIssuedReceipt);
            markOnboardingStep('shared');
        }
    });

    document.getElementById('success-tg-btn')?.addEventListener('click', () => {
        markOnboardingStep('shared');
    });

    document.getElementById('success-wa-btn')?.addEventListener('click', () => {
        markOnboardingStep('shared');
    });

    document.getElementById('success-open-url-btn')?.addEventListener('click', () => {
        markOnboardingStep('verified');
    });

    let copyUrlResetTimer = null;
    let copyUrlOriginalLabel = null;

    document.getElementById('success-copy-url-btn')?.addEventListener('click', async (e) => {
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
            morphCopyButton(btn, 1800);
            const labelEl = document.getElementById('success-copy-url-label');
            if (labelEl && copyUrlOriginalLabel === null) {
                copyUrlOriginalLabel = labelEl.textContent;
            }
            const t = bizT();
            const copiedText = t.success_link_copied || (bizLang() !== 'ru' ? 'Copied!' : 'Скопировано!');
            if (labelEl) labelEl.textContent = copiedText;
            btn.classList.add('copied');

            if (typeof window.showToast === 'function') {
                window.showToast(bizLang() !== 'ru' ? 'Receipt link copied!' : 'Ссылка на чек скопирована!', 'success');
            }
            markOnboardingStep('shared');

            if (copyUrlResetTimer) clearTimeout(copyUrlResetTimer);
            copyUrlResetTimer = setTimeout(() => {
                copyUrlResetTimer = null;
                if (labelEl && copyUrlOriginalLabel !== null) {
                    labelEl.textContent = copyUrlOriginalLabel;
                }
                copyUrlOriginalLabel = null;
                btn.classList.remove('copied');
            }, 2000);
        } catch (err) {
            logError('biz:copyVerifyUrl', err);
        }
    });

    document.getElementById('receipt-success-qr-box')?.addEventListener('click', () => {
        const qrImg = document.getElementById('receipt-success-qr-img');
        const numText = document.getElementById('receipt-success-number')?.textContent?.trim() || '';
        if (qrImg?.src) {
            openQrFullscreen(qrImg.src, numText);
        }
    });

    async function handleDownloadBizPdf(btn, receipt, shop) {
        if (!receipt || !shop) return;
        if (btn?.disabled) return;
        const origHtml = btn ? btn.innerHTML : '';
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';
        }
        try {
            const { downloadReceiptPDF } = await loadReceiptGenerator();
            await downloadReceiptPDF(receipt, shop);
        } catch (err) {
            logError('biz:downloadPdf', err);
            const errLang = (window.getValuonLang ? window.getValuonLang() : 'en');
            window.showToast(
                errLang !== 'ru' ? 'Failed to generate receipt PDF' : 'Не удалось сформировать PDF чека',
                'error'
            );
        } finally {
            if (btn) {
                btn.innerHTML = origHtml;
                btn.disabled = false;
            }
        }
    }

    document.getElementById('success-download-btn')?.addEventListener('click', async (e) => {
        await handleDownloadBizPdf(e.currentTarget, lastIssuedReceipt, currentShop);
        markOnboardingStep('shared');
    });
    document.getElementById('success-new-btn')?.addEventListener('click', () => {
        // Сбрасываем подпись кнопки самым первым действием — до того, как
        // что-либо ниже потенциально может выбросить исключение и оборвать
        // остальной сброс формы, оставив старую сумму на экране.
        const resetSubmitLabel = () => {
            if (!submitLabelEl) return;
            const t = bizT();
            submitLabelEl.textContent = t.issue_receipt_submit || (bizLang() !== 'ru' ? 'Issue Receipt' : 'Выписать чек');
        };
        resetSubmitLabel();

        hideSuccessScreen({
            instant: false,
            onSwap: () => {
                try {
                    clearDraft();
                    clearAllValidationState();
                    forms.receipt?.reset();
                    renderPosSelect();
                    resetItemRows();
                    if (phoneInput) phoneInput.value = '';
                    ensureBizPhoneSelect(getDefaultBizCountry());
                    setContactMode(getSavedShopContactMode(), { instant: true });
                    const dateInput = forms.receipt?.querySelector('[name="purchase_date"]');
                    if (dateInput) {
                        dateInput.value = defaultDateString();
                        if (dateInput._cdp) dateInput._cdp.syncDisplay();
                        baselineDate = dateInput.value;
                    }
                    updateTotalPreview();
                } catch (err) {
                    console.error('Не удалось полностью сбросить форму для нового чека:', err);
                }

                resetSubmitLabel();
                requestAnimationFrame(resetSubmitLabel);
                if (window.innerWidth > 768) {
                    if (contactMode === 'phone') {
                        phoneInput?.focus();
                    } else {
                        emailInput?.focus();
                    }
                }
            },
        });
    });
    document.getElementById('success-done-btn')?.addEventListener('click', () => {
        // Раньше здесь сразу вызывался hideSuccessScreen() — экран успеха
        // мгновенно (без анимации) сменялся пустой формой чека, и уже ПОСЛЕ
        // этого стартовала анимация закрытия самой модалки — визуально
        // получалось, будто закрывается что-то одно, а потом ещё и вся
        // модалка поверх. forceClose() сам скрывает экран успеха внутри
        // своего таймаута — уже ПОСЛЕ того, как модалка спрячется — так что
        // пользователь видит один плавный уход модалки с текстом
        // "Чек выписан!", а не подмену контента перед закрытием.
        forceClose();
    });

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

    function updateShopInfo(shop) {
        const nameEl = document.getElementById('display-shop-name');
        const vatEl = document.getElementById('display-tax-id');
        const addrEl = document.getElementById('display-address');
        const countryEl = document.getElementById('display-country');
        const uiLang = (window.getValuonLang ? window.getValuonLang() : 'en');

        if (nameEl) nameEl.textContent = shop.shop_name || 'Без названия';
        if (vatEl) vatEl.textContent = shop.tax_id || '—';
        if (addrEl) addrEl.textContent = shop.address || '—';
        if (countryEl) {
            const cName = typeof window.countryName === 'function' ? window.countryName(shop.country, uiLang) : (shop.country || '—');
            countryEl.textContent = shop.country ? cName : '—';
        }
        const currencyEl = document.getElementById('display-currency');
        if (currencyEl) {
            currencyEl.textContent = shop.currency
                ? `${window.currencySymbol(shop.currency)} ${shop.currency}`
                : '—';
        }
        const phoneWrap = document.getElementById('display-contact-phone-wrap');
        const phoneEl = document.getElementById('display-contact-phone');
        if (phoneWrap && phoneEl) {
            const rawPhone = String(shop.contact_phone || '').trim();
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
            const rawEmail = String(shop.contact_email || '').trim();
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
    const deleteTerminalModal = document.getElementById('delete-terminal-modal');
    let terminalsDeleteCleanup = null;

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

    async function loadTerminals(shopId) {
        if (!shopId) return;
        try {
            const { data, error } = await client
                .from('pos_terminals')
                .select('id, name, serial_number, model, location, is_active, created_at')
                .eq('shop_id', shopId)
                .order('created_at', { ascending: true });
            if (error) throw error;
            currentTerminals = data || [];
        } catch (e) {
            logError('biz:loadTerminals', e);
            currentTerminals = [];
        }
        renderTerminalsWidget();
        renderPosSelect();
        renderPosFilterSelect();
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
        for (const term of currentTerminals) {
            const opt = document.createElement('option');
            opt.value = term.id;
            opt.textContent = term.serial_number ? `${term.name} (${term.serial_number})` : term.name;
            posSelect.appendChild(opt);
        }
        if (prevVal && currentTerminals.some((x) => x.id === prevVal)) {
            posSelect.value = prevVal;
        } else {
            posSelect.value = '';
            receiptPosFilter = '';
        }
        if (posGroup) {
            posGroup.style.display = currentTerminals.length > 0 ? '' : 'none';
        }
        if (typeof CustomSelect !== 'undefined') {
            if (posSelect._cs) posSelect._cs.refresh();
            else if (posGroup) CustomSelect.init(posGroup);
        }
    }

    function renderTerminalsWidget() {
        if (!terminalsCountLabel) return;
        const activeCount = currentTerminals.filter((t) => t.is_active !== false).length;
        terminalsCountLabel.textContent = terminalCountText(activeCount);
    }

    function renderTerminalsList() {
        if (!terminalsListEl) return;
        const t = bizT();
        if (currentTerminals.length === 0) {
            terminalsListEl.innerHTML = '';
            if (noTerminalsMsg) noTerminalsMsg.style.display = 'block';
            return;
        }
        if (noTerminalsMsg) noTerminalsMsg.style.display = 'none';

        terminalsListEl.innerHTML = currentTerminals.map((term) => {
            const metaParts = [];
            if (term.model) metaParts.push(term.model);
            if (term.location) metaParts.push(term.location);
            const statusText = term.is_active
                ? (t.terminal_active || 'Активна')
                : (t.terminal_inactive || 'Деактивирована');
            return `
                <div class="terminal-card${term.is_active ? '' : ' is-inactive'}">
                    <div class="terminal-card-icon"><i class="fa-solid fa-cash-register"></i></div>
                    <div class="terminal-card-info">
                        <div class="terminal-card-top">
                            <strong class="terminal-card-name">${escapeHtml(term.name)}</strong>
                            <span class="terminal-badge ${term.is_active ? 'is-active' : 'is-inactive'}">${escapeHtml(statusText)}</span>
                        </div>
                        <span class="terminal-card-serial">S/N: ${escapeHtml(term.serial_number)}</span>
                        ${metaParts.length ? `<span class="terminal-card-meta">${escapeHtml(metaParts.join(' · '))}</span>` : ''}
                    </div>
                    ${term.is_active !== false ? `<button type="button" class="btn-action delete btn-delete-terminal" data-id="${escapeHtml(term.id)}"
                        data-i18n-title="delete_terminal_title" title="${escapeHtml(t.delete_terminal_title || 'Удалить аппарат')}">
                        <i class="fa-solid fa-trash"></i>
                    </button>` : ''}
                </div>`;
        }).join('');

        terminalsListEl.querySelectorAll('.btn-delete-terminal').forEach((btn) => {
            btn.addEventListener('click', () => openDeleteTerminalModal(btn.dataset.id));
        });
    }

    const POS_STORAGE_PREFIX = 'valuon-biz-pos:';

    function getSavedPosTerminalId() {
        if (!currentShop?.id) return '';
        try {
            return localStorage.getItem(`${POS_STORAGE_PREFIX}${currentShop.id}`) || '';
        } catch (_) {
            return '';
        }
    }

    function savePosTerminalId(id) {
        if (!currentShop?.id) return;
        try {
            if (id) localStorage.setItem(`${POS_STORAGE_PREFIX}${currentShop.id}`, String(id));
            else localStorage.removeItem(`${POS_STORAGE_PREFIX}${currentShop.id}`);
        } catch (_) { /* ignore storage restrictions */ }
    }

    if (posSelect) {
        posSelect.addEventListener('change', () => {
            savePosTerminalId(posSelect.value);
        });
    }

    function renderPosSelect(preferredId) {
        if (!posSelect) return;
        const t = bizT();
        const active = currentTerminals.filter((term) => term.is_active);
        const savedId = getSavedPosTerminalId();
        let targetValue;
        if (preferredId !== undefined) {
            targetValue = String(preferredId || '');
        } else {
            const currentVal = posSelect.value;
            targetValue = (currentVal && active.some((term) => String(term.id) === currentVal))
                ? currentVal
                : savedId;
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

    function openTerminalForm() {
        if (!terminalFormModal) return;
        terminalForm?.reset();
        terminalFormModal.querySelectorAll('.input-group').forEach((grp) => grp.classList.remove('is-invalid'));
        terminalFormModal.querySelectorAll('[data-terminal-error]').forEach((el) => { el.textContent = ''; });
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
        terminalsModal?.querySelector('.modal-content')?.classList.remove('is-stacked-behind');
        if (deleteTerminalModal?.classList.contains('is-hidden')) return;
        document.getElementById('cancel-delete-terminal-btn')?.click();
    }

    function validateTerminalForm() {
        const t = bizT();
        const nameEl = terminalForm?.querySelector('[name="name"]');
        const serialEl = terminalForm?.querySelector('[name="serial_number"]');
        const errName = terminalForm?.querySelector('[data-terminal-error="name"]');
        const errSerial = terminalForm?.querySelector('[data-terminal-error="serial"]');
        let ok = true;

        if (!nameEl?.value.trim()) {
            setFieldError(nameEl?.closest('.input-group'), errName,
                t.terminal_required_name || (bizLang() !== 'ru' ? 'Enter a register name' : 'Укажите название аппарата'));
            ok = false;
        } else {
            setFieldError(nameEl?.closest('.input-group'), errName, '');
        }

        if (!serialEl?.value.trim()) {
            setFieldError(serialEl?.closest('.input-group'), errSerial,
                t.terminal_required_serial || (bizLang() !== 'ru' ? 'Enter a serial number' : 'Укажите серийный номер'));
            ok = false;
        } else {
            setFieldError(serialEl?.closest('.input-group'), errSerial, '');
        }

        return ok;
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
            const { data, error } = await client
                .from('pos_terminals')
                .insert([{
                    shop_id: currentShop.id,
                    name: String(fd.get('name') || '').trim(),
                    serial_number: String(fd.get('serial_number') || '').trim(),
                    model: String(fd.get('model') || '').trim() || null,
                    location: String(fd.get('location') || '').trim() || null
                }])
                .select('id, name, serial_number, model, location, is_active, created_at')
                .single();

            if (error) {
                if (error.code === '23505') {
                    const serialEl = terminalForm.querySelector('[name="serial_number"]');
                    const grp = serialEl?.closest('.input-group');
                    const errEl = terminalForm.querySelector('[data-terminal-error="serial"]');
                    setFieldError(grp, errEl,
                        t.terminal_duplicate_serial || 'Аппарат с таким серийным номером уже существует');
                } else {
                    logError('biz:createTerminal', error);
                    window.showToast(
                        t.terminal_save_error || (bizLang() !== 'ru' ? 'Failed to add cash register' : 'Ошибка добавления кассового аппарата'),
                        'error'
                    );
                }
                return;
            }

            currentTerminals.push(data);
            renderTerminalsWidget();
            renderTerminalsList();
            renderPosSelect();
            closeTerminalForm();
            window.showToast(t.terminal_saved || 'Кассовый аппарат добавлен', 'success');
        } catch (err) {
            logError('biz:createTerminalCatch', err);
            window.showToast(
                t.terminal_save_error || (bizLang() !== 'ru' ? 'Failed to add cash register' : 'Ошибка добавления кассового аппарата'),
                'error'
            );
        } finally {
            btn.disabled = false;
            btn.innerHTML = originalHTML;
        }
    });

    function openDeleteTerminalModal(terminalId) {
        if (!deleteTerminalModal || !currentShop) return;
        if (terminalsDeleteCleanup) terminalsDeleteCleanup();
        const t = bizT();
        const confirmBtn = document.getElementById('confirm-delete-terminal-btn');
        const cancelBtn = document.getElementById('cancel-delete-terminal-btn');
        terminalsModal?.querySelector('.modal-content')?.classList.add('is-stacked-behind');
        deleteTerminalModal.classList.remove('is-hidden');
        document.documentElement.classList.add('modal-open');

        confirmBtn.disabled = false;
        confirmBtn.innerHTML = `<i class="fa-solid fa-trash"></i> ${t.delete_btn || 'Удалить'}`;

        const handleConfirm = async () => {
            if (confirmBtn.disabled) return;
            confirmBtn.disabled = true;
            confirmBtn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i>';
            try {
                const { error } = await client
                    .from('pos_terminals')
                    .delete()
                    .eq('id', terminalId)
                    .eq('shop_id', currentShop.id);

                if (error) {
                    if (error.code === '23503') {
                        const { error: deactErr } = await client
                            .from('pos_terminals')
                            .update({ is_active: false })
                            .eq('id', terminalId)
                            .eq('shop_id', currentShop.id);
                        if (deactErr) throw deactErr;
                        const term = currentTerminals.find((x) => x.id === terminalId);
                        if (term) term.is_active = false;
                        window.showToast(
                            t.terminal_in_use_deactivated || 'Касса используется в чеках — она деактивирована',
                            'warning'
                        );
                    } else {
                        throw error;
                    }
                } else {
                    currentTerminals = currentTerminals.filter((x) => x.id !== terminalId);
                    window.showToast(t.terminal_deleted || 'Кассовый аппарат удалён', 'success');
                }

                renderTerminalsWidget();
                renderTerminalsList();
                renderPosSelect();
                handleCancel();
            } catch (e) {
                logError('biz:deleteTerminal', e);
                window.showToast(
                    t.terminal_delete_error || (bizLang() !== 'ru' ? 'Error deleting register' : 'Ошибка при удалении аппарата'),
                    'error'
                );
                confirmBtn.disabled = false;
                confirmBtn.innerHTML = `<i class="fa-solid fa-trash"></i> ${t.delete_btn || 'Удалить'}`;
            }
        };

        const handleCancel = () => {
            terminalsModal?.querySelector('.modal-content')?.classList.remove('is-stacked-behind');
            if (deleteTerminalModal.classList.contains('closing')) return;
            deleteTerminalModal.classList.add('closing');
            setTimeout(() => {
                deleteTerminalModal.classList.add('is-hidden');
                deleteTerminalModal.classList.remove('closing');
                syncBodyModalLock();
                cleanup();
            }, 200);
        };

        const handleOutside = (e) => {
            if (e.target === deleteTerminalModal || e.target.classList.contains('modal-backdrop')) handleCancel();
        };

        const cleanup = () => {
            confirmBtn.removeEventListener('click', handleConfirm);
            cancelBtn.removeEventListener('click', handleCancel);
            deleteTerminalModal.removeEventListener('click', handleOutside);
            terminalsDeleteCleanup = null;
        };

        confirmBtn.addEventListener('click', handleConfirm);
        cancelBtn.addEventListener('click', handleCancel);
        deleteTerminalModal.addEventListener('click', handleOutside);
        terminalsDeleteCleanup = cleanup;
    }

    document.getElementById('open-terminals-btn')?.addEventListener('click', openTerminalsModal);
    document.getElementById('close-terminals-modal')?.addEventListener('click', closeTerminalsModal);
    document.getElementById('add-terminal-btn')?.addEventListener('click', openTerminalForm);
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
    attachModalA11y(terminalFormModal, { mode: 'hidden', onClose: () => closeTerminalForm() });
    attachModalA11y(deleteTerminalModal, { mode: 'hidden', onClose: () => closeDeleteTerminalModal() });

    // === Product Catalog (Assortment) + Receipt Autocomplete + Multi-select Picker ===
    const catalogModal = document.getElementById('catalog-modal');
    const catalogListEl = document.getElementById('catalog-list');
    const catalogEmptyEl = document.getElementById('no-catalog-msg');
    const catalogSearchInput = document.getElementById('catalog-search-input');
    const catalogSearchClear = document.getElementById('catalog-search-clear');
    const catalogKindChipsEl = document.getElementById('catalog-kind-chips');
    const catalogCategoryChipsEl = document.getElementById('catalog-category-chips');
    const productKindToggle = document.getElementById('product-kind-toggle');
    const productKindInput = document.getElementById('product-kind-input');
    let catalogKindFilter = 'all';
    const importCatalogBtn = document.getElementById('import-catalog-from-receipts-btn');

    const productFormModal = document.getElementById('product-form-modal');
    const productForm = document.getElementById('product-form');
    const productFormTitle = document.getElementById('product-form-title');
    const productNameInput = document.getElementById('product-name-input');
    const productPriceInput = document.getElementById('product-price-input');
    const productPriceCurrency = document.getElementById('product-price-currency');
    const productVatInput = document.getElementById('product-vat-input');
    const productWarrantyInput = document.getElementById('product-warranty-input');
    const productWarrantyPresets = document.getElementById('product-warranty-presets');
    const productCategorySelect = document.getElementById('product-category-select');
    const productSkuInput = document.getElementById('product-sku-input');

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
    let editingProductId = null;
    let catalogSearchQuery = '';
    let catalogCategoryFilter = 'all';
    let pickerSearchQuery = '';
    let pickerKindFilter = 'all';
    let pickerCategoryFilter = 'all';
    let pickerQuantities = new Map();
    let productSubmitting = false;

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

    function refreshProductCategorySelect(kind) {
        if (!productCategorySelect) return;
        const resolvedKind = kind || (productKindInput?.value === 'service' ? 'service' : 'product');
        renderItemCategoryOptions(productCategorySelect, resolvedKind);
        if (productCategorySelect._cs) productCategorySelect._cs.refresh();
        else if (typeof CustomSelect !== 'undefined' && productFormModal) CustomSelect.init(productFormModal);
    }

    function setProductFormKind(rawKind, { animate = false, keepCategory = false } = {}) {
        const kind = rawKind === 'service' ? 'service' : 'product';
        const t = bizT();
        const lang = bizLang();
        if (productKindInput) productKindInput.value = kind;
        if (productKindToggle) productKindToggle.dataset.kind = kind;
        productKindToggle?.querySelectorAll('.item-kind-btn').forEach((btn) => {
            const active = btn.dataset.kind === kind;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        if (productFormTitle) {
            if (editingProductId) {
                productFormTitle.textContent = kind === 'service'
                    ? (t.service_form_title_edit || (lang !== 'ru' ? 'Edit Service' : 'Редактировать услугу'))
                    : (t.product_form_title_edit || (lang !== 'ru' ? 'Edit Product' : 'Редактировать товар'));
            } else {
                productFormTitle.textContent = kind === 'service'
                    ? (t.service_form_title_new || (lang !== 'ru' ? 'New Service' : 'Новая услуга'))
                    : (t.product_form_title_new || (lang !== 'ru' ? 'New Product' : 'Новый товар'));
            }
        }
        const formHeadingIcon = productFormModal?.querySelector('.modal-heading-icon i');
        if (formHeadingIcon) {
            formHeadingIcon.className = kind === 'service' ? 'fa-solid fa-screwdriver-wrench' : 'fa-solid fa-box';
        }
        const nameLabel = productForm?.querySelector('label[for="product-name-input"]');
        if (nameLabel) {
            nameLabel.setAttribute('data-i18n', kind === 'service' ? 'kind_service' : 'product_name_label');
            nameLabel.textContent = kind === 'service'
                ? (t.kind_service || (lang !== 'ru' ? 'Service' : 'Услуга'))
                : (t.product_name_label || (lang !== 'ru' ? 'Product Name' : 'Название товара'));
        }
        if (productNameInput) {
            productNameInput.setAttribute('data-i18n-placeholder', kind === 'service' ? 'service_name_placeholder' : 'product_name_placeholder');
            productNameInput.placeholder = kind === 'service'
                ? (t.service_name_placeholder || (lang !== 'ru' ? 'iPhone 15 Pro Screen Replacement' : 'Замена экрана iPhone 15 Pro'))
                : (t.product_name_placeholder || 'iPhone 16 Pro 256GB');
        }
        const warLabel = productForm?.querySelector('label[for="product-warranty-input"]');
        if (warLabel) {
            warLabel.setAttribute('data-i18n', kind === 'service' ? 'service_warranty_label' : 'warranty_months_label');
            warLabel.textContent = kind === 'service'
                ? (t.service_warranty_label || (lang !== 'ru' ? 'Work warranty (mo.)' : 'Гарантия на работу (мес.)'))
                : (t.warranty_months_label || (lang !== 'ru' ? 'Warranty, months' : 'Гарантия, мес.'));
        }
        const skuLabel = productForm?.querySelector('label[for="product-sku-input"]');
        if (skuLabel) {
            skuLabel.setAttribute('data-i18n', kind === 'service' ? 'service_sku_label' : 'product_sku_label');
            skuLabel.textContent = kind === 'service'
                ? (t.service_sku_label || (lang !== 'ru' ? 'Service code (optional)' : 'Код услуги (необязательно)'))
                : (t.product_sku_label || (lang !== 'ru' ? 'SKU (optional)' : 'Артикул / SKU (необязательно)'));
        }
        if (productWarrantyPresets) {
            const presets = kind === 'service'
                ? [{ v: 0, u: 'months' }, { v: 14, u: 'days' }, { v: 30, u: 'days' }, { v: 3, u: 'months' }, { v: 6, u: 'months' }, { v: 12, u: 'months' }]
                : [{ v: 0, u: 'months' }, { v: 14, u: 'days' }, { v: 30, u: 'days' }, { v: 6, u: 'months' }, { v: 12, u: 'months' }, { v: 24, u: 'months' }, { v: 36, u: 'months' }];
            const unitM = t.unit_m || (lang !== 'ru' ? 'm' : 'м');
            const unitD = t.unit_d || (lang !== 'ru' ? 'd' : 'д');
            productWarrantyPresets.innerHTML = presets.map((p, idx) => {
                const attr = p.u === 'days' ? `data-days="${p.v}" data-unit="days"` : `data-months="${p.v}" data-unit="months"`;
                const label = p.v === 0 ? '0' : `${p.v}${p.u === 'days' ? unitD : unitM}`;
                return `<button type="button" class="warranty-chip${animate ? ' is-popping' : ''}"${animate ? ` style="animation-delay:${idx * 24}ms"` : ''} ${attr}>${label}</button>`;
            }).join('');
            syncProductWarrantyChips();
        }
        const prevCat = keepCategory && productCategorySelect ? productCategorySelect.value : '';
        refreshProductCategorySelect(kind);
        if (keepCategory && prevCat && productCategorySelect) {
            productCategorySelect.value = prevCat;
            if (productCategorySelect._cs) productCategorySelect._cs.refresh();
        }
    }

    productKindToggle?.addEventListener('click', (e) => {
        const btn = e.target.closest('.item-kind-btn');
        if (!btn || btn.classList.contains('is-active')) return;
        window.haptic?.('selection');
        setProductFormKind(btn.dataset.kind, { animate: true });
    });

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

    async function loadShopProducts(shopId) {
        if (!shopId || !currentClient) {
            currentShopProducts = [];
            renderCatalogWidget();
            return;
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
                if (!Array.isArray(data) || data.length === 0) break;
                allProducts.push(...data);
                if (data.length < PAGE_SIZE) break;
            }
            currentShopProducts = allProducts;
        } catch (err) {
            logError('biz:loadShopProducts', err);
            currentShopProducts = [];
        }
        renderCatalogWidget();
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
                const price = it.unit_price != null && Number.isFinite(parseFloat(it.unit_price))
                    ? parseFloat(it.unit_price)
                    : Math.round(((parseFloat(it.gross_total) || 0) / qty) * 100) / 100;
                seen.set(key, {
                    id: `hist_${key}`,
                    name,
                    item_kind: it.item_kind === 'service' ? 'service' : 'product',
                    sku: '',
                    price: Math.max(0, Math.round(price * 100) / 100),
                    vat_rate: Number.isFinite(parseFloat(it.vat_rate)) ? parseFloat(it.vat_rate) : 0,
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
        if (Number(p.vat_rate) > 0) parts.push(`${t.vat_word || (lang !== 'ru' ? 'VAT:' : 'НДС:')} ${p.vat_rate}%`);
        if (Number(p.warranty_days) > 0) parts.push(`${p.warranty_days} ${t.warranty_days_suffix || (lang !== 'ru' ? 'd.' : 'дн.')}`);
        else if (Number(p.warranty_months) > 0) parts.push(`${p.warranty_months} ${t.warranty_suffix || (lang !== 'ru' ? 'mo.' : 'мес.')}`);
        if (p.category) parts.push(getCategoryLabel(p.category));
        return parts.join(' · ');
    }

    function renderCatalogList({ animate = false } = {}) {
        if (!catalogListEl) return;
        const hasServices = currentShopProducts.some((p) => p.item_kind === 'service');
        if (!hasServices) catalogKindFilter = 'all';
        renderKindSegmentedControl(catalogKindChipsEl, catalogKindFilter, currentShopProducts, (next) => {
            catalogKindFilter = next;
            catalogCategoryFilter = 'all';
            renderCatalogList({ animate: true });
        });
        const kindScoped = catalogKindFilter === 'all'
            ? currentShopProducts
            : currentShopProducts.filter((p) => (p.item_kind === 'service' ? 'service' : 'product') === catalogKindFilter);
        renderCategoryChips(catalogCategoryChipsEl, catalogCategoryFilter, (nextCat) => {
            if (nextCat === catalogCategoryFilter) return;
            catalogCategoryFilter = nextCat;
            renderCatalogList({ animate: true });
        }, kindScoped, catalogKindFilter);

        const hasPastItems = getPastReceiptProducts().length > 0;
        if (importCatalogBtn) {
            importCatalogBtn.classList.toggle('is-hidden', currentShopProducts.length > 0 || !hasPastItems);
        }
        const openImportFooterBtn = document.getElementById('open-import-catalog-btn');
        if (openImportFooterBtn) {
            openImportFooterBtn.classList.toggle('is-hidden', currentShopProducts.length === 0 || !hasPastItems);
        }

        const filtered = filterProducts(kindScoped, catalogSearchQuery, catalogCategoryFilter);
        if (currentShopProducts.length === 0) {
            catalogListEl.innerHTML = '';
            catalogListEl.style.display = 'none';
            if (catalogEmptyEl) catalogEmptyEl.style.display = 'block';
            return;
        }

        if (catalogEmptyEl) catalogEmptyEl.style.display = 'none';
        catalogListEl.style.display = '';
        if (filtered.length === 0) {
            const lang = bizLang();
            catalogListEl.innerHTML = `<div class="empty-state" style="padding:1.5rem 0;"><p>${escapeHtml(lang !== 'ru' ? 'No matching products' : 'Товары не найдены')}</p></div>`;
            return;
        }

        const t = bizT();
        const lang = bizLang();
        const svcLabel = t.kind_service || (lang !== 'ru' ? 'Service' : 'Услуга');
        catalogListEl.innerHTML = filtered.map((p, idx) => {
            const isSvc = p.item_kind === 'service';
            const meta = buildProductMetaText(p);
            const iconCls = p.category ? getCategoryIconClass(p.category) : (isSvc ? 'fa-screwdriver-wrench' : 'fa-box');
            const svcBadge = isSvc ? ` <span class="service-kind-badge">${escapeHtml(svcLabel)}</span>` : '';
            const animAttr = animate ? ` style="animation-delay:${Math.min(idx, 10) * 24}ms"` : '';
            return `
                <div class="catalog-item-card${animate ? ' is-entering' : ''}"${animAttr} data-product-id="${escapeHtml(p.id)}">
                    <div class="catalog-item-left">
                        <span class="catalog-item-icon"><i class="fa-solid ${iconCls}" aria-hidden="true"></i></span>
                        <div class="catalog-item-info">
                            <span class="catalog-item-name" title="${escapeHtml(p.name)}">${escapeHtml(p.name)}${svcBadge}</span>
                            ${meta ? `<span class="catalog-item-meta">${escapeHtml(meta)}</span>` : ''}
                        </div>
                    </div>
                    <div class="catalog-item-right">
                        <span class="catalog-item-price">${escapeHtml(fmtMoney(p.price || 0))}</span>
                        <div class="catalog-item-actions">
                            <button type="button" class="catalog-icon-btn" data-catalog-edit="${escapeHtml(p.id)}" title="${escapeHtml(t.edit_btn || 'Edit')}"><i class="fa-solid fa-pen"></i></button>
                            <button type="button" class="catalog-icon-btn is-delete" data-catalog-delete="${escapeHtml(p.id)}" title="${escapeHtml(t.delete_btn || 'Delete')}"><i class="fa-solid fa-trash"></i></button>
                        </div>
                    </div>
                </div>`;
        }).join('');
        if (animate) {
            setTimeout(() => {
                catalogListEl.querySelectorAll('.catalog-item-card.is-entering').forEach(el => {
                    el.classList.remove('is-entering');
                    el.style.animationDelay = '';
                });
            }, 420);
        }
    }

    function openCatalogModal() {
        if (!catalogModal || !currentShop) return;
        catalogSearchQuery = '';
        catalogCategoryFilter = 'all';
        if (catalogSearchInput) catalogSearchInput.value = '';
        if (catalogSearchClear) catalogSearchClear.style.display = 'none';
        renderCatalogList({ animate: true });
        catalogModal.classList.remove('is-hidden');
        catalogModal.setAttribute('aria-hidden', 'false');
        document.documentElement.classList.add('modal-open');
    }

    function closeCatalogModal() {
        if (!catalogModal || catalogModal.classList.contains('is-hidden') || catalogModal.classList.contains('closing')) return;
        resetCatalogDeleteConfirm();
        catalogModal.classList.add('closing');
        setTimeout(() => {
            catalogModal.classList.add('is-hidden');
            catalogModal.classList.remove('closing');
            catalogModal.setAttribute('aria-hidden', 'true');
            syncBodyModalLock();
        }, 220);
    }

    function setProductFormError(field, msg) {
        const el = productForm?.querySelector(`[data-product-error="${field}"]`);
        if (el) el.textContent = msg || '';
    }

    const productWarrantyUnitInput = document.getElementById('product-warranty-unit');
    const productWarrantyUnitToggle = document.getElementById('product-warranty-unit-toggle');

    function setProductWarrantyUnit(unit) {
        const norm = unit === 'days' ? 'days' : 'months';
        if (productWarrantyUnitInput) productWarrantyUnitInput.value = norm;
        if (productWarrantyInput) productWarrantyInput.max = norm === 'days' ? '3650' : '600';
        productWarrantyUnitToggle?.querySelectorAll('.warranty-unit-btn').forEach((btn) => {
            const active = btn.dataset.unit === norm;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-pressed', String(active));
        });
    }

    function syncProductWarrantyChips() {
        if (!productWarrantyPresets || !productWarrantyInput) return;
        const val = String(productWarrantyInput.value || '').trim();
        const unit = productWarrantyUnitInput?.value === 'days' ? 'days' : 'months';
        productWarrantyPresets.querySelectorAll('.warranty-chip').forEach(ch => {
            const cUnit = ch.dataset.unit === 'days' ? 'days' : 'months';
            const cVal = cUnit === 'days' ? ch.dataset.days : ch.dataset.months;
            const isZero = val === '0' && ch.dataset.months === '0';
            ch.classList.toggle('is-selected', isZero || (val !== '' && cUnit === unit && cVal === val));
        });
    }

    function openProductFormModal(product = null) {
        if (!productFormModal || !productForm) return;
        const t = bizT();
        const lang = bizLang();
        editingProductId = product ? product.id : null;
        if (productFormTitle) {
            productFormTitle.textContent = editingProductId
                ? (t.product_form_title_edit || (lang !== 'ru' ? 'Edit Product' : 'Редактировать товар'))
                : (t.product_form_title_new || (lang !== 'ru' ? 'New Product' : 'Новый товар'));
        }
        if (productPriceCurrency) {
            productPriceCurrency.textContent = window.currencySymbol(currentShop?.currency || 'EUR');
        }
        const defaultKind = product
            ? (product.item_kind === 'service' ? 'service' : 'product')
            : (catalogKindFilter === 'service' ? 'service' : 'product');
        setProductFormKind(defaultKind);
        setProductFormError('name', '');
        setProductFormError('price', '');

        if (productNameInput) productNameInput.value = product?.name || '';
        if (productPriceInput) productPriceInput.value = product ? String(product.price ?? '') : '';
        if (productVatInput) {
            const shopDefVat = Number(currentShop?.default_vat_rate);
            productVatInput.value = product
                ? String(product.vat_rate ?? 0)
                : (Number.isFinite(shopDefVat) && shopDefVat > 0 ? String(shopDefVat) : '');
        }
        const productPriceInclVatInput = document.getElementById('product-price-incl-vat');
        if (productPriceInclVatInput) {
            productPriceInclVatInput.checked = product ? Boolean(product.price_incl_vat) : isPricesInclVat();
        }
        const prodWarDays = Math.trunc(Number(product?.warranty_days) || 0);
        const prodWarMonths = Math.trunc(Number(product?.warranty_months) || 0);
        if (prodWarDays > 0) {
            setProductWarrantyUnit('days');
            if (productWarrantyInput) productWarrantyInput.value = String(prodWarDays);
        } else {
            setProductWarrantyUnit('months');
            if (productWarrantyInput) productWarrantyInput.value = product ? String(prodWarMonths) : '';
        }
        if (productSkuInput) productSkuInput.value = product?.sku || '';
        if (productCategorySelect) {
            productCategorySelect.value = product?.category || '';
            if (productCategorySelect._cs) productCategorySelect._cs.refresh();
        }
        syncProductWarrantyChips();

        catalogModal?.querySelector('.modal-content')?.classList.add('is-stacked-behind');
        productFormModal.classList.remove('is-hidden');
        productFormModal.setAttribute('aria-hidden', 'false');
        document.documentElement.classList.add('modal-open');
        if (window.innerWidth > 768) {
            setTimeout(() => productNameInput?.focus(), 60);
        }
    }

    function closeProductFormModal() {
        if (!productFormModal || productFormModal.classList.contains('is-hidden') || productFormModal.classList.contains('closing')) return;
        catalogModal?.querySelector('.modal-content')?.classList.remove('is-stacked-behind');
        productFormModal.classList.add('closing');
        setTimeout(() => {
            productFormModal.classList.add('is-hidden');
            productFormModal.classList.remove('closing');
            productFormModal.setAttribute('aria-hidden', 'true');
            editingProductId = null;
            syncBodyModalLock();
        }, 200);
    }

    productWarrantyUnitToggle?.addEventListener('click', (e) => {
        const btn = e.target.closest('.warranty-unit-btn');
        if (!btn) return;
        e.preventDefault();
        setProductWarrantyUnit(btn.dataset.unit === 'days' ? 'days' : 'months');
        syncProductWarrantyChips();
    });
    productWarrantyPresets?.addEventListener('click', (e) => {
        const chip = e.target.closest('.warranty-chip');
        if (!chip || !productWarrantyInput) return;
        const chipUnit = chip.dataset.unit === 'days' ? 'days' : 'months';
        const chipVal = chipUnit === 'days' ? (chip.dataset.days || '0') : (chip.dataset.months || '0');
        setProductWarrantyUnit(chipUnit);
        productWarrantyInput.value = chipVal;
        syncProductWarrantyChips();
    });
    productWarrantyInput?.addEventListener('input', syncProductWarrantyChips);

    productForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (productSubmitting || !currentShop || !currentClient) return;
        const t = bizT();
        const lang = bizLang();
        const name = String(productNameInput?.value || '').trim();
        const rawPrice = parseFloat(productPriceInput?.value);
        let vatRate = parseFloat(productVatInput?.value);
        if (isNaN(vatRate) || vatRate < 0) vatRate = 0;
        if (vatRate > 100) vatRate = 100;
        const prodWarUnit = productWarrantyUnitInput?.value === 'days' ? 'days' : 'months';
        let rawWarVal = parseInt(productWarrantyInput?.value, 10);
        if (isNaN(rawWarVal) || rawWarVal < 0) rawWarVal = 0;
        const warrantyDays = prodWarUnit === 'days' ? Math.min(3650, rawWarVal) : 0;
        const warrantyMonths = prodWarUnit === 'months' ? Math.min(600, rawWarVal) : 0;
        const category = String(productCategorySelect?.value || '').trim();
        const sku = String(productSkuInput?.value || '').trim();

        let valid = true;
        if (!name) {
            setProductFormError('name', t.product_err_name || (lang !== 'ru' ? 'Enter product name' : 'Укажите название товара'));
            valid = false;
        } else {
            setProductFormError('name', '');
        }
        if (!Number.isFinite(rawPrice) || rawPrice < 0) {
            setProductFormError('price', t.product_err_price || (lang !== 'ru' ? 'Enter a valid price' : 'Укажите корректную цену'));
            valid = false;
        } else {
            setProductFormError('price', '');
        }
        if (!valid) return;

        const saveBtn = document.getElementById('save-product-btn');
        productSubmitting = true;
        if (saveBtn) saveBtn.disabled = true;

        try {
            const payload = {
                shop_id: currentShop.id,
                name,
                item_kind: productKindInput?.value === 'service' ? 'service' : 'product',
                sku,
                price: Math.round(rawPrice * 100) / 100,
                price_incl_vat: Boolean(document.getElementById('product-price-incl-vat')?.checked),
                vat_rate: Math.round(vatRate * 100) / 100,
                warranty_months: warrantyMonths,
                warranty_days: warrantyDays,
                category,
                updated_at: new Date().toISOString(),
            };

            if (editingProductId) {
                const { data, error } = await currentClient
                    .from('shop_products')
                    .update(payload)
                    .eq('id', editingProductId)
                    .eq('shop_id', currentShop.id)
                    .select()
                    .single();
                if (error) throw error;
                currentShopProducts = currentShopProducts
                    .map(p => (p.id === editingProductId ? data : p))
                    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
                window.showToast(t.product_updated_toast || (lang !== 'ru' ? 'Product updated' : 'Товар обновлён'), 'success');
            } else {
                const { data, error } = await currentClient
                    .from('shop_products')
                    .insert(payload)
                    .select()
                    .single();
                if (error) throw error;
                currentShopProducts = [...currentShopProducts, data]
                    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
                window.showToast(t.product_saved_toast || (lang !== 'ru' ? 'Product added to catalog' : 'Товар сохранён в ассортимент'), 'success');
            }
            renderCatalogWidget();
            renderCatalogList();
            closeProductFormModal();
        } catch (err) {
            logError('biz:saveProduct', err);
            window.showToast(window.t('toast_failed_to_save_product'), 'error');
        } finally {
            productSubmitting = false;
            if (saveBtn) saveBtn.disabled = false;
        }
    });

    let catalogDeleteConfirmId = null;
    let catalogDeleteConfirmTimer = null;

    function resetCatalogDeleteConfirm() {
        if (catalogDeleteConfirmTimer) {
            clearTimeout(catalogDeleteConfirmTimer);
            catalogDeleteConfirmTimer = null;
        }
        if (!catalogDeleteConfirmId) return;
        const prevBtn = catalogListEl?.querySelector(`[data-catalog-delete="${CSS.escape(catalogDeleteConfirmId)}"]`);
        if (prevBtn) {
            prevBtn.classList.remove('is-confirming');
            prevBtn.innerHTML = '<i class="fa-solid fa-trash"></i>';
        }
        catalogDeleteConfirmId = null;
    }

    catalogListEl?.addEventListener('click', async (e) => {
        const editBtn = e.target.closest('[data-catalog-edit]');
        if (editBtn) {
            resetCatalogDeleteConfirm();
            const prod = currentShopProducts.find(p => p.id === editBtn.dataset.catalogEdit);
            if (prod) openProductFormModal(prod);
            return;
        }
        const delBtn = e.target.closest('[data-catalog-delete]');
        if (delBtn && currentShop && currentClient) {
            const id = delBtn.dataset.catalogDelete;
            const prod = currentShopProducts.find(p => p.id === id);
            if (!prod) return;
            const t = bizT();
            const lang = bizLang();

            if (catalogDeleteConfirmId !== id) {
                resetCatalogDeleteConfirm();
                catalogDeleteConfirmId = id;
                delBtn.classList.add('is-confirming');
                delBtn.innerHTML = `<i class="fa-solid fa-trash"></i><span>${escapeHtml(lang !== 'ru' ? 'Delete?' : 'Удалить?')}</span>`;
                catalogDeleteConfirmTimer = setTimeout(resetCatalogDeleteConfirm, 3000);
                return;
            }

            resetCatalogDeleteConfirm();
            delBtn.disabled = true;
            const cardEl = delBtn.closest('.catalog-item-card');
            try {
                const { error } = await currentClient
                    .from('shop_products')
                    .delete()
                    .eq('id', id)
                    .eq('shop_id', currentShop.id);
                if (error) throw error;
                currentShopProducts = currentShopProducts.filter(p => String(p.id) !== String(id));
                pickerQuantities.delete(String(id));
                renderCatalogWidget();
                if (catalogPickerModal && !catalogPickerModal.classList.contains('is-hidden')) {
                    renderCatalogPickerList({ animate: false });
                }
                if (cardEl) {
                    cardEl.classList.add('is-removing');
                    setTimeout(() => renderCatalogList({ animate: false }), 210);
                } else {
                    renderCatalogList({ animate: false });
                }
                window.showToast(t.product_deleted_toast || (lang !== 'ru' ? 'Product removed from catalog' : 'Товар удалён из каталога'), 'success');
            } catch (err) {
                logError('biz:deleteProduct', err);
                delBtn.disabled = false;
                window.showToast(window.t('toast_failed_to_delete_product'), 'error');
            }
        }
    });

    // --- Selective Import from Past Receipts Modal ---
    const catalogImportModal = document.getElementById('catalog-import-modal');
    const catalogImportListEl = document.getElementById('catalog-import-list');
    const catalogImportCounterEl = document.getElementById('catalog-import-counter');
    const catalogImportToggleAllBtn = document.getElementById('catalog-import-toggle-all');
    const confirmCatalogImportBtn = document.getElementById('confirm-catalog-import');
    const confirmCatalogImportLabel = document.getElementById('confirm-catalog-import-label');
    let importCandidates = [];
    let importSelectedIds = new Set();

    function updateCatalogImportUI() {
        const t = bizT();
        const lang = bizLang();
        const total = importCandidates.length;
        const sel = importSelectedIds.size;
        if (catalogImportCounterEl) {
            const tpl = t.import_selected_meta || (lang !== 'ru' ? 'Selected {sel} of {total}' : 'Выбрано {sel} из {total}');
            catalogImportCounterEl.textContent = tpl.replace('{sel}', String(sel)).replace('{total}', String(total));
        }
        if (catalogImportToggleAllBtn) {
            const allSel = total > 0 && sel === total;
            catalogImportToggleAllBtn.textContent = allSel
                ? (t.lifecycle_deselect_all || (lang !== 'ru' ? 'Deselect all' : 'Снять выбор'))
                : (t.lifecycle_select_all || (lang !== 'ru' ? 'Select all' : 'Выбрать все'));
        }
        if (confirmCatalogImportBtn) {
            confirmCatalogImportBtn.disabled = sel === 0;
        }
        if (confirmCatalogImportLabel) {
            if (sel > 0) {
                const tpl = t.import_confirm_count || (lang !== 'ru' ? 'Import ({n})' : 'Импортировать ({n})');
                confirmCatalogImportLabel.textContent = tpl.replace('{n}', String(sel));
            } else {
                confirmCatalogImportLabel.textContent = t.import_confirm_btn || (lang !== 'ru' ? 'Import selected' : 'Импортировать');
            }
        }
    }

    function renderCatalogImportList({ animate = false } = {}) {
        if (!catalogImportListEl) return;
        const t = bizT();
        const lang = bizLang();
        const svcLabel = t.kind_service || (lang !== 'ru' ? 'Service' : 'Услуга');
        catalogImportListEl.innerHTML = importCandidates.map((p, idx) => {
            const checked = importSelectedIds.has(p.id);
            const isSvc = p.item_kind === 'service';
            const meta = buildProductMetaText(p);
            const iconCls = p.category ? getCategoryIconClass(p.category) : (isSvc ? 'fa-screwdriver-wrench' : 'fa-box');
            const svcBadge = isSvc ? ` <span class="service-kind-badge">${escapeHtml(svcLabel)}</span>` : '';
            const animAttr = animate ? ` style="animation-delay:${Math.min(idx, 10) * 22}ms"` : '';
            return `
                <div class="catalog-item-card${checked ? ' is-picked' : ''}${animate ? ' is-entering' : ''}"${animAttr} data-import-id="${escapeHtml(p.id)}">
                    <div class="catalog-item-left">
                        <input type="checkbox" class="lifecycle-item-check" ${checked ? 'checked' : ''} aria-label="${escapeHtml(p.name)}">
                        <span class="catalog-item-icon"><i class="fa-solid ${iconCls}" aria-hidden="true"></i></span>
                        <div class="catalog-item-info">
                            <span class="catalog-item-name" title="${escapeHtml(p.name)}">${escapeHtml(p.name)}${svcBadge}</span>
                            ${meta ? `<span class="catalog-item-meta">${escapeHtml(meta)}</span>` : ''}
                        </div>
                    </div>
                    <div class="catalog-item-right">
                        <span class="catalog-item-price">${escapeHtml(fmtMoney(p.price || 0))}</span>
                    </div>
                </div>`;
        }).join('');
        updateCatalogImportUI();
    }

    function openCatalogImportModal() {
        const past = getPastReceiptProducts();
        const t = bizT();
        const lang = bizLang();
        if (past.length === 0) {
            window.showToast(t.import_catalog_empty || (lang !== 'ru' ? 'No new items found in past receipts' : 'Нет новых товаров в прошлых чеках'), 'info');
            return;
        }
        importCandidates = past.slice(0, 100);
        importSelectedIds = new Set();
        renderCatalogImportList({ animate: true });
        catalogModal?.querySelector('.modal-content')?.classList.add('is-stacked-behind');
        catalogImportModal?.classList.remove('is-hidden');
        catalogImportModal?.setAttribute('aria-hidden', 'false');
        document.documentElement.classList.add('modal-open');
    }

    function closeCatalogImportModal() {
        if (!catalogImportModal || catalogImportModal.classList.contains('is-hidden') || catalogImportModal.classList.contains('closing')) return;
        catalogModal?.querySelector('.modal-content')?.classList.remove('is-stacked-behind');
        catalogImportModal.classList.add('closing');
        setTimeout(() => {
            catalogImportModal.classList.add('is-hidden');
            catalogImportModal.classList.remove('closing');
            catalogImportModal.setAttribute('aria-hidden', 'true');
            syncBodyModalLock();
        }, 200);
    }

    catalogImportListEl?.addEventListener('click', (e) => {
        const row = e.target.closest('[data-import-id]');
        if (!row) return;
        const id = row.dataset.importId;
        const willSelect = !importSelectedIds.has(id);
        if (willSelect) importSelectedIds.add(id);
        else importSelectedIds.delete(id);
        row.classList.toggle('is-picked', willSelect);
        const cb = row.querySelector('.lifecycle-item-check');
        if (cb) cb.checked = willSelect;
        updateCatalogImportUI();
    });

    catalogImportToggleAllBtn?.addEventListener('click', () => {
        const selectAll = importSelectedIds.size !== importCandidates.length;
        if (selectAll) {
            importSelectedIds = new Set(importCandidates.map(p => p.id));
        } else {
            importSelectedIds.clear();
        }
        catalogImportListEl?.querySelectorAll('[data-import-id]').forEach(row => {
            row.classList.toggle('is-picked', selectAll);
            const cb = row.querySelector('.lifecycle-item-check');
            if (cb) cb.checked = selectAll;
        });
        updateCatalogImportUI();
    });

    confirmCatalogImportBtn?.addEventListener('click', async () => {
        if (!currentShop || !currentClient || importSelectedIds.size === 0) return;
        const t = bizT();
        const lang = bizLang();
        const chosen = importCandidates.filter(p => importSelectedIds.has(p.id));
        confirmCatalogImportBtn.disabled = true;
        try {
            const rows = chosen.map(p => ({
                shop_id: currentShop.id,
                name: p.name.slice(0, 160),
                item_kind: p.item_kind === 'service' ? 'service' : 'product',
                sku: '',
                price: p.price,
                vat_rate: p.vat_rate,
                warranty_months: p.warranty_months,
                warranty_days: p.warranty_days || 0,
                category: p.category.slice(0, 64),
            }));
            const { data, error } = await currentClient
                .from('shop_products')
                .insert(rows)
                .select();
            if (error) throw error;
            currentShopProducts = [...currentShopProducts, ...(data || [])]
                .sort((a, b) => String(a.name).localeCompare(String(b.name)));
            renderCatalogWidget();
            renderCatalogList({ animate: true });
            closeCatalogImportModal();
            const tpl = t.import_catalog_done || (lang !== 'ru' ? 'Imported {n} products' : 'Импортировано товаров: {n}');
            window.showToast(tpl.replace('{n}', String((data || []).length)), 'success');
        } catch (err) {
            logError('biz:importCatalog', err);
            window.showToast(window.t('toast_import_failed'), 'error');
            updateCatalogImportUI();
        }
    });

    importCatalogBtn?.addEventListener('click', openCatalogImportModal);
    document.getElementById('open-import-catalog-btn')?.addEventListener('click', openCatalogImportModal);
    document.getElementById('open-file-import-catalog-btn')?.addEventListener('click', async () => {
        if (!currentShop || !currentClient) return;
        try {
            const { openCatalogFileImportModal } = await import('./catalog-import.js?v=202612231902');
            openCatalogFileImportModal({
                getShop: () => currentShop,
                getClient: () => currentClient,
                getProducts: () => currentShopProducts,
                getDefaultPriceInclVat: () => isPricesInclVat(),
                getLang: bizLang,
                getT: bizT,
                fmtMoney,
                onImported: ({ insertedRows = [], updatedMap = new Map() }) => {
                    const updated = currentShopProducts.map((p) => updatedMap.get(p.id) || p);
                    currentShopProducts = [...updated, ...insertedRows]
                        .sort((a, b) => String(a.name).localeCompare(String(b.name)));
                    renderCatalogWidget();
                    renderCatalogList();
                },
            });
        } catch (err) {
            logError('biz:loadCatalogFileImport', err);
            window.showToast(window.t('toast_failed_to_open_file_importer'), 'error');
        }
    });
    document.getElementById('close-catalog-import')?.addEventListener('click', closeCatalogImportModal);
    document.getElementById('cancel-catalog-import')?.addEventListener('click', closeCatalogImportModal);
    catalogImportModal?.addEventListener('click', (e) => {
        if (e.target === catalogImportModal || e.target.classList.contains('modal-backdrop')) closeCatalogImportModal();
    });
    attachModalA11y(catalogImportModal, { mode: 'hidden', onClose: () => closeCatalogImportModal() });

    catalogSearchInput?.addEventListener('input', () => {
        catalogSearchQuery = catalogSearchInput.value || '';
        if (catalogSearchClear) catalogSearchClear.style.display = catalogSearchQuery ? 'inline-flex' : 'none';
        renderCatalogList();
    });
    catalogSearchClear?.addEventListener('click', () => {
        if (catalogSearchInput) catalogSearchInput.value = '';
        catalogSearchQuery = '';
        catalogSearchClear.style.display = 'none';
        renderCatalogList();
        catalogSearchInput?.focus();
    });

    document.getElementById('open-catalog-btn')?.addEventListener('click', openCatalogModal);
    document.getElementById('close-catalog-modal')?.addEventListener('click', closeCatalogModal);
    document.getElementById('add-product-btn')?.addEventListener('click', () => openProductFormModal(null));
    document.getElementById('close-product-form')?.addEventListener('click', closeProductFormModal);
    document.getElementById('cancel-product-form')?.addEventListener('click', closeProductFormModal);
    catalogModal?.addEventListener('click', (e) => {
        if (e.target === catalogModal || e.target.classList.contains('modal-backdrop')) closeCatalogModal();
    });
    productFormModal?.addEventListener('click', (e) => {
        if (e.target === productFormModal || e.target.classList.contains('modal-backdrop')) closeProductFormModal();
    });
    attachModalA11y(catalogModal, {
        mode: 'hidden',
        onClose: () => {
            const fileImportModal = document.getElementById('catalog-file-import-modal');
            const fileImportHidden = !fileImportModal || fileImportModal.classList.contains('is-hidden');
            if (productFormModal?.classList.contains('is-hidden') && catalogImportModal?.classList.contains('is-hidden') && fileImportHidden) {
                closeCatalogModal();
            }
        }
    });
    attachModalA11y(productFormModal, { mode: 'hidden', onClose: () => closeProductFormModal() });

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
        if (qty !== null && qtyEl) qtyEl.value = String(Math.max(1, qty));
        if (priceEl) {
            let displayPrice = prod.price;
            const numPrice = parseFloat(displayPrice);
            const vatNum = parseFloat(prod.vat_rate) || 0;
            if (vatNum > 0 && Number.isFinite(numPrice)) {
                const prodInclVat = prod._source === 'history' ? false : Boolean(prod.price_incl_vat);
                const formInclVat = isPricesInclVat();
                if (!prodInclVat && formInclVat) {
                    displayPrice = round2(numPrice * (1 + vatNum / 100));
                } else if (prodInclVat && !formInclVat) {
                    displayPrice = round2(numPrice / (1 + vatNum / 100));
                }
            }
            priceEl.value = displayPrice != null ? String(displayPrice) : '';
        }
        if (vatEl) {
            if (prod.vat_rate != null) {
                vatEl.value = String(prod.vat_rate);
            } else {
                const shopDefVat = Number(currentShop?.default_vat_rate);
                vatEl.value = (Number.isFinite(shopDefVat) && shopDefVat > 0) ? String(shopDefVat) : '';
            }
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
    function updatePickerApplyButton() {
        if (!pickerApplyBtn || !pickerApplyLabel) return;
        let totalQty = 0;
        pickerQuantities.forEach(q => { totalQty += q; });
        pickerApplyBtn.disabled = totalQty === 0;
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
            pickerListEl.innerHTML = `<div class="empty-state" style="padding:1.5rem 0;"><p>${escapeHtml(lang !== 'ru' ? 'No matching items' : 'Ничего не найдено')}</p></div>`;
            updatePickerApplyButton();
            return;
        }

        const svcLabel = t.kind_service || (lang !== 'ru' ? 'Service' : 'Услуга');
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

    function openCatalogPickerModal() {
        if (!catalogPickerModal) return;
        pickerSearchQuery = '';
        pickerKindFilter = 'all';
        pickerCategoryFilter = 'all';
        pickerQuantities.clear();
        if (pickerSearchInput) pickerSearchInput.value = '';
        if (pickerSearchClear) pickerSearchClear.style.display = 'none';
        renderCatalogPickerList({ animate: true });
        modal.el?.querySelector('.modal-content')?.classList.add('is-stacked-behind');
        catalogPickerModal.classList.remove('is-hidden');
        catalogPickerModal.setAttribute('aria-hidden', 'false');
        document.documentElement.classList.add('modal-open');
        if (currentShop?.id) {
            const prevIds = currentShopProducts.map(p => p.id).join(',');
            loadShopProducts(currentShop.id).then(() => {
                const nextIds = currentShopProducts.map(p => p.id).join(',');
                if (nextIds !== prevIds && !catalogPickerModal.classList.contains('is-hidden')) {
                    renderCatalogPickerList({ animate: false });
                }
            });
        }
    }

    function closeCatalogPickerModal() {
        if (!catalogPickerModal || catalogPickerModal.classList.contains('is-hidden') || catalogPickerModal.classList.contains('closing')) return;
        modal.el?.querySelector('.modal-content')?.classList.remove('is-stacked-behind');
        catalogPickerModal.classList.add('closing');
        setTimeout(() => {
            catalogPickerModal.classList.add('is-hidden');
            catalogPickerModal.classList.remove('closing');
            catalogPickerModal.setAttribute('aria-hidden', 'true');
            pickerQuantities.clear();
            syncBodyModalLock();
        }, 200);
    }

    pickerListEl?.addEventListener('click', (e) => {
        const deltaBtn = e.target.closest('[data-picker-delta]');
        if (deltaBtn) {
            e.stopPropagation();
            const rowEl = deltaBtn.closest('[data-picker-row]');
            const id = deltaBtn.closest('[data-picker-id]')?.dataset.pickerId;
            if (!id) return;
            const delta = parseInt(deltaBtn.dataset.pickerDelta, 10) || 0;
            const next = Math.max(0, (pickerQuantities.get(id) || 0) + delta);
            if (next === 0) pickerQuantities.delete(id);
            else pickerQuantities.set(id, next);
            updatePickerRowInPlace(rowEl, id, next);
            return;
        }
        const rowEl = e.target.closest('[data-picker-row]');
        if (rowEl) {
            const id = rowEl.dataset.pickerRow;
            const next = (pickerQuantities.get(id) || 0) + 1;
            pickerQuantities.set(id, next);
            updatePickerRowInPlace(rowEl, id, next);
        }
    });

    pickerApplyBtn?.addEventListener('click', () => {
        if (!itemsList || pickerQuantities.size === 0) return;
        const byId = new Map(currentShopProducts.map(p => [p.id, p]));

        pickerQuantities.forEach((addQty, id) => {
            const prod = byId.get(id);
            if (!prod || addQty <= 0) return;

            const expectedPrice = (() => {
                const numPrice = parseFloat(prod.price);
                if (!Number.isFinite(numPrice)) return NaN;
                const vatNum = parseFloat(prod.vat_rate) || 0;
                if (vatNum > 0) {
                    const prodInclVat = prod._source === 'history' ? false : Boolean(prod.price_incl_vat);
                    const formInclVat = isPricesInclVat();
                    if (!prodInclVat && formInclVat) return round2(numPrice * (1 + vatNum / 100));
                    if (prodInclVat && !formInclVat) return round2(numPrice / (1 + vatNum / 100));
                }
                return numPrice;
            })();
            const existingRows = [...itemsList.querySelectorAll('[data-item-row]')];
            const matchRow = existingRows.find(r => {
                const n = String(r.querySelector('[data-field="item_name"]')?.value || '').trim().toLowerCase();
                const pr = parseFloat(r.querySelector('[data-field="price"]')?.value);
                return n === String(prod.name || '').trim().toLowerCase()
                    && Number.isFinite(pr) && Number.isFinite(expectedPrice) && Math.abs(pr - expectedPrice) < 0.005;
            });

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
        if (!['image/png', 'image/jpeg'].includes(file.type)) {
            window.showToast(t.logo_bad_format || 'Только PNG и JPG.', 'error');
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

    const createShopCountrySelect = document.getElementById('shop-country');
    const createShopDefaultVatInput = document.getElementById('shop-default-vat');
    const createShopVatChipsEl = document.getElementById('create-shop-vat-chips');
    let createVatManuallyEdited = false;

    createShopDefaultVatInput?.addEventListener('input', () => {
        createVatManuallyEdited = true;
    });

    if (createShopCountrySelect && createShopDefaultVatInput) {
        renderVatPresetChips(createShopVatChipsEl, createShopDefaultVatInput, createShopCountrySelect.value);
        createShopCountrySelect.addEventListener('change', () => {
            const suggested = getCountryDefaultVat(createShopCountrySelect.value);
            if (!createVatManuallyEdited && suggested !== null) {
                createShopDefaultVatInput.value = String(suggested);
            }
            renderVatPresetChips(createShopVatChipsEl, createShopDefaultVatInput, createShopCountrySelect.value);
        });
    }

    const shopContactsModal = document.getElementById('shop-contacts-modal');
    const shopContactsForm = document.getElementById('shop-contacts-form');
    const editShopEmailInput = document.getElementById('edit-shop-contact-email');
    const editShopPhoneCountry = document.getElementById('edit-shop-phone-country');
    const editShopPhoneInput = document.getElementById('edit-shop-contact-phone');
    const editShopDefaultVatInput = document.getElementById('edit-shop-default-vat');
    const editShopVatChipsEl = document.getElementById('edit-shop-vat-chips');
    const editShopEmailErr = document.getElementById('shop-contacts-email-error');
    const editShopPhoneErr = document.getElementById('shop-contacts-phone-error');
    const editShopVatErr = document.getElementById('shop-contacts-vat-error');
    const editShopWarrantyInput = document.getElementById('edit-shop-warranty-terms');
    const editShopWarrantyCounter = document.getElementById('edit-shop-warranty-counter');
    const editShopWarrantyPresets = document.getElementById('edit-shop-warranty-presets');

    function syncWarrantyCounter() {
        if (!editShopWarrantyCounter || !editShopWarrantyInput) return;
        const len = (editShopWarrantyInput.value || '').length;
        editShopWarrantyCounter.textContent = `${len} / 350`;
    }
    editShopWarrantyInput?.addEventListener('input', syncWarrantyCounter);
    editShopWarrantyPresets?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-warranty-preset]');
        if (!btn || !editShopWarrantyInput) return;
        const t = bizT();
        const kind = btn.getAttribute('data-warranty-preset');
        const text = kind === 'retail'
            ? (t.warranty_preset_retail_text || 'Warranty is valid with this digital receipt and device serial number. Excludes physical damage and normal wear.')
            : (t.warranty_preset_repair_text || 'Warranty covers replaced parts and labor only. Excludes drops, screen cracks, liquid damage, and unauthorized repairs.');
        editShopWarrantyInput.value = text.slice(0, 350);
        syncWarrantyCounter();
        editShopWarrantyInput.focus();
    });
    const editEmailClear = wireClearButton(editShopEmailInput, document.getElementById('clear-edit-shop-contact-email'), () => {
        if (editShopEmailErr) editShopEmailErr.textContent = '';
    });
    const editPhoneClear = wireClearButton(editShopPhoneInput, document.getElementById('clear-edit-shop-contact-phone'), () => {
        if (editShopPhoneErr) editShopPhoneErr.textContent = '';
    });
    let editShopPhonePair = null;
    let shopContactsSaving = false;

    if (editShopPhoneCountry && editShopPhoneInput) {
        populateDialCodeSelect(editShopPhoneCountry, bizLang(), getDefaultPhoneCountry(null, bizLang()));
        editShopPhonePair = wirePhoneInputPair(editShopPhoneCountry, editShopPhoneInput);
    }

    function openShopContactsModal() {
        if (!shopContactsModal || !currentShop) return;
        if (editShopEmailErr) editShopEmailErr.textContent = '';
        if (editShopPhoneErr) editShopPhoneErr.textContent = '';
        if (editShopVatErr) editShopVatErr.textContent = '';
        if (editShopEmailInput) editShopEmailInput.value = currentShop.contact_email || '';
        if (editShopDefaultVatInput) {
            const curDefVat = Number(currentShop.default_vat_rate);
            editShopDefaultVatInput.value = Number.isFinite(curDefVat) ? String(curDefVat) : '0';
            renderVatPresetChips(editShopVatChipsEl, editShopDefaultVatInput, currentShop.country);
        }
        if (editShopWarrantyInput) {
            editShopWarrantyInput.value = currentShop.warranty_terms || '';
            syncWarrantyCounter();
        }

        const fallbackCountry = getDefaultPhoneCountry(currentShop.country, bizLang());
        if (editShopPhoneCountry && editShopPhoneInput) {
            if (currentShop.contact_phone) {
                const parsed = splitPhone(currentShop.contact_phone, fallbackCountry);
                const code = parsed?.code || fallbackCountry;
                populateDialCodeSelect(editShopPhoneCountry, bizLang(), code);
                editShopPhoneCountry.value = code;
                editShopPhoneInput.value = parsed?.local || '';
                editShopPhonePair?.formatCurrent();
            } else {
                populateDialCodeSelect(editShopPhoneCountry, bizLang(), fallbackCountry);
                editShopPhoneCountry.value = fallbackCountry;
                editShopPhoneInput.value = '';
            }
            if (editShopPhoneCountry._cs) editShopPhoneCountry._cs.refresh();
            else if (typeof CustomSelect !== 'undefined') CustomSelect.init(shopContactsModal);
        }

        editEmailClear.sync();
        editPhoneClear.sync();
        shopContactsModal.classList.remove('is-hidden');
        shopContactsModal.setAttribute('aria-hidden', 'false');
        document.documentElement.classList.add('modal-open');
    }

    function closeShopContactsModal() {
        if (!shopContactsModal || shopContactsModal.classList.contains('is-hidden') || shopContactsModal.classList.contains('closing')) return;
        shopContactsModal.classList.add('closing');
        setTimeout(() => {
            shopContactsModal.classList.add('is-hidden');
            shopContactsModal.classList.remove('closing');
            shopContactsModal.setAttribute('aria-hidden', 'true');
            syncBodyModalLock();
        }, 200);
    }

    document.getElementById('edit-shop-contacts-btn')?.addEventListener('click', openShopContactsModal);
    document.getElementById('close-shop-contacts-modal')?.addEventListener('click', closeShopContactsModal);
    document.getElementById('cancel-shop-contacts-btn')?.addEventListener('click', closeShopContactsModal);
    shopContactsModal?.addEventListener('click', (e) => {
        if (e.target === shopContactsModal || e.target.classList.contains('modal-backdrop')) closeShopContactsModal();
    });
    attachModalA11y(shopContactsModal, { mode: 'hidden', onClose: closeShopContactsModal });

    shopContactsForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (shopContactsSaving || !currentShop) return;
        const t = bizT();
        const lang = bizLang();
        const rawEmail = String(editShopEmailInput?.value || '').trim().toLowerCase();
        const rawLocalPhone = String(editShopPhoneInput?.value || '').trim();

        let valid = true;
        if (rawEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(rawEmail)) {
            if (editShopEmailErr) editShopEmailErr.textContent = t.shop_contacts_err_email || (lang !== 'ru' ? 'Enter a valid email address' : 'Введите корректный email');
            valid = false;
        } else if (editShopEmailErr) {
            editShopEmailErr.textContent = '';
        }

        let normalizedPhone = '';
        if (rawLocalPhone) {
            const e164 = normalizePhone(editShopPhoneCountry?.value, rawLocalPhone);
            if (!e164) {
                if (editShopPhoneErr) editShopPhoneErr.textContent = t.shop_contacts_err_phone || (lang !== 'ru' ? 'Enter a valid phone number' : 'Введите корректный номер телефона');
                valid = false;
            } else {
                normalizedPhone = e164;
                if (editShopPhoneErr) editShopPhoneErr.textContent = '';
            }
        } else if (editShopPhoneErr) {
            editShopPhoneErr.textContent = '';
        }

        const rawVatStr = String(editShopDefaultVatInput?.value ?? '').trim().replace(',', '.');
        const parsedDefaultVat = rawVatStr === '' ? 0 : Number(rawVatStr);
        if (!Number.isFinite(parsedDefaultVat) || parsedDefaultVat < 0 || parsedDefaultVat > 100) {
            if (editShopVatErr) {
                editShopVatErr.textContent = t.default_vat_err || (lang !== 'ru' ? 'Enter a VAT rate between 0 and 100%' : 'Укажите ставку НДС от 0 до 100%');
            }
            valid = false;
        } else if (editShopVatErr) {
            editShopVatErr.textContent = '';
        }
        const normalizedDefaultVat = Number.isFinite(parsedDefaultVat)
            ? Math.round(parsedDefaultVat * 100) / 100
            : 0;

        if (!valid) return;

        const saveBtn = document.getElementById('save-shop-contacts-btn');
        shopContactsSaving = true;
        if (saveBtn) saveBtn.disabled = true;

        const normalizedWarrantyTerms = String(editShopWarrantyInput?.value || '').trim().slice(0, 350) || null;

        try {
            const { error } = await client
                .from('shops')
                .update({
                    contact_email: rawEmail,
                    contact_phone: normalizedPhone,
                    default_vat_rate: normalizedDefaultVat,
                    warranty_terms: normalizedWarrantyTerms,
                })
                .eq('id', currentShop.id);
            if (error) throw error;

            currentShop = {
                ...currentShop,
                contact_email: rawEmail,
                contact_phone: normalizedPhone,
                default_vat_rate: normalizedDefaultVat,
                warranty_terms: normalizedWarrantyTerms,
            };
            sessionStorage.setItem('current_shop', JSON.stringify(currentShop));
            updateShopInfo(currentShop);
            closeShopContactsModal();
            window.showToast(t.shop_contacts_saved || (lang !== 'ru' ? 'Shop settings saved' : 'Настройки магазина сохранены'), 'success');
        } catch (err) {
            logError('biz:saveShopContacts', err);
            window.showToast(window.t('toast_failed_to_save_settings'), 'error');
        } finally {
            shopContactsSaving = false;
            if (saveBtn) saveBtn.disabled = false;
        }
    });

    // === Shop API Keys & Integrations Modal ===
    const shopApiModal = document.getElementById('shop-api-modal');
    const shopApiKeysList = document.getElementById('shop-api-keys-list');
    const shopApiKeysCount = document.getElementById('shop-api-keys-count');
    const createApiKeyForm = document.getElementById('create-api-key-form');
    const newApiKeyNameInput = document.getElementById('new-api-key-name');
    const createApiKeyBtn = document.getElementById('create-api-key-btn');
    const newApiKeyBanner = document.getElementById('shop-api-new-key-banner');
    const newApiKeyValueEl = document.getElementById('shop-api-new-key-value');
    let lastCreatedRawApiKey = '';
    let lastCreatedKeyId = null;
    let shopApiKeysCache = [];
    let shopApiCreating = false;

    const getApiT = () => {
        const lang = window.getValuonLang ? window.getValuonLang() : 'en';
        return { lang, t: window.businessTranslations?.[lang] || window.businessTranslations?.en || {} };
    };

    const renderApiKeysList = () => {
        if (!shopApiKeysList) return;
        const { lang, t } = getApiT();
        const activeCount = shopApiKeysCache.filter((k) => !k.revoked_at).length;
        if (shopApiKeysCount) shopApiKeysCount.textContent = `${activeCount} / 10`;

        if (!shopApiKeysCache.length) {
            shopApiKeysList.innerHTML = `
                <div class="shop-api-empty">
                    <span class="shop-api-empty-icon"><i class="fa-solid fa-key" aria-hidden="true"></i></span>
                    <span class="shop-api-empty-text">${escapeHtml(
                        t.shop_api_empty || (lang !== 'ru' ? 'No API keys yet. Create your first key above to connect your store or automation.' : 'API-ключей пока нет. Создайте первый ключ выше, чтобы подключить магазин или автоматизацию.')
                    )}</span>
                    <button type="button" class="btn btn-primary btn-sm shop-api-empty-create-btn" data-action="create-key">
                        <i class="fa-solid fa-plus" aria-hidden="true"></i>
                        <span>${escapeHtml(t.shop_api_create_btn || (lang !== 'ru' ? 'Create key' : 'Создать ключ'))}</span>
                    </button>
                </div>`;
            return;
        }

        const loc = typeof window.getValuonLocale === 'function' ? window.getValuonLocale() : (lang === 'ru' ? 'ru-RU' : 'en-GB');
        const rel = (() => {
            try {
                return new Intl.RelativeTimeFormat(loc, { numeric: 'auto', style: 'short' });
            } catch (_) {
                return null;
            }
        })();
        const lastUsedText = (iso) => {
            if (!iso) return t.shop_api_never_used || (lang !== 'ru' ? 'Never used' : 'Ещё не использовался');
            const d = new Date(iso);
            if (Number.isNaN(d.getTime())) return t.shop_api_never_used || (lang !== 'ru' ? 'Never used' : 'Ещё не использовался');
            const fmtAgo = t.shop_api_last_used_ago || (lang !== 'ru' ? 'Last used {t}' : 'Последний вызов {t}');
            if (rel) {
                const diffSec = Math.round((d.getTime() - Date.now()) / 1000);
                const abs = Math.abs(diffSec);
                let unit = 'minute';
                let val = Math.round(diffSec / 60);
                if (abs < 60) { unit = 'second'; val = diffSec; }
                else if (abs < 3600) { unit = 'minute'; val = Math.round(diffSec / 60); }
                else if (abs < 86400) { unit = 'hour'; val = Math.round(diffSec / 3600); }
                else if (abs < 30 * 86400) { unit = 'day'; val = Math.round(diffSec / 86400); }
                else if (abs < 365 * 86400) { unit = 'month'; val = Math.round(diffSec / (30 * 86400)); }
                else { unit = 'year'; val = Math.round(diffSec / (365 * 86400)); }
                const rendered = rel.format(val, unit);
                return fmtAgo.replace('{t}', rendered);
            }
            return fmtAgo.replace('{t}', d.toLocaleDateString(loc, { year: 'numeric', month: 'short', day: 'numeric' }));
        };

        shopApiKeysList.innerHTML = shopApiKeysCache.map((k) => {
            const isRevoked = Boolean(k.revoked_at);
            const isNew = !isRevoked && k.id === lastCreatedKeyId && Boolean(lastCreatedRawApiKey);
            const statusText = isRevoked
                ? (t.shop_api_status_revoked || (lang !== 'ru' ? 'Revoked' : 'Отозван'))
                : (t.shop_api_status_active || (lang !== 'ru' ? 'Active' : 'Активен'));
            const masked = `vl_live_${'•'.repeat(16)}${String(k.key_prefix || '').slice(-4)}`;
            const revokeLabel = t.shop_api_revoke_btn || (lang !== 'ru' ? 'Revoke' : 'Отозвать');
            const copyLabel = t.copy_btn || (lang !== 'ru' ? 'Copy' : 'Копировать');
            return `
                <div class="shop-api-key-card${isRevoked ? ' is-revoked' : ''}${isNew ? ' is-new' : ''}" data-key-id="${escapeHtml(k.id)}">
                    <div class="shop-api-key-title">
                        <span class="shop-api-key-name">${escapeHtml(k.name)}</span>
                        <span class="shop-api-status-pill${isRevoked ? ' is-revoked' : ''}"><span class="shop-api-status-dot" aria-hidden="true"></span>${escapeHtml(statusText)}</span>
                    </div>
                    <div class="shop-api-key-field">
                        <code class="shop-api-key-prefix">${escapeHtml(masked)}</code>
                        ${isNew ? `<button type="button" class="shop-api-copy-key-btn" data-action="copy-key" title="${escapeHtml(copyLabel)}" aria-label="${escapeHtml(copyLabel)}"><i class="fa-regular fa-copy"></i></button>` : ''}
                    </div>
                    <div class="shop-api-key-meta">
                        <span>${escapeHtml(lastUsedText(k.last_used_at))}</span>
                        ${isRevoked ? '' : `<button type="button" class="btn btn-outline btn-sm btn-revoke-api-key btn-hold-confirm" data-key-id="${escapeHtml(k.id)}" title="${escapeHtml(t.hold_to_confirm_hint || (lang !== 'ru' ? 'Hold 1.2s' : 'Удерживайте 1.2с'))}">${escapeHtml(revokeLabel)}</button>`}
                    </div>
                </div>
            `;
        }).join('');
    };

    const renderApiKeysSkeleton = () => `
        <div class="shop-api-key-card shop-api-key-skel" aria-hidden="true">
            <div class="shop-api-key-title">
                <span class="api-skel-block" style="width:124px;height:14px;"></span>
                <span class="api-skel-block" style="width:54px;height:18px;border-radius:999px;"></span>
            </div>
            <div class="shop-api-key-field">
                <span class="api-skel-block" style="width:100%;height:34px;border-radius:9px;"></span>
            </div>
            <div class="shop-api-key-meta">
                <span class="api-skel-block" style="width:176px;height:11px;"></span>
            </div>
        </div>
        <div class="shop-api-key-card shop-api-key-skel" aria-hidden="true">
            <div class="shop-api-key-title">
                <span class="api-skel-block" style="width:96px;height:14px;"></span>
                <span class="api-skel-block" style="width:54px;height:18px;border-radius:999px;"></span>
            </div>
            <div class="shop-api-key-field">
                <span class="api-skel-block" style="width:100%;height:34px;border-radius:9px;"></span>
            </div>
            <div class="shop-api-key-meta">
                <span class="api-skel-block" style="width:148px;height:11px;"></span>
            </div>
        </div>
    `;

    const loadShopApiKeys = async () => {
        if (!currentShop?.id || !shopApiKeysList) return;
        const { lang } = getApiT();
        shopApiKeysList.innerHTML = renderApiKeysSkeleton();
        try {
            const { data, error } = await client
                .from('shop_api_keys')
                .select('id, shop_id, name, key_prefix, scopes, last_used_at, revoked_at, created_at')
                .eq('shop_id', currentShop.id)
                .order('created_at', { ascending: false });
            if (error) throw error;
            shopApiKeysCache = Array.isArray(data) ? data : [];
            renderApiKeysList();
        } catch (err) {
            logError('biz:loadApiKeys', err);
            shopApiKeysList.innerHTML = `<div class="shop-api-empty">${escapeHtml(lang !== 'ru' ? 'Failed to load API keys' : 'Не удалось загрузить API-ключи')}</div>`;
        }
    };

    const closeShopApiModal = () => {
        if (!shopApiModal || shopApiModal.classList.contains('is-hidden') || shopApiModal.classList.contains('closing')) return;
        shopApiModal.classList.add('closing');
        setTimeout(() => {
            shopApiModal.classList.remove('closing');
            shopApiModal.classList.add('is-hidden');
            shopApiModal.setAttribute('aria-hidden', 'true');
            syncBodyModalLock();
            lastCreatedRawApiKey = '';
            lastCreatedKeyId = null;
            ecomIntegrationCache = {};
            ecomEventsCache = {};
            if (newApiKeyBanner) newApiKeyBanner.classList.add('is-hidden');
            if (newApiKeyValueEl) newApiKeyValueEl.textContent = '';
        }, 240);
    };

    const openShopApiModal = () => {
        if (!shopApiModal || !currentShop?.id) return;
        lastCreatedRawApiKey = '';
        lastCreatedKeyId = null;
        if (newApiKeyBanner) newApiKeyBanner.classList.add('is-hidden');
        if (newApiKeyValueEl) newApiKeyValueEl.textContent = '';
        if (newApiKeyNameInput) newApiKeyNameInput.value = '';
        shopApiModal.classList.remove('is-hidden');
        shopApiModal.setAttribute('aria-hidden', 'false');
        document.documentElement.classList.add('modal-open');
        switchShopApiTab('rest', { instant: true });
        loadShopApiKeys();
    };

    // === Shopify & WooCommerce Inbound Webhooks UI ===
    const shopApiTabs = shopApiModal ? Array.from(shopApiModal.querySelectorAll('[data-api-tab]')) : [];
    const shopApiRestPanel = document.getElementById('shop-api-tab-rest');
    const shopApiEcomPanel = document.getElementById('shop-api-tab-ecom');
    const ecomActiveToggle = document.getElementById('ecom-active-toggle');
    const ecomActiveLabel = document.getElementById('ecom-active-label');
    const ecomWebhookUrlEl = document.getElementById('ecom-webhook-url');
    const ecomSecretInput = document.getElementById('ecom-signing-secret');
    const ecomSecretLabel = document.getElementById('ecom-secret-label');
    const ecomWarrantyInput = document.getElementById('ecom-default-warranty');
    const ecomWarrantyLabel = document.getElementById('ecom-warranty-label');
    const ecomStepsList = document.getElementById('ecom-steps-list');
    const ecomEventsHeading = document.getElementById('ecom-events-heading');
    const ecomEventsList = document.getElementById('ecom-events-list');
    const ecomSettingsForm = document.getElementById('ecom-settings-form');
    const saveEcomBtn = document.getElementById('save-ecom-btn');
    const saveEcomBtnLabel = document.getElementById('save-ecom-btn-label');

    let activeApiTab = 'rest';
    let currentEcomIntegration = null;
    let ecomLoadSeq = 0;
    let ecomEventsSeq = 0;
    let ecomIntegrationCache = {};
    let ecomEventsCache = {};
    const copyEcomUrlBtn = document.getElementById('copy-ecom-url-btn');
    const regenEcomUrlBtn = document.getElementById('regen-ecom-url-btn');

    function renderEcomEventsSkeleton() {
        return `
            <div class="ecom-event-row ecom-event-skel" aria-hidden="true">
                <div class="ecom-event-main">
                    <span class="api-skel-block" style="width:92px;height:13px;"></span>
                    <span class="api-skel-block" style="width:64px;height:12px;"></span>
                    <span class="api-skel-block" style="width:74px;height:11px;"></span>
                </div>
                <span class="api-skel-block" style="width:62px;height:20px;border-radius:999px;"></span>
            </div>
            <div class="ecom-event-row ecom-event-skel" aria-hidden="true">
                <div class="ecom-event-main">
                    <span class="api-skel-block" style="width:78px;height:13px;"></span>
                    <span class="api-skel-block" style="width:56px;height:12px;"></span>
                    <span class="api-skel-block" style="width:70px;height:11px;"></span>
                </div>
                <span class="api-skel-block" style="width:54px;height:20px;border-radius:999px;"></span>
            </div>
        `;
    }

    function setEcomLoadingState(isLoading) {
        shopApiEcomPanel?.classList.toggle('is-ecom-loading', isLoading);
        if (ecomActiveToggle) ecomActiveToggle.disabled = isLoading;
        if (ecomSecretInput) ecomSecretInput.disabled = isLoading;
        if (ecomWarrantyInput) ecomWarrantyInput.disabled = isLoading;
        if (saveEcomBtn) saveEcomBtn.disabled = isLoading;
        if (copyEcomUrlBtn) copyEcomUrlBtn.disabled = isLoading;
        if (regenEcomUrlBtn) regenEcomUrlBtn.disabled = isLoading;
    }

    function generateWebhookTokenHex() {
        const bytes = new Uint8Array(16);
        crypto.getRandomValues(bytes);
        return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
    }

    function buildEcomWebhookUrl(provider, token) {
        return `https://valuon.online/api/v1/webhooks/${provider}/${token}`;
    }

    function renderEcomSteps(provider) {
        if (!ecomStepsList) return;
        const isRu = bizLang() === 'ru';
        if (ecomActiveLabel) ecomActiveLabel.textContent = isRu ? 'Вебхук активен' : 'Webhook enabled';
        if (ecomWarrantyLabel) ecomWarrantyLabel.textContent = isRu ? 'Гарантия (мес.)' : 'Warranty (mo)';
        if (saveEcomBtnLabel) saveEcomBtnLabel.textContent = isRu ? 'Сохранить' : 'Save';
        if (ecomEventsHeading) ecomEventsHeading.textContent = isRu ? 'Последние события' : 'Recent events';

        if (provider === 'shopify') {
            if (ecomSecretLabel) ecomSecretLabel.textContent = isRu ? 'Signing Secret из Shopify' : 'Shopify Signing Secret';
            if (ecomSecretInput) ecomSecretInput.placeholder = isRu ? 'Вставьте секрет из Notifications → Webhooks' : 'Paste secret from Notifications → Webhooks';
            ecomStepsList.innerHTML = isRu
                ? `<li>Откройте <b>Shopify Admin → Settings → Notifications → Webhooks</b>.</li>
                   <li>Создайте вебхуки формата <b>JSON</b> на URL выше для событий: <code>Order payment</code>, <code>Refund create</code>, <code>Order cancellation</code>.</li>
                   <li>Скопируйте <b>Signing secret</b> внизу страницы Shopify, вставьте выше и нажмите «Сохранить».</li>`
                : `<li>Open <b>Shopify Admin → Settings → Notifications → Webhooks</b>.</li>
                   <li>Create <b>JSON</b> webhooks pointing to the URL above for: <code>Order payment</code>, <code>Refund create</code>, <code>Order cancellation</code>.</li>
                   <li>Copy the <b>Signing secret</b> shown at the bottom of Shopify's page, paste it above, and click Save.</li>`;
        } else {
            if (ecomSecretLabel) ecomSecretLabel.textContent = isRu ? 'Secret вебхука WooCommerce' : 'WooCommerce Webhook Secret';
            if (ecomSecretInput) ecomSecretInput.placeholder = isRu ? 'Придумайте любой секрет и вставьте в WC' : 'Enter any secret and paste the same in WC';
            ecomStepsList.innerHTML = isRu
                ? `<li>Откройте <b>WooCommerce → Settings → Advanced → Webhooks → Add webhook</b>.</li>
                   <li>Выберите Status: <b>Active</b>, Topic: <b>Order updated</b>, Delivery URL — URL выше.</li>
                   <li>Задайте одинаковый <b>Secret</b> в WooCommerce и в поле выше, затем нажмите «Сохранить».</li>`
                : `<li>Open <b>WooCommerce → Settings → Advanced → Webhooks → Add webhook</b>.</li>
                   <li>Set Status: <b>Active</b>, Topic: <b>Order updated</b>, Delivery URL to the URL above.</li>
                   <li>Use the same <b>Secret</b> in WooCommerce and the field above, then click Save.</li>`;
        }
    }

    function renderEcomEventsHtml(data) {
        const isRu = bizLang() === 'ru';
        if (!data || data.length === 0) {
            return `<div class="ecom-events-empty">${isRu ? 'Событий пока нет — сделайте тестовый заказ.' : 'No events yet — place a test order.'}</div>`;
        }
        return data.map((ev) => {
            const badgeClass = ev.status === 'processed'
                ? 'is-ok'
                : (ev.status === 'error' ? 'is-err' : 'is-muted');
            const statusText = ev.status === 'processed'
                ? (ev.receipt_number ? `#RCP-${ev.receipt_number}` : 'OK')
                : (ev.status === 'duplicate' ? (isRu ? 'Дубль' : 'Duplicate')
                    : (ev.status === 'ignored' ? (isRu ? 'Пропущено' : 'Ignored') : (isRu ? 'Ошибка' : 'Error')));
            const dt = ev.created_at ? new Date(ev.created_at).toLocaleString(isRu ? 'ru-RU' : 'en-GB', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
            const errHtml = ev.error_message ? `<div class="ecom-event-err">${escapeHtml(ev.error_message)}</div>` : '';
            return `<div class="ecom-event-row">
                <div class="ecom-event-main">
                    <span class="ecom-event-topic">${escapeHtml(ev.topic)}</span>
                    ${ev.external_order_id ? `<code class="ecom-event-order">${escapeHtml(ev.external_order_id)}</code>` : ''}
                    <span class="ecom-event-time">${escapeHtml(dt)}</span>
                </div>
                <span class="ecom-event-badge ${badgeClass}">${escapeHtml(statusText)}</span>
                ${errHtml}
            </div>`;
        }).join('');
    }

    async function loadEcomEvents(provider, { silent = false } = {}) {
        if (!ecomEventsList || !currentShop?.id) return;
        const seq = ++ecomEventsSeq;
        const isRu = bizLang() === 'ru';
        const cached = ecomEventsCache[provider];
        if (!silent) {
            ecomEventsList.innerHTML = cached ? renderEcomEventsHtml(cached) : renderEcomEventsSkeleton();
        }
        try {
            const { data, error } = await client
                .from('ecom_webhook_events')
                .select('topic, external_order_id, status, receipt_number, error_message, created_at')
                .eq('shop_id', currentShop.id)
                .eq('provider', provider)
                .order('created_at', { ascending: false })
                .limit(8);
            if (seq !== ecomEventsSeq) return;
            if (error) throw error;
            const rows = Array.isArray(data) ? data : [];
            const prevSig = cached ? JSON.stringify(cached) : null;
            const nextSig = JSON.stringify(rows);
            ecomEventsCache[provider] = rows;
            if (!silent || prevSig !== nextSig) {
                ecomEventsList.innerHTML = renderEcomEventsHtml(rows);
            }
        } catch (err) {
            if (seq !== ecomEventsSeq) return;
            logError('biz:loadEcomEvents', err);
            if (!cached) {
                ecomEventsList.innerHTML = `<div class="ecom-events-empty">${isRu ? 'Не удалось загрузить события' : 'Failed to load events'}</div>`;
            }
        }
    }

    function applyEcomIntegrationToUI(provider, data) {
        currentEcomIntegration = data;
        if (ecomWebhookUrlEl) ecomWebhookUrlEl.textContent = buildEcomWebhookUrl(provider, data.webhook_token);
        if (ecomSecretInput) ecomSecretInput.value = data.signing_secret || '';
        if (ecomWarrantyInput) ecomWarrantyInput.value = String(data.default_warranty_months ?? 24);
        if (ecomActiveToggle) ecomActiveToggle.checked = data.is_active !== false;
    }

    async function loadEcomIntegration(provider) {
        if (!currentShop?.id) return;
        const seq = ++ecomLoadSeq;
        renderEcomSteps(provider);

        const cachedIntegration = ecomIntegrationCache[provider];
        if (cachedIntegration) {
            setEcomLoadingState(false);
            applyEcomIntegrationToUI(provider, cachedIntegration);
            if (ecomEventsCache[provider] && ecomEventsList) {
                ecomEventsList.innerHTML = renderEcomEventsHtml(ecomEventsCache[provider]);
                loadEcomEvents(provider, { silent: true });
            } else {
                loadEcomEvents(provider);
            }
            return;
        }

        currentEcomIntegration = null;
        setEcomLoadingState(true);
        if (ecomWebhookUrlEl) ecomWebhookUrlEl.innerHTML = '<span class="api-skel-block api-skel-url" aria-hidden="true"></span>';
        if (ecomSecretInput) ecomSecretInput.value = '';
        const eventsPromise = loadEcomEvents(provider);
        try {
            let { data, error } = await client
                .from('shop_integrations')
                .select('*')
                .eq('shop_id', currentShop.id)
                .eq('provider', provider)
                .maybeSingle();
            if (seq !== ecomLoadSeq) return;
            if (error) throw error;

            if (!data) {
                const token = generateWebhookTokenHex();
                const inserted = await client
                    .from('shop_integrations')
                    .insert({
                        shop_id: currentShop.id,
                        provider,
                        webhook_token: token,
                        signing_secret: '',
                        default_warranty_months: 24,
                        is_active: true,
                    })
                    .select('*')
                    .single();
                if (seq !== ecomLoadSeq) return;
                if (inserted.error) throw inserted.error;
                data = inserted.data;
            }
            ecomIntegrationCache[provider] = data;
            applyEcomIntegrationToUI(provider, data);
            setEcomLoadingState(false);
            await eventsPromise;
        } catch (err) {
            if (seq !== ecomLoadSeq) return;
            setEcomLoadingState(false);
            if (ecomWebhookUrlEl) ecomWebhookUrlEl.textContent = '—';
            logError('biz:loadEcomIntegration', err);
            const isRu = bizLang() === 'ru';
            window.showToast(window.t('toast_failed_to_load_integration'), 'error');
        }
    }

    const shopApiTabIndicator = document.getElementById('shop-api-tab-indicator');

    function updateShopApiTabIndicator(activeBtn, instant = false) {
        if (!shopApiTabIndicator || !activeBtn) return;
        const w = activeBtn.offsetWidth;
        const h = activeBtn.offsetHeight;
        if (!w || !h) return;
        const x = activeBtn.offsetLeft - 4;
        const y = activeBtn.offsetTop - 4;
        if (instant) {
            shopApiTabIndicator.style.transition = 'none';
        }
        shopApiTabIndicator.style.width = `${w}px`;
        shopApiTabIndicator.style.height = `${h}px`;
        shopApiTabIndicator.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        if (instant) {
            void shopApiTabIndicator.offsetWidth;
            shopApiTabIndicator.style.transition = '';
        }
    }

    function switchShopApiTab(tab, opts = {}) {
        const tabOrder = ['rest', 'shopify', 'woocommerce'];
        const prevIdx = tabOrder.indexOf(activeApiTab);
        const tabIdx = Math.max(0, tabOrder.indexOf(tab));
        activeApiTab = tab;

        let activeBtn = null;
        shopApiTabs.forEach((btn) => {
            const isActive = btn.dataset.apiTab === tab;
            btn.classList.toggle('active', isActive);
            btn.setAttribute('aria-selected', String(isActive));
            if (isActive) activeBtn = btn;
        });

        requestAnimationFrame(() => updateShopApiTabIndicator(activeBtn, Boolean(opts.instant)));

        const isRest = tab === 'rest';
        const isEcom = !isRest;
        shopApiRestPanel?.classList.toggle('is-hidden', !isRest);
        shopApiEcomPanel?.classList.toggle('is-hidden', !isEcom);
        document.getElementById('ecom-wp-plugin-banner')?.classList.toggle('is-hidden', tab !== 'woocommerce');
        const activePanel = isRest ? shopApiRestPanel : shopApiEcomPanel;
        if (activePanel) {
            activePanel.classList.remove('is-entering', 'is-entering-right', 'is-entering-left');
            void activePanel.offsetWidth;
            const enterClass = opts.instant || prevIdx === -1 || prevIdx === tabIdx
                ? 'is-entering'
                : (tabIdx > prevIdx ? 'is-entering-right' : 'is-entering-left');
            activePanel.classList.add(enterClass);
        }
        if (isEcom) {
            loadEcomIntegration(tab);
        }
    }

    window.addEventListener('resize', () => {
        if (!shopApiModal || shopApiModal.classList.contains('is-hidden')) return;
        const activeBtn = shopApiTabs.find((btn) => btn.dataset.apiTab === activeApiTab);
        updateShopApiTabIndicator(activeBtn, true);
    });

    shopApiTabs.forEach((btn) => {
        btn.addEventListener('click', () => {
            const tab = btn.dataset.apiTab;
            if (tab && tab !== activeApiTab) {
                haptic('light');
                switchShopApiTab(tab);
            }
        });
    });

    document.getElementById('copy-ecom-url-btn')?.addEventListener('click', async (e) => {
        const urlText = ecomWebhookUrlEl?.textContent || '';
        if (!urlText || !urlText.startsWith('http')) return;
        const btn = e.currentTarget;
        try {
            await copyTextToClipboard(urlText);
            morphCopyButton(btn);
            haptic('light');
        } catch (_) {}
    });

    document.getElementById('regen-ecom-url-btn')?.addEventListener('click', async () => {
        if (!currentEcomIntegration?.id) return;
        const isRu = bizLang() === 'ru';
        const newToken = generateWebhookTokenHex();
        try {
            const { data, error } = await client
                .from('shop_integrations')
                .update({ webhook_token: newToken, updated_at: new Date().toISOString() })
                .eq('id', currentEcomIntegration.id)
                .select('*')
                .single();
            if (error) throw error;
            currentEcomIntegration = data;
            if (data?.provider) ecomIntegrationCache[data.provider] = data;
            if (ecomWebhookUrlEl) ecomWebhookUrlEl.textContent = buildEcomWebhookUrl(data.provider, data.webhook_token);
            window.showToast(window.t('toast_webhook_url_regenerated'), 'success');
        } catch (err) {
            logError('biz:regenEcomUrl', err);
            window.showToast(window.t('toast_failed_to_regenerate_url'), 'error');
        }
    });

    document.getElementById('refresh-ecom-events-btn')?.addEventListener('click', () => {
        if (activeApiTab === 'shopify' || activeApiTab === 'woocommerce') {
            delete ecomEventsCache[activeApiTab];
            loadEcomEvents(activeApiTab);
        }
    });

    ecomSettingsForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!currentEcomIntegration?.id) return;
        const isRu = bizLang() === 'ru';
        const secretVal = String(ecomSecretInput?.value || '').trim();
        const warrantyVal = Math.max(0, Math.min(120, Math.trunc(Number(ecomWarrantyInput?.value ?? 24) || 0)));
        const isActiveVal = Boolean(ecomActiveToggle?.checked);
        if (saveEcomBtn) saveEcomBtn.disabled = true;
        try {
            const { data, error } = await client
                .from('shop_integrations')
                .update({
                    signing_secret: secretVal,
                    default_warranty_months: warrantyVal,
                    is_active: isActiveVal,
                    updated_at: new Date().toISOString(),
                })
                .eq('id', currentEcomIntegration.id)
                .select('*')
                .single();
            if (error) throw error;
            currentEcomIntegration = data;
            if (data?.provider) ecomIntegrationCache[data.provider] = data;
            haptic('success');
            window.showToast(window.t('toast_webhook_settings_saved'), 'success');
        } catch (err) {
            logError('biz:saveEcomIntegration', err);
            window.showToast(window.t('toast_failed_to_save_settings'), 'error');
        } finally {
            if (saveEcomBtn) saveEcomBtn.disabled = false;
        }
    });

    if (shopApiModal) {
        attachModalA11y(shopApiModal, { mode: 'hidden', onClose: closeShopApiModal });
        shopApiModal.querySelector('.modal-backdrop')?.addEventListener('click', closeShopApiModal);
    }
    document.getElementById('open-shop-api-btn')?.addEventListener('click', openShopApiModal);
    document.getElementById('close-shop-api-modal')?.addEventListener('click', closeShopApiModal);

    document.getElementById('copy-new-api-key-btn')?.addEventListener('click', async (e) => {
        if (!lastCreatedRawApiKey) return;
        const btn = e.currentTarget;
        try {
            await copyTextToClipboard(lastCreatedRawApiKey);
            morphCopyButton(btn);
            haptic('light');
        } catch (_) {}
    });

    createApiKeyForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (shopApiCreating || !currentShop?.id) return;
        const { lang, t } = getApiT();
        const name = (newApiKeyNameInput?.value || '').trim();
        if (!name) {
            window.showToast(t.shop_api_name_required || (lang !== 'ru' ? 'Enter a key name' : 'Введите название ключа'), 'warning');
            newApiKeyNameInput?.focus();
            return;
        }
        shopApiCreating = true;
        if (createApiKeyBtn) createApiKeyBtn.disabled = true;
        try {
            const { data, error } = await client.rpc('create_shop_api_key', {
                p_shop_id: currentShop.id,
                p_name: name,
            });
            if (error) throw error;
            if (data?.api_key) {
                lastCreatedRawApiKey = String(data.api_key);
                lastCreatedKeyId = data?.id || null;
                if (newApiKeyValueEl) newApiKeyValueEl.textContent = lastCreatedRawApiKey;
                if (newApiKeyBanner) newApiKeyBanner.classList.remove('is-hidden');
            }
            if (newApiKeyNameInput) newApiKeyNameInput.value = '';
            haptic('success');
            window.showToast(t.shop_api_created || (lang !== 'ru' ? 'API key created' : 'API-ключ создан'), 'success');
            await loadShopApiKeys();
        } catch (err) {
            logError('biz:createApiKey', err);
            const msg = String(err?.message || '');
            if (msg.includes('API_KEY_LIMIT_REACHED')) {
                window.showToast(t.shop_api_limit_reached || (lang !== 'ru' ? 'Maximum 10 active API keys reached' : 'Достигнут лимит: максимум 10 активных ключей'), 'warning');
            } else {
                window.showToast(window.t('toast_failed_to_create_api_key'), 'error');
            }
        } finally {
            shopApiCreating = false;
            if (createApiKeyBtn) createApiKeyBtn.disabled = false;
        }
    });

    if (shopApiKeysList) {
        bindDelegatedHoldToConfirm(shopApiKeysList, '.btn-revoke-api-key', {
            duration: 1200,
            getHintText: () => {
                const { lang, t } = getApiT();
                return t.hold_to_confirm_hint || (lang !== 'ru' ? 'Hold 1.2s' : 'Удерживайте 1.2с');
            },
            onConfirm: async (btn) => {
                if (!btn || btn.disabled) return;
                const keyId = btn.dataset.keyId;
                if (!keyId) return;
                const { lang, t } = getApiT();
                btn.disabled = true;
                btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';
                try {
                    const { error } = await client.rpc('revoke_shop_api_key', { p_key_id: keyId });
                    if (error) throw error;
                    haptic('light');
                    window.showToast(t.shop_api_revoked || (lang !== 'ru' ? 'API key revoked' : 'API-ключ отозван'), 'success');
                    await loadShopApiKeys();
                } catch (err) {
                    logError('biz:revokeApiKey', err);
                    window.showToast(window.t('toast_failed_to_revoke_key'), 'error');
                    btn.disabled = false;
                    btn.textContent = t.shop_api_revoke_btn || (lang !== 'ru' ? 'Revoke' : 'Отозвать');
                }
            },
        });

        shopApiKeysList.addEventListener('click', async (e) => {
            const createBtn = e.target.closest('[data-action="create-key"]');
            if (createBtn) {
                haptic('light');
                if (newApiKeyNameInput) {
                    newApiKeyNameInput.focus();
                    try { newApiKeyNameInput.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (_) {}
                }
                return;
            }
            const copyBtn = e.target.closest('[data-action="copy-key"]');
            if (copyBtn && lastCreatedRawApiKey) {
                try {
                    await copyTextToClipboard(lastCreatedRawApiKey);
                    morphCopyButton(copyBtn);
                    haptic('light');
                } catch (_) {}
            }
        });
    }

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
        if (!currentShop?.id || !patch || typeof patch !== 'object') return;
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
        if (!currentShop?.id) return;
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
        if (!currentShop?.id) {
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
        const amountStr = fmtMoney(receipt.gross_total || 0);
        if (shareQrMeta) shareQrMeta.textContent = `${num} · ${amountStr}`;

        try {
            if (shareQrImg) {
                shareQrImg.removeAttribute('src');
            }
            const shareQrSeq = ++shareQrRenderSeq;
            loadReceiptGenerator().then((rg) => {
                if (shareQrSeq !== shareQrRenderSeq) return;
                rg.ensurePdfLibsLoaded().catch(() => {});
                const { data: qrData } = rg.buildQrPayload({
                    ...receipt,
                    tax_id: currentShop?.tax_id,
                    shop_id: receipt.shop_id || currentShop?.id
                });
                if (shareQrImg && qrData) {
                    const renderQr = () => {
                        if (shareQrSeq !== shareQrRenderSeq) return;
                        const url = rg.generateQRDataURL(qrData, 220);
                        if (url) shareQrImg.src = url;
                    };
                    if (typeof qrcode !== 'undefined') renderQr();
                    else rg.ensureQrLibLoaded().then(renderQr).catch(() => {});
                }
            }).catch(() => {});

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
    document.getElementById('onboarding-dismiss-btn')?.addEventListener('click', () => {
        collapseAndDismissOnboarding();
    });
    document.getElementById('onboarding-complete-dismiss-btn')?.addEventListener('click', () => {
        collapseAndDismissOnboarding();
    });

    try {
        const { data: shopsList, error } = await client
            .from('shops')
            .select('id, shop_name, tax_id, address, country, currency, default_vat_rate, logo_path, public_key, owner_id, contact_email, contact_phone, warranty_terms, onboarding_state')
            .eq('owner_id', user.id)
            .order('created_at', { ascending: true })
            .limit(1);
        const shop = Array.isArray(shopsList) ? (shopsList[0] || null) : null;

        if (error && error.code !== 'PGRST116') {
            const loadLang = (window.getValuonLang ? window.getValuonLang() : 'en');
            window.showToast(loadLang !== 'ru' ? 'Failed to load shop data. Check your connection.' : 'Не удалось загрузить данные магазина. Проверьте подключение.', 'error');

            if (currentShop) {
                updateShopInfo(currentShop);
                ensureBizPhoneSelect(getDefaultBizCountry());
                renderView(views.dashboard);
                await refreshDashboard(client, currentShop.id, stats, list);
            } else if (views.shop) {
                renderView(views.shop);
            }
        } else {
            currentShop = shop;

            if (shop) {
                sessionStorage.setItem('current_shop', JSON.stringify(shop));
            } else {
                sessionStorage.removeItem('current_shop');
            }

            if (!shop && views.shop) {
                renderView(views.shop);
            } else if (shop) {
                updateShopInfo(shop);
                ensureBizPhoneSelect(getDefaultBizCountry());
                renderView(views.dashboard);
                await Promise.all([
                    loadTerminals(shop.id),
                    loadShopProducts(shop.id),
                    refreshDashboard(client, shop.id, stats, list)
                ]);
            } else {
                renderView(views.dashboard);
            }
        }
    } catch (e) {
        logError('biz:loadShop', e);
        if (currentShop) {
            updateShopInfo(currentShop);
            await Promise.all([loadTerminals(currentShop.id), loadShopProducts(currentShop.id)]);
            renderView(views.dashboard);
            await refreshDashboard(client, currentShop.id, stats, list);
        } else if (views.shop) {
            renderView(views.shop);
        }
    }

    function renderView(targetView) {
        loader?.classList.add('is-hidden');
        Object.values(views).forEach(v => v?.classList.remove('is-active'));
        targetView?.classList.add('is-active');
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
            shopRegStep1.classList.toggle('is-active', !isStep2);
            shopRegStep1.hidden = isStep2;
            shopRegStep2.classList.toggle('is-active', isStep2);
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
            const createLang = (window.getValuonLang ? window.getValuonLang() : 'en');
            const fd = new FormData(forms.shop);
            const rawShopName = String(fd.get('shop_name') || '').trim();
            const rawAddress = String(fd.get('address') || '').trim();
            const rawCountry = String(fd.get('country') || '').trim();
            const rawCurrency = String(fd.get('currency') || '').trim();
            const rawTaxId = String(fd.get('tax_id') || '').trim().replace(/\s+/g, '').toUpperCase();
            const taxDigitsCount = (rawTaxId.match(/\d/g) || []).length;

            if (!rawShopName) {
                window.showToast(createLang !== 'ru' ? 'Please enter your store name' : 'Введите название магазина', 'warning');
                forms.shop.querySelector('[name="shop_name"]')?.focus();
                return false;
            }
            if (!/^[A-Z0-9][A-Z0-9-]{3,18}[A-Z0-9]$/.test(rawTaxId) || taxDigitsCount < 4) {
                window.showToast(
                    createLang !== 'ru'
                        ? 'Invalid tax ID. Use 5–20 characters (Latin letters, digits, hyphen; at least 4 digits).'
                        : 'Некорректный налоговый номер. Используйте 5–20 символов (латинские буквы, цифры, дефис; минимум 4 цифры).',
                    'warning'
                );
                document.getElementById('tax_id')?.focus();
                return false;
            }
            if (!rawCountry) {
                window.showToast(createLang !== 'ru' ? 'Please select your country' : 'Выберите страну', 'warning');
                document.getElementById('shop-country')?.closest('.custom-select-wrapper')?.querySelector('.custom-select-trigger')?.focus();
                return false;
            }
            if (!rawCurrency) {
                window.showToast(createLang !== 'ru' ? 'Please select your store currency' : 'Выберите валюту магазина', 'warning');
                document.getElementById('shop-currency')?.closest('.custom-select-wrapper')?.querySelector('.custom-select-trigger')?.focus();
                return false;
            }
            if (!rawAddress) {
                window.showToast(createLang !== 'ru' ? 'Please enter your legal address' : 'Введите юридический адрес', 'warning');
                forms.shop.querySelector('[name="address"]')?.focus();
                return false;
            }
            const dpaCheckbox = document.getElementById('shop-dpa-agree');
            if (dpaCheckbox && !dpaCheckbox.checked) {
                window.showToast(
                    createLang !== 'ru'
                        ? 'Please accept the Terms of Service and Data Processing Agreement (DPA)'
                        : 'Подтвердите согласие с Условиями и Соглашением об обработке данных (DPA)',
                    'error'
                );
                dpaCheckbox.focus();
                return false;
            }
            return true;
        }

        shopRegNextBtn?.addEventListener('click', () => {
            if (validateShopStep1()) setShopRegStep(2);
        });
        shopRegBackBtn?.addEventListener('click', () => setShopRegStep(1));
        shopRegSkipBtn?.addEventListener('click', () => {
            const vatEl = document.getElementById('shop-default-vat');
            const emailEl = document.getElementById('shop-contact-email');
            const phoneEl = document.getElementById('shop-contact-phone');
            const logoEl = document.getElementById('reg-logo-input');
            if (vatEl) vatEl.value = '';
            if (emailEl) emailEl.value = '';
            if (phoneEl) phoneEl.value = '';
            if (logoEl) logoEl.value = '';
            forms.shop.requestSubmit();
        });

        forms.shop.addEventListener('submit', async (e) => {
            e.preventDefault();
            const btn = e.target.querySelector('button[type="submit"]');

            if (btn.disabled) return;
            btn.disabled = true;
            const originalHTML = btn.innerHTML;
            const createLang = (window.getValuonLang ? window.getValuonLang() : 'en');
            btn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i> ' + (window.businessTranslations?.[createLang]?.registering_shop || (createLang !== 'ru' ? 'Creating...' : 'Создание...'));

            try {
                const createLang = (window.getValuonLang ? window.getValuonLang() : 'en');
                const fd = new FormData(e.target);

                const rawShopName = String(fd.get('shop_name') || '').trim();
                const rawAddress = String(fd.get('address') || '').trim();
                const rawCountry = String(fd.get('country') || '').trim();
                const rawCurrency = String(fd.get('currency') || '').trim();
                if (!rawShopName) {
                    window.showToast(createLang !== 'ru' ? 'Please enter your store name' : 'Введите название магазина', 'warning');
                    e.target.querySelector('[name="shop_name"]')?.focus();
                    btn.disabled = false;
                    btn.innerHTML = originalHTML;
                    return;
                }
                if (!rawCountry) {
                    window.showToast(createLang !== 'ru' ? 'Please select your country' : 'Выберите страну', 'warning');
                    document.getElementById('shop-country')?.closest('.custom-select-wrapper')?.querySelector('.custom-select-trigger')?.focus();
                    btn.disabled = false;
                    btn.innerHTML = originalHTML;
                    return;
                }
                if (!rawCurrency) {
                    window.showToast(createLang !== 'ru' ? 'Please select your store currency' : 'Выберите валюту магазина', 'warning');
                    document.getElementById('shop-currency')?.closest('.custom-select-wrapper')?.querySelector('.custom-select-trigger')?.focus();
                    btn.disabled = false;
                    btn.innerHTML = originalHTML;
                    return;
                }
                if (!rawAddress) {
                    window.showToast(createLang !== 'ru' ? 'Please enter your legal address' : 'Введите юридический адрес', 'warning');
                    e.target.querySelector('[name="address"]')?.focus();
                    btn.disabled = false;
                    btn.innerHTML = originalHTML;
                    return;
                }

                const rawTaxId = String(fd.get('tax_id') || '').trim().replace(/\s+/g, '').toUpperCase();
                const taxDigitsCount = (rawTaxId.match(/\d/g) || []).length;
                if (!/^[A-Z0-9][A-Z0-9-]{3,18}[A-Z0-9]$/.test(rawTaxId) || taxDigitsCount < 4) {
                    window.showToast(
                        createLang !== 'ru'
                            ? 'Invalid tax ID. Use 5–20 characters (Latin letters, digits, hyphen; at least 4 digits).'
                            : 'Некорректный налоговый номер. Используйте 5–20 символов (латинские буквы, цифры, дефис; минимум 4 цифры).',
                        'warning'
                    );
                    document.getElementById('tax_id')?.focus();
                    btn.disabled = false;
                    btn.innerHTML = originalHTML;
                    return;
                }

                // Validate logo up front (uploaded after the shop exists, since
                // the storage path is keyed by shop id)
                const LOGO_MIME_TO_EXT = {
                    'image/png': 'png',
                    'image/jpeg': 'jpg',
                };
                const logoFile = fd.get('logo');
                if (logoFile && logoFile.size && logoFile.size > 0) {
                    if (logoFile.size > 2 * 1024 * 1024) {
                        window.showToast(createLang !== 'ru' ? 'File too large. Maximum 2 MB.' : 'Файл слишком большой. Максимум 2 МБ.', 'error');
                        btn.disabled = false;
                        btn.innerHTML = originalHTML;
                        return;
                    }
                    if (!Object.prototype.hasOwnProperty.call(LOGO_MIME_TO_EXT, logoFile.type)) {
                        window.showToast(createLang !== 'ru' ? 'Only PNG and JPG are allowed.' : 'Только PNG и JPG.', 'error');
                        btn.disabled = false;
                        btn.innerHTML = originalHTML;
                        return;
                    }
                }

                const rawContactEmail = String(fd.get('contact_email') || '').trim().toLowerCase();
                const rawContactPhoneLocal = String(fd.get('contact_phone') || '').trim();
                let normalizedShopPhone = '';
                if (rawContactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(rawContactEmail)) {
                    window.showToast(createLang !== 'ru' ? 'Enter a valid shop contact email' : 'Введите корректный email магазина', 'error');
                    btn.disabled = false;
                    btn.innerHTML = originalHTML;
                    return;
                }
                if (rawContactPhoneLocal) {
                    normalizedShopPhone = normalizePhone(regPhoneCountrySelect?.value, rawContactPhoneLocal) || '';
                    if (!normalizedShopPhone) {
                        window.showToast(createLang !== 'ru' ? 'Enter a valid shop contact phone' : 'Введите корректный телефон магазина', 'error');
                        btn.disabled = false;
                        btn.innerHTML = originalHTML;
                        return;
                    }
                }

                const dpaCheckbox = document.getElementById('shop-dpa-agree');
                if (dpaCheckbox && !dpaCheckbox.checked) {
                    window.showToast(
                        createLang !== 'ru'
                            ? 'Please accept the Terms of Service and Data Processing Agreement (DPA)'
                            : 'Подтвердите согласие с Условиями и Соглашением об обработке данных (DPA)',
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
                        createLang !== 'ru' ? 'Default VAT must be between 0 and 100%' : 'Ставка НДС по умолчанию должна быть от 0 до 100%',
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
                        shop_name: String(fd.get('shop_name') || '').trim(),
                        tax_id: rawTaxId,
                        address: String(fd.get('address') || '').trim(),
                        country: fd.get('country') || null,
                        currency: fd.get('currency') || 'EUR',
                        default_vat_rate: Math.round(createDefaultVat * 100) / 100,
                        dpa_accepted: true,
                        dpa_version: '2026-12',
                    },
                });

                if (createError || !created?.shop) {
                    let code = null;
                    try { code = (await createError.context.json())?.error; } catch (_) { /* no body */ }
                    const createMsg = code === 'dpa_not_accepted'
                        ? (createLang !== 'ru' ? 'Please accept the Data Processing Agreement (DPA)' : 'Подтвердите согласие с Соглашением об обработке данных (DPA)')
                        : code === 'validation_failed'
                            ? (createLang !== 'ru' ? 'Fill in all required fields' : 'Заполните все обязательные поля')
                            : (createLang !== 'ru' ? 'Creation error' : 'Ошибка создания');
                    window.showToast(createMsg, 'error');
                    logError('biz:createShop', createError || code);
                    btn.disabled = false;
                    btn.innerHTML = originalHTML;
                    return;
                }

                let newShop = created.shop;

                if (rawContactEmail || normalizedShopPhone) {
                    try {
                        const { error: contactErr } = await client
                            .from('shops')
                            .update({
                                contact_email: rawContactEmail || null,
                                contact_phone: normalizedShopPhone || null,
                            })
                            .eq('id', newShop.id);
                        if (!contactErr) {
                            newShop = {
                                ...newShop,
                                contact_email: rawContactEmail || null,
                                contact_phone: normalizedShopPhone || null,
                            };
                        } else {
                            logError('biz:shopContactsUpdateErr', contactErr);
                        }
                    } catch (contactEx) {
                        logError('biz:shopContactsUpdate', contactEx);
                    }
                }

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

                const createdLang = (window.getValuonLang ? window.getValuonLang() : 'en');
                if (logoUploadFailed) {
                    window.showToast(
                        createdLang !== 'ru'
                            ? 'Store created, but logo upload failed. You can contact support or retry later.'
                            : 'Магазин создан, но не удалось загрузить логотип.',
                        'warning'
                    );
                } else {
                    window.showToast(createdLang !== 'ru' ? 'Store created with cryptographic signature!' : 'Магазин создан с криптографической подписью!', 'success');
                }

                currentShop = newShop;
                sessionStorage.setItem('current_shop', JSON.stringify(newShop));
                updateShopInfo(newShop);
                ensureBizPhoneSelect(getDefaultBizCountry());
                await Promise.all([loadTerminals(newShop.id), loadShopProducts(newShop.id)]);
                renderView(views.dashboard);
                await refreshDashboard(client, newShop.id, stats, list);
            } catch (err) {
                logError('biz:createShop', err);
                const catchLang = (window.getValuonLang ? window.getValuonLang() : 'en');
                window.showToast(
                    catchLang !== 'ru' ? 'Failed to create store. Please try again.' : 'Не удалось создать магазин. Попробуйте ещё раз.',
                    'error'
                );
            } finally {
                btn.disabled = false;
                btn.innerHTML = originalHTML;
            }
        });
    }

    function showGuard() {
        if (!guardEl) return;
        guardEl.classList.remove('closing');
        guardVisible = true;
        guardEl.classList.remove('is-hidden');
        const firstBtn = guardEl.querySelector('#draft-save-btn');
        if (firstBtn) firstBtn.focus();
    }

    function hideGuard() {
        if (!guardEl || guardEl.classList.contains('is-hidden')) return;
        guardVisible = false;
        if (guardEl.classList.contains('closing')) return;
        guardEl.classList.add('closing');
        setTimeout(() => {
            guardEl.classList.remove('closing');
            guardEl.classList.add('is-hidden');
        }, 180);
    }

    function forceClose() {
        const el = modal.el;
        if (!el || el.classList.contains('closing')) return;
        hideGuard();
        el.classList.add('closing');
        setTimeout(() => {
            el.classList.remove('closing');
            el.classList.add('is-hidden');
            el.setAttribute('aria-hidden', 'true');
            syncBodyModalLock();
            baselineDate = '';
            forms.receipt?.reset();
            resetItemRows();
            if (phoneInput) phoneInput.value = '';
            setContactMode(getSavedShopContactMode(), { instant: true });
            syncDraftButton();
            clearAllValidationState();
            hideAutocomplete();
            hideSuccessScreen();
            lastIssuedReceipt = null;
            if (submitLabelEl) {
                const t = bizT();
                submitLabelEl.textContent = t.issue_receipt_submit || (bizLang() !== 'ru' ? 'Issue Receipt' : 'Выписать чек');
            }
            if (typeof CustomSelect !== 'undefined') {
                const pay = modal.el?.querySelector('[name="payment_method"]');
                if (pay && pay._cs) pay._cs.refresh();
                if (phoneCountrySelect && phoneCountrySelect._cs) phoneCountrySelect._cs.refresh();
            }
            triggerOnboardingCelebrationIfPending();
        }, 250);
    }

    function requestClose() {
        if (issuingClose) return;
        if (catalogPickerModal && !catalogPickerModal.classList.contains('is-hidden')) {
            closeCatalogPickerModal();
            return;
        }
        if (successScreen && !successScreen.classList.contains('is-hidden')) {
            forceClose();
            return;
        }
        if (guardVisible) {
            hideGuard();
            return;
        }
        if (isFormDirty()) {
            showGuard();
            return;
        }
        forceClose();
    }

    let cachedEmailQuota = null;

    function renderEmailQuotaPill(quota) {
        const pill = document.getElementById('receipt-email-quota-pill');
        if (!pill) return;
        if (!quota || typeof quota.limit !== 'number') {
            pill.classList.add('is-hidden');
            return;
        }
        cachedEmailQuota = quota;
        const used = Math.max(0, Number(quota.used) || 0);
        const limit = Math.max(1, Number(quota.limit) || 30);
        const isLimit = used >= limit;
        const isWarn = !isLimit && used >= Math.max(1, limit - 5);
        pill.classList.remove('is-hidden', 'is-warn', 'is-limit');
        if (isLimit) pill.classList.add('is-limit');
        else if (isWarn) pill.classList.add('is-warn');

        const t = bizT();
        const isEn = bizLang() !== 'ru';
        const text = isLimit
            ? (t.email_quota_reached || (isEn ? 'Daily email limit reached ({used}/{limit}) — QR & WhatsApp still work' : 'Дневной лимит писем исчерпан ({used}/{limit}) — QR и WhatsApp работают'))
            : (t.email_quota_today || (isEn ? 'Auto-email receipt · {used}/{limit} today' : 'Автоотправка на email · {used}/{limit} сегодня'));
        const formatted = text.replace('{used}', String(used)).replace('{limit}', String(limit));
        const iconCls = isLimit ? 'fa-solid fa-circle-exclamation' : 'fa-regular fa-paper-plane';
        pill.innerHTML = `<i class="${iconCls}" aria-hidden="true"></i> <span>${escapeHtml(formatted)}</span>`;
    }

    async function refreshShopEmailQuota() {
        if (!currentShop?.id) return;
        try {
            const { data, error } = await client.rpc('get_shop_email_quota', { p_shop_id: currentShop.id });
            if (!error && data && typeof data.limit === 'number') {
                renderEmailQuotaPill(data);
            }
        } catch (_) { /* non-critical */ }
    }

    function toggleModal(show, { resumeDraft = false } = {}) {
        if (!modal.el) return;

        if (show) {
            if (!currentShop) {
                const toastLang = (window.getValuonLang ? window.getValuonLang() : 'en');
                window.showToast(toastLang !== 'ru' ? 'Create a shop first' : 'Сначала создайте магазин', 'warning');
                return;
            }

            hideGuard();
            hideSuccessScreen();
            clearAllValidationState();
            hideAutocomplete();
            loadCustomerHistory();
            if (cachedEmailQuota) renderEmailQuotaPill(cachedEmailQuota);
            refreshShopEmailQuota();
            const draft = resumeDraft ? readDraft() : null;
            if (draft) {
                applyDraft(draft);
            } else {
                forms.receipt?.reset();
                resetItemRows();
                if (phoneInput) phoneInput.value = '';
                ensureBizPhoneSelect(getDefaultBizCountry());
                setContactMode(getSavedShopContactMode(), { instant: true });
                expandClientSection();
            }

            const dateInput = forms.receipt?.querySelector('[name="purchase_date"]');
            if (!draft?.purchase_date && dateInput) {
                const now = defaultDateString();
                dateInput.value = now;
                if (dateInput._cdp) dateInput._cdp.syncDisplay();
            } else if (draft?.purchase_date && dateInput) {
                dateInput.value = draft.purchase_date;
                if (dateInput._cdp) dateInput._cdp.syncDisplay();
            }
            if (dateInput) baselineDate = dateInput.value;

            renderPosSelect(draft ? (draft.pos_terminal_id ?? '') : undefined);
            if (draft) {
                loadedDraftBaseline = collectFormData();
            }

            if (typeof CustomSelect !== 'undefined') {
                const pay = modal.el.querySelector('[name="payment_method"]');
                if (pay && pay._cs) pay._cs.refresh();
                if (posSelect && posSelect._cs) posSelect._cs.refresh();
                itemsList?.querySelectorAll('[data-field="category"]').forEach((sel) => {
                    if (sel._cs) sel._cs.refresh();
                });
            }

            modal.el.classList.remove('is-hidden');
            modal.el.setAttribute('aria-hidden', 'false');
            document.documentElement.classList.add('modal-open');
            updateTotalPreview();
            requestAnimationFrame(() => contactModeIndicator.update(true));

            // Ensure modal scroll starts strictly at the top so customer contact is immediately visible
            if (modalBody) modalBody.scrollTop = 0;
            const mContent = modal.el.querySelector('.modal-content');
            if (mContent) mContent.scrollTop = 0;
            requestAnimationFrame(() => {
                if (modalBody) modalBody.scrollTop = 0;
                if (mContent) mContent.scrollTop = 0;
            });

            const headIcon = modal.el.querySelector('.modal-heading-icon');
            if (headIcon) {
                headIcon.classList.remove('wave');
                void headIcon.offsetWidth;
                headIcon.classList.add('wave');
            }
        } else {
            requestClose();
        }
    }

    function handleExplicitSaveDraft() {
        const d = collectFormData();
        const dl = (window.getValuonLang ? window.getValuonLang() : 'en');
        const t = window.businessTranslations?.[dl] || {};
        if (!draftHasContent(d)) {
            window.showToast(t.draft_empty_hint || (dl !== 'ru' ? 'Fill in at least one field to save a draft' : 'Заполните хотя бы одно поле для сохранения черновика'), 'warning');
            return;
        }
        const res = saveDraft();
        if (res === 'error') {
            window.showToast(dl !== 'ru' ? 'Could not save the draft' : 'Не удалось сохранить черновик', 'error');
            return;
        }
        window.showToast(t.draft_saved || 'Черновик сохранён', 'success');
        hideGuard();
        forceClose();
    }

    attachModalA11y(modal.el, {
        mode: 'hidden',
        beforeClose: () => {
            if (catalogPickerModal && !catalogPickerModal.classList.contains('is-hidden')) {
                return false;
            }
            if (isFormDirty() && !guardVisible && (!successScreen || successScreen.classList.contains('is-hidden'))) {
                showGuard();
                return false;
            }
            return true;
        },
        onClose: () => requestClose()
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

    modal.openBtn?.addEventListener('click', () => {
        resetPendingIssueKey();
        toggleModal(true, { resumeDraft: false });
    });
    continueDraftBtn?.addEventListener('click', () => toggleModal(true, { resumeDraft: true }));
    document.getElementById('header-save-draft-btn')?.addEventListener('click', handleExplicitSaveDraft);
    syncDraftButton();
    modal.closeBtn?.addEventListener('click', () => requestClose());
    modal.cancelBtn?.addEventListener('click', () => requestClose());
    modal.el?.addEventListener('click', (e) => {
        if (e.target === modal.el || e.target.classList.contains('modal-backdrop')) requestClose();
    });

    document.getElementById('draft-save-btn')?.addEventListener('click', () => {
        const res = saveDraft();
        if (res === 'error') {
            const dl = (window.getValuonLang ? window.getValuonLang() : 'en');
            window.showToast(dl !== 'ru' ? 'Could not save the draft' : 'Не удалось сохранить черновик', 'error');
            return;
        }
        if (res === 'saved') {
            const dl = (window.getValuonLang ? window.getValuonLang() : 'en');
            const t = window.businessTranslations?.[dl] || {};
            window.showToast(t.draft_saved || 'Черновик сохранён', 'success');
        }
        hideGuard();
        forceClose();
    });
    document.getElementById('draft-discard-btn')?.addEventListener('click', () => {
        resetPendingIssueKey();
        clearDraft();
        hideGuard();
        forceClose();
    });
    document.getElementById('draft-cancel-btn')?.addEventListener('click', () => {
        hideGuard();
    });

    if (forms.receipt) {
        forms.receipt.addEventListener('submit', async (e) => {
            e.preventDefault();
            const btn = e.target.querySelector('button[type="submit"]');

            if (btn.disabled) return;

            const contactValid = validateCustomerContactField(true);
            const itemsValid = validateAllItemRows(true);
            if (!contactValid || !itemsValid) {
                if (!contactValid) {
                    expandClientSection();
                    emailGroup?.scrollIntoView({ block: 'center', behavior: 'smooth' });
                    if (contactMode === 'phone') phoneInput?.focus();
                    else emailInput?.focus();
                } else {
                    const firstInvalidRow = itemsList?.querySelector('[data-item-row].is-invalid');
                    firstInvalidRow?.querySelector('[data-field="item_name"]')?.focus();
                    firstInvalidRow?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
                }
                return;
            }

            btn.disabled = true;
            issuingClose = true;
            btn.classList.add('is-loading');

            try {
                if (!currentShop) return;

                const fd = new FormData(e.target);
                const valLang = (window.getValuonLang ? window.getValuonLang() : 'en');
                let email = null;
                let normalizedPhone = null;
                const isWalkIn = contactMode === 'qr';

                if (contactMode === 'phone') {
                    normalizedPhone = normalizePhone(phoneCountrySelect?.value, phoneInput?.value || '');
                    if (!normalizedPhone) {
                        window.showToast(valLang !== 'ru' ? 'Enter a valid customer phone number' : 'Введите корректный номер телефона покупателя', 'warning');
                        return;
                    }
                } else if (contactMode === 'email') {
                    email = String(fd.get('customer_email') || '').toLowerCase().trim();
                    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
                    if (!emailRegex.test(email)) {
                        window.showToast(valLang !== 'ru' ? 'Enter a valid customer email' : 'Введите корректный email покупателя', 'warning');
                        return;
                    }
                }

                const rawPurchaseDate = String(fd.get('purchase_date') || '').trim();
                if (!rawPurchaseDate || Number.isNaN(new Date(rawPurchaseDate).getTime())) {
                    window.showToast(
                        valLang !== 'ru'
                            ? 'Please select a valid purchase date and time'
                            : 'Укажите корректную дату и время покупки',
                        'warning'
                    );
                    forms.receipt?.querySelector('[name="purchase_date"]')?.focus();
                    return;
                }

                const items = readItemRows();
                if (items.length > 200) {
                    window.showToast(
                        valLang !== 'ru'
                            ? 'A receipt cannot contain more than 200 line items'
                            : 'В одном чеке не может быть более 200 позиций',
                        'warning'
                    );
                    return;
                }
                if (items.length === 0 || items.some(it => !it.itemName || it.qty <= 0 || it.warrantyMonths < 0 || Number.isNaN(it.warrantyMonths))) {
                    window.showToast(
                        valLang !== 'ru'
                            ? 'Fill in every line item (product, quantity)'
                            : 'Заполните все позиции чека (товар, количество)',
                        'warning'
                    );
                    return;
                }

                const fdPosId = fd.get('pos_terminal_id');
                const posTerm = currentTerminals.find((x) => x.id === fdPosId && x.is_active) || null;

                const hasTzSuffix = /(?:Z|[+-]\d{2}:\d{2})$/i.test(rawPurchaseDate);
                const isoPurchaseDate = hasTzSuffix
                    ? rawPurchaseDate
                    : new Date(rawPurchaseDate).toISOString();

                const invokeBody = {
                    shop_id: currentShop.id,
                    lang: bizLang(),
                    purchase_date: isoPurchaseDate,
                    payment_method: fd.get('payment_method'),
                    pos_terminal_id: posTerm ? posTerm.id : null,
                    items: items.map((it) => ({
                        item_name: it.itemName,
                        item_kind: it.itemKind || 'product',
                        ...(it.serialNumber ? { serial_number: it.serialNumber } : {}),
                        qty: it.qty,
                        unit_price: it.unitPrice,
                        ...(it.priceInclVat ? { price_incl_vat: true, entered_price: it.enteredPrice } : {}),
                        vat_rate: it.vatRate,
                        warranty_months: it.warrantyMonths,
                        warranty_days: it.warrantyDays,
                        discount: it.discount,
                        category: it.category,
                    })),
                };
                if (email) invokeBody.customer_email = email;
                if (normalizedPhone) invokeBody.customer_phone = normalizedPhone;
                if (isWalkIn) invokeBody.walk_in = true;

                const payloadFingerprint = JSON.stringify(invokeBody);
                if (!pendingIssueIdempotencyKey || pendingIssueFingerprint !== payloadFingerprint) {
                    pendingIssueIdempotencyKey = generateIssueIdempotencyKey();
                    pendingIssueFingerprint = payloadFingerprint;
                }
                invokeBody.idempotency_key = pendingIssueIdempotencyKey;

                // Signing, totals, customer lookup and the receipt/items write all
                // happen server-side (Edge Function issue-receipt): the shop's
                // private key is read only inside that function, by a service_role
                // client, and never touches the browser.
                let { data: issued, error: issueError } = await client.functions.invoke('issue-receipt', {
                    body: invokeBody,
                });

                // On 401 (stale/expired access token), refresh session once and retry
                if (issueError && issueError.context?.status === 401) {
                    try {
                        const { data: refreshed } = await client.auth.refreshSession();
                        if (refreshed?.session) {
                            ({ data: issued, error: issueError } = await client.functions.invoke('issue-receipt', {
                                body: invokeBody,
                            }));
                        }
                    } catch (_) { /* refresh failed — fall through to error handler */ }
                }

                if (issueError || !issued?.id) {
                    const isUnauth = issueError?.context?.status === 401;
                    let code = null;
                    try { code = (await issueError.context.json())?.error; } catch (_) { /* no body */ }
                    const errLang = (window.getValuonLang ? window.getValuonLang() : 'en');
                    const isEn = errLang !== 'ru';
                    const resolvedCode = (isUnauth || code === 'unauthorized') ? 'unauthorized' : code;
                    const issueErrorMap = {
                        unauthorized: {
                            en: 'Session expired — please sign in again',
                            ru: 'Сессия истекла — войдите заново',
                            type: 'error',
                        },
                        forbidden: {
                            en: 'You do not have permission to issue receipts for this shop',
                            ru: 'Нет прав на выписку чеков для этого магазина',
                            type: 'error',
                        },
                        shop_not_found: {
                            en: 'Shop not found',
                            ru: 'Магазин не найден',
                            type: 'error',
                        },
                        invalid_purchase_date: {
                            en: 'Purchase date cannot be in the future',
                            ru: 'Дата покупки не может быть в будущем',
                            type: 'warning',
                        },
                        invalid_payment_method: {
                            en: 'Unsupported payment method',
                            ru: 'Неподдерживаемый способ оплаты',
                            type: 'warning',
                        },
                        no_items: {
                            en: 'Add at least one item to the receipt',
                            ru: 'Добавьте хотя бы одну позицию в чек',
                            type: 'warning',
                        },
                        too_many_items: {
                            en: 'Too many items in one receipt (max 200)',
                            ru: 'Слишком много позиций в одном чеке (максимум 200)',
                            type: 'warning',
                        },
                        validation_failed: {
                            en: 'Check receipt fields (prices, quantities, warranty, customer contact)',
                            ru: 'Проверьте поля чека (цены, количество, гарантию, контакт покупателя)',
                            type: 'warning',
                        },
                        shop_key_missing: {
                            en: 'Digital signature error — please contact support',
                            ru: 'Ошибка криптоподписи — обратитесь в поддержку',
                            type: 'error',
                        },
                        signing_failed: {
                            en: 'Digital signature error — please contact support',
                            ru: 'Ошибка криптоподписи — обратитесь в поддержку',
                            type: 'error',
                        },
                    };
                    const mapped = resolvedCode ? issueErrorMap[resolvedCode] : null;
                    if (mapped) {
                        window.showToast(isEn ? mapped.en : mapped.ru, mapped.type);
                    } else {
                        window.showToast(isEn ? 'Receipt issue error' : 'Ошибка выписки чека', 'error');
                    }
                    logError('biz:issueReceipt', issueError || code);
                    return;
                }

                const succLang = (window.getValuonLang ? window.getValuonLang() : 'en');
                const receiptLabel = issued.receipt_number ? ` #RCP-${issued.receipt_number}` : '';
                window.showToast(succLang !== 'ru' ? `Receipt${receiptLabel} issued!` : `Чек${receiptLabel} выписан!`, 'success');
                saveShopContactMode(contactMode);
                resetPendingIssueKey();
                clearDraft();

                const resolvedEmail = issued.customer_email || email || null;
                const resolvedPhone = issued.customer_phone || normalizedPhone || null;

                if (customerHistory) {
                    if (resolvedEmail) {
                        customerHistory.emails = customerHistory.emails.filter((c) => c.email !== resolvedEmail);
                        customerHistory.emails.unshift({ email: resolvedEmail, status: issued.status });
                    }
                    if (resolvedPhone) {
                        customerHistory.phones = customerHistory.phones.filter((c) => c.phone !== resolvedPhone);
                        customerHistory.phones.unshift({ phone: resolvedPhone, status: issued.status, email: resolvedEmail || '' });
                    }
                }

                if (issued.email_quota && typeof issued.email_quota.limit === 'number') {
                    renderEmailQuotaPill(issued.email_quota);
                }
                showSuccessScreen({
                    id: issued.id,
                    receipt_number: issued.receipt_number,
                    short_code: issued.short_code || null,
                    customer_email: resolvedEmail,
                    customer_phone: resolvedPhone,
                    customer_user_id: issued.customer_user_id || null,
                    email_sent: Boolean(issued.email_sent),
                    claim_token: issued.claim_token || null,
                    claim_expires_at: issued.claim_expires_at || null,
                    payment_method: fd.get('payment_method'),
                    purchase_date: issued.purchase_date || isoPurchaseDate,
                    status: issued.status,
                    net_total: issued.net_total,
                    vat_amount: issued.vat_amount,
                    gross_total: issued.gross_total,
                    fiscal_hash: issued.fiscal_hash,
                    pos_serial: issued.pos_serial,
                    shop_id: currentShop.id,
                    shop_name: currentShop.shop_name,
                    receipt_items: items.map((it) => ({
                        item_name: it.itemName,
                        item_kind: it.itemKind,
                        serial_number: it.serialNumber || null,
                        qty: it.qty,
                        unit_price: it.unitPrice,
                        vat_rate: it.vatRate,
                        warranty_months: it.warrantyMonths,
                        warranty_days: it.warrantyDays,
                        discount_rate: it.discount,
                        net_total: it.netTotal,
                        vat_amount: it.vatAmount,
                        gross_total: it.grossTotal,
                    })),
                });

                issuingClose = false;
                await refreshDashboard(client, currentShop.id, stats, list);
            } catch (err) {
                logError('biz:issueReceiptCatch', err);
                const errLang = (window.getValuonLang ? window.getValuonLang() : 'en');
                window.showToast(errLang !== 'ru' ? 'Error issuing receipt' : 'Ошибка выписки чека', 'error');
            } finally {
                issuingClose = false;
                btn.disabled = false;
                btn.classList.remove('is-loading');
            }
        });
    }

    // === Receipt Lifecycle Modal (Refund / Void) ===
    const lcModal = document.getElementById('receipt-lifecycle-modal');
    const lcForm = document.getElementById('receipt-lifecycle-form');
    const lcSubtitle = document.getElementById('lifecycle-modal-subtitle');
    const lcCloseBtn = document.getElementById('close-lifecycle-modal');
    const lcCancelBtn = document.getElementById('cancel-lifecycle-btn');
    const lcConfirmBtn = document.getElementById('confirm-lifecycle-btn');
    const lcConfirmLabel = document.getElementById('confirm-lifecycle-label');
    const lcTabsEl = document.getElementById('lifecycle-action-tabs');
    const lcTabIndicatorEl = document.getElementById('lifecycle-tab-indicator');
    const lcTabBtns = Array.from(document.querySelectorAll('#receipt-lifecycle-modal .lifecycle-tab-btn'));
    const lcVoidNoticeWrap = document.getElementById('lifecycle-void-notice-wrap');
    const lcVoidNotice = document.getElementById('lifecycle-void-notice');
    const lcRefundSection = document.getElementById('lifecycle-refund-section');
    const lifecycleTabIndicator = createSegmentedIndicator(lcTabsEl, lcTabIndicatorEl, {
        itemSelector: '.lifecycle-tab-btn',
        activeClass: 'active',
    });
    const lcItemsList = document.getElementById('lifecycle-items-list');
    const lcSelectAllBtn = document.getElementById('lifecycle-select-all-btn');
    const lcRefundTotal = document.getElementById('lifecycle-refund-total');
    const lcRefundKindBadge = document.getElementById('lifecycle-refund-kind-badge');
    const lcReasonPresets = document.getElementById('lifecycle-reason-presets');
    const lcReasonInput = document.getElementById('lifecycle-reason-input');
    const lcErrorEl = document.getElementById('lifecycle-error');

    let lcReceipt = null;
    let lcAction = 'refund';
    let lcSelections = new Map(); // itemId -> qty to refund (0 = unchecked)
    let lcSubmitting = false;

    function getBizT() {
        const lang = (window.getValuonLang ? window.getValuonLang() : (window.businessCurrentLang || 'en'));
        return { lang, t: window.businessTranslations?.[lang] || window.businessTranslations?.en || {} };
    }

    function closeLifecycleModal() {
        if (!lcModal || lcModal.classList.contains('is-hidden') || lcModal.classList.contains('closing') || lcSubmitting) return;
        lcModal.classList.add('closing');
        setTimeout(() => {
            lcModal.classList.add('is-hidden');
            lcModal.classList.remove('closing');
            lcModal.setAttribute('aria-hidden', 'true');
            syncBodyModalLock();
            lcReceipt = null;
            lcSelections.clear();
        }, 250);
    }

    if (lcModal) {
        attachModalA11y(lcModal, { mode: 'hidden', onClose: closeLifecycleModal });
        lcCloseBtn?.addEventListener('click', closeLifecycleModal);
        lcCancelBtn?.addEventListener('click', closeLifecycleModal);
        lcModal.addEventListener('click', (e) => {
            if (e.target === lcModal || e.target.classList.contains('modal-backdrop')) {
                closeLifecycleModal();
            }
        });
    }

    function setLifecycleError(msg) {
        if (!lcErrorEl) return;
        lcErrorEl.textContent = msg || '';
    }

    function renderLifecyclePresets(animate = false) {
        if (!lcReasonPresets) return;
        const { t } = getBizT();
        const presets = lcAction === 'void'
            ? (t.lifecycle_presets_void || [])
            : (t.lifecycle_presets_refund || []);
        const currentVal = (lcReasonInput?.value || '').trim();
        lcReasonPresets.classList.remove('is-switching');
        lcReasonPresets.innerHTML = presets.map(p =>
            `<button type="button" class="lifecycle-preset-chip${currentVal === p ? ' active' : ''}" data-preset="${escapeHtml(p)}">${escapeHtml(p)}</button>`
        ).join('');
        if (animate) {
            void lcReasonPresets.offsetWidth;
            lcReasonPresets.classList.add('is-switching');
        }
    }

    function updateLifecycleRefundSummary() {
        if (!lcReceipt || !lcRefundTotal) return;
        const { lang, t } = getBizT();
        const currency = lcReceipt.currency || currentShop?.currency || 'EUR';
        const lineItems = Array.isArray(lcReceipt.receipt_items) ? lcReceipt.receipt_items : [];

        let totalDelta = 0;
        let allRemainingSelected = true;
        let anySelected = false;
        let selectableCount = 0;

        lineItems.forEach(it => {
            const qty = Math.max(1, parseInt(it.qty, 10) || 1);
            const already = Math.max(0, parseInt(it.refunded_qty, 10) || 0);
            const remaining = Math.max(0, qty - already);
            if (remaining > 0) {
                selectableCount++;
                const selQty = lcSelections.get(String(it.id)) || 0;
                if (selQty > 0) {
                    anySelected = true;
                    totalDelta += calcLineRefundAmount(it, selQty);
                }
                if (selQty < remaining) allRemainingSelected = false;
            }
        });

        totalDelta = Math.round(totalDelta * 100) / 100;
        const gross = parseFloat(lcReceipt.gross_total) || 0;
        const prevRef = parseFloat(lcReceipt.refunded_amount) || 0;
        if (allRemainingSelected && anySelected) {
            totalDelta = Math.max(0, Math.round((gross - prevRef) * 100) / 100);
        }

        lcRefundTotal.textContent = window.formatCurrency(totalDelta, currency, lang);

        if (lcRefundKindBadge) {
            if (!anySelected) {
                lcRefundKindBadge.textContent = '';
                lcRefundKindBadge.classList.remove('is-full');
            } else if (allRemainingSelected) {
                lcRefundKindBadge.textContent = t.lifecycle_kind_full || 'Полный возврат';
                lcRefundKindBadge.classList.add('is-full');
            } else {
                lcRefundKindBadge.textContent = t.lifecycle_kind_partial || 'Частичный возврат';
                lcRefundKindBadge.classList.remove('is-full');
            }
        }

        if (lcSelectAllBtn) {
            const key = (allRemainingSelected && selectableCount > 0) ? 'lifecycle_deselect_all' : 'lifecycle_select_all';
            lcSelectAllBtn.textContent = t[key] || (key === 'lifecycle_deselect_all' ? 'Снять выбор' : 'Выбрать все');
        }
    }

    function renderLifecycleItems() {
        if (!lcReceipt || !lcItemsList) return;
        const { lang, t } = getBizT();
        const currency = lcReceipt.currency || currentShop?.currency || 'EUR';
        const lineItems = Array.isArray(lcReceipt.receipt_items) ? lcReceipt.receipt_items : [];

        lcItemsList.innerHTML = lineItems.map(it => {
            const id = String(it.id || '');
            const qty = Math.max(1, parseInt(it.qty, 10) || 1);
            const already = Math.max(0, parseInt(it.refunded_qty, 10) || 0);
            const remaining = Math.max(0, qty - already);
            const exhausted = remaining <= 0;
            const selQty = exhausted ? 0 : (lcSelections.get(id) || 0);
            const checked = selQty > 0;
            const previewAmt = checked ? calcLineRefundAmount(it, selQty) : calcLineRefundAmount(it, remaining);
            const subText = exhausted
                ? (t.lifecycle_item_returned_badge || 'Возвращено')
                : already > 0
                    ? (t.lifecycle_item_remaining || 'Доступно: {rem} из {qty}').replace('{rem}', String(remaining)).replace('{qty}', String(qty))
                    : `×${qty}`;

            const stepperHtml = (!exhausted && remaining > 1 && checked) ? `
                <div class="lifecycle-qty-stepper" data-item-id="${escapeHtml(id)}">
                    <button type="button" class="lifecycle-qty-btn" data-qty-delta="-1" ${selQty <= 1 ? 'disabled' : ''} aria-label="−">−</button>
                    <span class="lifecycle-qty-val">${selQty}</span>
                    <button type="button" class="lifecycle-qty-btn" data-qty-delta="1" ${selQty >= remaining ? 'disabled' : ''} aria-label="+">+</button>
                </div>` : '';

            const svcBadgeHtml = it.item_kind === 'service'
                ? ` <span class="service-kind-badge">${escapeHtml(t.kind_service || (lang !== 'ru' ? 'Service' : 'Услуга'))}</span>`
                : '';

            return `
                <div class="lifecycle-item-row${checked ? ' is-selected' : ''}${exhausted ? ' is-exhausted' : ''}" data-item-id="${escapeHtml(id)}">
                    <input type="checkbox" class="lifecycle-item-check" data-item-id="${escapeHtml(id)}" ${checked ? 'checked' : ''} ${exhausted ? 'disabled' : ''}>
                    <div class="lifecycle-item-info">
                        <span class="lifecycle-item-name" title="${escapeHtml(it.item_name)}">${escapeHtml(it.item_name)}${svcBadgeHtml}</span>
                        <span class="lifecycle-item-sub">${escapeHtml(subText)}</span>
                    </div>
                    ${stepperHtml}
                    <span class="lifecycle-item-amount">${exhausted ? '—' : escapeHtml(window.formatCurrency(previewAmt, currency, lang))}</span>
                </div>`;
        }).join('');

        updateLifecycleRefundSummary();
    }

    function updateLifecycleTabUI({ instant = false, animatePresets = false } = {}) {
        if (!lcReceipt) return;
        const { t } = getBizT();
        const lc = getLifecycleStatus(lcReceipt);
        const voidHours = getVoidRemainingHours(lcReceipt);
        const voidAllowed = lc === 'active' && voidHours > 0;

        lcTabBtns.forEach(btn => {
            const act = btn.dataset.lifecycleAction;
            const isActive = act === lcAction;
            btn.classList.toggle('active', isActive);
            btn.setAttribute('aria-selected', String(isActive));
            if (act === 'void') {
                btn.disabled = !voidAllowed;
            }
        });
        lifecycleTabIndicator.update(instant);

        const hideRefund = lcAction !== 'refund';
        if (lcRefundSection) {
            lcRefundSection.classList.toggle('is-hidden', hideRefund);
            lcRefundSection.setAttribute('aria-hidden', String(hideRefund));
            lcRefundSection.inert = hideRefund;
        }

        if (lcVoidNotice) {
            const noticeTarget = lcVoidNoticeWrap || lcVoidNotice;
            if (lcAction === 'void') {
                noticeTarget.classList.remove('is-hidden');
                noticeTarget.setAttribute('aria-hidden', 'false');
                lcVoidNotice.classList.remove('is-warning');
                lcVoidNotice.innerHTML = `<i class="fa-solid fa-clock" aria-hidden="true"></i><span>${escapeHtml((t.lifecycle_void_available || '').replace('{hours}', String(voidHours)))}</span>`;
            } else if (!voidAllowed) {
                noticeTarget.classList.remove('is-hidden');
                noticeTarget.setAttribute('aria-hidden', 'false');
                lcVoidNotice.classList.add('is-warning');
                const msg = lc === 'partially_refunded'
                    ? (t.lifecycle_void_has_refunds || 'По этому чеку уже был частичный возврат — аннулирование недоступно.')
                    : (t.lifecycle_void_expired || 'Прошло более 24 часов — аннулирование недоступно. Оформите возврат.');
                lcVoidNotice.innerHTML = `<i class="fa-solid fa-circle-info" aria-hidden="true"></i><span>${escapeHtml(msg)}</span>`;
            } else {
                noticeTarget.classList.add('is-hidden');
                noticeTarget.setAttribute('aria-hidden', 'true');
            }
        }

        if (lcConfirmLabel && lcConfirmBtn) {
            const icon = lcConfirmBtn.querySelector('i');
            if (lcAction === 'void') {
                lcConfirmLabel.textContent = t.lifecycle_confirm_void || 'Аннулировать чек';
                if (icon) icon.className = 'fa-solid fa-ban';
            } else {
                lcConfirmLabel.textContent = t.lifecycle_confirm_refund || 'Оформить возврат';
                if (icon) icon.className = 'fa-solid fa-rotate-left';
            }
        }

        setLifecycleError('');
        renderLifecyclePresets(animatePresets);
    }

    function openLifecycleModal(receipt) {
        if (!lcModal || !receipt || isReceiptClosed(receipt)) return;
        lcReceipt = receipt;
        lcAction = 'refund';
        lcSelections.clear();
        setLifecycleError('');

        const lineItems = Array.isArray(receipt.receipt_items) ? receipt.receipt_items : [];
        lineItems.forEach(it => {
            const qty = Math.max(1, parseInt(it.qty, 10) || 1);
            const already = Math.max(0, parseInt(it.refunded_qty, 10) || 0);
            const remaining = Math.max(0, qty - already);
            if (remaining > 0 && it.id) {
                lcSelections.set(String(it.id), remaining);
            }
        });

        const receiptNum = receipt.receipt_number ? `#RCP-${receipt.receipt_number}` : `#${String(receipt.id).slice(0, 8).toUpperCase()}`;
        if (lcSubtitle) {
            const contactStr = getCustomerContactSummary(receipt);
            lcSubtitle.textContent = contactStr ? `${receiptNum} · ${contactStr}` : receiptNum;
        }
        if (lcReasonInput) {
            lcReasonInput.value = '';
        }

        renderLifecycleItems();
        updateLifecycleTabUI({ instant: true, animatePresets: false });

        lcModal.classList.remove('is-hidden');
        lcModal.setAttribute('aria-hidden', 'false');
        document.documentElement.classList.add('modal-open');
        requestAnimationFrame(() => lifecycleTabIndicator.update(true));
    }

    lcTabBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            if (btn.disabled) return;
            const nextAction = btn.dataset.lifecycleAction;
            if (nextAction === lcAction) return;
            lcAction = nextAction;
            updateLifecycleTabUI({ instant: false, animatePresets: true });
        });
    });

    lcSelectAllBtn?.addEventListener('click', () => {
        if (!lcReceipt) return;
        const lineItems = Array.isArray(lcReceipt.receipt_items) ? lcReceipt.receipt_items : [];
        let allSelected = true;
        lineItems.forEach(it => {
            const rem = Math.max(0, (parseInt(it.qty, 10) || 1) - (parseInt(it.refunded_qty, 10) || 0));
            if (rem > 0 && (lcSelections.get(String(it.id)) || 0) < rem) allSelected = false;
        });

        lineItems.forEach(it => {
            const rem = Math.max(0, (parseInt(it.qty, 10) || 1) - (parseInt(it.refunded_qty, 10) || 0));
            if (rem <= 0 || !it.id) return;
            if (allSelected) lcSelections.delete(String(it.id));
            else lcSelections.set(String(it.id), rem);
        });
        setLifecycleError('');
        renderLifecycleItems();
    });

    lcItemsList?.addEventListener('change', (e) => {
        const cb = e.target.closest('.lifecycle-item-check');
        if (!cb || !lcReceipt) return;
        const id = cb.dataset.itemId;
        const item = (lcReceipt.receipt_items || []).find(x => String(x.id) === id);
        if (!item) return;
        const rem = Math.max(0, (parseInt(item.qty, 10) || 1) - (parseInt(item.refunded_qty, 10) || 0));
        if (cb.checked && rem > 0) {
            lcSelections.set(id, rem);
        } else {
            lcSelections.delete(id);
        }
        setLifecycleError('');
        renderLifecycleItems();
    });

    lcItemsList?.addEventListener('click', (e) => {
        if (!lcReceipt) return;
        const btn = e.target.closest('.lifecycle-qty-btn');
        if (btn) {
            const stepper = btn.closest('.lifecycle-qty-stepper');
            const id = stepper?.dataset.itemId;
            const delta = parseInt(btn.dataset.qtyDelta, 10) || 0;
            const item = (lcReceipt.receipt_items || []).find(x => String(x.id) === id);
            if (!item) return;
            const rem = Math.max(0, (parseInt(item.qty, 10) || 1) - (parseInt(item.refunded_qty, 10) || 0));
            const cur = lcSelections.get(id) || 1;
            const next = Math.max(1, Math.min(rem, cur + delta));
            lcSelections.set(id, next);
            renderLifecycleItems();
            return;
        }
        if (e.target.closest('.lifecycle-qty-stepper') || e.target.closest('.lifecycle-item-check')) return;
        const row = e.target.closest('.lifecycle-item-row:not(.is-exhausted)');
        const cb = row?.querySelector('.lifecycle-item-check:not(:disabled)');
        if (!cb) return;
        cb.checked = !cb.checked;
        cb.dispatchEvent(new Event('change', { bubbles: true }));
    });

    lcReasonPresets?.addEventListener('click', (e) => {
        const chip = e.target.closest('.lifecycle-preset-chip');
        if (!chip || !lcReasonInput) return;
        lcReasonInput.value = chip.dataset.preset || '';
        setLifecycleError('');
        renderLifecyclePresets();
    });

    lcReasonInput?.addEventListener('input', () => {
        setLifecycleError('');
        renderLifecyclePresets();
    });

    let lcHoldApproved = false;
    if (lcConfirmBtn && lcForm) {
        attachHoldToConfirm(lcConfirmBtn, {
            duration: 1200,
            labelEl: lcConfirmLabel,
            getHintText: () => {
                const { lang, t } = getBizT();
                return t.hold_to_confirm_hint || (lang !== 'ru' ? 'Hold 1.2s' : 'Удерживайте 1.2с');
            },
            canStart: () => {
                if (!lcReceipt || lcSubmitting || !currentShop) return false;
                const { t } = getBizT();
                const reason = (lcReasonInput?.value || '').trim();
                if (!reason) {
                    setLifecycleError(t.lifecycle_err_reason_required || 'Укажите причину операции');
                    lcReasonInput?.focus();
                    return false;
                }
                if (lcAction === 'refund') {
                    let hasSelected = false;
                    (lcReceipt.receipt_items || []).forEach(it => {
                        if ((lcSelections.get(String(it.id)) || 0) > 0 && it.id) hasSelected = true;
                    });
                    if (!hasSelected) {
                        setLifecycleError(t.lifecycle_err_items_required || 'Выберите хотя бы одну позицию для возврата');
                        return false;
                    }
                }
                setLifecycleError('');
                return true;
            },
            onConfirm: () => {
                lcHoldApproved = true;
                lcForm.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
            },
        });
    }

    lcForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!lcHoldApproved) {
            lcConfirmBtn?.focus();
            return;
        }
        lcHoldApproved = false;
        if (!lcReceipt || lcSubmitting || !currentShop) return;

        const { t } = getBizT();
        const reason = (lcReasonInput?.value || '').trim();
        if (!reason) {
            setLifecycleError(t.lifecycle_err_reason_required || 'Укажите причину операции');
            lcReasonInput?.focus();
            return;
        }

        let pItems = null;
        if (lcAction === 'refund') {
            pItems = [];
            (lcReceipt.receipt_items || []).forEach(it => {
                const selQty = lcSelections.get(String(it.id)) || 0;
                if (selQty > 0 && it.id) {
                    pItems.push({ item_id: it.id, qty: selQty });
                }
            });
            if (pItems.length === 0) {
                setLifecycleError(t.lifecycle_err_items_required || 'Выберите хотя бы одну позицию для возврата');
                return;
            }
        }

        lcSubmitting = true;
        if (lcConfirmBtn) {
            lcConfirmBtn.disabled = true;
            const icon = lcConfirmBtn.querySelector('i');
            if (icon) icon.className = 'fa-solid fa-circle-notch fa-spin';
        }

        try {
            const { data, error } = await client.rpc('change_receipt_lifecycle', {
                p_receipt_id: lcReceipt.id,
                p_action: lcAction,
                p_reason: reason,
                p_items: pItems,
            });

            if (error) throw error;

            const newStatus = data?.lifecycle_status || (lcAction === 'void' ? 'voided' : 'refunded');
            const toastMsg = newStatus === 'voided'
                ? (t.lifecycle_success_void || 'Чек аннулирован')
                : newStatus === 'partially_refunded'
                    ? (t.lifecycle_success_partial || 'Частичный возврат оформлен')
                    : (t.lifecycle_success_refund || 'Полный возврат оформлен');

            window.showToast(toastMsg, 'success');
            lcSubmitting = false;
            closeLifecycleModal();
            await refreshDashboard(client, currentShop.id, stats, list);
        } catch (err) {
            logError('biz:changeLifecycle', err);
            const rawMsg = String(err?.message || '');
            let userMsg = t.lifecycle_err_generic || 'Не удалось обновить статус чека';
            if (err?.code === 'PGRST202' || err?.code === '42883' || rawMsg.includes('change_receipt_lifecycle')) {
                userMsg = t.lifecycle_err_migration || 'Примените SQL-миграцию в Supabase для включения возвратов и аннулирования.';
            } else if (rawMsg.includes('VOID_WINDOW_EXPIRED')) {
                userMsg = t.lifecycle_err_void_window || 'Срок аннулирования (24 часа) истёк. Оформите возврат.';
            } else if (rawMsg.includes('RECEIPT_ALREADY_CLOSED')) {
                userMsg = t.lifecycle_err_already_closed || 'Чек уже закрыт.';
            }
            setLifecycleError(userMsg);
            window.showToast(userMsg, 'error');
        } finally {
            lcSubmitting = false;
            if (lcConfirmBtn) {
                lcConfirmBtn.disabled = false;
                const { t: t2 } = getBizT();
                const icon = lcConfirmBtn.querySelector('i');
                if (icon) {
                    icon.className = lcAction === 'void' ? 'fa-solid fa-ban' : 'fa-solid fa-rotate-left';
                }
                if (lcConfirmLabel) {
                    lcConfirmLabel.textContent = lcAction === 'void'
                        ? (t2.lifecycle_confirm_void || 'Аннулировать чек')
                        : (t2.lifecycle_confirm_refund || 'Оформить возврат');
                }
            }
        }
    });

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

    function updateAdvancedFiltersBadge() {
        const count = getActiveAdvancedFilterCount();
        if (filtersBadgeEl) {
            filtersBadgeEl.textContent = String(count);
            filtersBadgeEl.classList.toggle('is-hidden', count === 0);
        }
        clearAdvFiltersBtn?.classList.toggle('is-hidden', count === 0);
        toggleFiltersBtn?.classList.toggle('has-active', count > 0);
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
        if (filterDateFromInput) filterDateFromInput.value = '';
        if (filterDateToInput) filterDateToInput.value = '';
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
        if (filterDateFromInput) filterDateFromInput.value = receiptDateFrom;
        if (filterDateToInput) filterDateToInput.value = receiptDateTo;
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
    }

    if (exportTriggerBtn && exportMenu) {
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

    function sanitizeCsvCell(value) {
        let str = value == null ? '' : String(value);
        const isSafeNumber = /^\s*-\d+(\.\d+)?\s*$/.test(str);
        const isSafePhone = /^\s*\+\d[\d\s]+\s*$/.test(str);
        if (/^[\s\u0000-\u0020]*[=+\-@|]/.test(str) && !isSafeNumber && !isSafePhone) {
            str = `'${str}`;
        }
        if (/[",\r\n;]/.test(str)) {
            return `"${str.replace(/"/g, '""')}"`;
        }
        return str;
    }

    function triggerBlobDownload(blob, filename) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        }, 250);
    }

    function getExportContext(rowsOverride) {
        const currentLang = (window.getValuonLang ? window.getValuonLang() : (window.businessCurrentLang || 'en'));
        const bt = window.businessTranslations || {};
        const t = bt[currentLang] || bt.en || {};
        const payMethodMap = {
            card: formatPaymentMethodLabel('card', t, currentLang),
            cash: formatPaymentMethodLabel('cash', t, currentLang),
            bank_transfer: formatPaymentMethodLabel('bank_transfer', t, currentLang),
            transfer: formatPaymentMethodLabel('transfer', t, currentLang),
            online: formatPaymentMethodLabel('online', t, currentLang),
            other: formatPaymentMethodLabel('other', t, currentLang),
        };
        const filtered = Array.isArray(rowsOverride) ? rowsOverride : (currentReceiptsList || []);
        const lcLabelMap = {
            active: t.lifecycle_active || (currentLang !== 'ru' ? 'Active' : 'Активен'),
            partially_refunded: t.lifecycle_partially_refunded || (currentLang !== 'ru' ? 'Partial Refund' : 'Частичный возврат'),
            refunded: t.lifecycle_refunded || (currentLang !== 'ru' ? 'Refunded' : 'Возврат'),
            voided: t.lifecycle_voided || (currentLang !== 'ru' ? 'Voided' : 'Аннулирован'),
        };
        return { currentLang, t, payMethodMap, filtered, lcLabelMap };
    }

    async function loadExportRows() {
        const currentLang = (window.getValuonLang ? window.getValuonLang() : (window.businessCurrentLang || 'en'));
        const bt = window.businessTranslations || {};
        const t = bt[currentLang] || bt.en || {};
        if (receiptsTotalMatched > currentReceiptsList.length) {
            const tpl = t.exporting_progress || (currentLang !== 'ru' ? 'Preparing export… ({n})' : 'Подготовка экспорта… ({n})');
            window.showToast(
                tpl.replace('{n}', String(receiptsTotalMatched)),
                'info'
            );
        }
        return await fetchAllReceiptsForExport();
    }

    async function exportFilteredReceiptsXlsx() {
        setExportMenuOpen(false);
        if (isExportingReceipts) return;
        isExportingReceipts = true;
        updateExportMenuState();
        try {
            const allRows = await loadExportRows();
            const { currentLang, t, payMethodMap, filtered, lcLabelMap } = getExportContext(allRows);
            if (filtered.length === 0) {
                window.showToast(t.export_csv_empty || (currentLang !== 'ru' ? 'No receipts to export' : 'Нет чеков для экспорта'), 'warning');
                return;
            }

            const receiptRows = [];
            const itemRows = [];

            for (const r of filtered) {
                const lc = getLifecycleStatus(r);
                const receiptNum = r.receipt_number ? `#RCP-${r.receipt_number}` : `#${String(r.id).slice(0, 8).toUpperCase()}`;
                const dateIso = toSafeIsoDate(r.purchase_date);
                const binding = r.status === 'verified'
                    ? (t.status_verified_short || 'Linked')
                    : (t.status_pending_short || 'Pending');
                const payRaw = (r.payment_method || '').toLowerCase();
                const payLabel = payMethodMap[payRaw] || r.payment_method || '';
                const lineItems = Array.isArray(r.receipt_items) ? r.receipt_items : [];
                const currency = r.currency || currentShop?.currency || 'EUR';
                const grossVal = Math.round((parseFloat(r.gross_total) || 0) * 100) / 100;
                const vatVal = Math.round((parseFloat(r.vat_amount) || 0) * 100) / 100;
                const netVal = r.net_total != null && Number.isFinite(parseFloat(r.net_total))
                    ? Math.round(parseFloat(r.net_total) * 100) / 100
                    : Math.max(0, Math.round((grossVal - vatVal) * 100) / 100);
                const refundedVal = Math.round((parseFloat(r.refunded_amount) || 0) * 100) / 100;
                const netRevenueVal = Math.round(getNetReceiptRevenue(r) * 100) / 100;
                const totalUnits = lineItems.reduce((sum, it) => sum + Math.max(1, parseInt(it.qty, 10) || 1), 0);

                const phoneExport = r.customer_phone ? formatPhoneDisplay(r.customer_phone) : '';
                receiptRows.push([
                    receiptNum,
                    dateIso,
                    r.customer_email || '',
                    phoneExport,
                    binding,
                    lcLabelMap[lc] || lc,
                    payLabel,
                    r.pos_serial || '',
                    totalUnits,
                    netVal,
                    vatVal,
                    grossVal,
                    refundedVal,
                    netRevenueVal,
                    currency,
                    r.status_reason || '',
                ]);

                for (const it of lineItems) {
                    const qty = Math.max(1, parseInt(it.qty, 10) || 1);
                    const refQty = Math.max(0, parseInt(it.refunded_qty, 10) || 0);
                    const lineGross = Math.round((parseFloat(it.gross_total) || 0) * 100) / 100;
                    const lineVat = Math.round((parseFloat(it.vat_amount) || 0) * 100) / 100;
                    const lineNet = it.net_total != null && Number.isFinite(parseFloat(it.net_total))
                        ? Math.round(parseFloat(it.net_total) * 100) / 100
                        : Math.max(0, Math.round((lineGross - lineVat) * 100) / 100);
                    const unitPrice = it.unit_price != null && Number.isFinite(parseFloat(it.unit_price))
                        ? Math.round(parseFloat(it.unit_price) * 100) / 100
                        : Math.round((lineGross / qty) * 100) / 100;
                    const vatRate = it.vat_rate != null && Number.isFinite(parseFloat(it.vat_rate))
                        ? parseFloat(it.vat_rate)
                        : 0;
                    const discountRate = it.discount_rate != null && Number.isFinite(parseFloat(it.discount_rate))
                        ? parseFloat(it.discount_rate)
                        : 0;
                    const itemKindLabel = it.item_kind === 'service'
                        ? (t.kind_service || (currentLang !== 'ru' ? 'Service' : 'Услуга'))
                        : (t.kind_product || (currentLang !== 'ru' ? 'Product' : 'Товар'));
                    const categoryVal = it.category || '';
                    const warrantyMonths = Math.max(0, parseInt(it.warranty_months, 10) || 0);
                    const warrantyDays = Math.max(0, parseInt(it.warranty_days, 10) || 0);

                    itemRows.push([
                        receiptNum,
                        dateIso,
                        r.customer_email || '',
                        phoneExport,
                        it.item_name || '',
                        itemKindLabel,
                        categoryVal,
                        qty,
                        refQty,
                        unitPrice,
                        discountRate,
                        vatRate,
                        lineNet,
                        lineVat,
                        lineGross,
                        warrantyMonths,
                        warrantyDays,
                        currency,
                        lcLabelMap[lc] || lc,
                    ]);
                }
            }

            const { buildXlsxBlob } = await import('./xlsx-export.js?v=202612231902');
            const blob = buildXlsxBlob([
                {
                    name: t.export_sheet_receipts || (currentLang !== 'ru' ? 'Receipts' : 'Чеки'),
                    columns: [
                        { header: t.csv_col_number || 'Receipt #', minWidth: 16 },
                        { header: t.csv_col_date || 'Date', minWidth: 13 },
                        { header: t.csv_col_email || 'Customer Email', minWidth: 24 },
                        { header: t.csv_col_phone || 'Customer Phone', minWidth: 18 },
                        { header: t.csv_col_binding || 'Binding', minWidth: 14 },
                        { header: t.csv_col_lifecycle || 'Receipt Status', minWidth: 18 },
                        { header: t.csv_col_payment || 'Payment', minWidth: 12 },
                        { header: t.csv_col_register || 'Register', minWidth: 14 },
                        { header: t.csv_col_items_count || 'Items Qty', type: 'int', minWidth: 13 },
                        { header: t.csv_col_net || 'Net', type: 'money', minWidth: 13 },
                        { header: t.csv_col_vat || 'VAT', type: 'money', minWidth: 12 },
                        { header: t.csv_col_gross || 'Gross Total', type: 'money', minWidth: 14 },
                        { header: t.csv_col_refunded || 'Refunded', type: 'money', minWidth: 13 },
                        { header: t.csv_col_net_revenue || 'Net Revenue', type: 'money', minWidth: 14 },
                        { header: t.csv_col_currency || 'Currency', minWidth: 10 },
                        { header: t.csv_col_reason || 'Reason', minWidth: 22 },
                    ],
                    rows: receiptRows,
                },
                {
                    name: t.export_sheet_items || (currentLang !== 'ru' ? 'Line Items' : 'Позиции'),
                    columns: [
                        { header: t.csv_col_number || 'Receipt #', minWidth: 16 },
                        { header: t.csv_col_date || 'Date', minWidth: 13 },
                        { header: t.csv_col_email || 'Customer Email', minWidth: 24 },
                        { header: t.csv_col_phone || 'Customer Phone', minWidth: 18 },
                        { header: t.xlsx_item_col_name || (currentLang !== 'ru' ? 'Item' : 'Позиция'), minWidth: 26 },
                        { header: t.xlsx_item_col_type || (currentLang !== 'ru' ? 'Type' : 'Тип'), minWidth: 12 },
                        { header: t.xlsx_item_col_category || (currentLang !== 'ru' ? 'Category' : 'Категория'), minWidth: 16 },
                        { header: t.xlsx_item_col_qty || 'Qty', type: 'int', minWidth: 10 },
                        { header: t.xlsx_item_col_refunded_qty || 'Refunded Qty', type: 'int', minWidth: 14 },
                        { header: t.xlsx_item_col_unit_price || 'Unit Price', type: 'money', minWidth: 13 },
                        { header: t.xlsx_item_col_discount_rate || (currentLang !== 'ru' ? 'Discount %' : 'Скидка %'), type: 'number', minWidth: 12 },
                        { header: t.xlsx_item_col_vat_rate || 'VAT %', type: 'number', minWidth: 10 },
                        { header: t.csv_col_net || 'Net', type: 'money', minWidth: 13 },
                        { header: t.csv_col_vat || 'VAT', type: 'money', minWidth: 12 },
                        { header: t.csv_col_gross || 'Gross Total', type: 'money', minWidth: 14 },
                        { header: t.xlsx_item_col_warranty || 'Warranty (mo.)', type: 'int', minWidth: 15 },
                        { header: t.xlsx_item_col_warranty_days || (currentLang !== 'ru' ? 'Warranty (days)' : 'Гарантия (дн.)'), type: 'int', minWidth: 15 },
                        { header: t.csv_col_currency || 'Currency', minWidth: 10 },
                        { header: t.csv_col_lifecycle || 'Receipt Status', minWidth: 18 },
                    ],
                    rows: itemRows,
                },
            ]);

            const todayStr = new Date().toISOString().slice(0, 10);
            triggerBlobDownload(blob, `valuon-receipts-${todayStr}.xlsx`);
            const doneTpl = t.export_xlsx_done || (currentLang !== 'ru' ? 'Excel downloaded ({n} receipts)' : 'Excel-файл скачан (чеков: {n})');
            window.showToast(doneTpl.replace('{n}', String(filtered.length)), 'success');
        } catch (err) {
            logError('biz:exportXlsx', err);
            const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
            window.showToast(window.t('toast_export_failed'), 'error');
        } finally {
            isExportingReceipts = false;
            updateExportMenuState();
        }
    }

    async function exportFilteredReceiptsCsv() {
        setExportMenuOpen(false);
        if (isExportingReceipts) return;
        isExportingReceipts = true;
        updateExportMenuState();
        try {
            const allRows = await loadExportRows();
            const { currentLang, t, payMethodMap, filtered, lcLabelMap } = getExportContext(allRows);
            if (filtered.length === 0) {
                window.showToast(t.export_csv_empty || (currentLang !== 'ru' ? 'No receipts to export' : 'Нет чеков для экспорта'), 'warning');
                return;
            }

            const headers = [
                t.csv_col_number || 'Receipt #',
                t.csv_col_date || 'Date',
                t.csv_col_email || 'Customer Email',
                t.csv_col_phone || 'Customer Phone',
                t.csv_col_binding || 'Binding',
                t.csv_col_lifecycle || 'Receipt Status',
                t.csv_col_payment || 'Payment',
                t.csv_col_register || 'Register',
                t.csv_col_items || 'Items',
                t.csv_col_currency || 'Currency',
                t.csv_col_net || 'Net',
                t.csv_col_vat || 'VAT',
                t.csv_col_gross || 'Gross Total',
                t.csv_col_refunded || 'Refunded',
                t.csv_col_net_revenue || 'Net Revenue',
                t.csv_col_reason || 'Reason',
            ];

            // Use semicolon (;) delimiter for European/Russian Excel compatibility,
            // and join line items with " | " so no internal delimiter splits columns.
            const DELIM = ';';
            const rows = filtered.map(r => {
                const lc = getLifecycleStatus(r);
                const receiptNum = r.receipt_number ? `#RCP-${r.receipt_number}` : `#${String(r.id).slice(0, 8).toUpperCase()}`;
                const dateIso = toSafeIsoDate(r.purchase_date);
                const binding = r.status === 'verified'
                    ? (t.status_verified_short || 'Linked')
                    : (t.status_pending_short || 'Pending');
                const payRaw = (r.payment_method || '').toLowerCase();
                const payLabel = payMethodMap[payRaw] || r.payment_method || '';
                const itemsSummary = Array.isArray(r.receipt_items)
                    ? r.receipt_items
                        .map(it => {
                            const base = `${String(it.item_name || '').replace(/[;|\r\n]+/g, ' ').trim()} x${Math.max(1, parseInt(it.qty, 10) || 1)}`;
                            const disc = parseFloat(it.discount_rate) || 0;
                            const cat = it.category ? ` [${String(it.category).replace(/[;|\r\n]+/g, ' ').trim()}]` : '';
                            return `${base}${disc > 0 ? ` (-${disc}%)` : ''}${cat}`;
                        })
                        .join(' | ')
                    : '';
                const grossNum = parseFloat(r.gross_total) || 0;
                const vatNum = parseFloat(r.vat_amount) || 0;
                const netNum = r.net_total != null && Number.isFinite(parseFloat(r.net_total))
                    ? parseFloat(r.net_total)
                    : Math.max(0, grossNum - vatNum);
                const refundedNum = parseFloat(r.refunded_amount) || 0;
                const netRevenueNum = getNetReceiptRevenue(r);
                const phoneExport = r.customer_phone ? formatPhoneDisplay(r.customer_phone) : '';

                return [
                    receiptNum,
                    dateIso,
                    r.customer_email || '',
                    phoneExport,
                    binding,
                    lcLabelMap[lc] || lc,
                    payLabel,
                    r.pos_serial || '',
                    itemsSummary,
                    r.currency || currentShop?.currency || 'EUR',
                    netNum.toFixed(2),
                    vatNum.toFixed(2),
                    grossNum.toFixed(2),
                    refundedNum.toFixed(2),
                    netRevenueNum.toFixed(2),
                    r.status_reason || '',
                ].map(sanitizeCsvCell).join(DELIM);
            });

            const csvContent = '\uFEFF' + [headers.map(sanitizeCsvCell).join(DELIM), ...rows].join('\r\n');
            const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
            const todayStr = new Date().toISOString().slice(0, 10);
            triggerBlobDownload(blob, `valuon-receipts-${todayStr}.csv`);

            const doneTpl = t.export_csv_done || (currentLang !== 'ru' ? 'Exported {n} receipts' : 'Экспортировано чеков: {n}');
            window.showToast(doneTpl.replace('{n}', String(filtered.length)), 'success');
        } catch (err) {
            logError('biz:exportCsv', err);
            const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
            window.showToast(window.t('toast_export_failed'), 'error');
        } finally {
            isExportingReceipts = false;
            updateExportMenuState();
        }
    }

    document.getElementById('export-receipts-xlsx-btn')?.addEventListener('click', exportFilteredReceiptsXlsx);
    document.getElementById('export-receipts-csv-btn')?.addEventListener('click', exportFilteredReceiptsCsv);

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

    function renderReceiptInspectorContent(r) {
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

        const buyerLine = [r.customer_email, r.customer_phone].filter(Boolean).join(' · ')
            || (isRu ? 'Покупатель без контакта (QR)' : 'Walk-in customer (QR)');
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
        if (Number.isFinite(netVal) && netVal > 0) taxParts.push(`${isRu ? 'Нетто' : 'Net'} ${fmtCur(netVal)}`);
        if (Number.isFinite(vatVal) && vatVal > 0) taxParts.push(`${isRu ? 'НДС' : 'VAT'} ${fmtCur(vatVal)}`);

        const payMap = {
            card: t.pay_card || (isRu ? 'Карта' : 'Card'),
            cash: t.pay_cash || (isRu ? 'Наличные' : 'Cash'),
            online: t.pay_online || (isRu ? 'Онлайн' : 'Online'),
            bank_transfer: t.pay_transfer || (isRu ? 'Перевод' : 'Bank transfer'),
            other: t.pay_other || (isRu ? 'Другое' : 'Other'),
        };
        const payLabel = payMap[r.payment_method] || r.payment_method || '—';
        const registerLabel = r.pos_serial || (isRu ? 'Не указана' : 'Unassigned');
        const sigLabel = r.fiscal_hash
            ? `Ed25519 · ${String(r.fiscal_hash).slice(0, 8)}…`
            : (isRu ? 'Без подписи' : 'Unsigned');

        const purchaseDt = r.purchase_date || r.created_at;
        const purchaseStr = purchaseDt
            ? new Date(purchaseDt).toLocaleString(locale, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
            : '—';

        // Lifecycle banner
        let lifecycleHtml = '';
        if (lc !== 'active' && (r.status_reason || r.status_changed_at || refundedVal > 0)) {
            const changedStr = r.status_changed_at ? new Date(r.status_changed_at).toLocaleDateString(locale) : '';
            const refPart = (lc === 'refunded' || isPartial) && refundedVal > 0 ? ` · −${escapeHtml(fmtCur(refundedVal))}` : '';
            lifecycleHtml = `
                <div class="receipt-lifecycle-meta is-${escapeHtml(lc)}">
                    <span><strong>${escapeHtml(statusLabel)}</strong>${changedStr ? ` · ${escapeHtml(changedStr)}` : ''}${refPart}</span>
                    ${r.status_reason ? `<span>${escapeHtml(t.lifecycle_reason_prefix || (isRu ? 'Причина:' : 'Reason:'))} ${escapeHtml(r.status_reason)}</span>` : ''}
                </div>`;
        }

        // Line items
        const items = Array.isArray(r.receipt_items) ? [...r.receipt_items].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)) : [];
        const itemsHtml = items.length ? `
            <div>
                <div class="biz-inspector-section-title">${escapeHtml(t.ledger_items_title || (isRu ? 'Позиции' : 'Items'))} (${items.length})</div>
                <div class="biz-inspector-items">
                    ${items.map((it) => {
                        const qty = parseInt(it.qty, 10) || 1;
                        const refQty = parseInt(it.refunded_qty, 10) || 0;
                        const fullRef = refQty >= qty && qty > 0;
                        const lineGross = parseFloat(it.gross_total);
                        const wDays = Math.trunc(Number(it.warranty_days) || 0);
                        const wMonths = Math.trunc(Number(it.warranty_months) || 0);
                        const wText = wDays > 0
                            ? `${wDays} ${isRu ? 'дн.' : 'd'} ${isRu ? 'гарантия' : 'warranty'}`
                            : wMonths > 0
                                ? `${wMonths} ${isRu ? 'мес.' : 'mo'} ${isRu ? 'гарантия' : 'warranty'}`
                                : (isRu ? 'Без гарантии' : 'No warranty');
                        const sn = it.serial_number && String(it.serial_number).trim();
                        const snChip = sn
                            ? `<button type="button" class="biz-inspector-serial-chip" data-copy-serial="${escapeHtml(sn)}" title="${escapeHtml(isRu ? 'Копировать S/N' : 'Copy S/N')}">S/N: ${escapeHtml(sn)}</button>`
                            : '';
                        const svcTag = it.item_kind === 'service'
                            ? `<span class="service-kind-badge">${escapeHtml(t.kind_service || (isRu ? 'Услуга' : 'Service'))}</span>`
                            : '';
                        return `
                            <div class="biz-inspector-item${fullRef ? ' is-refunded' : ''}">
                                <div style="min-width:0;flex:1;">
                                    <div class="biz-inspector-item-name">
                                        <span>${escapeHtml(it.item_name || '')} × ${qty}</span>
                                        ${svcTag}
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
            const evTime = r.status_changed_at
                ? new Date(r.status_changed_at).toLocaleString(locale, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
                : '';
            const evExtra = refundedVal > 0 ? ` (−${fmtCur(refundedVal)})` : '';
            events.push({
                dot: lc === 'voided' || lc === 'refunded' ? 'is-error' : 'is-warning',
                title: `${statusLabel}${evExtra}`,
                meta: [evTime, r.status_reason].filter(Boolean).join(' · ') || '—',
            });
        }
        if (isClaimed) {
            const claimedStr = r.claimed_at
                ? new Date(r.claimed_at).toLocaleString(locale, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
                : purchaseStr;
            events.push({
                dot: 'is-success',
                title: isRu ? 'Привязан к Valuon Wallet покупателя' : 'Linked to buyer Valuon Wallet',
                meta: [claimedStr, r.customer_email || r.customer_phone].filter(Boolean).join(' · '),
            });
        } else if (!closed) {
            events.push({
                dot: 'is-warning',
                title: isRu ? 'Ожидает привязки покупателем' : 'Awaiting buyer QR / email claim',
                meta: r.customer_email || r.customer_phone || (isRu ? 'По QR-коду' : 'Via QR code'),
            });
        }
        if (r.fiscal_hash) {
            events.push({
                dot: 'is-success',
                title: isRu ? 'Подписан криптографически (Ed25519)' : 'Signed with Ed25519 registry key',
                meta: `${purchaseStr} · ${String(r.fiscal_hash).slice(0, 14)}…`,
            });
        }
        events.push({
            dot: '',
            title: isRu ? 'Чек выписан' : 'Receipt issued',
            meta: [purchaseStr, r.pos_serial ? `POS ${r.pos_serial}` : ''].filter(Boolean).join(' · '),
        });

        const timelineHtml = `
            <div>
                <div class="biz-inspector-section-title">${escapeHtml(isRu ? 'История событий' : 'Event Timeline')}</div>
                <div class="biz-inspector-timeline">
                    ${events.map((ev) => `
                        <div class="biz-tl-node">
                            <span class="biz-tl-dot ${ev.dot}"></span>
                            <div class="biz-tl-title">${escapeHtml(ev.title)}</div>
                            <div class="biz-tl-meta">${escapeHtml(ev.meta)}</div>
                        </div>
                    `).join('')}
                </div>
            </div>`;

        if (inspectorEls.body) {
            inspectorEls.body.innerHTML = `
                <div class="biz-inspector-hero">
                    <div class="biz-inspector-amount-row">
                        <div style="display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;">${amountDisplay}</div>
                        ${taxParts.length ? `<span class="biz-inspector-tax-note">${escapeHtml(taxParts.join(' · '))}</span>` : ''}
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
                        <div class="biz-inspector-meta-item">
                            <div class="biz-inspector-meta-label">${escapeHtml(isRu ? 'Подпись' : 'Signature')}</div>
                            <div class="biz-inspector-meta-val is-mono${r.fiscal_hash ? ' is-verified' : ''}">${escapeHtml(sigLabel)}</div>
                        </div>
                    </div>
                </div>
                ${lifecycleHtml}
                ${itemsHtml}
                ${timelineHtml}
            `;
        }

        // Footer actions
        if (inspectorEls.foot) {
            const refundBtn = !closed ? `
                <button type="button" class="btn btn-outline" id="inspector-refund-btn">
                    <i class="fa-solid fa-rotate-left" aria-hidden="true"></i>
                    <span>${escapeHtml(t.lifecycle_manage_btn || (isRu ? 'Возврат' : 'Refund'))}</span>
                </button>` : '';
            const shareBtn = r.fiscal_hash ? `
                <button type="button" class="btn btn-outline biz-ins-btn-icon" id="inspector-share-btn" title="${escapeHtml(isWalkInPending ? (t.walkin_show_qr_title || 'QR') : (t.share_receipt_title || 'Share'))}" aria-label="Share">
                    <i class="fa-solid ${isWalkInPending ? 'fa-qrcode' : 'fa-share-nodes'}" aria-hidden="true"></i>
                </button>` : '';
            const dlBtn = `
                <button type="button" class="btn btn-primary" id="inspector-download-btn">
                    <i class="fa-solid fa-download" aria-hidden="true"></i>
                    <span>${escapeHtml(t.download_btn || (isRu ? 'Скачать PDF' : 'Download PDF'))}</span>
                </button>`;

            inspectorEls.foot.innerHTML = `${refundBtn}${shareBtn}${dlBtn}`;

            inspectorEls.foot.querySelector('#inspector-refund-btn')?.addEventListener('click', () => {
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
        inspectorEls.drawer?.classList.remove('is-open');
        inspectorEls.drawer?.setAttribute('aria-hidden', 'true');
        inspectorEls.backdrop?.classList.remove('is-open');
        inspectorEls.backdrop?.setAttribute('aria-hidden', 'true');
        syncBodyModalLock();
        syncInspectorRowHighlight();
    }

    function syncInspectorAfterRender() {
        if (activeInspectorReceiptId === null) return;
        const fresh = currentReceiptsList.find((r) => String(r.id) === String(activeInspectorReceiptId));
        if (fresh) {
            renderReceiptInspectorContent(fresh);
        } else {
            syncInspectorRowHighlight();
            syncInspectorNavButtons();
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
            snBtn.textContent = '✓ Copied';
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
                    const errLang = (window.getValuonLang ? window.getValuonLang() : 'en');
                    window.showToast(errLang !== 'ru' ? 'Receipt data not found' : 'Не удалось найти данные чека', 'error');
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
            if (hasLifecycleCol) {
                clauses.push(`status_reason.ilike.${quotedPattern}`);
            }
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
        offset = 0,
        limit = RECEIPTS_PAGE_SIZE,
        filter = receiptFilter,
        search = receiptSearchQuery,
        dateFrom = receiptDateFrom,
        dateTo = receiptDateTo,
        paymentMethod = receiptPaymentFilter,
        posTerminalId = receiptPosFilter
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
                p_limit: limit,
                p_offset: offset,
            });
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
                    .order('sort_order', { referencedTable: 'receipt_items', ascending: true });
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
                return { rows: orderedRows, total };
            }
            if (rpcRes.error && rpcRes.error.code !== '42883' && rpcRes.error.code !== 'PGRST202') {
                logError('biz:searchShopReceiptIdsRpc', rpcRes.error);
            }
        } catch (rpcErr) {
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
                    .limit(1000);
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
            return q;
        };

        let res = await runQuery(RECEIPTS_SELECT_FULL, true, true);
        if (res.error && res.error.code === '42703') {
            res = await runQuery(RECEIPTS_SELECT_NOPHONE, false, true);
        }
        if (res.error && res.error.code === '42703') {
            res = await runQuery(RECEIPTS_SELECT_LEGACY, false, false);
        }
        if (res.error) throw res.error;
        return {
            rows: res.data || [],
            total: typeof res.count === 'number' ? res.count : (res.data || []).length,
        };
    }

    function updateLoadMoreUI() {
        const wrap = document.getElementById('receipts-load-more-wrap');
        const meta = document.getElementById('receipts-load-more-meta');
        const btn = document.getElementById('receipts-load-more-btn');
        if (!wrap) return;

        const shown = currentReceiptsList.length;
        const total = Math.max(shown, receiptsTotalMatched);
        const hasMore = shown > 0 && shown < total;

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
            btn.disabled = isLoadingMoreReceipts;
            const span = btn.querySelector('span');
            if (span) {
                span.textContent = isLoadingMoreReceipts
                    ? (lang !== 'ru' ? 'Loading…' : 'Загрузка…')
                    : (t.load_more_receipts || (lang !== 'ru' ? 'Load more' : 'Загрузить ещё'));
            }
        }
        wrap.classList.remove('is-hidden');
    }

    function getReceiptsCacheKey(shopId) {
        return [
            shopId || '',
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
        return `${total}|${(rows || []).map(r => `${r.id}:${r.status || ''}:${r.refunded_amount || 0}:${r.claimed_at || ''}`).join(',')}`;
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

    function applyReceiptsListToDOM(rows, total, { append = false, animateRows = true } = {}) {
        receiptsTotalMatched = total;
        if (append) {
            const existingIds = new Set(currentReceiptsList.map(r => String(r.id)));
            const fresh = rows.filter(r => !existingIds.has(String(r.id)));
            currentReceiptsList = currentReceiptsList.concat(fresh);
        } else {
            currentReceiptsList = rows;
        }

        const emptyMsg = document.getElementById('no-receipts-msg');
        if (receiptsAllCount === 0 && currentReceiptsList.length === 0 && !hasAnyReceiptFilter()) {
            list.grid.innerHTML = '';
            list.grid.style.display = 'none';
            if (emptyMsg) emptyMsg.style.display = 'block';
            updateLoadMoreUI();
            updateExportMenuState();
            return;
        }
        if (emptyMsg) emptyMsg.style.display = 'none';

        // Rows already use the active locale. A page-wide translation emits
        // business-lang-changed and rebuilds the charts on every search.
        renderReceiptCards(list, currentReceiptsList, { animateRows: !append && animateRows });
        updateLoadMoreUI();
        updateExportMenuState();
    }

    async function loadReceiptsPage({ append = false, animateRows = true, showSkeleton = false } = {}) {
        if (!currentClient || !currentShop?.id) return;
        const seq = ++receiptsQuerySeq;
        const offset = append ? currentReceiptsList.length : 0;
        let cachedSig = null;
        let skelTimer = null;

        if (append) {
            isLoadingMoreReceipts = true;
            updateLoadMoreUI();
        } else {
            const cached = getCachedReceiptsPage(currentShop.id);
            if (cached) {
                cachedSig = buildReceiptsSignature(cached.rows, cached.total);
                applyReceiptsListToDOM(cached.rows, cached.total, { append: false, animateRows });
            } else if (showSkeleton && list.grid) {
                skelTimer = setTimeout(() => {
                    if (seq !== receiptsQuerySeq || !list.grid) return;
                    list.grid.classList.remove('filter-fade-out');
                    list.grid.style.display = '';
                    const filteredEmptyMsg = document.getElementById('no-filtered-receipts-msg');
                    if (filteredEmptyMsg) filteredEmptyMsg.style.display = 'none';
                    list.grid.innerHTML = renderReceiptSkeletonCards(5);
                }, 110);
            }
        }

        try {
            const { rows, total } = await fetchReceiptsPage(currentClient, currentShop.id, {
                offset,
                limit: RECEIPTS_PAGE_SIZE,
                filter: receiptFilter,
                search: receiptSearchQuery,
            });
            if (skelTimer) clearTimeout(skelTimer);
            if (seq !== receiptsQuerySeq) return;

            if (!append) {
                setCachedReceiptsPage(currentShop.id, rows, total);
                const nextSig = buildReceiptsSignature(rows, total);
                if (cachedSig !== null && cachedSig === nextSig) {
                    return;
                }
            }

            applyReceiptsListToDOM(rows, total, { append, animateRows: cachedSig === null && animateRows });
        } catch (err) {
            if (skelTimer) clearTimeout(skelTimer);
            if (seq !== receiptsQuerySeq) return;
            logError('biz:loadReceiptsPage', err);
            if (cachedSig === null) {
                const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
                window.showToast(window.t('toast_failed_to_load_receipts'), 'error');
            }
        } finally {
            if (skelTimer) clearTimeout(skelTimer);
            if (append) {
                isLoadingMoreReceipts = false;
                updateLoadMoreUI();
            }
        }
    }

    async function fetchAllReceiptsForExport() {
        if (!currentClient || !currentShop?.id) return [];
        if (currentReceiptsList.length >= receiptsTotalMatched) {
            return currentReceiptsList.slice();
        }
        const BATCH = 1000;
        const MAX_ROWS = 50000;
        const all = [];
        let offset = 0;
        while (offset < MAX_ROWS) {
            const { rows } = await fetchReceiptsPage(currentClient, currentShop.id, {
                offset,
                limit: BATCH,
                filter: receiptFilter,
                search: receiptSearchQuery,
            });
            if (!rows.length) break;
            all.push(...rows);
            if (rows.length < BATCH) break;
            offset += BATCH;
        }
        return all;
    }

    document.getElementById('receipts-load-more-btn')?.addEventListener('click', () => {
        if (!isLoadingMoreReceipts) loadReceiptsPage({ append: true, animateRows: false });
    });

    async function refreshDashboard(client, shopId, statsEl, listEl) {
        if (!shopId) return;

        listEl.grid.style.display = '';
        listEl.grid.innerHTML = renderReceiptSkeletonCards(3);

        const emptyMsg = document.getElementById('no-receipts-msg');
        if (emptyMsg) emptyMsg.style.display = 'none';
        const filteredEmptyMsg = document.getElementById('no-filtered-receipts-msg');
        if (filteredEmptyMsg) filteredEmptyMsg.style.display = 'none';
        document.getElementById('receipts-load-more-wrap')?.classList.add('is-hidden');

        serverAnalyticsByPeriod = {};
        historicalAnalytics.clear();
        receiptsPageCache.clear();
        const seq = ++receiptsQuerySeq;

        try {
            const [analytics, pageResult] = await Promise.all([
                fetchShopAnalytics(client, shopId, chartPeriod, chartPeriodOffset),
                fetchReceiptsPage(client, shopId, {
                    offset: 0,
                    limit: RECEIPTS_PAGE_SIZE,
                    filter: receiptFilter,
                    search: receiptSearchQuery,
                }),
            ]);
            if (seq !== receiptsQuerySeq) return;

            const receipts = pageResult.rows || [];
            receiptsTotalMatched = pageResult.total;
            currentReceiptsList = receipts;
            setCachedReceiptsPage(shopId, receipts, pageResult.total);
            if (!hasAnyReceiptFilter()) {
                recentUnfilteredReceipts = receipts.slice();
            }

            const statsLang = (window.getValuonLang ? window.getValuonLang() : 'en');
            const statsCurrency = currentShop?.currency || 'EUR';

            if (analytics) {
                const totalCount = Number(analytics.total_count) || 0;
                const pendingCount = Number(analytics.pending_count) || 0;
                const totalRevenue = Number(analytics.total_revenue) || 0;
                const avgReceipt = Number(analytics.avg_receipt) || 0;
                receiptsAllCount = totalCount;

                if (statsEl.total) window.animateCount(statsEl.total, totalCount);
                if (statsEl.pending) window.animateCount(statsEl.pending, pendingCount);
                if (statsEl.revenue) {
                    window.animateAmount(statsEl.revenue, totalRevenue, null, statsCurrency);
                }
                if (statsEl.avgReceipt) {
                    window.animateAmount(statsEl.avgReceipt, avgReceipt, null, statsCurrency);
                }

                const setCnt = (id, n) => { const el = document.getElementById(id); if (el) el.textContent = String(n); };
                setCnt('filter-count-all', totalCount);
                setCnt('filter-count-active', Number(analytics.active_filter_count) || 0);
                setCnt('filter-count-closed', Number(analytics.closed_filter_count) || 0);
                receiptFilterIndicator.update(true);
            } else {
                const activeReceipts = receipts.filter(r => !isReceiptClosed(r));
                const pendingCount = activeReceipts.filter(r => r.status === 'pending').length;
                receiptsAllCount = pageResult.total;
                const netRevenues = activeReceipts.map(r => getNetReceiptRevenue(r)).filter(v => Number.isFinite(v));
                const totalRevenue = Math.round(netRevenues.reduce((s, v) => s + v, 0) * 100) / 100;
                const avgReceipt = netRevenues.length > 0 ? totalRevenue / netRevenues.length : 0;

                if (statsEl.total) window.animateCount(statsEl.total, receiptsAllCount);
                if (statsEl.pending) window.animateCount(statsEl.pending, pendingCount);
                if (statsEl.revenue) {
                    window.animateAmount(statsEl.revenue, totalRevenue, null, statsCurrency);
                }
                if (statsEl.avgReceipt) {
                    window.animateAmount(statsEl.avgReceipt, avgReceipt, null, statsCurrency);
                }
                updateReceiptFilterCounts(receipts);
            }

            if (receiptsAllCount === 0 && receipts.length === 0) {
                listEl.grid.innerHTML = '';
                listEl.grid.style.display = 'none';
                if (emptyMsg) emptyMsg.style.display = 'block';
                updateLoadMoreUI();
                updateExportMenuState();
                updateChart();
                renderShopOnboarding();
                return;
            }

            if (emptyMsg) emptyMsg.style.display = 'none';

            renderReceiptCards(listEl, receipts);
            window.applyBusinessTranslations?.();
            receiptFilterIndicator.update(true);
            updateLoadMoreUI();
            updateExportMenuState();
            updateChart();
            renderShopOnboarding();
        } catch (e) {
            logError('biz:refreshDashboard', e);
            const refreshLang = (window.getValuonLang ? window.getValuonLang() : 'en');
            window.showToast(refreshLang !== 'ru' ? 'Failed to update data. Try again later.' : 'Не удалось обновить данные. Попробуйте позже.', 'error');
            if (statsEl.total) statsEl.total.textContent = '—';
            if (statsEl.pending) statsEl.pending.textContent = '—';
            if (statsEl.revenue) statsEl.revenue.textContent = '—';
            if (statsEl.avgReceipt) statsEl.avgReceipt.textContent = '—';
            listEl.grid.innerHTML = `<p style="text-align:center;color:var(--text-muted);padding:2rem;">${refreshLang !== 'ru' ? 'Data load error' : 'Ошибка загрузки данных'}</p>`;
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

    const openFirstReceiptModal = () => {
        const openBtn = document.getElementById('open-create-receipt-btn');
        if (openBtn) openBtn.click();
    };
    const firstReceiptBtn = document.getElementById('create-first-receipt-btn');
    if (firstReceiptBtn) firstReceiptBtn.addEventListener('click', openFirstReceiptModal);
    const ghostReceiptCard = document.getElementById('ghost-create-receipt-card');
    if (ghostReceiptCard) ghostReceiptCard.addEventListener('click', openFirstReceiptModal);

    function getMonday(date) {
        const d = new Date(date);
        const day = d.getDay();
        const diff = d.getDate() - day + (day === 0 ? -6 : 1);
        d.setDate(diff);
        d.setHours(0, 0, 0, 0);
        return d;
    }

    function getCalendarPeriod(period, now) {
        const d = new Date(now);
        if (period === 'week') {
            const mon = getMonday(d);
            const sun = new Date(mon);
            sun.setDate(sun.getDate() + 6);
            const prevMon = new Date(mon);
            prevMon.setDate(prevMon.getDate() - 7);
            const prevSun = new Date(prevMon);
            prevSun.setDate(prevSun.getDate() + 6);
            return { currentStart: mon, currentEnd: sun, previousStart: prevMon, previousEnd: prevSun };
        }
        if (period === 'month') {
            const year = d.getFullYear();
            const month = d.getMonth();
            const curStart = new Date(year, month, 1);
            const curEnd = new Date(year, month + 1, 0);
            const prevMonth = month === 0 ? 11 : month - 1;
            const prevYear = month === 0 ? year - 1 : year;
            const prevStart = new Date(prevYear, prevMonth, 1);
            const prevEnd = new Date(prevYear, prevMonth + 1, 0);
            return { currentStart: curStart, currentEnd: curEnd, previousStart: prevStart, previousEnd: prevEnd };
        }
        const year = d.getFullYear();
        return {
            currentStart: new Date(year, 0, 1),
            currentEnd: new Date(year, 11, 31),
            previousStart: new Date(year - 1, 0, 1),
            previousEnd: new Date(year - 1, 11, 31),
        };
    }

    function buildDayMap(startDate, endDate, lang) {
        const groups = {};
        const daysMap = {};
        const cur = new Date(startDate);
        while (cur <= endDate) {
            const y = cur.getFullYear();
            const m = String(cur.getMonth() + 1).padStart(2, '0');
            const dd = String(cur.getDate()).padStart(2, '0');
            const key = `${y}-${m}-${dd}`;
            const label = cur.toLocaleDateString((window.getValuonLocale ? window.getValuonLocale(lang) : (lang === 'ru' ? 'ru-RU' : 'en-US')), {
                day: 'numeric', month: 'short'
            });
            groups[key] = { label, count: 0, total: 0 };
            daysMap[key] = true;
            cur.setDate(cur.getDate() + 1);
        }
        return { groups, daysMap };
    }

    function toLocalDateParts(rawDate) {
        if (!rawDate) return null;
        const str = String(rawDate).trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
            const [y, m, d] = str.split('-').map(Number);
            return { y, m, d };
        }
        const dt = new Date(str);
        if (Number.isNaN(dt.getTime())) return null;
        return { y: dt.getFullYear(), m: dt.getMonth() + 1, d: dt.getDate() };
    }

    function toLocalBucketKey(rawDate, mode) {
        const p = toLocalDateParts(rawDate);
        if (!p) return null;
        const mm = String(p.m).padStart(2, '0');
        if (mode === 'month') return `${p.y}-${mm}`;
        const dd = String(p.d).padStart(2, '0');
        return `${p.y}-${mm}-${dd}`;
    }

    function buildMonthMap(year, lang) {
        const groups = {};
        const keysMap = {};
        const locale = (window.getValuonLocale ? window.getValuonLocale(lang) : (lang === 'ru' ? 'ru-RU' : 'en-US'));
        for (let m = 0; m < 12; m++) {
            const d = new Date(year, m, 1);
            const key = `${year}-${String(m + 1).padStart(2, '0')}`;
            const label = d.toLocaleDateString(locale, { month: 'short' });
            groups[key] = { label, count: 0, total: 0 };
            keysMap[key] = true;
        }
        return { groups, daysMap: keysMap };
    }

    function fillReceiptCounts(receipts, groups, daysMap, mode = 'day') {
        receipts.forEach(r => {
            if (!r.purchase_date || isReceiptClosed(r)) return;
            const key = toLocalBucketKey(r.purchase_date, mode);
            if (key && daysMap[key]) {
                groups[key].count++;
            }
        });
    }

    function fillRevenueTotals(receipts, groups, daysMap, mode = 'day') {
        receipts.forEach(r => {
            if (!r.purchase_date || isReceiptClosed(r)) return;
            const key = toLocalBucketKey(r.purchase_date, mode);
            if (key && daysMap[key]) {
                const net = getNetReceiptRevenue(r);
                if (Number.isFinite(net)) {
                    groups[key].total += net;
                }
            }
        });
    }

    function extractSeries(groups, field) {
        const labels = [];
        const data = [];
        const sortedKeys = Object.keys(groups).sort();
        sortedKeys.forEach(k => {
            labels.push(groups[k].label);
            const g = groups[k];
            data.push(field === 'revenue' ? parseFloat(g.total.toFixed(2)) : g.count);
        });
        return { labels, data };
    }

    function formatCompactCurrency(value) {
        const amount = Number.isFinite(value) ? value : 0;
        const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
        const code = currentShop?.currency || 'EUR';
        try {
            return new Intl.NumberFormat((window.getValuonLocale ? window.getValuonLocale(lang) : (lang === 'ru' ? 'ru-RU' : 'en-US')), {
                style: 'currency', currency: code, notation: 'compact', maximumFractionDigits: 1
            }).format(amount);
        } catch (e) {
            return window.formatCurrency(amount, code, lang);
        }
    }

    function computeChange(currentData, previousData) {
        const curSum = currentData.reduce((s, v) => s + (v || 0), 0);
        const prevSum = previousData.reduce((s, v) => s + (v || 0), 0);
        const abs = curSum - prevSum;
        const pct = prevSum > 0 ? ((curSum - prevSum) / prevSum) * 100 : (curSum > 0 ? 100 : 0);
        return { absolute: parseFloat(abs.toFixed(2)), percent: parseFloat(pct.toFixed(1)) };
    }

    function updateChangeBadge(badgeId, change) {
        const badge = document.getElementById(badgeId);
        if (!badge) return;
        const abs = change.absolute;
        const pct = change.percent;
        if (abs === 0 && pct === 0) {
            badge.textContent = '—';
            badge.className = 'chart-change-badge';
            return;
        }
        const arrow = abs >= 0 ? '▲' : '▼';
        const cls = abs >= 0 ? 'up' : 'down';
        badge.textContent = `${arrow} ${pct >= 0 ? '+' : ''}${pct}%`;
        badge.className = `chart-change-badge ${cls}`;
    }

    function updatePeriodLabel(elementId, period) {
        const el = document.getElementById(elementId);
        if (!el) return;
        const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
        const refDate = getAnalyticsRefDate(period, chartPeriodOffset);
        const cal = getCalendarPeriod(period, refDate);
        const fmt = { day: 'numeric', month: 'short' };
        const loc = (window.getValuonLocale ? window.getValuonLocale(lang) : (lang === 'ru' ? 'ru-RU' : 'en-US'));
        const start = cal.currentStart.toLocaleDateString(loc, fmt);
        const end = cal.currentEnd.toLocaleDateString(loc, fmt);
        const year = cal.currentEnd.getFullYear();
        el.textContent = `${start} — ${end} ${year}`;

        const nextBtn = document.getElementById('analytics-next-btn');
        const todayBtn = document.getElementById('analytics-today-btn');
        if (nextBtn) nextBtn.disabled = chartPeriodOffset >= 0;
        if (todayBtn) {
            todayBtn.classList.toggle('is-hidden', chartPeriodOffset >= 0);
            todayBtn.textContent = lang === 'ru' ? 'Сегодня' : 'Today';
        }
    }

    function getChartColors(isDark) {
        return {
            gridColor: isDark ? 'rgba(255,255,255,0.055)' : 'rgba(15,23,42,0.055)',
            textColor: isDark ? '#7b8494' : '#64748b',
            tooltipBg: isDark ? '#0f1117' : '#ffffff',
            tooltipTitle: isDark ? '#f3f4f6' : '#0f172a',
            tooltipBody: isDark ? '#cbd5e1' : '#475569',
            tooltipBorder: isDark ? 'rgba(255,255,255,0.14)' : 'rgba(15,23,42,0.12)',
        };
    }

    function getPeriodCompareLabel(period, lang) {
        const isRu = lang === 'ru';
        if (period === 'week') return isRu ? 'к прошл. неделе' : 'vs prev. week';
        if (period === 'year') return isRu ? 'к прошл. году' : 'vs prev. year';
        return isRu ? 'к прошл. месяцу' : 'vs prev. month';
    }

    function createHeaderScrubPlugin(totalElId, subElId, defaultTotalText, defaultSubText, formatVal) {
        let lastIdx = -1;
        return {
            id: 'headerScrub_' + totalElId,
            afterDraw(chart) {
                const active = chart.tooltip?._active?.[0];
                const totalEl = document.getElementById(totalElId);
                const subEl = document.getElementById(subElId);
                if (!totalEl) return;
                if (active && typeof active.index === 'number') {
                    if (active.index === lastIdx) return;
                    lastIdx = active.index;
                    const rawVal = chart.data?.datasets?.[0]?.data?.[active.index];
                    const lbl = chart.data?.labels?.[active.index] || '';
                    totalEl.textContent = formatVal(Number(rawVal) || 0);
                    totalEl.classList.add('is-scrubbing');
                    if (subEl) {
                        subEl.textContent = String(lbl);
                        subEl.classList.add('is-scrubbing');
                    }
                } else if (lastIdx !== -1) {
                    lastIdx = -1;
                    totalEl.textContent = defaultTotalText;
                    totalEl.classList.remove('is-scrubbing');
                    if (subEl) {
                        subEl.textContent = defaultSubText;
                        subEl.classList.remove('is-scrubbing');
                    }
                }
            },
        };
    }

    function updateChartHeaderSummary(period, kind, totalVal, lang) {
        const totalEl = document.getElementById(kind === 'revenue' ? 'chart-total-revenue' : 'chart-total-receipts');
        const subEl = document.getElementById(kind === 'revenue' ? 'change-revenue-sub' : 'change-receipts-sub');
        if (totalEl) {
            totalEl.textContent = kind === 'revenue'
                ? window.formatCurrency(Number(totalVal) || 0, currentShop?.currency || 'EUR', lang)
                : String(Math.round(Number(totalVal) || 0));
        }
        if (subEl) {
            subEl.textContent = getPeriodCompareLabel(period, lang);
        }
    }

    function getChartContext(canvasId, wrapperSelector) {
        let wrapper = document.querySelector(wrapperSelector);
        if (!wrapper) return null;
        let canvas = document.getElementById(canvasId);
        if (!canvas || !wrapper.contains(canvas)) {
            wrapper.innerHTML = `<canvas id="${canvasId}"></canvas>`;
        }
        canvas = document.getElementById(canvasId);
        wrapper = canvas.parentElement;
        return { canvas, wrapper, ctx: canvas.getContext('2d') };
    }

    function showChartEmpty(canvasId, wrapperSelector, chartInstanceRef, emptyText, period) {
        const ref = chartInstanceRef();
        if (ref) { ref.destroy(); }
        const wrapper = document.querySelector(wrapperSelector);
        if (!wrapper) return;
        const lang = (window.getValuonLang ? window.getValuonLang() : (window.businessCurrentLang || 'en'));
        const isRu = lang === 'ru';
        const nextPeriod = period === 'week' ? 'month' : (period === 'month' ? 'year' : null);
        const switchLabel = nextPeriod === 'month'
            ? (isRu ? 'Показать за месяц →' : 'View this month →')
            : nextPeriod === 'year'
                ? (isRu ? 'Показать за год →' : 'View this year →')
                : '';
        const switchBtnHtml = nextPeriod
            ? `<button type="button" class="chart-empty-switch-btn" data-switch-period="${nextPeriod}">${escapeHtml(switchLabel)}</button>`
            : '';
        const emptyHtml = `<div class="chart-empty"><span class="chart-empty-text">${escapeHtml(emptyText)}</span>${switchBtnHtml}</div>`;

        const canvas = document.getElementById(canvasId);
        let targetEl = wrapper;
        if (canvas && wrapper.contains(canvas) && canvas.parentElement?.classList.contains('chart-wrapper')) {
            targetEl = canvas.parentElement;
        }
        targetEl.innerHTML = emptyHtml;
        targetEl.querySelector('[data-switch-period]')?.addEventListener('click', (e) => {
            const targetPeriod = e.currentTarget.dataset.switchPeriod;
            document.querySelector(`.chart-period-btn[data-period="${targetPeriod}"]`)?.click();
        });
    }

    function aggregateDualPeriod(field, receipts, period) {
        const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
        const now = getAnalyticsRefDate(period, chartPeriodOffset);
        const cal = getCalendarPeriod(period, now);
        const isYear = period === 'year';

        const serverAnalytics = activeAnalytics(period);
        if (serverAnalytics && typeof serverAnalytics === 'object') {
            const cur = isYear
                ? buildMonthMap(now.getFullYear(), lang)
                : buildDayMap(cal.currentStart, cal.currentEnd, lang);

            const buckets = serverAnalytics.buckets || {};
            Object.keys(buckets).forEach(key => {
                if (cur.groups[key]) {
                    const b = buckets[key] || {};
                    cur.groups[key].count = Number(b.count) || 0;
                    cur.groups[key].total = Number(b.total) || 0;
                }
            });

            const curSeries = extractSeries(cur.groups, field);
            const curSum = curSeries.data.reduce((s, v) => s + (v || 0), 0);
            const prevSum = field === 'revenue'
                ? (Number(serverAnalytics.prev_total) || 0)
                : (Number(serverAnalytics.prev_count) || 0);
            const abs = curSum - prevSum;
            const pct = prevSum > 0 ? ((curSum - prevSum) / prevSum) * 100 : (curSum > 0 ? 100 : 0);
            const change = {
                absolute: parseFloat(abs.toFixed(2)),
                percent: parseFloat(pct.toFixed(1)),
            };
            let prevSeriesData = null;
            const prevMap = isYear
                ? buildMonthMap(now.getFullYear() - 1, lang)
                : buildDayMap(cal.previousStart, cal.previousEnd, lang);
            for (const [key, bucket] of Object.entries(serverAnalytics.prev_buckets)) {
                if (prevMap.groups[key]) Object.assign(prevMap.groups[key], bucket);
            }
            const previous = extractSeries(prevMap.groups, field).data;
            if (previous.some(value => value > 0)) prevSeriesData = previous;
            return { labels: curSeries.labels, data: curSeries.data, prevData: prevSeriesData, change };
        }

        if (!receipts || receipts.length === 0) {
            return { labels: [], data: [], change: { absolute: 0, percent: 0 } };
        }

        const cur = isYear
            ? buildMonthMap(now.getFullYear(), lang)
            : buildDayMap(cal.currentStart, cal.currentEnd, lang);
        const prev = isYear
            ? buildMonthMap(now.getFullYear() - 1, lang)
            : buildDayMap(cal.previousStart, cal.previousEnd, lang);

        const bucketMode = isYear ? 'month' : 'day';
        const fillFn = field === 'revenue' ? fillRevenueTotals : fillReceiptCounts;
        fillFn(receipts, cur.groups, cur.daysMap, bucketMode);
        fillFn(receipts, prev.groups, prev.daysMap, bucketMode);

        const curSeries = extractSeries(cur.groups, field);
        const prevSeries = extractSeries(prev.groups, field);

        let limit;
        if (chartPeriodOffset < 0) {
            limit = curSeries.data.length;
        } else if (isYear) {
            limit = Math.min(now.getMonth() + 1, curSeries.data.length);
        } else {
            const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
            const startUtc = Date.UTC(cal.currentStart.getFullYear(), cal.currentStart.getMonth(), cal.currentStart.getDate());
            const daysElapsed = Math.max(0, Math.round((todayUtc - startUtc) / 86400000) + 1);
            limit = Math.min(daysElapsed, curSeries.data.length);
        }
        const curData = limit > 0 ? curSeries.data.slice(0, limit) : [];
        const prevData = limit > 0 ? prevSeries.data.slice(0, limit) : [];
        const change = computeChange(curData, prevData);

        return { labels: curSeries.labels, data: curSeries.data, prevData: prevSeries.data, change };
    }

    function buildReceiptChartDef(aggregated, t, lang, colors, period) {
        const opts = buildCommonChartOptions(period, colors, t, lang);
        const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        opts.animation = reducedMotion
            ? false
            : {
                duration: 540,
                easing: 'easeOutQuart',
                delay: (ctx) => (ctx.type === 'data' && ctx.mode === 'default' ? Math.min(ctx.dataIndex * 28, 280) : 0),
            };
        opts.plugins.tooltip.callbacks = {
            label: function (context) {
                const val = context.parsed.y;
                const label = t.chart_label_receipts || (lang !== 'ru' ? 'Sales' : 'Продажи');
                return label + ': ' + (Number.isFinite(val) ? val : '0');
            }
        };
        const periodSum = aggregated.data.reduce((s, v) => s + (Number(v) || 0), 0);
        const defaultTotalText = String(Math.round(periodSum));
        const defaultSubText = getPeriodCompareLabel(period, lang);
        const scrubPlugin = createHeaderScrubPlugin(
            'chart-total-receipts',
            'change-receipts-sub',
            defaultTotalText,
            defaultSubText,
            (v) => String(Math.round(v))
        );
        return {
            type: 'bar',
            data: {
                labels: aggregated.labels,
                datasets: [{
                    label: t.chart_label_receipts || (lang !== 'ru' ? 'Sales count' : 'Количество продаж'),
                    data: aggregated.data,
                    backgroundColor: function (context) {
                        const chart = context.chart;
                        const { ctx, chartArea } = chart;
                        if (!chartArea) return 'rgba(59, 130, 246, 0.72)';
                        const grad = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
                        grad.addColorStop(0, 'rgba(96, 165, 250, 0.88)');
                        grad.addColorStop(1, 'rgba(59, 130, 246, 0.42)');
                        return grad;
                    },
                    hoverBackgroundColor: 'rgba(59, 130, 246, 0.96)',
                    borderWidth: 0,
                    borderSkipped: false,
                    borderRadius: 6,
                    maxBarThickness: 18,
                    barPercentage: 0.55,
                    categoryPercentage: 0.72,
                }]
            },
            options: opts,
            plugins: [crosshairPlugin, scrubPlugin]
        };
    }

    function buildRevenueChartDef(aggregated, t, lang, colors, period, isDark) {
        const opts = buildCommonChartOptions(period, colors, t, lang);
        opts.scales.y.ticks.callback = function (v) { return formatCompactCurrency(v); };
        opts.plugins.tooltip.callbacks = {
            label: function (context) {
                const val = context.parsed.y;
                const formatted = window.formatCurrency(Number.isFinite(val) ? val : 0, currentShop?.currency || 'EUR', lang);
                return `${context.dataset.label}: ${formatted}`;
            }
        };

        const datasets = [{
            label: t.revenue_chart_label || (lang !== 'ru' ? 'Revenue' : 'Выручка'),
            data: aggregated.data,
            borderColor: '#10b981',
            backgroundColor: function (context) {
                const chart = context.chart;
                const { ctx, chartArea } = chart;
                if (!chartArea) return 'rgba(16, 185, 129, 0.15)';
                const gradient = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
                gradient.addColorStop(0, 'rgba(16, 185, 129, 0.28)');
                gradient.addColorStop(1, 'rgba(16, 185, 129, 0.0)');
                return gradient;
            },
            borderWidth: 2.2,
            pointRadius: 0,
            pointHoverRadius: 5.5,
            pointHitRadius: 18,
            pointBackgroundColor: '#10b981',
            pointBorderColor: isDark ? '#111317' : '#ffffff',
            pointBorderWidth: 2.5,
            cubicInterpolationMode: 'monotone',
            tension: 0.32,
            fill: true,
        }];

        if (Array.isArray(aggregated.prevData) && aggregated.prevData.length === aggregated.data.length && aggregated.prevData.some(v => v > 0)) {
            datasets.push({
                label: lang === 'ru' ? 'Прошлый период' : 'Previous period',
                data: aggregated.prevData,
                borderColor: isDark ? 'rgba(148, 163, 184, 0.34)' : 'rgba(100, 116, 139, 0.32)',
                borderDash: [4, 4],
                borderWidth: 1.5,
                pointRadius: 0,
                pointHoverRadius: 3.5,
                pointHitRadius: 14,
                pointBackgroundColor: isDark ? '#94a3b8' : '#64748b',
                pointBorderWidth: 0,
                cubicInterpolationMode: 'monotone',
                tension: 0.32,
                fill: false,
            });
        }

        const currency = currentShop?.currency || 'EUR';
        const periodRevSum = aggregated.data.reduce((s, v) => s + (Number(v) || 0), 0);
        const defaultTotalText = window.formatCurrency(periodRevSum, currency, lang);
        const defaultSubText = getPeriodCompareLabel(period, lang);
        const scrubPlugin = createHeaderScrubPlugin(
            'chart-total-revenue',
            'change-revenue-sub',
            defaultTotalText,
            defaultSubText,
            (v) => window.formatCurrency(v, currency, lang)
        );

        return {
            type: 'line',
            data: { labels: aggregated.labels, datasets },
            options: opts,
            plugins: [{
                id: 'revenueFill',
                beforeDraw: function (chart) {
                    const ctx = chart.ctx;
                    const chartArea = chart.chartArea;
                    if (!chartArea) return;
                    const gradient = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
                    gradient.addColorStop(0, 'rgba(16, 185, 129, 0.32)');
                    gradient.addColorStop(1, 'rgba(16, 185, 129, 0.0)');
                    chart.data.datasets[0].backgroundColor = gradient;
                }
            }, crosshairPlugin, scrubPlugin]
        };
    }

    function buildCommonChartOptions(period, colors, t, lang) {
        return {
            responsive: true,
            maintainAspectRatio: false,
            animation: { duration: 600, easing: 'easeOutQuart' },
            interaction: { mode: 'index', axis: 'x', intersect: false },
            plugins: {
                legend: { display: false },
                tooltip: {
                    enabled: true,
                    backgroundColor: colors.tooltipBg,
                    titleColor: colors.tooltipTitle,
                    bodyColor: colors.tooltipBody,
                    borderColor: colors.tooltipBorder,
                    borderWidth: 1,
                    cornerRadius: 10,
                    padding: 11,
                    titleFont: { weight: '600', size: 12 },
                    bodyFont: { size: 12.5, weight: '600' },
                    displayColors: true,
                    boxPadding: 5,
                },
            },
            scales: {
                x: {
                    border: { display: false },
                    grid: { display: false },
                    ticks: {
                        color: colors.textColor,
                        font: { size: 11 },
                        maxRotation: 0,
                        autoSkip: true,
                        maxTicksLimit: period === 'year' ? 12 : (period === 'week' ? 7 : 8),
                    },
                },
                y: {
                    beginAtZero: true,
                    border: { display: false },
                    grid: { color: colors.gridColor },
                    ticks: {
                        color: colors.textColor,
                        font: { size: 11 },
                        maxTicksLimit: 5,
                        padding: 8,
                    },
                },
            },
        };
    }

    function renderReceiptChart(period) {
        if (!window.Chart) return;
        const isDark = document.documentElement.getAttribute('data-theme') === 'dark';

        const context = getChartContext('receipts-chart', '.chart-box:first-child .chart-wrapper');
        if (!context) return;

        const lang = (window.getValuonLang ? window.getValuonLang() : (window.businessCurrentLang || 'en'));
        const bt = window.businessTranslations || {};
        const t = bt[lang] || bt.en || {};
        const colors = getChartColors(isDark);

        const aggregated = aggregateDualPeriod('count', getActiveAnalyticsReceipts(period), period);
        const periodSum = aggregated.data.reduce((s, v) => s + (Number(v) || 0), 0);
        updateChartHeaderSummary(period, 'count', periodSum, lang);
        const hasData = aggregated.data.some(v => v > 0);

        if (!hasData) {
            showChartEmpty('receipts-chart', '.chart-box:first-child .chart-wrapper',
                () => receiptsChartInstance, t['chart_empty_' + period] || t.chart_empty || (lang === 'ru' ? 'За этот период продаж не было' : 'No sales in this period'), period);
            receiptsChartInstance = null;
            updateChangeBadge('change-receipts', aggregated.change);
            return;
        }

        if (receiptsChartInstance) { receiptsChartInstance.destroy(); receiptsChartInstance = null; }

        const chartDef = buildReceiptChartDef(aggregated, t, lang, colors, period);
        chartDef.options.scales.y.ticks.stepSize = 1;
        chartDef.options.scales.y.ticks.precision = 0;

        try {
            receiptsChartInstance = new Chart(context.ctx, chartDef);
        } catch (e) {
            logError('biz:receiptsChart', e);
        }
        updateChangeBadge('change-receipts', aggregated.change);
    }

    function renderRevenueChart(period) {
        if (!window.Chart) return;
        const isDark = document.documentElement.getAttribute('data-theme') === 'dark';

        const context = getChartContext('revenue-chart', '.chart-box:last-child .chart-wrapper');
        if (!context) return;

        const lang = (window.getValuonLang ? window.getValuonLang() : (window.businessCurrentLang || 'en'));
        const bt = window.businessTranslations || {};
        const t = bt[lang] || bt.en || {};
        const colors = getChartColors(isDark);

        const aggregated = aggregateDualPeriod('revenue', getActiveAnalyticsReceipts(period), period);
        const periodRevSum = aggregated.data.reduce((s, v) => s + (Number(v) || 0), 0);
        updateChartHeaderSummary(period, 'revenue', periodRevSum, lang);
        const hasData = aggregated.data.some(v => v > 0);

        if (!hasData) {
            showChartEmpty('revenue-chart', '.chart-box:last-child .chart-wrapper',
                () => revenueChartInstance, t['chart_empty_' + period] || t.chart_empty || (lang === 'ru' ? 'За этот период выручки не было' : 'No revenue in this period'), period);
            revenueChartInstance = null;
            updateChangeBadge('change-revenue', aggregated.change);
            return;
        }

        if (revenueChartInstance) { revenueChartInstance.destroy(); revenueChartInstance = null; }

        const chartDef = buildRevenueChartDef(aggregated, t, lang, colors, period, isDark);
        try {
            revenueChartInstance = new Chart(context.ctx, chartDef);
        } catch (e) {
            logError('biz:revenueChart', e);
        }
        updateChangeBadge('change-revenue', aggregated.change);
    }

    function aggregateRefundsDualPeriod(receipts, period) {
        const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
        const now = getAnalyticsRefDate(period, chartPeriodOffset);
        const cal = getCalendarPeriod(period, now);
        const isYear = period === 'year';

        const cur = isYear
            ? buildMonthMap(now.getFullYear(), lang)
            : buildDayMap(cal.currentStart, cal.currentEnd, lang);
        const prev = isYear
            ? buildMonthMap(now.getFullYear() - 1, lang)
            : buildDayMap(cal.previousStart, cal.previousEnd, lang);

        const bucketMode = isYear ? 'month' : 'day';
        const fillRefunds = (list, groups, daysMap) => {
            (list || []).forEach((r) => {
                if (!r) return;
                const status = String(r.status || '').toLowerCase();
                let refAmt = parseFloat(r.refunded_amount);
                if (!Number.isFinite(refAmt) || refAmt <= 0) {
                    if (status === 'refunded') refAmt = parseFloat(r.gross_total) || 0;
                    else return;
                }
                const rawDate = r.status_changed_at || r.purchase_date || r.created_at;
                if (!rawDate) return;
                const d = new Date(rawDate);
                if (Number.isNaN(d.getTime())) return;
                const key = bucketMode === 'month'
                    ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
                    : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                const target = groups[key] || (daysMap && daysMap[key]);
                if (target) {
                    target.total = (Number(target.total) || 0) + refAmt;
                    target.count = (Number(target.count) || 0) + 1;
                }
            });
        };

        fillRefunds(receipts, cur.groups, cur.daysMap);
        fillRefunds(receipts, prev.groups, prev.daysMap);

        const curSeries = extractSeries(cur.groups, 'revenue');
        const prevSeries = extractSeries(prev.groups, 'revenue');
        const curSum = curSeries.data.reduce((s, v) => s + (Number(v) || 0), 0);
        const prevSum = prevSeries.data.reduce((s, v) => s + (Number(v) || 0), 0);
        const abs = curSum - prevSum;
        const pct = prevSum > 0 ? ((curSum - prevSum) / prevSum) * 100 : (curSum > 0 ? 100 : 0);

        return {
            labels: curSeries.labels,
            data: curSeries.data,
            prevData: prevSeries.data.some((v) => v > 0) ? prevSeries.data : null,
            total: curSum,
            change: { absolute: parseFloat(abs.toFixed(2)), percent: parseFloat(pct.toFixed(1)) },
        };
    }

    function computeUnifiedAnalyticsMetrics(period) {
        const list = getActiveAnalyticsReceipts(period);
        const rev = aggregateDualPeriod('revenue', list, period);
        const cnt = aggregateDualPeriod('count', list, period);
        const ref = aggregateRefundsDualPeriod(list, period);

        const revSum = rev.data.reduce((s, v) => s + (Number(v) || 0), 0);
        const cntSum = cnt.data.reduce((s, v) => s + (Number(v) || 0), 0);
        const avgTotal = cntSum > 0 ? revSum / cntSum : 0;

        const serverAnalytics = activeAnalytics(period);
        const prevRevData = Array.isArray(rev.prevData) ? rev.prevData : [];
        const prevCntData = Array.isArray(cnt.prevData) ? cnt.prevData : [];
        const prevRevSum = (serverAnalytics && typeof serverAnalytics.prev_total === 'number')
            ? serverAnalytics.prev_total
            : prevRevData.reduce((s, v) => s + (Number(v) || 0), 0);
        const prevCntSum = (serverAnalytics && typeof serverAnalytics.prev_count === 'number')
            ? serverAnalytics.prev_count
            : prevCntData.reduce((s, v) => s + (Number(v) || 0), 0);
        const prevAvgTotal = prevCntSum > 0 ? prevRevSum / prevCntSum : 0;

        const avgData = rev.data.map((rVal, i) => {
            const cVal = Number(cnt.data[i]) || 0;
            return cVal > 0 ? parseFloat(((Number(rVal) || 0) / cVal).toFixed(2)) : 0;
        });
        const prevAvgRaw = prevRevData.length === rev.data.length && prevCntData.length === rev.data.length
            ? prevRevData.map((rVal, i) => {
                const cVal = Number(prevCntData[i]) || 0;
                return cVal > 0 ? parseFloat(((Number(rVal) || 0) / cVal).toFixed(2)) : 0;
            })
            : null;
        const prevAvgData = prevAvgRaw && prevAvgRaw.some((v) => v > 0) ? prevAvgRaw : null;
        const avgPct = prevAvgTotal > 0 ? ((avgTotal - prevAvgTotal) / prevAvgTotal) * 100 : (avgTotal > 0 ? 100 : 0);

        return {
            revenue: { ...rev, total: revSum },
            count: { ...cnt, total: cntSum },
            avg: {
                labels: rev.labels,
                data: avgData,
                prevData: prevAvgData,
                total: avgTotal,
                change: {
                    absolute: parseFloat((avgTotal - prevAvgTotal).toFixed(2)),
                    percent: parseFloat(avgPct.toFixed(1)),
                },
            },
            refunds: ref,
        };
    }

    function updateUnifiedKpiStrip(metrics, period, lang) {
        const currency = currentShop?.currency || 'EUR';
        const subText = getPeriodCompareLabel(period, lang);
        const fmt = (v) => window.formatCurrency(Number(v) || 0, currency, lang);

        const setKpi = (key, formattedVal, change, invertGood = false) => {
            const valEl = document.getElementById(`kpi-val-${key}`);
            const subEl = document.getElementById(`kpi-sub-${key}`);
            if (valEl) valEl.textContent = formattedVal;
            if (subEl) subEl.textContent = subText;
            const badgeEl = document.getElementById(`kpi-delta-${key}`);
            if (badgeEl) {
                const abs = Number(change?.absolute) || 0;
                const pct = Number(change?.percent) || 0;
                badgeEl.classList.remove('up', 'down');
                if (abs === 0 && pct === 0) {
                    badgeEl.textContent = '—';
                } else {
                    const isUpTrend = pct > 0 || (pct === 0 && abs > 0);
                    const isGood = invertGood ? !isUpTrend : isUpTrend;
                    const arrow = isUpTrend ? '▲' : '▼';
                    badgeEl.textContent = `${arrow} ${pct >= 0 ? '+' : ''}${pct}%`;
                    badgeEl.classList.add(isGood ? 'up' : 'down');
                }
            }
        };

        setKpi('revenue', fmt(metrics.revenue.total), metrics.revenue.change, false);
        setKpi('count', String(Math.round(metrics.count.total)), metrics.count.change, false);
        setKpi('avg', fmt(metrics.avg.total), metrics.avg.change, false);
        setKpi('refunds', fmt(metrics.refunds.total), metrics.refunds.change, true);
    }

    function renderUnifiedAnalyticsChart(period) {
        const lang = (window.getValuonLang ? window.getValuonLang() : (window.businessCurrentLang || 'en'));
        const bt = window.businessTranslations || {};
        const t = bt[lang] || bt.en || {};
        const metrics = computeUnifiedAnalyticsMetrics(period);
        updateUnifiedKpiStrip(metrics, period, lang);

        const activeData = metrics[activeAnalyticsMetric] || metrics.revenue;
        const metricMeta = {
            revenue: { color: '#10b981', rgba: '16, 185, 129', isCurrency: true, label: t.chart_sub_revenue || (lang === 'ru' ? 'Выручка' : 'Revenue') },
            count: { color: '#3b82f6', rgba: '59, 130, 246', isCurrency: false, label: t.chart_sub_receipts || (lang === 'ru' ? 'Продажи' : 'Sales') },
            avg: { color: '#8b5cf6', rgba: '139, 92, 246', isCurrency: true, label: t.avg_receipt_label || (lang === 'ru' ? 'Средний чек' : 'Avg Receipt') },
            refunds: { color: '#f59e0b', rgba: '245, 158, 11', isCurrency: true, label: t.ledger_summary_refunded || (lang === 'ru' ? 'Возвраты' : 'Refunded') },
        }[activeAnalyticsMetric] || { color: '#10b981', rgba: '16, 185, 129', isCurrency: true, label: 'Revenue' };

        const swatchEl = document.getElementById('unified-legend-swatch');
        const currLblEl = document.getElementById('unified-legend-curr');
        const prevLblEl = document.getElementById('unified-legend-prev');
        const prevWrapEl = document.getElementById('unified-legend-prev-wrap');
        const periodLabelText = document.getElementById('analytics-period')?.textContent || (lang === 'ru' ? 'Текущий период' : 'Current period');
        if (swatchEl) swatchEl.style.background = metricMeta.color;
        if (currLblEl) currLblEl.textContent = `${metricMeta.label} · ${periodLabelText}`;
        if (prevLblEl) prevLblEl.textContent = lang === 'ru' ? 'Прошлый период' : 'Previous period';
        const hasPrev = Array.isArray(activeData.prevData) && activeData.prevData.length === activeData.data.length && activeData.prevData.some((v) => v > 0);
        if (prevWrapEl) prevWrapEl.style.display = hasPrev ? '' : 'none';

        if (!window.Chart) return;
        const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
        const colors = getChartColors(isDark);
        const context = getChartContext('unified-analytics-chart', '#unified-chart-wrapper');
        if (!context) return;

        const hasData = activeData.data.some((v) => v > 0) || hasPrev;
        if (!hasData) {
            showChartEmpty(
                'unified-analytics-chart',
                '#unified-chart-wrapper',
                () => unifiedChartInstance,
                t['chart_empty_' + period] || t.chart_empty || (lang === 'ru' ? 'За этот период данных нет' : 'No data in this period'),
                period
            );
            unifiedChartInstance = null;
            return;
        }

        if (unifiedChartInstance) {
            unifiedChartInstance.destroy();
            unifiedChartInstance = null;
        }

        const currency = currentShop?.currency || 'EUR';
        const opts = buildCommonChartOptions(period, colors, t, lang);
        if (metricMeta.isCurrency) {
            opts.scales.y.ticks.callback = (v) => formatCompactCurrency(v);
        } else {
            opts.scales.y.ticks.stepSize = 1;
            opts.scales.y.ticks.precision = 0;
        }
        opts.plugins.tooltip.callbacks = {
            label: (ctx) => {
                const val = Number(ctx.parsed.y) || 0;
                const formatted = metricMeta.isCurrency
                    ? window.formatCurrency(val, currency, lang)
                    : String(Math.round(val));
                return `${ctx.dataset.label}: ${formatted}`;
            },
        };

        const datasets = [{
            label: metricMeta.label,
            data: activeData.data,
            borderColor: metricMeta.color,
            backgroundColor: `rgba(${metricMeta.rgba}, 0.16)`,
            borderWidth: 2.3,
            pointRadius: 0,
            pointHoverRadius: 5.5,
            pointHitRadius: 18,
            pointBackgroundColor: metricMeta.color,
            pointBorderColor: isDark ? '#111317' : '#ffffff',
            pointBorderWidth: 2.5,
            cubicInterpolationMode: 'monotone',
            tension: 0.32,
            fill: true,
        }];

        if (hasPrev) {
            datasets.push({
                label: lang === 'ru' ? 'Прошлый период' : 'Previous period',
                data: activeData.prevData,
                borderColor: isDark ? 'rgba(148, 163, 184, 0.36)' : 'rgba(100, 116, 139, 0.34)',
                borderDash: [4, 4],
                borderWidth: 1.6,
                pointRadius: 0,
                pointHoverRadius: 3.5,
                pointHitRadius: 14,
                pointBackgroundColor: isDark ? '#94a3b8' : '#64748b',
                pointBorderWidth: 0,
                cubicInterpolationMode: 'monotone',
                tension: 0.32,
                fill: false,
            });
        }

        const unifiedFillPlugin = {
            id: 'unifiedMetricFill',
            beforeDraw: (chart) => {
                const { ctx, chartArea } = chart;
                if (!chartArea) return;
                const grad = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
                grad.addColorStop(0, `rgba(${metricMeta.rgba}, ${isDark ? 0.24 : 0.18})`);
                grad.addColorStop(1, `rgba(${metricMeta.rgba}, 0.0)`);
                chart.data.datasets[0].backgroundColor = grad;
            },
        };

        try {
            unifiedChartInstance = new Chart(context.ctx, {
                type: 'line',
                data: { labels: activeData.labels, datasets },
                options: opts,
                plugins: [unifiedFillPlugin, crosshairPlugin],
            });
        } catch (e) {
            logError('biz:unifiedChart', e);
        }
    }

    document.getElementById('biz-analytics-kpis')?.addEventListener('click', (e) => {
        const tab = e.target.closest('.biz-kpi-tab[data-metric]');
        if (!tab) return;
        const nextMetric = tab.dataset.metric;
        if (!nextMetric || nextMetric === activeAnalyticsMetric) return;
        haptic('light');
        activeAnalyticsMetric = nextMetric;
        document.querySelectorAll('#biz-analytics-kpis .biz-kpi-tab').forEach((btn) => {
            const active = btn.dataset.metric === nextMetric;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        renderUnifiedAnalyticsChart(chartPeriod);
    });

    function ensureChartLibLoaded() {
        if (window.Chart) return Promise.resolve();
        if (!chartLibPromise) {
            chartLibPromise = new Promise((resolve, reject) => {
                const s = document.createElement('script');
                s.src = 'https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js';
                s.onload = resolve;
                s.onerror = reject;
                document.head.appendChild(s);
            }).catch((err) => {
                chartLibPromise = null;
                throw err;
            });
        }
        return chartLibPromise;
    }

    function renderAnalyticsInsights(period) {
        const topBody = document.getElementById('insight-top-items-body');
        const payBody = document.getElementById('insight-payments-body');
        const regBody = document.getElementById('insight-registers-body');
        const refundPill = document.getElementById('insight-refund-rate-pill');
        if (!topBody || !payBody || !regBody) return;

        const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
        const t = window.businessTranslations?.[lang] || window.businessTranslations?.en || {};
        const currency = currentShop?.currency || 'EUR';
        const fmtMoney = (v) => (typeof window.formatCurrency === 'function'
            ? window.formatCurrency(Number(v) || 0, currency, lang)
            : `${(Number(v) || 0).toFixed(2)} ${currency}`);

        const emptyHtml = `<div class="insight-empty">${escapeHtml(t.insight_empty || (lang === 'ru' ? 'Нет данных за выбранный период' : 'No data for this period'))}</div>`;

        const payLabels = {
            card: t.pay_card || (lang === 'ru' ? 'Карта' : 'Card'),
            cash: t.pay_cash || (lang === 'ru' ? 'Наличные' : 'Cash'),
            online: t.pay_online || (lang === 'ru' ? 'Онлайн' : 'Online'),
            transfer: t.pay_transfer || (lang === 'ru' ? 'Перевод' : 'Bank transfer'),
            other: t.pay_other || (lang === 'ru' ? 'Другое' : 'Other'),
        };
        const normalizePayKey = (raw) => {
            const k = String(raw || 'other').trim().toLowerCase();
            if (k === 'bank_transfer') return 'transfer';
            return Object.prototype.hasOwnProperty.call(payLabels, k) ? k : 'other';
        };
        const unknownReg = t.insight_register_unknown || (lang === 'ru' ? 'Без кассы' : 'Unassigned');

        const serverInsights = activeAnalytics(period)?.insights;

        let periodCount = 0;
        let grossIssued = 0;
        let refundedTotal = 0;
        let refundedCount = 0;
        let topItems = [];
        let payRows = [];
        let regRows = [];
        let totalActiveRev = 0;

        if (serverInsights && typeof serverInsights === 'object') {
            periodCount = Number(serverInsights.period_count) || 0;
            grossIssued = Number(serverInsights.gross_issued) || 0;
            refundedTotal = Number(serverInsights.refunded_total) || 0;
            refundedCount = Number(serverInsights.refunded_count) || 0;

            topItems = (Array.isArray(serverInsights.top_items) ? serverInsights.top_items : [])
                .map((it) => ({
                    name: String(it.name || '').trim(),
                    qty: Number(it.qty) || 0,
                    revenue: Number(it.revenue) || 0,
                    isService: Boolean(it.is_service),
                }))
                .filter((it) => it.name && it.qty > 0);

            const payMap = new Map();
            (Array.isArray(serverInsights.payments) ? serverInsights.payments : []).forEach((p) => {
                const rev = Number(p.revenue) || 0;
                if (rev <= 0) return;
                const method = normalizePayKey(p.method);
                const prev = payMap.get(method) || { key: method, label: payLabels[method], revenue: 0, count: 0 };
                prev.revenue += rev;
                prev.count += Number(p.count) || 0;
                payMap.set(method, prev);
                totalActiveRev += rev;
            });
            payRows = Array.from(payMap.values()).sort((a, b) => b.revenue - a.revenue);

            regRows = (Array.isArray(serverInsights.registers) ? serverInsights.registers : [])
                .map((r) => ({
                    label: String(r.serial || '').trim() || unknownReg,
                    revenue: Number(r.revenue) || 0,
                    count: Number(r.count) || 0,
                }))
                .filter((r) => r.revenue > 0);
        } else {
            const { currentStart, currentEnd } = getCalendarPeriod(period, getAnalyticsRefDate(period, chartPeriodOffset));
            const startTs = currentStart.getTime();
            const endTs = currentEnd.getTime();

            const periodReceipts = getActiveAnalyticsReceipts(period).filter((r) => {
                const p = toLocalDateParts(r.purchase_date);
                if (!p) return false;
                const ts = new Date(p.y, p.m - 1, p.d).getTime();
                return ts >= startTs && ts <= endTs;
            });
            periodCount = periodReceipts.length;

            periodReceipts.forEach((r) => {
                const gross = parseFloat(r.gross_total) || 0;
                grossIssued += gross;
                const lc = String(r.lifecycle_status || 'active');
                if (lc === 'voided' || lc === 'refunded') {
                    refundedTotal += gross;
                    refundedCount++;
                } else if (lc === 'partially_refunded') {
                    const refAmt = Math.min(gross, Math.max(0, parseFloat(r.refunded_amount) || 0));
                    if (refAmt > 0) {
                        refundedTotal += refAmt;
                        refundedCount++;
                    }
                }
            });

            const activeReceipts = periodReceipts.filter((r) => !isReceiptClosed(r));

            const itemsMap = new Map();
            activeReceipts.forEach((r) => {
                const list = Array.isArray(r.receipt_items) ? r.receipt_items : [];
                list.forEach((it) => {
                    const name = String(it.item_name || '').trim();
                    if (!name) return;
                    const origQty = Math.max(1, parseInt(it.qty, 10) || 1);
                    const refQty = Math.max(0, parseInt(it.refunded_qty, 10) || 0);
                    const netQty = Math.max(0, origQty - refQty);
                    if (netQty <= 0) return;
                    const origGross = parseFloat(it.gross_total) || 0;
                    const netGross = refQty > 0 ? origGross * (netQty / origQty) : origGross;
                    const key = name.toLowerCase();
                    const prev = itemsMap.get(key) || { name, qty: 0, revenue: 0, isService: it.item_kind === 'service' };
                    prev.qty += netQty;
                    prev.revenue += netGross;
                    itemsMap.set(key, prev);
                });
            });
            topItems = Array.from(itemsMap.values())
                .sort((a, b) => b.revenue - a.revenue || b.qty - a.qty)
                .slice(0, 5);

            const payMap = new Map();
            activeReceipts.forEach((r) => {
                const net = getNetReceiptRevenue(r);
                if (!Number.isFinite(net) || net <= 0) return;
                const method = normalizePayKey(r.payment_method);
                const prev = payMap.get(method) || { key: method, label: payLabels[method], revenue: 0, count: 0 };
                prev.revenue += net;
                prev.count++;
                payMap.set(method, prev);
                totalActiveRev += net;
            });
            payRows = Array.from(payMap.values()).sort((a, b) => b.revenue - a.revenue);

            const regMap = new Map();
            activeReceipts.forEach((r) => {
                const net = getNetReceiptRevenue(r);
                if (!Number.isFinite(net) || net <= 0) return;
                const rawSerial = String(r.pos_serial || '').trim();
                const label = rawSerial || unknownReg;
                const prev = regMap.get(label) || { label, revenue: 0, count: 0 };
                prev.revenue += net;
                prev.count++;
                regMap.set(label, prev);
            });
            regRows = Array.from(regMap.values())
                .sort((a, b) => b.revenue - a.revenue)
                .slice(0, 6);
        }

        // 1. Refund rate & total refunded/voided
        const refundPct = grossIssued > 0 ? Math.min(100, (refundedTotal / grossIssued) * 100) : 0;
        if (refundPill) {
            if (periodCount === 0) {
                refundPill.textContent = '—';
                refundPill.className = 'insight-refund-pill';
            } else {
                const lbl = t.insight_refund_rate || (lang === 'ru' ? 'Возвраты' : 'Refunds');
                const pctStr = refundPct.toFixed(refundPct >= 10 || refundPct === 0 ? 0 : 1);
                refundPill.textContent = `${lbl}: ${pctStr}%`;
                refundPill.className = 'insight-refund-pill ' + (refundPct > 15 ? 'is-high' : refundPct > 5 ? 'is-warn' : 'is-ok');
            }
        }

        // 2. Top 5 Products & Services
        if (topItems.length === 0) {
            topBody.innerHTML = emptyHtml;
        } else {
            const maxRev = Math.max(topItems[0].revenue, 0.01);
            const svcLabel = escapeHtml(t.item_kind_service || (lang === 'ru' ? 'Услуга' : 'Service'));
            topBody.innerHTML = topItems.map((it) => {
                const pct = Math.max(4, Math.round((it.revenue / maxRev) * 100));
                const svcBadge = it.isService ? `<span class="insight-svc-pill">${svcLabel}</span>` : '';
                return `
                    <div class="insight-bar-row">
                        <div class="insight-bar-top">
                            <span class="insight-bar-label" title="${escapeHtml(it.name)}">${escapeHtml(it.name)}${svcBadge}</span>
                            <span class="insight-bar-val">
                                <span class="insight-bar-sub">×${it.qty}</span>
                                <strong>${escapeHtml(fmtMoney(it.revenue))}</strong>
                            </span>
                        </div>
                        <div class="insight-bar-track"><div class="insight-bar-fill is-primary" style="width:${pct}%"></div></div>
                    </div>`;
            }).join('');
        }

        // 3. Payment methods + refund summary
        const refundNoteHtml = refundedCount > 0
            ? `<div class="insight-refund-note">
                    <i class="fa-solid fa-rotate-left" aria-hidden="true"></i>
                    <span>${escapeHtml((t.insight_refunded_meta || (lang === 'ru' ? 'Возвраты/отмены ({count}): −{amount}' : 'Refunds/voids ({count}): −{amount}'))
                        .replace('{count}', String(refundedCount))
                        .replace('{amount}', fmtMoney(refundedTotal)))}</span>
               </div>`
            : '';

        if (payRows.length === 0 && !refundNoteHtml) {
            payBody.innerHTML = emptyHtml;
        } else {
            payBody.innerHTML = payRows.map((row) => {
                const share = totalActiveRev > 0 ? Math.round((row.revenue / totalActiveRev) * 100) : 0;
                const barWidth = Math.max(4, share);
                return `
                    <div class="insight-bar-row">
                        <div class="insight-bar-top">
                            <span class="insight-bar-label">${escapeHtml(row.label)}</span>
                            <span class="insight-bar-val">
                                <span class="insight-bar-sub">${share}%</span>
                                <strong>${escapeHtml(fmtMoney(row.revenue))}</strong>
                            </span>
                        </div>
                        <div class="insight-bar-track"><div class="insight-bar-fill is-emerald" style="width:${barWidth}%"></div></div>
                    </div>`;
            }).join('') + refundNoteHtml;
        }

        // 4. Revenue by Register (pos_serial)
        if (regRows.length === 0) {
            regBody.innerHTML = emptyHtml;
        } else {
            const rcptShort = escapeHtml(t.insight_receipts_short || (lang === 'ru' ? 'чек.' : 'rcpt'));
            regBody.innerHTML = regRows.map((row) => {
                const share = totalActiveRev > 0 ? Math.round((row.revenue / totalActiveRev) * 100) : 0;
                const barWidth = Math.max(4, share);
                return `
                    <div class="insight-bar-row">
                        <div class="insight-bar-top">
                            <span class="insight-bar-label" title="${escapeHtml(row.label)}">${escapeHtml(row.label)}</span>
                            <span class="insight-bar-val">
                                <span class="insight-bar-sub">${row.count} ${rcptShort} · ${share}%</span>
                                <strong>${escapeHtml(fmtMoney(row.revenue))}</strong>
                            </span>
                        </div>
                        <div class="insight-bar-track"><div class="insight-bar-fill is-violet" style="width:${barWidth}%"></div></div>
                    </div>`;
            }).join('');
        }
    }

    function syncAnalyticsZeroState() {
        const zeroEl = document.getElementById('analytics-zero-state');
        const gridEl = document.getElementById('analytics-chart-grid');
        const insightsEl = document.getElementById('analytics-insights-grid');
        const controlsEl = document.querySelector('.chart-controls');
        if (!zeroEl) return false;

        const hasAnyReceipts = (Number(receiptsAllCount) || 0) > 0
            || (Array.isArray(currentReceiptsList) && currentReceiptsList.length > 0)
            || Boolean(activeAnalytics(chartPeriod)?.total_count > 0);

        zeroEl.classList.toggle('is-hidden', hasAnyReceipts);
        if (gridEl) gridEl.style.display = hasAnyReceipts ? '' : 'none';
        if (insightsEl) insightsEl.style.display = hasAnyReceipts ? '' : 'none';
        const navEl = document.getElementById('analytics-period-nav');
        if (navEl) navEl.style.display = hasAnyReceipts ? '' : 'none';
        if (controlsEl) controlsEl.style.display = hasAnyReceipts ? '' : 'none';

        if (!hasAnyReceipts) {
            const isRu = bizLang() === 'ru';
            const titleEl = document.getElementById('analytics-zero-title');
            const descEl = document.getElementById('analytics-zero-desc');
            const ctaLbl = document.getElementById('analytics-zero-cta-label');
            if (titleEl) titleEl.textContent = isRu ? 'Здесь появится аналитика продаж' : 'Sales analytics will appear here';
            if (descEl) descEl.textContent = isRu
                ? 'Выпишите первый цифровой чек — графики выручки, топ товаров и способы оплаты обновятся автоматически.'
                : 'Issue your first digital receipt — revenue charts, top products, and payment breakdowns will update automatically.';
            if (ctaLbl) ctaLbl.textContent = isRu ? 'Выписать первый чек' : 'Issue First Receipt';
        }
        return !hasAnyReceipts;
    }

    document.getElementById('analytics-zero-cta-btn')?.addEventListener('click', () => {
        document.getElementById('open-create-receipt-btn')?.click();
    });

    function updateChart() {
        updatePeriodLabel('analytics-period', chartPeriod);
        document.getElementById('analytics-retry')?.remove();
        if (!activeAnalytics(chartPeriod)) {
            const grid = document.getElementById('analytics-chart-grid');
            for (const id of ['analytics-zero-state', 'analytics-chart-grid', 'analytics-insights-grid']) {
                const el = document.getElementById(id);
                if (el) el.style.display = 'none';
            }
            const retry = document.createElement('button');
            retry.id = 'analytics-retry';
            retry.type = 'button';
            retry.className = 'btn-load-more';
            retry.textContent = bizT().analytics_retry || 'Analytics unavailable. Retry';
            retry.onclick = () => navigateAnalyticsOffset(chartPeriodOffset, true);
            grid?.before(retry);
            return;
        }
        document.getElementById('analytics-zero-state')?.style.removeProperty('display');
        if (syncAnalyticsZeroState()) return;
        renderAnalyticsInsights(chartPeriod);
        if (!window.Chart) {
            renderUnifiedAnalyticsChart(chartPeriod);
            ensureChartLibLoaded().then(() => {
                if (!activeAnalytics(chartPeriod)) return;
                renderUnifiedAnalyticsChart(chartPeriod);
            }).catch(() => {});
            return;
        }
        renderUnifiedAnalyticsChart(chartPeriod);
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
        if (!activeAnalytics(chartPeriod)) {
            chartSectionEl?.classList.remove('is-analytics-entering');
            chartSectionEl?.classList.add('is-analytics-loading');
            await fetchShopAnalytics(currentClient, currentShop?.id, chartPeriod, clamped);
        }
        if (seq !== chartPeriodSeq) return;
        chartSectionEl?.classList.remove('is-analytics-loading');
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
            if (needsFetch) {
                chartSectionEl?.classList.remove('is-analytics-entering');
                chartSectionEl?.classList.add('is-analytics-loading');
                try {
                    await fetchShopAnalytics(currentClient, currentShop.id, nextPeriod);
                } finally {
                    if (seq === chartPeriodSeq) {
                        chartSectionEl?.classList.remove('is-analytics-loading');
                    }
                }
                if (seq !== chartPeriodSeq || chartPeriod !== nextPeriod) return;
            }
            updateChart();
            if (chartSectionEl) {
                chartSectionEl.classList.remove('is-analytics-entering');
                void chartSectionEl.offsetWidth;
                chartSectionEl.classList.add('is-analytics-entering');
            }
        });
    });

    window.addEventListener('business-lang-changed', () => {
        refreshItemCategorySelects();
        if (!currentShop) return;
        updateShopInfo(currentShop);
        renderTerminalsWidget();
        renderCatalogWidget();
        setProductFormKind(productKindInput?.value === 'service' ? 'service' : 'product', { keepCategory: true });
        if (terminalsModal && !terminalsModal.classList.contains('is-hidden')) {
            renderTerminalsList();
        }
        if (catalogModal && !catalogModal.classList.contains('is-hidden')) {
            renderCatalogList();
        }
        if (catalogPickerModal && !catalogPickerModal.classList.contains('is-hidden')) {
            renderCatalogPickerList();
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
        updateLoadMoreUI();
        syncDraftButton();
        requestAnimationFrame(() => {
            receiptFilterIndicator.update(true);
            chartPeriodIndicator.update(true);
            contactModeIndicator.update(true);
        });
        if (lcReceipt && lcModal && !lcModal.classList.contains('is-hidden')) {
            renderLifecycleItems();
            updateLifecycleTabUI({ instant: true, animatePresets: false });
        }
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
                        .select('*, receipt_items(*)')
                        .eq('id', receiptParam)
                        .eq('shop_id', currentShop.id)
                        .maybeSingle();
                    if (rec?.id) {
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
