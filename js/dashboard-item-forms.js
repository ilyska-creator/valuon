import { escapeHtml, logError, setButtonSuccess, clearButtonSuccess } from './security.js?v=202701020458';
import { refreshNotifBadge } from './dashboard-notifications.js?v=202701020458';
import { attachModalA11y } from './modal-a11y.js?v=202701020458';
import { collapseAndRemove, haptic } from './ui-effects.js?v=202701020458';
import { WARRANTY_LIMITS, validateWarrantyInput } from './warranty-utils.js?v=202701020458';

export function createPanel({
    currentClient, currentUserId, currentUserObj, state, findItemCard, loadItems, invalidateMineSnapshot, activateItemsTab,
}) {
    let pendingDeleteItemId = null;

    function getTodayLocalIso() {
        const now = new Date();
        const y = now.getFullYear();
        const m = String(now.getMonth() + 1).padStart(2, '0');
        const d = String(now.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }

    function parseWarrantyMonthsInput(rawVal) {
        const trimmed = String(rawVal ?? '').trim();
        if (!trimmed) return 0;
        const m = parseInt(trimmed, 10);
        return Number.isFinite(m) && m > 0 ? Math.min(1200, m) : 0;
    }

    function parseWarrantyDaysInput(rawVal) {
        const trimmed = String(rawVal ?? '').trim();
        if (!trimmed) return 0;
        const d = parseInt(trimmed, 10);
        return Number.isFinite(d) && d > 0 ? Math.min(3650, d) : 0;
    }

    function setFormWarrantyUnit(form, unit) {
        if (!form) return;
        const norm = unit === 'days' ? 'days' : 'months';
        const hidden = form.querySelector('[name="warranty_unit"]');
        const numInput = form.querySelector('[name="warranty_months"]');
        if (hidden) hidden.value = norm;
        if (numInput) numInput.max = norm === 'days' ? '3650' : '1200';
        form.querySelectorAll('.warranty-unit-btn').forEach((btn) => {
            const active = btn.dataset.unit === norm;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-pressed', String(active));
        });
    }

    function readFormWarranty(form) {
        const unit = form?.querySelector('[name="warranty_unit"]')?.value === 'days' ? 'days' : 'months';
        const rawVal = form?.querySelector('[name="warranty_months"]')?.value;
        if (unit === 'days') {
            const d = parseWarrantyDaysInput(rawVal);
            return { warranty_months: 0, warranty_days: d };
        }
        return { warranty_months: parseWarrantyMonthsInput(rawVal), warranty_days: 0 };
    }

    let lastAhaItemName = null;

    function showPwaAhaBanner(itemName) {
        if (!window.ValuonPWA?.shouldShowInstallPrompt?.(currentUserObj)) return;
        const mineGrid = document.getElementById('items-grid-mine');
        if (!mineGrid || !mineGrid.parentNode) return;

        lastAhaItemName = itemName || lastAhaItemName || '';
        document.getElementById('pwa-aha-banner')?.remove();
        const isRu = (window.getValuonLang ? window.getValuonLang() : 'en') === 'ru';
        const safeName = escapeHtml(lastAhaItemName);
        const title = isRu
            ? `Напомнить о гарантии на «${safeName}»?`
            : `Get warranty alerts for “${safeName}”?`;
        const sub = window.t('ui_install_valuon_to_your_home_screen');

        const banner = document.createElement('div');
        banner.id = 'pwa-aha-banner';
        banner.className = 'pwa-aha-banner';
        banner.innerHTML = `
            <div class="pwa-aha-left">
                <span class="pwa-aha-icon"><i class="fa-solid fa-bell" aria-hidden="true"></i></span>
                <div class="pwa-aha-text">
                    <strong>${title}</strong>
                    <span>${sub}</span>
                </div>
            </div>
            <div class="pwa-aha-actions">
                <button type="button" class="btn btn-primary btn-sm" data-aha-install>
                    <i class="fa-solid fa-mobile-screen-button" aria-hidden="true"></i>
                    <span>${window.t('ui_install_app')}</span>
                </button>
                <button type="button" class="btn btn-outline btn-sm" data-aha-cal>
                    <i class="fa-regular fa-calendar-plus" aria-hidden="true"></i>
                    <span>${window.t('ui_calendar')}</span>
                </button>
                <button type="button" class="notif-pwa-link-btn" data-aha-later>${window.t('ui_later')}</button>
            </div>`;

        banner.querySelector('[data-aha-install]')?.addEventListener('click', () => {
            window.ValuonPWA?.openInstallModal?.();
        });
        banner.querySelector('[data-aha-cal]')?.addEventListener('click', () => {
            window.__valuonExportAllCalendar?.();
        });
        banner.querySelector('[data-aha-later]')?.addEventListener('click', () => {
            lastAhaItemName = null;
            banner.remove();
            window.ValuonPWA?.snoozeInstallPrompt?.(currentUserObj, currentClient);
        });

        mineGrid.parentNode.insertBefore(banner, mineGrid);
    }

    window.addEventListener('lang-changed', () => {
        if (lastAhaItemName && document.getElementById('pwa-aha-banner')) {
            showPwaAhaBanner(lastAhaItemName);
        }
    });

    window.addEventListener('valuon:pwa-prompt-changed', () => {
        if (!window.ValuonPWA?.shouldShowInstallPrompt?.(currentUserObj)) {
            lastAhaItemName = null;
            document.getElementById('pwa-aha-banner')?.remove();
        }
    });

    async function openEditModal(itemId, client, userId) {
        const modal = document.getElementById('edit-modal');
        const form = document.getElementById('edit-item-form');
        if (!modal || !form || state.userId !== userId) return;

        const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
        const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};

        // Данные вещи уже есть в памяти после последней загрузки списка (loadItems),
        // так что открываем модалку сразу без похода в сеть. Сетевой запрос —
        // только запасной вариант, если по какой-то причине кэш пуст/устарел.
        let item = state.mine.find(it => String(it.id) === String(itemId));

        if (!item) {
            const { data, error } = await client
                .from('items')
                .select('*')
                .eq('id', itemId)
                .eq('user_id', userId)
                .single();

            if (error || !data) {
                showToast(t.msg_item_update_failed || 'Failed to load item', 'error');
                return;
            }
            item = data;
        }

        if (state.userId !== userId) return;
        form.querySelector('[name="item_id"]').value = item.id;
        form.querySelector('[name="name"]').value = item.name || '';
        form.querySelector('[name="type"]').value = item.type || 'other';
        form.querySelector('[name="brand"]').value = item.brand || '';
        form.querySelector('[name="price"]').value = item.price ?? '';
        form.querySelector('[name="store_name"]').value = item.store_name || '';
        form.querySelector('[name="serial_number"]').value = item.serial_number || '';
        const dateInput = form.querySelector('[name="purchase_date"]');
        dateInput.value = item.purchase_date || '';
        if (dateInput._cdp) dateInput._cdp.syncDisplay();
        const warrantyDaysVal = Math.trunc(Number(item.warranty_days) || 0);
        const warrantyMonthsVal = Math.trunc(Number(item.warranty_months) || 0);
        const initialUnit = warrantyDaysVal > 0 ? 'days' : 'months';
        const initialVal = warrantyDaysVal > 0 ? warrantyDaysVal : warrantyMonthsVal;
        form.dataset.origWarrantyUnit = initialUnit;
        form.dataset.origWarrantyVal = String(initialVal);
        setFormWarrantyUnit(form, initialUnit);
        const editWarrantyInput = form.querySelector('[name="warranty_months"]');
        if (editWarrantyInput) {
            const baseMax = initialUnit === 'days' ? WARRANTY_LIMITS.days : WARRANTY_LIMITS.months;
            if (initialVal > baseMax) editWarrantyInput.max = String(initialVal);
            editWarrantyInput.value = initialVal;
        }
        syncWarrantyChips(modal.querySelector('.warranty-presets'), initialVal, initialUnit);
        form.querySelector('[name="location"]').value = item.location || '';

        const currencySelect = form.querySelector('[name="currency"]');
        if (currencySelect) {
            currencySelect.value = item.currency || 'EUR';
            if (typeof CustomSelect !== 'undefined') CustomSelect.refreshAll();
        }
        const priceSuffix = form.querySelector('.input-suffix .suffix-hint');
        if (priceSuffix && typeof window.currencySymbol === 'function') {
            priceSuffix.textContent = window.currencySymbol(item.currency || 'EUR');
        }

        if (typeof window.applyDashboardLang === 'function') {
            window.applyDashboardLang(lang);
        }

        if (modal._closeTimer) {
            clearTimeout(modal._closeTimer);
            modal._closeTimer = null;
            modal.classList.remove('closing');
            modal._flushPendingReload?.();
        }
        modal.classList.add('active');
        document.documentElement.classList.add('modal-open');
    }

    function syncModalOpenClass() {
        if (!document.querySelector('.modal-overlay.active:not(.closing), .modal.active:not(.closing), .pass-sheet-drawer.is-open')) {
            document.documentElement.classList.remove('modal-open');
        }
    }

    function syncWarrantyChips(presetsEl, val, unit = 'months') {
        if (!presetsEl) return;
        const cleanVal = String(val ?? '').trim();
        const normUnit = unit === 'days' ? 'days' : 'months';
        presetsEl.querySelectorAll('.warranty-chip').forEach(chip => {
            const chipUnit = chip.dataset.unit === 'days' ? 'days' : 'months';
            const chipVal = chipUnit === 'days' ? chip.dataset.days : chip.dataset.months;
            const isZero = cleanVal === '0' && chip.dataset.months === '0';
            chip.classList.toggle('is-selected', isZero || (chipUnit === normUnit && chipVal === cleanVal));
        });
    }

    function wireWarrantyUnitAndPresets(modal, form) {
        const presets = modal?.querySelector('.warranty-presets');
        const input = form?.querySelector('[name="warranty_months"]');
        const unitToggle = form?.querySelector('.warranty-unit-toggle');
        const getUnit = () => (form?.querySelector('[name="warranty_unit"]')?.value === 'days' ? 'days' : 'months');

        if (unitToggle && input) {
            unitToggle.addEventListener('click', (e) => {
                const btn = e.target.closest('.warranty-unit-btn');
                if (!btn) return;
                e.preventDefault();
                const nextUnit = btn.dataset.unit === 'days' ? 'days' : 'months';
                setFormWarrantyUnit(form, nextUnit);
                syncWarrantyChips(presets, input.value, nextUnit);
            });
        }
        if (presets && input) {
            presets.addEventListener('click', (e) => {
                const chip = e.target.closest('.warranty-chip');
                if (!chip) return;
                e.preventDefault();
                const chipUnit = chip.dataset.unit === 'days' ? 'days' : 'months';
                const chipVal = chipUnit === 'days' ? (chip.dataset.days || '0') : (chip.dataset.months || '0');
                setFormWarrantyUnit(form, chipUnit);
                input.value = chipVal;
                syncWarrantyChips(presets, chipVal, chipUnit);
                input.dispatchEvent(new Event('input', { bubbles: true }));
                input.dispatchEvent(new Event('change', { bubbles: true }));
            });
            input.addEventListener('input', () => {
                syncWarrantyChips(presets, input.value, getUnit());
            });
        }
    }

    function setupEditModal(client, userId) {
        const modal = document.getElementById('edit-modal');
        const form = document.getElementById('edit-item-form');
        const closeBtn = document.getElementById('close-edit-modal');
        const cancelBtn = document.getElementById('cancel-edit-modal');

        if (!modal || !form) return;

        let isSubmitting = false;
        let successCloseTimer = null;
        let pendingReload = false;
        const submitBtn = form.querySelector('button[type="submit"]');
        let submitBtnOriginalHTML = submitBtn?.innerHTML || '';

        function resetSubmitState() {
            if (successCloseTimer) {
                clearTimeout(successCloseTimer);
                successCloseTimer = null;
            }
            if (submitBtn && submitBtnOriginalHTML) {
                clearButtonSuccess(submitBtn);
                submitBtn.innerHTML = submitBtnOriginalHTML;
                submitBtn.disabled = false;
            }
            isSubmitting = false;
        }

        function flushPendingReload() {
            if (!pendingReload) return;
            pendingReload = false;
            loadItems(userId, client);
            refreshNotifBadge();
        }
        modal._flushPendingReload = flushPendingReload;

        function closeModal() {
            if (successCloseTimer) {
                clearTimeout(successCloseTimer);
                successCloseTimer = null;
            }
            if (modal.classList.contains('closing')) return;
            modal.classList.add('closing');
            modal._closeTimer = setTimeout(() => {
                modal._closeTimer = null;
                modal.classList.remove('active', 'closing');
                form.reset();
                syncModalOpenClass();
                resetSubmitState();
                flushPendingReload();
            }, 250);
        }

        attachModalA11y(modal, { mode: 'active', onClose: closeModal });

        closeBtn?.addEventListener('click', closeModal);
        cancelBtn?.addEventListener('click', closeModal);
        modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });

        const currencySelect = form.querySelector('[name="currency"]');
        currencySelect?.addEventListener('change', () => {
            const priceSuffix = form.querySelector('.input-suffix .suffix-hint');
            if (priceSuffix && typeof window.currencySymbol === 'function') {
                priceSuffix.textContent = window.currencySymbol(currencySelect.value);
            }
        });

        wireWarrantyUnitAndPresets(modal, form);

        const editDateInput = form.querySelector('[name="purchase_date"]');
        if (editDateInput) editDateInput.max = getTodayLocalIso();

        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (isSubmitting) return;

            const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
            const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
            const editDateVal = form.querySelector('[name="purchase_date"]')?.value || '';
            if (editDateVal && editDateVal > getTodayLocalIso()) {
                showToast(window.t('receipt_msg_future'), 'warning');
                return;
            }

            isSubmitting = true;

            const btn = submitBtn || form.querySelector('button[type="submit"]');
            submitBtnOriginalHTML = btn.innerHTML;

            btn.disabled = true;
            btn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i>';

            try {
                const itemId = form.querySelector('[name="item_id"]').value;
                const trimmedName = form.querySelector('[name="name"]').value.trim();
                if (!trimmedName) {
                    showToast(t.msg_name_required || (lang === 'ru' ? 'Введите название товара' : 'Item name is required'), 'warning');
                    resetSubmitState();
                    return;
                }

                const curUnit = form.querySelector('[name="warranty_unit"]')?.value === 'days' ? 'days' : 'months';
                const curRaw = String(form.querySelector('[name="warranty_months"]')?.value ?? '').trim();
                const origUnit = form.dataset.origWarrantyUnit || 'months';
                const origRaw = String(form.dataset.origWarrantyVal ?? '').trim();
                let editWarranty;
                if (curUnit === origUnit && curRaw === origRaw) {
                    const origNum = Math.max(0, parseInt(origRaw, 10) || 0);
                    editWarranty = origUnit === 'days'
                        ? { warranty_months: 0, warranty_days: origNum }
                        : { warranty_months: origNum, warranty_days: 0 };
                } else {
                    const check = validateWarrantyInput(curRaw, curUnit);
                    if (!check.ok) {
                        showToast(
                            t.msg_warranty_range_invalid || (lang === 'ru'
                                ? 'Гарантия должна быть от 0 до 1200 мес. или от 0 до 3650 дн.'
                                : 'Warranty must be 0–1200 months or 0–3650 days'),
                            'warning'
                        );
                        form.querySelector('[name="warranty_months"]')?.focus();
                        resetSubmitState();
                        return;
                    }
                    editWarranty = { warranty_months: check.warrantyMonths, warranty_days: check.warrantyDays };
                }
                const { error } = await client.from('items').update({
                    name: trimmedName,
                    type: form.querySelector('[name="type"]').value,
                    brand: form.querySelector('[name="brand"]').value.trim(),
                    price: Math.max(0, parseFloat(form.querySelector('[name="price"]').value) || 0),
                    store_name: form.querySelector('[name="store_name"]').value.trim(),
                    serial_number: form.querySelector('[name="serial_number"]').value.trim(),
                    purchase_date: form.querySelector('[name="purchase_date"]').value,
                    warranty_months: editWarranty.warranty_months,
                    warranty_days: editWarranty.warranty_days,
                    location: form.querySelector('[name="location"]').value.trim(),
                    currency: form.querySelector('[name="currency"]')?.value || 'EUR',
                    updated_at: new Date().toISOString()
                }).eq('id', itemId)
                    .eq('user_id', userId);

                if (error) throw error;
                await invalidateMineSnapshot(userId);

                setButtonSuccess(btn, window.t('ui_done'));
                showToast(t.msg_item_updated || 'Item updated', 'success');
                pendingReload = true;
                window.dispatchEvent(new CustomEvent('valuon:items-updated', { detail: { action: 'update', itemId } }));

                successCloseTimer = setTimeout(() => {
                    successCloseTimer = null;
                    closeModal();
                }, 350);

            } catch (err) {
                logError('items:update', err);
                showToast(t.msg_item_update_failed || 'Update failed', 'error');
                resetSubmitState();
            }
        });
    }

    function setupDeleteItemModal(client, userId) {
        const modal = document.getElementById('delete-item-modal');
        const confirmBtn = document.getElementById('confirm-delete-item');
        const cancelBtn = document.getElementById('cancel-delete-item');

        function closeDeleteModal() {
            if (modal?.classList.contains('closing')) return;
            modal?.classList.add('closing');
            modal._closeTimer = setTimeout(() => {
                modal._closeTimer = null;
                modal?.classList.remove('active', 'closing');
                syncModalOpenClass();
                pendingDeleteItemId = null;
            }, 250);
        }

        attachModalA11y(modal, { mode: 'active', onClose: closeDeleteModal });

        cancelBtn?.addEventListener('click', closeDeleteModal);
        modal?.addEventListener('click', (e) => { if (e.target === modal) closeDeleteModal(); });

        confirmBtn?.addEventListener('click', async () => {
            const deletedId = pendingDeleteItemId;
            if (!deletedId) return;

            const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
            const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
            const originalHTML = confirmBtn.innerHTML;
            confirmBtn.disabled = true;
            confirmBtn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i>';

            try {
                const { error } = await client.from('items').delete()
                    .eq('id', deletedId)
                    .eq('user_id', userId);
                if (error) throw error;
                await invalidateMineSnapshot(userId);
                state.removeMineItemLocally?.(deletedId);

                haptic(10);
                showToast(t.msg_item_deleted || 'Item deleted', 'success');
                closeDeleteModal();
                const deletedCard = findItemCard(deletedId, '#items-grid-mine');
                if (deletedCard) {
                    await new Promise((resolve) => collapseAndRemove(deletedCard, resolve));
                }
                await loadItems(userId, client);
                refreshNotifBadge();
                window.dispatchEvent(new CustomEvent('valuon:items-updated', { detail: { action: 'delete', itemId: deletedId } }));

            } catch (err) {
                logError('items:delete', err);
                showToast(t.msg_item_delete_failed || 'Delete failed', 'error');
            } finally {
                confirmBtn.innerHTML = originalHTML;
                confirmBtn.disabled = false;
            }
        });
    }

    function setupModal(client, userId) {
        const addBtn = document.getElementById('add-item-btn');
        const modal = document.getElementById('add-modal');
        const closeBtn = document.getElementById('close-modal');
        const cancelBtn = document.getElementById('cancel-modal');
        const form = document.querySelector('.modal-form');

        if (!addBtn || !modal) return;

        let isSubmitting = false;
        let successCloseTimer = null;
        let pendingReloadUserId = null;
        const submitBtn = form?.querySelector('button[type="submit"]');
        let submitBtnOriginalHTML = submitBtn?.innerHTML || '';

        function resetSubmitState() {
            if (successCloseTimer) {
                clearTimeout(successCloseTimer);
                successCloseTimer = null;
            }
            if (submitBtn && submitBtnOriginalHTML) {
                clearButtonSuccess(submitBtn);
                submitBtn.innerHTML = submitBtnOriginalHTML;
                submitBtn.disabled = false;
            }
            isSubmitting = false;
        }

        function flushPendingReload() {
            if (!pendingReloadUserId) return;
            const uid = pendingReloadUserId;
            pendingReloadUserId = null;
            loadItems(uid, client);
            refreshNotifBadge();
        }

        function closeAddModal() {
            if (successCloseTimer) {
                clearTimeout(successCloseTimer);
                successCloseTimer = null;
            }
            if (modal.classList.contains('closing')) return;
            modal.classList.add('closing');
            modal._closeTimer = setTimeout(() => {
                modal._closeTimer = null;
                modal.classList.remove('active', 'closing');
                form?.reset();
                syncModalOpenClass();
                resetSubmitState();
                flushPendingReload();
            }, 250);
        }

        attachModalA11y(modal, { mode: 'active', onClose: closeAddModal });

        const currencySelect = form?.querySelector('[name="currency"]');
        const priceSuffix = form?.querySelector('.input-suffix .suffix-hint');

        function updatePriceSuffix() {
            if (priceSuffix && typeof window.currencySymbol === 'function') {
                priceSuffix.textContent = window.currencySymbol(currencySelect?.value || state.currency);
            }
        }

        currencySelect?.addEventListener('change', updatePriceSuffix);

        const addWarrantyPresets = modal.querySelector('.warranty-presets');
        const addWarrantyInput = form?.querySelector('[name="warranty_months"]');
        wireWarrantyUnitAndPresets(modal, form);

        function openAdd() {
            if (modal._closeTimer) {
                clearTimeout(modal._closeTimer);
                modal._closeTimer = null;
                modal.classList.remove('closing');
                flushPendingReload();
            }
            resetSubmitState();
            modal.classList.add('active');
            document.documentElement.classList.add('modal-open');
            setFormWarrantyUnit(form, 'months');
            syncWarrantyChips(addWarrantyPresets, addWarrantyInput?.value || '0', 'months');
            const dateInput = form?.querySelector('[name="purchase_date"]');
            if (dateInput) {
                const todayIso = getTodayLocalIso();
                dateInput.max = todayIso;
                dateInput.value = todayIso;
                if (dateInput._cdp) dateInput._cdp.syncDisplay();
            }
            if (currencySelect) {
                currencySelect.value = state.currency;
            }
            const typeSelect = form?.querySelector('[name="type"]');
            if (typeSelect) {
                typeSelect.value = 'other';
            }
            if (typeof CustomSelect !== 'undefined') CustomSelect.refreshAll();
            updatePriceSuffix();
        }

        closeBtn?.addEventListener('click', closeAddModal);
        cancelBtn?.addEventListener('click', closeAddModal);

        modal.addEventListener('click', (e) => {
            if (e.target === modal) closeAddModal();
        });

        form?.addEventListener('submit', async (e) => {
            e.preventDefault();

            if (isSubmitting) return;
            isSubmitting = true;

            const btn = submitBtn || form.querySelector('button[type="submit"]');
            submitBtnOriginalHTML = btn.innerHTML;
            const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
            const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};

            try {
                if (!userId) {
                    showToast(t.msg_session_expired || 'Session expired. Please log in again.', 'error');
                    resetSubmitState();
                    return;
                }

                btn.disabled = true;
                btn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i>';

                const nameInput = form.querySelector('input[name="name"]');
                const typeSelect = form.querySelector('select[name="type"]');
                const brandInput = form.querySelector('input[name="brand"]');
                const serialInput = form.querySelector('input[name="serial_number"]');
                const dateInput = form.querySelector('input[name="purchase_date"]');
                if (dateInput?.value && dateInput.value > getTodayLocalIso()) {
                    showToast(window.t('receipt_msg_future'), 'warning');
                    resetSubmitState();
                    return;
                }
                const monthsInput = form.querySelector('input[name="warranty_months"]');
                const locationInput = form.querySelector('input[name="location"]');
                const priceInput = form.querySelector('input[name="price"]');
                const storeInput = form.querySelector('input[name="store_name"]');

                const addedName = nameInput.value.trim();
                if (!addedName) {
                    showToast(t.msg_name_required || (lang === 'ru' ? 'Введите название товара' : 'Item name is required'), 'warning');
                    resetSubmitState();
                    return;
                }
                const addedWarranty = readFormWarranty(form);

                const { error } = await client.from('items').insert([{
                    user_id: userId,
                    name: addedName,
                    type: typeSelect ? typeSelect.value : 'other',
                    brand: brandInput ? brandInput.value.trim() : '',
                    serial_number: serialInput ? serialInput.value.trim() : '',
                    purchase_date: dateInput.value,
                    warranty_months: addedWarranty.warranty_months,
                    warranty_days: addedWarranty.warranty_days,
                    location: locationInput ? locationInput.value.trim() : '',
                    price: Math.max(0, parseFloat(priceInput?.value) || 0),
                    store_name: storeInput ? storeInput.value.trim() : '',
                    currency: currencySelect?.value || state.currency
                }]);

                if (error) throw error;

                await invalidateMineSnapshot(userId);
                setButtonSuccess(btn, window.t('ui_done'));

                showToast(t.msg_item_added || 'Товар добавлен', 'success');
                pendingReloadUserId = userId;
                window.dispatchEvent(new CustomEvent('valuon:items-updated', { detail: { action: 'create' } }));
                activateItemsTab('mine');
                if (addedWarranty.warranty_months > 0 || addedWarranty.warranty_days > 0) {
                    showPwaAhaBanner(addedName);
                }

                successCloseTimer = setTimeout(() => {
                    successCloseTimer = null;
                    closeAddModal();
                }, 350);

            } catch (err) {
                logError('items:warrantyUpdate', err);

                if (err.code === '23505') {
                    showToast(t.msg_item_exists || (lang === 'ru' ? 'Эта вещь уже добавлена!' : 'This item already exists!'), 'warning');
                } else {
                    showToast(t.msg_item_save_failed || (lang === 'ru' ? 'Ошибка сохранения. Попробуйте снова.' : 'Save failed. Try again.'), 'error');
                }

                resetSubmitState();
            }
        });
        return openAdd;
    }

    function openDelete(itemId) {
        pendingDeleteItemId = itemId;
        const delModal = document.getElementById('delete-item-modal');
        if (delModal?._closeTimer) {
            clearTimeout(delModal._closeTimer);
            delModal._closeTimer = null;
            delModal.classList.remove('closing');
        }
        delModal?.classList.add('active');
        document.documentElement.classList.add('modal-open');
    }

    const openAdd = setupModal(currentClient, currentUserId);
    setupEditModal(currentClient, currentUserId);
    setupDeleteItemModal(currentClient, currentUserId);
    return {
        openAdd,
        openDelete,
        openEdit: id => openEditModal(id, currentClient, currentUserId),
    };
}
