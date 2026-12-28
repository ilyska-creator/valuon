import { escapeHtml, logError } from './security.js?v=202612281525';
import { haptic } from './ui-effects.js?v=202612281525';
import { attachModalA11y } from './modal-a11y.js?v=202612281525';

export function createPanel({
    panelState, client, bizLang, bizT, fmtMoney, isPricesInclVat, getCategoryIconClass,
    buildReceiptVerifyUrl, buildReceiptSharePayload, loadReceiptGenerator,
    downloadReceiptWithState, renderView, views, refreshAfterIssue, loadShopProducts,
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
    const staffBadge = document.getElementById('qpos-staff-badge');

    const searchInput = document.getElementById('qpos-search-input');
    const searchClearBtn = document.getElementById('qpos-search-clear');
    const catChipsEl = document.getElementById('qpos-category-chips');
    const tilesGridEl = document.getElementById('qpos-tiles-grid');
    const toggleCustomBtn = document.getElementById('qpos-toggle-custom-btn');
    const customCollapse = document.getElementById('qpos-custom-collapse');
    const customForm = document.getElementById('qpos-custom-form');
    const customNameInput = document.getElementById('qpos-custom-name');
    const customPriceInput = document.getElementById('qpos-custom-price');
    const customWarrantyInput = document.getElementById('qpos-custom-warranty');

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
    const previewMetaEl = document.getElementById('qpos-preview-meta');
    const previewItemsEl = document.getElementById('qpos-preview-items');
    const previewTotalsEl = document.getElementById('qpos-preview-totals');
    const previewBackBtn = document.getElementById('qpos-preview-back-btn');
    const previewBackLabel = document.getElementById('qpos-preview-back-label');
    const previewConfirmBtn = document.getElementById('qpos-preview-confirm-btn');
    const previewConfirmLabel = document.getElementById('qpos-preview-confirm-label');

    const successModal = document.getElementById('qpos-success-modal');
    const successBackdrop = document.getElementById('qpos-success-backdrop');
    const successCloseBtn = document.getElementById('qpos-success-close-btn');
    const successTotalEl = document.getElementById('qpos-success-total');
    const successNumEl = document.getElementById('qpos-success-num');
    const successLocCodeEl = document.getElementById('qpos-success-loc-code');
    const successQrImg = document.getElementById('qpos-success-qr');
    const successWhatsappBtn = document.getElementById('qpos-success-whatsapp');
    const successCopyBtn = document.getElementById('qpos-success-copy');
    const successPdfBtn = document.getElementById('qpos-success-pdf');
    const nextCustomerBtn = document.getElementById('qpos-next-customer-btn');

    let selectedCategory = 'all';
    let selectedLocationId = null;
    let selectedTerminalId = null;
    let searchQuery = '';
    let cart = [];
    let paymentMethod = 'card';
    let deliveryMode = 'qr';
    let issuing = false;
    let idempotencyKey = null;
    let idempotencyFingerprint = null;
    let lastIssued = null;
    let issuedAnyInSession = false;

    const tr = (key, fallbackRu, fallbackEn) => {
        const t = bizT();
        if (t && t[key]) return t[key];
        return bizLang() === 'ru' ? fallbackRu : fallbackEn;
    };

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
        const locs = Array.isArray(panelState.currentLocations) ? panelState.currentLocations : [];
        if (selectedLocationId && locs.some((l) => String(l.id) === String(selectedLocationId))) {
            return selectedLocationId;
        }
        return panelState.issuingLocationId || panelState.activeLocationId || locs.find((l) => l.is_default)?.id || locs[0]?.id || null;
    }

    function getEffectiveTerminalId(locId) {
        const terms = getVisibleTerminalsForLocation(locId);
        if (terms.length === 0) return null;
        if (selectedTerminalId && terms.some((t) => String(t.id) === String(selectedTerminalId))) {
            return selectedTerminalId;
        }
        return terms[0]?.id || null;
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

    function getVisibleTerminalsForLocation(locId) {
        const terms = Array.isArray(panelState.currentTerminals) ? panelState.currentTerminals : [];
        return terms.filter((t) => {
            if (t.is_active === false) return false;
            if (!locId) return true;
            return !t.location_id || String(t.location_id) === String(locId);
        });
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
        selectedLocationId = effLocId;

        if (locs.length >= 2 && locSwitcherWrap && locSwitcherLabel && locSwitcherMenu) {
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
                activeValue: effLocId || '',
                onSelect: (val) => {
                    selectedLocationId = val;
                    syncTopBar();
                },
            });
        } else {
            locSwitcherWrap?.classList.add('is-hidden');
            locStaticPill?.classList.remove('is-hidden');
            if (locBadge) locBadge.textContent = locs[0]?.name || panelState.currentShop?.shop_name || 'Main';
        }

        const terms = getVisibleTerminalsForLocation(effLocId);
        const effTermId = getEffectiveTerminalId(effLocId);
        selectedTerminalId = effTermId;

        if (terms.length >= 2 && posWrap && posLabel && posMenu) {
            posStaticPill?.classList.add('is-hidden');
            posWrap.classList.remove('is-hidden');
            const items = terms.map((term) => ({
                value: term.id,
                label: term.name || term.serial_number,
                meta: term.name ? term.serial_number : '',
            }));
            renderQposSwitcherMenu({
                labelEl: posLabel,
                menu: posMenu,
                items,
                activeValue: effTermId || '',
                onSelect: (val) => {
                    selectedTerminalId = val;
                    syncTopBar();
                },
            });
        } else if (terms.length === 1 && posStaticPill && posBadge) {
            posWrap?.classList.add('is-hidden');
            posStaticPill.classList.remove('is-hidden');
            const t = terms[0];
            posBadge.textContent = t.name ? `${t.name} (${t.serial_number})` : t.serial_number;
        } else {
            posWrap?.classList.add('is-hidden');
            posStaticPill?.classList.add('is-hidden');
        }

        if (staffBadge) {
            const roleKey = `team_role_${panelState.currentRole || 'owner'}`;
            const roleLabel = bizT()[roleKey] || panelState.currentRole || 'owner';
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

    function calcItemGross(item) {
        const qty = Math.max(1, Number(item.qty) || 1);
        const price = Math.max(0, Number(item.unitPrice) || 0);
        const vat = Math.max(0, Number(item.vatRate) || 0);
        if (item.priceInclVat) {
            return price * qty;
        }
        return price * qty * (1 + vat / 100);
    }

    function calcCartTotal() {
        return cart.reduce((sum, it) => sum + calcItemGross(it), 0);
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

        tilesGridEl.innerHTML = filtered.map((p) => {
            const qtyInCart = getCartQtyForProduct(p.id);
            const iconCls = typeof getCategoryIconClass === 'function' ? getCategoryIconClass(p.category) : 'fa-box';
            const rawPrice = Number(p.unit_price ?? p.price ?? 0);
            const vatRate = Number.isFinite(Number(p.vat_rate)) ? Number(p.vat_rate) : getDefaultVatRate();
            const inclVat = typeof p.price_incl_vat === 'boolean' ? p.price_incl_vat : Boolean(isPricesInclVat());
            const displayPrice = inclVat ? rawPrice : rawPrice * (1 + vatRate / 100);
            const warrantyTxt = formatWarrantyShort(p.warranty_months, p.warranty_days);
            return `
                <button type="button" class="qpos-tile${qtyInCart > 0 ? ' is-in-cart' : ''}" data-product-id="${escapeHtml(p.id)}">
                    ${qtyInCart > 0 ? `<span class="qpos-tile-badge">${qtyInCart}</span>` : ''}
                    <div class="qpos-tile-icon"><i class="fa-solid ${escapeHtml(iconCls)}" aria-hidden="true"></i></div>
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

    function addProductToCart(prod) {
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
        renderTiles();
        renderCart(animHint);
    }

    function addCustomItemToCart(name, price, warrantyMonths) {
        if (lastIssued) resetForNextCustomer();
        const inclVat = Boolean(isPricesInclVat());
        const newKey = `c_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        cart.push({
            key: newKey,
            productId: null,
            itemName: name,
            itemKind: 'product',
            unitPrice: price,
            enteredPrice: price,
            priceInclVat: inclVat,
            vatRate: getDefaultVatRate(),
            warrantyMonths: Math.max(0, warrantyMonths),
            warrantyDays: 0,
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
                                        <button type="button" class="qpos-step-btn" data-act="inc" aria-label="+">+</button>
                                    </div>
                                    <button type="button" class="qpos-remove-btn" data-act="rem" aria-label="Remove">
                                        <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                                    </button>
                                </div>
                            </div>
                            <div class="qpos-imei-wrap">
                                <i class="fa-solid fa-barcode" aria-hidden="true"></i>
                                <input type="text" class="qpos-imei-input" data-act="serial" value="${escapeHtml(it.serialNumber || '')}" placeholder="${escapeHtml(imeiPh)}" maxlength="120" autocomplete="off" spellcheck="false">
                            </div>
                        </div>`;
                    }).join('');

                    cartItemsEl.querySelectorAll('.qpos-cart-item').forEach((row) => {
                        const key = row.dataset.key;
                        const item = cart.find((x) => x.key === key);
                        if (!item) return;

                        row.querySelector('[data-act="dec"]')?.addEventListener('click', () => {
                            haptic('light');
                            if (item.qty > 1) {
                                item.qty -= 1;
                                renderTiles();
                                renderCart({ pulsedKey: key });
                            } else {
                                cart = cart.filter((x) => x.key !== key);
                                renderTiles();
                                renderCart();
                            }
                        });
                        row.querySelector('[data-act="inc"]')?.addEventListener('click', () => {
                            haptic('light');
                            item.qty += 1;
                            renderTiles();
                            renderCart({ pulsedKey: key });
                        });
                        row.querySelector('[data-act="rem"]')?.addEventListener('click', () => {
                            haptic('light');
                            cart = cart.filter((x) => x.key !== key);
                            renderTiles();
                            renderCart();
                        });
                        row.querySelector('[data-act="serial"]')?.addEventListener('input', (e) => {
                            item.serialNumber = String(e.target.value || '');
                        });
                    });
                }
            });
        }

        if (totalsCollapse && totalAmountEl) {
            const hasItems = cart.length > 0;
            totalsCollapse.classList.toggle('is-collapsed', !hasItems);
            totalsCollapse.inert = !hasItems;
            totalAmountEl.textContent = fmtMoney(totalGross);
        }

        if (issueBtn && issueBtnLabel) {
            const baseLabel = tr('qpos_issue_btn', 'Выписать чек', 'Issue Receipt');
            issueBtnLabel.textContent = cart.length > 0
                ? `${baseLabel} · ${fmtMoney(totalGross)}`
                : baseLabel;
            issueBtn.disabled = issuing || cart.length === 0;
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

    function closeSuccessModal({ reset = true } = {}) {
        if (!successModal || successModal.classList.contains('is-hidden') || successModal.classList.contains('closing')) {
            if (reset) resetForNextCustomer();
            return;
        }
        successModal.classList.add('closing');
        setTimeout(() => {
            successModal.classList.add('is-hidden');
            successModal.classList.remove('closing');
            successModal.setAttribute('aria-hidden', 'true');
            document.documentElement.classList.remove('modal-open');
            if (reset) resetForNextCustomer();
        }, 200);
    }

    function resetForNextCustomer() {
        cart = [];
        lastIssued = null;
        idempotencyKey = null;
        idempotencyFingerprint = null;
        if (emailInput) emailInput.value = '';
        syncEmailClear();
        deliveryMode = 'qr';
        syncDeliveryUI();
        setMobileSheetOpen(false);
        renderTiles();
        renderCart();
    }

    async function showSuccessScreen(receipt) {
        lastIssued = receipt;
        issuedAnyInSession = true;
        setMobileSheetOpen(false);

        if (successTotalEl) {
            const grossTotal = Array.isArray(receipt.receipt_items)
                ? receipt.receipt_items.reduce((s, it) => s + (Number(it.gross_total) || 0), 0)
                : calcCartTotal();
            successTotalEl.textContent = fmtMoney(grossTotal);
        }

        if (successNumEl) {
            successNumEl.textContent = receipt.receipt_number ? `#RCP-${receipt.receipt_number}` : '#RCP';
        }
        if (successLocCodeEl) {
            if (receipt.location_receipt_code) {
                successLocCodeEl.textContent = receipt.location_receipt_code;
                successLocCodeEl.classList.remove('is-hidden');
            } else {
                successLocCodeEl.textContent = '';
                successLocCodeEl.classList.add('is-hidden');
            }
        }

        if (successModal) {
            successModal.classList.remove('closing', 'is-hidden');
            successModal.setAttribute('aria-hidden', 'false');
            document.documentElement.classList.add('modal-open');
        }

        const verifyUrl = buildReceiptVerifyUrl(receipt, { includeClaim: true });
        if (successQrImg) {
            successQrImg.removeAttribute('src');
            try {
                const rg = await loadReceiptGenerator();
                if (typeof window.qrcode === 'undefined' && typeof rg.ensureQrLibLoaded === 'function') {
                    await rg.ensureQrLibLoaded();
                }
                const qrData = rg.buildQrPayload?.({
                    ...receipt,
                    tax_id: panelState.currentShop?.tax_id,
                    shop_id: receipt.shop_id || panelState.currentShop?.id,
                })?.data || verifyUrl;
                if (qrData) {
                    const dataUrl = rg.generateQRDataURL(qrData, 240);
                    if (dataUrl) successQrImg.src = dataUrl;
                }
            } catch (e) {
                logError('qpos:qr', e);
            }
        }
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
        if (issuing || cart.length === 0 || !panelState.currentShop || !previewModal) return;

        let email = null;
        if (deliveryMode === 'email') {
            email = String(emailInput?.value || '').trim().toLowerCase();
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
                window.showToast(window.t('ui_enter_a_valid_customer_email'), 'warning');
                emailInput?.focus();
                return;
            }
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
            const locPart = selectedLoc?.name && selectedLoc.name !== panelState.currentShop.shop_name
                ? ` · ${selectedLoc.name}`
                : '';
            previewShopEl.textContent = `${panelState.currentShop.shop_name || ''}${locPart}`;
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

        let netSum = 0;
        let vatSum = 0;
        let grossSum = 0;

        if (previewItemsEl) {
            previewItemsEl.innerHTML = cart.map((it) => {
                const gross = Math.round(calcItemGross(it) * 100) / 100;
                const vat = Math.max(0, Number(it.vatRate) || 0);
                const net = vat > 0 ? Math.round((gross / (1 + vat / 100)) * 100) / 100 : gross;
                const vatAmt = Math.round((gross - net) * 100) / 100;
                netSum += net;
                vatSum += vatAmt;
                grossSum += gross;
                const unitGross = it.qty > 0 ? gross / it.qty : gross;
                const qtyText = it.qty > 1 ? `${it.qty} × ${fmtMoney(unitGross)}` : '';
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
                        <div class="qpos-preview-row-price">${escapeHtml(fmtMoney(gross))}</div>
                    </div>`;
            }).join('');
        }

        if (previewTotalsEl) {
            const hasVat = vatSum > 0.004;
            const totalLabel = tr('total_label', 'Итого:', 'Total:').replace(/:$/, '');
            const subtotalLabel = tr('qpos_subtotal', 'Без НДС', 'Subtotal');
            const vatLabel = tr('qpos_vat', 'НДС', 'VAT');
            previewTotalsEl.innerHTML = `
                ${hasVat ? `
                    <div class="qpos-preview-total-line is-sub">
                        <span>${escapeHtml(subtotalLabel)}</span>
                        <span>${escapeHtml(fmtMoney(netSum))}</span>
                    </div>
                    <div class="qpos-preview-total-line is-sub">
                        <span>${escapeHtml(vatLabel)}</span>
                        <span>${escapeHtml(fmtMoney(vatSum))}</span>
                    </div>
                ` : ''}
                <div class="qpos-preview-total-line is-grand">
                    <span>${escapeHtml(totalLabel)}</span>
                    <span>${escapeHtml(fmtMoney(grossSum))}</span>
                </div>`;
        }

        if (previewBackLabel) previewBackLabel.textContent = tr('qpos_preview_back', 'Изменить', 'Edit');
        if (previewConfirmLabel) {
            const confirmTxt = tr('qpos_preview_confirm', 'Подтвердить и выписать', 'Confirm & Issue');
            previewConfirmLabel.textContent = `${confirmTxt} · ${fmtMoney(grossSum)}`;
        }
        if (previewConfirmBtn) {
            previewConfirmBtn.disabled = false;
            previewConfirmBtn.classList.remove('is-loading');
        }

        previewModal.classList.remove('closing', 'is-hidden');
        previewModal.setAttribute('aria-hidden', 'false');
        document.documentElement.classList.add('modal-open');
    }

    async function handleIssue() {
        if (issuing || cart.length === 0 || !panelState.currentShop) return;

        let email = null;
        if (deliveryMode === 'email') {
            email = String(emailInput?.value || '').trim().toLowerCase();
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
                window.showToast(window.t('ui_enter_a_valid_customer_email'), 'warning');
                emailInput?.focus();
                return;
            }
        }

        const locId = getEffectiveLocationId();
        const selectedLoc = (panelState.currentLocations || []).find((l) => String(l.id) === String(locId)) || null;
        const selectedPosId = getEffectiveTerminalId(locId);
        const posTerm = selectedPosId
            ? (panelState.currentTerminals || []).find((x) => String(x.id) === String(selectedPosId) && x.is_active !== false) || null
            : null;
        const purchaseIso = new Date().toISOString();

        const invokeBody = {
            shop_id: panelState.currentShop.id,
            ...(locId ? { location_id: locId } : {}),
            lang: bizLang(),
            purchase_date: purchaseIso,
            payment_method: paymentMethod,
            pos_terminal_id: posTerm ? posTerm.id : null,
            items: cart.map((it) => ({
                item_name: it.itemName,
                item_kind: it.itemKind || 'product',
                ...(it.serialNumber && it.serialNumber.trim() ? { serial_number: it.serialNumber.trim() } : {}),
                qty: it.qty,
                unit_price: it.unitPrice,
                ...(it.priceInclVat ? { price_incl_vat: true, entered_price: it.enteredPrice } : {}),
                vat_rate: it.vatRate,
                warranty_months: it.warrantyMonths,
                warranty_days: it.warrantyDays,
                discount: 0,
                category: it.category || 'other',
            })),
            ...(email ? { customer_email: email } : { walk_in: true }),
        };

        const fp = JSON.stringify({ ...invokeBody, purchase_date: undefined, lang: undefined });
        if (!idempotencyKey || idempotencyFingerprint !== fp) {
            idempotencyKey = genIdempotencyKey();
            idempotencyFingerprint = fp;
        }
        invokeBody.idempotency_key = idempotencyKey;

        issuing = true;
        if (issueBtn) {
            issueBtn.disabled = true;
            issueBtn.classList.add('is-loading');
        }
        if (previewConfirmBtn) {
            previewConfirmBtn.disabled = true;
            previewConfirmBtn.classList.add('is-loading');
        }

        try {
            const { data, error } = await client.functions.invoke('issue-receipt', { body: invokeBody });
            if (error || !data?.id) {
                const code = String(data?.error || error?.message || '');
                const errMsg = code.includes('location_archived')
                    ? tr('qpos_err_loc_archived', 'Выбранная точка архивирована', 'Selected location is archived')
                    : code.includes('location_access_revoked')
                        ? tr('qpos_err_access_revoked', 'Доступ к этой точке отозван', 'Access to this location has been revoked')
                        : (data?.error || error?.message || tr('qpos_issue_failed', 'Не удалось выписать чек', 'Failed to issue receipt'));
                window.showToast(errMsg, 'error');
                return;
            }
            haptic('success');
            const builtItems = cart.map((it, idx) => {
                const gross = Math.round(calcItemGross(it) * 100) / 100;
                const vat = Math.max(0, Number(it.vatRate) || 0);
                const net = vat > 0 ? Math.round((gross / (1 + vat / 100)) * 100) / 100 : gross;
                const vatAmt = Math.round((gross - net) * 100) / 100;
                const unitNet = it.priceInclVat && vat > 0
                    ? Math.round((it.unitPrice / (1 + vat / 100)) * 10000) / 10000
                    : it.unitPrice;
                return {
                    item_name: it.itemName,
                    item_kind: it.itemKind || 'product',
                    serial_number: it.serialNumber?.trim() || null,
                    qty: it.qty,
                    unit_price: unitNet,
                    vat_rate: vat,
                    warranty_months: it.warrantyDays > 0 ? 0 : it.warrantyMonths,
                    warranty_days: it.warrantyDays,
                    discount_rate: 0,
                    category: it.category || 'other',
                    net_total: net,
                    vat_amount: vatAmt,
                    gross_total: gross,
                    sort_order: idx,
                };
            });
            const fullReceipt = {
                ...data,
                shop_id: panelState.currentShop.id,
                shop_name: panelState.currentShop.shop_name,
                currency: panelState.currentShop.currency || 'EUR',
                purchase_date: purchaseIso,
                payment_method: paymentMethod,
                address: selectedLoc?.address || panelState.currentShop.address || null,
                location_phone: selectedLoc?.contact_phone || panelState.currentShop.contact_phone || null,
                location_email: selectedLoc?.contact_email || panelState.currentShop.contact_email || null,
                receipt_items: builtItems,
            };
            closePreviewModal({ instant: true });
            await showSuccessScreen(fullReceipt);
            if (typeof refreshAfterIssue === 'function') {
                void refreshAfterIssue();
            }
        } catch (err) {
            logError('qpos:issue', err);
            window.showToast(tr('qpos_issue_failed', 'Не удалось выписать чек', 'Failed to issue receipt'), 'error');
        } finally {
            issuing = false;
            if (issueBtn) {
                issueBtn.classList.remove('is-loading');
                issueBtn.disabled = cart.length === 0;
            }
            if (previewConfirmBtn) {
                previewConfirmBtn.classList.remove('is-loading');
                previewConfirmBtn.disabled = false;
            }
        }
    }

    // Wire events
    exitBtn?.addEventListener('click', () => close());

    searchInput?.addEventListener('input', () => {
        searchQuery = searchInput.value || '';
        if (searchClearBtn) searchClearBtn.style.display = searchQuery ? '' : 'none';
        renderTiles();
    });

    searchClearBtn?.addEventListener('click', () => {
        if (searchInput) searchInput.value = '';
        searchQuery = '';
        searchClearBtn.style.display = 'none';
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

    customForm?.addEventListener('submit', (e) => {
        e.preventDefault();
        const name = String(customNameInput?.value || '').trim();
        const price = Number(String(customPriceInput?.value || '').replace(',', '.'));
        const warranty = parseInt(customWarrantyInput?.value || '0', 10) || 0;
        if (!name || !Number.isFinite(price) || price < 0) {
            window.showToast(tr('qpos_custom_invalid', 'Укажите название и цену', 'Enter item name and price'), 'warning');
            return;
        }
        haptic('light');
        addCustomItemToCart(name, price, warranty);
        if (customNameInput) customNameInput.value = '';
        if (customPriceInput) customPriceInput.value = '';
        if (customWarrantyInput) customWarrantyInput.value = '12';
        setCustomFormOpen(false);
    });

    clearCartBtn?.addEventListener('click', () => {
        haptic('light');
        cart = [];
        renderTiles();
        renderCart();
    });

    payBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
            haptic('light');
            paymentMethod = btn.dataset.pay || 'card';
            syncPaymentUI();
        });
    });

    deliveryBtns.forEach((btn) => {
        btn.addEventListener('click', () => {
            haptic('light');
            deliveryMode = btn.dataset.delivery || 'qr';
            syncDeliveryUI();
            if (deliveryMode === 'email') emailInput?.focus();
        });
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

    successWhatsappBtn?.addEventListener('click', () => {
        if (!lastIssued) return;
        const payload = buildReceiptSharePayload(lastIssued);
        const text = `${payload.text || ''}\n${payload.url || ''}`.trim();
        window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
    });

    successCopyBtn?.addEventListener('click', async () => {
        if (!lastIssued) return;
        const url = buildReceiptVerifyUrl(lastIssued, { includeClaim: true });
        if (!url) return;
        try {
            await navigator.clipboard.writeText(url);
            window.showToast(tr('team_invite_copied', 'Ссылка скопирована', 'Link copied'), 'success');
        } catch (_) {
            window.showToast(url, 'info');
        }
    });

    successPdfBtn?.addEventListener('click', () => {
        if (!lastIssued || !panelState.currentShop) return;
        void downloadReceiptWithState(successPdfBtn, lastIssued, panelState.currentShop);
    });

    nextCustomerBtn?.addEventListener('click', () => {
        haptic('light');
        closeSuccessModal({ reset: true });
    });

    successCloseBtn?.addEventListener('click', () => {
        closeSuccessModal({ reset: true });
    });

    successBackdrop?.addEventListener('click', () => {
        closeSuccessModal({ reset: true });
    });

    if (successModal) {
        attachModalA11y(successModal, { mode: 'hidden', onClose: () => closeSuccessModal({ reset: true }) });
    }

    mobileCartBar?.addEventListener('click', () => {
        haptic('light');
        setMobileSheetOpen(true);
    });

    closeSheetBtn?.addEventListener('click', () => setMobileSheetOpen(false));
    checkoutBackdrop?.addEventListener('click', () => setMobileSheetOpen(false));

    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || issuing) return;
        if (previewModal && !previewModal.classList.contains('is-hidden')) return;
        if (successModal && !successModal.classList.contains('is-hidden')) return;
        if (checkoutPane?.classList.contains('is-sheet-open')) {
            setMobileSheetOpen(false);
            return;
        }
        if (!viewEl?.classList.contains('is-active')) return;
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

    async function open() {
        if (!viewEl || !panelState.currentShop) return;
        issuedAnyInSession = false;
        syncTopBar();
        syncPaymentUI();
        syncDeliveryUI();
        renderCategoryChips();
        renderTiles();
        renderCart();
        renderView(viewEl);
        document.documentElement.classList.add('qpos-active');
        window.scrollTo({ top: 0, behavior: 'instant' });
        if (!panelState.catalogLoadedOnce && typeof loadShopProducts === 'function') {
            await loadShopProducts(panelState.currentShop.id);
            renderCategoryChips();
            renderTiles();
        }
    }

    function close() {
        setMobileSheetOpen(false);
        document.documentElement.classList.remove('qpos-active');
        renderView(views.dashboard);
        if (issuedAnyInSession && typeof refreshAfterIssue === 'function') {
            issuedAnyInSession = false;
            void refreshAfterIssue();
        }
    }

    return { open, close, syncTopBar };
}
