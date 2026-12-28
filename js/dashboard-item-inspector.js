import { escapeHtml, logError, copyTextToClipboard } from './security.js?v=202612281338';
import { calculateDaysLeft, isNoWarranty, getWarrantyTotalDays } from './warranty-utils.js?v=202612281338';
import { morphCopyButton } from './ui-effects.js?v=202612281338';

export function createPanel({
    currentClient, state, shopPublicInfoCache, formatProgressLabel, formatCardDate, getStatusInfo,
    getPassSheetEls, updateItemPassInspectorPosition, openEditModal,
    openDeleteModal, openVerifiedQrPassFromBtn, downloadVerifiedReceiptPDF, openLinkedPersonalReceipt,
}) {
    function renderItemPassInspectorContent(kind, item) {
        const els = getPassSheetEls();
        if (!els.drawer || !item) return;

        const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
        const isRu = lang === 'ru';
        const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
        const isVerified = kind === 'verified';

        const name = isVerified ? (item.item_name || item.name || (window.t('ui_product'))) : (item.name || '');
        const subtitle = isVerified
            ? (item.shop_name || '—')
            : ([item.brand, item.store_name].filter(Boolean).join(', ') || (t.brand_not_specified || ''));
        const iconClass = isVerified
            ? ((item.category && Object.prototype.hasOwnProperty.call(window.DEVICE_ICONS, item.category))
                ? window.DEVICE_ICONS[item.category]
                : (item.item_kind === 'service' ? 'fa-screwdriver-wrench' : window.DEVICE_ICONS.other))
            : ((item.type && Object.prototype.hasOwnProperty.call(window.DEVICE_ICONS, item.type))
                ? window.DEVICE_ICONS[item.type]
                : window.DEVICE_ICONS.other);

        if (els.icon) els.icon.innerHTML = `<i class="fa-solid ${iconClass}" aria-hidden="true"></i>`;
        const rcpRaw = isVerified && item.receipt_number ? `#RCP-${String(item.receipt_number).replace(/^#/, '').replace(/^RCP-/i, '')}` : '';
        if (els.title) els.title.textContent = rcpRaw || (isVerified ? (window.t('ui_verified_item')) : (window.t('ui_my_item')));
        if (els.sub) els.sub.textContent = isVerified ? (window.t('pass_label_ed25519_verified')) : (subtitle || (window.t('ui_personal_vault')));

        const priceVal = parseFloat(isVerified ? item.gross_total : item.price);
        const currency = item.currency || state.currency || 'EUR';
        const priceStr = Number.isFinite(priceVal) && priceVal > 0
            ? window.formatCurrency(priceVal, currency, lang)
            : '';

        // Warranty track
        const noWarranty = isNoWarranty(item);
        const daysLeft = noWarranty ? null : calculateDaysLeft(item.warranty_end_date);
        const status = noWarranty ? null : getStatusInfo(daysLeft);
        const totalDays = getWarrantyTotalDays(item);
        const progress = noWarranty ? 0 : (totalDays > 0 ? Math.max(0, Math.min(100, (daysLeft / totalDays) * 100)) : 0);
        const statusClass = noWarranty ? 'none' : status.class;
        const startDateStr = item.purchase_date ? formatCardDate(item.purchase_date, lang) : '—';
        const endDateStr = item.warranty_end_date ? formatCardDate(item.warranty_end_date, lang) : '—';

        const heroTone = noWarranty || statusClass === 'expired' ? 'is-neutral'
            : (statusClass === 'urgent' ? 'is-danger'
                : (statusClass === 'warning' ? 'is-warning' : 'is-verified'));
        const pillClass = noWarranty || statusClass === 'expired' ? 'is-neutral'
            : (statusClass === 'urgent' ? 'is-danger'
                : (statusClass === 'warning' ? 'is-warn' : 'is-ok'));
        const progressTextKey = !noWarranty
            ? (daysLeft > 0 ? 'days_left' : (daysLeft === 0 ? 'warranty_expires_today' : 'warranty_expired_text'))
            : null;
        const progressLabel = noWarranty
            ? (t.no_warranty_badge || (isRu ? 'Без гарантии' : 'No warranty'))
            : formatProgressLabel(t, lang, progressTextKey, daysLeft);

        const warrantyHtml = noWarranty ? '' : `
            <div class="pass-warranty-box">
                <div class="pass-warranty-head">
                    <span>${escapeHtml(t.stat_warranty || (isRu ? 'Гарантия' : 'Warranty'))}</span>
                    <span class="pass-warranty-status is-${statusClass}">${escapeHtml(progressLabel)}</span>
                </div>
                <div class="pass-warranty-rail">
                    <div class="pass-warranty-fill is-${statusClass}" style="width:${progress.toFixed(1)}%;"></div>
                    <div class="pass-warranty-pin is-${statusClass}" style="left:${progress.toFixed(1)}%;"></div>
                </div>
                <div class="pass-warranty-dates">
                    <span>${escapeHtml(startDateStr)}</span>
                    <span>${escapeHtml(endDateStr)}</span>
                </div>
            </div>`;

        const serial = item.serial_number && String(item.serial_number).trim();
        const serialHtml = serial ? `
            <div class="sig-ios-card">
                <div class="sig-ios-row is-wrap-row">
                    <div class="sig-ios-l">
                        <span class="sig-ios-sub">${escapeHtml(t.stat_serial || 'IMEI / Serial No.')}</span>
                        <span class="sig-ios-title is-mono">${escapeHtml(serial)}</span>
                    </div>
                    <button type="button" class="sig-copy-num-btn" id="pass-copy-serial-btn" title="${escapeHtml(window.t('btn_copy_id'))}">
                        <i class="fa-regular fa-copy" aria-hidden="true"></i>
                        <span>${escapeHtml(window.t('btn_copy_id'))}</span>
                    </button>
                </div>
            </div>` : '';

        // Meta iOS hairline rows
        const metaFields = [];
        if (isVerified) {
            if (item.shop_name) metaFields.push({ label: t.stat_store || (isRu ? 'Магазин' : 'Store'), value: item.shop_name });
            const qty = Math.max(1, parseInt(item.qty, 10) || 1);
            if (qty > 1) metaFields.push({ label: t.stat_qty || (isRu ? 'Кол-во' : 'Qty'), value: `×${qty}` });
            metaFields.push({
                label: window.t('ui_type'),
                value: item.item_kind === 'service' ? (window.t('pass_label_service')) : (window.t('ui_product')),
            });
            if (item.purchase_date) metaFields.push({ label: t.stat_date || (isRu ? 'Дата покупки' : 'Purchase Date'), value: startDateStr });
        } else {
            if (item.brand) metaFields.push({ label: window.t('label_brand'), value: item.brand });
            if (item.store_name) metaFields.push({ label: t.stat_store || (isRu ? 'Магазин' : 'Store'), value: item.store_name });
            if (item.location) metaFields.push({ label: t.stat_location || (isRu ? 'Место' : 'Location'), value: item.location });
            if (item.purchase_date) metaFields.push({ label: t.stat_date || (isRu ? 'Дата покупки' : 'Purchase Date'), value: startDateStr });
        }

        const rcpRowHtml = rcpRaw ? `
            <div class="sig-ios-row">
                <span class="sig-ios-sub">${window.t('ui_receipt')}</span>
                <button type="button" class="sig-copy-num-btn" id="pass-copy-rcp-btn">
                    <span>${escapeHtml(rcpRaw)}</span>
                    <i class="fa-regular fa-copy" aria-hidden="true"></i>
                </button>
            </div>` : '';

        const metaHtml = (metaFields.length || rcpRaw) ? `
            <div class="sig-ios-card">
                ${metaFields.map((f) => `
                    <div class="sig-ios-row">
                        <span class="sig-ios-sub">${escapeHtml(f.label)}</span>
                        <span class="sig-ios-r is-muted">${escapeHtml(f.value)}</span>
                    </div>`).join('')}
                ${rcpRowHtml}
            </div>` : '';

        const notesText = !isVerified && item.notes && String(item.notes).trim();
        const notesHtml = notesText ? `<div class="pass-notes-box">${escapeHtml(notesText)}</div>` : '';
        const cachedShopInfo = isVerified && item.shop_id ? shopPublicInfoCache.get(String(item.shop_id)) : null;
        const buildTermsHtml = (info) => {
            const sigVer = Number(item.receipt_sig_version ?? 1);
            const rawTerms = sigVer >= 3
                ? item.receipt_warranty_terms
                : (item.receipt_warranty_terms ?? info?.warranty_terms);
            const terms = typeof rawTerms === 'string' ? rawTerms.trim() : '';
            if (!terms) return '';
            const contacts = info ? [info.contact_phone, info.contact_email].filter(Boolean).join(', ') : '';
            return `
                <div class="pass-terms-box">
                    <div class="pass-terms-title">
                        <i class="fa-solid fa-file-shield" aria-hidden="true"></i>
                        <span>${escapeHtml(window.t('pass_label_store_warranty_terms'))}</span>
                    </div>
                    <div class="pass-terms-text">${escapeHtml(terms)}</div>
                    ${contacts ? `<div class="pass-terms-contact">${escapeHtml(contacts)}</div>` : ''}
                </div>`;
        };
        const warrantyTermsSlotHtml = isVerified && item.shop_id
            ? `<div id="pass-warranty-terms-slot">${buildTermsHtml(cachedShopInfo)}</div>`
            : '';

        const canCal = !noWarranty && item.warranty_end_date;
        let quickActionsHtml = '';
        if (isVerified) {
            const qrBtn = item.receipt_id ? `
                <button type="button" class="sig-act-btn is-primary" id="pass-qr-btn">
                    <span class="sig-act-circle"><i class="fa-solid fa-qrcode" aria-hidden="true"></i></span>
                    <span class="sig-act-label">${escapeHtml(window.t('pass_label_qr_pass'))}</span>
                </button>` : '';
            const pdfBtn = item.receipt_id ? `
                <button type="button" class="sig-act-btn" id="pass-pdf-btn">
                    <span class="sig-act-circle"><i class="fa-solid fa-file-arrow-down" aria-hidden="true"></i></span>
                    <span class="sig-act-label">PDF</span>
                </button>` : '';
            const calBtn = canCal ? `
                <button type="button" class="sig-act-btn" id="pass-cal-btn">
                    <span class="sig-act-circle"><i class="fa-regular fa-calendar-plus" aria-hidden="true"></i></span>
                    <span class="sig-act-label">${escapeHtml(window.t('ui_calendar'))}</span>
                </button>` : '';
            quickActionsHtml = (qrBtn || pdfBtn || calBtn) ? `<div class="sig-quick-actions">${qrBtn}${pdfBtn}${calBtn}</div>` : '';
        } else {
            const hasLinkedReceipt = state.links.has(String(item.id));
            const editBtn = `
                <button type="button" class="sig-act-btn is-primary" id="pass-edit-btn">
                    <span class="sig-act-circle"><i class="fa-solid fa-pen" aria-hidden="true"></i></span>
                    <span class="sig-act-label">${escapeHtml(t.btn_edit || (isRu ? 'Изменить' : 'Edit'))}</span>
                </button>`;
            const linkedBtn = hasLinkedReceipt ? `
                <button type="button" class="sig-act-btn" id="pass-linked-receipt-btn">
                    <span class="sig-act-circle"><i class="fa-solid fa-receipt" aria-hidden="true"></i></span>
                    <span class="sig-act-label">${escapeHtml(window.t('ui_receipt_label'))}</span>
                </button>` : '';
            const calBtn = canCal ? `
                <button type="button" class="sig-act-btn" id="pass-cal-btn">
                    <span class="sig-act-circle"><i class="fa-regular fa-calendar-plus" aria-hidden="true"></i></span>
                    <span class="sig-act-label">${escapeHtml(window.t('ui_calendar'))}</span>
                </button>` : '';
            const delBtn = `
                <button type="button" class="sig-act-btn is-danger" id="pass-delete-btn">
                    <span class="sig-act-circle"><i class="fa-solid fa-trash" aria-hidden="true"></i></span>
                    <span class="sig-act-label">${escapeHtml(t.btn_delete || (isRu ? 'Удалить' : 'Delete'))}</span>
                </button>`;
            const partialLinksWarn = (!hasLinkedReceipt && state.receiptLinksPartialError) ? `
                <div class="snapshot-notice" role="status" style="margin:8px 0 0;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                    <span>${escapeHtml(t.receipt_links_partial_error || (isRu ? 'Не удалось проверить все связи с чеками. Повторите загрузку.' : 'Could not verify all receipt links. Retry to refresh.'))}</span>
                    <button type="button" class="btn btn-outline btn-sm" id="pass-retry-links-btn">${escapeHtml(window.t('ui_retry') || (isRu ? 'Повторить' : 'Try again'))}</button>
                </div>` : '';
            quickActionsHtml = `<div class="sig-quick-actions">${editBtn}${linkedBtn}${calBtn}${delBtn}</div>${partialLinksWarn}`;
        }

        if (els.body) {
            els.body.innerHTML = `
                <div class="sig-receipt-hero ${heroTone}">
                    <div class="sig-hero-logo is-item-icon">
                        <i class="fa-solid ${iconClass}" aria-hidden="true"></i>
                        ${isVerified ? `<span class="sig-hero-verified-pin"><svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></span>` : ''}
                    </div>
                    <div class="sig-hero-shop">${escapeHtml(name)}</div>
                    ${priceStr ? `<div class="sig-hero-amount">${escapeHtml(priceStr)}</div>` : ''}
                    <div class="sig-hero-pill ${pillClass}">${escapeHtml(progressLabel)}</div>
                    ${subtitle ? `<div class="sig-hero-date">${escapeHtml(subtitle)}${item.purchase_date ? `, ${escapeHtml(startDateStr)}` : ''}</div>` : ''}
                </div>
                ${quickActionsHtml}
                ${warrantyHtml}
                ${serialHtml}
                ${metaHtml}
                ${notesHtml}
                ${warrantyTermsSlotHtml}
            `;
        }

        if (isVerified && item.shop_id && currentClient && !shopPublicInfoCache.has(String(item.shop_id))) {
            const targetItemId = String(item.id);
            const shopKey = String(item.shop_id);
            shopPublicInfoCache.set(shopKey, undefined);
            currentClient.rpc('get_shop_public_info', { p_shop_id: item.shop_id }).then(({ data: sData }) => {
                const row = Array.isArray(sData) ? sData[0] : sData;
                shopPublicInfoCache.set(shopKey, row || null);
                if (!state.inspector || state.inspector.kind !== 'verified' || String(state.inspector.id) !== targetItemId) return;
                const slot = document.getElementById('pass-warranty-terms-slot');
                if (slot) slot.innerHTML = buildTermsHtml(row || null);
            }).catch(() => {
                shopPublicInfoCache.delete(shopKey);
            });
        }

        els.body?.querySelector('#pass-copy-serial-btn')?.addEventListener('click', async (ev) => {
            const btn = ev.currentTarget;
            try {
                await copyTextToClipboard(serial);
                morphCopyButton(btn, 1500);
                showToast(window.t('receipt_msg_copied', { n: serial }), 'success');
            } catch (_) { /* ignore */ }
        });

        els.body?.querySelector('#pass-copy-rcp-btn')?.addEventListener('click', async (ev) => {
            const btn = ev.currentTarget;
            if (!rcpRaw) return;
            try {
                await copyTextToClipboard(rcpRaw);
                morphCopyButton(btn, 1500);
                showToast(window.t('receipt_msg_copied', { n: rcpRaw }), 'success');
            } catch (_) { /* ignore */ }
        });

        els.body?.querySelector('#pass-cal-btn')?.addEventListener('click', async () => {
            try {
                const { downloadICS } = await import('./calendar-export.js?v=202612281338');
                downloadICS(item);
            } catch (err) {
                logError('pass:calendarImport', err);
                showToast(t.msg_calendar_error || 'Calendar error', 'error');
            }
        });

        els.body?.querySelector('#pass-retry-links-btn')?.addEventListener('click', (e) => {
            e.currentTarget.disabled = true;
            state.retryReceiptLinks?.();
        }, { once: true });
        els.body?.querySelector('#pass-qr-btn')?.addEventListener('click', (ev) => {
            openVerifiedQrPassFromBtn(ev.currentTarget, item.receipt_id);
        });
        els.body?.querySelector('#pass-pdf-btn')?.addEventListener('click', (ev) => {
            downloadVerifiedReceiptPDF(item.receipt_id, ev.currentTarget);
        });
        els.body?.querySelector('#pass-linked-receipt-btn')?.addEventListener('click', (ev) => {
            openLinkedPersonalReceipt(item.id, ev.currentTarget);
        });
        els.body?.querySelector('#pass-edit-btn')?.addEventListener('click', () => {
            openEditModal(item.id);
        });
        els.body?.querySelector('#pass-delete-btn')?.addEventListener('click', () => {
            openDeleteModal(item.id);
        });

        if (els.foot) {
            els.foot.innerHTML = '';
            els.foot.style.display = 'none';
        }

        updateItemPassInspectorPosition(kind, item);
    }

    return { render: renderItemPassInspectorContent };
}
