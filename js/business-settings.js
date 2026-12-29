import { logError } from './security.js?v=202612291403';
import { attachModalA11y } from './modal-a11y.js?v=202612291403';
import { normalizePhone, splitPhone, getDefaultPhoneCountry, populateDialCodeSelect, wirePhoneInputPair } from './phone-utils.js?v=202612291403';
import { populateTimezoneSelect } from './timezone-utils.js?v=202612291403';

export function createPanel({
    panelState, syncBodyModalLock, client, bizLang, bizT, updateShopInfo, wireClearButton,
    renderVatPresetChips,
}) {
    const shopContactsModal = document.getElementById('shop-contacts-modal');
    const shopContactsForm = document.getElementById('shop-contacts-form');
    const settingsTabsBar = document.getElementById('settings-modal-tabs');
    const settingsTabIndicator = document.getElementById('settings-tab-indicator');
    const tabPanels = {
        profile: document.getElementById('settings-tab-profile'),
        legal: document.getElementById('settings-tab-legal'),
        receipts: document.getElementById('settings-tab-receipts'),
    };

    // Profile fields
    const editShopNameInput = document.getElementById('edit-shop-name');
    const editShopNameErr = document.getElementById('shop-settings-name-error');
    const editShopEmailInput = document.getElementById('edit-shop-contact-email');
    const editShopPhoneCountry = document.getElementById('edit-shop-phone-country');
    const editShopPhoneInput = document.getElementById('edit-shop-contact-phone');
    const editShopWebsiteInput = document.getElementById('edit-shop-website');
    const editShopWebsiteErr = document.getElementById('shop-settings-website-error');
    const editShopCountryInput = document.getElementById('edit-shop-country');
    const editShopCurrencyInput = document.getElementById('edit-shop-currency');
    const settingsRegionLockHint = document.getElementById('settings-region-lock-hint');
    const editShopTzInput = document.getElementById('edit-shop-timezone');
    const editShopTzErr = document.getElementById('shop-settings-tz-error');
    const editShopEmailErr = document.getElementById('shop-contacts-email-error');
    const editShopPhoneErr = document.getElementById('shop-contacts-phone-error');

    // Legal fields
    const legalStatusBadge = document.getElementById('settings-legal-status-badge');
    const editLegalTypeSelect = document.getElementById('edit-legal-business-type');
    const editLegalNameInput = document.getElementById('edit-legal-name');
    const editLegalRegNoInput = document.getElementById('edit-legal-reg-number');
    const editLegalVatNoInput = document.getElementById('edit-legal-vat-number');
    const editLegalTaxIdInput = document.getElementById('edit-legal-tax-id');
    const editLegalRegCountryInput = document.getElementById('edit-legal-reg-country');
    const editLegalAddrInput = document.getElementById('edit-legal-address');
    const editLegalPhoneInherit = document.getElementById('edit-legal-phone-inherit');
    const editLegalPhoneWrap = document.getElementById('edit-legal-phone-wrap');
    const editLegalPhoneInput = document.getElementById('edit-legal-phone');
    const editLegalEmailInherit = document.getElementById('edit-legal-email-inherit');
    const editLegalEmailWrap = document.getElementById('edit-legal-email-wrap');
    const editLegalEmailInput = document.getElementById('edit-legal-email');
    const editLegalConfirmCheck = document.getElementById('edit-legal-confirm-check');
    const editLegalErr = document.getElementById('shop-settings-legal-error');

    // Receipts fields
    const editShopDefaultVatInput = document.getElementById('edit-shop-default-vat');
    const editShopVatChipsEl = document.getElementById('edit-shop-vat-chips');
    const editShopVatErr = document.getElementById('shop-contacts-vat-error');
    const editShopWarrantyInput = document.getElementById('edit-shop-warranty-terms');
    const editShopRequirePassRefundInput = document.getElementById('edit-shop-require-pass-refund');
    const editShopWarrantyCounter = document.getElementById('edit-shop-warranty-counter');
    const editShopWarrantyPresets = document.getElementById('edit-shop-warranty-presets');

    // Logo fields
    const editShopLogoDropZone = document.getElementById('edit-shop-logo-drop-zone');
    const editShopLogoInput = document.getElementById('edit-shop-logo-input');
    const editShopLogoContent = document.getElementById('edit-shop-logo-content');
    const editShopLogoPreview = document.getElementById('edit-shop-logo-preview');
    const editShopLogoRemoveBtn = document.getElementById('edit-shop-logo-remove');
    const editShopLogoReplaceBtn = document.getElementById('edit-shop-logo-replace');
    const editShopLogoNameEl = document.getElementById('edit-shop-logo-name');
    const editShopLogoSubEl = document.getElementById('edit-shop-logo-sub');

    const SHOP_LOGO_MIME_TO_EXT = {
        'image/png': 'png',
        'image/jpeg': 'jpg',
        'image/webp': 'webp',
    };
    let pendingLogoFile = null;
    let pendingLogoRemoved = false;
    let pendingLogoBlobUrl = null;
    let loadedLegalProfile = null;
    let loadedLegalShopId = null;
    let activeTab = 'profile';
    let legalLoadSeq = 0;

    const SETTINGS_TAB_ORDER = { profile: 0, legal: 1, receipts: 2 };

    function updateSettingsTabIndicator(instant = false) {
        if (!settingsTabsBar || !settingsTabIndicator) return;
        const activeBtn = settingsTabsBar.querySelector(`[data-settings-tab="${activeTab}"]`);
        if (!activeBtn) {
            settingsTabIndicator.style.opacity = '0';
            return;
        }
        const wrapRect = settingsTabsBar.getBoundingClientRect();
        const btnRect = activeBtn.getBoundingClientRect();
        if (!btnRect.width) return;
        if (instant) settingsTabIndicator.style.transition = 'none';
        settingsTabIndicator.style.width = `${btnRect.width}px`;
        settingsTabIndicator.style.transform = `translateX(${btnRect.left - wrapRect.left - 4}px)`;
        settingsTabIndicator.style.opacity = '1';
        if (instant) {
            void settingsTabIndicator.offsetWidth;
            settingsTabIndicator.style.transition = '';
        }
    }

    function switchSettingsTab(tab, { instant = false } = {}) {
        const next = tabPanels[tab] ? tab : 'profile';
        if (!instant && next === activeTab) return;
        const prev = activeTab;
        const dirClass = !instant && prev !== next
            ? ((SETTINGS_TAB_ORDER[next] ?? 0) < (SETTINGS_TAB_ORDER[prev] ?? 0) ? 'is-dir-left' : 'is-dir-right')
            : '';
        activeTab = next;
        settingsTabsBar?.querySelectorAll('[data-settings-tab]').forEach((btn) => {
            const isMatch = btn.getAttribute('data-settings-tab') === next;
            btn.classList.toggle('active', isMatch);
            btn.setAttribute('aria-selected', isMatch ? 'true' : 'false');
        });
        Object.entries(tabPanels).forEach(([key, el]) => {
            if (!el) return;
            const isCurrent = key === next;
            el.classList.remove('is-dir-left', 'is-dir-right');
            el.classList.toggle('is-active', isCurrent);
            el.classList.toggle('is-hidden', !isCurrent);
            if (isCurrent && dirClass) {
                void el.offsetWidth;
                el.classList.add(dirClass);
            }
        });
        requestAnimationFrame(() => updateSettingsTabIndicator(instant));
    }

    settingsTabsBar?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-settings-tab]');
        if (!btn) return;
        switchSettingsTab(btn.getAttribute('data-settings-tab'));
    });

    window.addEventListener('resize', () => {
        if (shopContactsModal && !shopContactsModal.classList.contains('is-hidden')) {
            updateSettingsTabIndicator(true);
        }
    });
    window.addEventListener('business-lang-changed', () => {
        if (shopContactsModal && !shopContactsModal.classList.contains('is-hidden')) {
            requestAnimationFrame(() => updateSettingsTabIndicator(true));
        }
    });

    function syncLegalContactVisibility() {
        const hidePhone = Boolean(editLegalPhoneInherit?.checked);
        const hideEmail = Boolean(editLegalEmailInherit?.checked);
        if (editLegalPhoneWrap) {
            editLegalPhoneWrap.classList.toggle('is-collapsed', hidePhone);
            editLegalPhoneWrap.inert = hidePhone;
        }
        if (editLegalEmailWrap) {
            editLegalEmailWrap.classList.toggle('is-collapsed', hideEmail);
            editLegalEmailWrap.inert = hideEmail;
        }
    }

    editLegalPhoneInherit?.addEventListener('change', syncLegalContactVisibility);
    editLegalEmailInherit?.addEventListener('change', syncLegalContactVisibility);

    function renderLegalStatusBadge(status) {
        if (!legalStatusBadge) return;
        const t = bizT();
        const lang = bizLang();
        const st = status || 'empty';
        const labels = {
            empty: t.legal_status_empty || (lang === 'ru' ? 'Не заполнено' : 'Empty'),
            incomplete: t.legal_status_incomplete || (lang === 'ru' ? 'Частично' : 'Incomplete'),
            complete: t.legal_status_complete || (lang === 'ru' ? 'Требуется подтверждение' : 'Needs confirmation'),
            needs_confirmation: t.legal_status_needs_confirmation || (lang === 'ru' ? 'Требуется подтверждение' : 'Re-confirmation needed'),
            confirmed: t.legal_status_confirmed || (lang === 'ru' ? 'Подтверждено' : 'Confirmed'),
        };
        legalStatusBadge.textContent = labels[st] || labels.empty;
        legalStatusBadge.className = `settings-legal-badge is-${st === 'needs_confirmation' ? 'incomplete' : st}`;
    }

    function computeLiveLegalStatus() {
        const cur = readCurrentLegalForm();
        const hasAny = Boolean(cur.legal_name || cur.registration_number || cur.vat_number || cur.tax_id || cur.registered_address);
        if (!hasAny) return 'empty';
        const isComplete = Boolean(cur.legal_name && cur.registered_address);
        if (!isComplete) return 'incomplete';
        if (editLegalConfirmCheck?.checked && !editLegalConfirmCheck?.disabled) return 'confirmed';
        if (loadedLegalProfile?.confirmed_at) return 'needs_confirmation';
        return 'complete';
    }

    const editLegalConfirmHint = document.getElementById('edit-legal-confirm-hint');
    function syncLegalConfirmAvailability() {
        if (!editLegalConfirmCheck) return;
        const hasMin = Boolean(
            String(editLegalNameInput?.value || '').trim() &&
            String(editLegalAddrInput?.value || '').trim()
        );
        editLegalConfirmCheck.disabled = !hasMin;
        if (!hasMin) editLegalConfirmCheck.checked = false;
        editLegalConfirmHint?.classList.toggle('is-hidden', hasMin);
    }

    editLegalNameInput?.addEventListener('input', syncLegalConfirmAvailability);
    editLegalAddrInput?.addEventListener('input', syncLegalConfirmAvailability);

    function revokePendingLogoBlob() {
        if (pendingLogoBlobUrl) {
            URL.revokeObjectURL(pendingLogoBlobUrl);
            pendingLogoBlobUrl = null;
        }
    }

    function setEditLogoPreview(src, fileMeta = null, { animate = false } = {}) {
        if (!editShopLogoPreview || !editShopLogoContent) return;
        const img = editShopLogoPreview.querySelector('img');
        const thumbWrap = editShopLogoPreview.querySelector('.shop-logo-thumb-wrap');
        const t = bizT();
        if (src) {
            if (img) {
                thumbWrap?.classList.add('is-loading');
                img.onload = () => {
                    thumbWrap?.classList.remove('is-loading');
                };
                img.onerror = () => {
                    thumbWrap?.classList.remove('is-loading');
                    img.removeAttribute('src');
                    editShopLogoPreview.style.display = 'none';
                    editShopLogoContent.style.display = 'flex';
                    editShopLogoDropZone?.classList.remove('has-image');
                };
                img.src = src;
                if (img.complete && img.naturalWidth > 0) {
                    thumbWrap?.classList.remove('is-loading');
                }
            }
            if (editShopLogoNameEl) {
                editShopLogoNameEl.textContent = fileMeta?.name || t.logo_current_title || 'Shop logo';
            }
            if (editShopLogoSubEl) {
                if (fileMeta?.size) {
                    const kb = Math.max(1, Math.round(fileMeta.size / 1024));
                    editShopLogoSubEl.textContent = kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb} KB`;
                } else {
                    editShopLogoSubEl.textContent = t.logo_hint || 'PNG, JPG or WebP, up to 2 MB';
                }
            }
            const wasEmpty = editShopLogoPreview.style.display === 'none';
            editShopLogoPreview.style.display = 'flex';
            editShopLogoContent.style.display = 'none';
            editShopLogoDropZone?.classList.add('has-image');
            if (animate) {
                if (wasEmpty) {
                    editShopLogoPreview.classList.remove('is-revealing');
                    void editShopLogoPreview.offsetWidth;
                    editShopLogoPreview.classList.add('is-revealing');
                }
                if (thumbWrap) {
                    thumbWrap.classList.remove('is-swapping');
                    void thumbWrap.offsetWidth;
                    thumbWrap.classList.add('is-swapping');
                }
            }
        } else {
            thumbWrap?.classList.remove('is-loading', 'is-swapping');
            if (img) {
                img.onload = null;
                img.onerror = null;
                img.removeAttribute('src');
            }
            editShopLogoPreview.style.display = 'none';
            editShopLogoContent.style.display = 'flex';
            editShopLogoDropZone?.classList.remove('has-image');
            if (animate) {
                editShopLogoContent.classList.remove('is-revealing');
                void editShopLogoContent.offsetWidth;
                editShopLogoContent.classList.add('is-revealing');
            }
        }
    }

    function applySelectedEditLogo(file) {
        if (!file) return;
        if (file.size > 2 * 1024 * 1024) {
            window.showToast(window.t('logo_too_large'), 'error');
            if (editShopLogoInput) editShopLogoInput.value = '';
            return;
        }
        if (!Object.prototype.hasOwnProperty.call(SHOP_LOGO_MIME_TO_EXT, file.type)) {
            window.showToast(window.t('ui_only_png_and_jpg_are_allowed'), 'error');
            if (editShopLogoInput) editShopLogoInput.value = '';
            return;
        }
        revokePendingLogoBlob();
        pendingLogoFile = file;
        pendingLogoRemoved = false;
        pendingLogoBlobUrl = URL.createObjectURL(file);
        setEditLogoPreview(pendingLogoBlobUrl, { name: file.name, size: file.size }, { animate: true });
        syncSaveBtnDirtyState();
    }

    editShopLogoDropZone?.addEventListener('click', (e) => {
        if (e.target.closest('#edit-shop-logo-remove') || e.target.closest('#edit-shop-logo-replace')) return;
        editShopLogoInput?.click();
    });
    editShopLogoReplaceBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        editShopLogoInput?.click();
    });
    editShopLogoDropZone?.addEventListener('dragover', (e) => {
        e.preventDefault();
        editShopLogoDropZone.classList.add('drag-over');
    });
    editShopLogoDropZone?.addEventListener('dragleave', () => {
        editShopLogoDropZone.classList.remove('drag-over');
    });
    editShopLogoDropZone?.addEventListener('drop', (e) => {
        e.preventDefault();
        editShopLogoDropZone.classList.remove('drag-over');
        const file = e.dataTransfer?.files?.[0];
        if (file) applySelectedEditLogo(file);
    });
    editShopLogoInput?.addEventListener('change', () => {
        const file = editShopLogoInput.files?.[0];
        if (file) applySelectedEditLogo(file);
    });
    editShopLogoRemoveBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        revokePendingLogoBlob();
        pendingLogoFile = null;
        pendingLogoRemoved = true;
        if (editShopLogoInput) editShopLogoInput.value = '';
        setEditLogoPreview(null, null, { animate: true });
        syncSaveBtnDirtyState();
    });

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
        syncSaveBtnDirtyState();
        editShopWarrantyInput.focus();
    });

    editShopVatChipsEl?.addEventListener('click', () => {
        setTimeout(syncSaveBtnDirtyState, 0);
    });
    shopContactsForm?.addEventListener('input', syncSaveBtnDirtyState);
    shopContactsForm?.addEventListener('change', syncSaveBtnDirtyState);

    const editEmailClear = wireClearButton(editShopEmailInput, document.getElementById('clear-edit-shop-contact-email'), () => {
        if (editShopEmailErr) editShopEmailErr.textContent = '';
        syncSaveBtnDirtyState();
    });
    const editPhoneClear = wireClearButton(editShopPhoneInput, document.getElementById('clear-edit-shop-contact-phone'), () => {
        if (editShopPhoneErr) editShopPhoneErr.textContent = '';
        syncSaveBtnDirtyState();
    });
    let editShopPhonePair = null;
    let shopContactsSaving = false;
    let initialNonLegalSnapshot = null;

    function readNonLegalSnapshot() {
        return JSON.stringify({
            name: String(editShopNameInput?.value || '').trim(),
            email: String(editShopEmailInput?.value || '').trim().toLowerCase(),
            phoneCountry: String(editShopPhoneCountry?.value || ''),
            phone: String(editShopPhoneInput?.value || '').trim(),
            website: String(editShopWebsiteInput?.value || '').trim(),
            country: String(editShopCountryInput?.value || '').trim().toUpperCase(),
            currency: String(editShopCurrencyInput?.value || '').trim().toUpperCase(),
            timezone: String(editShopTzInput?.value || '').trim(),
            logoState: pendingLogoFile ? 'new' : (pendingLogoRemoved ? 'removed' : 'same'),
            defaultVat: String(editShopDefaultVatInput?.value || '').trim(),
            warranty: String(editShopWarrantyInput?.value || ''),
            requirePass: Boolean(editShopRequirePassRefundInput?.checked),
        });
    }

    function isSettingsDirty() {
        const nonLegalChanged = initialNonLegalSnapshot !== null && readNonLegalSnapshot() !== initialNonLegalSnapshot;
        const legalChanged = Boolean(legalUserEdited) && (
            !initialLegalSnapshot
            || JSON.stringify(readCurrentLegalForm()) !== JSON.stringify(initialLegalSnapshot)
            || Boolean(editLegalConfirmCheck?.checked) !== Boolean(loadedLegalProfile?.confirmed_at)
        );
        return nonLegalChanged || legalChanged;
    }

    function syncSaveBtnDirtyState() {
        const saveBtn = document.getElementById('save-shop-contacts-btn');
        if (!saveBtn) return;
        saveBtn.disabled = shopContactsSaving || !isSettingsDirty();
    }

    if (editShopPhoneCountry && editShopPhoneInput) {
        populateDialCodeSelect(editShopPhoneCountry, bizLang(), getDefaultPhoneCountry(null, bizLang()));
        editShopPhonePair = wirePhoneInputPair(editShopPhoneCountry, editShopPhoneInput);
    }

    let initialLegalSnapshot = null;
    let legalUserEdited = false;
    let legalLoadFailed = false;

    function readCurrentLegalForm() {
        return {
            business_type: String(editLegalTypeSelect?.value || '').trim() || null,
            legal_name: String(editLegalNameInput?.value || '').trim() || null,
            registration_number: String(editLegalRegNoInput?.value || '').trim() || null,
            vat_number: String(editLegalVatNoInput?.value || '').trim() || null,
            tax_id: String(editLegalTaxIdInput?.value || '').trim() || null,
            registration_country: String(editLegalRegCountryInput?.value || '').trim().toUpperCase() || null,
            registered_address: String(editLegalAddrInput?.value || '').trim() || null,
            phone_mode: editLegalPhoneInherit?.checked ? 'inherit' : 'custom',
            contact_phone: editLegalPhoneInherit?.checked ? null : (String(editLegalPhoneInput?.value || '').trim() || null),
            email_mode: editLegalEmailInherit?.checked ? 'inherit' : 'custom',
            contact_email: editLegalEmailInherit?.checked ? null : (String(editLegalEmailInput?.value || '').trim().toLowerCase() || null),
        };
    }

    function markLegalMaterialEdited() {
        legalUserEdited = true;
        // Require explicit re-confirmation whenever material legal details are edited
        if (editLegalConfirmCheck && editLegalConfirmCheck.checked) {
            editLegalConfirmCheck.checked = false;
        }
        syncLegalConfirmAvailability();
        renderLegalStatusBadge(computeLiveLegalStatus());
    }

    [editLegalTypeSelect, editLegalNameInput, editLegalRegNoInput, editLegalVatNoInput, editLegalTaxIdInput, editLegalRegCountryInput, editLegalAddrInput]
        .forEach((el) => {
            if (!el) return;
            el.addEventListener('input', markLegalMaterialEdited);
            el.addEventListener('change', markLegalMaterialEdited);
        });
    [editLegalPhoneInherit, editLegalPhoneInput, editLegalEmailInherit, editLegalEmailInput]
        .forEach((el) => {
            if (!el) return;
            el.addEventListener('input', () => { legalUserEdited = true; });
            el.addEventListener('change', () => { legalUserEdited = true; });
        });
    editLegalConfirmCheck?.addEventListener('change', () => {
        legalUserEdited = true;
        renderLegalStatusBadge(computeLiveLegalStatus());
    });

    function clearErrors() {
        [editShopNameErr, editShopEmailErr, editShopPhoneErr, editShopWebsiteErr, editShopTzErr, editShopVatErr, editLegalErr]
            .forEach((el) => { if (el) el.textContent = ''; });
    }

    function populateLegalFields(lp) {
        if (editLegalTypeSelect) {
            editLegalTypeSelect.value = lp?.business_type || '';
            if (editLegalTypeSelect._cs) editLegalTypeSelect._cs.refresh();
        }
        if (editLegalNameInput) editLegalNameInput.value = lp?.legal_name || '';
        if (editLegalRegNoInput) editLegalRegNoInput.value = lp?.registration_number || '';
        if (editLegalVatNoInput) editLegalVatNoInput.value = lp?.vat_number || '';
        if (editLegalTaxIdInput) editLegalTaxIdInput.value = lp?.tax_id || '';
        if (editLegalRegCountryInput) {
            editLegalRegCountryInput.value = lp?.registration_country || '';
            editLegalRegCountryInput.placeholder = (panelState.currentShop?.country || 'GB').toUpperCase();
        }
        if (editLegalAddrInput) editLegalAddrInput.value = lp?.registered_address || '';
        if (editLegalPhoneInherit) editLegalPhoneInherit.checked = (lp?.phone_mode || 'inherit') !== 'custom';
        if (editLegalPhoneInput) editLegalPhoneInput.value = lp?.contact_phone || '';
        if (editLegalEmailInherit) editLegalEmailInherit.checked = (lp?.email_mode || 'inherit') !== 'custom';
        if (editLegalEmailInput) editLegalEmailInput.value = lp?.contact_email || '';
        if (editLegalConfirmCheck) editLegalConfirmCheck.checked = Boolean(lp?.confirmed_at);
        syncLegalContactVisibility();
        syncLegalConfirmAvailability();
        renderLegalStatusBadge(lp?.legal_status || 'empty');
    }

    const legalFieldsList = [
        editLegalTypeSelect, editLegalNameInput, editLegalRegNoInput, editLegalVatNoInput,
        editLegalTaxIdInput, editLegalRegCountryInput, editLegalAddrInput,
        editLegalPhoneInherit, editLegalPhoneInput, editLegalEmailInherit, editLegalEmailInput,
        editLegalConfirmCheck,
    ];

    function setLegalLoadingState(state, shopId) {
        const legalPane = tabPanels.legal;
        if (!legalPane) return;
        const isLocked = state === 'loading' || state === 'error';
        legalPane.classList.toggle('is-legal-loading', state === 'loading');
        legalFieldsList.forEach((el) => {
            if (!el) return;
            el.disabled = isLocked;
        });
        if (editLegalTypeSelect?._cs) editLegalTypeSelect._cs.refresh();

        let banner = legalPane.querySelector('#legal-load-state-banner');
        if (state === 'ready') {
            banner?.remove();
            syncLegalConfirmAvailability();
            return;
        }
        if (!banner) {
            banner = document.createElement('div');
            banner.id = 'legal-load-state-banner';
            banner.className = 'legal-load-banner';
            legalPane.prepend(banner);
        }
        const lang = bizLang();
        if (state === 'loading') {
            banner.classList.remove('is-error');
            banner.innerHTML = `<div class="legal-skeleton-bar"></div><div class="legal-skeleton-bar is-short"></div>`;
        } else {
            banner.classList.add('is-error');
            const msg = lang === 'ru' ? 'Не удалось загрузить юридический профиль.' : 'Failed to load legal profile.';
            const retryLabel = lang === 'ru' ? 'Повторить' : 'Retry';
            banner.innerHTML = `<span>${msg}</span><button type="button" class="btn-secondary legal-retry-btn">${retryLabel}</button>`;
            banner.querySelector('.legal-retry-btn')?.addEventListener('click', () => loadLegalProfile(shopId));
        }
    }

    async function loadLegalProfile(shopId) {
        const seq = ++legalLoadSeq;
        loadedLegalProfile = null;
        loadedLegalShopId = null;
        initialLegalSnapshot = null;
        legalUserEdited = false;
        legalLoadFailed = false;
        populateLegalFields(null);
        setLegalLoadingState('loading', shopId);
        try {
            const { data, error } = await client.rpc('get_shop_legal_profile', { p_shop_id: shopId });
            if (seq !== legalLoadSeq || panelState.currentShop?.id !== shopId) return;
            if (error) {
                legalLoadFailed = true;
                setLegalLoadingState('error', shopId);
                logError('biz:getShopLegalProfile', error);
                return;
            }
            loadedLegalProfile = data || null;
            loadedLegalShopId = shopId;
            setLegalLoadingState('ready', shopId);
            populateLegalFields(loadedLegalProfile);
            initialLegalSnapshot = readCurrentLegalForm();
            legalUserEdited = false;
            syncSaveBtnDirtyState();
        } catch (err) {
            if (seq !== legalLoadSeq || panelState.currentShop?.id !== shopId) return;
            legalLoadFailed = true;
            setLegalLoadingState('error', shopId);
            logError('biz:getShopLegalProfileEx', err);
        }
    }

    function openShopContactsModal(initialTab = 'profile') {
        if (!shopContactsModal || !panelState.currentShop) return;
        const shop = panelState.currentShop;
        clearErrors();
        switchSettingsTab(typeof initialTab === 'string' ? initialTab : 'profile', { instant: true });

        if (editShopNameInput) editShopNameInput.value = shop.shop_name || '';
        if (editShopEmailInput) editShopEmailInput.value = shop.contact_email || '';
        if (editShopWebsiteInput) editShopWebsiteInput.value = shop.website || '';
        if (editShopCountryInput) editShopCountryInput.value = (shop.country || '').toUpperCase();
        if (editShopCurrencyInput) editShopCurrencyInput.value = (shop.currency || 'EUR').toUpperCase();
        if (editShopTzInput) {
            populateTimezoneSelect(editShopTzInput, {
                currentValue: shop.timezone || '',
                emptyLabel: bizLang() === 'ru' ? 'Не указан' : 'Not set',
                container: shopContactsModal,
            });
        }

        const hasReceipts = Boolean(shop.has_receipts)
            || Number(panelState.receiptsAllCount || 0) > 0
            || (Array.isArray(panelState.currentReceiptsList) && panelState.currentReceiptsList.length > 0);
        if (editShopCountryInput) editShopCountryInput.disabled = hasReceipts;
        if (editShopCurrencyInput) editShopCurrencyInput.disabled = hasReceipts;
        settingsRegionLockHint?.classList.toggle('is-hidden', !hasReceipts);

        if (editShopDefaultVatInput) {
            const curDefVat = Number(shop.default_vat_rate);
            editShopDefaultVatInput.value = Number.isFinite(curDefVat) ? String(curDefVat) : '0';
            renderVatPresetChips(editShopVatChipsEl, editShopDefaultVatInput, shop.country);
        }
        if (editShopWarrantyInput) {
            editShopWarrantyInput.value = shop.warranty_terms || '';
            syncWarrantyCounter();
        }
        if (editShopRequirePassRefundInput) {
            editShopRequirePassRefundInput.checked = Boolean(shop.require_pass_for_refund);
        }

        const fallbackCountry = getDefaultPhoneCountry(shop.country, bizLang());
        if (editShopPhoneCountry && editShopPhoneInput) {
            if (shop.contact_phone) {
                const parsed = splitPhone(shop.contact_phone, fallbackCountry);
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
        revokePendingLogoBlob();
        pendingLogoFile = null;
        pendingLogoRemoved = false;
        if (editShopLogoInput) editShopLogoInput.value = '';
        if (shop.logo_path) {
            const { data: pubData } = client.storage.from('shop-logos').getPublicUrl(shop.logo_path);
            const cacheVer = shop.updated_at ? `?v=${encodeURIComponent(shop.updated_at)}` : '';
            setEditLogoPreview(pubData?.publicUrl ? `${pubData.publicUrl}${cacheVer}` : null);
        } else {
            setEditLogoPreview(null);
        }

        loadLegalProfile(shop.id);
        initialNonLegalSnapshot = readNonLegalSnapshot();
        syncSaveBtnDirtyState();

        shopContactsModal.classList.remove('is-hidden');
        shopContactsModal.setAttribute('aria-hidden', 'false');
        document.documentElement.classList.add('modal-open');
        requestAnimationFrame(() => updateSettingsTabIndicator(true));
    }

    function closeShopContactsModal() {
        if (!shopContactsModal || shopContactsModal.classList.contains('is-hidden') || shopContactsModal.classList.contains('closing')) return;
        shopContactsModal.classList.add('closing');
        setTimeout(() => {
            shopContactsModal.classList.add('is-hidden');
            shopContactsModal.classList.remove('closing');
            shopContactsModal.setAttribute('aria-hidden', 'true');
            revokePendingLogoBlob();
            pendingLogoFile = null;
            pendingLogoRemoved = false;
            if (editShopLogoInput) editShopLogoInput.value = '';
            syncBodyModalLock();
        }, 200);
    }

    document.getElementById('close-shop-contacts-modal')?.addEventListener('click', closeShopContactsModal);
    document.getElementById('cancel-shop-contacts-btn')?.addEventListener('click', closeShopContactsModal);
    shopContactsModal?.addEventListener('click', (e) => {
        if (e.target === shopContactsModal || e.target.classList.contains('modal-backdrop')) closeShopContactsModal();
    });
    attachModalA11y(shopContactsModal, { mode: 'hidden', onClose: closeShopContactsModal });

    shopContactsForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (shopContactsSaving || !panelState.currentShop) return;
        const shop = panelState.currentShop;
        const t = bizT();
        const lang = bizLang();
        clearErrors();

        const rawName = String(editShopNameInput?.value || '').trim();
        const rawEmail = String(editShopEmailInput?.value || '').trim().toLowerCase();
        const rawLocalPhone = String(editShopPhoneInput?.value || '').trim();
        const rawWebsite = String(editShopWebsiteInput?.value || '').trim();
        const rawCountry = String(editShopCountryInput?.value || shop.country || '').trim().toUpperCase();
        const rawCurrency = String(editShopCurrencyInput?.value || shop.currency || 'EUR').trim().toUpperCase();
        const rawTz = String(editShopTzInput?.value || '').trim();

        let valid = true;
        if (!rawName || rawName.length > 120) {
            if (editShopNameErr) editShopNameErr.textContent = lang === 'ru' ? 'Укажите название бизнеса' : 'Enter a business name';
            switchSettingsTab('profile');
            valid = false;
        }
        if (rawEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(rawEmail)) {
            if (editShopEmailErr) editShopEmailErr.textContent = t.shop_contacts_err_email || (lang !== 'ru' ? 'Enter a valid email address' : 'Введите корректный email');
            switchSettingsTab('profile');
            valid = false;
        }
        if (rawWebsite && !/^https?:\/\/[^\s/$.?#][^\s]*$/i.test(rawWebsite)) {
            if (editShopWebsiteErr) editShopWebsiteErr.textContent = t.ui_invalid_website_url || (lang !== 'ru' ? 'Website must start with http:// or https://' : 'Сайт должен начинаться с http:// или https://');
            switchSettingsTab('profile');
            valid = false;
        }

        let normalizedPhone = '';
        if (rawLocalPhone) {
            const e164 = normalizePhone(editShopPhoneCountry?.value, rawLocalPhone);
            if (!e164) {
                if (editShopPhoneErr) editShopPhoneErr.textContent = t.shop_contacts_err_phone || (lang !== 'ru' ? 'Enter a valid phone number' : 'Введите корректный номер телефона');
                switchSettingsTab('profile');
                valid = false;
            } else {
                normalizedPhone = e164;
            }
        }

        const rawVatStr = String(editShopDefaultVatInput?.value ?? '').trim().replace(',', '.');
        const parsedDefaultVat = rawVatStr === '' ? 0 : Number(rawVatStr);
        if (!Number.isFinite(parsedDefaultVat) || parsedDefaultVat < 0 || parsedDefaultVat > 100) {
            if (editShopVatErr) {
                editShopVatErr.textContent = t.default_vat_err || (lang !== 'ru' ? 'Enter a VAT rate between 0 and 100%' : 'Укажите ставку НДС от 0 до 100%');
            }
            switchSettingsTab('receipts');
            valid = false;
        }
        const normalizedDefaultVat = Number.isFinite(parsedDefaultVat)
            ? Math.round(parsedDefaultVat * 100) / 100
            : 0;

        if (valid && loadedLegalShopId === shop.id) {
            const customLegalPhone = !editLegalPhoneInherit?.checked;
            const legalPhoneVal = String(editLegalPhoneInput?.value || '').trim();
            const customLegalEmail = !editLegalEmailInherit?.checked;
            const legalEmailVal = String(editLegalEmailInput?.value || '').trim();

            if (customLegalPhone && !legalPhoneVal) {
                window.showToast(
                    lang === 'ru'
                        ? 'Укажите юридический телефон или включите «Использовать телефон бизнеса»'
                        : 'Enter a legal contact phone or enable "Use business phone"',
                    'warning'
                );
                switchSettingsTab('legal');
                requestAnimationFrame(() => {
                    editLegalPhoneInput?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    editLegalPhoneInput?.focus();
                });
                valid = false;
            } else if (customLegalEmail && !legalEmailVal) {
                window.showToast(
                    lang === 'ru'
                        ? 'Укажите юридический email или включите «Использовать email бизнеса»'
                        : 'Enter a legal contact email or enable "Use business email"',
                    'warning'
                );
                switchSettingsTab('legal');
                requestAnimationFrame(() => {
                    editLegalEmailInput?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    editLegalEmailInput?.focus();
                });
                valid = false;
            } else if (customLegalEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(legalEmailVal)) {
                window.showToast(
                    lang === 'ru'
                        ? 'Введите корректный юридический email'
                        : 'Enter a valid legal contact email address',
                    'warning'
                );
                switchSettingsTab('legal');
                requestAnimationFrame(() => {
                    editLegalEmailInput?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    editLegalEmailInput?.focus();
                });
                valid = false;
            }
        }

        if (!valid) return;

        const saveBtn = document.getElementById('save-shop-contacts-btn');
        shopContactsSaving = true;
        if (saveBtn) saveBtn.disabled = true;

        const normalizedWarrantyTerms = String(editShopWarrantyInput?.value || '').trim().slice(0, 350) || null;
        const requirePassForRefund = Boolean(editShopRequirePassRefundInput?.checked);

        try {
            // 0. Guard against silent loss of Legal edits if Legal profile failed to load or is still loading
            const legalAttempted = activeTab === 'legal' || legalUserEdited;
            if (legalAttempted && loadedLegalShopId !== shop.id) {
                if (editLegalErr) {
                    editLegalErr.textContent = legalLoadFailed
                        ? (lang === 'ru' ? 'Не удалось загрузить юридический профиль. Переоткройте настройки.' : 'Failed to load legal profile. Please reopen settings.')
                        : (lang === 'ru' ? 'Юридический профиль ещё загружается, подождите секунду.' : 'Legal profile is still loading, please wait a moment.');
                }
                switchSettingsTab('legal');
                return;
            }

            // 1. Build Business Profile & Legal Profile patches and save atomically in ONE transaction
            const bizPatch = {};
            if (rawName !== (shop.shop_name || '')) bizPatch.shop_name = rawName;
            if ((rawEmail || null) !== (shop.contact_email || null)) bizPatch.contact_email = rawEmail || null;
            if ((normalizedPhone || null) !== (shop.contact_phone || null)) bizPatch.contact_phone = normalizedPhone || null;
            if ((rawWebsite || null) !== (shop.website || null)) bizPatch.website = rawWebsite || null;
            if ((rawTz || null) !== (shop.timezone || null)) bizPatch.timezone = rawTz || null;
            if (normalizedDefaultVat !== Number(shop.default_vat_rate ?? 0)) bizPatch.default_vat_rate = normalizedDefaultVat;
            if (normalizedWarrantyTerms !== (shop.warranty_terms || null)) bizPatch.warranty_terms = normalizedWarrantyTerms;
            if (requirePassForRefund !== Boolean(shop.require_pass_for_refund)) bizPatch.require_pass_for_refund = requirePassForRefund;
            if (!editShopCountryInput?.disabled && rawCountry && rawCountry !== (shop.country || '').toUpperCase()) {
                bizPatch.country = rawCountry;
            }
            if (!editShopCurrencyInput?.disabled && rawCurrency && rawCurrency !== (shop.currency || '').toUpperCase()) {
                bizPatch.currency = rawCurrency;
            }

            let legalPatch = null;
            let confirmLegalParam = null;
            if (loadedLegalShopId === shop.id && initialLegalSnapshot) {
                const curLegal = readCurrentLegalForm();
                const diff = {};
                for (const key of Object.keys(curLegal)) {
                    if (curLegal[key] !== initialLegalSnapshot[key]) {
                        diff[key] = curLegal[key];
                    }
                }
                const wasConfirmed = Boolean(loadedLegalProfile?.confirmed_at);
                const confirmChecked = Boolean(editLegalConfirmCheck?.checked && !editLegalConfirmCheck?.disabled);
                const confirmChanged = confirmChecked !== wasConfirmed;

                if (Object.keys(diff).length > 0 || confirmChanged) {
                    legalPatch = diff;
                    // 3-way semantics: true = confirm, false = explicitly unconfirm, null = preserve unless material change
                    confirmLegalParam = confirmChanged ? confirmChecked : (confirmChecked ? true : null);
                }
            }

            const hasBizChanges = Object.keys(bizPatch).length > 0;
            const hasLegalChanges = legalPatch !== null || confirmLegalParam !== null;

            let updatedBiz = null;
            if (hasBizChanges || hasLegalChanges) {
                const { data: atomicRes, error: atomicErr } = await client.rpc('update_shop_settings_atomic', {
                    p_shop_id: shop.id,
                    p_business_patch: hasBizChanges ? bizPatch : null,
                    p_legal_patch: legalPatch,
                    p_confirm_legal: confirmLegalParam,
                });
                if (atomicErr) throw atomicErr;
                if (atomicRes?.shop) {
                    updatedBiz = atomicRes.shop;
                    panelState.currentShop = { ...panelState.currentShop, ...updatedBiz };
                }
                if (atomicRes?.legal_profile) {
                    loadedLegalProfile = atomicRes.legal_profile;
                    initialLegalSnapshot = readCurrentLegalForm();
                    legalUserEdited = false;
                }
            }

            // 3. Handle logo upload / removal if changed
            let nextLogoPath = shop.logo_path || null;
            const oldLogoPath = shop.logo_path || null;
            const removeOldLogoIfUnused = async (pathToClean) => {
                if (!pathToClean) return;
                try {
                    const { count, error: cntErr } = await client
                        .from('business_receipts')
                        .select('id', { count: 'exact', head: true })
                        .eq('shop_id', shop.id)
                        .eq('logo_path', pathToClean);
                    if (!cntErr && (count || 0) === 0) {
                        await client.storage.from('shop-logos').remove([pathToClean]).catch(() => {});
                    }
                } catch (_) { /* non-fatal */ }
            };

            if (pendingLogoFile) {
                const ext = SHOP_LOGO_MIME_TO_EXT[pendingLogoFile.type];
                if (!ext) {
                    window.showToast(window.t('ui_only_png_and_jpg_are_allowed'), 'error');
                    return;
                }
                const filePath = `${shop.id}/logo-${Date.now()}.${ext}`;
                const { error: upErr } = await client.storage
                    .from('shop-logos')
                    .upload(filePath, pendingLogoFile, { upsert: false, contentType: pendingLogoFile.type });
                if (upErr) throw upErr;
                nextLogoPath = filePath;
            } else if (pendingLogoRemoved && oldLogoPath) {
                nextLogoPath = null;
            }

            if (nextLogoPath !== oldLogoPath) {
                const { error: logoDbErr } = await client
                    .from('shops')
                    .update({ logo_path: nextLogoPath })
                    .eq('id', shop.id);
                if (logoDbErr) throw logoDbErr;
                if (oldLogoPath) await removeOldLogoIfUnused(oldLogoPath);
            }

            panelState.currentShop = {
                ...panelState.currentShop,
                ...(updatedBiz || {}),
                logo_path: nextLogoPath,
            };
            sessionStorage.setItem('current_shop', JSON.stringify(panelState.currentShop));
            updateShopInfo(panelState.currentShop);
            window.dispatchEvent(new CustomEvent('business-shop-updated'));
            closeShopContactsModal();
            window.showToast(t.shop_contacts_saved || (lang !== 'ru' ? 'Business settings saved' : 'Настройки бизнеса сохранены'), 'success');
        } catch (err) {
            logError('biz:saveShopContacts', err);
            const msg = String(err?.message || '');
            if (msg.includes('INVALID_TIMEZONE')) {
                if (editShopTzErr) editShopTzErr.textContent = lang === 'ru' ? 'Некорректный часовой пояс (напр. Europe/London)' : 'Invalid time zone (e.g. Europe/London)';
                switchSettingsTab('profile');
            } else if (msg.includes('INVALID_WEBSITE')) {
                if (editShopWebsiteErr) editShopWebsiteErr.textContent = lang === 'ru' ? 'Сайт должен начинаться с http:// или https://' : 'Website must start with http:// or https://';
                switchSettingsTab('profile');
            } else if (msg.includes('COUNTRY_LOCKED_AFTER_RECEIPTS') || msg.includes('CURRENCY_LOCKED_AFTER_RECEIPTS')) {
                window.showToast(lang === 'ru' ? 'Страну и валюту нельзя изменить после выпуска чеков' : 'Country and currency cannot be changed after issuing receipts', 'warning');
                switchSettingsTab('profile');
            } else if (msg.includes('INVALID_COUNTRY')) {
                window.showToast(lang === 'ru' ? 'Укажите корректный 2-буквенный ISO-код страны (напр. GB, DE)' : 'Enter a valid 2-letter ISO country code (e.g. GB, DE)', 'error');
                switchSettingsTab('profile');
            } else if (msg.includes('INVALID_CURRENCY')) {
                window.showToast(lang === 'ru' ? 'Укажите корректный 3-буквенный ISO-код валюты (напр. GBP, EUR)' : 'Enter a valid 3-letter ISO currency code (e.g. GBP, EUR)', 'error');
                switchSettingsTab('profile');
            } else if (msg.includes('INVALID_CONTACT_EMAIL')) {
                if (activeTab === 'legal' || !editShopEmailErr) {
                    if (editLegalErr) editLegalErr.textContent = lang === 'ru' ? 'Введите корректный контактный email' : 'Enter a valid contact email address';
                    switchSettingsTab('legal');
                } else {
                    editShopEmailErr.textContent = lang === 'ru' ? 'Введите корректный email' : 'Enter a valid email address';
                    switchSettingsTab('profile');
                }
            } else if (msg.includes('INVALID_CONTACT_PHONE')) {
                if (activeTab === 'legal' || !editShopPhoneErr) {
                    if (editLegalErr) editLegalErr.textContent = lang === 'ru' ? 'Введите корректный номер телефона' : 'Enter a valid contact phone number';
                    switchSettingsTab('legal');
                } else {
                    editShopPhoneErr.textContent = lang === 'ru' ? 'Введите корректный номер телефона' : 'Enter a valid phone number';
                    switchSettingsTab('profile');
                }
            } else if (msg.includes('INVALID_REGISTRATION_COUNTRY')) {
                if (editLegalErr) editLegalErr.textContent = lang === 'ru' ? 'Укажите корректный 2-буквенный код страны регистрации (напр. GB)' : 'Enter a valid 2-letter registration country code (e.g. GB)';
                switchSettingsTab('legal');
            } else if (msg.includes('INVALID_REGISTRATION_NUMBER') || msg.includes('INVALID_VAT_NUMBER') || msg.includes('INVALID_TAX_ID')) {
                if (editLegalErr) editLegalErr.textContent = lang === 'ru' ? 'Проверьте регистрационный или налоговый номер (до 80 символов)' : 'Check registration, VAT, or tax ID (max 80 characters)';
                switchSettingsTab('legal');
            } else if (msg.includes('LEGAL_PROFILE_INCOMPLETE') || msg.includes('LEGAL_PROFILE_EMPTY')) {
                if (editLegalErr) editLegalErr.textContent = lang === 'ru' ? 'Для подтверждения заполните юридическое название и адрес' : 'Enter legal name and registered address to confirm';
                switchSettingsTab('legal');
            } else {
                window.showToast(window.t('toast_failed_to_save_settings'), 'error');
            }
        } finally {
            shopContactsSaving = false;
            syncSaveBtnDirtyState();
        }
    });

    function reset() {
        loadedLegalProfile = null;
        loadedLegalShopId = null;
        legalLoadSeq += 1;
        clearErrors();
    }

    return { open: openShopContactsModal, reset };
}
