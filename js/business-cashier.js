import { escapeHtml, logError, pluralRu } from './security.js?v=202701020402';
import { resolveAuthoritativeIssuedReceipt, shouldVerifyAccessOnIssueError } from './receipt-issue-utils.js?v=202701020402';
import { attachModalA11y } from './modal-a11y.js?v=202701020402';
import { normalizePhone, getCustomerContactLines } from './phone-utils.js?v=202701020402';
import { haptic, morphCopyButton, openQrFullscreen } from './ui-effects.js?v=202701020402';
import { extractEdgeInvokeError } from './quick-pos-pending.js?v=202701020402';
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
    panelState, syncBodyModalLock, formatPaymentMethodLabel, client, forms, modal, itemsList, guardEl,
    emailInput, emailGroup, phoneCountrySelect, phoneInput, modalBody, successScreen, submitLabelEl,
    expandClientSection, contactModeIndicator, getSavedShopContactMode, saveShopContactMode,
    getDefaultBizCountry, ensureBizPhoneSelect, setContactMode, fmtMoney, defaultDateString,
    collectFormData, isFormDirty, readDraft, syncDraftButton, clearDraft, saveDraft, applyDraft,
    resetItemRows, readItemRows, updateTotalPreview, bizLang, bizT, validateCustomerContactField,
    validateAllItemRows, clearAllValidationState, loadCustomerHistory, hideAutocomplete,
    cleanupWalkinClaimChannel, watchWalkinClaim, buildReceiptVerifyUrl, buildReceiptSharePayload,
    shareReceiptViaSystemOrCopy, handleDownloadBizPdf, stats, list, posSelect, renderPosSelect, renderReceiptLocationSelect, loadTerminals,
    syncCashierSubmitState, catalogPickerModal, closeCatalogPickerModal, triggerOnboardingCelebrationIfPending,
    markOnboardingStep, renderShopOnboarding, generateIssueIdempotencyKey, resetPendingIssueKey,
    refreshDashboard, loadReceiptGenerator,
}) {
    let successQrRenderSeq = 0;
    let retryIssue = null;
    let cancelForceConfirm = false;
    let accessCheckFailed = null;
    let accessCheckRetrying = false;
    let currencyConflict = null;
    const issueStatusEl = document.getElementById('issue-receipt-unknown');
    const cancelIssueBtn = document.getElementById('cancel-pending-issue-btn');
    const accessWarnEl = document.getElementById('issue-receipt-access-warning');
    const accessWarnMsgEl = document.getElementById('issue-receipt-access-warning-msg');
    const retryAccessBtn = document.getElementById('issue-receipt-retry-access-btn');
    const currencyWarnEl = document.getElementById('issue-receipt-currency-warning');
    const currencyWarnMsgEl = document.getElementById('issue-receipt-currency-warning-msg');
    const currencyReviewBtn = document.getElementById('issue-receipt-currency-review-btn');
    const currencyClearBtn = document.getElementById('issue-receipt-currency-clear-btn');
    const currencyCancelClearBtn = document.getElementById('issue-receipt-currency-cancel-clear-btn');
    const editableReceipt = forms.receipt?.querySelector('.terminal-form-col');
    const saveDraftBtn = document.getElementById('header-save-draft-btn');

    function syncCashierCurrencyGuardUI() {
        const active = Boolean(currencyConflict);
        panelState.cashierCurrencyBlocked = active;
        currencyWarnEl?.classList.toggle('is-hidden', !active);
        if (!active) {
            if (currencyWarnMsgEl) currencyWarnMsgEl.textContent = '';
            currencyCancelClearBtn?.classList.add('is-hidden');
            return;
        }
        const msg = currencyConflict.refreshFailed
            ? (window.t('biz_currency_profile_refresh_failed') || "Couldn't refresh the business currency right now. Try again before issuing.")
            : buildCurrencyConflictMessage((k, p) => window.t(k, p), {
                fromCurrency: currencyConflict.fromCurrency,
                toCurrency: currencyConflict.toCurrency,
                legacyUnknown: currencyConflict.legacyUnknown,
            });
        if (currencyWarnMsgEl) currencyWarnMsgEl.textContent = msg;
        if (currencyReviewBtn) {
            currencyReviewBtn.textContent = currencyConflict.reviewingPrices
                ? window.t('biz_currency_confirm_prices_btn', { to: currencyConflict.toCurrency })
                : window.t('biz_currency_review_prices_btn');
        }
        if (currencyClearBtn) {
            currencyClearBtn.textContent = currencyConflict.confirmClear
                ? window.t('biz_currency_clear_confirm_btn')
                : window.t('qpos_clear_cart_btn');
        }
        currencyCancelClearBtn?.classList.toggle('is-hidden', !currencyConflict.confirmClear);
        if (currencyCancelClearBtn) {
            currencyCancelClearBtn.textContent = window.t('biz_currency_clear_cancel_btn');
        }
    }

    function checkCashierCurrencyState() {
        if (retryIssue || !panelState.currentShop) {
            if (!retryIssue) {
                currencyConflict = null;
                syncCashierCurrencyGuardUI();
            }
            return false;
        }
        const items = readItemRows();
        const evaluation = evaluateCartCurrencyConflict({
            cartCurrency: panelState.cashierCartCurrency,
            shopCurrency: panelState.currentShop.currency,
            hasItems: items.length > 0 && hasMonetaryValues(items),
            hasMonetary: hasMonetaryValues(items),
            legacyUnknownCurrency: panelState.cashierDraftLegacyUnknownCurrency,
        });
        if (evaluation.conflict) {
            const sameConflict = currencyConflict
                && currencyConflict.fromCurrency === evaluation.fromCurrency
                && currencyConflict.toCurrency === evaluation.toCurrency
                && currencyConflict.legacyUnknown === (evaluation.reason === 'legacy_unknown');
            if (!sameConflict) {
                currencyConflict = {
                    fromCurrency: evaluation.fromCurrency,
                    toCurrency: evaluation.toCurrency,
                    legacyUnknown: evaluation.reason === 'legacy_unknown',
                    reviewingPrices: false,
                    confirmClear: false,
                    refreshFailed: false,
                };
            }
            syncCashierCurrencyGuardUI();
            return true;
        }
        if (currencyConflict && !currencyConflict.reviewingPrices) {
            currencyConflict = null;
            syncCashierCurrencyGuardUI();
        }
        return Boolean(currencyConflict);
    }

    async function handleServerCurrencyMismatch(shopId, receivedCurr, expectedCurrFromServer) {
        const refreshed = await refreshShopCurrencyFromServer(client, shopId);
        if (panelState.currentShop?.id !== shopId) return; // stale response after shop switch
        const nextShopCurr = refreshed.currency
            || normalizeCartCurrency(expectedCurrFromServer)
            || resolveInitialCartCurrency(panelState.currentShop.currency);
        if (nextShopCurr && panelState.currentShop) {
            panelState.currentShop.currency = nextShopCurr;
            if (refreshed.country) panelState.currentShop.country = refreshed.country;
        }
        const fromCurr = normalizeCartCurrency(receivedCurr)
            || panelState.cashierCartCurrency
            || null;
        if (fromCurr) {
            panelState.cashierCartCurrency = fromCurr;
            panelState.cashierDraftLegacyUnknownCurrency = false;
        }
        currencyConflict = {
            fromCurrency: fromCurr,
            toCurrency: nextShopCurr,
            legacyUnknown: !fromCurr,
            reviewingPrices: false,
            confirmClear: false,
            refreshFailed: !refreshed.ok && !normalizeCartCurrency(expectedCurrFromServer),
        };
        syncCashierCurrencyGuardUI();
        updateTotalPreview();
        saveDraft();
        window.showToast(
            currencyConflict.refreshFailed
                ? window.t('biz_currency_profile_refresh_failed')
                : buildCurrencyConflictMessage((k, p) => window.t(k, p), {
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
            // Step 1: Enter explicit price review mode in the new business currency.
            // Issuing stays blocked until the user explicitly confirms prices in the new currency.
            currencyConflict.reviewingPrices = true;
            panelState.cashierCartCurrency = currencyConflict.toCurrency;
            panelState.cashierDraftLegacyUnknownCurrency = false;
            syncCashierCurrencyGuardUI();
            updateTotalPreview();
            const firstPriceInput = itemsList?.querySelector('[data-field="price"]');
            firstPriceInput?.focus();
            firstPriceInput?.select?.();
            return;
        }
        // Step 2: User explicitly confirmed prices in the new business currency.
        const confirmedCurr = currencyConflict.toCurrency;
        panelState.cashierCartCurrency = confirmedCurr;
        panelState.cashierDraftLegacyUnknownCurrency = false;
        currencyConflict = null;
        resetPendingIssueKey();
        syncCashierCurrencyGuardUI();
        updateTotalPreview();
        saveDraft();
    });

    currencyClearBtn?.addEventListener('click', () => {
        if (!currencyConflict) return;
        if (!currencyConflict.confirmClear) {
            currencyConflict.confirmClear = true;
            syncCashierCurrencyGuardUI();
            return;
        }
        currencyConflict = null;
        panelState.cashierCartCurrency = null;
        panelState.cashierDraftLegacyUnknownCurrency = false;
        resetPendingIssueKey();
        clearDraft();
        forms.receipt?.reset();
        resetItemRows();
        syncCashierCurrencyGuardUI();
        updateTotalPreview();
    });

    currencyCancelClearBtn?.addEventListener('click', () => {
        if (!currencyConflict) return;
        currencyConflict.confirmClear = false;
        syncCashierCurrencyGuardUI();
    });

    function syncCashierAccessGuardUI() {
        const blocked = Boolean(accessCheckFailed);
        panelState.cashierAccessBlocked = blocked;
        accessWarnEl?.classList.toggle('is-hidden', !blocked);
        if (accessWarnMsgEl) {
            accessWarnMsgEl.textContent = blocked ? window.t('biz_access_check_failed') : '';
        }
        if (retryAccessBtn) {
            retryAccessBtn.textContent = window.t('biz_retry_access_check_btn');
            retryAccessBtn.disabled = accessCheckRetrying;
        }
    }

    retryAccessBtn?.addEventListener('click', async () => {
        if (!accessCheckFailed || accessCheckRetrying || typeof panelState.verifyAndSyncBusinessAccess !== 'function') return;
        const target = { ...accessCheckFailed };
        accessCheckRetrying = true;
        syncCashierAccessGuardUI();
        try {
            const res = await panelState.verifyAndSyncBusinessAccess({
                shopId: target.shopId,
                locationId: target.locationId,
            });
            if (res.status === 'access_revoked') {
                accessCheckFailed = null;
                window.showToast(window.t('biz_access_suspended_or_revoked'), 'error');
            } else if (res.status === 'location_revoked') {
                accessCheckFailed = null;
                window.showToast(
                    window.t(target.code === 'location_archived' ? 'issue_validation_failed' : 'issue_forbidden'),
                    'error'
                );
            } else if (res.status === 'active') {
                accessCheckFailed = null;
            } else {
                window.showToast(window.t('biz_access_check_failed'), 'warning');
            }
        } finally {
            accessCheckRetrying = false;
            syncCashierAccessGuardUI();
        }
    });

    function setIssueRetry(pending) {
        retryIssue = pending;
        cancelForceConfirm = false;
        const defaultKey = panelState.contactMode === 'pass' ? 'vp_scan' : 'issue_receipt_submit';
        const key = pending ? 'issue_retry_submit' : defaultKey;
        if (submitLabelEl) {
            submitLabelEl.dataset.i18n = key;
            submitLabelEl.textContent = window.t(key);
        }
        issueStatusEl?.classList.toggle('is-hidden', !pending);
        cancelIssueBtn?.classList.toggle('is-hidden', !pending);
        if (cancelIssueBtn) {
            cancelIssueBtn.dataset.i18n = 'issue_cancel_pending';
            cancelIssueBtn.textContent = window.t('issue_cancel_pending');
        }
        if (issueStatusEl) issueStatusEl.textContent = pending ? window.t('issue_result_unknown') : '';
        if (editableReceipt) editableReceipt.inert = Boolean(pending);
        if (saveDraftBtn) saveDraftBtn.disabled = Boolean(pending);
    }

    window.addEventListener('business-lang-changed', () => {
        if (retryIssue && issueStatusEl) issueStatusEl.textContent = window.t('issue_result_unknown');
        if (accessCheckFailed) syncCashierAccessGuardUI();
        if (currencyConflict) syncCashierCurrencyGuardUI();
    });

    window.addEventListener('business-shop-updated', () => {
        checkCashierCurrencyState();
        updateTotalPreview();
    });

    function getPendingIssue(draft) {
        if (!draft?.pendingIssue?.key) return null;
        try {
            const payload = JSON.parse(draft.pendingIssue.fingerprint);
            if (payload?.shop_id === panelState.currentShop?.id) {
                return { ...payload, idempotency_key: draft.pendingIssue.key };
            }
        } catch (_) { /* Ignore legacy drafts without a valid submitted payload. */ }
        return null;
    }


    function renderEmailDeliveryWarning({ customer_email, email_sent, email_reason }) {
        const warning = document.getElementById('receipt-success-email-warning');
        if (!warning) return;
        const reasonKeys = {
            delivery_failed: 'success_email_delivery_failed',
            delivery_unknown: 'success_email_delivery_unknown',
            daily_limit_reached: 'success_email_limit',
            not_configured: 'success_email_not_configured',
            quota_unavailable: 'success_email_quota_unavailable',
        };
        const key = customer_email && !email_sent ? reasonKeys[email_reason] : null;
        warning.classList.toggle('is-hidden', !key);
        if (key) warning.dataset.i18n = key;
        else delete warning.dataset.i18n;
        warning.textContent = key ? window.t(key) : '';
    }

    function showSuccessScreen(receiptData) {
        haptic([12, 40, 18]);
        panelState.lastIssuedReceipt = receiptData;
        renderEmailDeliveryWarning(receiptData);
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
            const isPassChannel = receiptData.delivery_channel === 'buyer_pass';
            const contactLines = isPassChannel ? [] : getCustomerContactLines(receiptData);
            emailEl.textContent = '';
            if (isPassChannel) {
                const badge = document.createElement('span');
                badge.className = 'success-email-sent-badge';
                badge.innerHTML = '<i class="fa-solid fa-wallet" aria-hidden="true"></i> Valuon Pass';
                emailEl.appendChild(badge);
            } else if (contactLines.length === 0) {
                emailEl.textContent = receiptData.claim_token
                    ? (t.customer_qr_label || (bizLang() !== 'ru' ? 'Walk-in QR' : 'Выдача по QR'))
                    : (window.t('ui_not_specified'));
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
            if (receiptData.items_unloaded && (!Array.isArray(items) || items.length === 0)) {
                itemsCountEl.textContent = '—';
            } else {
                const count = Array.isArray(items) ? items.length : 1;
                itemsCountEl.textContent = bizLang() !== 'ru'
                    ? (count === 1 ? '1 item' : `${count} items`)
                    : `${count} ${pluralRu(count, 'позиция', 'позиции', 'позиций')}`;
            }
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
            if (panelState.currentShop?.id) {
                refreshDashboard(client, panelState.currentShop.id, stats, list).then(() => {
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

            const qrBoxEl = document.getElementById('receipt-success-qr-box');
            const setSuccessQrError = (onRetry) => {
                if (!qrBoxEl) return;
                qrBoxEl.querySelector('.qr-load-error')?.remove();
                qrBoxEl.classList.toggle('has-qr-error', Boolean(onRetry));
                if (!onRetry) return;
                const t = bizT();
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
                qrBoxEl.appendChild(errEl);
            };

            const loadSuccessQr = () => {
                if (qrImg) qrImg.removeAttribute('src');
                setSuccessQrError(null);
                const qrSeq = ++successQrRenderSeq;
                loadReceiptGenerator().then((rg) => {
                    if (qrSeq !== successQrRenderSeq) return;
                    const { data: qrData } = rg.buildQrPayload({
                        ...receiptData,
                        tax_id: panelState.currentShop?.tax_id,
                        shop_id: receiptData.shop_id || panelState.currentShop?.id
                    });
                    if (!qrImg || !qrData) {
                        setSuccessQrError(loadSuccessQr);
                        return;
                    }
                    const renderQr = () => {
                        if (qrSeq !== successQrRenderSeq) return;
                        const qrDataUrl = rg.generateQRDataURL(qrData, 220);
                        if (qrDataUrl) {
                            qrImg.src = qrDataUrl;
                            setSuccessQrError(null);
                        } else {
                            setSuccessQrError(loadSuccessQr);
                        }
                    };
                    if (typeof qrcode !== 'undefined') {
                        renderQr();
                    } else {
                        rg.ensureQrLibLoaded().then(renderQr).catch(() => {
                            if (qrSeq === successQrRenderSeq) setSuccessQrError(loadSuccessQr);
                        });
                    }
                }).catch(() => {
                    if (qrSeq === successQrRenderSeq) setSuccessQrError(loadSuccessQr);
                });
            };
            loadSuccessQr();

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
        if (panelState.lastIssuedReceipt) {
            shareReceiptViaSystemOrCopy(panelState.lastIssuedReceipt);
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
                window.showToast(window.t('ui_receipt_link_copied'), 'success');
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

    document.getElementById('success-download-btn')?.addEventListener('click', async (e) => {
        await handleDownloadBizPdf(e.currentTarget, panelState.lastIssuedReceipt, panelState.currentShop);
        markOnboardingStep('shared');
    });
    document.getElementById('success-new-btn')?.addEventListener('click', () => {
        // Сбрасываем подпись кнопки самым первым действием — до того, как
        // что-либо ниже потенциально может выбросить исключение и оборвать
        // остальной сброс формы, оставив старую сумму на экране.
        const resetSubmitLabel = () => {
            if (!submitLabelEl) return;
            const isPass = panelState.contactMode === 'pass';
            const t = bizT();
            submitLabelEl.dataset.i18n = isPass ? 'vp_scan' : 'issue_receipt_submit';
            submitLabelEl.textContent = isPass
                ? window.t('vp_scan')
                : (t.issue_receipt_submit || (bizLang() !== 'ru' ? 'Issue Receipt' : 'Выписать чек'));
        };
        resetSubmitLabel();

        hideSuccessScreen({
            instant: false,
            onSwap: () => {
                try {
                    clearDraft();
                    clearAllValidationState();
                    forms.receipt?.reset();
                    renderReceiptLocationSelect?.();
                    renderPosSelect();
                    resetItemRows();
                    if (phoneInput) phoneInput.value = '';
                    ensureBizPhoneSelect(getDefaultBizCountry());
                    setContactMode(getSavedShopContactMode(), { instant: true });
                    const dateInput = forms.receipt?.querySelector('[name="purchase_date"]');
                    if (dateInput) {
                        dateInput.value = defaultDateString();
                        if (dateInput._cdp) dateInput._cdp.syncDisplay();
                        panelState.baselineDate = dateInput.value;
                    }
                    panelState.loadedDraftBaseline = collectFormData();
                    updateTotalPreview();
                } catch (err) {
                    console.error('Не удалось полностью сбросить форму для нового чека:', err);
                }

                resetSubmitLabel();
                requestAnimationFrame(resetSubmitLabel);
                if (window.innerWidth > 768) {
                    if (panelState.contactMode === 'phone') {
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

    function showGuard() {
        if (!guardEl) return;
        guardEl.classList.remove('closing');
        panelState.guardVisible = true;
        guardEl.classList.remove('is-hidden');
        const firstBtn = guardEl.querySelector('#draft-save-btn');
        if (firstBtn) firstBtn.focus();
    }

    function hideGuard() {
        if (!guardEl || guardEl.classList.contains('is-hidden')) return;
        panelState.guardVisible = false;
        if (guardEl.classList.contains('closing')) return;
        guardEl.classList.add('closing');
        setTimeout(() => {
            guardEl.classList.remove('closing');
            guardEl.classList.add('is-hidden');
        }, 180);
    }

    const cashierHistoryKey = 'valuonCashier';

    function pushCashierHistory() {
        if (!window.history.state?.[cashierHistoryKey]) {
            window.history.pushState({ ...window.history.state, [cashierHistoryKey]: true }, '');
        }
    }

    window.addEventListener('popstate', (event) => {
        if (!modal.el || modal.el.classList.contains('is-hidden') || modal.el.classList.contains('closing') ||
            event.state?.[cashierHistoryKey]) return;
        const pickerOpen = catalogPickerModal && !catalogPickerModal.classList.contains('is-hidden');
        const issued = successScreen && !successScreen.classList.contains('is-hidden');
        if (panelState.issuingClose || pickerOpen || panelState.guardVisible || (!issued && !retryIssue && isFormDirty())) {
            pushCashierHistory();
        }
        requestClose();
    });

    let focusScrollFrame = 0;
    function keepCashierInputVisible() {
        if (focusScrollFrame) return;
        focusScrollFrame = requestAnimationFrame(() => {
            focusScrollFrame = 0;
            const input = document.activeElement;
            if (window.innerWidth > 768 || !modalBody?.contains(input) || !input.matches('input, textarea, select')) return;

            const viewport = window.visualViewport;
            const body = modalBody.getBoundingClientRect();
            const top = Math.max(body.top, viewport?.offsetTop || 0) + 12;
            const bottom = Math.min(body.bottom, (viewport?.offsetTop || 0) + (viewport?.height || window.innerHeight)) - 12;
            if (bottom <= top) return;
            const field = input.getBoundingClientRect();
            if (field.bottom > bottom) modalBody.scrollTop += field.bottom - bottom;
            else if (field.top < top) modalBody.scrollTop += field.top - top;
        });
    }
    window.visualViewport?.addEventListener('resize', keepCashierInputVisible);
    window.addEventListener('resize', keepCashierInputVisible);

    function forceClose() {
        const el = modal.el;
        accessCheckFailed = null;
        accessCheckRetrying = false;
        syncCashierAccessGuardUI();
        if (!el || el.classList.contains('closing')) return;
        hideGuard();
        el.classList.add('closing');
        if (window.history.state?.[cashierHistoryKey]) window.history.back();
        setTimeout(() => {
            el.classList.remove('closing');
            el.classList.add('is-hidden');
            el.setAttribute('aria-hidden', 'true');
            syncBodyModalLock();
            panelState.baselineDate = '';
            forms.receipt?.reset();
            renderReceiptLocationSelect?.();
            renderPosSelect();
            resetItemRows();
            if (phoneInput) phoneInput.value = '';
            setContactMode(getSavedShopContactMode(), { instant: true });
            syncDraftButton();
            clearAllValidationState();
            hideAutocomplete();
            hideSuccessScreen();
            panelState.lastIssuedReceipt = null;
            setIssueRetry(null);
            if (typeof CustomSelect !== 'undefined') {
                const pay = modal.el?.querySelector('[name="payment_method"]');
                if (pay && pay._cs) pay._cs.refresh();
                if (phoneCountrySelect && phoneCountrySelect._cs) phoneCountrySelect._cs.refresh();
            }
            triggerOnboardingCelebrationIfPending();
        }, 250);
    }

    function requestClose() {
        if (panelState.issuingClose) return;
        if (catalogPickerModal && !catalogPickerModal.classList.contains('is-hidden')) {
            closeCatalogPickerModal();
            return;
        }
        if (successScreen && !successScreen.classList.contains('is-hidden')) {
            forceClose();
            return;
        }
        if (panelState.guardVisible) {
            hideGuard();
            return;
        }
        if (retryIssue) {
            forceClose();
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
            : (t.email_quota_today || (isEn ? 'Auto-email receipt ({used}/{limit} today)' : 'Автоотправка на email ({used}/{limit} сегодня)'));
        const formatted = text.replace('{used}', String(used)).replace('{limit}', String(limit));
        const iconCls = isLimit ? 'fa-solid fa-circle-exclamation' : 'fa-regular fa-paper-plane';
        pill.innerHTML = `<i class="${iconCls}" aria-hidden="true"></i> <span>${escapeHtml(formatted)}</span>`;
    }

    async function refreshShopEmailQuota() {
        if (!panelState.currentShop?.id) return;
        try {
            const { data, error } = await client.rpc('get_shop_email_quota', { p_shop_id: panelState.currentShop.id });
            if (!error && data && typeof data.limit === 'number') {
                renderEmailQuotaPill(data);
            }
        } catch (_) { /* non-critical */ }
    }

    function toggleModal(show, { resumeDraft = false } = {}) {
        if (!modal.el) return;

        if (show) {
            if (!panelState.currentShop) {
                window.showToast(window.t('ui_create_a_shop_first'), 'warning');
                return;
            }
            if (!modal.el.classList.contains('is-hidden')) return;
            pushCashierHistory();

            hideGuard();
            hideSuccessScreen();
            clearAllValidationState();
            hideAutocomplete();
            loadCustomerHistory();
            if (cachedEmailQuota) renderEmailQuotaPill(cachedEmailQuota);
            refreshShopEmailQuota();
            const storedDraft = readDraft();
            const pending = getPendingIssue(storedDraft);
            const draft = resumeDraft || pending ? storedDraft : null;
            panelState.resumedDraft = Boolean(draft);
            panelState.pendingIssueIdempotencyKey = draft?.pendingIssue?.key || null;
            panelState.pendingIssueFingerprint = draft?.pendingIssue?.fingerprint || null;
            if (draft) {
                applyDraft(draft);
            } else {
                currencyConflict = null;
                panelState.cashierCartCurrency = null;
                panelState.cashierDraftLegacyUnknownCurrency = false;
                forms.receipt?.reset();
                renderReceiptLocationSelect?.();
                resetItemRows();
                if (phoneInput) phoneInput.value = '';
                ensureBizPhoneSelect(getDefaultBizCountry());
                setContactMode(getSavedShopContactMode(), { instant: true });
                expandClientSection();
            }
            checkCashierCurrencyState();

            const dateInput = forms.receipt?.querySelector('[name="purchase_date"]');
            if (!draft?.purchase_date && dateInput) {
                const now = defaultDateString();
                dateInput.value = now;
                if (dateInput._cdp) dateInput._cdp.syncDisplay();
            } else if (draft?.purchase_date && dateInput) {
                dateInput.value = draft.purchase_date;
                if (dateInput._cdp) dateInput._cdp.syncDisplay();
            }
            if (dateInput) panelState.baselineDate = dateInput.value;

            renderPosSelect(draft ? (draft.pos_terminal_id ?? '') : undefined);
            panelState.loadedDraftBaseline = collectFormData();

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
            setIssueRetry(pending);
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
        if (retryIssue || panelState.issuingClose) return;
        const d = collectFormData();
        const dl = (window.getValuonLang ? window.getValuonLang() : 'en');
        const t = window.businessTranslations?.[dl] || {};
        if (!panelState.resumedDraft && !isFormDirty(d)) {
            window.showToast(t.draft_empty_hint || (dl !== 'ru' ? 'Fill in at least one field to save a draft' : 'Заполните хотя бы одно поле для сохранения черновика'), 'warning');
            return;
        }
        const res = saveDraft();
        if (res === 'error') {
            window.showToast(window.t('ui_could_not_save_the_draft'), 'error');
            return;
        }
        window.showToast(t.draft_saved || 'Черновик сохранён', 'success');
        hideGuard();
        forceClose();
    }

    attachModalA11y(modal.el, {
        mode: 'hidden',
        swipeToDismiss: false,
        beforeClose: () => !catalogPickerModal || catalogPickerModal.classList.contains('is-hidden'),
        onClose: () => requestClose()
    });

    document.getElementById('header-save-draft-btn')?.addEventListener('click', handleExplicitSaveDraft);

    modal.closeBtn?.addEventListener('click', () => requestClose());
    modal.cancelBtn?.addEventListener('click', () => requestClose());
    modal.el?.addEventListener('click', (e) => {
        if (e.target === modal.el || e.target.classList.contains('modal-backdrop')) requestClose();
    });

    document.getElementById('draft-save-btn')?.addEventListener('click', () => {
        const res = saveDraft();
        if (res === 'error') {
            window.showToast(window.t('ui_could_not_save_the_draft'), 'error');
            return;
        }
        if (res === 'saved') {
            const t = bizT();
            window.showToast(t.draft_saved || 'Черновик сохранён', 'success');
        }
        hideGuard();
        forceClose();
    });
    document.getElementById('draft-discard-btn')?.addEventListener('click', () => {
        if (retryIssue || panelState.issuingClose) return;
        resetPendingIssueKey();
        clearDraft();
        hideGuard();
        forceClose();
    });
    document.getElementById('draft-cancel-btn')?.addEventListener('click', () => {
        hideGuard();
    });

    function prepareIssue(form) {
        const contactValid = validateCustomerContactField(true);
        const itemsValid = validateAllItemRows(true);
        if (!contactValid || !itemsValid) {
            if (!contactValid) {
                expandClientSection();
                emailGroup?.scrollIntoView({ block: 'center', behavior: 'smooth' });
                if (panelState.contactMode === 'phone') phoneInput?.focus();
                else emailInput?.focus();
            } else {
                const firstInvalidRow = itemsList?.querySelector('[data-item-row].is-invalid');
                firstInvalidRow?.querySelector('[data-field="item_name"]')?.focus();
                firstInvalidRow?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
            }
            return;
        }

        const fd = new FormData(form);
        let email = null;
        let normalizedPhone = null;
        const isWalkIn = panelState.contactMode === 'qr';

        if (panelState.contactMode === 'phone') {
            normalizedPhone = normalizePhone(phoneCountrySelect?.value, phoneInput?.value || '');
            if (!normalizedPhone) {
                window.showToast(window.t('ui_enter_a_valid_customer_phone_number'), 'warning');
                return;
            }
        } else if (panelState.contactMode === 'email') {
            email = String(fd.get('customer_email') || '').toLowerCase().trim();
            const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
            if (!emailRegex.test(email)) {
                window.showToast(window.t('ui_enter_a_valid_customer_email'), 'warning');
                return;
            }
        }

        const rawPurchaseDate = String(fd.get('purchase_date') || '').trim();
        if (!rawPurchaseDate || Number.isNaN(new Date(rawPurchaseDate).getTime())) {
            window.showToast(
                window.t('ui_please_select_a_valid_purchase_date'),
                'warning'
            );
            forms.receipt?.querySelector('[name="purchase_date"]')?.focus();
            return;
        }

        const items = readItemRows();
        if (items.length > 200) {
            window.showToast(
                window.t('ui_a_receipt_cannot_contain_more_than'),
                'warning'
            );
            return;
        }
        if (items.length === 0 || items.some(it => !it.itemName || it.qty <= 0 || it.warrantyMonths < 0 || Number.isNaN(it.warrantyMonths))) {
            window.showToast(
                window.t('ui_fill_in_every_line_item_product'),
                'warning'
            );
            return;
        }

        const fdPosId = fd.get('pos_terminal_id');
        const posTerm = panelState.currentTerminals.find((x) => x.id === fdPosId && x.is_active) || null;

        const hasTzSuffix = /(?:Z|[+-]\d{2}:\d{2})$/i.test(rawPurchaseDate);
        const isoPurchaseDate = hasTzSuffix
            ? rawPurchaseDate
            : new Date(rawPurchaseDate).toISOString();

        const locationGroup = document.getElementById('receipt-location-group');
        const locationSelectVisible = Boolean(locationGroup && !locationGroup.classList.contains('is-hidden'));
        const selectedLocationId = String(fd.get('location_id') || '').trim();
        if (locationSelectVisible && !selectedLocationId) {
            window.showToast(
                bizLang() === 'ru' ? 'Выберите активную точку для выдачи чека' : 'Select an active location to issue a receipt',
                'warning'
            );
            return;
        }
        const fdLocationId = selectedLocationId || panelState.issuingLocationId || null;
        if (checkCashierCurrencyState()) {
            currencyReviewBtn?.focus();
            return null;
        }
        const expectedCurrency = panelState.cashierCartCurrency
            || resolveInitialCartCurrency(panelState.currentShop.currency);
        if (!panelState.cashierCartCurrency) {
            panelState.cashierCartCurrency = expectedCurrency;
        }
        const invokeBody = {
            shop_id: panelState.currentShop.id,
            ...(fdLocationId ? { location_id: fdLocationId } : {}),
            expected_currency: expectedCurrency,
            lang: bizLang(),
            purchase_date: isoPurchaseDate,
            payment_method: fd.get('payment_method'),
            pos_terminal_id: posTerm ? posTerm.id : null,
            items: items.map((it) => ({
                item_name: it.itemName,
                item_kind: it.itemKind || 'product',
                ...(it.catalogSku && it.catalogSku.trim() ? { sku: it.catalogSku.trim().slice(0, 80) } : {}),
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

        return { invokeBody, items };
    }

    async function sendIssue(invokeBody, cancelPendingIssue) {
        try {
            return await client.functions.invoke('issue-receipt', cancelPendingIssue
                ? { method: 'PUT', body: { shop_id: invokeBody.shop_id, idempotency_key: invokeBody.idempotency_key } }
                : { body: invokeBody });
        } catch (error) {
            return { data: null, error };
        }
    }

    if (forms.receipt) {
        forms.receipt.addEventListener('submit', async (e) => {
            e.preventDefault();
            const btn = document.getElementById('issue-receipt-submit-btn');
            const cancelPendingIssue = Boolean(cancelIssueBtn && e.submitter === cancelIssueBtn);
            if (panelState.issuingClose || btn.disabled || !panelState.currentShop) return;
            if (!cancelPendingIssue && panelState.cashierTerminalsBlocked) {
                const retryBtn = document.getElementById('pos-select-retry-btn');
                if (retryBtn && retryBtn.style.display !== 'none') retryBtn.focus();
                else document.getElementById('pos-allow-without-checkbox')?.focus();
                return;
            }
            if (cancelPendingIssue && !retryIssue) return;
            if (retryIssue && retryIssue.shop_id !== panelState.currentShop.id) return;

            if (cancelPendingIssue && cancelForceConfirm) {
                resetPendingIssueKey();
                saveDraft();
                setIssueRetry(null);
                window.showToast(window.t('issue_pending_cancelled'), 'success');
                return;
            }

            const activeBtn = cancelPendingIssue ? cancelIssueBtn : btn;
            btn.disabled = true;
            if (cancelIssueBtn) cancelIssueBtn.disabled = true;
            panelState.issuingClose = true;
            activeBtn?.classList.add('is-loading');

            try {
                const prepared = retryIssue
                    ? { invokeBody: { ...retryIssue, lang: bizLang() }, items: readItemRows() }
                    : prepareIssue(e.target);
                if (!prepared) return;
                const { invokeBody, items } = prepared;

                const executeIssue = async (reqBody, reqItems, isCancel, { inlinePass = false } = {}) => {
                    if (!retryIssue) {
                        const payloadFingerprint = JSON.stringify(reqBody.pass_binding_id
                            ? { shop_id: reqBody.shop_id, pass_action: 'recover', draft: reqBody.draft,
                                purchase_date: reqBody.purchase_date, payment_method: reqBody.payment_method }
                            : { ...reqBody, lang: undefined });
                        if (!panelState.pendingIssueIdempotencyKey || panelState.pendingIssueFingerprint !== payloadFingerprint) {
                            panelState.pendingIssueIdempotencyKey = generateIssueIdempotencyKey();
                            panelState.pendingIssueFingerprint = payloadFingerprint;
                        }
                        reqBody.idempotency_key = panelState.pendingIssueIdempotencyKey;
                        // Best-effort draft persistence before sending; never block issuance if storage is unavailable.
                        try { saveDraft(); } catch (_) { /* degrade to in-memory idempotency key */ }
                    }
                    if (editableReceipt) editableReceipt.inert = true;

                    // Signing, totals, customer lookup and the receipt/items write all
                    // happen server-side (Edge Function issue-receipt): the shop's
                    // private key is read only inside that function, by a service_role
                    // client, and never touches the browser.
                    let { data: issued, error: issueError } = await sendIssue(reqBody, isCancel);

                    // On 401 (stale/expired access token), refresh session once and retry
                    if (issueError && issueError.context?.status === 401) {
                        try {
                            const { data: refreshed } = await client.auth.refreshSession();
                            if (refreshed?.session) {
                                ({ data: issued, error: issueError } = await sendIssue(reqBody, isCancel));
                            }
                        } catch (_) { /* refresh failed — fall through to error handler */ }
                    }

                    const extractedErr = await extractEdgeInvokeError(issued, issueError);
                    const code = extractedErr.code;
                    if ((!issueError && isCancel && issued?.issue_cancelled === true) ||
                        (issueError?.context?.status === 409 && code === 'receipt_issue_cancelled')) {
                        resetPendingIssueKey();
                        saveDraft();
                        setIssueRetry(null);
                        if (reqBody.pos_terminal_id) await loadTerminals(reqBody.shop_id);
                        window.showToast(window.t('issue_pending_cancelled'), 'success');
                        return { ok: false };
                    }

                    if (issueError || !issued?.id) {
                        const status = extractedErr.status ?? issueError?.context?.status;
                        const isUnauth = status === 401;
                        if (isCancel) {
                            if (retryIssue?.pass_binding_id || retryIssue?.pass_action === 'recover') {
                                window.showToast(window.t('issue_result_unknown'), 'warning');
                                return { ok: false };
                            }
                            cancelForceConfirm = true;
                            if (cancelIssueBtn) {
                                cancelIssueBtn.dataset.i18n = 'issue_force_discard_btn';
                                cancelIssueBtn.textContent = window.t('issue_force_discard_btn');
                            }
                            window.showToast(window.t('issue_pending_cancel_failed'), 'warning');
                            logError('biz:cancelPendingIssue', issueError || code);
                            return { ok: false };
                        }
                        const resolvedCode = (isUnauth || code === 'unauthorized') ? 'unauthorized' : code;
                        if (resolvedCode === 'currency_mismatch') {
                            if (retryIssue || extractedErr.receiptExists === true) {
                                // Prior attempt outcome is unknown OR server confirmed a receipt ALREADY exists
                                // for this idempotency_key: NEVER drop pendingIssue or mint a fresh idempotency_key.
                                setIssueRetry(reqBody.pass_binding_id
                                    ? { ...JSON.parse(panelState.pendingIssueFingerprint), idempotency_key: reqBody.idempotency_key }
                                    : reqBody);
                                window.showToast(window.t('issue_result_unknown'), 'warning');
                                logError('biz:issueReceiptCurrencyRetryUnknown', issueError || code);
                                return { ok: false };
                            }
                            resetPendingIssueKey();
                            setIssueRetry(null);
                            await handleServerCurrencyMismatch(
                                reqBody.shop_id,
                                extractedErr.receivedCurrency || reqBody.expected_currency,
                                extractedErr.expectedCurrency
                            );
                            logError('biz:issueReceiptCurrencyMismatch', issueError || code);
                            return {
                                ok: false,
                                currencyMismatch: {
                                    expectedCurrency: extractedErr.expectedCurrency,
                                    receivedCurrency: extractedErr.receivedCurrency || reqBody.expected_currency,
                                },
                            };
                        }
                        const issueErrorMap = {
                            pass_unavailable: { key: 'vp_expired', type: 'warning' },
                            pass_disabled: { key: 'vp_error', type: 'warning' },
                            unauthorized: { key: 'issue_unauthorized', type: 'error' },
                            forbidden: { key: 'issue_forbidden', type: 'error' },
                            staff_access_revoked: { key: 'issue_forbidden', type: 'error' },
                            location_access_revoked: { key: 'issue_forbidden', type: 'error' },
                            location_archived: { key: 'issue_validation_failed', type: 'warning' },
                            shop_not_found: { key: 'issue_shop_not_found', type: 'error' },
                            invalid_purchase_date: { key: 'issue_invalid_purchase_date', type: 'warning' },
                            invalid_payment_method: { key: 'issue_invalid_payment_method', type: 'warning' },
                            invalid_pos_terminal: { key: 'issue_invalid_pos_terminal', type: 'warning' },
                            no_items: { key: 'issue_no_items', type: 'warning' },
                            too_many_items: { key: 'issue_too_many_items', type: 'warning' },
                            validation_failed: { key: 'issue_validation_failed', type: 'warning' },
                            shop_key_missing: { key: 'issue_shop_key_missing', type: 'error' },
                            signing_failed: { key: 'issue_shop_key_missing', type: 'error' },
                        };
                        const terminalRejected = status === 400 && resolvedCode === 'invalid_pos_terminal';
                        const mapped = resolvedCode === 'invalid_pos_terminal' && !terminalRejected
                            ? null : issueErrorMap[resolvedCode];
                        // A rejection on a retry cannot rule out a commit from an earlier request.
                        if (retryIssue || (!mapped && resolvedCode !== 'invalid_idempotency_key')) {
                            setIssueRetry(reqBody.pass_binding_id
                                ? { ...JSON.parse(panelState.pendingIssueFingerprint), idempotency_key: reqBody.idempotency_key }
                                : reqBody);
                        } else {
                            resetPendingIssueKey();
                            if (terminalRejected) renderPosSelect('');
                            saveDraft();
                            setIssueRetry(null);
                            if (terminalRejected) await loadTerminals(reqBody.shop_id, '');
                        }
                        if (!retryIssue && shouldVerifyAccessOnIssueError(status, resolvedCode)
                            && typeof panelState.verifyAndSyncBusinessAccess === 'function') {
                            const accessRes = await panelState.verifyAndSyncBusinessAccess({
                                shopId: reqBody.shop_id,
                                locationId: reqBody.location_id || null,
                            });
                            if (accessRes.status === 'access_revoked') {
                                accessCheckFailed = null;
                                syncCashierAccessGuardUI();
                                window.showToast(window.t('biz_access_suspended_or_revoked'), 'error');
                                logError('biz:issueReceipt', issueError || code);
                                return { ok: false };
                            }
                            if (accessRes.status === 'check_failed') {
                                accessCheckFailed = {
                                    shopId: reqBody.shop_id,
                                    locationId: reqBody.location_id || null,
                                    code: resolvedCode,
                                };
                                syncCashierAccessGuardUI();
                                window.showToast(window.t('biz_access_check_failed'), 'warning');
                                logError('biz:issueReceipt', issueError || code);
                                return { ok: false };
                            }
                            if (accessRes.status === 'location_revoked') {
                                accessCheckFailed = null;
                                syncCashierAccessGuardUI();
                                window.showToast(
                                    window.t(resolvedCode === 'location_archived' ? 'issue_validation_failed' : 'issue_forbidden'),
                                    'error'
                                );
                                logError('biz:issueReceipt', issueError || code);
                                return { ok: false };
                            }
                        }
                        if (inlinePass && resolvedCode === 'pass_unavailable') {
                            logError('biz:issueReceipt', issueError || code);
                            return { ok: false, retryScan: true, errorMessage: window.t('vp_expired') };
                        }
                        if (mapped || resolvedCode === 'invalid_idempotency_key' || retryIssue) {
                            window.showToast(window.t(mapped?.key || 'ui_receipt_issue_error'), mapped?.type || 'error');
                        }
                        logError('biz:issueReceipt', issueError || code);
                        return { ok: false };
                    }

                    const receiptLabel = issued.receipt_number ? ` #RCP-${issued.receipt_number}` : '';
                    window.showToast(window.t('issue_success', { label: receiptLabel }), 'success');
                    saveShopContactMode(panelState.contactMode);
                    resetPendingIssueKey();
                    clearDraft();
                    setIssueRetry(null);

                    if (issued.email_quota && typeof issued.email_quota.limit === 'number') {
                        renderEmailQuotaPill(issued.email_quota);
                    }
                    const resolvedLocId = issued.location_id || reqBody.location_id || null;
                    const resolvedLoc = resolvedLocId
                        ? (panelState.currentLocations || []).find((l) => String(l.id) === String(resolvedLocId)) || null
                        : null;
                    const authoritativeReceipt = await resolveAuthoritativeIssuedReceipt(client, issued, {
                        shop: panelState.currentShop,
                        location: resolvedLoc,
                        requestBody: reqBody,
                    });

                    const resolvedEmail = authoritativeReceipt.customer_email || null;
                    const resolvedPhone = authoritativeReceipt.customer_phone || null;

                    if (panelState.customerHistory) {
                        if (resolvedEmail) {
                            panelState.customerHistory.emails = panelState.customerHistory.emails.filter((c) => c.email !== resolvedEmail);
                            panelState.customerHistory.emails.unshift({ email: resolvedEmail, status: authoritativeReceipt.status });
                        }
                        if (resolvedPhone) {
                            panelState.customerHistory.phones = panelState.customerHistory.phones.filter((c) => c.phone !== resolvedPhone);
                            panelState.customerHistory.phones.unshift({ phone: resolvedPhone, status: authoritativeReceipt.status, email: resolvedEmail || '' });
                        }
                    }

                    showSuccessScreen(authoritativeReceipt);

                    panelState.issuingClose = false;
                    refreshDashboard(client, panelState.currentShop.id, stats, list).catch(() => {});
                    return { ok: true };
                };

                if (!retryIssue && panelState.contactMode === 'pass') {
                    saveDraft();
                    const { reviewPass } = await import('./buyer-pass.js?v=202701020402');
                    const payment = formatPaymentMethodLabel(invokeBody.payment_method, bizT(), bizLang());
                    const fmtPassMoney = (v) => formatMoneyInCurrency(v, invokeBody.expected_currency, bizLang());
                    const outcome = await reviewPass(client, invokeBody, items, fmtPassMoney, payment, async (binding) => {
                        if (panelState.currentShop?.id !== invokeBody.shop_id) return { ok: false };
                        return await executeIssue({ ...invokeBody, ...binding }, items, false, { inlinePass: true });
                    });
                    if (outcome?.currencyMismatch && !outcome.issued) {
                        // Resolve-phase currency_mismatch (before executeIssue ran)
                        if (!currencyConflict) {
                            await handleServerCurrencyMismatch(
                                invokeBody.shop_id,
                                outcome.currencyMismatch.receivedCurrency || invokeBody.expected_currency,
                                outcome.currencyMismatch.expectedCurrency
                            );
                        }
                        return;
                    }
                    if (!outcome || outcome.issued || outcome.handled || panelState.currentShop?.id !== invokeBody.shop_id) return;
                    Object.assign(invokeBody, outcome);
                }

                await executeIssue(invokeBody, items, cancelPendingIssue);
            } catch (err) {
                logError('biz:issueReceiptCatch', err);
                window.showToast(window.t('ui_error_issuing_receipt'), 'error');
            } finally {
                panelState.issuingClose = false;
                if (typeof syncCashierSubmitState === 'function' && !retryIssue) {
                    syncCashierSubmitState();
                } else {
                    btn.disabled = false;
                }
                if (cancelIssueBtn) {
                    cancelIssueBtn.disabled = false;
                    cancelIssueBtn.classList.remove('is-loading');
                }
                btn.classList.remove('is-loading');
                if (editableReceipt) editableReceipt.inert = Boolean(retryIssue);
                if (retryIssue) btn.focus();
            }
        });
    }

    return { toggleModal, forceClose };
}
