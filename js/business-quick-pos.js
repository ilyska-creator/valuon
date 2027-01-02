import { escapeHtml, logError } from './security.js?v=202701020402';
import { haptic } from './ui-effects.js?v=202701020402';
import { attachModalA11y } from './modal-a11y.js?v=202701020402';
import { WARRANTY_LIMITS, validateWarrantyInput } from './warranty-utils.js?v=202701020402';
import { getVisibleTerminalsForLocation as filterLocationTerminals, resolveEffectiveTerminalId } from './pos-terminal-utils.js?v=202701020402';
import { calculateReceiptLine, calculateReceiptTotals, calculateReceipt, formatReceiptLineQtySummary } from './receipt-money.js?v=202701020402';
import { resolveAuthoritativeIssuedReceipt, resolveRevokedLocationWarning, shouldVerifyAccessOnIssueError } from './receipt-issue-utils.js?v=202701020402';
import {
    buildQuickPosPendingPrefix,
    buildQuickPosResolutionPrefix,
    hashQuickPosFingerprint,
    saveQuickPosPending,
    updateQuickPosPendingStatus,
    saveQuickPosResolution,
    reconcileQuickPosCrossTabState,
    loadQuickPosPending,
    clearQuickPosPending,
    acquireQuickPosIssueLock,
    extractEdgeInvokeError,
    classifyQuickPosIssueOutcome,
    checkQuickPosPendingStatus,
    cancelQuickPosPendingAttempt,
} from './quick-pos-pending.js?v=202701020402';
import {
    normalizeCartCurrency,
    resolveInitialCartCurrency,
    hasMonetaryValues,
    evaluateCartCurrencyConflict,
    buildCurrencyConflictMessage,
    formatMoneyInCurrency,
    refreshShopCurrencyFromServer,
} from './cart-currency-guard.js?v=202701020402';

export function createPanel({
    panelState, client, bizLang, bizT, fmtMoney, isPricesInclVat, getCategoryIconClass,
    openShareReceiptQrModal,
    renderView, views, refreshAfterIssue, loadShopProducts,
}) {
    const viewEl = document.getElementById('quick-pos-view');
    const exitBtn = document.getElementById('qpos-exit-btn');
    const locStaticPill = document.getElementById('qpos-loc-static-pill');
    const locBadge = document.getElementById('qpos-location-badge');
    const locSwitcherWrap = document.getElementById('qpos-loc-switcher-wrap');
    const locSwitcherBtn = document.getElementById('qpos-loc-switcher-btn');
    const locSwitcherLabel = document.getElementById('qpos-loc-switcher-label');
    const locSwitcherMenu = document.getElementById('qpos-loc-switcher-menu');
    const posStaticPill = document.getElementById('qpos-terminal-static-pill');
    const posBadge = document.getElementById('qpos-terminal-badge');
    const posWrap = document.getElementById('qpos-terminal-wrap');
    const posBtn = document.getElementById('qpos-terminal-btn');
    const posLabel = document.getElementById('qpos-terminal-label');
    const posMenu = document.getElementById('qpos-terminal-menu');
    const terminalsWarnEl = document.getElementById('qpos-terminals-warning');
    const terminalsWarnMsgEl = document.getElementById('qpos-terminals-warning-msg');
    const retryTerminalsBtn = document.getElementById('qpos-retry-terminals-btn');
    const allowNoTerminalBtn = document.getElementById('qpos-allow-no-terminal-btn');
    const accessWarnEl = document.getElementById('qpos-access-warning');
    const accessWarnMsgEl = document.getElementById('qpos-access-warning-msg');
    const currencyWarnEl = document.getElementById('qpos-currency-warning');
    const currencyWarnMsgEl = document.getElementById('qpos-currency-warning-msg');
    const currencyReviewBtn = document.getElementById('qpos-currency-review-btn');
    const currencyClearBtn = document.getElementById('qpos-currency-clear-btn');
    const currencyCancelClearBtn = document.getElementById('qpos-currency-cancel-clear-btn');
    const accessRetryBtn = document.getElementById('qpos-access-retry-btn');
    const accessClearCartBtn = document.getElementById('qpos-access-clear-cart-btn');
    const pendingRecoveryEl = document.getElementById('qpos-pending-recovery');
    const pendingRecoveryTitleEl = document.getElementById('qpos-pending-recovery-title');
    const pendingRecoveryDescEl = document.getElementById('qpos-pending-recovery-desc');
    const pendingRecoveryMetaEl = document.getElementById('qpos-pending-recovery-meta');
    const pendingCheckBtn = document.getElementById('qpos-pending-check-btn');
    const pendingHistoryBtn = document.getElementById('qpos-pending-history-btn');
    const pendingCancelBtn = document.getElementById('qpos-pending-cancel-btn');
    const staffBadge = document.getElementById('qpos-staff-badge');

    const searchInput = document.getElementById('qpos-search-input');
    const searchKbd = document.getElementById('qpos-search-kbd');
    const searchClearBtn = document.getElementById('qpos-search-clear');
    const catChipsEl = document.getElementById('qpos-category-chips');
    const tilesGridEl = document.getElementById('qpos-tiles-grid');
    const toggleCustomBtn = document.getElementById('qpos-toggle-custom-btn');
    const customCollapse = document.getElementById('qpos-custom-collapse');
    const customForm = document.getElementById('qpos-custom-form');
    const customNameInput = document.getElementById('qpos-custom-name');
    const customPriceInput = document.getElementById('qpos-custom-price');
    const customWarrantyInput = document.getElementById('qpos-custom-warranty');
    const customWarrantyUnitSelect = document.getElementById('qpos-custom-warranty-unit');
    const customWarrantyPresetBtns = Array.from(document.querySelectorAll('[data-qpos-warranty-preset]'));

    const checkoutPane = document.getElementById('qpos-checkout-pane');
    const checkoutBackdrop = document.getElementById('qpos-checkout-backdrop');
    const closeSheetBtn = document.getElementById('qpos-close-sheet-btn');
    const mobileCartBar = document.getElementById('qpos-mobile-cart-bar');
    const mobileCartCountEl = document.getElementById('qpos-mobile-cart-count');
    const mobileCartTotalEl = document.getElementById('qpos-mobile-cart-total');

    const checkoutCard = document.getElementById('qpos-checkout-card');
    const cartItemsEl = document.getElementById('qpos-cart-items');
    const cartCountEl = document.getElementById('qpos-cart-count');
    const clearCartBtn = document.getElementById('qpos-clear-cart-btn');
    const totalsCollapse = document.getElementById('qpos-totals-collapse');
    const totalAmountEl = document.getElementById('qpos-total-amount');
    const payTrack = document.getElementById('qpos-pay-track');
    const payBtns = document.querySelectorAll('.qpos-pay-btn');
    const deliveryTrack = document.getElementById('qpos-delivery-track');
    const deliveryBtns = document.querySelectorAll('.qpos-delivery-btn');
    const emailCollapse = document.getElementById('qpos-email-collapse');
    const emailInput = document.getElementById('qpos-email-input');
    const emailClearBtn = document.getElementById('qpos-email-clear');
    const issueBtn = document.getElementById('qpos-issue-btn');
    const issueBtnLabel = document.getElementById('qpos-issue-btn-label');

    const previewModal = document.getElementById('qpos-preview-modal');
    const previewBackdrop = document.getElementById('qpos-preview-backdrop');
    const previewCloseBtn = document.getElementById('qpos-preview-close-btn');
    const previewTitleEl = document.getElementById('qpos-preview-title');
    const previewShopEl = document.getElementById('qpos-preview-shop');
    const previewBranchEl = document.getElementById('qpos-preview-branch');
    const previewMetaEl = document.getElementById('qpos-preview-meta');
    const previewItemsEl = document.getElementById('qpos-preview-items');
    const previewTotalsEl = document.getElementById('qpos-preview-totals');
    const previewBackBtn = document.getElementById('qpos-preview-back-btn');
    const previewBackLabel = document.getElementById('qpos-preview-back-label');
    const previewConfirmBtn = document.getElementById('qpos-preview-confirm-btn');
    const previewConfirmLabel = document.getElementById('qpos-preview-confirm-label');

    let activeShopId = null;
    let cartLocationId = null;
    let selectedCategory = 'all';
    let selectedLocationId = null;
    let selectedTerminalId = null;
    let revokedLocationState = null;
    let accessCheckFailedState = null;
    let accessRetrying = false;
    let cartCurrency = null;
    let currencyConflict = null;
    let searchQuery = '';
    let cart = [];
    let paymentMethod = 'card';
    let deliveryMode = 'qr';
    let issuing = false;
    let idempotencyKey = null;
    let idempotencyFingerprint = null;
    let idempotencyPurchaseIso = null;
    let pendingOp = null;
    let recoveringPending = false;
    let pendingNotFoundOnce = false;
    let pendingCancelArmed = false;
    const resolvedPendingKeys = new Set();
    let lastIssued = null;
    let issuedAnyInSession = false;

    const tr = (key, fallbackRu, fallbackEn) => {
        const t = bizT();
        if (t && t[key]) return t[key];
        return bizLang() === 'ru' ? fallbackRu : fallbackEn;
    };

    function getCurrentUserId() {
        return panelState.currentUserId ? String(panelState.currentUserId) : null;
    }

    function isPendingBlocked() {
        return Boolean(pendingOp);
    }

    function isCurrencyBlocked() {
        return Boolean(currencyConflict);
    }

    function fmtCartMoney(amount) {
        const curr = cartCurrency || resolveInitialCartCurrency(panelState.currentShop?.currency);
        return formatMoneyInCurrency(amount, curr, bizLang());
    }

    function syncCurrencyGuardUI() {
        const active = Boolean(currencyConflict);
        currencyWarnEl?.classList.toggle('is-hidden', !active);
        if (!active) {
            if (currencyWarnMsgEl) currencyWarnMsgEl.textContent = '';
            currencyCancelClearBtn?.classList.add('is-hidden');
            return;
        }
        const tLookup = (key, params) => (window.t ? window.t(key, params) : key);
        const msg = currencyConflict.refreshFailed
            ? (tLookup('biz_currency_profile_refresh_failed') || tr('biz_currency_profile_refresh_failed', 'Не удалось обновить валюту бизнеса. Повторите попытку перед выдачей.', "Couldn't refresh the business currency right now. Try again before issuing."))
            : buildCurrencyConflictMessage(tLookup, {
                fromCurrency: currencyConflict.fromCurrency,
                toCurrency: currencyConflict.toCurrency,
                legacyUnknown: currencyConflict.legacyUnknown,
            });
        if (currencyWarnMsgEl) currencyWarnMsgEl.textContent = msg;
        if (currencyReviewBtn) {
            currencyReviewBtn.textContent = currencyConflict.reviewingPrices
                ? tLookup('biz_currency_confirm_prices_btn', { to: currencyConflict.toCurrency })
                : tLookup('biz_currency_review_prices_btn');
        }
        if (currencyClearBtn) {
            currencyClearBtn.textContent = currencyConflict.confirmClear
                ? tLookup('biz_currency_clear_confirm_btn')
                : tLookup('qpos_clear_cart_btn');
        }
        currencyCancelClearBtn?.classList.toggle('is-hidden', !currencyConflict.confirmClear);
        if (currencyCancelClearBtn) {
            currencyCancelClearBtn.textContent = tLookup('biz_currency_clear_cancel_btn');
        }
    }

    function checkQuickPosCurrencyState() {
        if (!panelState.currentShop) return false;
        if (cart.length === 0) {
            if (!pendingOp) cartCurrency = null;
            currencyConflict = null;
            syncCurrencyGuardUI();
            return false;
        }
        if (!cartCurrency) {
            cartCurrency = resolveInitialCartCurrency(panelState.currentShop.currency);
        }
        const evalRes = evaluateCartCurrencyConflict({
            cartCurrency,
            shopCurrency: panelState.currentShop.currency,
            hasItems: cart.length > 0,
            hasMonetary: hasMonetaryValues(cart),
        });
        if (evalRes.conflict) {
            const same = currencyConflict
                && currencyConflict.fromCurrency === evalRes.fromCurrency
                && currencyConflict.toCurrency === evalRes.toCurrency;
            if (!same) {
                currencyConflict = {
                    fromCurrency: evalRes.fromCurrency,
                    toCurrency: evalRes.toCurrency,
                    legacyUnknown: false,
                    reviewingPrices: false,
                    confirmClear: false,
                    refreshFailed: false,
                };
            }
            if (previewModal && !previewModal.classList.contains('is-hidden')) {
                closePreviewModal({ instant: true });
            }
            syncCurrencyGuardUI();
            return true;
        }
        if (currencyConflict && !currencyConflict.reviewingPrices) {
            currencyConflict = null;
            syncCurrencyGuardUI();
        }
        return Boolean(currencyConflict);
    }

    async function handleQuickPosServerCurrencyMismatch(shopId, receivedCurr, expectedCurrFromServer) {
        const refreshed = await refreshShopCurrencyFromServer(client, shopId);
        if (String(panelState.currentShop?.id || '') !== String(shopId)) return; // stale response
        const nextShopCurr = refreshed.currency
            || normalizeCartCurrency(expectedCurrFromServer)
            || resolveInitialCartCurrency(panelState.currentShop?.currency);
        if (nextShopCurr && panelState.currentShop) {
            panelState.currentShop.currency = nextShopCurr;
            if (refreshed.country) panelState.currentShop.country = refreshed.country;
        }
        const fromCurr = normalizeCartCurrency(receivedCurr) || cartCurrency || null;
        if (fromCurr) cartCurrency = fromCurr;
        currencyConflict = {
            fromCurrency: fromCurr,
            toCurrency: nextShopCurr,
            legacyUnknown: !fromCurr,
            reviewingPrices: false,
            confirmClear: false,
            refreshFailed: !refreshed.ok && !normalizeCartCurrency(expectedCurrFromServer),
        };
        renderCart();
        const tLookup = (key, params) => (window.t ? window.t(key, params) : key);
        window.showToast(
            currencyConflict.refreshFailed
                ? tLookup('biz_currency_profile_refresh_failed')
                : buildCurrencyConflictMessage(tLookup, {
                    fromCurrency: currencyConflict.fromCurrency,
                    toCurrency: currencyConflict.toCurrency,
                    legacyUnknown: currencyConflict.legacyUnknown,
                }),
            'warning'
        );
    }

    currencyReviewBtn?.addEventListener('click', () => {
        if (!currencyConflict) return;
        currencyConflict.confirmClear = false;
        if (!currencyConflict.reviewingPrices) {
            currencyConflict.reviewingPrices = true;
            cartCurrency = currencyConflict.toCurrency;
            renderCart();
            return;
        }
        cartCurrency = currencyConflict.toCurrency;
        currencyConflict = null;
        idempotencyKey = null;
        idempotencyFingerprint = null;
        idempotencyPurchaseIso = null;
        renderCart();
    });

    currencyClearBtn?.addEventListener('click', () => {
        if (!currencyConflict) return;
        if (!currencyConflict.confirmClear) {
            currencyConflict.confirmClear = true;
            syncCurrencyGuardUI();
            return;
        }
        currencyConflict = null;
        cartCurrency = null;
        resetForNextCustomer();
        renderCart();
    });

    currencyCancelClearBtn?.addEventListener('click', () => {
        if (!currencyConflict) return;
        currencyConflict.confirmClear = false;
        syncCurrencyGuardUI();
    });

    window.addEventListener('business-shop-updated', () => {
        if (!panelState.currentShop) return;
        checkQuickPosCurrencyState();
        if (viewEl?.classList.contains('is-active')) {
            renderTiles();
            renderCart();
        }
    });

    window.addEventListener('business-lang-changed', () => {
        if (currencyConflict) syncCurrencyGuardUI();
    });

    function notifyPendingBlocked() {
        window.showToast(
            tr(
                'qpos_pending_blocked_edit',
                'Сначала проверьте статус предыдущего чека перед новой выдачей',
                'Check the status of your previous receipt before making changes'
            ),
            'warning'
        );
        pendingCheckBtn?.focus();
    }

    function syncPendingRecoveryUI() {
        if (!pendingRecoveryEl) return;
        if (!pendingOp) {
            pendingRecoveryEl.classList.add('is-hidden');
            if (pendingCancelBtn) {
                pendingCancelBtn.classList.add('is-hidden');
                pendingCancelBtn.classList.remove('is-danger');
                pendingCancelBtn.disabled = false;
            }
            if (pendingCheckBtn) pendingCheckBtn.disabled = false;
            if (pendingHistoryBtn) pendingHistoryBtn.disabled = false;
            return;
        }

        pendingRecoveryEl.classList.remove('is-hidden');
        if (pendingRecoveryTitleEl) {
            pendingRecoveryTitleEl.textContent = tr(
                'qpos_pending_title',
                'Предыдущий чек требует подтверждения',
                'Previous receipt needs confirmation'
            );
        }
        if (pendingRecoveryDescEl) {
            pendingRecoveryDescEl.textContent = pendingNotFoundOnce
                ? tr(
                    'qpos_pending_not_found_desc',
                    'Чек пока не найден на сервере. Проверьте ещё раз, откройте историю или отмените незавершённую попытку.',
                    "We couldn't find this receipt on the server yet. Check again, view history, or cancel the pending attempt."
                )
                : tr(
                    'qpos_pending_desc',
                    'Не удалось подтвердить, был ли выписан прошлый чек. Проверьте его статус перед новой выдачей.',
                    "We couldn't confirm whether your last receipt was issued. Check its status before issuing another one."
                );
        }
        if (pendingRecoveryMetaEl) {
            const parts = [];
            if (pendingOp.grossTotal > 0) parts.push(fmtMoney(pendingOp.grossTotal));
            if (pendingOp.itemCount > 0) {
                const countTxt = bizLang() === 'ru' ? `${pendingOp.itemCount} поз.` : `${pendingOp.itemCount} ${pendingOp.itemCount === 1 ? 'item' : 'items'}`;
                parts.push(countTxt);
            }
            pendingRecoveryMetaEl.textContent = parts.join(' · ');
            pendingRecoveryMetaEl.classList.toggle('is-hidden', parts.length === 0);
        }
        if (pendingCheckBtn) {
            pendingCheckBtn.disabled = recoveringPending || issuing;
            pendingCheckBtn.textContent = recoveringPending
                ? tr('qpos_pending_checking', 'Проверяем…', 'Checking…')
                : tr('qpos_pending_check_btn', 'Проверить статус чека', 'Check receipt status');
        }
        if (pendingHistoryBtn) {
            pendingHistoryBtn.disabled = recoveringPending || issuing;
            pendingHistoryBtn.textContent = tr('qpos_pending_history_btn', 'Открыть историю чеков', 'View receipt history');
        }
        if (pendingCancelBtn) {
            pendingCancelBtn.classList.toggle('is-hidden', !pendingNotFoundOnce);
            pendingCancelBtn.classList.toggle('is-danger', pendingCancelArmed);
            pendingCancelBtn.disabled = recoveringPending || issuing;
            pendingCancelBtn.textContent = pendingCancelArmed
                ? tr('qpos_pending_cancel_confirm', 'Подтвердить отмену', 'Confirm cancellation')
                : tr('qpos_pending_cancel_btn', 'Отменить попытку', 'Cancel pending receipt');
        }
    }

    function computeCurrentCartFingerprint() {
        if (!panelState.currentShop || cart.length === 0) return null;
        const locId = getEffectiveLocationId();
        const selectedPosId = getEffectiveTerminalId(locId);
        const posTerm = selectedPosId
            ? (panelState.currentTerminals || []).find((x) => String(x.id) === String(selectedPosId) && x.is_active !== false) || null
            : null;
        const email = deliveryMode === 'email'
            ? String(emailInput?.value || '').trim().toLowerCase()
            : null;
        const calc = calculateReceipt(cart.map((it) => toMoneyLineInput(it)));
        return hashQuickPosFingerprint({
            shop_id: panelState.currentShop.id,
            ...(locId ? { location_id: locId } : {}),
            payment_method: paymentMethod,
            pos_terminal_id: posTerm ? posTerm.id : null,
            items: cart.map((it, idx) => {
                const line = calc.items[idx];
                return {
                    item_name: it.itemName,
                    item_kind: it.itemKind || 'product',
                    ...(it.sku && it.sku.trim() ? { sku: it.sku.trim().slice(0, 80) } : {}),
                    ...(it.serialNumber && it.serialNumber.trim() ? { serial_number: it.serialNumber.trim() } : {}),
                    qty: line.qty,
                    unit_price: line.unitPrice,
                    ...(line.priceInclVat ? { price_incl_vat: true, entered_price: line.enteredPrice } : {}),
                    vat_rate: line.vatRate,
                    warranty_months: it.warrantyMonths,
                    warranty_days: it.warrantyDays,
                    discount: line.discount,
                    category: it.category || 'other',
                };
            }),
            ...(email ? { customer_email: email } : { walk_in: true }),
        });
    }

    function hydratePendingOp({ fromCrossTabEvent = false } = {}) {
        const uid = getCurrentUserId();
        const sid = panelState.currentShop?.id ? String(panelState.currentShop.id) : null;
        if (!uid || !sid) {
            pendingOp = null;
            syncPendingRecoveryUI();
            return;
        }

        if (fromCrossTabEvent && pendingOp?.idempotencyKey) {
            const reconciled = reconcileQuickPosCrossTabState({
                userId: uid,
                shopId: sid,
                currentPending: pendingOp,
                currentCartFingerprint: computeCurrentCartFingerprint(),
                ignoredKeys: resolvedPendingKeys,
            });

            if (reconciled.action === 'resolved_issued') {
                resolvedPendingKeys.add(reconciled.idempotencyKey);
                pendingOp = reconciled.pending;
                pendingNotFoundOnce = false;
                pendingCancelArmed = false;
                if (reconciled.shouldClearCart) {
                    closePreviewModal({ instant: true });
                    cart = [];
                    lastIssued = null;
                    if (emailInput) emailInput.value = '';
                    syncEmailClear();
                    deliveryMode = 'qr';
                    syncDeliveryUI();
                    if (checkQuickPosCurrencyState()) {
            currencyReviewBtn?.focus();
            return;
        }

        setMobileSheetOpen(false);
                    syncTileBadges();
                }
                if (pendingOp) {
                    idempotencyKey = pendingOp.idempotencyKey;
                    idempotencyFingerprint = pendingOp.fingerprint || null;
                    idempotencyPurchaseIso = pendingOp.purchaseDate || null;
                } else {
                    idempotencyKey = null;
                    idempotencyFingerprint = null;
                    idempotencyPurchaseIso = null;
                }
                syncPendingRecoveryUI();
                const rcpLabel = reconciled.receiptNumber ? ` #RCP-${reconciled.receiptNumber}` : '';
                window.showToast(
                    tr(
                        'qpos_pending_issued_other_tab',
                        'Чек{num} уже выписан в другой вкладке',
                        'Receipt{num} was already issued in another tab'
                    ).replace('{num}', rcpLabel),
                    'success'
                );
                if (typeof refreshAfterIssue === 'function') {
                    void refreshAfterIssue();
                }
                return;
            }

            if (reconciled.action === 'resolved_cancelled') {
                resolvedPendingKeys.add(reconciled.idempotencyKey);
                pendingOp = reconciled.pending;
                pendingNotFoundOnce = false;
                pendingCancelArmed = false;
                if (pendingOp) {
                    idempotencyKey = pendingOp.idempotencyKey;
                    idempotencyFingerprint = pendingOp.fingerprint || null;
                    idempotencyPurchaseIso = pendingOp.purchaseDate || null;
                } else {
                    idempotencyKey = null;
                    idempotencyFingerprint = null;
                    idempotencyPurchaseIso = null;
                }
                // Preserve cart items on cancellation so cashier can safely edit/re-issue
                syncPendingRecoveryUI();
                return;
            }

            if (reconciled.action === 'keep_locked_unknown' || reconciled.action === 'keep_pending') {
                pendingOp = reconciled.pending;
                syncPendingRecoveryUI();
                return;
            }
        }

        const loaded = loadQuickPosPending(uid, sid, undefined, { ignoredKeys: resolvedPendingKeys });
        const changedKey = loaded?.idempotencyKey !== pendingOp?.idempotencyKey;
        pendingOp = loaded;
        if (loaded) {
            idempotencyKey = loaded.idempotencyKey;
            idempotencyFingerprint = loaded.fingerprint || null;
            idempotencyPurchaseIso = loaded.purchaseDate || null;
        } else if (changedKey) {
            idempotencyKey = null;
            idempotencyFingerprint = null;
            idempotencyPurchaseIso = null;
        }
        if (changedKey) {
            pendingNotFoundOnce = false;
            pendingCancelArmed = false;
        }
        syncPendingRecoveryUI();
    }

    function clearPendingOpState(opUserId = null, opShopId = null, opIdempotencyKey = null, resolutionMeta = null) {
        const uid = opUserId ? String(opUserId) : getCurrentUserId();
        const sid = opShopId ? String(opShopId) : (panelState.currentShop?.id ? String(panelState.currentShop.id) : activeShopId);
        const keyToClear = opIdempotencyKey || pendingOp?.idempotencyKey || idempotencyKey;
        if (keyToClear) resolvedPendingKeys.add(String(keyToClear));
        // Write confirmed resolution BEFORE deleting pending key so sibling tabs
        // immediately observe the exact outcome ('issued' vs 'cancelled') on the storage event.
        if (uid && sid && keyToClear && resolutionMeta?.outcome) {
            saveQuickPosResolution({
                userId: uid,
                shopId: sid,
                idempotencyKey: keyToClear,
                outcome: resolutionMeta.outcome,
                fingerprint: resolutionMeta.fingerprint || pendingOp?.fingerprint || idempotencyFingerprint || '',
                receiptId: resolutionMeta.receiptId || null,
                receiptNumber: resolutionMeta.receiptNumber ?? null,
            });
        }
        if (uid && sid && keyToClear) {
            clearQuickPosPending(uid, sid, keyToClear);
        }
        // Only clear in-memory active state if it belongs to this exact operation (or no other op is pending).
        if (!keyToClear || !pendingOp || pendingOp.idempotencyKey === keyToClear) {
            pendingOp = null;
            pendingNotFoundOnce = false;
            pendingCancelArmed = false;
            if (!idempotencyKey || !keyToClear || idempotencyKey === keyToClear) {
                idempotencyKey = null;
                idempotencyFingerprint = null;
                idempotencyPurchaseIso = null;
            }
            // Re-hydrate in case another tab left a different pending operation for this shop
            hydratePendingOp();
        } else {
            syncPendingRecoveryUI();
        }
    }

    async function handleCheckPendingStatus() {
        if (!pendingOp || recoveringPending || issuing || !panelState.currentShop) return;
        const targetPending = { ...pendingOp };
        const opUserId = targetPending.userId || getCurrentUserId();
        const opShopId = targetPending.shopId || String(panelState.currentShop.id);
        const opKey = targetPending.idempotencyKey;
        const isSameContext = () => String(getCurrentUserId() || '') === String(opUserId)
            && String(panelState.currentShop?.id || '') === String(opShopId);
        const snapshotShop = { ...panelState.currentShop };
        const snapshotLoc = targetPending.locationId
            ? (panelState.currentLocations || []).find((l) => String(l.id) === String(targetPending.locationId)) || null
            : null;

        recoveringPending = true;
        pendingCancelArmed = false;
        syncPendingRecoveryUI();

        try {
            const res = await checkQuickPosPendingStatus(client, targetPending, {
                shop: snapshotShop,
                location: snapshotLoc,
            });
            if (res.state === 'found' && res.receipt) {
                clearPendingOpState(opUserId, opShopId, opKey, {
                    outcome: 'issued',
                    fingerprint: targetPending.fingerprint || '',
                    receiptId: res.receipt.id,
                    receiptNumber: res.receipt.receipt_number,
                });
                if (!isSameContext()) return;
                haptic('success');
                issuedAnyInSession = true;
                closePreviewModal({ instant: true });
                const curFp = computeCurrentCartFingerprint();
                if (!curFp || !targetPending.fingerprint || curFp === targetPending.fingerprint) {
                    resetForNextCustomer();
                }
                window.showToast(
                    tr('qpos_pending_recovered', 'Предыдущий чек найден и открыт', 'Previous receipt found and opened'),
                    'success'
                );
                if (typeof openShareReceiptQrModal === 'function') {
                    openShareReceiptQrModal(res.receipt);
                }
                if (typeof refreshAfterIssue === 'function') {
                    void refreshAfterIssue();
                }
                return;
            }
            if (!isSameContext()) return;
            if (res.state === 'not_found') {
                pendingNotFoundOnce = true;
                window.showToast(
                    tr(
                        'qpos_pending_not_found_toast',
                        'Чек пока не найден. Вы можете проверить ещё раз или отменить попытку.',
                        'Receipt not found yet. You can check again or cancel the pending attempt.'
                    ),
                    'warning'
                );
                return;
            }
            if (res.state === 'forbidden') {
                window.showToast(
                    tr('qpos_err_access_revoked', 'Доступ к этой точке отозван', 'Access to this location has been revoked'),
                    'error'
                );
                return;
            }
            window.showToast(
                tr(
                    'qpos_pending_check_failed',
                    'Не удалось проверить статус чека. Проверьте соединение и повторите.',
                    "Couldn't check receipt status. Check your connection and try again."
                ),
                'warning'
            );
        } finally {
            recoveringPending = false;
            syncPendingRecoveryUI();
            renderCart();
        }
    }

    async function handleCancelPendingAttempt() {
        if (!pendingOp || recoveringPending || issuing || !panelState.currentShop) return;
        if (!pendingCancelArmed) {
            pendingCancelArmed = true;
            syncPendingRecoveryUI();
            return;
        }
        const targetPending = { ...pendingOp };
        const opUserId = targetPending.userId || getCurrentUserId();
        const opShopId = targetPending.shopId || String(panelState.currentShop.id);
        const opKey = targetPending.idempotencyKey;
        const isSameContext = () => String(getCurrentUserId() || '') === String(opUserId)
            && String(panelState.currentShop?.id || '') === String(opShopId);
        const snapshotShop = { ...panelState.currentShop };
        const snapshotLoc = targetPending.locationId
            ? (panelState.currentLocations || []).find((l) => String(l.id) === String(targetPending.locationId)) || null
            : null;

        recoveringPending = true;
        syncPendingRecoveryUI();

        try {
            const res = await cancelQuickPosPendingAttempt(client, targetPending, {
                shop: snapshotShop,
                location: snapshotLoc,
            });
            if (res.state === 'cancelled') {
                clearPendingOpState(opUserId, opShopId, opKey, {
                    outcome: 'cancelled',
                    fingerprint: targetPending.fingerprint || '',
                });
                if (!isSameContext()) return;
                window.showToast(
                    window.t('issue_pending_cancelled') || tr('qpos_pending_cancelled', 'Незавершённая выдача отменена', 'Pending receipt cancelled'),
                    'success'
                );
                return;
            }
            if (res.state === 'found' && res.receipt) {
                clearPendingOpState(opUserId, opShopId, opKey, {
                    outcome: 'issued',
                    fingerprint: targetPending.fingerprint || '',
                    receiptId: res.receipt.id,
                    receiptNumber: res.receipt.receipt_number,
                });
                if (!isSameContext()) return;
                haptic('success');
                issuedAnyInSession = true;
                closePreviewModal({ instant: true });
                const curFp = computeCurrentCartFingerprint();
                if (!curFp || !targetPending.fingerprint || curFp === targetPending.fingerprint) {
                    resetForNextCustomer();
                }
                window.showToast(
                    tr('qpos_pending_recovered', 'Предыдущий чек найден и открыт', 'Previous receipt found and opened'),
                    'success'
                );
                if (typeof openShareReceiptQrModal === 'function') {
                    openShareReceiptQrModal(res.receipt);
                }
                if (typeof refreshAfterIssue === 'function') {
                    void refreshAfterIssue();
                }
                return;
            }
            if (!isSameContext()) return;
            if (res.state === 'forbidden') {
                pendingCancelArmed = false;
                window.showToast(
                    tr('qpos_err_access_revoked', 'Доступ к этой точке отозван', 'Access to this location has been revoked'),
                    'error'
                );
                return;
            }
            pendingCancelArmed = false;
            window.showToast(
                window.t('issue_pending_cancel_failed') || tr(
                    'qpos_pending_cancel_failed',
                    'Не удалось подтвердить отмену. Проверьте статус чека ещё раз.',
                    "Couldn't confirm cancellation. Please check receipt status again."
                ),
                'warning'
            );
        } finally {
            recoveringPending = false;
            syncPendingRecoveryUI();
            renderCart();
        }
    }

    function genIdempotencyKey() {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
            return crypto.randomUUID();
        }
        return `qpos_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
    }

    function getDefaultVatRate() {
        const raw = Number(panelState.currentShop?.default_vat_rate);
        return Number.isFinite(raw) && raw >= 0 ? raw : 0;
    }

    function getEffectiveLocationId() {
        if (revokedLocationState) return null;
        const locs = Array.isArray(panelState.currentLocations) ? panelState.currentLocations : [];
        if (selectedLocationId && locs.some((l) => String(l.id) === String(selectedLocationId))) {
            return selectedLocationId;
        }
        return panelState.issuingLocationId || panelState.activeLocationId || locs.find((l) => l.is_default)?.id || locs[0]?.id || null;
    }

    function isAccessBlocked() {
        return Boolean(revokedLocationState) || Boolean(accessCheckFailedState);
    }

    function syncAccessGuardUI() {
        if (!accessWarnEl) return;
        const show = isAccessBlocked();
        accessWarnEl.classList.toggle('is-hidden', !show);
        if (!show) return;

        if (accessCheckFailedState) {
            if (accessWarnMsgEl) {
                accessWarnMsgEl.textContent = window.t?.('biz_access_check_failed')
                    || tr(
                        'biz_access_check_failed',
                        'Не удалось проверить права доступа. Повторите проверку доступа перед выпиской.',
                        "Couldn't verify your access right now. Retry access check before issuing."
                    );
            }
            if (accessRetryBtn) {
                accessRetryBtn.textContent = window.t?.('biz_retry_access_check_btn')
                    || tr('biz_retry_access_check_btn', 'Повторить проверку доступа', 'Retry access check');
                accessRetryBtn.classList.remove('is-hidden');
                accessRetryBtn.disabled = accessRetrying;
            }
            accessClearCartBtn?.classList.add('is-hidden');
            return;
        }

        const locs = Array.isArray(panelState.currentLocations) ? panelState.currentLocations : [];
        const locName = String(revokedLocationState?.name || '').trim();
        const isArchived = revokedLocationState?.reason === 'archived';
        if (accessWarnMsgEl) {
            const warning = resolveRevokedLocationWarning({
                name: locName,
                reason: isArchived ? 'archived' : 'revoked',
                hasAvailableLocations: locs.length > 0,
            });
            const tpl = warning.params ? window.t?.(warning.key, warning.params) : window.t?.(warning.key);
            if (tpl && tpl !== warning.key) {
                accessWarnMsgEl.textContent = tpl;
            } else if (locs.length === 0) {
                accessWarnMsgEl.textContent = locName
                    ? (bizLang() === 'ru'
                        ? `Доступ к точке «${locName}» отозван, доступных точек больше нет.`
                        : `Access to ${locName} was revoked and no available locations remain.`)
                    : (bizLang() === 'ru'
                        ? 'Доступ к выбранной точке отозван, доступных точек больше нет.'
                        : 'Access to the selected location was revoked and no available locations remain.');
            } else if (isArchived) {
                accessWarnMsgEl.textContent = locName
                    ? (bizLang() === 'ru'
                        ? `Точка «${locName}» архивирована. Выдача заблокирована, корзина сохранена. Очистите корзину или переключитесь на доступную точку.`
                        : `${locName} was archived. Issuing is blocked and your cart is kept. Clear the cart or switch to an available location.`)
                    : (bizLang() === 'ru'
                        ? 'Выбранная точка архивирована. Выдача заблокирована, корзина сохранена. Очистите корзину или переключитесь на доступную точку.'
                        : 'The selected location was archived. Issuing is blocked and your cart is kept. Clear the cart or switch to an available location.');
            } else {
                accessWarnMsgEl.textContent = locName
                    ? (bizLang() === 'ru'
                        ? `Доступ к точке «${locName}» отозван. Выдача заблокирована, корзина сохранена. Очистите корзину или переключитесь на доступную точку.`
                        : `Access to ${locName} was revoked. Issuing is blocked and your cart is kept. Clear the cart or switch to an available location.`)
                    : (bizLang() === 'ru'
                        ? 'Доступ к выбранной точке отозван. Выдача заблокирована, корзина сохранена. Очистите корзину или переключитесь на доступную точку.'
                        : 'Access to the selected location was revoked. Issuing is blocked and your cart is kept. Clear the cart or switch to an available location.');
            }
        }
        if (accessRetryBtn) {
            accessRetryBtn.textContent = window.t?.('biz_retry_access_check_btn')
                || tr('biz_retry_access_check_btn', 'Повторить проверку доступа', 'Retry access check');
            accessRetryBtn.classList.toggle('is-hidden', locs.length > 0);
            accessRetryBtn.disabled = accessRetrying;
        }
        if (accessClearCartBtn) {
            accessClearCartBtn.textContent = window.t?.('qpos_clear_cart_btn')
                || tr('qpos_clear_cart_btn', 'Очистить корзину', 'Clear cart');
            accessClearCartBtn.classList.toggle('is-hidden', cart.length === 0);
        }
    }

    accessRetryBtn?.addEventListener('click', async () => {
        if (accessRetrying || typeof panelState.verifyAndSyncBusinessAccess !== 'function') return;
        const targetShopId = accessCheckFailedState?.shopId || panelState.currentShop?.id || null;
        const targetLocId = accessCheckFailedState?.locationId || revokedLocationState?.id || null;
        const targetLocName = String(
            accessCheckFailedState?.locationName
            || revokedLocationState?.name
            || (panelState.currentLocations || []).find((l) => String(l.id) === String(targetLocId || ''))?.name
            || ''
        ).trim();
        const targetCode = accessCheckFailedState?.code || '';
        accessRetrying = true;
        syncAccessGuardUI();
        try {
            const res = await panelState.verifyAndSyncBusinessAccess({
                shopId: targetShopId,
                locationId: targetLocId,
            });
            if (res.status === 'access_revoked') {
                accessCheckFailedState = null;
                revokedLocationState = null;
                window.showToast(
                    window.t?.('biz_access_suspended_or_revoked')
                        || tr('biz_access_suspended_or_revoked', 'Ваш доступ к этому магазину приостановлен или отозван.', 'Your access to this business has been suspended or revoked.'),
                    'error'
                );
            } else if (res.status === 'location_revoked') {
                accessCheckFailedState = null;
                revokedLocationState = {
                    id: String(targetLocId || ''),
                    name: targetLocName || String(revokedLocationState?.name || '').trim(),
                    reason: targetCode.includes('location_archived') ? 'archived' : (revokedLocationState?.reason || 'revoked'),
                };
                selectedLocationId = null;
                selectedTerminalId = null;
            } else if (res.status === 'active') {
                accessCheckFailedState = null;
                revokedLocationState = null;
            } else {
                window.showToast(
                    window.t?.('biz_access_check_failed')
                        || tr('biz_access_check_failed', 'Не удалось проверить права доступа. Повторите проверку доступа перед выпиской.', "Couldn't verify your access right now. Retry access check before issuing."),
                    'warning'
                );
            }
        } finally {
            accessRetrying = false;
            syncTopBar();
            renderCart();
        }
    });

    accessClearCartBtn?.addEventListener('click', () => {
        if (issuing) return;
        const locs = Array.isArray(panelState.currentLocations) ? panelState.currentLocations : [];
        if (locs.length > 0) {
            revokedLocationState = null;
            selectedLocationId = null;
            selectedTerminalId = null;
        }
        resetForNextCustomer();
        cartLocationId = getEffectiveLocationId();
        syncTopBar();
        renderCart();
    });

    function getEffectiveTerminalId(locId) {
        const savedRaw = typeof panelState.getSavedPosTerminalId === 'function'
            ? panelState.getSavedPosTerminalId(locId)
            : '';
        return resolveEffectiveTerminalId({
            terminals: panelState.currentTerminals,
            locationId: locId,
            selectedTerminalId,
            savedRaw,
        });
    }

    function closeQposSwitchers() {
        [locSwitcherMenu, posMenu].forEach((menu) => {
            if (!menu) return;
            menu.classList.add('is-hidden');
            const wrap = menu.parentElement;
            wrap?.classList.remove('is-open');
            wrap?.querySelector('.biz-switcher-trigger')?.setAttribute('aria-expanded', 'false');
        });
    }

    function bindQposSwitcher(btn, menu) {
        if (!btn || !menu || btn.dataset.qposBound) return;
        btn.dataset.qposBound = '1';
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const willOpen = menu.classList.contains('is-hidden');
            closeQposSwitchers();
            if (willOpen) {
                menu.classList.remove('is-hidden');
                btn.setAttribute('aria-expanded', 'true');
                btn.parentElement?.classList.add('is-open');
            }
        });
    }

    function renderQposSwitcherMenu({ labelEl, menu, items, activeValue, onSelect }) {
        if (!labelEl || !menu) return;
        const active = items.find((it) => String(it.value) === String(activeValue)) || items[0];
        labelEl.textContent = active ? active.label : '—';
        menu.replaceChildren();
        for (const it of items) {
            const isSelected = String(it.value) === String(activeValue);
            const optBtn = document.createElement('button');
            optBtn.type = 'button';
            optBtn.className = 'biz-switcher-option' + (isSelected ? ' is-selected' : '');
            optBtn.setAttribute('role', 'option');
            optBtn.setAttribute('aria-selected', String(isSelected));
            optBtn.innerHTML = `<span class="biz-switcher-option-text">${escapeHtml(it.label)}</span>`
                + (it.meta ? `<span class="biz-switcher-option-meta">${escapeHtml(it.meta)}</span>` : '')
                + `<span class="biz-switcher-option-check" aria-hidden="true">${isSelected ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>' : ''}</span>`;
            optBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                closeQposSwitchers();
                if (!isSelected) onSelect(it.value);
            });
            menu.appendChild(optBtn);
        }
    }

    function isTerminalsBlocked() {
        return Boolean(panelState.terminalsLoading)
            || (Boolean(panelState.terminalsLoadFailed) && !Boolean(panelState.allowIssueWithoutTerminal));
    }

    function syncTerminalsGuardUI() {
        if (!terminalsWarnEl) return;
        const showWarn = Boolean(panelState.terminalsLoadFailed) && !Boolean(panelState.allowIssueWithoutTerminal);
        terminalsWarnEl.classList.toggle('is-hidden', !showWarn);
        if (!showWarn) return;
        const isRu = bizLang() === 'ru';
        if (terminalsWarnMsgEl) {
            terminalsWarnMsgEl.textContent = isRu ? 'Не удалось загрузить кассы' : 'Failed to load cash registers';
        }
        if (retryTerminalsBtn) {
            retryTerminalsBtn.textContent = isRu ? 'Повторить' : 'Retry';
            retryTerminalsBtn.disabled = Boolean(panelState.terminalsLoading);
        }
        if (allowNoTerminalBtn) {
            allowNoTerminalBtn.textContent = isRu ? 'Продолжить без кассы' : 'Continue without register';
        }
    }

    retryTerminalsBtn?.addEventListener('click', async () => {
        if (typeof panelState.reloadTerminals !== 'function') return;
        retryTerminalsBtn.disabled = true;
        await panelState.reloadTerminals();
        syncTopBar();
        renderCart();
    });

    allowNoTerminalBtn?.addEventListener('click', () => {
        panelState.allowIssueWithoutTerminal = true;
        syncTerminalsGuardUI();
        renderCart();
    });

    function getVisibleTerminalsForLocation(locId) {
        return filterLocationTerminals(panelState.currentTerminals, locId);
    }

    function setCustomFormOpen(open) {
        if (!customCollapse) return;
        customCollapse.classList.toggle('is-collapsed', !open);
        customCollapse.inert = !open;
        toggleCustomBtn?.classList.toggle('is-active', open);
        toggleCustomBtn?.setAttribute('aria-expanded', open ? 'true' : 'false');
    }

    function syncEmailClear() {
        if (!emailClearBtn || !emailInput) return;
        emailClearBtn.classList.toggle('is-hidden', !emailInput.value);
    }

    function syncTopBar() {
        bindQposSwitcher(locSwitcherBtn, locSwitcherMenu);
        bindQposSwitcher(posBtn, posMenu);

        const locs = Array.isArray(panelState.currentLocations) ? panelState.currentLocations : [];
        const effLocId = getEffectiveLocationId();
        selectedLocationId = revokedLocationState ? null : effLocId;

        const showLocSwitcher = (locs.length >= 2 || (Boolean(revokedLocationState) && locs.length >= 1))
            && locSwitcherWrap && locSwitcherLabel && locSwitcherMenu;
        if (showLocSwitcher) {
            locStaticPill?.classList.add('is-hidden');
            locSwitcherWrap.classList.remove('is-hidden');
            const items = locs.map((loc) => ({
                value: loc.id,
                label: loc.name || 'Main',
                meta: loc.receipt_prefix || '',
            }));
            renderQposSwitcherMenu({
                labelEl: locSwitcherLabel,
                menu: locSwitcherMenu,
                items,
                activeValue: revokedLocationState ? '' : (effLocId || ''),
                onSelect: async (val) => {
                    if (issuing) return;
                    if (cart.length > 0 && (Boolean(revokedLocationState) || String(val) !== String(selectedLocationId || ''))) {
                        const prevLoc = revokedLocationState
                            ? { name: revokedLocationState.name }
                            : locs.find((l) => String(l.id) === String(selectedLocationId || ''));
                        const prevName = prevLoc?.name || tr('qpos_current_loc', 'текущей точке', 'current location');
                        const msg = bizLang() === 'ru'
                            ? `У вас есть незавершённый чек в «${prevName}». Переключение точки очистит корзину.`
                            : `You have an unfinished receipt at "${prevName}". Switching locations will clear it.`;
                        const ok = typeof window.valuonConfirm === 'function'
                            ? await window.valuonConfirm({
                                title: bizLang() === 'ru' ? 'Очистить корзину?' : 'Clear current receipt?',
                                message: msg,
                                confirmLabel: bizLang() === 'ru' ? 'Переключить' : 'Switch location',
                                danger: true,
                            })
                            : (typeof window.confirm === 'function' ? window.confirm(msg) : true);
                        if (!ok) return;
                        revokedLocationState = null;
                        resetForNextCustomer();
                    } else if (revokedLocationState) {
                        revokedLocationState = null;
                    }
                    selectedLocationId = val;
                    selectedTerminalId = null;
                    cartLocationId = val;
                    syncTopBar();
                    renderCart();
                },
            });
            if (revokedLocationState && locSwitcherLabel) {
                locSwitcherLabel.textContent = window.t?.('qpos_loc_unavailable_pill')
                    || tr('qpos_loc_unavailable_pill', 'Точка недоступна', 'Location unavailable');
            }
        } else {
            locSwitcherWrap?.classList.add('is-hidden');
            locStaticPill?.classList.remove('is-hidden');
            if (locBadge) {
                locBadge.textContent = revokedLocationState
                    ? (window.t?.('qpos_loc_unavailable_pill') || tr('qpos_loc_unavailable_pill', 'Точка недоступна', 'Location unavailable'))
                    : (locs[0]?.name || panelState.currentShop?.shop_name || 'Main');
            }
        }

        const terms = getVisibleTerminalsForLocation(effLocId);
        const effTermId = getEffectiveTerminalId(effLocId);
        selectedTerminalId = effTermId;

        if (terms.length >= 1 && posWrap && posLabel && posMenu) {
            posStaticPill?.classList.add('is-hidden');
            posWrap.classList.remove('is-hidden');
            const noRegLabel = tr('pos_no_terminal', 'Без кассы', 'No register');
            const items = [
                { value: '', label: noRegLabel, meta: '' },
                ...terms.map((term) => ({
                    value: String(term.id),
                    label: term.name || term.serial_number,
                    meta: term.name ? term.serial_number : '',
                })),
            ];
            renderQposSwitcherMenu({
                labelEl: posLabel,
                menu: posMenu,
                items,
                activeValue: effTermId || '',
                onSelect: (val) => {
                    selectedTerminalId = val;
                    if (typeof panelState.savePosTerminalId === 'function') {
                        panelState.savePosTerminalId(val, effLocId);
                    }
                    syncTopBar();
                },
            });
        } else {
            posWrap?.classList.add('is-hidden');
            posStaticPill?.classList.add('is-hidden');
        }

        if (staffBadge) {
            const rawRole = String(panelState.currentRole || 'owner').toLowerCase();
            const roleKey = `team_role_${rawRole}`;
            const defaultRoleLabels = bizLang() === 'ru'
                ? { owner: 'Владелец', manager: 'Менеджер', cashier: 'Кассир' }
                : { owner: 'Owner', manager: 'Manager', cashier: 'Cashier' };
            const roleLabel = bizT()[roleKey] || defaultRoleLabels[rawRole] || (rawRole.charAt(0).toUpperCase() + rawRole.slice(1));
            const displayName = panelState.currentMembership?.display_name || roleLabel;
            staffBadge.innerHTML = `<i class="fa-regular fa-user" aria-hidden="true"></i><span>${escapeHtml(displayName)}</span>`;
        }
    }

    function formatWarrantyShort(months, days) {
        const d = Number(days) || 0;
        const m = Number(months) || 0;
        if (d > 0) return bizLang() === 'ru' ? `${d} дн.` : `${d}d`;
        if (m > 0) return bizLang() === 'ru' ? `${m} мес.` : `${m}m`;
        return tr('ledger_no_warranty', 'Без гарантии', 'No warranty');
    }

    function toMoneyLineInput(item) {
        return {
            qty: Math.max(1, Number(item.qty) || 1),
            enteredPrice: item.enteredPrice ?? item.unitPrice,
            unitPrice: item.unitPrice,
            priceInclVat: Boolean(item.priceInclVat),
            vatRate: item.vatRate,
            discount: item.discount ?? 0,
        };
    }

    function calcItemGross(item) {
        return calculateReceiptLine(toMoneyLineInput(item)).grossTotal;
    }

    function calcCartTotals() {
        return calculateReceiptTotals(cart.map((it) => calculateReceiptLine(toMoneyLineInput(it))));
    }

    function calcCartTotal() {
        return calcCartTotals().grossTotal;
    }

    function formatCategoryLabel(cat) {
        if (!cat) return '';
        if (typeof window.getDeviceTypeLabel === 'function') {
            return window.getDeviceTypeLabel(cat, bizLang());
        }
        return cat;
    }

    function renderCategoryChips() {
        if (!catChipsEl) return;
        const products = Array.isArray(panelState.currentShopProducts) ? panelState.currentShopProducts : [];
        const cats = Array.from(new Set(products.map((p) => String(p.category || '').trim()).filter(Boolean)));
        if (cats.length < 2) {
            catChipsEl.classList.add('is-hidden');
            catChipsEl.innerHTML = '';
            selectedCategory = 'all';
            return;
        }
        catChipsEl.classList.remove('is-hidden');
        const allLabel = tr('qpos_all_categories', 'Все', 'All');
        const chips = [{ key: 'all', label: allLabel }, ...cats.map((c) => ({ key: c, label: formatCategoryLabel(c) }))];
        catChipsEl.innerHTML = chips.map((c) => `
            <button type="button" class="qpos-cat-chip${selectedCategory === c.key ? ' is-active' : ''}" data-cat="${escapeHtml(c.key)}">
                ${escapeHtml(c.label)}
            </button>
        `).join('');
        catChipsEl.querySelectorAll('.qpos-cat-chip').forEach((btn) => {
            btn.addEventListener('click', () => {
                selectedCategory = btn.dataset.cat || 'all';
                renderCategoryChips();
                renderTiles();
            });
        });
    }

    function getCartQtyForProduct(productId) {
        return cart
            .filter((it) => it.productId && String(it.productId) === String(productId))
            .reduce((s, it) => s + (Number(it.qty) || 1), 0);
    }

    function renderTiles() {
        if (!tilesGridEl) return;
        const products = Array.isArray(panelState.currentShopProducts) ? panelState.currentShopProducts : [];
        const q = searchQuery.trim().toLowerCase();
        const filtered = products.filter((p) => {
            if (selectedCategory !== 'all' && String(p.category || '').trim() !== selectedCategory) return false;
            if (!q) return true;
            const hay = `${p.name || ''} ${p.sku || ''} ${p.category || ''} ${formatCategoryLabel(p.category)}`.toLowerCase();
            return hay.includes(q);
        });

        if (products.length === 0) {
            tilesGridEl.innerHTML = `
                <div class="qpos-empty-tiles">
                    <span class="qpos-empty-icon"><i class="fa-solid fa-boxes-stacked" aria-hidden="true"></i></span>
                    <p>${escapeHtml(tr('qpos_empty_catalog', 'Каталог пока пуст — добавьте произвольную позицию выше или заполните каталог товаров.', 'Catalog is empty — add a custom item above or add products to your catalog.'))}</p>
                </div>`;
            setCustomFormOpen(true);
            return;
        }

        if (filtered.length === 0) {
            tilesGridEl.innerHTML = `
                <div class="qpos-empty-tiles">
                    <span class="qpos-empty-icon"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i></span>
                    <p>${escapeHtml(tr('qpos_no_matches', 'Ничего не найдено по запросу.', 'No matching items found.'))}</p>
                </div>`;
            return;
        }

        const serviceBadgeLabel = tr('kind_service', 'Услуга', 'Service');
        tilesGridEl.innerHTML = filtered.map((p) => {
            const qtyInCart = getCartQtyForProduct(p.id);
            const isService = p.item_kind === 'service' || String(p.category || '').startsWith('svc_');
            const rawIconCls = typeof getCategoryIconClass === 'function' ? getCategoryIconClass(p.category) : 'fa-box';
            const iconCls = isService && (rawIconCls === 'fa-box' || rawIconCls === 'fa-box-open')
                ? 'fa-screwdriver-wrench'
                : rawIconCls;
            const rawPrice = Number(p.unit_price ?? p.price ?? 0);
            const vatRate = Number.isFinite(Number(p.vat_rate)) ? Number(p.vat_rate) : getDefaultVatRate();
            const inclVat = typeof p.price_incl_vat === 'boolean' ? p.price_incl_vat : Boolean(isPricesInclVat());
            const displayPrice = calculateReceiptLine({
                qty: 1,
                enteredPrice: rawPrice,
                unitPrice: rawPrice,
                priceInclVat: inclVat,
                vatRate,
                discount: 0,
            }).grossTotal;
            const warrantyTxt = formatWarrantyShort(p.warranty_months, p.warranty_days);
            return `
                <button type="button" class="qpos-tile${isService ? ' is-service' : ''}${qtyInCart > 0 ? ' is-in-cart' : ''}" data-product-id="${escapeHtml(p.id)}">
                    ${qtyInCart > 0 ? `<span class="qpos-tile-badge">${qtyInCart}</span>` : ''}
                    <div class="qpos-tile-head">
                        <div class="qpos-tile-icon"><i class="fa-solid ${escapeHtml(iconCls)}" aria-hidden="true"></i></div>
                        ${isService ? `<span class="qpos-tile-kind">${escapeHtml(serviceBadgeLabel)}</span>` : ''}
                    </div>
                    <div class="qpos-tile-name" title="${escapeHtml(p.name || '')}">${escapeHtml(p.name || '')}</div>
                    <div class="qpos-tile-meta">
                        <strong class="qpos-tile-price">${escapeHtml(fmtMoney(displayPrice))}</strong>
                        <span class="qpos-tile-warranty">${escapeHtml(warrantyTxt)}</span>
                    </div>
                </button>`;
        }).join('');

        tilesGridEl.querySelectorAll('.qpos-tile').forEach((btn) => {
            btn.addEventListener('click', () => {
                const pid = btn.dataset.productId;
                const prod = products.find((p) => String(p.id) === String(pid));
                if (!prod) return;
                haptic('light');
                addProductToCart(prod);
            });
        });
    }

    function syncTileBadges(animatedProductId = null) {
        if (!tilesGridEl) return;
        tilesGridEl.querySelectorAll('.qpos-tile').forEach((btn) => {
            const pid = btn.dataset.productId;
            const qtyInCart = getCartQtyForProduct(pid);
            btn.classList.toggle('is-in-cart', qtyInCart > 0);
            let badge = btn.querySelector('.qpos-tile-badge');
            if (qtyInCart > 0) {
                if (!badge) {
                    badge = document.createElement('span');
                    badge.className = 'qpos-tile-badge is-popping';
                    btn.prepend(badge);
                } else if (animatedProductId !== null && String(pid) === String(animatedProductId)) {
                    badge.classList.remove('is-popping');
                    void badge.offsetWidth;
                    badge.classList.add('is-popping');
                }
                badge.textContent = String(qtyInCart);
            } else if (badge) {
                badge.remove();
            }
        });
    }

    function addProductToCart(prod) {
        if (issuing) return;
        if (isPendingBlocked()) {
            notifyPendingBlocked();
            return;
        }
        if (isAccessBlocked()) {
            syncAccessGuardUI();
            return;
        }
        if (lastIssued) resetForNextCustomer();
        const existing = cart.find((it) => it.productId && String(it.productId) === String(prod.id) && !it.serialNumber);
        let animHint = {};
        if (existing) {
            existing.qty += 1;
            animHint = { pulsedKey: existing.key };
        } else {
            const inclVat = typeof prod.price_incl_vat === 'boolean' ? prod.price_incl_vat : Boolean(isPricesInclVat());
            const rawPrice = Number(prod.unit_price ?? prod.price ?? 0);
            const vatRate = Number.isFinite(Number(prod.vat_rate)) ? Number(prod.vat_rate) : getDefaultVatRate();
            const newKey = `p_${prod.id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
            cart.push({
                key: newKey,
                productId: prod.id,
                itemName: String(prod.name || '').trim(),
                itemKind: prod.item_kind === 'service' ? 'service' : 'product',
                sku: String(prod.sku || '').trim().slice(0, 80),
                unitPrice: rawPrice,
                enteredPrice: rawPrice,
                priceInclVat: inclVat,
                vatRate,
                warrantyMonths: Number(prod.warranty_months) || 0,
                warrantyDays: Number(prod.warranty_days) || 0,
                category: prod.category || 'other',
                qty: 1,
                serialNumber: '',
            });
            animHint = { addedKey: newKey };
        }
        syncTileBadges(prod.id);
        renderCart(animHint);
    }

    function addCustomItemToCart(name, price, warrantyMonths, warrantyDays = 0) {
        if (issuing) return;
        if (isPendingBlocked()) {
            notifyPendingBlocked();
            return;
        }
        if (isAccessBlocked()) {
            syncAccessGuardUI();
            return;
        }
        if (lastIssued) resetForNextCustomer();
        const inclVat = Boolean(isPricesInclVat());
        const newKey = `c_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const wDays = Math.max(0, Number(warrantyDays) || 0);
        const wMonths = wDays > 0 ? 0 : Math.max(0, Number(warrantyMonths) || 0);
        cart.push({
            key: newKey,
            productId: null,
            itemName: name,
            itemKind: 'product',
            sku: '',
            unitPrice: price,
            enteredPrice: price,
            priceInclVat: inclVat,
            vatRate: getDefaultVatRate(),
            warrantyMonths: wMonths,
            warrantyDays: wDays,
            category: 'other',
            qty: 1,
            serialNumber: '',
        });
        renderCart({ addedKey: newKey });
    }

    let cartHeightTimer = null;
    function animateCartContainerHeight(mutateDom) {
        if (!cartItemsEl) {
            mutateDom();
            return;
        }
        const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        const startH = cartItemsEl.getBoundingClientRect().height;
        if (reduced || startH <= 0) {
            mutateDom();
            return;
        }
        clearTimeout(cartHeightTimer);
        cartItemsEl.style.height = `${startH}px`;
        cartItemsEl.style.overflow = 'hidden';
        mutateDom();
        cartItemsEl.style.height = 'auto';
        const endH = Math.min(cartItemsEl.scrollHeight, window.innerHeight * 0.4);
        if (Math.abs(endH - startH) < 2) {
            cartItemsEl.style.height = '';
            cartItemsEl.style.overflow = '';
            return;
        }
        cartItemsEl.style.height = `${startH}px`;
        void cartItemsEl.offsetHeight;
        cartItemsEl.style.transition = 'height 0.26s cubic-bezier(0.22, 1, 0.36, 1)';
        cartItemsEl.style.height = `${endH}px`;
        cartHeightTimer = setTimeout(() => {
            cartItemsEl.style.height = '';
            cartItemsEl.style.overflow = '';
            cartItemsEl.style.transition = '';
        }, 280);
    }

    function renderCart(animHint = {}) {
        const totalQty = cart.reduce((s, it) => s + (Number(it.qty) || 1), 0);
        const totalGross = calcCartTotal();

        if (cartCountEl) cartCountEl.textContent = String(totalQty);
        if (mobileCartCountEl) mobileCartCountEl.textContent = String(totalQty);
        if (mobileCartTotalEl) mobileCartTotalEl.textContent = totalQty > 0 ? fmtMoney(totalGross) : '';
        mobileCartBar?.classList.toggle('has-items', totalQty > 0);
        if (animHint.addedKey || animHint.pulsedKey) {
            [cartCountEl, mobileCartCountEl].forEach((badge) => {
                if (!badge) return;
                badge.classList.remove('is-popping');
                void badge.offsetWidth;
                badge.classList.add('is-popping');
            });
        }
        if (clearCartBtn) clearCartBtn.classList.toggle('is-hidden', cart.length === 0);

        if (cartItemsEl) {
            const hadItems = cartItemsEl.querySelector('.qpos-cart-item') !== null;
            animateCartContainerHeight(() => {
                if (cart.length === 0) {
                    cartItemsEl.innerHTML = `
                        <div class="qpos-cart-empty${hadItems ? ' is-entering' : ''}">
                            <span class="qpos-empty-icon"><i class="fa-solid fa-receipt" aria-hidden="true"></i></span>
                            <span>${escapeHtml(tr('qpos_cart_empty', 'Нажмите на товар слева, чтобы добавить в чек', 'Tap an item on the left to add it to the receipt'))}</span>
                        </div>`;
                } else {
                    const imeiPh = tr('qpos_imei_placeholder', 'IMEI / Серийный номер (необяз.)', 'IMEI / Serial (optional)');
                    cartItemsEl.innerHTML = cart.map((it) => {
                        const cls = it.key === animHint.addedKey
                            ? ' is-entering'
                            : (it.key === animHint.pulsedKey ? ' is-pulsing' : '');
                        return `
                        <div class="qpos-cart-item${cls}" data-key="${escapeHtml(it.key)}">
                            <div class="qpos-cart-item-top">
                                <div class="qpos-cart-item-info">
                                    <div class="qpos-cart-item-name">${escapeHtml(it.itemName)}</div>
                                    <div class="qpos-cart-item-sub">
                                        <span class="qpos-cart-item-price">${escapeHtml(fmtMoney(calcItemGross(it)))}</span>
                                        <span class="qpos-cart-item-dot" aria-hidden="true">·</span>
                                        <span>${escapeHtml(formatWarrantyShort(it.warrantyMonths, it.warrantyDays))}</span>
                                    </div>
                                </div>
                                <div class="qpos-stepper-wrap">
                                    <div class="qpos-stepper">
                                        <button type="button" class="qpos-step-btn" data-act="dec" aria-label="−">−</button>
                                        <span class="qpos-step-val">${it.qty}</span>
                                        <button type="button" class="qpos-step-btn" data-act="inc" aria-label="+"${(it.serialNumber && it.serialNumber.trim()) ? ' disabled' : ''}>+</button>
                                    </div>
                                    <button type="button" class="qpos-remove-btn" data-act="rem" aria-label="Remove">
                                        <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                                    </button>
                                </div>
                            </div>
                            <div class="qpos-imei-wrap">
                                <i class="fa-solid fa-barcode" aria-hidden="true"></i>
                                <input type="text" class="qpos-imei-input" data-act="serial" value="${escapeHtml(it.serialNumber || '')}" placeholder="${escapeHtml(imeiPh)}" maxlength="80" autocomplete="off" spellcheck="false">
                            </div>
                        </div>`;
                    }).join('');

                    cartItemsEl.querySelectorAll('.qpos-cart-item').forEach((row) => {
                        const key = row.dataset.key;
                        const item = cart.find((x) => x.key === key);
                        if (!item) return;

                        row.querySelector('[data-act="dec"]')?.addEventListener('click', () => {
                            if (issuing) return;
                            if (isPendingBlocked()) { notifyPendingBlocked(); return; }
                            haptic('light');
                            if (item.qty > 1) {
                                item.qty -= 1;
                                syncTileBadges(item.productId);
                                renderCart({ pulsedKey: key });
                            } else {
                                cart = cart.filter((x) => x.key !== key);
                                syncTileBadges(item.productId);
                                renderCart();
                            }
                        });
                        row.querySelector('[data-act="inc"]')?.addEventListener('click', () => {
                            if (issuing) return;
                            if (isPendingBlocked()) { notifyPendingBlocked(); return; }
                            if (item.serialNumber && item.serialNumber.trim()) return;
                            haptic('light');
                            item.qty += 1;
                            syncTileBadges(item.productId);
                            renderCart({ pulsedKey: key });
                        });
                        row.querySelector('[data-act="rem"]')?.addEventListener('click', () => {
                            if (issuing) return;
                            if (isPendingBlocked()) { notifyPendingBlocked(); return; }
                            haptic('light');
                            cart = cart.filter((x) => x.key !== key);
                            syncTileBadges(item.productId);
                            renderCart();
                        });
                        row.querySelector('[data-act="serial"]')?.addEventListener('input', (e) => {
                            const val = String(e.target.value || '').slice(0, 80);
                            if (e.target.value !== val) e.target.value = val;
                            const hadSerial = Boolean(item.serialNumber && item.serialNumber.trim());
                            const hasSerial = Boolean(val.trim());
                            item.serialNumber = val;
                            // A serialized device must have qty = 1; split remaining units into a sibling row.
                            if (hasSerial && item.qty > 1) {
                                const remainderQty = item.qty - 1;
                                item.qty = 1;
                                const idx = cart.findIndex((x) => x.key === key);
                                const clone = {
                                    ...item,
                                    key: `${item.productId ? `p_${item.productId}` : 'c'}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                                    qty: remainderQty,
                                    serialNumber: '',
                                };
                                cart.splice(idx + 1, 0, clone);
                                renderTiles();
                                renderCart();
                                const restoredInput = cartItemsEl?.querySelector(`.qpos-cart-item[data-key="${CSS.escape(key)}"] [data-act="serial"]`);
                                if (restoredInput) {
                                    restoredInput.focus();
                                    restoredInput.setSelectionRange(val.length, val.length);
                                }
                                return;
                            }
                            if (hadSerial !== hasSerial) {
                                const incBtn = row.querySelector('[data-act="inc"]');
                                if (incBtn) incBtn.disabled = hasSerial;
                            }
                        });
                    });
                }
            });
        }

        if (cart.length > 0 && !cartCurrency) {
            cartCurrency = resolveInitialCartCurrency(panelState.currentShop?.currency);
        } else if (cart.length === 0 && !pendingOp) {
            cartCurrency = null;
            currencyConflict = null;
        }

        if (totalsCollapse && totalAmountEl) {
            const hasItems = cart.length > 0;
            totalsCollapse.classList.toggle('is-collapsed', !hasItems);
            totalsCollapse.inert = !hasItems;
            totalAmountEl.textContent = fmtCartMoney(totalGross);
        }

        syncPendingRecoveryUI();
        syncCurrencyGuardUI();
        syncAccessGuardUI();
        syncTerminalsGuardUI();
        if (issueBtn && issueBtnLabel) {
            const baseLabel = tr('qpos_issue_btn', 'Выписать чек', 'Issue Receipt');
            issueBtnLabel.textContent = cart.length > 0
                ? `${baseLabel} · ${fmtCartMoney(totalGross)}`
                : baseLabel;
            issueBtn.disabled = issuing || recoveringPending || isPendingBlocked() || isCurrencyBlocked() || isAccessBlocked() || cart.length === 0 || isTerminalsBlocked();
        }
    }

    function syncPaymentUI() {
        payBtns.forEach((b) => {
            const active = b.dataset.pay === paymentMethod;
            b.classList.toggle('is-active', active);
            b.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        payTrack?.classList.toggle('is-second', paymentMethod === 'cash');
    }

    function syncDeliveryUI() {
        deliveryBtns.forEach((b) => {
            const active = b.dataset.delivery === deliveryMode;
            b.classList.toggle('is-active', active);
            b.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        deliveryTrack?.classList.toggle('is-second', deliveryMode === 'email');
        if (emailCollapse) {
            const isEmail = deliveryMode === 'email';
            emailCollapse.classList.toggle('is-collapsed', !isEmail);
            emailCollapse.inert = !isEmail;
        }
        syncEmailClear();
    }

    function setMobileSheetOpen(open) {
        if (!checkoutPane) return;
        checkoutPane.classList.toggle('is-sheet-open', open);
        mobileCartBar?.setAttribute('aria-expanded', open ? 'true' : 'false');
        document.documentElement.classList.toggle('qpos-sheet-lock', open);
    }

    function resetForNextCustomer() {
        cart = [];
        cartCurrency = null;
        currencyConflict = null;
        lastIssued = null;
        idempotencyKey = null;
        idempotencyFingerprint = null;
        idempotencyPurchaseIso = null;
        if (emailInput) emailInput.value = '';
        syncEmailClear();
        deliveryMode = 'qr';
        syncDeliveryUI();
        if (checkQuickPosCurrencyState()) {
            currencyReviewBtn?.focus();
            return;
        }

        setMobileSheetOpen(false);
        syncTileBadges();
        renderCart();
    }

    function closePreviewModal({ instant = false } = {}) {
        if (!previewModal || previewModal.classList.contains('is-hidden')) return;
        if (instant) {
            previewModal.classList.add('is-hidden');
            previewModal.classList.remove('closing');
            previewModal.setAttribute('aria-hidden', 'true');
            return;
        }
        if (previewModal.classList.contains('closing')) return;
        previewModal.classList.add('closing');
        setTimeout(() => {
            previewModal.classList.add('is-hidden');
            previewModal.classList.remove('closing');
            previewModal.setAttribute('aria-hidden', 'true');
            document.documentElement.classList.remove('modal-open');
        }, 200);
    }

    function openPreviewModal() {
        if (issuing || recoveringPending || cart.length === 0 || !panelState.currentShop || !previewModal) return;
        if (isPendingBlocked()) {
            notifyPendingBlocked();
            return;
        }
        if (isAccessBlocked()) {
            syncAccessGuardUI();
            return;
        }
        if (isTerminalsBlocked()) {
            syncTerminalsGuardUI();
            window.showToast(
                bizLang() === 'ru'
                    ? 'Сначала загрузите кассы или выберите «Продолжить без кассы»'
                    : 'Reload cash registers or choose "Continue without register" first',
                'warning'
            );
            return;
        }

        let email = null;
        if (deliveryMode === 'email') {
            email = String(emailInput?.value || '').trim().toLowerCase();
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
                window.showToast(window.t('ui_enter_a_valid_customer_email'), 'warning');
                emailInput?.focus();
                return;
            }
        }

        if (checkQuickPosCurrencyState()) {
            currencyReviewBtn?.focus();
            return;
        }

        setMobileSheetOpen(false);

        const locId = getEffectiveLocationId();
        const selectedLoc = (panelState.currentLocations || []).find((l) => String(l.id) === String(locId)) || null;
        const selectedPosId = getEffectiveTerminalId(locId);
        const posTerm = selectedPosId
            ? (panelState.currentTerminals || []).find((x) => String(x.id) === String(selectedPosId) && x.is_active !== false) || null
            : null;

        if (previewTitleEl) previewTitleEl.textContent = tr('qpos_preview_title', 'Проверьте чек', 'Review receipt');
        if (previewShopEl) {
            previewShopEl.textContent = panelState.currentShop.shop_name || '';
        }
        if (previewBranchEl) {
            const branchName = selectedLoc?.name && selectedLoc.name !== panelState.currentShop.shop_name
                ? selectedLoc.name
                : '';
            previewBranchEl.textContent = branchName;
            previewBranchEl.classList.toggle('is-hidden', !branchName);
        }

        if (previewMetaEl) {
            const payLabel = paymentMethod === 'cash'
                ? tr('pay_cash', 'Наличные', 'Cash')
                : tr('pay_card', 'Карта', 'Card');
            const payIcon = paymentMethod === 'cash' ? 'fa-money-bill-wave' : 'fa-credit-card';
            const delivLabel = email ? email : tr('qpos_delivery_qr', 'Walk-in QR', 'Walk-in QR');
            const delivIcon = email ? 'fa-envelope' : 'fa-qrcode';
            const pills = [
                `<span class="qpos-preview-pill"><i class="fa-solid ${payIcon}" aria-hidden="true"></i>${escapeHtml(payLabel)}</span>`,
                `<span class="qpos-preview-pill"><i class="fa-solid ${delivIcon}" aria-hidden="true"></i>${escapeHtml(delivLabel)}</span>`,
            ];
            if (posTerm) {
                const posLabel = posTerm.name || posTerm.serial_number;
                pills.push(`<span class="qpos-preview-pill"><i class="fa-solid fa-cash-register" aria-hidden="true"></i>${escapeHtml(posLabel)}</span>`);
            }
            previewMetaEl.innerHTML = pills.join('');
        }

        const previewCalc = calculateReceipt(cart.map((it) => toMoneyLineInput(it)));
        const { netTotal: netSum, vatAmount: vatSum, grossTotal: grossSum, vatAmountCents } = previewCalc.totals;

        if (previewItemsEl) {
            const plusVatTemplate = tr('qpos_unit_plus_vat', '+{rate}% НДС', '+{rate}% VAT');
            const inclVatTemplate = tr('qpos_unit_incl_vat', 'с НДС {rate}%', 'incl. {rate}% VAT');
            previewItemsEl.innerHTML = cart.map((it, idx) => {
                const line = previewCalc.items[idx];
                const gross = line.grossTotal;
                const qtyText = formatReceiptLineQtySummary(line, {
                    formatMoney: fmtCartMoney,
                    plusVatTemplate,
                    inclVatTemplate,
                });
                const warrantyTxt = formatWarrantyShort(it.warrantyMonths, it.warrantyDays);
                const serial = (it.serialNumber || '').trim();
                return `
                    <div class="qpos-preview-row">
                        <div class="qpos-preview-row-main">
                            <div class="qpos-preview-row-name">${escapeHtml(it.itemName)}</div>
                            <div class="qpos-preview-row-sub">
                                ${qtyText ? `<span>${escapeHtml(qtyText)}</span><span>·</span>` : ''}
                                <span>${escapeHtml(warrantyTxt)}</span>
                                ${serial ? `<span class="qpos-preview-serial">${escapeHtml(serial)}</span>` : ''}
                            </div>
                        </div>
                        <div class="qpos-preview-row-price">${escapeHtml(fmtCartMoney(gross))}</div>
                    </div>`;
            }).join('');
        }

        if (previewTotalsEl) {
            const hasVat = vatAmountCents > 0;
            const totalLabel = tr('total_label', 'Итого:', 'Total:').replace(/:$/, '');
            const subtotalLabel = tr('qpos_subtotal', 'Без НДС', 'Subtotal');
            const vatLabel = tr('qpos_vat', 'НДС', 'VAT');
            previewTotalsEl.innerHTML = `
                ${hasVat ? `
                    <div class="qpos-preview-total-line is-sub">
                        <span>${escapeHtml(subtotalLabel)}</span>
                        <span>${escapeHtml(fmtCartMoney(netSum))}</span>
                    </div>
                    <div class="qpos-preview-total-line is-sub">
                        <span>${escapeHtml(vatLabel)}</span>
                        <span>${escapeHtml(fmtCartMoney(vatSum))}</span>
                    </div>
                ` : ''}
                <div class="qpos-preview-total-line is-grand">
                    <span>${escapeHtml(totalLabel)}</span>
                    <span>${escapeHtml(fmtCartMoney(grossSum))}</span>
                </div>`;
        }

        if (previewBackLabel) previewBackLabel.textContent = tr('qpos_preview_back', 'Изменить', 'Edit');
        if (previewConfirmLabel) {
            const confirmTxt = tr('qpos_preview_confirm', 'Выписать', 'Issue');
            previewConfirmLabel.textContent = `${confirmTxt} · ${fmtCartMoney(grossSum)}`;
        }
        if (previewConfirmBtn) {
            previewConfirmBtn.disabled = false;
            previewConfirmBtn.classList.remove('is-loading');
        }

        previewModal.classList.remove('closing', 'is-hidden');
        previewModal.setAttribute('aria-hidden', 'false');
        document.documentElement.classList.add('modal-open');
    }

    function resetForShopSwitch() {
        activeShopId = panelState.currentShop?.id ? String(panelState.currentShop.id) : null;
        selectedCategory = 'all';
        selectedLocationId = null;
        selectedTerminalId = null;
        revokedLocationState = null;
        accessCheckFailedState = null;
        accessRetrying = false;
        searchQuery = '';
        if (searchInput) searchInput.value = '';
        if (searchClearBtn) searchClearBtn.style.display = 'none';
        paymentMethod = 'card';
        deliveryMode = 'qr';
        cart = [];
        cartCurrency = null;
        currencyConflict = null;
        lastIssued = null;
        idempotencyKey = null;
        idempotencyFingerprint = null;
        idempotencyPurchaseIso = null;
        pendingOp = null;
        pendingNotFoundOnce = false;
        pendingCancelArmed = false;
        if (emailInput) emailInput.value = '';
        syncEmailClear();
        closePreviewModal({ instant: true });
        if (checkQuickPosCurrencyState()) {
            currencyReviewBtn?.focus();
            return;
        }

        setMobileSheetOpen(false);
        setCustomFormOpen(false);
        syncPaymentUI();
        syncDeliveryUI();
        hydratePendingOp();
        if (viewEl?.classList.contains('is-active')) {
            syncTopBar();
            renderCategoryChips();
            renderTiles();
            renderCart();
        }
    }

    async function handleIssue() {
        if (issuing || recoveringPending || cart.length === 0 || !panelState.currentShop) return;
        if (isPendingBlocked()) {
            closePreviewModal({ instant: true });
            notifyPendingBlocked();
            return;
        }
        if (isAccessBlocked()) {
            closePreviewModal({ instant: true });
            syncAccessGuardUI();
            return;
        }

        let email = null;
        if (deliveryMode === 'email') {
            email = String(emailInput?.value || '').trim().toLowerCase();
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
                window.showToast(window.t('ui_enter_a_valid_customer_email'), 'warning');
                emailInput?.focus();
                return;
            }
        }

        if (isTerminalsBlocked()) {
            syncTerminalsGuardUI();
            window.showToast(
                bizLang() === 'ru'
                    ? 'Сначала загрузите кассы или выберите «Продолжить без кассы»'
                    : 'Reload cash registers or choose "Continue without register" first',
                'warning'
            );
            return;
        }

        if (checkQuickPosCurrencyState()) {
            closePreviewModal({ instant: true });
            currencyReviewBtn?.focus();
            return;
        }

        // Freeze immutable snapshots before the async request so mid-flight UI edits can never diverge from server state.
        const effectiveCurrency = cartCurrency || resolveInitialCartCurrency(panelState.currentShop?.currency);
        if (!cartCurrency) cartCurrency = effectiveCurrency;
        const snapshotShop = { ...panelState.currentShop, currency: effectiveCurrency };
        const cartSnapshot = cart.map((it) => ({ ...it }));
        const snapshotPayment = paymentMethod;
        const snapshotEmail = email;
        const locId = getEffectiveLocationId();
        const selectedLoc = (panelState.currentLocations || []).find((l) => String(l.id) === String(locId)) || null;
        const snapshotLoc = selectedLoc ? { ...selectedLoc } : null;
        const selectedPosId = getEffectiveTerminalId(locId);
        const posTerm = selectedPosId
            ? (panelState.currentTerminals || []).find((x) => String(x.id) === String(selectedPosId) && x.is_active !== false) || null
            : null;

        const issueCalc = calculateReceipt(cartSnapshot.map((it) => toMoneyLineInput(it)));

        const invokeBody = {
            shop_id: snapshotShop.id,
            ...(locId ? { location_id: locId } : {}),
            expected_currency: effectiveCurrency,
            lang: bizLang(),
            payment_method: snapshotPayment,
            pos_terminal_id: posTerm ? posTerm.id : null,
            items: cartSnapshot.map((it, idx) => {
                const line = issueCalc.items[idx];
                return {
                    item_name: it.itemName,
                    item_kind: it.itemKind || 'product',
                    ...(it.sku && it.sku.trim() ? { sku: it.sku.trim().slice(0, 80) } : {}),
                    ...(it.serialNumber && it.serialNumber.trim() ? { serial_number: it.serialNumber.trim() } : {}),
                    qty: line.qty,
                    unit_price: line.unitPrice,
                    ...(line.priceInclVat ? { price_incl_vat: true, entered_price: line.enteredPrice } : {}),
                    vat_rate: line.vatRate,
                    warranty_months: it.warrantyMonths,
                    warranty_days: it.warrantyDays,
                    discount: line.discount,
                    category: it.category || 'other',
                };
            }),
            ...(snapshotEmail ? { customer_email: snapshotEmail } : { walk_in: true }),
        };

        const opUserId = getCurrentUserId();
        const opShopId = String(snapshotShop.id);
        const isSameContext = () => String(getCurrentUserId() || '') === String(opUserId)
            && String(panelState.currentShop?.id || '') === String(opShopId);

        const fp = hashQuickPosFingerprint({ ...invokeBody, lang: undefined });
        const hadPriorPending = Boolean(pendingOp);
        if (!idempotencyKey || idempotencyFingerprint !== fp) {
            if (hadPriorPending) {
                closePreviewModal({ instant: true });
                notifyPendingBlocked();
                return;
            }
            idempotencyKey = genIdempotencyKey();
            idempotencyFingerprint = fp;
            idempotencyPurchaseIso = new Date().toISOString();
        }
        const opKey = idempotencyKey;
        const purchaseIso = idempotencyPurchaseIso || new Date().toISOString();
        invokeBody.purchase_date = purchaseIso;
        invokeBody.idempotency_key = opKey;

        // Acquire per-(userId, shopId) cross-tab lock before persisting & issuing
        const lockResult = await acquireQuickPosIssueLock(opUserId, opShopId, async () => {
            // Re-check storage inside the lock in case another tab started an operation
            const concurrentPending = loadQuickPosPending(opUserId, opShopId, undefined, { ignoredKeys: resolvedPendingKeys });
            if (concurrentPending && concurrentPending.idempotencyKey !== opKey) {
                pendingOp = concurrentPending;
                closePreviewModal({ instant: true });
                syncPendingRecoveryUI();
                notifyPendingBlocked();
                return;
            }

            // Persist minimal non-PII pending state BEFORE sending the network request.
            // If browser storage cannot persist recovery state (QuotaExceededError / SecurityError / unavailable),
            // refuse to send a new unrecoverable network request and preserve the cart for retry.
            const pendingRecord = {
                userId: opUserId,
                shopId: opShopId,
                locationId: locId || null,
                posTerminalId: posTerm ? posTerm.id : null,
                idempotencyKey: opKey,
                purchaseDate: purchaseIso,
                fingerprint: fp,
                status: 'sending',
                createdAt: Date.now(),
                itemCount: cartSnapshot.length,
                grossTotal: issueCalc.totals.grossTotal,
                currency: snapshotShop.currency || 'EUR',
                paymentMethod: snapshotPayment,
            };
            const saveRes = saveQuickPosPending(pendingRecord);
            if (!saveRes.ok) {
                window.showToast(
                    tr(
                        'qpos_pending_storage_error',
                        'Не удалось сохранить состояние операции в браузере. Освободите место или проверьте настройки приватности и повторите.',
                        "Couldn't save recovery state in browser storage. Free up space or check browser privacy settings, then try again."
                    ),
                    'warning'
                );
                return;
            }

            issuing = true;
            if (viewEl) viewEl.inert = true;
            if (issueBtn) {
                issueBtn.disabled = true;
                issueBtn.classList.add('is-loading');
            }
            if (previewConfirmBtn) {
                previewConfirmBtn.disabled = true;
                previewConfirmBtn.classList.add('is-loading');
            }
            if (previewBackBtn) previewBackBtn.disabled = true;
            if (previewCloseBtn) previewCloseBtn.disabled = true;

            try {
                let { data, error } = await client.functions.invoke('issue-receipt', { body: invokeBody });

                // On 401 (stale/expired access token), refresh session once and retry with the SAME idempotency_key
                if (error && error.context?.status === 401 && client.auth?.refreshSession) {
                    try {
                        const { data: refreshed } = await client.auth.refreshSession();
                        if (refreshed?.session) {
                            ({ data, error } = await client.functions.invoke('issue-receipt', { body: invokeBody }));
                        }
                    } catch (_) { /* fall through to error classification */ }
                }

                const {
                    status: errStatus,
                    code: errCode,
                    expectedCurrency: errExpectedCurrency,
                    receivedCurrency: errReceivedCurrency,
                    receiptExists: errReceiptExists,
                } = await extractEdgeInvokeError(data, error);
                const classified = classifyQuickPosIssueOutcome({
                    data,
                    error,
                    status: errStatus,
                    code: errCode,
                    hadPriorPending,
                    receiptExists: errReceiptExists,
                });

                if (classified.outcome === 'cancelled') {
                    clearPendingOpState(opUserId, opShopId, opKey, {
                        outcome: 'cancelled',
                        fingerprint: fp,
                    });
                    if (isSameContext()) {
                        window.showToast(
                            window.t('issue_pending_cancelled') || tr('qpos_pending_cancelled', 'Незавершённая выдача отменена', 'Pending receipt cancelled'),
                            'success'
                        );
                    }
                    return;
                }

                if (classified.outcome === 'rejected') {
                    clearPendingOpState(opUserId, opShopId, opKey, {
                        outcome: 'cancelled',
                        fingerprint: fp,
                    });
                    if (isSameContext()) {
                        const codeStr = String(errCode || error?.message || '');
                        if (errCode === 'currency_mismatch') {
                            closePreviewModal({ instant: true });
                            await handleQuickPosServerCurrencyMismatch(
                                opShopId,
                                errReceivedCurrency || effectiveCurrency,
                                errExpectedCurrency
                            );
                            return;
                        }
                        if (shouldVerifyAccessOnIssueError(errStatus, errCode)
                            && typeof panelState.verifyAndSyncBusinessAccess === 'function') {
                            closePreviewModal({ instant: true });
                            const accessRes = await panelState.verifyAndSyncBusinessAccess({
                                shopId: opShopId,
                                locationId: locId || null,
                            });
                            if (accessRes.status === 'access_revoked') {
                                revokedLocationState = null;
                                accessCheckFailedState = null;
                                window.showToast(
                                    window.t?.('biz_access_suspended_or_revoked')
                                        || tr('biz_access_suspended_or_revoked', 'Ваш доступ к этому магазину приостановлен или отозван.', 'Your access to this business has been suspended or revoked.'),
                                    'error'
                                );
                                return;
                            }
                            if (!isSameContext()) return;
                            if (accessRes.status === 'check_failed') {
                                accessCheckFailedState = {
                                    shopId: opShopId,
                                    locationId: locId || null,
                                    locationName: snapshotLoc?.name || '',
                                    code: codeStr,
                                };
                                syncAccessGuardUI();
                                renderCart();
                                window.showToast(
                                    window.t?.('biz_access_check_failed')
                                        || tr('biz_access_check_failed', 'Не удалось проверить права доступа. Повторите проверку доступа перед выпиской.', "Couldn't verify your access right now. Retry access check before issuing."),
                                    'warning'
                                );
                                return;
                            }
                            if (accessRes.status === 'location_revoked') {
                                accessCheckFailedState = null;
                                revokedLocationState = {
                                    id: String(locId || ''),
                                    name: snapshotLoc?.name || '',
                                    reason: codeStr.includes('location_archived') ? 'archived' : 'revoked',
                                };
                                selectedLocationId = null;
                                selectedTerminalId = null;
                                syncTopBar();
                                renderCart();
                                window.showToast(
                                    codeStr.includes('location_archived')
                                        ? tr('qpos_err_loc_archived', 'Выбранная точка архивирована', 'Selected location is archived')
                                        : tr('qpos_err_access_revoked', 'Доступ к этой точке отозван', 'Access to this location has been revoked'),
                                    'error'
                                );
                                return;
                            }
                        }
                        const errMsg = codeStr.includes('location_archived')
                            ? tr('qpos_err_loc_archived', 'Выбранная точка архивирована', 'Selected location is archived')
                            : (codeStr.includes('location_access_revoked') || codeStr.includes('staff_access_revoked'))
                                ? tr('qpos_err_access_revoked', 'Доступ к этой точке отозван', 'Access to this location has been revoked')
                                : codeStr === 'shop_not_found'
                                    ? (window.t?.('issue_shop_not_found') || tr('issue_shop_not_found', 'Магазин не найден', 'Shop not found'))
                                    : (errCode || error?.message || tr('qpos_issue_failed', 'Не удалось выписать чек', 'Failed to issue receipt'));
                        window.showToast(errMsg, 'error');
                    }
                    return;
                }

                if (classified.outcome !== 'confirmed') {
                    const unknownRecord = { ...pendingRecord, status: 'unknown' };
                    // Update ONLY this exact operation key (never touches another tab's operation)
                    updateQuickPosPendingStatus(opUserId, opShopId, opKey, 'unknown');
                    if (isSameContext() && (!pendingOp || pendingOp.idempotencyKey === opKey)) {
                        pendingOp = unknownRecord;
                        pendingNotFoundOnce = false;
                        pendingCancelArmed = false;
                        closePreviewModal({ instant: true });
                        syncPendingRecoveryUI();
                        window.showToast(
                            tr(
                                'qpos_pending_desc',
                                'Не удалось подтвердить, был ли выписан прошлый чек. Проверьте его статус перед новой выдачей.',
                                "We couldn't confirm whether your last receipt was issued. Check its status before issuing another one."
                            ),
                            'warning'
                        );
                    }
                    return;
                }

                // Confirmed: broadcast 'issued' resolution and clear ONLY this exact operation key
                clearPendingOpState(opUserId, opShopId, opKey, {
                    outcome: 'issued',
                    fingerprint: fp,
                    receiptId: data.id,
                    receiptNumber: data.receipt_number,
                });
                if (!isSameContext()) {
                    // User switched business or account while request was in flight:
                    // never open the old business's receipt modal over the new context.
                    return;
                }
                haptic('success');
                if (snapshotEmail && data.email_sent !== true) {
                    const emailFailMsg = data.email_sent === false
                        ? (data.email_reason === 'quota_exceeded'
                            ? tr(
                                'qpos_email_quota_warn',
                                'Чек создан, но дневной лимит писем исчерпан — покажите QR-код или поделитесь ссылкой.',
                                'Receipt created, but daily email limit was reached — show the QR code or share the link.'
                            )
                            : tr(
                                'qpos_email_failed_warn',
                                'Чек создан, но письмо не доставлено — покажите QR-код или поделитесь ссылкой.',
                                'Receipt created, but email delivery failed — show the QR code or share manually.'
                            ))
                        : tr(
                            'qpos_email_unknown_warn',
                            'Чек создан, но статус отправки письма не подтверждён — покажите QR-код или поделитесь ссылкой.',
                            "Receipt created. Email delivery couldn't be confirmed. Share the QR code or receipt link."
                        );
                    window.showToast(emailFailMsg, 'warning');
                }
                const fullReceipt = await resolveAuthoritativeIssuedReceipt(client, data, {
                    shop: snapshotShop,
                    location: snapshotLoc,
                    requestBody: invokeBody,
                });
                if (!isSameContext()) return;
                issuedAnyInSession = true;
                closePreviewModal({ instant: true });
                const curFp = computeCurrentCartFingerprint();
                if (!curFp || curFp === fp) {
                    resetForNextCustomer();
                }
                if (typeof openShareReceiptQrModal === 'function') {
                    const shareModalEl = document.getElementById('share-receipt-qr-modal');
                    shareModalEl?.classList.remove('is-fresh-issue');
                    openShareReceiptQrModal(fullReceipt);
                    if (shareModalEl) {
                        void shareModalEl.offsetWidth;
                        shareModalEl.classList.add('is-fresh-issue');
                    }
                }
                if (typeof refreshAfterIssue === 'function') {
                    void refreshAfterIssue();
                }
            } catch (err) {
                logError('qpos:issue', err);
                const unknownRecord = { ...pendingRecord, status: 'unknown' };
                updateQuickPosPendingStatus(opUserId, opShopId, opKey, 'unknown');
                if (isSameContext()) {
                    pendingOp = unknownRecord;
                    pendingNotFoundOnce = false;
                    pendingCancelArmed = false;
                    closePreviewModal({ instant: true });
                    syncPendingRecoveryUI();
                    window.showToast(
                        tr(
                            'qpos_pending_desc',
                            'Не удалось подтвердить, был ли выписан прошлый чек. Проверьте его статус перед новой выдачей.',
                            "We couldn't confirm whether your last receipt was issued. Check its status before issuing another one."
                        ),
                        'warning'
                    );
                }
            } finally {
                issuing = false;
                if (viewEl) viewEl.inert = false;
                if (issueBtn) {
                    issueBtn.classList.remove('is-loading');
                    issueBtn.disabled = cart.length === 0 || isTerminalsBlocked() || isPendingBlocked() || isAccessBlocked();
                }
                if (previewConfirmBtn) {
                    previewConfirmBtn.classList.remove('is-loading');
                    previewConfirmBtn.disabled = false;
                }
                if (previewBackBtn) previewBackBtn.disabled = false;
                if (previewCloseBtn) previewCloseBtn.disabled = false;
                syncPendingRecoveryUI();
            }
        });

        if (!lockResult.acquired) {
            hydratePendingOp();
            if (lockResult.reason === 'lock_busy') {
                closePreviewModal({ instant: true });
                window.showToast(
                    tr(
                        'qpos_pending_other_tab',
                        'Выдача чека уже выполняется в другой вкладке. Подождите завершения или проверьте статус.',
                        'A receipt is already being issued in another tab. Wait for it to finish or check its status.'
                    ),
                    'warning'
                );
            } else {
                window.showToast(
                    tr(
                        'qpos_pending_storage_error',
                        'Не удалось сохранить состояние операции в браузере. Освободите место или проверьте настройки приватности и повторите.',
                        "Couldn't save recovery state in browser storage. Free up space or check browser privacy settings, then try again."
                    ),
                    'warning'
                );
            }
        }
    }

    // Wire events
    exitBtn?.addEventListener('click', () => close());

    searchInput?.addEventListener('input', () => {
        searchQuery = searchInput.value || '';
        if (searchClearBtn) searchClearBtn.style.display = searchQuery ? '' : 'none';
        if (searchKbd) searchKbd.classList.toggle('is-hidden', Boolean(searchQuery));
        renderTiles();
    });

    searchClearBtn?.addEventListener('click', () => {
        if (searchInput) searchInput.value = '';
        searchQuery = '';
        searchClearBtn.style.display = 'none';
        searchKbd?.classList.remove('is-hidden');
        renderTiles();
        searchInput?.focus();
    });

    toggleCustomBtn?.addEventListener('click', () => {
        const willOpen = customCollapse?.classList.contains('is-collapsed');
        setCustomFormOpen(Boolean(willOpen));
        if (willOpen) setTimeout(() => customNameInput?.focus(), 60);
    });

    emailInput?.addEventListener('input', syncEmailClear);
    emailClearBtn?.addEventListener('click', () => {
        if (emailInput) emailInput.value = '';
        syncEmailClear();
        emailInput?.focus();
    });

    const MAX_WARRANTY_DAYS = WARRANTY_LIMITS.days;
    const MAX_WARRANTY_MONTHS = WARRANTY_LIMITS.months;

    function syncCustomWarrantyPresetState() {
        const curUnit = customWarrantyUnitSelect?.value === 'days' ? 'days' : 'months';
        const maxAllowed = curUnit === 'days' ? MAX_WARRANTY_DAYS : MAX_WARRANTY_MONTHS;
        if (customWarrantyInput) {
            customWarrantyInput.max = String(maxAllowed);
        }
        const curVal = String(parseInt(customWarrantyInput?.value || '0', 10) || 0);
        customWarrantyPresetBtns.forEach((btn) => {
            const [pVal, pUnit] = String(btn.dataset.qposWarrantyPreset || '').split(':');
            const active = (curVal === '0' && pVal === '0') || (curVal === pVal && curUnit === pUnit);
            btn.classList.toggle('is-active', active);
        });
    }

    customWarrantyPresetBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
            const [pVal, pUnit] = String(btn.dataset.qposWarrantyPreset || '0:months').split(':');
            if (customWarrantyInput) customWarrantyInput.value = pVal || '0';
            if (customWarrantyUnitSelect && (pUnit === 'days' || pUnit === 'months')) {
                customWarrantyUnitSelect.value = pUnit;
            }
            syncCustomWarrantyPresetState();
        });
    });
    customWarrantyInput?.addEventListener('input', syncCustomWarrantyPresetState);
    customWarrantyUnitSelect?.addEventListener('change', syncCustomWarrantyPresetState);
    syncCustomWarrantyPresetState();

    customForm?.addEventListener('submit', (e) => {
        e.preventDefault();
        const name = String(customNameInput?.value || '').trim();
        const price = Number(String(customPriceInput?.value || '').replace(',', '.'));
        const warrantyUnit = customWarrantyUnitSelect?.value === 'days' ? 'days' : 'months';
        const warrantyCheck = validateWarrantyInput(customWarrantyInput?.value, warrantyUnit);
        if (!name || !Number.isFinite(price) || price < 0) {
            window.showToast(tr('qpos_custom_invalid', 'Укажите название и цену', 'Enter item name and price'), 'warning');
            return;
        }
        if (!warrantyCheck.ok) {
            const msg = warrantyUnit === 'days'
                ? tr('error_item_warranty_days', 'Гарантия должна быть целым числом от 0 до 3650 дн.', 'Warranty must be a whole number from 0 to 3650 days')
                : tr('error_item_warranty', 'Гарантия должна быть целым числом от 0 до 1200 мес.', 'Warranty must be a whole number from 0 to 1200 months');
            window.showToast(msg, 'warning');
            customWarrantyInput?.focus();
            return;
        }
        haptic('light');
        addCustomItemToCart(name, price, warrantyCheck.warrantyMonths, warrantyCheck.warrantyDays);
        if (customNameInput) customNameInput.value = '';
        if (customPriceInput) customPriceInput.value = '';
        if (customWarrantyInput) customWarrantyInput.value = '12';
        if (customWarrantyUnitSelect) customWarrantyUnitSelect.value = 'months';
        syncCustomWarrantyPresetState();
        setCustomFormOpen(false);
    });

    clearCartBtn?.addEventListener('click', () => {
        if (isPendingBlocked()) { notifyPendingBlocked(); return; }
        haptic('light');
        cart = [];
        syncTileBadges();
        renderCart();
    });

    payBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
            if (isPendingBlocked()) { notifyPendingBlocked(); return; }
            haptic('light');
            paymentMethod = btn.dataset.pay || 'card';
            syncPaymentUI();
        });
    });

    deliveryBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
            if (isPendingBlocked()) { notifyPendingBlocked(); return; }
            haptic('light');
            deliveryMode = btn.dataset.delivery || 'qr';
            syncDeliveryUI();
            if (deliveryMode === 'email') emailInput?.focus();
        });
    });

    pendingCheckBtn?.addEventListener('click', () => {
        void handleCheckPendingStatus();
    });

    pendingHistoryBtn?.addEventListener('click', () => {
        if (recoveringPending || issuing) return;
        close();
    });

    pendingCancelBtn?.addEventListener('click', () => {
        void handleCancelPendingAttempt();
    });

    window.addEventListener('storage', (e) => {
        const uid = getCurrentUserId();
        const sid = panelState.currentShop?.id;
        const pendingPrefix = buildQuickPosPendingPrefix(uid, sid);
        const resPrefix = buildQuickPosResolutionPrefix(uid, sid);
        const relevant = e.key === null
            || (pendingPrefix && e.key.startsWith(pendingPrefix))
            || (resPrefix && e.key.startsWith(resPrefix));
        if (relevant) {
            hydratePendingOp({ fromCrossTabEvent: true });
            if (viewEl?.classList.contains('is-active')) {
                renderCart();
            }
        }
    });

    window.addEventListener('business-lang-changed', () => {
        if (pendingOp) syncPendingRecoveryUI();
    });

    issueBtn?.addEventListener('click', () => {
        haptic('light');
        openPreviewModal();
    });

    previewConfirmBtn?.addEventListener('click', () => {
        void handleIssue();
    });

    previewBackBtn?.addEventListener('click', () => closePreviewModal());
    previewCloseBtn?.addEventListener('click', () => closePreviewModal());
    previewBackdrop?.addEventListener('click', () => {
        if (!issuing) closePreviewModal();
    });

    if (previewModal) {
        attachModalA11y(previewModal, { mode: 'hidden', onClose: () => { if (!issuing) closePreviewModal(); } });
    }

    mobileCartBar?.addEventListener('click', () => {
        haptic('light');
        setMobileSheetOpen(true);
    });

    closeSheetBtn?.addEventListener('click', () => setMobileSheetOpen(false));
    checkoutBackdrop?.addEventListener('click', () => setMobileSheetOpen(false));

    // Native iOS-style swipe-down to dismiss mobile checkout sheet
    (() => {
        const card = document.getElementById('qpos-checkout-card');
        if (!card || !checkoutPane) return;
        let dragging = false;
        let startY = 0;
        let lastY = 0;
        let startTs = 0;

        const canStartDrag = (target) => {
            if (!checkoutPane.classList.contains('is-sheet-open')) return false;
            if (window.innerWidth > 960) return false;
            if (target.closest('button, input, select, textarea, a')) return false;
            if (target.closest('.qpos-sheet-handle, .qpos-card-head')) return true;
            return card.scrollTop <= 0;
        };

        card.addEventListener('touchstart', (e) => {
            if (e.touches.length !== 1 || !canStartDrag(e.target)) return;
            dragging = true;
            startY = e.touches[0].clientY;
            lastY = startY;
            startTs = Date.now();
            checkoutPane.classList.add('is-dragging');
        }, { passive: true });

        card.addEventListener('touchmove', (e) => {
            if (!dragging || e.touches.length !== 1) return;
            const dy = e.touches[0].clientY - startY;
            if (dy <= 0) {
                card.style.transform = '';
                if (checkoutBackdrop) checkoutBackdrop.style.opacity = '';
                return;
            }
            lastY = e.touches[0].clientY;
            card.style.transform = `translate3d(0, ${Math.round(dy)}px, 0)`;
            if (checkoutBackdrop) {
                const progress = Math.min(1, dy / 260);
                checkoutBackdrop.style.opacity = String(Math.max(0.08, 1 - progress * 0.85));
            }
        }, { passive: true });

        const finishDrag = () => {
            if (!dragging) return;
            dragging = false;
            const dy = Math.max(0, lastY - startY);
            const dt = Math.max(1, Date.now() - startTs);
            const velocity = dy / dt;
            checkoutPane.classList.remove('is-dragging');
            card.style.transform = '';
            if (checkoutBackdrop) checkoutBackdrop.style.opacity = '';
            if (dy > 80 || (dy > 28 && velocity > 0.45)) {
                haptic('light');
                if (checkQuickPosCurrencyState()) {
            currencyReviewBtn?.focus();
            return;
        }

        setMobileSheetOpen(false);
            }
        };

        card.addEventListener('touchend', finishDrag, { passive: true });
        card.addEventListener('touchcancel', finishDrag, { passive: true });
    })();

    document.addEventListener('keydown', (e) => {
        if (!viewEl?.classList.contains('is-active')) return;
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
            if (previewModal && !previewModal.classList.contains('is-hidden')) return;
            const shareModal = document.getElementById('share-receipt-qr-modal');
            if (shareModal && !shareModal.classList.contains('is-hidden')) return;
            e.preventDefault();
            searchInput?.focus();
            searchInput?.select();
            return;
        }
        if (e.key !== 'Escape' || issuing) return;
        if (previewModal && !previewModal.classList.contains('is-hidden')) return;
        const shareModal = document.getElementById('share-receipt-qr-modal');
        if (shareModal && !shareModal.classList.contains('is-hidden')) return;
        if (checkoutPane?.classList.contains('is-sheet-open')) {
            if (checkQuickPosCurrencyState()) {
            currencyReviewBtn?.focus();
            return;
        }

        setMobileSheetOpen(false);
            return;
        }
        const tag = String(document.activeElement?.tagName || '').toLowerCase();
        if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
        close();
    });

    window.addEventListener('business-lang-changed', () => {
        if (!viewEl?.classList.contains('is-active')) return;
        syncTopBar();
        renderCategoryChips();
        renderTiles();
        renderCart();
    });

    function resetForLocationSwitch() {
        selectedLocationId = null;
        selectedTerminalId = null;
        revokedLocationState = null;
        accessCheckFailedState = null;
        accessRetrying = false;
        cartLocationId = null;
        resetForNextCustomer();
    }

    let viewTransitionTimer = null;
    let enteredViaPush = false;

    function resetPinnedStyles(el) {
        if (!el) return;
        el.style.position = '';
        el.style.top = '';
        el.style.left = '';
        el.style.width = '';
    }

    function clearViewTransitionClasses() {
        clearTimeout(viewTransitionTimer);
        viewTransitionTimer = null;
        viewEl?.classList.remove('qpos-enter', 'qpos-leave');
        views.dashboard?.classList.remove('biz-dash-leave', 'biz-dash-enter');
        resetPinnedStyles(viewEl);
        resetPinnedStyles(views.dashboard);
        document.documentElement.classList.remove('qpos-transitioning');
    }

    function pinOutgoingInPlace(el) {
        if (!el) return;
        const top = el.offsetTop;
        const left = el.offsetLeft;
        const width = el.offsetWidth;
        el.style.position = 'absolute';
        el.style.top = `${top}px`;
        el.style.left = `${left}px`;
        el.style.width = `${width}px`;
    }

    async function open({ instant = false, syncHash = true } = {}) {
        if (!viewEl || !panelState.currentShop) return;
        clearViewTransitionClasses();
        const nextShopId = String(panelState.currentShop.id);
        if (activeShopId && activeShopId !== nextShopId) {
            resetForShopSwitch();
        }
        activeShopId = nextShopId;
        // Always sync Quick POS location & terminal from current dashboard context on open.
        // If dashboard location changed while cart had items from another branch, clear the cart.
        selectedLocationId = null;
        selectedTerminalId = null;
        accessCheckFailedState = null;
        if (cart.length === 0 && (panelState.currentLocations || []).length > 0) {
            revokedLocationState = null;
        }
        const nextLocId = getEffectiveLocationId();
        if (cart.length > 0 && cartLocationId && nextLocId && String(cartLocationId) !== String(nextLocId)) {
            resetForNextCustomer();
        }
        cartLocationId = nextLocId || null;
        issuedAnyInSession = false;
        hydratePendingOp();
        syncTopBar();
        syncPaymentUI();
        syncDeliveryUI();
        renderCategoryChips();
        renderTiles();
        renderCart();

        if (syncHash && String(window.location.hash || '').toLowerCase() !== '#quick-pos') {
            try {
                history.pushState({ qpos: true }, '', `${window.location.pathname}${window.location.search}#quick-pos`);
                enteredViaPush = true;
            } catch (_) { /* ignore */ }
        }

        const reduced = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
        const dashWasActive = Boolean(views.dashboard?.classList.contains('is-active'));

        if (instant || reduced || !dashWasActive) {
            renderView(viewEl);
            document.documentElement.classList.add('qpos-active');
            window.scrollTo({ top: 0, behavior: 'instant' });
        } else {
            // Scroll before animating so the browser does not force a mid-animation repaint.
            haptic('light');
            pinOutgoingInPlace(views.dashboard);
            window.scrollTo({ top: 0, behavior: 'instant' });
            document.documentElement.classList.add('qpos-transitioning', 'qpos-active');
            renderView(viewEl);
            views.dashboard?.classList.add('biz-dash-leave');
            viewEl.classList.add('qpos-enter');
            viewTransitionTimer = setTimeout(() => {
                clearViewTransitionClasses();
            }, 430);
        }

        if (!panelState.catalogLoadedOnce && typeof loadShopProducts === 'function') {
            await loadShopProducts(panelState.currentShop.id);
            if (String(panelState.currentShop?.id || '') === nextShopId) {
                renderCategoryChips();
                renderTiles();
            }
        }
    }

    function finishCloseToDashboard(instant) {
        const reduced = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
        const qposWasActive = Boolean(viewEl?.classList.contains('is-active'));
        const runPostCloseWork = () => {
            if (typeof panelState.syncPosSelect === 'function') {
                panelState.syncPosSelect();
            }
            if (issuedAnyInSession && typeof refreshAfterIssue === 'function') {
                issuedAnyInSession = false;
                void refreshAfterIssue();
            }
        };

        if (instant || reduced || !qposWasActive) {
            clearViewTransitionClasses();
            document.documentElement.classList.remove('qpos-active');
            renderView(views.dashboard);
            runPostCloseWork();
        } else {
            clearViewTransitionClasses();
            haptic('light');
            pinOutgoingInPlace(viewEl);
            document.documentElement.classList.add('qpos-transitioning');
            document.documentElement.classList.remove('qpos-active');
            renderView(views.dashboard);
            viewEl?.classList.add('qpos-leave');
            views.dashboard?.classList.add('biz-dash-enter');
            // Defer heavy dashboard refresh until the slide finishes so the main thread stays at 60-120fps.
            viewTransitionTimer = setTimeout(() => {
                clearViewTransitionClasses();
                runPostCloseWork();
            }, 370);
        }
    }

    function close({ instant = false, syncHash = true } = {}) {
        if (issuing) return false;
        if (checkQuickPosCurrencyState()) {
            currencyReviewBtn?.focus();
            return;
        }

        setMobileSheetOpen(false);

        if (syncHash && String(window.location.hash || '').toLowerCase() === '#quick-pos') {
            if (enteredViaPush) {
                enteredViaPush = false;
                try {
                    history.back();
                    return true;
                } catch (_) { /* fall through */ }
            }
            try {
                history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
            } catch (_) { /* ignore */ }
        }
        enteredViaPush = false;
        finishCloseToDashboard(instant);
        return true;
    }

    function refresh() {
        if (!viewEl?.classList.contains('is-active')) return;
        syncTopBar();
        renderCart();
    }

    return { open, close, refresh, syncTopBar, resetForShopSwitch, resetForLocationSwitch, hasCartItems: () => cart.length > 0 };
}
