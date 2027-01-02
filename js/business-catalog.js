import { escapeHtml, logError } from './security.js?v=202701020458';
import { attachModalA11y } from './modal-a11y.js?v=202701020458';
import { refreshShopCurrencyFromServer } from './cart-currency-guard.js?v=202701020458';

export function createPanel({
    panelState, syncBodyModalLock, fmtMoney, renderItemCategoryOptions, isPricesInclVat, bizLang, bizT,
    catalogPickerModal, getCategoryIconClass, renderCatalogWidget, getPastReceiptProducts,
    renderKindSegmentedControl, renderCategoryChips, filterProducts, buildProductMetaText,
    renderCatalogPickerList, loadShopProducts,
}) {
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

    let editingProductId = null;
    let productFormOpenedCurrency = null;
    let catalogSearchQuery = '';
    let catalogCategoryFilter = 'all';

    let productSubmitting = false;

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
        const saveBtn = document.getElementById('save-product-btn');
        if (saveBtn) {
            saveBtn.setAttribute('data-i18n', kind === 'service' ? 'save_service_btn' : 'save_product_btn');
            saveBtn.textContent = kind === 'service'
                ? (t.save_service_btn || (lang !== 'ru' ? 'Save service' : 'Сохранить услугу'))
                : (t.save_product_btn || (lang !== 'ru' ? 'Save product' : 'Сохранить товар'));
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

    function showCatalogStaleBanner(onRetry) {
        if (!catalogListEl) return;
        const id = 'catalog-list-stale-notice';
        document.getElementById(id)?.remove();
        if (!onRetry) return;
        const t = bizT();
        const lang = bizLang();
        const isEn = lang !== 'ru';
        const when = panelState.catalogLastLoadedAt
            ? new Date(panelState.catalogLastLoadedAt).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })
            : '—';
        const msg = (t.catalog_stale_notice || (isEn
            ? "Couldn't refresh catalog. Showing data from {time}."
            : 'Не удалось обновить каталог. Показаны данные от {time}.')).replace('{time}', when);
        const retryTxt = window.t('ui_retry') || (isEn ? 'Try again' : 'Повторить');
        const notice = document.createElement('div');
        notice.id = id;
        notice.className = 'ledger-stale-notice';
        notice.setAttribute('role', 'status');
        notice.innerHTML = `<span class="ledger-stale-notice-text">
                <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                <span>${escapeHtml(msg)}</span>
            </span>
            <button type="button" class="btn btn-outline btn-sm biz-catalog-retry-btn">
                <i class="fa-solid fa-rotate-right" aria-hidden="true"></i>
                <span>${escapeHtml(retryTxt)}</span>
            </button>`;
        const btn = notice.querySelector('.biz-catalog-retry-btn');
        btn?.addEventListener('click', () => {
            btn.disabled = true;
            onRetry();
        }, { once: true });
        catalogListEl.before(notice);
    }

    function retryLoadCatalog() {
        const shopId = panelState.currentShop?.id;
        if (!shopId || typeof loadShopProducts !== 'function') return;
        loadShopProducts(shopId).then(() => {
            if (panelState.currentShop?.id === shopId && catalogModal && !catalogModal.classList.contains('is-hidden')) {
                renderCatalogList({ animate: false });
            }
        }).catch(() => {});
    }

    function renderCatalogList({ animate = false } = {}) {
        if (!catalogListEl) return;
        showCatalogStaleBanner(null);
        const hasServices = panelState.currentShopProducts.some((p) => p.item_kind === 'service');
        if (!hasServices) catalogKindFilter = 'all';
        renderKindSegmentedControl(catalogKindChipsEl, catalogKindFilter, panelState.currentShopProducts, (next) => {
            catalogKindFilter = next;
            catalogCategoryFilter = 'all';
            renderCatalogList({ animate: true });
        });
        const kindScoped = catalogKindFilter === 'all'
            ? panelState.currentShopProducts
            : panelState.currentShopProducts.filter((p) => (p.item_kind === 'service' ? 'service' : 'product') === catalogKindFilter);
        renderCategoryChips(catalogCategoryChipsEl, catalogCategoryFilter, (nextCat) => {
            if (nextCat === catalogCategoryFilter) return;
            catalogCategoryFilter = nextCat;
            renderCatalogList({ animate: true });
        }, kindScoped, catalogKindFilter);

        const hasPastItems = getPastReceiptProducts().length > 0;
        if (importCatalogBtn) {
            importCatalogBtn.classList.toggle('is-hidden', panelState.currentShopProducts.length > 0 || !hasPastItems || panelState.catalogLoadFailed);
        }
        const openImportFooterBtn = document.getElementById('open-import-catalog-btn');
        if (openImportFooterBtn) {
            openImportFooterBtn.classList.toggle('is-hidden', panelState.currentShopProducts.length === 0 || !hasPastItems);
        }

        if (panelState.catalogLoadFailed && !panelState.catalogLoadedOnce && panelState.currentShopProducts.length === 0) {
            const t = bizT();
            const isEn = bizLang() !== 'ru';
            if (catalogEmptyEl) catalogEmptyEl.style.display = 'none';
            catalogListEl.style.display = '';
            catalogListEl.innerHTML = `<div class="empty-state error" style="text-align:center;padding:2rem 1rem;display:flex;flex-direction:column;align-items:center;gap:0.75rem;">
                <p style="margin:0;color:var(--text-muted);">${escapeHtml(t.catalog_load_error || (isEn ? 'Failed to load catalog' : 'Не удалось загрузить каталог'))}</p>
                <button type="button" class="btn btn-outline btn-sm biz-catalog-retry-btn">
                    <i class="fa-solid fa-rotate-right" aria-hidden="true"></i>
                    <span>${escapeHtml(window.t('ui_retry') || (isEn ? 'Try again' : 'Повторить'))}</span>
                </button>
            </div>`;
            const retryBtn = catalogListEl.querySelector('.biz-catalog-retry-btn');
            retryBtn?.addEventListener('click', () => {
                retryBtn.disabled = true;
                retryLoadCatalog();
            }, { once: true });
            return;
        }

        if (panelState.catalogLoadFailed && panelState.catalogLoadedOnce) {
            showCatalogStaleBanner(retryLoadCatalog);
        }

        const filtered = filterProducts(kindScoped, catalogSearchQuery, catalogCategoryFilter);
        if (panelState.currentShopProducts.length === 0) {
            catalogListEl.innerHTML = '';
            catalogListEl.style.display = 'none';
            if (catalogEmptyEl) catalogEmptyEl.style.display = 'block';
            return;
        }

        if (catalogEmptyEl) catalogEmptyEl.style.display = 'none';
        catalogListEl.style.display = '';
        if (filtered.length === 0) {
            const lang = bizLang();
            catalogListEl.innerHTML = `<div class="empty-state" style="padding:1.5rem 0;"><p>${escapeHtml(window.t('ui_no_matching_products'))}</p></div>`;
            return;
        }

        const t = bizT();
        const lang = bizLang();
        const svcLabel = t.kind_service || (lang !== 'ru' ? 'Service' : 'Услуга');
        catalogListEl.innerHTML = filtered.map((p) => {
            const isSvc = p.item_kind === 'service';
            const meta = buildProductMetaText(p);
            const iconCls = p.category ? getCategoryIconClass(p.category) : (isSvc ? 'fa-screwdriver-wrench' : 'fa-box');
            const svcBadge = isSvc ? ` <span class="service-kind-badge">${escapeHtml(svcLabel)}</span>` : '';
            return `
                <div class="catalog-item-card is-clickable" data-product-id="${escapeHtml(p.id)}" role="button" tabindex="0" aria-label="${escapeHtml((t.edit_btn || 'Edit') + (p.name ? ': ' + p.name : ''))}">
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
                            <button type="button" class="catalog-icon-btn is-delete" data-catalog-delete="${escapeHtml(p.id)}" title="${escapeHtml(t.delete_btn || 'Delete')}" aria-label="${escapeHtml((t.delete_btn || 'Delete') + (p.name ? ': ' + p.name : ''))}"><i class="fa-solid fa-trash" aria-hidden="true"></i></button>
                            <span class="catalog-item-chevron" aria-hidden="true"><i class="fa-solid fa-chevron-right"></i></span>
                        </div>
                    </div>
                </div>`;
        }).join('');
        if (animate) {
            catalogListEl.classList.remove('is-tab-entering');
            void catalogListEl.offsetWidth;
            catalogListEl.classList.add('is-tab-entering');
            catalogListEl.addEventListener('animationend', () => {
                catalogListEl.classList.remove('is-tab-entering');
            }, { once: true });
        }
    }

    function openCatalogModal() {
        if (!catalogModal || !panelState.currentShop) return;
        catalogSearchQuery = '';
        catalogCategoryFilter = 'all';
        if (catalogSearchInput) catalogSearchInput.value = '';
        if (catalogSearchClear) catalogSearchClear.style.display = 'none';
        renderCatalogList({ animate: true });
        catalogModal.classList.remove('is-hidden');
        catalogModal.setAttribute('aria-hidden', 'false');
        document.documentElement.classList.add('modal-open');
        if (typeof loadShopProducts === 'function') {
            const shopId = panelState.currentShop.id;
            loadShopProducts(shopId).then(() => {
                if (panelState.currentShop?.id === shopId && !catalogModal.classList.contains('is-hidden')) {
                    renderCatalogList({ animate: false });
                }
            }).catch(() => {});
        }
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
        if (productWarrantyUnitToggle) productWarrantyUnitToggle.dataset.unit = norm;
        if (productWarrantyInput) productWarrantyInput.max = norm === 'days' ? '3650' : '1200';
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
        productFormOpenedCurrency = String(panelState.currentShop?.currency || 'EUR').trim().toUpperCase();
        if (productFormTitle) {
            productFormTitle.textContent = editingProductId
                ? (t.product_form_title_edit || (lang !== 'ru' ? 'Edit Product' : 'Редактировать товар'))
                : (t.product_form_title_new || (lang !== 'ru' ? 'New Product' : 'Новый товар'));
        }
        if (productPriceCurrency) {
            productPriceCurrency.textContent = window.currencySymbol(panelState.currentShop?.currency || 'EUR');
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
            const shopDefVat = Number(panelState.currentShop?.default_vat_rate);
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
        if (productSubmitting || !panelState.currentShop || !panelState.currentClient) return;
        const currentShopCurr = String(panelState.currentShop.currency || 'EUR').trim().toUpperCase();
        if (productFormOpenedCurrency && productFormOpenedCurrency !== currentShopCurr) {
            productFormOpenedCurrency = currentShopCurr;
            const tCurr = bizT();
            const msg = (tCurr.currency_product_form_changed || (bizLang() === 'ru'
                ? 'Валюта бизнеса изменилась на {to}. Проверьте цену перед сохранением.'
                : 'Business currency changed to {to}. Review the price before saving.'))
                .replace('{to}', currentShopCurr);
            setProductFormError('price', msg);
            window.showToast(msg, 'warning');
            productPriceInput?.focus();
            return;
        }
        const t = bizT();
        const lang = bizLang();
        const name = String(productNameInput?.value || '').trim();
        const rawPrice = parseFloat(productPriceInput?.value);
        let vatRate = parseFloat(productVatInput?.value);
        if (isNaN(vatRate) || vatRate < 0) vatRate = 0;
        if (vatRate > 100) vatRate = 100;
        const prodWarUnit = productWarrantyUnitInput?.value === 'days' ? 'days' : 'months';
        const rawWarStr = String(productWarrantyInput?.value ?? '').trim();
        const maxWar = prodWarUnit === 'days' ? 3650 : 1200;
        const warIntValid = rawWarStr === '' || (/^\d+$/.test(rawWarStr) && Number(rawWarStr) <= maxWar);
        const rawWarVal = rawWarStr === '' ? 0 : Number(rawWarStr);
        const warrantyDays = (warIntValid && prodWarUnit === 'days') ? rawWarVal : 0;
        const warrantyMonths = (warIntValid && prodWarUnit === 'months') ? rawWarVal : 0;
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
        if (!warIntValid) {
            const warErrMsg = prodWarUnit === 'days'
                ? (t.error_item_warranty_days || (lang !== 'ru' ? 'Warranty must be a whole number from 0 to 3650 days' : 'Гарантия должна быть целым числом от 0 до 3650 дн.'))
                : (t.error_item_warranty || (lang !== 'ru' ? 'Warranty must be a whole number from 0 to 1200 months' : 'Гарантия должна быть целым числом от 0 до 1200 мес.'));
            window.showToast(warErrMsg, 'warning');
            productWarrantyInput?.focus();
            valid = false;
        }
        if (!valid) return;

        const saveBtn = document.getElementById('save-product-btn');
        productSubmitting = true;
        if (saveBtn) saveBtn.disabled = true;

        try {
            const expectedCurrency = productFormOpenedCurrency || currentShopCurr;
            const payload = {
                name,
                item_kind: productKindInput?.value === 'service' ? 'service' : 'product',
                sku,
                price: Math.round(rawPrice * 100) / 100,
                price_incl_vat: Boolean(document.getElementById('product-price-incl-vat')?.checked),
                vat_rate: Math.round(vatRate * 100) / 100,
                warranty_months: warrantyMonths,
                warranty_days: warrantyDays,
                category,
            };

            const { data, error } = await panelState.currentClient.rpc('save_shop_product', {
                p_shop_id: panelState.currentShop.id,
                p_product_id: editingProductId || null,
                p_expected_currency: expectedCurrency,
                p_payload: payload,
            });
            if (error) throw error;

            if (editingProductId) {
                panelState.currentShopProducts = panelState.currentShopProducts
                    .map(p => (p.id === editingProductId ? data : p))
                    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
                window.showToast(t.product_updated_toast || (lang !== 'ru' ? 'Product updated' : 'Товар обновлён'), 'success');
            } else {
                panelState.currentShopProducts = [...panelState.currentShopProducts, data]
                    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
                window.showToast(t.product_saved_toast || (lang !== 'ru' ? 'Product added to catalog' : 'Товар сохранён в ассортимент'), 'success');
            }
            renderCatalogWidget();
            renderCatalogList();
            closeProductFormModal();
        } catch (err) {
            const errMsg = String(err?.message || '');
            if (errMsg.includes('CURRENCY_MISMATCH')) {
                const shopIdAtSave = panelState.currentShop?.id;
                const refreshed = await refreshShopCurrencyFromServer(panelState.currentClient, shopIdAtSave);
                if (panelState.currentShop?.id === shopIdAtSave) {
                    const freshCurr = refreshed.currency || String(panelState.currentShop.currency || 'EUR').trim().toUpperCase();
                    if (refreshed.currency) {
                        panelState.currentShop.currency = refreshed.currency;
                        if (refreshed.country) panelState.currentShop.country = refreshed.country;
                        window.dispatchEvent(new CustomEvent('business-shop-updated'));
                    }
                    productFormOpenedCurrency = freshCurr;
                    const msg = (t.currency_product_form_changed || (lang === 'ru'
                        ? 'Валюта бизнеса изменилась на {to}. Проверьте цену перед сохранением.'
                        : 'Business currency changed to {to}. Review the price before saving.'))
                        .replace('{to}', freshCurr);
                    setProductFormError('price', msg);
                    window.showToast(msg, 'warning');
                    productPriceInput?.focus();
                    productPriceInput?.select?.();
                }
                return;
            }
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

    catalogListEl?.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        if (e.target.closest('button, a, input')) return;
        const card = e.target.closest('.catalog-item-card[data-product-id]');
        if (!card) return;
        e.preventDefault();
        resetCatalogDeleteConfirm();
        const prod = panelState.currentShopProducts.find(p => p.id === card.dataset.productId);
        if (prod) openProductFormModal(prod);
    });

    catalogListEl?.addEventListener('click', async (e) => {
        const delBtn = e.target.closest('[data-catalog-delete]');
        if (!delBtn) {
            const card = e.target.closest('.catalog-item-card[data-product-id]');
            if (card) {
                resetCatalogDeleteConfirm();
                const prod = panelState.currentShopProducts.find(p => p.id === card.dataset.productId);
                if (prod) openProductFormModal(prod);
                return;
            }
        }
        if (delBtn && panelState.currentShop && panelState.currentClient) {
            const id = delBtn.dataset.catalogDelete;
            const prod = panelState.currentShopProducts.find(p => p.id === id);
            if (!prod) return;
            const t = bizT();
            const lang = bizLang();

            if (catalogDeleteConfirmId !== id) {
                resetCatalogDeleteConfirm();
                catalogDeleteConfirmId = id;
                delBtn.classList.add('is-confirming');
                delBtn.innerHTML = `<i class="fa-solid fa-trash"></i><span>${escapeHtml(window.t('ui_delete'))}</span>`;
                catalogDeleteConfirmTimer = setTimeout(resetCatalogDeleteConfirm, 3000);
                return;
            }

            resetCatalogDeleteConfirm();
            delBtn.disabled = true;
            const cardEl = delBtn.closest('.catalog-item-card');
            try {
                const { error } = await panelState.currentClient
                    .from('shop_products')
                    .delete()
                    .eq('id', id)
                    .eq('shop_id', panelState.currentShop.id);
                if (error) throw error;
                panelState.currentShopProducts = panelState.currentShopProducts.filter(p => String(p.id) !== String(id));
                panelState.pickerQuantities.delete(String(id));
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
        if (!panelState.currentShop || !panelState.currentClient || importSelectedIds.size === 0) return;
        const t = bizT();
        const lang = bizLang();
        const chosen = importCandidates.filter(p => importSelectedIds.has(p.id));
        confirmCatalogImportBtn.disabled = true;
        try {
            const rows = chosen.map(p => ({
                shop_id: panelState.currentShop.id,
                name: p.name.slice(0, 160),
                item_kind: p.item_kind === 'service' ? 'service' : 'product',
                sku: '',
                price: p.price,
                price_incl_vat: Boolean(p.price_incl_vat),
                vat_rate: p.vat_rate,
                warranty_months: p.warranty_months,
                warranty_days: p.warranty_days || 0,
                category: p.category.slice(0, 64),
            }));
            const { data, error } = await panelState.currentClient
                .from('shop_products')
                .insert(rows)
                .select();
            if (error) throw error;
            panelState.currentShopProducts = [...panelState.currentShopProducts, ...(data || [])]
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
        if (!panelState.currentShop || !panelState.currentClient) return;
        try {
            const { openCatalogFileImportModal } = await import('./catalog-import.js?v=202701020458');
            openCatalogFileImportModal({
                getShop: () => panelState.currentShop,
                getClient: () => panelState.currentClient,
                getProducts: () => panelState.currentShopProducts,
                getDefaultPriceInclVat: () => isPricesInclVat(),
                getLang: bizLang,
                getT: bizT,
                fmtMoney,
                onImported: ({ insertedRows = [], updatedMap = new Map() }) => {
                    const updated = panelState.currentShopProducts.map((p) => updatedMap.get(p.id) || p);
                    panelState.currentShopProducts = [...updated, ...insertedRows]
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

    function translate() {
        setProductFormKind(productKindInput?.value === 'service' ? 'service' : 'product', { keepCategory: true });
        if (catalogModal && !catalogModal.classList.contains('is-hidden')) {
            renderCatalogList();
        }
    }

    window.addEventListener('business-shop-updated', () => {
        if (!panelState.currentShop) return;
        renderCatalogWidget();
        renderCatalogList();
    });

    return { open: openCatalogModal, translate };
}
