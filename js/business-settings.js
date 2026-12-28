import { logError } from './security.js?v=202612281628';
import { attachModalA11y } from './modal-a11y.js?v=202612281628';
import { normalizePhone, splitPhone, getDefaultPhoneCountry, populateDialCodeSelect, wirePhoneInputPair } from './phone-utils.js?v=202612281628';

export function createPanel({
    panelState, syncBodyModalLock, client, bizLang, bizT, updateShopInfo, wireClearButton,
    renderVatPresetChips,
}) {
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
    const editShopRequirePassRefundInput = document.getElementById('edit-shop-require-pass-refund');
    const editShopWarrantyCounter = document.getElementById('edit-shop-warranty-counter');
    const editShopWarrantyPresets = document.getElementById('edit-shop-warranty-presets');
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

    function revokePendingLogoBlob() {
        if (pendingLogoBlobUrl) {
            URL.revokeObjectURL(pendingLogoBlobUrl);
            pendingLogoBlobUrl = null;
        }
    }

    function setEditLogoPreview(src, fileMeta = null) {
        if (!editShopLogoPreview || !editShopLogoContent) return;
        const img = editShopLogoPreview.querySelector('img');
        const t = bizT();
        if (src) {
            if (img) {
                img.onerror = () => {
                    img.removeAttribute('src');
                    editShopLogoPreview.style.display = 'none';
                    editShopLogoContent.style.display = 'flex';
                    editShopLogoDropZone?.classList.remove('has-image');
                };
                img.src = src;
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
            editShopLogoPreview.style.display = 'flex';
            editShopLogoContent.style.display = 'none';
            editShopLogoDropZone?.classList.add('has-image');
        } else {
            if (img) {
                img.onerror = null;
                img.removeAttribute('src');
            }
            editShopLogoPreview.style.display = 'none';
            editShopLogoContent.style.display = 'flex';
            editShopLogoDropZone?.classList.remove('has-image');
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
        setEditLogoPreview(pendingLogoBlobUrl, { name: file.name, size: file.size });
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
        setEditLogoPreview(null);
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
        if (!shopContactsModal || !panelState.currentShop) return;
        if (editShopEmailErr) editShopEmailErr.textContent = '';
        if (editShopPhoneErr) editShopPhoneErr.textContent = '';
        if (editShopVatErr) editShopVatErr.textContent = '';
        if (editShopEmailInput) editShopEmailInput.value = panelState.currentShop.contact_email || '';
        if (editShopDefaultVatInput) {
            const curDefVat = Number(panelState.currentShop.default_vat_rate);
            editShopDefaultVatInput.value = Number.isFinite(curDefVat) ? String(curDefVat) : '0';
            renderVatPresetChips(editShopVatChipsEl, editShopDefaultVatInput, panelState.currentShop.country);
        }
        if (editShopWarrantyInput) {
            editShopWarrantyInput.value = panelState.currentShop.warranty_terms || '';
            syncWarrantyCounter();
        }
        if (editShopRequirePassRefundInput) {
            editShopRequirePassRefundInput.checked = Boolean(panelState.currentShop.require_pass_for_refund);
        }

        const fallbackCountry = getDefaultPhoneCountry(panelState.currentShop.country, bizLang());
        if (editShopPhoneCountry && editShopPhoneInput) {
            if (panelState.currentShop.contact_phone) {
                const parsed = splitPhone(panelState.currentShop.contact_phone, fallbackCountry);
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
        if (panelState.currentShop.logo_path) {
            const { data: pubData } = client.storage.from('shop-logos').getPublicUrl(panelState.currentShop.logo_path);
            setEditLogoPreview(pubData?.publicUrl ? `${pubData.publicUrl}?t=${Date.now()}` : null);
        } else {
            setEditLogoPreview(null);
        }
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
            let nextLogoPath = panelState.currentShop.logo_path || null;
            const oldLogoPath = panelState.currentShop.logo_path || null;

            const removeOldLogoIfUnused = async (pathToClean) => {
                if (!pathToClean) return;
                try {
                    const { count, error: cntErr } = await client
                        .from('business_receipts')
                        .select('id', { count: 'exact', head: true })
                        .eq('shop_id', panelState.currentShop.id)
                        .eq('logo_path', pathToClean);
                    if (!cntErr && (count || 0) === 0) {
                        await client.storage.from('shop-logos').remove([pathToClean]).catch(() => {});
                    }
                } catch (_) { /* non-fatal: keep file rather than risk breaking old receipts */ }
            };

            if (pendingLogoFile) {
                const ext = SHOP_LOGO_MIME_TO_EXT[pendingLogoFile.type];
                if (!ext) {
                    window.showToast(window.t('ui_only_png_and_jpg_are_allowed'), 'error');
                    return;
                }
                // Versioned filename avoids browser/CDN cache staleness and preserves old logos referenced by issued receipts
                const filePath = `${panelState.currentShop.id}/logo-${Date.now()}.${ext}`;
                const { error: upErr } = await client.storage
                    .from('shop-logos')
                    .upload(filePath, pendingLogoFile, { upsert: false, contentType: pendingLogoFile.type });
                if (upErr) throw upErr;
                nextLogoPath = filePath;
            } else if (pendingLogoRemoved && oldLogoPath) {
                nextLogoPath = null;
            }

            const requirePassForRefund = Boolean(editShopRequirePassRefundInput?.checked);

            const { error } = await client
                .from('shops')
                .update({
                    contact_email: rawEmail,
                    contact_phone: normalizedPhone,
                    default_vat_rate: normalizedDefaultVat,
                    warranty_terms: normalizedWarrantyTerms,
                    require_pass_for_refund: requirePassForRefund,
                    logo_path: nextLogoPath,
                })
                .eq('id', panelState.currentShop.id);
            if (error) throw error;

            if (oldLogoPath && oldLogoPath !== nextLogoPath) {
                await removeOldLogoIfUnused(oldLogoPath);
            }

            panelState.currentShop = {
                ...panelState.currentShop,
                contact_email: rawEmail,
                contact_phone: normalizedPhone,
                default_vat_rate: normalizedDefaultVat,
                warranty_terms: normalizedWarrantyTerms,
                require_pass_for_refund: requirePassForRefund,
                logo_path: nextLogoPath,
            };
            sessionStorage.setItem('current_shop', JSON.stringify(panelState.currentShop));
            updateShopInfo(panelState.currentShop);
            window.dispatchEvent(new CustomEvent('business-shop-updated'));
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

    return { open: openShopContactsModal };
}
