import { logError } from './security.js?v=202612260103';
import { attachModalA11y } from './modal-a11y.js?v=202612260103';
import { normalizePhone, splitPhone, getDefaultPhoneCountry, populateDialCodeSelect, wirePhoneInputPair } from './phone-utils.js?v=202612260103';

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
            const { error } = await client
                .from('shops')
                .update({
                    contact_email: rawEmail,
                    contact_phone: normalizedPhone,
                    default_vat_rate: normalizedDefaultVat,
                    warranty_terms: normalizedWarrantyTerms,
                })
                .eq('id', panelState.currentShop.id);
            if (error) throw error;

            panelState.currentShop = {
                ...panelState.currentShop,
                contact_email: rawEmail,
                contact_phone: normalizedPhone,
                default_vat_rate: normalizedDefaultVat,
                warranty_terms: normalizedWarrantyTerms,
            };
            sessionStorage.setItem('current_shop', JSON.stringify(panelState.currentShop));
            updateShopInfo(panelState.currentShop);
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
