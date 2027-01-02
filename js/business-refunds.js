import { escapeHtml, logError } from './security.js?v=202701020458';
import { attachModalA11y } from './modal-a11y.js?v=202701020458';
import { getCustomerContactSummary } from './phone-utils.js?v=202701020458';
import { createSegmentedIndicator } from './segmented-indicator.js?v=202701020458';
import { attachHoldToConfirm } from './ui-effects.js?v=202701020458';

export function createPanel({
    panelState, syncBodyModalLock, getLifecycleStatus, isReceiptClosed, getVoidRemainingHours,
    calcLineRefundAmount, user, client, stats, list, generateIssueIdempotencyKey, refreshDashboard,
}) {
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
    const refundOpMemoryFallback = new Map();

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
            resetLifecyclePassState();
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

    function setLifecycleError(msg, { onCheckStatus } = {}) {
        if (!lcErrorEl) return;
        lcErrorEl.replaceChildren();
        if (!msg) return;
        const textSpan = document.createElement('span');
        textSpan.textContent = msg;
        lcErrorEl.appendChild(textSpan);
        if (typeof onCheckStatus === 'function') {
            const { lang, t } = getBizT();
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn btn-outline btn-sm';
            btn.style.marginLeft = '8px';
            btn.textContent = t.refund_check_status_btn || (lang !== 'ru' ? 'Check status' : 'Проверить состояние');
            btn.addEventListener('click', async () => {
                btn.disabled = true;
                await onCheckStatus();
            }, { once: true });
            lcErrorEl.appendChild(btn);
        }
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
        const currency = lcReceipt.currency || panelState.currentShop?.currency || 'EUR';
        const lineItems = Array.isArray(lcReceipt.receipt_items) ? lcReceipt.receipt_items : [];

        let totalDelta = 0;
        let allRemainingSelected = true;
        let anySelected = false;
        let selectableCount = 0;

        lineItems.forEach(it => {
            const qty = Math.max(1, parseInt(it.qty, 10) || 1);
            const already = Math.max(0, parseInt(it.refunded_qty, 10) || 0);
            const remaining = isReceiptClosed(lcReceipt) ? 0 : Math.max(0, qty - already);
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
            lcSelectAllBtn.disabled = selectableCount === 0;
            const key = (allRemainingSelected && selectableCount > 0) ? 'lifecycle_deselect_all' : 'lifecycle_select_all';
            lcSelectAllBtn.textContent = t[key] || (key === 'lifecycle_deselect_all' ? 'Снять выбор' : 'Выбрать все');
        }
    }

    function renderLifecycleItems() {
        if (!lcReceipt || !lcItemsList) return;
        const { lang, t } = getBizT();
        const currency = lcReceipt.currency || panelState.currentShop?.currency || 'EUR';
        const lineItems = Array.isArray(lcReceipt.receipt_items) ? lcReceipt.receipt_items : [];

        lcItemsList.innerHTML = lineItems.map(it => {
            const id = String(it.id || '');
            const qty = Math.max(1, parseInt(it.qty, 10) || 1);
            const already = Math.max(0, parseInt(it.refunded_qty, 10) || 0);
            const remaining = Math.max(0, qty - already);
            const exhausted = remaining <= 0 || isReceiptClosed(lcReceipt);
            const selQty = exhausted ? 0 : (lcSelections.get(id) || 0);
            const checked = selQty > 0;
            const previewAmt = checked ? calcLineRefundAmount(it, selQty) : calcLineRefundAmount(it, remaining);
            const subText = remaining <= 0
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
            const skuStr = typeof it.sku === 'string' ? it.sku.trim() : '';
            const skuHtml = skuStr
                ? `<span class="lifecycle-item-sku">SKU: ${escapeHtml(skuStr)}</span>`
                : '';
            const serialStr = typeof it.serial_number === 'string' ? it.serial_number.trim() : '';
            const serialHtml = serialStr
                ? `<span class="lifecycle-item-serial">S/N: ${escapeHtml(serialStr)}</span>`
                : '';

            return `
                <div class="lifecycle-item-row${checked ? ' is-selected' : ''}${exhausted ? ' is-exhausted' : ''}" data-item-id="${escapeHtml(id)}">
                    <input type="checkbox" class="lifecycle-item-check" data-item-id="${escapeHtml(id)}" ${checked ? 'checked' : ''} ${exhausted ? 'disabled' : ''}>
                    <div class="lifecycle-item-info">
                        <span class="lifecycle-item-name" title="${escapeHtml(it.item_name)}">${escapeHtml(it.item_name)}${svcBadgeHtml}</span>
                        ${skuHtml}
                        ${serialHtml}
                        <span class="lifecycle-item-sub">${escapeHtml(subText)}</span>
                    </div>
                    <div class="lifecycle-item-controls">
                        ${stepperHtml}
                        <span class="lifecycle-item-amount">${exhausted ? '—' : escapeHtml(window.formatCurrency(previewAmt, currency, lang))}</span>
                    </div>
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

    const lcPassModal = document.getElementById('lifecycle-pass-modal');
    const lcPassModalClose = document.getElementById('close-lifecycle-pass-modal');
    const lcPassModalSub = document.getElementById('lifecycle-pass-modal-sub');
    const lcPassCodeInput = document.getElementById('lifecycle-pass-code');
    const lcPassVerifyBtn = document.getElementById('lifecycle-pass-verify-btn');
    const lcPassSkipBtn = document.getElementById('lifecycle-pass-skip-btn');
    const lcPassErrorEl = document.getElementById('lifecycle-pass-error');
    let lcPassBinding = null;
    let lcPassVerifying = false;
    let pendingLifecycleExec = null;

    function resetLifecyclePassState() {
        lcPassBinding = null;
        lcPassVerifying = false;
        pendingLifecycleExec = null;
        if (lcPassCodeInput) {
            lcPassCodeInput.value = '';
            lcPassCodeInput.disabled = false;
        }
        if (lcPassVerifyBtn) lcPassVerifyBtn.disabled = false;
        if (lcPassSkipBtn) lcPassSkipBtn.disabled = false;
        if (lcPassErrorEl) lcPassErrorEl.textContent = '';
    }

    function closeLifecyclePassModal({ clearPending = true } = {}) {
        if (!lcPassModal || lcPassModal.classList.contains('is-hidden')) return;
        lcPassModal.classList.add('is-hidden');
        lcPassModal.setAttribute('aria-hidden', 'true');
        if (clearPending) {
            pendingLifecycleExec = null;
            lcPassBinding = null;
        }
        lcPassVerifying = false;
        if (lcPassCodeInput) lcPassCodeInput.disabled = false;
        if (lcPassVerifyBtn) lcPassVerifyBtn.disabled = false;
        if (lcPassSkipBtn) lcPassSkipBtn.disabled = false;
        syncBodyModalLock();
    }

    function openLifecyclePassModal(onProceed) {
        if (!lcPassModal || !lcReceipt) {
            onProceed(null);
            return;
        }
        const { t } = getBizT();
        const isStrict = lcAction === 'refund' && Boolean(panelState.currentShop?.require_pass_for_refund);
        pendingLifecycleExec = onProceed;
        lcPassBinding = null;
        lcPassVerifying = false;
        if (lcPassCodeInput) {
            lcPassCodeInput.value = '';
            lcPassCodeInput.disabled = false;
        }
        if (lcPassVerifyBtn) lcPassVerifyBtn.disabled = false;
        if (lcPassErrorEl) lcPassErrorEl.textContent = '';
        if (lcPassModalSub) {
            lcPassModalSub.textContent = isStrict
                ? (t.lifecycle_pass_required || 'Required')
                : (t.lifecycle_pass_optional || 'Optional');
            lcPassModalSub.classList.toggle('is-required', isStrict);
        }
        if (lcPassSkipBtn) {
            lcPassSkipBtn.classList.toggle('is-hidden', isStrict);
            lcPassSkipBtn.disabled = false;
        }
        lcPassModal.classList.remove('is-hidden');
        lcPassModal.setAttribute('aria-hidden', 'false');
        document.documentElement.classList.add('modal-open');
        requestAnimationFrame(() => lcPassCodeInput?.focus());
    }

    async function verifyLifecyclePassCode() {
        if (lcPassVerifying || !lcReceipt?.id || !panelState.currentShop?.id) return;
        const { t } = getBizT();
        const digits = String(lcPassCodeInput?.value || '').replace(/\D/g, '').slice(0, 6);
        if (digits.length !== 6) {
            if (lcPassErrorEl) lcPassErrorEl.textContent = t.lifecycle_pass_err_digits || 'Enter the 6-digit Valuon Pass code';
            lcPassCodeInput?.focus();
            return;
        }
        const targetReceiptId = lcReceipt.id;
        lcPassVerifying = true;
        if (lcPassErrorEl) lcPassErrorEl.textContent = '';
        if (lcPassCodeInput) lcPassCodeInput.disabled = true;
        if (lcPassVerifyBtn) lcPassVerifyBtn.disabled = true;
        if (lcPassSkipBtn) lcPassSkipBtn.disabled = true;
        try {
            const { data, error } = await client.functions.invoke('issue-receipt', {
                body: {
                    pass_action: 'verify_owner',
                    shop_id: panelState.currentShop.id,
                    receipt_id: targetReceiptId,
                    code: digits,
                },
            });
            if (lcReceipt?.id !== targetReceiptId || lcPassModal?.classList.contains('is-hidden')) return;
            let errCode = '';
            if (error) {
                try {
                    const ctxBody = await error.context?.json?.();
                    errCode = String(ctxBody?.error || '');
                } catch (_) { /* ignore */ }
                if (!errCode && error.context?.status === 429) errCode = 'rate_limited';
                throw new Error(errCode || 'pass_unavailable');
            }
            if (!data?.binding || !data?.verified) {
                throw new Error(String(data?.error || 'pass_unavailable'));
            }
            const proceed = pendingLifecycleExec;
            const binding = data.binding;
            closeLifecyclePassModal({ clearPending: false });
            if (typeof proceed === 'function') {
                proceed(binding);
            }
        } catch (err) {
            if (lcReceipt?.id !== targetReceiptId || lcPassModal?.classList.contains('is-hidden')) return;
            const code = String(err?.message || '');
            let msg = t.lifecycle_pass_err_invalid || 'Code is invalid or expired — ask the buyer to refresh Valuon Pass.';
            if (code === 'pass_owner_mismatch') {
                msg = t.lifecycle_pass_err_mismatch || 'This Valuon Pass belongs to another account, not the receipt owner!';
            } else if (code === 'rate_limited') {
                msg = t.lifecycle_pass_err_rate_limit || 'Too many attempts. Please wait a minute and try again.';
            }
            if (lcPassErrorEl) lcPassErrorEl.textContent = msg;
            if (lcPassCodeInput) {
                lcPassCodeInput.disabled = false;
                lcPassCodeInput.select?.();
                lcPassCodeInput.focus();
            }
            if (lcPassVerifyBtn) lcPassVerifyBtn.disabled = false;
            if (lcPassSkipBtn) lcPassSkipBtn.disabled = false;
        } finally {
            lcPassVerifying = false;
        }
    }

    lcPassVerifyBtn?.addEventListener('click', verifyLifecyclePassCode);
    lcPassSkipBtn?.addEventListener('click', () => {
        if (lcPassVerifying) return;
        const proceed = pendingLifecycleExec;
        closeLifecyclePassModal({ clearPending: false });
        if (typeof proceed === 'function') proceed(null);
    });
    lcPassModalClose?.addEventListener('click', () => closeLifecyclePassModal());
    lcPassModal?.querySelector('.modal-backdrop')?.addEventListener('click', () => closeLifecyclePassModal());
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && lcPassModal && !lcPassModal.classList.contains('is-hidden')) {
            e.stopPropagation();
            closeLifecyclePassModal();
        }
    });
    lcPassCodeInput?.addEventListener('input', () => {
        const clean = lcPassCodeInput.value.replace(/\D/g, '').slice(0, 6);
        if (lcPassCodeInput.value !== clean) lcPassCodeInput.value = clean;
        if (lcPassErrorEl) lcPassErrorEl.textContent = '';
        if (clean.length === 6) verifyLifecyclePassCode();
    });
    lcPassCodeInput?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            verifyLifecyclePassCode();
        }
    });

    function openLifecycleModal(receipt) {
        if (!lcModal || !receipt || isReceiptClosed(receipt)) return;
        lcReceipt = receipt;
        lcAction = 'refund';
        lcSelections.clear();
        closeLifecyclePassModal();
        resetLifecyclePassState();
        setLifecycleError('');
        if (lcConfirmBtn) lcConfirmBtn.disabled = false;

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
            lcSubtitle.textContent = contactStr ? `${receiptNum} — ${contactStr}` : receiptNum;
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

    function ensureReasonInputVisible() {
        if (!lcForm || !lcReasonInput || !lcModal || lcModal.classList.contains('is-hidden')) return;
        const actionsEl = lcForm.querySelector('.modal-actions.confirm-actions');
        const isSticky = actionsEl && window.getComputedStyle(actionsEl).position === 'sticky';
        const stickyHeight = isSticky ? actionsEl.getBoundingClientRect().height : 0;
        const formRect = lcForm.getBoundingClientRect();
        const inputRect = lcReasonInput.getBoundingClientRect();
        const visibleBottom = formRect.bottom - stickyHeight - 12;
        const visibleTop = formRect.top + 12;
        if (inputRect.bottom > visibleBottom) {
            lcForm.scrollTop += (inputRect.bottom - visibleBottom);
        } else if (inputRect.top < visibleTop) {
            lcForm.scrollTop -= (visibleTop - inputRect.top);
        }
    }

    lcReasonInput?.addEventListener('focus', () => {
        requestAnimationFrame(ensureReasonInputVisible);
    });

    if (typeof window !== 'undefined' && window.visualViewport) {
        window.visualViewport.addEventListener('resize', () => {
            if (document.activeElement === lcReasonInput) {
                requestAnimationFrame(ensureReasonInputVisible);
            }
        });
    }

    lcReasonInput?.addEventListener('input', () => {
        setLifecycleError('');
        renderLifecyclePresets();
    });

    async function refreshConflictingRefund() {
        const receipt = lcReceipt;
        try {
            const { data: fresh, error } = await client
                .from('business_receipts')
                .select('lifecycle_status, refunded_amount, receipt_items(*)')
                .eq('shop_id', receipt.shop_id)
                .eq('id', receipt.id)
                .order('sort_order', { referencedTable: 'receipt_items', ascending: true })
                .single();
            if (error || !fresh) throw error || new Error('Receipt is unavailable');
            if (lcReceipt !== receipt || panelState.currentShop?.id !== receipt.shop_id) return null;

            lcReceipt = { ...receipt, ...fresh };
            // Require a new selection against the updated balance.
            lcSelections.clear();
            const lc = getLifecycleStatus(lcReceipt);
            const voidAllowed = lc === 'active' && getVoidRemainingHours(lcReceipt) > 0;
            if (lcAction === 'void' && !voidAllowed && !isReceiptClosed(lcReceipt)) {
                lcAction = 'refund';
            }
            renderLifecycleItems();
            updateLifecycleTabUI({ instant: true });
            refreshDashboard(client, receipt.shop_id, stats, list)
                .catch(error => logError('biz:refreshRefundLedger', error));
            return window.t(isReceiptClosed(lcReceipt) ? 'lifecycle_err_already_closed' : 'refund_items_updated');
        } catch (error) {
            logError('biz:refreshConflictingRefund', error);
            return window.t('refund_stale');
        }
    }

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
                if (!lcReceipt || isReceiptClosed(lcReceipt) || lcSubmitting || !panelState.currentShop) return false;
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
        if (!lcReceipt || isReceiptClosed(lcReceipt) || lcSubmitting || !panelState.currentShop) return;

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
                    pItems.push({ item_id: it.id, qty: selQty, expected_qty: Number(it.refunded_qty) || 0 });
                }
            });
            if (pItems.length === 0) {
                setLifecycleError(t.lifecycle_err_items_required || 'Выберите хотя бы одну позицию для возврата');
                return;
            }
        }

        const executeLifecycleSubmit = async (passBinding) => {
            if (!lcReceipt || isReceiptClosed(lcReceipt) || lcSubmitting || !panelState.currentShop) return;
            lcPassBinding = passBinding || null;
            lcSubmitting = true;
            if (lcConfirmBtn) {
                lcConfirmBtn.disabled = true;
                const icon = lcConfirmBtn.querySelector('i');
                if (icon) icon.className = 'fa-solid fa-circle-notch fa-spin';
            }

            try {
                const args = { p_receipt_id: lcReceipt.id, p_reason: reason, p_items: pItems };
                const retryKey = 'valuon-refund:' + user.id + ':' + lcReceipt.id;
                if (lcAction === 'refund') {
                    const fingerprint = JSON.stringify(pItems);
                    let previous = null;
                    try {
                        previous = JSON.parse(sessionStorage.getItem(retryKey) || 'null');
                    } catch (_) {
                        previous = refundOpMemoryFallback.get(retryKey) || null;
                    }
                    args.p_operation_id = previous?.fingerprint === fingerprint
                        ? previous.operation : generateIssueIdempotencyKey();
                    if (lcPassBinding) {
                        args.p_pass_binding = lcPassBinding;
                    }
                    const opRecord = { fingerprint, operation: args.p_operation_id };
                    refundOpMemoryFallback.set(retryKey, opRecord);
                    try {
                        sessionStorage.setItem(retryKey, JSON.stringify(opRecord));
                    } catch (_) { /* degrade to in-memory map */ }
                } else {
                    args.p_action = lcAction;
                }
                const { data, error } = await client.rpc(
                    lcAction === 'refund' ? 'manual_refund_once' : 'change_receipt_lifecycle', args
                );
                if (error) throw error;

                if (lcAction === 'refund') {
                    refundOpMemoryFallback.delete(retryKey);
                    try { sessionStorage.removeItem(retryKey); } catch (_) { /* Already committed. */ }
                }
                const newStatus = data?.lifecycle_status || (lcAction === 'void' ? 'voided' : 'refunded');
                const toastMsg = newStatus === 'voided'
                    ? (t.lifecycle_success_void || 'Чек аннулирован')
                    : newStatus === 'partially_refunded'
                        ? (t.lifecycle_success_partial || 'Частичный возврат оформлен')
                        : (t.lifecycle_success_refund || 'Полный возврат оформлен');

                window.showToast(toastMsg, 'success');
                lcSubmitting = false;
                closeLifecycleModal();
                await refreshDashboard(client, panelState.currentShop.id, stats, list);
            } catch (err) {
                logError('biz:changeLifecycle', err);
                const rawMsg = String(err?.message || '');
                const isUncertainNetwork = lcAction === 'refund'
                    && !err?.code
                    && (navigator.onLine === false
                        || err?.name === 'TypeError'
                        || err?.name === 'AbortError'
                        || /network|fetch|load failed|failed to fetch|timeout|abort/i.test(rawMsg));
                let userMsg = t.lifecycle_err_generic || 'Не удалось обновить статус чека';
                let onCheckStatus = null;
                if (err?.code === 'PGRST202' || err?.code === '42883' || rawMsg.includes('change_receipt_lifecycle')) {
                    userMsg = t.lifecycle_err_migration || 'Примените SQL-миграцию в Supabase для включения возвратов и аннулирования.';
                } else if (rawMsg.includes('REFUND_STATE_CHANGED') || rawMsg.includes('RECEIPT_ALREADY_CLOSED')) {
                    userMsg = await refreshConflictingRefund();
                    if (!userMsg) return;
                } else if (rawMsg.includes('VOID_NOT_ALLOWED_AFTER_PARTIAL_REFUND')) {
                    const refreshed = await refreshConflictingRefund();
                    if (!refreshed) return;
                    userMsg = isReceiptClosed(lcReceipt)
                        ? refreshed
                        : (t.lifecycle_void_has_refunds || 'По этому чеку уже оформлен частичный возврат — аннулирование недоступно. Оформите возврат оставшихся позиций.');
                } else if (rawMsg.includes('BUYER_PASS_REQUIRED')) {
                    userMsg = t.lifecycle_pass_err_required || 'Подтвердите владельца чека кодом Valuon Pass перед возвратом.';
                } else if (rawMsg.includes('BUYER_PASS_INVALID_OR_EXPIRED')) {
                    userMsg = t.lifecycle_pass_err_expired || 'Подтверждение Valuon Pass истекло — введите новый 6-значный код покупателя.';
                } else if (rawMsg.includes('VOID_WINDOW_EXPIRED')) {
                    userMsg = t.lifecycle_err_void_window || 'Срок аннулирования (24 часа) истёк. Оформите возврат.';
                } else if (isUncertainNetwork) {
                    userMsg = t.refund_uncertain_error
                        || 'Ответ сервера не получен — возврат мог уже пройти. Проверьте состояние чека или повторите запрос с тем же выбором без риска дубля.';
                    onCheckStatus = async () => {
                        const statusMsg = await refreshConflictingRefund();
                        if (statusMsg) {
                            setLifecycleError(statusMsg);
                            window.showToast(statusMsg, 'info');
                        }
                    };
                }
                setLifecycleError(userMsg, { onCheckStatus });
                window.showToast(userMsg, isUncertainNetwork ? 'warning' : 'error');
            } finally {
                lcSubmitting = false;
                if (lcConfirmBtn) {
                    const lcNow = lcReceipt ? getLifecycleStatus(lcReceipt) : 'active';
                    const voidStillAllowed = lcNow === 'active' && lcReceipt && getVoidRemainingHours(lcReceipt) > 0;
                    lcConfirmBtn.disabled = isReceiptClosed(lcReceipt) || (lcAction === 'void' && !voidStillAllowed);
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
        };

        if (lcAction === 'refund' && lcReceipt?.customer_user_id) {
            openLifecyclePassModal((binding) => executeLifecycleSubmit(binding));
            return;
        }
        await executeLifecycleSubmit(null);
    });

    function translate() {
        if (lcReceipt && lcModal && !lcModal.classList.contains('is-hidden')) {
            renderLifecycleItems();
            updateLifecycleTabUI({ instant: true, animatePresets: false });
        }
    }

    return { open: openLifecycleModal, translate, get submitting() { return lcSubmitting; } };
}
