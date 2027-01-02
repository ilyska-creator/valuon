import { readPages, readCursorPrefix } from './read-pages.js?v=202701020450';
import { requireAuth, setupLogout, getCurrentProfile } from './dashboard-auth.js?v=202701020450';
import { escapeHtml, logError, pluralRu, copyTextToClipboard } from './security.js?v=202701020450';
import { attachModalA11y } from './modal-a11y.js?v=202701020450';
import { buildBuyerReceiptOrFilter, fetchCurrentUserPhone } from './phone-utils.js?v=202701020450';
import { createSegmentedIndicator } from './segmented-indicator.js?v=202701020450';
import { parseLocalDate } from './warranty-utils.js?v=202701020450';
import { collapseAndRemove, haptic, morphCopyButton, pulseHighlight, openQrFullscreen, attachWindowFileDrop, attachSheetSwipeToDismiss, animateInspectorDrum, cancelInspectorDrum } from './ui-effects.js?v=202701020450';
import { isTelegramMiniApp, downloadFileInMiniApp } from './telegram-miniapp.js?v=202701020450';
import { invalidatePersonalReceipt, upsertPersonalReceiptSnapshot, saveOfflineSnapshot, loadOfflineSnapshot, showSnapshotStatus } from './offline-cache.js?v=202701020450';
import {
    buildConfirmedPersonalReceipt,
    upsertReceiptInList,
    shouldBlockPersonalReceiptEdit,
    filterDeletedReceipts,
    resolveAttachmentsViewerSyncAction,
    reconcileEditConflictAttachments,
} from './personal-receipt-sync.js?v=202701020450';
import {
    collectReceiptAttachmentPaths,
    loadPendingDeleteCleanups,
    executePersonalReceiptDelete,
    reconcilePendingDeleteCleanups,
} from './personal-receipt-delete.js?v=202701020450';
import { resolveReceiptSellerDisplay } from './seller-display.js?v=202701020450';

let pendingDeleteId = null;
let pendingDeleteRevision = null;
const MAX_FILE_SIZE = 10 * 1024 * 1024;
const SIGNED_URL_TTL = 60 * 60;


let currentClient = null;
let currentUserId = null;
let currentUserEmail = null;
let userDefaultCurrency = 'EUR';
let lastBusinessReceipts = [];
let activeBuyerReceiptInspector = null;
let refreshOpenReceipt = null;
let openReceiptRefreshSeq = 0;
let renderedInspectorLang = null;
const buyerShopInfoCache = window.__valuonShopPublicInfoCache || (window.__valuonShopPublicInfoCache = new Map());
const buyerShopInfoInflight = window.__valuonShopPublicInfoInflight || (window.__valuonShopPublicInfoInflight = new Map());
let buyerReceiptInspectorBound = false;

function buildShopLogoUrl(logoPath, client) {
    if (!logoPath || typeof logoPath !== 'string') return '';
    const safePath = logoPath
        .split('/')
        .filter((s) => s && s !== '.' && s !== '..')
        .join('/');
    if (!safePath) return '';
    try {
        const pub = client?.storage?.from('shop-logos')?.getPublicUrl(safePath)?.data?.publicUrl;
        if (pub) return pub;
    } catch (_) { /* ignore */ }
    return '';
}

function hydrateShopLogoAvatars(shopId, logoUrl) {
    if (!shopId || !logoUrl) return;
    const escaped = CSS.escape(String(shopId));
    document.querySelectorAll(`#receipts-feed-root .apple-tx-avatar[data-shop-id="${escaped}"]`).forEach((av) => {
        if (av.querySelector('.apple-tx-logo-img')) return;
        const img = document.createElement('img');
        img.className = 'apple-tx-logo-img';
        img.src = logoUrl;
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.addEventListener('error', () => img.remove());
        av.classList.add('has-logo');
        av.prepend(img);
    });
}

function fetchBuyerShopInfo(client, shopId) {
    const key = String(shopId || '');
    if (!client || !key) return Promise.resolve(null);
    if (buyerShopInfoCache.has(key) && buyerShopInfoCache.get(key) !== undefined) {
        return Promise.resolve(buyerShopInfoCache.get(key));
    }
    if (buyerShopInfoInflight.has(key)) {
        return buyerShopInfoInflight.get(key);
    }
    buyerShopInfoCache.set(key, undefined);
    const req = client.rpc('get_shop_public_info', { p_shop_id: key }).then(({ data: sData }) => {
        const row = Array.isArray(sData) ? sData[0] : sData;
        const resolved = row || null;
        buyerShopInfoCache.set(key, resolved);
        if (resolved?.logo_path) {
            const url = buildShopLogoUrl(resolved.logo_path, client);
            if (url) hydrateShopLogoAvatars(key, url);
        }
        return resolved;
    }).catch(() => {
        buyerShopInfoCache.delete(key);
        return null;
    }).finally(() => {
        buyerShopInfoInflight.delete(key);
    });
    buyerShopInfoInflight.set(key, req);
    return req;
}

function prefetchBuyerShopInfo(client, receipts) {
    if (!client || !Array.isArray(receipts) || !receipts.length) return;
    const uniqueIds = Array.from(new Set(receipts.map((r) => r?.shop_id).filter(Boolean).map(String)));
    uniqueIds.forEach((shopId) => {
        if (buyerShopInfoCache.has(shopId)) {
            const cached = buyerShopInfoCache.get(shopId);
            if (cached?.logo_path) {
                const url = buildShopLogoUrl(cached.logo_path, client);
                if (url) hydrateShopLogoAvatars(shopId, url);
            }
            return;
        }
        void fetchBuyerShopInfo(client, shopId);
    });
}
let lastPersonalReceipts = [];
let buyerQrModalInitialized = false;
let activeBuyerQrData = null;
let currentReceiptsSort = sessionStorage.getItem('valuon-receipts-sort') || 'newest';
let receiptsLoaded = false;


let uploadModal = null;

let currentRenderedLang = (window.getValuonLang ? window.getValuonLang() : 'en');

window.addEventListener('lang-changed', (e) => {
    const newLang = e.detail?.lang || getLang();
    const select = document.getElementById('upload-receipt-currency');
    if (select && typeof window.renderCurrencyOptions === 'function') {
        window.renderCurrencyOptions(select, newLang);
    }
    if (receiptsLoaded && currentClient && currentUserId && newLang !== currentRenderedLang) {
        currentRenderedLang = newLang;
        renderSplitReceipts(lastBusinessReceipts, lastPersonalReceipts, currentClient, currentUserId, { animateCounts: false, skipLangApply: true });
    }
    if (typeof CustomSelect !== 'undefined') CustomSelect.refreshAll();
});

function getLang() {
    return (window.getValuonLang ? window.getValuonLang() : 'en');
}

function getT() {
    const lang = getLang();
    return window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
}

function formatShortSig(sig) {
    const s = String(sig || '').trim();
    if (s.length <= 24) return s || '—';
    return `${s.slice(0, 14)}…${s.slice(-8)}`;
}

function buildBuyerVerifyUrl(receipt) {
    const origin = (typeof window !== 'undefined' && window.location?.origin) ? window.location.origin : 'https://valuon.online';
    const isLocal = typeof window !== 'undefined' && (window.location?.hostname === 'localhost' || window.location?.hostname === '127.0.0.1');
    if (receipt?.short_code) {
        return isLocal
            ? `${origin}/verify.html?r=${encodeURIComponent(receipt.short_code)}`
            : `${origin}/r/${encodeURIComponent(receipt.short_code)}`;
    }
    if (receipt?.fiscal_hash) {
        const path = isLocal ? '/verify.html' : '/verify';
        return `${origin}${path}#sig=${encodeURIComponent(receipt.fiscal_hash)}`;
    }
    return null;
}

function initBuyerQrModal() {
    if (buyerQrModalInitialized) return;
    buyerQrModalInitialized = true;
    const modal = document.getElementById('buyer-receipt-qr-modal');
    if (!modal) return;

    const close = () => {
        modal.classList.remove('active');
        modal.setAttribute('aria-hidden', 'true');
        const hasOpenLayer = Boolean(
            document.querySelector('.modal-overlay.active, .modal-overlay.open, .pass-sheet-drawer.is-open')
        );
        if (!hasOpenLayer) {
            document.documentElement.classList.remove('modal-open');
        }
        activeBuyerQrData = null;
    };

    document.getElementById('close-buyer-qr-modal')?.addEventListener('click', close);
    modal.addEventListener('click', (e) => {
        if (e.target === modal) close();
    });
    attachModalA11y(modal, { mode: 'active', onClose: close });

    document.getElementById('buyer-qr-box')?.addEventListener('click', () => {
        const img = document.getElementById('buyer-qr-img');
        const numText = document.getElementById('buyer-qr-title')?.textContent?.trim() || '';
        if (img?.src) {
            openQrFullscreen(img.src, numText);
        }
    });

    document.getElementById('buyer-qr-copy-sig-btn')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        if (!activeBuyerQrData?.fiscalHash) return;
        const t = getT();
        try {
            await copyTextToClipboard(activeBuyerQrData.fiscalHash);
            morphCopyButton(btn, 1600);
            showToast(window.t('buyer_qr_sig_copied'), 'success');
        } catch (_) { /* ignore */ }
    });

    document.getElementById('buyer-qr-title')?.addEventListener('click', async () => {
        const numText = document.getElementById('buyer-qr-title')?.textContent?.trim();
        if (!numText) return;
        try {
            await copyTextToClipboard(numText);
            haptic?.(8);
            showToast(window.t('receipt_msg_copied', { n: numText }), 'success');
        } catch (_) { /* ignore */ }
    });

    document.getElementById('buyer-qr-copy-link-btn')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        if (!activeBuyerQrData?.verifyUrl) return;
        const t = getT();
        const labelEl = document.getElementById('buyer-qr-copy-link-label');
        try {
            await copyTextToClipboard(activeBuyerQrData.verifyUrl);
            morphCopyButton(btn, 1600);
            showToast(t.buyer_qr_link_copied || (getLang() === 'ru' ? 'Ссылка скопирована' : 'Link copied'), 'success');
            if (labelEl) {
                const prev = labelEl.textContent;
                labelEl.textContent = t.buyer_qr_copied || (window.t('btn_copied_id'));
                setTimeout(() => { labelEl.textContent = prev; }, 1600);
            }
        } catch (_) { /* ignore */ }
    });

    document.getElementById('buyer-qr-share-btn')?.addEventListener('click', async () => {
        if (!activeBuyerQrData?.verifyUrl || typeof navigator.share !== 'function') return;
        try {
            await navigator.share({
                title: activeBuyerQrData.title,
                text: activeBuyerQrData.shareText,
                url: activeBuyerQrData.verifyUrl,
            });
        } catch (err) {
            if (err?.name !== 'AbortError') logError('receipts:qrShare', err);
        }
    });

    document.getElementById('buyer-qr-pass-btn')?.addEventListener('click', async () => {
        try {
            const { showBuyerPass } = await import('./buyer-pass.js?v=202701020450');
            if (!document.getElementById('buyer-pass-modal')) {
                const client = currentClient || (await import('./supabase-client.js?v=202701020450')).supabase;
                showBuyerPass(client);
            }
        } catch (err) {
            logError('receipts:openBuyerPass', err);
        }
    });
}

export async function openBuyerReceiptQrModal(receipt) {
    if (!receipt) return;
    initBuyerQrModal();
    const modal = document.getElementById('buyer-receipt-qr-modal');
    if (!modal) return;

    const lang = getLang();
    const t = getT();
    const num = receipt.receipt_number
        ? `#RCP-${receipt.receipt_number}`
        : `#${String(receipt.id || '').slice(0, 8).toUpperCase()}`;
    const shopName = receipt.shop_name || 'Valuon';
    const amountStr = window.formatCurrency
        ? window.formatCurrency(parseFloat(receipt.gross_total) || 0, receipt.currency || 'EUR', lang)
        : `${(parseFloat(receipt.gross_total) || 0).toFixed(2)} ${receipt.currency || 'EUR'}`;
    const verifyUrl = buildBuyerVerifyUrl(receipt);

    const qrData = activeBuyerQrData = {
        verifyUrl,
        fiscalHash: receipt.fiscal_hash || '',
        title: `${num} — ${shopName}`,
        shareText: `${num}, ${shopName} (${amountStr})`,
    };

    const titleEl = document.getElementById('buyer-qr-title');
    const metaEl = document.getElementById('buyer-qr-meta');
    const shopEl = document.getElementById('buyer-qr-shop');
    const amountEl = document.getElementById('buyer-qr-amount');
    const passTopEl = document.getElementById('buyer-pass-top');
    const statusPillEl = document.getElementById('buyer-qr-status-pill');
    const imgEl = document.getElementById('buyer-qr-img');
    const sigRow = document.getElementById('buyer-qr-sig-row');
    const sigCode = document.getElementById('buyer-qr-sig-code');
    const openBtn = document.getElementById('buyer-qr-open-btn');
    const shareBtn = document.getElementById('buyer-qr-share-btn');
    const copyLinkLabel = document.getElementById('buyer-qr-copy-link-label');

    const locale = window.getValuonLocale(lang);
    const dt = receipt.purchase_date || receipt.created_at;
    const datePart = dt ? new Date(dt).toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
    const itemsCnt = Array.isArray(receipt.receipt_items) ? receipt.receipt_items.length : 0;
    const itemsPart = itemsCnt > 0 ? `${window.t('pass_label_line_items')}, ${itemsCnt}` : '';

    const lc = String(receipt.lifecycle_status || 'active').toLowerCase();
    const passState = (lc === 'refunded' || lc === 'voided') ? 'is-refunded'
        : (lc === 'partially_refunded' ? 'is-partial' : 'is-verified');
    const pillText = lc === 'voided' ? (window.t('lifecycle_voided'))
        : (lc === 'refunded' ? (window.t('lifecycle_refunded'))
            : (lc === 'partially_refunded' ? (window.t('pass_label_partial'))
                : (window.t('email_verified_badge') || 'Verified')));

    if (shopEl) shopEl.textContent = shopName;
    if (amountEl) amountEl.textContent = amountStr;
    if (passTopEl) {
        passTopEl.classList.remove('is-verified', 'is-partial', 'is-refunded');
        passTopEl.classList.add(passState);
    }
    if (statusPillEl) {
        statusPillEl.classList.remove('is-verified', 'is-partial', 'is-refunded');
        statusPillEl.classList.add(passState);
        const txtSpan = statusPillEl.querySelector('span:last-child');
        if (txtSpan) txtSpan.textContent = pillText;
    }
    if (titleEl) titleEl.textContent = num;
    if (metaEl) metaEl.textContent = [datePart, itemsPart].filter(Boolean).join(', ') || shopName;
    if (copyLinkLabel) copyLinkLabel.textContent = window.t('buyer_qr_copy_link');
    if (openBtn) {
        openBtn.href = verifyUrl || '#';
        openBtn.style.display = verifyUrl ? '' : 'none';
    }
    const passBtn = document.getElementById('buyer-qr-pass-btn');
    if (passBtn) {
        passBtn.style.display = (lc !== 'refunded' && lc !== 'voided') ? '' : 'none';
    }
    const canShare = Boolean(verifyUrl && typeof navigator !== 'undefined' && typeof navigator.share === 'function');
    if (shareBtn) {
        shareBtn.style.display = canShare ? '' : 'none';
    }
    const toolsEl = modal.querySelector('.buyer-qr-tools');
    if (toolsEl) {
        toolsEl.classList.toggle('is-single-secondary', !canShare);
    }
    if (sigRow && sigCode) {
        if (receipt.fiscal_hash) {
            sigCode.textContent = formatShortSig(receipt.fiscal_hash);
            sigRow.style.display = '';
        } else {
            sigRow.style.display = 'none';
        }
    }
    const qrBoxEl = document.getElementById('buyer-qr-box');
    const setBuyerQrError = (onRetry) => {
        if (!qrBoxEl) return;
        qrBoxEl.querySelector('.qr-load-error')?.remove();
        qrBoxEl.classList.toggle('has-qr-error', Boolean(onRetry));
        if (!onRetry) return;
        const lang = getLang();
        const dt = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
        const errEl = document.createElement('div');
        errEl.className = 'qr-load-error';
        errEl.setAttribute('role', 'alert');
        errEl.innerHTML = `<i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
            <p>${escapeHtml(dt.qr_load_error || (lang !== 'ru' ? "Couldn't load QR code" : 'Не удалось загрузить QR-код'))}</p>
            <button type="button" class="btn btn-outline btn-sm qr-retry-btn">
                <i class="fa-solid fa-rotate-right" aria-hidden="true"></i>
                <span>${escapeHtml(window.t('ui_retry') || (lang !== 'ru' ? 'Try again' : 'Повторить'))}</span>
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

    modal.classList.add('active');
    modal.setAttribute('aria-hidden', 'false');
    document.documentElement.classList.add('modal-open');

    const loadBuyerQr = async () => {
        if (activeBuyerQrData !== qrData) return;
        setBuyerQrError(null);
        if (imgEl) {
            imgEl.classList.remove('is-ready');
            imgEl.removeAttribute('src');
        }
        qrBoxEl?.classList.add('is-loading');
        try {
            const rg = await loadReceiptGenerator();
            if (activeBuyerQrData !== qrData) return;
            const qrPayload = verifyUrl || rg.buildQrPayload(receipt)?.data;
            if (!qrPayload || !imgEl) {
                qrBoxEl?.classList.remove('is-loading');
                setBuyerQrError(loadBuyerQr);
                return;
            }
            const renderQr = () => {
                if (activeBuyerQrData !== qrData) return;
                requestAnimationFrame(() => {
                    if (activeBuyerQrData !== qrData) return;
                    const url = rg.generateQRDataURL(qrPayload, 240);
                    qrBoxEl?.classList.remove('is-loading');
                    if (url) {
                        imgEl.src = url;
                        imgEl.classList.add('is-ready');
                        setBuyerQrError(null);
                    } else {
                        setBuyerQrError(loadBuyerQr);
                    }
                });
            };
            if (typeof qrcode !== 'undefined') renderQr();
            else await rg.ensureQrLibLoaded().then(renderQr);
        } catch (err) {
            if (activeBuyerQrData === qrData) {
                qrBoxEl?.classList.remove('is-loading');
                setBuyerQrError(loadBuyerQr);
            }
            logError('receipts:renderBuyerQr', err);
        }
    };
    await loadBuyerQr();
}

const BUYER_BUSINESS_RECEIPT_SELECT = 'id, shop_id, customer_email, customer_phone, customer_user_id, net_total, vat_amount, gross_total, purchase_date, payment_method, status, fiscal_hash, created_at, shop_name, tax_id, address, receipt_number, logo_path, country, pos_terminal_id, pos_serial, currency, lifecycle_status, status_changed_at, refunded_amount, sig_version, short_code, claimed_at, delivery_channel, refund_pass_verified, warranty_terms, location_id, location_name, location_receipt_code, location_phone, location_email, seller_snapshot';
const BUYER_BUSINESS_RECEIPT_WITH_EVENTS_SELECT = `${BUYER_BUSINESS_RECEIPT_SELECT}, receipt_items(*), receipt_events(id, event_type, amount_delta, pass_verified, created_at)`;
const BUYER_BUSINESS_RECEIPT_WITH_ITEMS_SELECT = `${BUYER_BUSINESS_RECEIPT_SELECT}, receipt_items(*)`;

export async function openBuyerReceiptQrById(receiptId) {
    if (!receiptId) return;
    let r = lastBusinessReceipts.find((x) => String(x.id) === String(receiptId));
    if (!r) {
        let client = currentClient;
        if (!client) {
            try {
                const auth = await requireAuth();
                client = auth?.supabase || null;
            } catch (_) { /* ignore */ }
        }
        if (client) {
            try {
                const { data } = await client
                    .from('business_receipts')
                    .select(BUYER_BUSINESS_RECEIPT_WITH_EVENTS_SELECT)
                    .eq('id', receiptId)
                    .single();
                if (data) r = data;
            } catch (_) { /* ignore */ }
        }
    }
    if (r) await openBuyerReceiptQrModal(r);
}

if (typeof window !== 'undefined') {
    window.openBuyerReceiptQrModal = openBuyerReceiptQrModal;
    window.openBuyerReceiptQrById = openBuyerReceiptQrById;
}

// Вкладки и заголовок секции теперь статичны в HTML (как на странице
// "Мои вещи"), поэтому просто восстанавливаем сохранённую вкладку —
// без пересборки разметки и, соответственно, без мигания текста.
let currentReceiptsTab = 'all';
const VALID_RECEIPTS_TABS = new Set(['all', 'business', 'personal']);
const collapsedReceiptMonths = new Set();
const searchCollapsedReceiptMonths = new Set();

function applySavedReceiptsTab() {
    let saved = 'all';
    try {
        const raw = localStorage.getItem('valuon-receipts-tab');
        if (raw && VALID_RECEIPTS_TABS.has(raw)) saved = raw;
    } catch (_) { }
    currentReceiptsTab = saved;

    document.querySelectorAll('#receipts-tabs .items-tab').forEach((btn) => {
        const isActive = btn.dataset.receiptsTab === saved;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });
}

const ALLOWED_RECEIPT_MIME_EXT = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/heic': 'heic',
    'image/heif': 'heif',
    'application/pdf': 'pdf'
};

const RECEIPT_EXT_MIME = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    heic: 'image/heic',
    heif: 'image/heif',
    pdf: 'application/pdf'
};

function resolveReceiptMime(file) {
    if (!file) return '';
    if (file._detectedMime && Object.prototype.hasOwnProperty.call(ALLOWED_RECEIPT_MIME_EXT, file._detectedMime)) {
        return file._detectedMime;
    }
    const rawType = String(file.type || '').split(';')[0].trim().toLowerCase();
    if (Object.prototype.hasOwnProperty.call(ALLOWED_RECEIPT_MIME_EXT, rawType)) {
        return rawType;
    }
    if (!rawType || rawType === 'application/octet-stream') {
        const match = String(file.name || '').match(/\.([a-zA-Z0-9]{2,5})$/);
        const ext = match ? match[1].toLowerCase() : '';
        if (ext && Object.prototype.hasOwnProperty.call(RECEIPT_EXT_MIME, ext)) {
            return RECEIPT_EXT_MIME[ext];
        }
    }
    return '';
}

function buildDownloadFilename(rawName, fileType, filePath, blobType) {
    const cleanBase = String(rawName || 'receipt')
        .replace(/[\\/:*?"<>|]+/g, '_')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^\.+|\.+$/g, '') || 'receipt';

    const mimeCandidates = [fileType, blobType]
        .map(v => String(v || '').split(';')[0].trim().toLowerCase())
        .filter(Boolean);

    let ext = '';
    for (const mime of mimeCandidates) {
        if (Object.prototype.hasOwnProperty.call(ALLOWED_RECEIPT_MIME_EXT, mime)) {
            ext = ALLOWED_RECEIPT_MIME_EXT[mime];
            break;
        }
        if (mime === 'image/jpg') { ext = 'jpg'; break; }
        if (mime === 'image/heic') { ext = 'heic'; break; }
        if (mime === 'image/heif') { ext = 'heif'; break; }
    }

    if (!ext && filePath) {
        const match = String(filePath).split('?')[0].match(/\.([a-zA-Z0-9]{2,5})$/);
        if (match) ext = match[1].toLowerCase();
    }

    if (!ext) return cleanBase;

    const lowerBase = cleanBase.toLowerCase();
    const alreadyMatches = lowerBase.endsWith('.' + ext) || (ext === 'jpg' && lowerBase.endsWith('.jpeg'));
    return alreadyMatches ? cleanBase : `${cleanBase}.${ext}`;
}

function validateReceiptFile(file) {
    if (!file) return false;
    const lang = getLang();
    if (file.size === 0) {
        showToast(
            window.t('receipt_msg_empty'),
            'warning'
        );
        return false;
    }
    if (file.size > MAX_FILE_SIZE) {
        showToast(
            window.t('receipt_msg_size', { n: (file.size / 1024 / 1024).toFixed(1) }),
            'warning'
        );
        return false;
    }
    const rawType = String(file.type || '').split(';')[0].trim().toLowerCase();
    const resolvedMime = resolveReceiptMime(file);
    // Allow empty/octet-stream MIME to proceed to magic-byte verification (common on Android Files / Telegram / Google Drive)
    if (!resolvedMime && rawType && rawType !== 'application/octet-stream') {
        showToast(
            window.t('receipt_msg_format'),
            'error'
        );
        return false;
    }
    return true;
}

async function verifyReceiptMagicBytes(file) {
    try {
        const buf = await file.slice(0, 12).arrayBuffer();
        const b = new Uint8Array(buf);
        if (b.length < 4) return false;

        let detectedMime = '';
        // JPEG: FF D8 FF
        if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) {
            detectedMime = 'image/jpeg';
        // PNG: 89 50 4E 47 0D 0A 1A 0A
        } else if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) {
            detectedMime = 'image/png';
        // WEBP: RIFF....WEBP
        } else if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
            b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
            detectedMime = 'image/webp';
        // PDF: %PDF-
        } else if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) {
            detectedMime = 'application/pdf';
        // HEIC/HEIF: ....ftyp(heic|heix|hevc|hevx|mif1|msf1)
        } else if (b.length >= 12 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) {
            const brand = String.fromCharCode(b[8], b[9], b[10], b[11]).toLowerCase();
            if (brand === 'heic' || brand === 'heix' || brand === 'hevc' || brand === 'hevx') {
                detectedMime = 'image/heic';
            } else if (brand === 'mif1' || brand === 'msf1') {
                detectedMime = 'image/heif';
            }
        }

        if (!detectedMime) return false;

        const rawType = String(file.type || '').split(';')[0].trim().toLowerCase();
        // If browser omitted MIME or sent octet-stream, trust the verified magic bytes
        if (!rawType || rawType === 'application/octet-stream') {
            try { file._detectedMime = detectedMime; } catch (_) { /* ignore */ }
            return true;
        }
        if (detectedMime === 'image/jpeg') return rawType === 'image/jpeg' || rawType === 'image/jpg';
        if (detectedMime === 'image/heic' || detectedMime === 'image/heif') {
            return rawType === 'image/heic' || rawType === 'image/heif';
        }
        return rawType === detectedMime;
    } catch (_) {
        return false;
    }
}

const loadReceiptGenerator = () => import('./receipt-generator.js?v=202701020450');

function bindReceiptLibraryPreload(button, prepare) {
    const preload = () => loadReceiptGenerator().then(prepare).catch(() => {});
    button?.addEventListener('pointerenter', preload);
    button?.addEventListener('pointerdown', preload);
    button?.addEventListener('focus', preload);
}

async function initReceipts() {
    const auth = await requireAuth();
    if (!auth) return;

    const { user, client } = auth;
    setupLogout(client);

    currentClient = client;
    currentUserId = user.id;
    currentUserEmail = user.email;

    const savedFeed = loadOfflineSnapshot(user.id, 'receipts_split');
    const profile = await getCurrentProfile(client, user.id);
    if (currentUserId !== user.id) return;
    userDefaultCurrency = profile?.currency || 'EUR';

    const uploadCurrencySelect = document.getElementById('upload-receipt-currency');
    if (uploadCurrencySelect && typeof window.renderCurrencyOptions === 'function') {
        window.renderCurrencyOptions(uploadCurrencySelect, getLang());
    }

    uploadModal = createUploadModal(client, currentUserId);
    setupUploadListeners(uploadModal);
    setupDeleteModal(client, currentUserId);

    applySavedReceiptsTab();
    setupReceiptsTabs();
    setupReceiptsSort();
    setupReceiptsSearch();
    // Bind the inspector before deep links arrive, independently of feed pagination.
    restoreListeners(client, currentUserId);
    if (pendingHighlight) {
        const pending = pendingHighlight;
        pendingHighlight = null;
        focusAndHighlightReceiptCard(pending.id).then(pending.resolve, () => pending.resolve(false));
    }
    const highlightId = new URLSearchParams(window.location.search).get('highlight');
    if (highlightId && activeBuyerReceiptInspector?.id !== highlightId) {
        focusAndHighlightReceiptCard(highlightId);
    }

    await loadAllReceipts(currentUserEmail, currentUserId, client, { savedFeed });
    if (currentUserId !== user.id) return;
    // The add/edit dialogs fetch their own link candidates when opened.

    if (typeof window.applyDashboardLang === 'function') {
        window.applyDashboardLang(getLang());
    }

    let liveReceiptsTimer = null;
    const scheduleLiveReceiptsRefresh = () => {
        if (!currentClient || !currentUserId) return;
        clearTimeout(liveReceiptsTimer);
        liveReceiptsTimer = setTimeout(() => {
            loadAllReceipts(currentUserEmail, currentUserId, currentClient, { silent: true });
        }, 250);
    };
    window.addEventListener('valuon:receipts-updated', scheduleLiveReceiptsRefresh);
    window.addEventListener('phone-changed', scheduleLiveReceiptsRefresh);
    window.addEventListener('currency-changed', (e) => {
        if (e.detail?.currency) userDefaultCurrency = e.detail.currency;
    });
    window.addEventListener('valuon:items-updated', () => {
        if (currentClient && currentUserId) {
            populateItemSelect(currentUserId, currentClient);
        }
        scheduleLiveReceiptsRefresh();
    });
}

const VALID_RECEIPTS_SORTS = new Set(['newest', 'oldest', 'price_desc', 'price_asc']);
let currentReceiptsSearch = '';
const RECEIPTS_PAGE_SIZE = 20;
let visibleReceiptsFeedLimit = RECEIPTS_PAGE_SIZE;
let visiblePersonalReceiptsLimit = RECEIPTS_PAGE_SIZE;
let visibleBusinessReceiptsLimit = RECEIPTS_PAGE_SIZE;

function buildReceiptsLoadMoreHtml(shown, total, kind, t, lang) {
    const remaining = Math.max(0, total - shown);
    if (remaining <= 0) return '';
    const nextBatch = Math.min(RECEIPTS_PAGE_SIZE, remaining);
    const btnLabel = escapeHtml(window.t('btn_load_more'));
    const metaTpl = t.load_more_shown || (lang === 'ru' ? 'Показано {shown} из {total}' : 'Showing {shown} of {total}');
    const metaText = escapeHtml(metaTpl.replace('{shown}', String(shown)).replace('{total}', String(total)));
    return `
        <div class="list-load-more-wrap">
            <button type="button" class="btn-load-more" data-load-more-receipts="${kind}">
                <i class="fa-solid fa-chevron-down" aria-hidden="true"></i>
                <span>${btnLabel}</span>
                <span class="btn-load-more-count">+${nextBatch}</span>
            </button>
            <span class="list-load-more-meta">${metaText}</span>
        </div>`;
}

function setupReceiptsSearch() {
    const input = document.getElementById('receipts-search-input');
    const clearBtn = document.getElementById('receipts-search-clear');
    if (!input) return;

    let searchDebounceTimer = null;
    const applySearch = (val) => {
        if (searchDebounceTimer) {
            clearTimeout(searchDebounceTimer);
            searchDebounceTimer = null;
        }
        const nextSearch = String(val || '').trim().toLowerCase();
        if (nextSearch !== currentReceiptsSearch) {
            searchCollapsedReceiptMonths.clear();
        }
        currentReceiptsSearch = nextSearch;
        visiblePersonalReceiptsLimit = RECEIPTS_PAGE_SIZE;
        visibleBusinessReceiptsLimit = RECEIPTS_PAGE_SIZE;
        if (clearBtn) clearBtn.style.display = currentReceiptsSearch ? '' : 'none';
        void refreshReceiptQuery();

    };

    input.addEventListener('input', () => {
        const val = input.value;
        if (clearBtn) clearBtn.style.display = String(val || '').trim() ? '' : 'none';
        if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
        if (!String(val || '').trim()) {
            applySearch('');
        } else {
            searchDebounceTimer = setTimeout(() => applySearch(val), 180);
        }
    });
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && input.value) {
            input.value = '';
            applySearch('');
        }
    });
    clearBtn?.addEventListener('click', () => {
        input.value = '';
        applySearch('');
        input.focus();
    });
}

function findReceiptCard(receiptId, gridSelector) {
    if (!receiptId) return null;
    const escaped = CSS.escape(String(receiptId));
    const direct = document.querySelector(`${gridSelector} .receipt-doc-card[data-id="${escaped}"]`);
    if (direct) return direct;
    return document.querySelector(`${gridSelector} [data-receipt-id="${escaped}"], ${gridSelector} [data-id="${escaped}"]`)?.closest('.receipt-doc-card') || null;
}

const BUYER_RECEIPT_HISTORY_KEY = 'valuonBuyerReceipt';
let buyerReceiptListScroll = null;
let returningToBuyerReceipts = false;

function setBuyerReceiptLocation(id) {
    if (!isReceiptsViewActive()) return;
    const url = new URL(window.location.href);
    const state = { ...window.history.state };
    const alreadyInDrawer = Boolean(state[BUYER_RECEIPT_HISTORY_KEY]);
    if (!alreadyInDrawer && url.searchParams.has('highlight')) {
        url.searchParams.delete('highlight');
        window.history.replaceState(state, '', url);
    }
    url.searchParams.set('highlight', id);
    if (document.getElementById('view-receipts')) {
        url.searchParams.set('view', 'view-receipts');
        if (url.hash && url.hash !== '#view-receipts') url.hash = '#view-receipts';
    }
    state[BUYER_RECEIPT_HISTORY_KEY] = true;
    if (alreadyInDrawer) window.history.replaceState(state, '', url);
    else window.history.pushState(state, '', url);
}

function clearBuyerReceiptLocation() {
    const url = new URL(window.location.href);
    const state = { ...window.history.state };
    if (!url.searchParams.has('highlight') && !state[BUYER_RECEIPT_HISTORY_KEY]) return;
    if (state[BUYER_RECEIPT_HISTORY_KEY] && url.searchParams.get('view') === 'view-receipts') {
        url.searchParams.delete('view');
    }
    url.searchParams.delete('highlight');
    delete state[BUYER_RECEIPT_HISTORY_KEY];
    window.history.replaceState(state, '', url);
}

let openDirectReceipt = null;
let highlightSequence = 0;
let unresolvedHighlightId = null;

async function fetchSingleReceipt(client, userId, email, receiptId, kind) {
    if (!client || !userId || !receiptId) return { data: null, error: null };
    if (kind === 'personal') {
        const { data, error } = await client
            .from('receipts')
            .select('*, items!receipts_item_id_fkey(*), receipt_item_links(item_id,items(*))')
            .eq('id', receiptId)
            .eq('user_id', userId)
            .maybeSingle();
        return { data: data ? normalizePersonalReceipt(data) : null, error: error || null };
    }
    const phone = await fetchCurrentUserPhone(client, userId);
    const filter = buildBuyerReceiptOrFilter({ userId, email, phone });
    if (!filter) return { data: null, error: null };
    const { data, error } = await client
        .from('business_receipts')
        .select(BUYER_BUSINESS_RECEIPT_WITH_EVENTS_SELECT)
        .eq('id', receiptId)
        .or(filter)
        .order('sort_order', { referencedTable: 'receipt_items', ascending: true })
        .maybeSingle();
    return { data: data || null, error: error || null };
}

// A newly issued pass receipt may not be present in the paginated feed yet.
export async function openPassReceipt(receiptId, signal) {
    if (!receiptId || signal.aborted) return false;
    if (!openDirectReceipt) await ensureReceiptsLoaded();
    if (!openDirectReceipt || !currentClient || !currentUserId || signal.aborted) return false;
    const userId = currentUserId;
    let receipt = lastBusinessReceipts.find(row => String(row.id) === String(receiptId));
    if (!receipt) {
        const result = await fetchSingleReceipt(currentClient, userId, currentUserEmail, receiptId, 'business');
        receipt = result.data;
    }
    if (!receipt || signal.aborted || currentUserId !== userId) return false;
    document.querySelector('.sidebar-nav [data-view="receipts"]')?.click();
    openDirectReceipt(receipt, 'business');
    return document.getElementById('buyer-receipt-inspector-drawer')?.classList.contains('is-open');
}

function isReceiptsViewActive() {
    const el = document.getElementById('view-receipts');
    return !el || el.classList.contains('active');
}

async function focusAndHighlightReceiptCard(receiptId) {
    if (!receiptId || !currentClient || !openDirectReceipt || !isReceiptsViewActive()) return false;
    const seq = ++highlightSequence;
    const match = row => String(row.id) === String(receiptId);
    const card = findReceiptCard(receiptId, '#receipts-feed-root');
    if (!card) {
        const business = lastBusinessReceipts.find(match);
        const personal = lastPersonalReceipts.find(match);
        if (business || personal) {
            unresolvedHighlightId = null;
            openDirectReceipt(business || personal, business ? 'business' : 'personal');
            return true;
        }
        const showRetryError = () => {
            showToast(window.t('receipt_page_error') || window.t('load_error'), 'error', {
                actionLabel: window.t('ui_retry') || 'Try again',
                onAction: () => { void focusAndHighlightReceiptCard(receiptId); },
            });
        };
        try {
            const [shop, own] = await Promise.all([
                fetchSingleReceipt(currentClient, currentUserId, currentUserEmail, receiptId, 'business'),
                fetchSingleReceipt(currentClient, currentUserId, currentUserEmail, receiptId, 'personal'),
            ]);
            if (seq !== highlightSequence || !isReceiptsViewActive()) return false;
            if (shop.data) {
                unresolvedHighlightId = null;
                openDirectReceipt(shop.data, 'business');
                return true;
            }
            if (own.data) {
                unresolvedHighlightId = null;
                openDirectReceipt(own.data, 'personal');
                return true;
            }
            const err = shop.error || own.error;
            if (err && err.code !== '22P02') {
                unresolvedHighlightId = String(receiptId);
                logError('receipts:highlight', err);
                showRetryError();
                return false;
            }
            unresolvedHighlightId = null;
            clearBuyerReceiptLocation();
            showToast(window.t('receipt_unavailable') || 'Receipt unavailable', 'warning');
            return false;
        } catch (error) {
            logError('receipts:highlight', error);
            if (seq === highlightSequence && isReceiptsViewActive()) {
                unresolvedHighlightId = String(receiptId);
                showRetryError();
            }
            return false;
        }
    }
    unresolvedHighlightId = null;
    const initialKind = card.dataset.receiptKind === 'personal' ? 'personal' : 'business';
    const initialReceipt = (initialKind === 'personal' ? lastPersonalReceipts : lastBusinessReceipts).find(match) || null;
    const expandGroupFor = (el) => {
        const parentGroup = el?.closest('.apple-feed-group.is-collapsed');
        if (!parentGroup) return;
        parentGroup.classList.remove('is-collapsed');
        const mKey = parentGroup.dataset.monthKey;
        if (mKey) {
            collapsedReceiptMonths.delete(mKey);
            searchCollapsedReceiptMonths.delete(mKey);
        }
        parentGroup.querySelector('[data-toggle-month]')?.setAttribute('aria-expanded', 'true');
    };
    expandGroupFor(card);
    requestAnimationFrame(() => {
        if (seq !== highlightSequence || !isReceiptsViewActive()) return;
        _receiptsTabsIndicator?.update(true);
        setTimeout(() => {
            if (seq !== highlightSequence || !isReceiptsViewActive()) return;
            const liveCard = card.isConnected ? card : findReceiptCard(receiptId, '#receipts-feed-root');
            if (liveCard) {
                expandGroupFor(liveCard);
                pulseHighlight(liveCard, 2300);
                const rId = liveCard.dataset.receiptId || liveCard.dataset.id;
                const kind = liveCard.dataset.receiptKind === 'personal' ? 'personal' : 'business';
                if (rId && (!activeBuyerReceiptInspector || String(activeBuyerReceiptInspector.id) !== String(rId) || activeBuyerReceiptInspector.kind !== kind)) {
                    liveCard.click();
                }
                return;
            }
            const fallbackReceipt = lastBusinessReceipts.find(match) || lastPersonalReceipts.find(match) || initialReceipt;
            const fallbackKind = lastBusinessReceipts.some(match)
                ? 'business'
                : (lastPersonalReceipts.some(match) ? 'personal' : initialKind);
            if (fallbackReceipt && (!activeBuyerReceiptInspector || String(activeBuyerReceiptInspector.id) !== String(receiptId) || activeBuyerReceiptInspector.kind !== fallbackKind)) {
                openDirectReceipt(fallbackReceipt, fallbackKind);
            }
        }, 260);
    });
    return true;
}

function getLinkedItemsArray(r) {
    if (!r) return [];
    const seen = new Set();
    const out = [];
    if (Array.isArray(r.receipt_item_links)) {
        r.receipt_item_links.forEach((link) => {
            const it = link?.items;
            const id = it?.id ?? link?.item_id;
            if (it && id != null && !seen.has(String(id))) {
                seen.add(String(id));
                out.push({ ...it, id });
            }
        });
    }
    if (r.items && r.item_id != null && !seen.has(String(r.item_id))) {
        seen.add(String(r.item_id));
        out.push({ ...r.items, id: r.item_id });
    }
    return out;
}

function getLinkedItemIds(r) {
    if (!r) return [];
    const seen = new Set();
    const out = [];
    if (Array.isArray(r.receipt_item_links)) {
        r.receipt_item_links.forEach((link) => {
            const id = link?.item_id ?? link?.items?.id;
            if (id != null && !seen.has(String(id))) {
                seen.add(String(id));
                out.push(String(id));
            }
        });
    }
    if (r.item_id != null && !seen.has(String(r.item_id))) {
        seen.add(String(r.item_id));
        out.push(String(r.item_id));
    }
    return out;
}

function matchesPersonalReceiptSearch(r) {
    if (!currentReceiptsSearch) return true;
    const linked = getLinkedItemsArray(r);
    const fields = [
        r.receipt_name,
        r.store_name,
        r.items?.name,
        r.items?.store_name,
        r.items?.brand,
        ...linked.flatMap((it) => [it.name, it.store_name]),
    ];
    return fields.some(v => v && String(v).toLowerCase().includes(currentReceiptsSearch));
}

function matchesBusinessReceiptSearch(r) {
    if (!currentReceiptsSearch) return true;
    const numStr = r.receipt_number ? `#rcp-${r.receipt_number}` : '';
    const fields = [r.shop_name, numStr, r.receipt_number, r.pos_serial];
    if (fields.some(v => v && String(v).toLowerCase().includes(currentReceiptsSearch))) return true;
    if (Array.isArray(r.receipt_items)) {
        return r.receipt_items.some(it => it.item_name && String(it.item_name).toLowerCase().includes(currentReceiptsSearch));
    }
    return false;
}

function buildReceiptsSearchEmptyHTML(t) {
    if (receiptSnapshot) {
        const savedCount = currentReceiptsTab === 'business'
            ? lastBusinessReceipts.length
            : currentReceiptsTab === 'personal'
                ? lastPersonalReceipts.length
                : (lastBusinessReceipts.length + lastPersonalReceipts.length);
        const title = t.search_snapshot_empty_title || 'Not found in saved receipts';
        const desc = (t.search_snapshot_empty_desc || 'Searched only the {n} most recently saved receipts. Retry to search all receipts.')
            .replace('{n}', String(savedCount));
        const retryLabel = t.search_retry_all_btn || 'Retry search';
        return `
            <div class="empty-state" data-animate="zoom">
                <div class="empty-icon"><i class="fa-solid fa-magnifying-glass"></i></div>
                <h3>${escapeHtml(title)}</h3>
                <p>${escapeHtml(desc)}</p>
                <div style="display:flex;gap:0.5rem;flex-wrap:wrap;justify-content:center;">
                    <button type="button" class="btn btn-primary empty-state-cta btn-retry-receipts-search">
                        <i class="fa-solid fa-rotate-right" aria-hidden="true"></i>
                        <span>${escapeHtml(retryLabel)}</span>
                    </button>
                    <button type="button" class="btn btn-outline empty-state-cta btn-reset-receipts-search">
                        <span data-i18n="search_reset_btn">${escapeHtml(t.search_reset_btn || 'Reset search')}</span>
                    </button>
                </div>
            </div>`;
    }
    return `
        <div class="empty-state" data-animate="zoom">
            <div class="empty-icon"><i class="fa-solid fa-magnifying-glass"></i></div>
            <h3 data-i18n="search_empty_title">${escapeHtml(t.search_empty_title || 'Nothing found')}</h3>
            <p data-i18n="search_empty_desc">${escapeHtml(t.search_empty_desc || 'Try a different search query')}</p>
            <button type="button" class="btn btn-outline empty-state-cta btn-reset-receipts-search">
                <span data-i18n="search_reset_btn">${escapeHtml(t.search_reset_btn || 'Reset search')}</span>
            </button>
        </div>`;
}

function setupReceiptsSort() {
    const select = document.getElementById('receipts-sort-select');
    if (!select) return;
    if (!VALID_RECEIPTS_SORTS.has(currentReceiptsSort)) {
        currentReceiptsSort = 'newest';
    }
    select.value = currentReceiptsSort;
    if (typeof CustomSelect !== 'undefined') CustomSelect.refreshAll();

    select.addEventListener('change', () => {
        const nextSort = VALID_RECEIPTS_SORTS.has(select.value) ? select.value : 'newest';
        currentReceiptsSort = nextSort;
        visibleReceiptsFeedLimit = RECEIPTS_PAGE_SIZE;
        visiblePersonalReceiptsLimit = RECEIPTS_PAGE_SIZE;
        visibleBusinessReceiptsLimit = RECEIPTS_PAGE_SIZE;
        sessionStorage.setItem('valuon-receipts-sort', nextSort);
        void refreshReceiptQuery();

    });
}

function getDateTimestamp(primary, fallback) {
    const raw = primary || fallback;
    if (!raw) return 0;
    const dt = (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.trim()))
        ? parseLocalDate(raw)
        : new Date(raw);
    const ms = dt ? dt.getTime() : NaN;
    return Number.isFinite(ms) ? ms : 0;
}

function getEffectiveBusinessAmount(r) {
    const lc = r?.lifecycle_status;
    if (lc === 'voided' || lc === 'refunded') return null;
    const gross = parseFloat(r?.gross_total);
    if (!Number.isFinite(gross) || gross <= 0) return null;
    if (lc === 'partially_refunded') {
        const ref = parseFloat(r.refunded_amount) || 0;
        return Math.max(0, Math.round((gross - ref) * 100) / 100) || null;
    }
    return gross;
}

const APPROX_EUR_RATES = {
    EUR: 1, USD: 0.92, GBP: 1.17, CHF: 1.06, PLN: 0.23, SEK: 0.088, NOK: 0.086,
    DKK: 0.134, CZK: 0.04, HUF: 0.0025, RON: 0.2, BGN: 0.51, RSD: 0.0085,
    RUB: 0.01, UAH: 0.022, KZT: 0.0019, BYN: 0.28, GEL: 0.34, AMD: 0.0024,
    AZN: 0.54, UZS: 0.000072, MDL: 0.052, KGS: 0.0105, TRY: 0.026,
    JPY: 0.006, CNY: 0.13, KRW: 0.00067, INR: 0.011, THB: 0.027, VND: 0.000036,
    IDR: 0.000058, MYR: 0.21, PHP: 0.016, CAD: 0.66, AUD: 0.60, NZD: 0.54,
    AED: 0.25, SAR: 0.25, QAR: 0.25, ILS: 0.25, EGP: 0.019, ZAR: 0.05,
    BRL: 0.16, MXN: 0.046, CLP: 0.00095, COP: 0.00022, PEN: 0.25, ISK: 0.0066,
};

function toComparableEur(amount, currency) {
    if (amount === null || !Number.isFinite(amount) || amount <= 0) return null;
    const cur = String(currency || 'EUR').trim().toUpperCase();
    return amount * (APPROX_EUR_RATES[cur] || 1);
}

function sortReceiptsArray(list, mode, isBusiness) {
    const copy = [...(list || [])];
    const getDate = (r) => isBusiness
        ? getDateTimestamp(r.purchase_date, r.created_at)
        : getDateTimestamp(r.display_date, r.created_at);
    const getAmount = (r) => {
        if (isBusiness) {
            return toComparableEur(getEffectiveBusinessAmount(r), r.currency);
        }
        const val = parseFloat(r.display_amount);
        return toComparableEur(Number.isFinite(val) && val > 0 ? val : null, r.display_currency || r.currency);
    };

    copy.sort((a, b) => {
        if (mode === 'oldest') {
            return getDate(a) - getDate(b);
        }
        if (mode === 'price_desc' || mode === 'price_asc') {
            const pa = getAmount(a);
            const pb = getAmount(b);
            if (pa === null && pb === null) return getDate(b) - getDate(a);
            if (pa === null) return 1;
            if (pb === null) return -1;
            if (pa !== pb) return mode === 'price_desc' ? pb - pa : pa - pb;
            return getDate(b) - getDate(a);
        }
        return getDate(b) - getDate(a);
    });
    return copy;
}

const MAX_RECEIPT_ATTACHMENTS = 3;

function getReceiptAttachments(r) {
    if (Array.isArray(r?.attachments) && r.attachments.length > 0) {
        return r.attachments
            .filter(a => a && (a.path || a.url))
            .slice(0, MAX_RECEIPT_ATTACHMENTS);
    }
    if (r?.file_path || r?.file_url) {
        return [{
            path: r.file_path || '',
            url: r.file_url || '',
            type: r.file_type || '',
            name: r.receipt_name || r.display_name || 'receipt',
        }];
    }
    return [];
}

let attViewerInitialized = false;
let attViewerItems = [];
let attViewerIdx = 0;
let attViewerReceiptName = 'receipt';

function getSafeReceiptUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    try {
        const parsed = new URL(rawUrl, window.location.origin);
        if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && parsed.origin === window.location.origin)) {
            return parsed.href;
        }
    } catch (_) { }
    return '';
}

let attViewerRequest = 0;
let attViewerRenderSeq = 0;
let attViewerLoading = false;
let attViewerLastContext = null;
const attViewerActiveDownloads = new Set();
let attViewerDlOrigHtml = '';

function getAttDownloadKey(att, idx) {
    const recId = attViewerLastContext?.receipt?.id || attViewerReceiptName || '';
    return `${recId}:${att?.path || att?.url || idx}`;
}

function setAttViewerActionState(openBtn, dlBtn, url, downloadKey = '') {
    const isDownloading = Boolean(downloadKey && attViewerActiveDownloads.has(downloadKey));
    if (openBtn) {
        if (url) {
            openBtn.href = url;
            openBtn.removeAttribute('aria-disabled');
        } else {
            openBtn.removeAttribute('href');
            openBtn.setAttribute('aria-disabled', 'true');
        }
    }
    if (dlBtn) {
        if (!attViewerDlOrigHtml && !dlBtn.querySelector('.fa-circle-notch')) {
            attViewerDlOrigHtml = dlBtn.innerHTML;
        }
        dlBtn.disabled = !url || isDownloading;
        dlBtn.innerHTML = isDownloading
            ? '<i class="fa-solid fa-circle-notch fa-spin" aria-hidden="true"></i>'
            : (attViewerDlOrigHtml || dlBtn.innerHTML);
    }
}

function syncCurrentAttDownloadBtn() {
    const openBtn = document.getElementById('att-viewer-open-btn');
    const dlBtn = document.getElementById('att-viewer-download-btn');
    const stage = document.getElementById('att-viewer-stage');
    if (!dlBtn) return;
    if (!attViewerItems.length) {
        setAttViewerActionState(openBtn, dlBtn, '');
        return;
    }
    const current = attViewerItems[attViewerIdx] || attViewerItems[0];
    const hasStageError = Boolean(stage?.querySelector('.att-viewer-retry-btn'));
    const safeUrl = hasStageError ? '' : getSafeReceiptUrl(current?.url);
    setAttViewerActionState(openBtn, dlBtn, safeUrl, getAttDownloadKey(current, attViewerIdx));
}

function renderAttViewerError(stage, openBtn, dlBtn, targetIdx) {
    setAttViewerActionState(openBtn, dlBtn, '');
    const errMsg = window.t('load_error') || 'Load error. Please try again.';
    const retryLabel = window.t('ui_retry') || 'Try again';
    stage.innerHTML = `<div class="empty-state error" style="display:flex;flex-direction:column;align-items:center;gap:0.75rem;padding:2rem 1rem;text-align:center;">
        <p style="margin:0;">${escapeHtml(errMsg)}</p>
        <button type="button" class="btn btn-outline btn-sm att-viewer-retry-btn">
            <i class="fa-solid fa-rotate-right" aria-hidden="true"></i>
            <span>${escapeHtml(retryLabel)}</span>
        </button>
    </div>`;
    const retryBtn = stage.querySelector('.att-viewer-retry-btn');
    retryBtn?.addEventListener('click', () => {
        if (!attViewerLastContext) return;
        retryBtn.disabled = true;
        openAttachmentsViewer(
            attViewerLastContext.receipt,
            attViewerLastContext.attachments,
            attViewerLastContext.client,
            { initialIdx: targetIdx, forceResign: true }
        );
    }, { once: true });
}

function renderAttachmentsViewerState() {
    const stage = document.getElementById('att-viewer-stage');
    const thumbs = document.getElementById('att-viewer-thumbs');
    const counter = document.getElementById('att-viewer-counter');
    const openBtn = document.getElementById('att-viewer-open-btn');
    const dlBtn = document.getElementById('att-viewer-download-btn');
    if (!stage || !attViewerItems.length) return;

    const renderSeq = ++attViewerRenderSeq;
    const currentIdx = attViewerIdx;
    const current = attViewerItems[currentIdx] || attViewerItems[0];
    const safeCurrentUrl = getSafeReceiptUrl(current.url);
    const isPdf = current.type === 'application/pdf' || /\.pdf$/i.test(current.path || '');

    if (counter) counter.textContent = `${currentIdx + 1} / ${attViewerItems.length}`;
    setAttViewerActionState(openBtn, dlBtn, safeCurrentUrl, getAttDownloadKey(current, currentIdx));

    if (attViewerLoading && !safeCurrentUrl) {
        stage.innerHTML = `<div class="att-viewer-img-loader" aria-hidden="true"></div>`;
    } else if (!safeCurrentUrl) {
        renderAttViewerError(stage, openBtn, dlBtn, currentIdx);
    } else if (isPdf) {
        const hint = window.t('attachments_pdf_hint');
        stage.innerHTML = `
            <div class="att-viewer-pdf-box">
                <i class="fa-solid fa-file-pdf" aria-hidden="true"></i>
                <strong>${escapeHtml(current.name || 'document.pdf')}</strong>
                <span>${escapeHtml(hint)}</span>
            </div>`;
    } else {
        const loader = document.createElement('div');
        loader.className = 'att-viewer-img-loader';
        loader.setAttribute('aria-hidden', 'true');
        const img = document.createElement('img');
        img.alt = current.name || 'Receipt';
        img.addEventListener('load', () => {
            if (renderSeq !== attViewerRenderSeq) return;
            img.classList.add('is-loaded');
            loader.remove();
        }, { once: true });
        img.addEventListener('error', () => {
            if (renderSeq !== attViewerRenderSeq) return;
            loader.remove();
            renderAttViewerError(stage, openBtn, dlBtn, currentIdx);
        }, { once: true });
        img.src = safeCurrentUrl;
        stage.textContent = '';
        stage.append(loader, img);
        if (img.complete && img.naturalWidth > 0) {
            img.classList.add('is-loaded');
            loader.remove();
        }
    }

    if (thumbs) {
        thumbs.classList.toggle('is-single', attViewerItems.length <= 1);
        const focusedThumb = thumbs.contains(document.activeElement)
            ? document.activeElement.closest('[data-att-idx]')
            : null;
        const focusedIdx = focusedThumb ? parseInt(focusedThumb.dataset.attIdx, 10) : -1;
        thumbs.innerHTML = attViewerItems.map((att, idx) => {
            const pdf = att.type === 'application/pdf' || /\.pdf$/i.test(att.path || '');
            const safeThumbUrl = getSafeReceiptUrl(att.url);
            return `<button type="button" class="att-viewer-thumb${idx === attViewerIdx ? ' active' : ''}" data-att-idx="${idx}" aria-label="${idx + 1}">
                ${pdf ? '<i class="fa-solid fa-file-pdf"></i>' : safeThumbUrl ? `<img src="${escapeHtml(safeThumbUrl)}" alt="">` : '<i class="fa-solid fa-image"></i>'}
            </button>`;
        }).join('');
        if (!Number.isNaN(focusedIdx) && focusedIdx >= 0 && focusedIdx < attViewerItems.length) {
            thumbs.querySelector(`[data-att-idx="${focusedIdx}"]`)?.focus({ preventScroll: true });
        }
    }
}

async function ensureFreshAttachmentUrl(att, client, receipt, { force = false } = {}) {
    if (!att) return '';
    const signedAt = Number(att.signed_at || receipt?._signedAt || 0);
    const isExpiring = !signedAt || (Date.now() - signedAt > (SIGNED_URL_TTL - 300) * 1000);
    if (att.path && client && (force || !att.url || isExpiring)) {
        const { data, error } = await client.storage
            .from('receipts')
            .createSignedUrl(att.path, SIGNED_URL_TTL);
        if (!error && data?.signedUrl) {
            const now = Date.now();
            att.url = data.signedUrl;
            att.signed_at = now;
            if (Array.isArray(receipt?.attachments)) {
                receipt.attachments = receipt.attachments.map(a =>
                    a?.path === att.path ? { ...a, url: data.signedUrl, signed_at: now } : a
                );
            }
            if (receipt?.file_path === att.path) {
                receipt.file_url = data.signedUrl;
                receipt._signedAt = now;
            }
            return data.signedUrl;
        }
        return '';
    }
    return att.url || '';
}

function closeAttachmentsViewer({ clearState = false } = {}) {
    const modal = document.getElementById('attachments-viewer-modal');
    ++attViewerRequest;
    ++attViewerRenderSeq;
    if (clearState) {
        attViewerItems = [];
        attViewerIdx = 0;
        attViewerLoading = false;
        attViewerReceiptName = 'receipt';
        attViewerLastContext = null;
        const stage = document.getElementById('att-viewer-stage');
        const thumbs = document.getElementById('att-viewer-thumbs');
        const counter = document.getElementById('att-viewer-counter');
        const openBtn = document.getElementById('att-viewer-open-btn');
        const dlBtn = document.getElementById('att-viewer-download-btn');
        if (stage) stage.textContent = '';
        if (thumbs) thumbs.textContent = '';
        if (counter) counter.textContent = '';
        setAttViewerActionState(openBtn, dlBtn, '');
    }
    if (!modal) return;
    modal.classList.remove('active');
    modal.setAttribute('aria-hidden', 'true');
    modal.removeAttribute('aria-busy');
    syncModalOpenClass();
}

function closeAttachmentsViewerForReceipt(receiptId) {
    if (!receiptId || !attViewerLastContext?.receipt) return;
    if (String(attViewerLastContext.receipt.id) === String(receiptId)) {
        closeAttachmentsViewer({ clearState: true });
    }
}

function initAttachmentsViewer() {
    if (attViewerInitialized) return;
    attViewerInitialized = true;
    const modal = document.getElementById('attachments-viewer-modal');
    const closeBtn = document.getElementById('close-att-viewer');
    const thumbs = document.getElementById('att-viewer-thumbs');
    const dlBtn = document.getElementById('att-viewer-download-btn');
    if (!modal) return;

    const close = () => closeAttachmentsViewer({ clearState: true });
    attachModalA11y(modal, { mode: 'active', onClose: close });
    closeBtn?.addEventListener('click', close);
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });

    thumbs?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-att-idx]');
        if (!btn) return;
        const idx = parseInt(btn.dataset.attIdx, 10);
        if (!isNaN(idx) && idx >= 0 && idx < attViewerItems.length) {
            attViewerIdx = idx;
            renderAttachmentsViewerState();
        }
    });

    if (dlBtn && !attViewerDlOrigHtml) {
        attViewerDlOrigHtml = dlBtn.innerHTML;
    }

    dlBtn?.addEventListener('click', async () => {
        const downloadIdx = attViewerIdx;
        const downloadReceiptName = attViewerReceiptName;
        const cur = attViewerItems[downloadIdx];
        const ctxReceipt = attViewerLastContext?.receipt || null;
        const ctxClient = attViewerLastContext?.client || currentClient;
        if (!cur) {
            showToast(window.t('load_error') || 'Load error', 'error');
            return;
        }
        const downloadKey = getAttDownloadKey(cur, downloadIdx);
        if (attViewerActiveDownloads.has(downloadKey)) return;
        attViewerActiveDownloads.add(downloadKey);
        syncCurrentAttDownloadBtn();
        try {
            let rawUrl = await ensureFreshAttachmentUrl(cur, ctxClient, ctxReceipt);
            let safeUrl = getSafeReceiptUrl(rawUrl);
            if (!safeUrl) throw new Error('Invalid or missing receipt URL');
            if (attViewerItems[attViewerIdx] === cur) {
                const openBtn = document.getElementById('att-viewer-open-btn');
                if (openBtn) openBtn.href = safeUrl;
            }
            if (isTelegramMiniApp()) {
                const fileName = buildDownloadFilename(`${downloadReceiptName}-${downloadIdx + 1}`, cur.type, cur.path, '');
                if (downloadFileInMiniApp(safeUrl, fileName)) return;
            }
            let res = await fetch(safeUrl);
            if ((res.status === 401 || res.status === 403) && cur.path && ctxClient) {
                rawUrl = await ensureFreshAttachmentUrl(cur, ctxClient, ctxReceipt, { force: true });
                safeUrl = getSafeReceiptUrl(rawUrl);
                if (!safeUrl) throw new Error('Download failed');
                res = await fetch(safeUrl);
            }
            if (!res.ok) throw new Error('Download failed');
            const blob = await res.blob();
            const blobUrl = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = blobUrl;
            a.download = buildDownloadFilename(`${downloadReceiptName}-${downloadIdx + 1}`, cur.type, cur.path, blob.type);
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);
        } catch (err) {
            logError('receipts:viewerDownload', err);
            showToast(window.t('receipt_msg_download'), 'error');
        } finally {
            attViewerActiveDownloads.delete(downloadKey);
            syncCurrentAttDownloadBtn();
        }
    });
}

export async function openPersonalReceiptViewer(receipt, client) {
    if (!receipt) return;
    const atts = getReceiptAttachments(receipt);
    if (!atts.length) throw new Error('Missing receipt attachments');
    await openAttachmentsViewer(receipt, atts, client || currentClient);
}

async function openAttachmentsViewer(receipt, attachments, client, { initialIdx = 0, forceResign = false } = {}) {
    initAttachmentsViewer();
    const modal = document.getElementById('attachments-viewer-modal');
    const titleEl = document.getElementById('att-viewer-title');
    if (!modal || !attachments?.length) return;

    // Ensure fresh signed URLs for all attachments (re-sign if missing or near/past TTL)
    const now = Date.now();
    const maxAgeMs = (SIGNED_URL_TTL - 300) * 1000;
    const clampedIdx = Math.max(0, Math.min(attachments.length - 1, Number(initialIdx) || 0));
    const pathsNeedingSign = [...new Set(attachments
        .filter((a, idx) => {
            if (!a.path) return false;
            if (forceResign && idx === clampedIdx) return true;
            if (!a.url) return true;
            const signedAt = Number(a.signed_at || receipt?._signedAt || 0);
            return !signedAt || (now - signedAt > maxAgeMs);
        })
        .map(a => a.path))];
    const hydrated = attachments.map(a => ({ ...a }));
    const request = ++attViewerRequest;
    const needsSigning = pathsNeedingSign.length > 0 && client;
    const pendingPaths = new Set(pathsNeedingSign);
    attViewerItems = needsSigning
        ? hydrated.map(a => pendingPaths.has(a.path) ? { ...a, url: '' } : a)
        : hydrated;
    attViewerLastContext = { receipt, attachments, client };
    attViewerLoading = Boolean(needsSigning);
    attViewerIdx = clampedIdx;
    attViewerReceiptName = receipt?.display_name || receipt?.receipt_name || 'receipt';
    if (titleEl) titleEl.textContent = attViewerReceiptName;
    renderAttachmentsViewerState();
    modal.classList.add('active');
    modal.setAttribute('aria-hidden', 'false');
    document.documentElement.classList.add('modal-open');

    if (needsSigning) {
        modal.setAttribute('aria-busy', 'true');
        const bucket = client.storage.from('receipts');
        const map = new Map();
        if (navigator.onLine !== false) {
            try {
                const { data } = await bucket.createSignedUrls(pathsNeedingSign, SIGNED_URL_TTL);
                if (Array.isArray(data)) {
                    data.forEach((d, i) => { if (d?.signedUrl && !d.error) map.set(d.path || pathsNeedingSign[i], d.signedUrl); });
                }
            } catch (_) { }
            if (request !== attViewerRequest) return;

            const missingPaths = pathsNeedingSign.filter(path => !map.has(path));
            await Promise.all(missingPaths.map(async path => {
                try {
                    const { data, error } = await bucket.createSignedUrl(path, SIGNED_URL_TTL);
                    if (!error && data?.signedUrl) map.set(path, data.signedUrl);
                } catch (_) { }
            }));
            if (request !== attViewerRequest) return;
        }

        const signedAt = Date.now();
        const signedAttachment = a => a?.path && map.has(a.path)
            ? { ...a, url: map.get(a.path), signed_at: signedAt }
            : a;
        if (Array.isArray(receipt?.attachments)) receipt.attachments = receipt.attachments.map(signedAttachment);
        if (receipt?.file_path && map.has(receipt.file_path)) {
            receipt.file_url = map.get(receipt.file_path);
            receipt._signedAt = signedAt;
        }
        attViewerLoading = false;
        attViewerItems = hydrated.map(signedAttachment);
        renderAttachmentsViewerState();
    }
    modal.removeAttribute('aria-busy');
}

let personalPage = null;
let businessPage = null;
let receiptRequest = null;
let receiptSnapshot = null;
let lastReceiptSync = 0;
let receiptQueryPending = false;
let renderedFeedHtml = null;
let renderedReceiptCounts = null;
const invalidatedPersonalReceiptIds = new Set();
const deletedPersonalReceiptIds = new Set();

function stripReceiptFileLinks(receipt) {
    const { _signedAt, ...record } = receipt;
    const isSigned = url => typeof url === 'string' && url.includes('/storage/v1/object/sign/');
    if (record.file_path || isSigned(record.file_url)) delete record.file_url;
    if (Array.isArray(record.attachments)) {
        record.attachments = record.attachments.filter(a => a && typeof a === 'object').map(({ signed_at, ...attachment }) => {
            if (attachment.path || isSigned(attachment.url)) delete attachment.url;
            return attachment;
        });
    }
    return record;
}

function displaySavedReceipts(snapshot, client, userId, showNotice) {
    const data = snapshot?.payload;
    if (!data || (!Array.isArray(data.businessReceipts) && !Array.isArray(data.personalReceipts))) return false;
    const business = Array.isArray(data.businessReceipts) ? data.businessReceipts : [];
    const personal = filterDeletedReceipts(
        Array.isArray(data.personalReceipts) ? data.personalReceipts : [],
        deletedPersonalReceiptIds
    );
    if (!showNotice && !business.length && !personal.length) return false;
    receiptSnapshot = { savedAt: data.syncedAt || snapshot.savedAt, showNotice };
    businessPage = data.businessSummary || null;
    personalPage = deletedPersonalReceiptIds.size > 0 ? null : (data.personalSummary || null);
    lastBusinessReceipts = business;
    lastPersonalReceipts = personal.map(r => normalizePersonalReceipt(stripReceiptFileLinks(r)));
    receiptsLoaded = true;
    renderSplitReceipts(lastBusinessReceipts, lastPersonalReceipts, client, userId);
    return true;
}

async function requestReceiptPage(client, kind, signal, cursor = null) {
    const rpc = kind === 'business' ? 'buyer_receipt_page' : 'personal_receipt_page_v2';
    const { data, error } = await client.rpc(rpc, {
        p_search: currentReceiptsSearch,
        p_sort: currentReceiptsSort,
        p_tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
        p_cursor: cursor,
    }).abortSignal(signal);
    if (error || !Array.isArray(data?.rows) || !Array.isArray(data.months)) throw error || new Error('Invalid receipt page');
    const { rows, ...meta } = data;
    const tail = rows[rows.length - 1];
    if (meta.more && !tail) throw new Error('Missing receipt cursor');
    const next = tail && meta.more
        ? { missing: tail.missing, price: tail.price, stamp: tail.stamp, id: tail.id }
        : null;
    return { ...meta, next, records: rows.map(row => kind === 'business' ? row.receipt : normalizePersonalReceipt(row.receipt)) };
}

async function invalidateSavedReceipt(userId, receiptId, { deleted = false } = {}) {
    // Don't let a read started before the mutation overwrite the cache after it.
    if (receiptId != null) {
        const idKey = String(receiptId);
        invalidatedPersonalReceiptIds.add(idKey);
        if (deleted) {
            deletedPersonalReceiptIds.add(idKey);
            personalPage = null;
        }
    }
    ++loadReceiptsSeq;
    receiptRequest?.abort();
    receiptQueryPending = false;
    await invalidatePersonalReceipt(userId, receiptId);
}

async function applyConfirmedPersonalReceipt(userId, client, confirmedReceipt, { keepFreshRevision = false } = {}) {
    if (!confirmedReceipt || confirmedReceipt.id == null) return;
    const idKey = String(confirmedReceipt.id);
    const normalized = normalizePersonalReceipt(confirmedReceipt);
    if (keepFreshRevision) {
        invalidatedPersonalReceiptIds.delete(idKey);
    } else {
        invalidatedPersonalReceiptIds.add(idKey);
        ++loadReceiptsSeq;
        receiptRequest?.abort();
        receiptQueryPending = false;
    }
    lastPersonalReceipts = upsertReceiptInList(lastPersonalReceipts, normalized);
    await upsertPersonalReceiptSnapshot(userId, stripReceiptFileLinks(normalized));
    if (!keepFreshRevision) {
        closeAttachmentsViewerForReceipt(idKey);
    }
    if (receiptsLoaded && document.getElementById('receipts-feed-root')) {
        renderSplitReceipts(lastBusinessReceipts, lastPersonalReceipts, client || currentClient, userId, { preservePosition: true });
    } else if (typeof refreshOpenReceipt === 'function') {
        refreshOpenReceipt();
    }
}

function cacheReceiptPages(userId) {
    if (currentReceiptsSearch || currentReceiptsSort !== 'newest' || receiptSnapshot || currentUserId !== userId) return;
    const summary = page => page && { total: page.total, months: page.months };
    saveOfflineSnapshot(userId, 'receipts_split', {
        businessReceipts: lastBusinessReceipts,
        personalReceipts: lastPersonalReceipts.map(stripReceiptFileLinks),
        businessSummary: summary(businessPage),
        personalSummary: summary(personalPage),
        syncedAt: lastReceiptSync,
    });
}

// A mixed feed needs a sorted prefix of both sources before slicing the merged list.
function readReceiptPrefix(client, kind, target, signal, page = null, records = []) {
    return readCursorPrefix(cursor => requestReceiptPage(client, kind, signal, cursor), target, page, records);
}

function needsReceiptPage(tab, target = Infinity) {
    return (tab !== 'business' && personalPage?.next && lastPersonalReceipts.length < target)
        || (tab !== 'personal' && businessPage?.next && lastBusinessReceipts.length < target);
}

async function extendReceiptFeed(client, userId, tab, target) {
    if (receiptQueryPending) return false;
    if (!needsReceiptPage(tab, target)) return true;
    const seq = loadReceiptsSeq;
    const signal = receiptRequest.signal;
    receiptQueryPending = true;
    try {
        const [personal, business] = await Promise.all([
            tab !== 'business' && readReceiptPrefix(client, 'personal', target, signal, personalPage, lastPersonalReceipts),
            tab !== 'personal' && readReceiptPrefix(client, 'business', target, signal, businessPage, lastBusinessReceipts),
        ]);
        if (seq !== loadReceiptsSeq || tab !== currentReceiptsTab) return false;
        if (personal) {
            personalPage = personal.page;
            lastPersonalReceipts = personal.records;
        }
        if (business) {
            businessPage = business.page;
            prefetchBuyerShopInfo(client, business.records.slice(lastBusinessReceipts.length));
            lastBusinessReceipts = business.records;
        }
        cacheReceiptPages(userId);
        return true;
    } finally {
        if (seq === loadReceiptsSeq) receiptQueryPending = false;
    }
}

function renderReceiptsLoadError(feedEl, onRetry) {
    if (!feedEl) return;
    const msg = window.t('load_error') || 'Load error. Please try again.';
    const retryLabel = window.t('ui_retry') || 'Try again';
    feedEl.innerHTML = `<div class="empty-state error" style="display:flex;flex-direction:column;align-items:center;gap:0.75rem;">
        <p style="margin:0;">${escapeHtml(msg)}</p>
        <button type="button" class="btn btn-outline btn-sm receipts-retry-btn">
            <i class="fa-solid fa-rotate-right" aria-hidden="true"></i>
            <span>${escapeHtml(retryLabel)}</span>
        </button>
    </div>`;
    const retryBtn = feedEl.querySelector('.receipts-retry-btn');
    retryBtn?.addEventListener('click', () => {
        retryBtn.disabled = true;
        onRetry();
    }, { once: true });
}

let receiptsLoadFailed = false;

async function refreshReceiptQuery() {
    visibleReceiptsFeedLimit = RECEIPTS_PAGE_SIZE;
    if ((!receiptsLoaded && !receiptQueryPending && !receiptsLoadFailed) || !currentClient || !currentUserId) return;
    if (receiptSnapshot && navigator.onLine === false) {
        ++loadReceiptsSeq;
        receiptRequest?.abort();
        receiptQueryPending = false;
        if (currentReceiptsSearch) receiptSnapshot = { ...receiptSnapshot, showNotice: true };
        renderSplitReceipts(lastBusinessReceipts, lastPersonalReceipts, currentClient, currentUserId);
        return;
    }
    await loadAllReceipts(currentUserEmail, currentUserId, currentClient, { silent: receiptsLoaded });
}

let loadReceiptsSeq = 0;

async function loadAllReceipts(userEmail, userId, client, { silent = false, savedFeed = null } = {}) {
    if (!userId || currentUserId !== userId) return;
    receiptsLoadFailed = false;
    const seq = ++loadReceiptsSeq;
    const feedRoot = document.getElementById('receipts-feed-root');
    if (!feedRoot) return;

    if (!silent) {
        renderedFeedHtml = null;
        const lang = getLang();
        const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
        const phrases = [
            t.loading_receipts || 'Загружаем чеки…',
            t.loading_signatures || 'Проверяем подписи…',
            t.loading_items_update || 'Обновляем статусы…'
        ];
        feedRoot.innerHTML = '<div class="rotating-loader"></div>';
        const loaderEl = feedRoot.querySelector('.rotating-loader');
        if (loaderEl && typeof RotatingTextLoader !== 'undefined') {
            new RotatingTextLoader(loaderEl, phrases, { interval: 800 });
        }
    }

    try {
        receiptQueryPending = true;
        receiptRequest?.abort();
        receiptRequest = new AbortController();
        if (navigator.onLine === false) throw new Error('Offline');
        const { signal } = receiptRequest;
        if (savedFeed) {
            savedFeed.then(snapshot => {
                if (seq !== loadReceiptsSeq || signal.aborted || !receiptQueryPending || currentReceiptsSearch) return;
                displaySavedReceipts(snapshot, client, userId, false);
            }).catch(error => logError('receipts:savedFeed', error));
        }
        const [business, personal] = await Promise.all([
            readReceiptPrefix(client, 'business', visibleReceiptsFeedLimit, signal),
            readReceiptPrefix(client, 'personal', visibleReceiptsFeedLimit, signal),
        ]);
        if (seq !== loadReceiptsSeq) return;
        personalPage = personal.page;
        businessPage = business.page;
        lastReceiptSync = Date.now();
        receiptQueryPending = false;
        receiptSnapshot = null;
        const pendingPatchIds = (currentReceiptsSearch || currentReceiptsSort !== 'newest')
            ? new Set(invalidatedPersonalReceiptIds)
            : null;
        invalidatedPersonalReceiptIds.clear();
        lastBusinessReceipts = business.records;
        prefetchBuyerShopInfo(client, lastBusinessReceipts);
        lastPersonalReceipts = personal.records;
        if (pendingPatchIds && pendingPatchIds.size > 0) {
            for (const rec of lastPersonalReceipts) {
                if (pendingPatchIds.has(String(rec.id))) {
                    void upsertPersonalReceiptSnapshot(userId, stripReceiptFileLinks(rec));
                }
            }
        }
        const viewerRecId = attViewerLastContext?.receipt?.id != null
            ? String(attViewerLastContext.receipt.id)
            : null;
        const viewerAction = resolveAttachmentsViewerSyncAction({
            viewerReceiptId: viewerRecId,
            loadedPersonalReceipts: lastPersonalReceipts,
            hasSearch: Boolean(currentReceiptsSearch),
            hasNextPage: Boolean(personalPage?.next),
            isOfflineOrError: false,
        });
        if (viewerAction === 'close') {
            closeAttachmentsViewer({ clearState: true });
        } else if (viewerAction === 'verify_single' && viewerRecId) {
            fetchSingleReceipt(client, userId, userEmail, viewerRecId, 'personal')
                .then(({ data, error }) => {
                    if (seq !== loadReceiptsSeq || error || data) return;
                    closeAttachmentsViewerForReceipt(viewerRecId);
                    if (activeBuyerReceiptInspector?.kind === 'personal' && activeBuyerReceiptInspector.id === viewerRecId) {
                        closeBuyerReceiptInspector({ historyAction: 'replace' });
                    }
                    void invalidatePersonalReceipt(userId, viewerRecId);
                })
                .catch((verifyErr) => logError('receipts:verifyDeletedViewer', verifyErr));
        }
        receiptsLoaded = true;
        cacheReceiptPages(userId);

        renderSplitReceipts(lastBusinessReceipts, lastPersonalReceipts, client, userId, { preservePosition: true });

        if (unresolvedHighlightId && isReceiptsViewActive() && !activeBuyerReceiptInspector) {
            const urlHighlight = new URLSearchParams(window.location.search).get('highlight');
            if (urlHighlight && String(urlHighlight) === String(unresolvedHighlightId)) {
                const retryId = unresolvedHighlightId;
                unresolvedHighlightId = null;
                void focusAndHighlightReceiptCard(retryId);
            } else {
                unresolvedHighlightId = null;
            }
        }

    } catch (e) {
        if (seq !== loadReceiptsSeq) return;
        const snap = await (savedFeed || loadOfflineSnapshot(userId, 'receipts_split'));
        if (seq !== loadReceiptsSeq) return;
        if (displaySavedReceipts(snap, client, userId, true)) return;
        if (silent && receiptsLoaded) {
            logError('receipts:load', e);
            receiptSnapshot = { savedAt: lastReceiptSync || Date.now(), showNotice: true };
            renderSplitReceipts(lastBusinessReceipts, lastPersonalReceipts, client, userId, { preservePosition: true });
            return;
        }
        logError('receipts:load', e);
        receiptsLoadFailed = true;
        renderReceiptsLoadError(feedRoot, () => {
            loadAllReceipts(userEmail, userId, client, { silent: false });
        });
        renderedFeedHtml = null;
    } finally {
        if (seq === loadReceiptsSeq) receiptQueryPending = false;
    }
}

function getStoreAvatarTone(name) {
    const clean = String(name || '').trim().toLowerCase();
    if (!clean) return 0;
    let hash = 0;
    for (let i = 0; i < clean.length; i++) {
        hash = ((hash << 5) - hash) + clean.charCodeAt(i);
        hash |= 0;
    }
    return Math.abs(hash) % 6;
}

function getStoreInitials(name) {
    const clean = String(name || '').trim();
    if (!clean) return '';
    const words = clean.split(/[\s\-_/]+/).filter(Boolean);
    if (words.length >= 2) {
        return (words[0][0] + words[1][0]).toUpperCase();
    }
    return clean.slice(0, 2).toUpperCase();
}

const FEED_DAY_GROUP_LABELS = {
    today: { en: 'Today', ru: 'Сегодня', et: 'Täna', de: 'Heute', fr: 'Aujourd’hui', es: 'Hoy' },
    yesterday: { en: 'Yesterday', ru: 'Вчера', et: 'Eile', de: 'Gestern', fr: 'Hier', es: 'Ayer' },
};

function getFeedGroupKey(dateMs) {
    if (!dateMs) return 'nodate';
    const dt = new Date(dateMs);
    if (Number.isNaN(dt.getTime())) return 'nodate';
    const now = new Date();
    const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startYesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime();
    const dayStart = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime();
    if (dayStart === startToday) return 'today';
    if (dayStart === startYesterday) return 'yesterday';
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
}

function getUnifiedFilteredReceipts(tab = currentReceiptsTab) {
    const entries = [];
    const includeBiz = tab === 'all' || tab === 'business';
    const includePers = tab === 'all' || tab === 'personal';

    if (includeBiz) {
        (lastBusinessReceipts || []).forEach((r) => {
            if ((!businessPage || receiptSnapshot) && currentReceiptsSearch && !matchesBusinessReceiptSearch(r)) return;
            const dateMs = getDateTimestamp(r.purchase_date, r.created_at);
            const monthKey = getFeedGroupKey(dateMs);
            entries.push({
                kind: 'business',
                id: String(r.id),
                receipt: r,
                dateMs,
                amount: getEffectiveBusinessAmount(r),
                currency: r.currency || 'EUR',
                monthKey,
            });
        });
    }

    if (includePers) {
        (lastPersonalReceipts || []).forEach((r) => {
            if ((!personalPage || receiptSnapshot) && currentReceiptsSearch && !matchesPersonalReceiptSearch(r)) return;
            const dateMs = getDateTimestamp(r.display_date, r.created_at);
            const monthKey = getFeedGroupKey(dateMs);
            const rawVal = parseFloat(r.display_amount);
            const amount = Number.isFinite(rawVal) && rawVal > 0 ? rawVal : null;
            entries.push({
                kind: 'personal',
                id: String(r.id),
                receipt: r,
                dateMs,
                amount,
                currency: r.display_currency || r.currency || userDefaultCurrency || 'EUR',
                monthKey,
            });
        });
    }

    const mode = currentReceiptsSort;
    entries.sort((a, b) => {
        if (mode === 'oldest') return a.dateMs - b.dateMs;
        if (mode === 'price_desc' || mode === 'price_asc') {
            const pa = toComparableEur(a.amount, a.currency);
            const pb = toComparableEur(b.amount, b.currency);
            if (pa === null && pb === null) return b.dateMs - a.dateMs;
            if (pa === null) return 1;
            if (pb === null) return -1;
            if (pa !== pb) return mode === 'price_desc' ? pb - pa : pa - pb;
            return b.dateMs - a.dateMs;
        }
        return b.dateMs - a.dateMs;
    });

    return entries;
}

function formatMonthTotalSummary(entries, lang) {
    const sums = new Map();
    entries.forEach((e) => {
        if (e.amount === null || !Number.isFinite(e.amount) || e.amount <= 0) return;
        const cur = e.currency || 'EUR';
        sums.set(cur, (sums.get(cur) || 0) + e.amount);
    });
    if (sums.size === 0) return '';
    return Array.from(sums.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([cur, total]) => (window.formatCurrency ? window.formatCurrency(total, cur, lang) : `${total.toFixed(2)} ${cur}`))
        .join(', ');
}

function formatMonthHeading(monthKey, lang) {
    if (!monthKey || monthKey === 'nodate') {
        return window.t('pass_label_no_date');
    }
    if (FEED_DAY_GROUP_LABELS[monthKey]) {
        return FEED_DAY_GROUP_LABELS[monthKey][lang] || FEED_DAY_GROUP_LABELS[monthKey].en;
    }
    const [y, m] = monthKey.split('-').map(Number);
    const dt = new Date(y, (m || 1) - 1, 1);
    const locale = (window.getValuonLocale ? window.getValuonLocale(lang) : (lang === 'ru' ? 'ru-RU' : 'en-US'));
    const raw = dt.toLocaleDateString(locale, { month: 'long', year: 'numeric' });
    return raw.charAt(0).toUpperCase() + raw.slice(1);
}

function formatEntryDateOrTime(entry, locale) {
    if (entry.monthKey === 'today' || entry.monthKey === 'yesterday') {
        const createdRaw = entry.receipt?.created_at;
        if (createdRaw) {
            const cdt = new Date(createdRaw);
            if (!Number.isNaN(cdt.getTime())) {
                return cdt.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
            }
        }
        return '';
    }
    return entry.dateMs
        ? new Date(entry.dateMs).toLocaleDateString(locale, { month: 'short', day: 'numeric' })
        : '';
}

function renderAppleTransactionRow(entry, t, lang) {
    const r = entry.receipt;
    const isRu = lang === 'ru';
    const locale = (window.getValuonLocale ? window.getValuonLocale(lang) : (isRu ? 'ru-RU' : 'en-US'));
    const shortDate = formatEntryDateOrTime(entry, locale);

    if (entry.kind === 'business') {
        const shopName = r.shop_name || (window.t('pass_label_partner_store'));
        const initials = getStoreInitials(shopName) || 'V';
        const lineItems = Array.isArray(r.receipt_items) ? r.receipt_items : [];
        const firstItemName = lineItems[0]?.item_name || '';
        const extraCnt = Math.max(0, lineItems.length - 1);
        const itemsSummary = firstItemName
            ? (extraCnt > 0 ? `${firstItemName} +${extraCnt}` : firstItemName)
            : (r.receipt_number ? `#RCP-${r.receipt_number}` : '');
        const subText = [shortDate, itemsSummary].filter(Boolean).join(', ');

        const lc = String(r.lifecycle_status || 'active').toLowerCase();
        const isClosed = lc === 'voided' || lc === 'refunded';
        const isPartial = lc === 'partially_refunded';
        const gross = parseFloat(r.gross_total) || 0;
        const displayAmt = isPartial && entry.amount !== null ? entry.amount : gross;
        const amountStr = window.formatCurrency
            ? window.formatCurrency(displayAmt, r.currency || 'EUR', lang)
            : `${displayAmt.toFixed(2)} ${r.currency || 'EUR'}`;

        let badgeHtml = '';
        if (lc === 'voided') {
            badgeHtml = `<span class="apple-tx-badge is-danger">${escapeHtml(t.receipt_voided || (window.t('lifecycle_voided')))}</span>`;
        } else if (lc === 'refunded') {
            badgeHtml = `<span class="apple-tx-badge is-danger">${escapeHtml(t.receipt_refunded || (window.t('lifecycle_refunded')))}</span>`;
        } else if (isPartial) {
            badgeHtml = `<span class="apple-tx-badge is-warning">${escapeHtml(t.receipt_partial_refund || (window.t('pass_label_partial_refund')))}</span>`;
        }

        const toneIdx = getStoreAvatarTone(shopName);
        const shopIdStr = r.shop_id ? String(r.shop_id) : '';
        const cachedShop = shopIdStr ? buyerShopInfoCache.get(shopIdStr) : null;
        const logoPath = r.logo_path || cachedShop?.logo_path || '';
        const logoUrl = logoPath ? buildShopLogoUrl(logoPath, currentClient) : '';
        return `
            <div class="apple-tx-row receipt-doc-card${isClosed ? ' is-closed-receipt' : ''}" data-id="${escapeHtml(entry.id)}" data-receipt-id="${escapeHtml(entry.id)}" data-receipt-kind="business" role="button" tabindex="0">
                <div class="apple-tx-avatar is-business tone-${toneIdx}${logoUrl ? ' has-logo' : ''}"${shopIdStr ? ` data-shop-id="${escapeHtml(shopIdStr)}"` : ''} aria-hidden="true">
                    ${logoUrl ? `<img class="apple-tx-logo-img" src="${escapeHtml(logoUrl)}" alt="" loading="lazy" decoding="async" onerror="this.remove()">` : ''}
                    <span>${escapeHtml(initials)}</span>
                    ${!isClosed ? `<span class="apple-tx-verified-pin"><svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></span>` : ''}
                </div>
                <div class="apple-tx-main">
                    <div class="apple-tx-title">${escapeHtml(shopName)}</div>
                    ${subText ? `<div class="apple-tx-sub">${escapeHtml(subText)}</div>` : ''}
                </div>
                <div class="apple-tx-right">
                    <div class="apple-tx-amount${isClosed ? ' is-striked' : ''}">${escapeHtml(amountStr)}</div>
                    ${badgeHtml}
                </div>
                <i class="fa-solid fa-chevron-right apple-tx-chevron" aria-hidden="true"></i>
            </div>`;
    }

    // Personal uploaded receipt
    const storeName = (r.display_store || '').trim();
    const docName = (r.receipt_name || r.file_name || (window.t('pass_label_uploaded_receipt'))).trim();
    const linked = getLinkedItemsArray(r);
    const title = storeName || docName;
    const secondaryLabel = storeName
        ? (linked.length > 0 ? linked[0].name + (linked.length > 1 ? ` +${linked.length - 1}` : '') : (docName !== storeName ? docName : ''))
        : (linked.length > 0 ? linked[0].name + (linked.length > 1 ? ` +${linked.length - 1}` : '') : '');
    const subText = [shortDate, secondaryLabel].filter(Boolean).join(', ');

    const atts = getReceiptAttachments(r);
    const firstAtt = atts[0];
    const isPdf = (firstAtt?.type || r.file_type || '').includes('pdf') || (firstAtt?.path || r.file_path || '').toLowerCase().endsWith('.pdf');
    const fileTag = isPdf ? 'PDF' : (window.t('receipt_type_image'));
    const badgeText = atts.length > 1 ? `${fileTag} (${atts.length})` : fileTag;

    const initials = getStoreInitials(storeName);
    const toneIdx = getStoreAvatarTone(storeName);
    const avatarHtml = initials
        ? `<div class="apple-tx-avatar is-personal tone-${toneIdx}" aria-hidden="true"><span>${escapeHtml(initials)}</span></div>`
        : `<div class="apple-tx-avatar is-personal is-icon" aria-hidden="true"><i class="fa-solid ${isPdf ? 'fa-file-pdf' : 'fa-image'}"></i></div>`;

    const amountStr = entry.amount !== null
        ? (window.formatCurrency ? window.formatCurrency(entry.amount, entry.currency, lang) : `${entry.amount.toFixed(2)} ${entry.currency}`)
        : '—';

    return `
        <div class="apple-tx-row receipt-doc-card" data-id="${escapeHtml(entry.id)}" data-receipt-id="${escapeHtml(entry.id)}" data-receipt-kind="personal" role="button" tabindex="0">
            ${avatarHtml}
            <div class="apple-tx-main">
                <div class="apple-tx-title">${escapeHtml(title)}</div>
                ${subText ? `<div class="apple-tx-sub">${escapeHtml(subText)}</div>` : ''}
            </div>
            <div class="apple-tx-right">
                <div class="apple-tx-amount${entry.amount === null ? ' is-muted' : ''}">${escapeHtml(amountStr)}</div>
                <span class="apple-tx-badge is-personal">${escapeHtml(badgeText)}</span>
            </div>
            <i class="fa-solid fa-chevron-right apple-tx-chevron" aria-hidden="true"></i>
        </div>`;
}

function buildAppleFeedHTML(t, lang, entries) {
    if (entries.length === 0) {
        if (currentReceiptsSearch) return buildReceiptsSearchEmptyHTML(t);
        if (currentReceiptsTab === 'business') {
            return `
                <div class="empty-state-box">
                    <div class="empty-icon"><i class="fa-solid fa-store"></i></div>
                    <h3 data-i18n="no_business_receipts">${escapeHtml(window.t('no_business_receipts'))}</h3>
                    <p data-i18n="business_empty_desc">${escapeHtml(window.t('business_empty_desc'))}</p>
                </div>`;
        }
        return `
            <div class="empty-state-box">
                <div class="empty-icon"><i class="fa-solid fa-receipt"></i></div>
                <h3 data-i18n="no_personal_receipts">${escapeHtml(window.t('no_personal_receipts'))}</h3>
                <p data-i18n="personal_empty_desc">${escapeHtml(window.t('personal_empty_desc'))}</p>
                <button type="button" class="btn btn-primary empty-state-cta" id="empty-upload-receipt-btn">
                    <i class="fa-solid fa-upload" aria-hidden="true"></i>
                    <span data-i18n="btn_upload">${escapeHtml(t.btn_upload || (window.t('modal_upload_receipt')))}</span>
                </button>
            </div>`;
    }

    const visible = entries.slice(0, visibleReceiptsFeedLimit);
    const groupByMonth = currentReceiptsSort === 'newest' || currentReceiptsSort === 'oldest';

    let html = '';
    if (groupByMonth) {
        // Compute month totals across ALL matching entries in that month (not just sliced) so the month header is accurate
        const monthAllEntries = new Map();
        entries.forEach((e) => {
            if (!monthAllEntries.has(e.monthKey)) monthAllEntries.set(e.monthKey, []);
            monthAllEntries.get(e.monthKey).push(e);
        });

        const groups = [];
        let curGroup = null;
        visible.forEach((e) => {
            if (!curGroup || curGroup.monthKey !== e.monthKey) {
                curGroup = { monthKey: e.monthKey, items: [] };
                groups.push(curGroup);
            }
            curGroup.items.push(e);
        });

        html = groups.map((g) => {
            const heading = formatMonthHeading(g.monthKey, lang);
            const allInMonth = monthAllEntries.get(g.monthKey) || g.items;
            const useLocalTotals = Boolean(receiptSnapshot && currentReceiptsSearch);
            const totals = useLocalTotals ? [] : [
                ...(currentReceiptsTab !== 'business' ? personalPage?.months || [] : []),
                ...(currentReceiptsTab !== 'personal' ? businessPage?.months || [] : []),
            ].filter(m => m.month === g.monthKey);
            const others = useLocalTotals
                ? allInMonth
                : allInMonth.filter(e => e.kind === 'business' ? !businessPage : !personalPage);
            const monthCount = totals.reduce((n, m) => n + m.n, others.length);
            const monthTotal = formatMonthTotalSummary(others.concat(totals), lang);
            const activeCollapsedMonths = currentReceiptsSearch ? searchCollapsedReceiptMonths : collapsedReceiptMonths;
            const isCollapsed = activeCollapsedMonths.has(g.monthKey);
            return `
                <div class="apple-feed-group${isCollapsed ? ' is-collapsed' : ''}" data-month-key="${escapeHtml(g.monthKey)}">
                    <button type="button" class="apple-feed-group-head" data-toggle-month="${escapeHtml(g.monthKey)}" aria-expanded="${isCollapsed ? 'false' : 'true'}">
                        <span class="apple-feed-month-left">
                            <i class="fa-solid fa-chevron-down apple-feed-month-caret" aria-hidden="true"></i>
                            <span class="apple-feed-month">${escapeHtml(heading)}</span>
                            <span class="apple-feed-month-count">${monthCount}</span>
                        </span>
                        ${monthTotal ? `<span class="apple-feed-month-total">${escapeHtml(monthTotal)}</span>` : ''}
                    </button>
                    <div class="apple-feed-collapse">
                        <div class="apple-feed-collapse-inner">
                            <div class="apple-feed-list">
                                ${g.items.map((e) => renderAppleTransactionRow(e, t, lang)).join('')}
                            </div>
                        </div>
                    </div>
                </div>`;
        }).join('');
    } else {
        html = `
            <div class="apple-feed-group">
                <div class="apple-feed-list">
                    ${visible.map((e) => renderAppleTransactionRow(e, t, lang)).join('')}
                </div>
            </div>`;
    }

    const remaining = (currentReceiptsTab !== 'business' && personalPage?.next
        ? Math.max(1, personalPage.matched - lastPersonalReceipts.length) : 0)
        + (currentReceiptsTab !== 'personal' && businessPage?.next
            ? Math.max(1, businessPage.matched - lastBusinessReceipts.length) : 0);
    if (entries.length + remaining > visible.length) {
        html += buildReceiptsLoadMoreHtml(visible.length, entries.length + remaining, 'feed', t, lang);
    }
    return html;
}

function renderSplitReceipts(businessReceipts, personalReceipts, client, userId, opts = {}) {
    const businessCount = businessPage?.total ?? businessReceipts.length;
    const personalCount = personalPage?.total ?? personalReceipts.length;
    const lang = getLang();
    const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};

    const feedRoot = document.getElementById('receipts-feed-root');
    if (!feedRoot) return;

    const receiptRowKey = row => row.dataset.receiptKind + ':' + row.dataset.receiptId;
    const previous = Array.from(feedRoot.querySelectorAll('.apple-tx-row'));
    const anchor = opts.preservePosition && window.scrollY > 0
        ? previous.find(row => row.getClientRects().length && row.getBoundingClientRect().bottom > 0)
        : null;
    const anchorTop = anchor?.getBoundingClientRect().top;
    showSnapshotStatus(feedRoot, receiptSnapshot?.showNotice ? receiptSnapshot : null);
    const entries = getUnifiedFilteredReceipts(currentReceiptsTab);
    const html = buildAppleFeedHTML(t, lang, entries);
    const countsKey = `${personalCount}:${businessCount}`;
    const countsChanged = renderedReceiptCounts !== countsKey;
    renderedReceiptCounts = countsKey;
    const feedChanged = html !== renderedFeedHtml;
    if (feedChanged) {
        renderedFeedHtml = html;
        const previousRows = new Set(previous.map(receiptRowKey));
        feedRoot.innerHTML = html;
        feedRoot.querySelector('#empty-upload-receipt-btn')?.addEventListener('click', () => {
            document.getElementById('upload-receipt-btn')?.click();
        });
        const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
        let entering = 0;
        if (!reducedMotion) {
            for (const row of feedRoot.querySelectorAll('.apple-tx-row')) {
                if (previousRows.has(receiptRowKey(row))) continue;
                row.style.setProperty('--receipt-delay', Math.min(entering++, 7) * 28 + 'ms');
                row.classList.add('receipt-enter');
                const clearEnter = () => {
                    row.classList.remove('receipt-enter');
                    row.style.removeProperty('--receipt-delay');
                };
                row.addEventListener('animationend', clearEnter, { once: true });
                row.addEventListener('animationcancel', clearEnter, { once: true });
            }
        }
    }

    if (anchor) {
        const nextAnchor = Array.from(feedRoot.querySelectorAll('.apple-tx-row')).find(row => receiptRowKey(row) === receiptRowKey(anchor));
        if (nextAnchor?.getClientRects().length) {
            const offset = nextAnchor.getBoundingClientRect().top - anchorTop;
            if (Math.abs(offset) > 1) window.scrollBy({ top: offset, behavior: 'instant' });
        }
    }

    if (countsChanged) {
        const updateCount = (id, value) => {
            const el = document.getElementById(id);
            if (!el) return;
            if (opts.animateCounts === false) el.textContent = String(value);
            else requestAnimationFrame(() => {
                if (renderedReceiptCounts === countsKey) window.animateCount(el, value);
            });
        };
        updateCount('receipts-count-all', personalCount + businessCount);
        updateCount('receipts-count-business', businessCount);
        updateCount('receipts-count-personal', personalCount);
    }

    if (!feedChanged) {
        refreshOpenReceipt?.();
        return;
    }

    feedRoot.querySelectorAll('[data-toggle-month]').forEach((headBtn) => {
        headBtn.addEventListener('click', () => {
            const mKey = headBtn.dataset.toggleMonth;
            const groupEl = headBtn.closest('.apple-feed-group');
            if (!mKey || !groupEl) return;
            const willCollapse = !groupEl.classList.contains('is-collapsed');
            groupEl.classList.toggle('is-collapsed', willCollapse);
            headBtn.setAttribute('aria-expanded', willCollapse ? 'false' : 'true');
            const activeCollapsedMonths = currentReceiptsSearch ? searchCollapsedReceiptMonths : collapsedReceiptMonths;
            if (willCollapse) activeCollapsedMonths.add(mKey);
            else activeCollapsedMonths.delete(mKey);
        });
    });

    feedRoot.querySelector('[data-load-more-receipts="feed"]')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const seq = loadReceiptsSeq;
        const target = visibleReceiptsFeedLimit + RECEIPTS_PAGE_SIZE;
        const tab = currentReceiptsTab;
        btn.disabled = true;
        try {
            if (!await extendReceiptFeed(client, userId, tab, target)) return;
            if (seq !== loadReceiptsSeq || tab !== currentReceiptsTab) return;
            visibleReceiptsFeedLimit = target;
        } catch (error) {
            if (seq !== loadReceiptsSeq) return;
            logError('receipts:nextPage', error);
            showToast(t.receipt_page_error || 'Could not load receipts. Please retry.', 'error');
            return;
        } finally {
            btn.disabled = false;
        }
        renderSplitReceipts(lastBusinessReceipts, lastPersonalReceipts, client, userId, {
            animateCounts: false,
            skipLangApply: true,
        });
    });

    restoreListeners(client, userId);
    document.querySelectorAll('.btn-retry-receipts-search').forEach(btn => {
        btn.addEventListener('click', () => {
            btn.disabled = true;
            void loadAllReceipts(currentUserEmail, currentUserId, currentClient, { silent: false });
        }, { once: true });
    });
    document.querySelectorAll('.btn-reset-receipts-search').forEach(btn => {
        btn.addEventListener('click', () => {
            const input = document.getElementById('receipts-search-input');
            if (input) {
                input.value = '';
                input.dispatchEvent(new Event('input'));
            }
        });
    });
}

function updateReceiptsSummary() {
    const summaryStrip = document.getElementById('receipts-summary-strip');
    const totalEl = document.getElementById('receipts-summary-total');
    const countEl = document.getElementById('receipts-summary-count');
    if (!summaryStrip || !totalEl || !countEl) return;

    const activeTabEl = document.querySelector('#receipts-tabs .items-tab.active');
    let activeTab = activeTabEl?.dataset?.receiptsTab || '';
    if (!activeTab) {
        try { activeTab = localStorage.getItem('valuon-receipts-tab') || 'personal'; } catch (_) { activeTab = 'personal'; }
    }
    const rawReceipts = activeTab === 'personal' ? lastPersonalReceipts : lastBusinessReceipts;
    const receipts = currentReceiptsSearch
        ? rawReceipts.filter(r => activeTab === 'personal' ? matchesPersonalReceiptSearch(r) : matchesBusinessReceiptSearch(r))
        : rawReceipts;

    if (!receiptsLoaded || !receipts || receipts.length === 0) {
        summaryStrip.classList.add('hidden');
        return;
    }

    const lang = getLang();
    const sumsByCurrency = new Map();
    let validCount = 0;

    receipts.forEach(r => {
        const isPersonal = activeTab === 'personal';
        const amt = isPersonal
            ? Number(r.items?.price ?? r.amount)
            : getEffectiveBusinessAmount(r);
        const cur = (isPersonal ? (r.items?.currency ?? r.currency) : r.currency) || userDefaultCurrency || 'EUR';
        if (Number.isFinite(amt) && amt > 0) {
            sumsByCurrency.set(cur, (sumsByCurrency.get(cur) || 0) + amt);
            validCount++;
        }
    });

    if (sumsByCurrency.size === 0) {
        summaryStrip.classList.add('hidden');
        return;
    }

    const formattedTotals = Array.from(sumsByCurrency.entries())
        .map(([cur, sum]) => (typeof window.formatCurrency === 'function')
            ? window.formatCurrency(sum, cur, lang)
            : `${sum.toFixed(2)} ${cur}`)
        .join(', ');

    totalEl.textContent = formattedTotals;
    const purchasesWord = lang === 'ru'
        ? `${validCount} ${pluralRu(validCount, 'чек', 'чека', 'чеков')}`
        : `${validCount} ${window.t(validCount === 1 ? 'ui_receipt_one' : 'ui_receipt_many')}`;
    countEl.textContent = purchasesWord;
    summaryStrip.classList.remove('hidden');
}

function normalizePersonalReceipt(r) {
    const linkedItems = getLinkedItemsArray(r);
    const firstItem = linkedItems[0] || r.items || null;
    const linkedNames = linkedItems.map((it) => it.name).filter(Boolean);
    const displayName = r.receipt_name
        || (linkedNames.length > 1 ? `${linkedNames[0]} +${linkedNames.length - 1}` : linkedNames[0])
        || r.store_name
        || (window.t('pass_label_untitled_receipt'));
    const displayAmount = (r.amount !== null && r.amount !== undefined && r.amount !== '')
        ? r.amount
        : (firstItem?.price ?? null);
    return {
        ...r,
        linked_items: linkedItems,
        item_name: linkedNames.length > 0 ? linkedNames.join(', ') : (r.items?.name || null),
        display_name: displayName,
        display_amount: displayAmount,
        display_currency: r.currency || firstItem?.currency || 'EUR',
        display_date: r.purchase_date || firstItem?.purchase_date || null,
        display_store: r.store_name || firstItem?.store_name || null,
        is_linked: linkedItems.length > 0,
    };
}

function getVisiblePersonalReceipts(receipts) {
    const filtered = currentReceiptsSearch ? receipts.filter(matchesPersonalReceiptSearch) : receipts;
    const flatData = filtered.map(normalizePersonalReceipt);
    const sorted = sortReceiptsArray(flatData, currentReceiptsSort, false);
    return sorted.slice(0, visiblePersonalReceiptsLimit);
}

function buildPersonalGridHTML(receipts, t, lang) {
    if (receipts.length === 0) {
        const previewLabel = escapeHtml(window.t('ghost_preview_badge'));
        return `
            <div class="empty-state empty-state-ghost" data-animate="zoom">
                <button type="button" class="ghost-preview-card is-clickable" id="ghost-upload-receipt-card" aria-label="${escapeHtml(window.t('personal_empty_cta'))}">
                    <div class="ghost-preview-top">
                        <span class="ghost-preview-brand"><i class="fa-solid fa-receipt"></i> Regent Tech, London</span>
                        <span class="ghost-preview-pill" data-i18n="ghost_preview_badge">${previewLabel}</span>
                    </div>
                    <div class="ghost-preview-main">
                        <span class="ghost-preview-title">Sony WH-1000XM5</span>
                        <strong class="ghost-preview-price">£289.00</strong>
                    </div>
                    <div class="ghost-preview-foot">
                        <span class="ghost-chip"><i class="fa-regular fa-file-pdf"></i> PDF / OCR</span>
                        <span class="ghost-chip ghost-chip-ok"><i class="fa-solid fa-shield-halved"></i> 24 mo.</span>
                    </div>
                </button>
                <h3 data-i18n="no_personal_receipts">${t.no_personal_receipts || (lang === 'ru' ? 'Пока нет загруженных чеков' : 'No personal receipts yet')}</h3>
                <p data-i18n="personal_empty_desc">${window.t('personal_empty_desc')}</p>
                <button type="button" class="btn btn-outline empty-state-cta" id="empty-upload-receipt-btn">
                    <i class="fa-solid fa-upload"></i> <span data-i18n="personal_empty_cta">${window.t('personal_empty_cta')}</span>
                </button>
            </div>`;
    }

    const filtered = currentReceiptsSearch ? receipts.filter(matchesPersonalReceiptSearch) : receipts;
    if (filtered.length === 0) {
        return buildReceiptsSearchEmptyHTML(t);
    }

    const flatData = filtered.map(normalizePersonalReceipt);

    const sorted = sortReceiptsArray(flatData, currentReceiptsSort, false);
    const visible = sorted.slice(0, visiblePersonalReceiptsLimit);
    return visible.map(r => renderPersonalCard(r, t)).join('') + buildReceiptsLoadMoreHtml(visible.length, sorted.length, 'personal', t, lang);
}

function buildBusinessGridHTML(receipts, t, lang) {
    if (receipts.length === 0) {
        const previewLabel = escapeHtml(window.t('ghost_preview_badge'));
        const demoCta = escapeHtml(window.t('business_empty_demo_cta'));
        return `
            <div class="empty-state empty-state-ghost" data-animate="zoom">
                <a href="/verify?demo=active" class="ghost-preview-card is-clickable" aria-label="${demoCta}">
                    <div class="ghost-preview-top">
                        <span class="ghost-preview-brand"><i class="fa-solid fa-store"></i> iFix Lab, London</span>
                        <span class="ghost-preview-pill" data-i18n="ghost_preview_badge">${previewLabel}</span>
                    </div>
                    <div class="ghost-preview-main">
                        <span class="ghost-preview-title">iPhone 15 Pro Screen</span>
                        <strong class="ghost-preview-price">£289.00</strong>
                    </div>
                    <div class="ghost-preview-foot">
                        <span class="ghost-chip ghost-chip-ok"><i class="fa-solid fa-circle-check"></i> Ed25519 Verified</span>
                        <span class="ghost-chip ghost-chip-mono">#RCP-10482</span>
                    </div>
                </a>
                <h3 data-i18n="no_business_receipts">${t.no_business_receipts || (lang === 'ru' ? 'Пока нет чеков от партнёров' : 'No business receipts yet')}</h3>
                <p data-i18n="business_empty_desc">${window.t('business_empty_desc')}</p>
                <a href="/verify?demo=active" class="btn btn-outline empty-state-cta">
                    <i class="fa-solid fa-qrcode"></i> <span data-i18n="business_empty_demo_cta">${demoCta}</span>
                </a>
            </div>`;
    }

    const filtered = currentReceiptsSearch ? receipts.filter(matchesBusinessReceiptSearch) : receipts;
    if (filtered.length === 0) {
        return buildReceiptsSearchEmptyHTML(t);
    }

    const sorted = sortReceiptsArray(filtered, currentReceiptsSort, true);
    const visible = sorted.slice(0, visibleBusinessReceiptsLimit);
    return visible.map(r => renderBusinessCard(r, t)).join('') + buildReceiptsLoadMoreHtml(visible.length, sorted.length, 'business', t, lang);
}

let _receiptsTabTransitionTimer = null;

function switchReceiptsGridTab(oldGrid, newGrid) {
    if (!newGrid || oldGrid === newGrid) return;
    if (_receiptsTabTransitionTimer) {
        clearTimeout(_receiptsTabTransitionTimer);
        _receiptsTabTransitionTimer = null;
    }

    const container = oldGrid?.parentElement;
    if (container) {
        container.style.minHeight = '';
        container.style.transition = '';
    }

    if (oldGrid) {
        oldGrid.classList.remove('fade-in', 'fade-out');
        oldGrid.classList.add('hidden');
    }
    newGrid.classList.remove('hidden', 'fade-out', 'fade-in');
    void newGrid.offsetWidth;
    newGrid.classList.add('fade-in');

    _receiptsTabTransitionTimer = setTimeout(() => {
        newGrid.classList.remove('fade-in');
        _receiptsTabTransitionTimer = null;
    }, 310);
}

let _receiptsTabsIndicator = null;

function activateReceiptsTab(target, { instant = false } = {}) {
    if (!VALID_RECEIPTS_TABS.has(target)) target = 'all';
    const tab = document.querySelector(`#receipts-tabs .items-tab[data-receipts-tab="${target}"]`);
    if (!tab || tab.classList.contains('active')) return;

    const tabs = document.querySelectorAll('#receipts-tabs .items-tab');
    tabs.forEach(b => {
        b.classList.remove('active');
        b.setAttribute('aria-selected', 'false');
    });
    tab.classList.add('active');
    tab.setAttribute('aria-selected', 'true');
    if (_receiptsTabsIndicator) _receiptsTabsIndicator.update(instant);

    currentReceiptsTab = target;
    visibleReceiptsFeedLimit = RECEIPTS_PAGE_SIZE;
    try { localStorage.setItem('valuon-receipts-tab', target); } catch (_) { }

    if (receiptsLoaded) {
        renderSplitReceipts(lastBusinessReceipts, lastPersonalReceipts, currentClient, currentUserId, {
            animateCounts: false,
            skipLangApply: true,
        });
    } else if (receiptsLoadFailed && !receiptQueryPending && currentClient && currentUserId) {
        loadAllReceipts(currentUserEmail, currentUserId, currentClient, { silent: false });
    }
}

function setupReceiptsTabs() {
    const tabsWrap = document.getElementById('receipts-tabs');
    const tabs = document.querySelectorAll('#receipts-tabs .items-tab');
    const indicatorEl = document.getElementById('receipts-tab-indicator');
    _receiptsTabsIndicator = createSegmentedIndicator(tabsWrap, indicatorEl, {
        itemSelector: '.items-tab',
    });

    tabs.forEach(tab => {
        tab.addEventListener('click', () => {
            activateReceiptsTab(tab.dataset.receiptsTab);
        });
    });

    window.addEventListener('lang-changed', () => _receiptsTabsIndicator?.update(true));
}

function summarizeBuyerRefundPass(r) {
    const raw = Array.isArray(r?.receipt_events) ? r.receipt_events : [];
    const events = raw
        .filter((ev) => ev && typeof ev === 'object')
        .map((ev) => ({
            id: ev.id || null,
            event_type: String(ev.event_type || ''),
            amount_delta: Number(ev.amount_delta) || 0,
            pass_verified: Boolean(ev.pass_verified),
            created_at: ev.created_at || null,
        }))
        .filter((ev) => ev.event_type === 'partially_refunded' || ev.event_type === 'refunded' || ev.event_type === 'voided')
        .sort((a, b) => (Date.parse(a.created_at || '') || 0) - (Date.parse(b.created_at || '') || 0));

    const flag = Boolean(r?.refund_pass_verified);
    if (events.length === 0) {
        return { events, mode: flag ? 'all' : 'none', verifiedAmount: 0, totalRefunded: parseFloat(r?.refunded_amount) || 0 };
    }
    const verifiedEvents = events.filter((ev) => ev.pass_verified);
    if (verifiedEvents.length === 0) {
        return { events, mode: flag ? 'legacy' : 'none', verifiedAmount: 0, totalRefunded: parseFloat(r?.refunded_amount) || 0 };
    }
    if (verifiedEvents.length === events.length) {
        return { events, mode: 'all', verifiedAmount: parseFloat(r?.refunded_amount) || 0, totalRefunded: parseFloat(r?.refunded_amount) || 0 };
    }
    const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
    const verifiedAmount = round2(verifiedEvents.reduce((sum, ev) => sum + (ev.amount_delta > 0 ? ev.amount_delta : 0), 0));
    const eventsTotal = round2(events.reduce((sum, ev) => sum + (ev.amount_delta > 0 ? ev.amount_delta : 0), 0));
    const totalRefunded = round2(parseFloat(r?.refunded_amount) || eventsTotal);
    return { events, mode: 'partial', verifiedAmount, totalRefunded };
}

function renderBusinessCard(r, t) {
    const lang = getLang();
    const locale = (window.getValuonLocale ? window.getValuonLocale(lang) : (lang === 'ru' ? 'ru-RU' : 'en-US'));
    const dateObj = r.purchase_date ? parseLocalDate(r.purchase_date) : null;
    const dateStr = dateObj ? dateObj.toLocaleDateString(locale) : '—';
    const receiptNum = escapeHtml(r.receipt_number ? `#RCP-${r.receipt_number}` : `#${String(r.id).slice(0, 8).toUpperCase()}`);

    const lc = r.lifecycle_status || 'active';
    const closed = lc === 'voided' || lc === 'refunded';
    const isPartial = lc === 'partially_refunded';

    const lineItems = Array.isArray(r.receipt_items) ? r.receipt_items : [];
    const itemsCount = lineItems.length;

    const renderLineItem = (it) => {
        const qty = Math.max(1, parseInt(it.qty, 10) || 1);
        const refQty = Math.max(0, parseInt(it.refunded_qty, 10) || 0);
        const fullRef = !closed && refQty >= qty;
        const partRef = !closed && refQty > 0 && refQty < qty;
        const refPill = fullRef
            ? `<span class="item-refund-pill">${escapeHtml(t.lifecycle_item_returned_badge || 'Возвращено')}</span>`
            : partRef
                ? `<span class="item-refund-pill partial">${escapeHtml((t.lifecycle_item_returned_short || '−{n} возвр.').replace('{n}', String(refQty)))}</span>`
                : '';
        const wDays = Math.trunc(Number(it.warranty_days) || 0);
        const wMonths = Math.trunc(Number(it.warranty_months) || 0);
        const warrantyText = wDays > 0
            ? `${wDays} ${t.days_short || (lang !== 'ru' ? 'd' : 'дн')}.`
            : (wMonths > 0 ? `${wMonths} ${t.months_short || 'mo'}.` : '');
        const warrantyHtml = (warrantyText && !fullRef && !closed)
            ? `<span class="receipt-doc-item-warranty">${escapeHtml(warrantyText)}</span>`
            : '';
        const svcBadgeHtml = it.item_kind === 'service'
            ? `<span class="service-kind-badge">${escapeHtml(window.t('pass_label_service'))}</span>`
            : '';
        return `
            <li class="receipt-doc-item-row${fullRef ? ' item-row-refunded' : ''}">
                <div class="receipt-doc-item-left">
                    <span class="item-name">${escapeHtml(it.item_name)}</span>
                    ${svcBadgeHtml}
                    <span class="item-qty">×${qty}</span>
                    ${refPill}
                </div>
                ${warrantyHtml}
            </li>`;
    };

    const itemsListHtml = itemsCount > 0 ? `
        <ul class="receipt-doc-items${closed ? ' is-struck' : ''}">
            ${lineItems.map(renderLineItem).join('')}
        </ul>` : '';

    const currency = r.currency || 'EUR';
    const grossVal = parseFloat(r.gross_total) || 0;
    const refundedVal = parseFloat(r.refunded_amount) || 0;
    const netVal = isPartial ? Math.max(0, Math.round((grossVal - refundedVal) * 100) / 100) : grossVal;
    const priceFormatted = escapeHtml(window.formatCurrency(isPartial ? netVal : grossVal, currency, lang));
    const deltaHtml = (isPartial && refundedVal > 0)
        ? `<span class="receipt-doc-amount-delta">−${escapeHtml(window.formatCurrency(refundedVal, currency, lang))}</span>`
        : '';

    const lcMetaMap = {
        active: { labelKey: 'status_business_verified', fallback: 'Verified' },
        partially_refunded: { labelKey: 'lifecycle_partially_refunded', fallback: 'Partial Refund' },
        refunded: { labelKey: 'lifecycle_refunded', fallback: 'Refunded' },
        voided: { labelKey: 'lifecycle_voided', fallback: 'Voided' },
    };
    const lcMeta = lcMetaMap[lc] || lcMetaMap.active;
    const statusLabel = escapeHtml(t[lcMeta.labelKey] || lcMeta.fallback);
    const btnDownloadText = escapeHtml(t.btn_download || 'Скачать');
    const btnQrText = escapeHtml(t.btn_show_qr || 'QR');
    const hasQr = Boolean(r.short_code || r.fiscal_hash);
    const shopName = escapeHtml(r.shop_name || '—');

    let lifecycleNoteHtml = '';
    if (lc !== 'active' && (r.status_changed_at || refundedVal > 0 || r.refund_pass_verified)) {
        const changedDateObj = r.status_changed_at ? parseLocalDate(r.status_changed_at) : null;
        const changedStr = changedDateObj ? changedDateObj.toLocaleDateString(locale) : '';
        const passSummary = summarizeBuyerRefundPass(r);
        let passVerifiedHtml = '';
        if (passSummary.mode === 'all') {
            passVerifiedHtml = `<span class="receipt-pass-verified-badge"><i class="fa-solid fa-shield-halved" aria-hidden="true"></i> ${escapeHtml(window.t('refund_pass_verified_badge') || 'Buyer verified (Valuon Pass)')}</span>`;
        } else if (passSummary.mode === 'partial') {
            const partialTpl = window.t('refund_pass_verified_partial') || 'Valuon Pass verified: {verified} of {total}';
            const partialText = partialTpl
                .replace('{verified}', window.formatCurrency(passSummary.verifiedAmount, currency, lang))
                .replace('{total}', window.formatCurrency(passSummary.totalRefunded, currency, lang));
            passVerifiedHtml = `<span class="receipt-pass-verified-badge is-partial"><i class="fa-solid fa-shield-halved" aria-hidden="true"></i> ${escapeHtml(partialText)}</span>`;
        } else if (passSummary.mode === 'legacy') {
            passVerifiedHtml = `<span class="receipt-pass-verified-badge is-legacy"><i class="fa-solid fa-shield-halved" aria-hidden="true"></i> ${escapeHtml(window.t('refund_pass_verified_legacy') || 'Valuon Pass used for this receipt (operation not specified)')}</span>`;
        }
        if (changedStr || passVerifiedHtml) {
            lifecycleNoteHtml = `
            <div class="receipt-lifecycle-meta is-${escapeHtml(lc)}">
                ${changedStr ? `<span><strong>${statusLabel}</strong>, ${escapeHtml(changedStr)}</span>` : ''}
                ${passVerifiedHtml}
            </div>`;
        }
    }

    return `
        <article class="receipt-doc-card is-business lifecycle-${escapeHtml(lc)}" data-id="${escapeHtml(r.id)}" data-lifecycle-status="${escapeHtml(lc)}">
            <div class="receipt-doc-top">
                <div class="receipt-doc-identity">
                    <div class="receipt-doc-icon is-${escapeHtml(lc)}" aria-hidden="true">
                        <i class="fa-solid fa-file-invoice-dollar"></i>
                    </div>
                    <div class="receipt-doc-heading">
                        <h3 class="receipt-doc-title" title="${receiptNum}">${receiptNum}</h3>
                        <div class="receipt-doc-subtitle" title="${shopName}">
                            <i class="fa-solid fa-store" aria-hidden="true"></i>
                            <span>${shopName}</span>
                        </div>
                    </div>
                </div>
                <span class="receipt-status-badge is-${escapeHtml(lc)}" data-i18n="${lcMeta.labelKey}">${statusLabel}</span>
            </div>

            <div class="receipt-doc-hero">
                <div class="receipt-doc-amount-wrap">
                    <span class="receipt-doc-amount${closed ? ' is-struck' : ''}">${priceFormatted}</span>
                    ${deltaHtml}
                </div>
                <span class="receipt-doc-date">
                    <i class="fa-regular fa-calendar" aria-hidden="true"></i>
                    <span>${escapeHtml(dateStr)}</span>
                </span>
            </div>

            <div class="receipt-doc-content">
                ${itemsListHtml}
                ${lifecycleNoteHtml}
            </div>

            <div class="receipt-doc-actions">
                ${hasQr ? `
                <button type="button" class="receipt-doc-btn is-secondary btn-show-biz-qr" data-receipt-id="${escapeHtml(r.id)}" title="${btnQrText}">
                    <i class="fa-solid fa-qrcode" aria-hidden="true"></i>
                    <span data-i18n="btn_show_qr">${btnQrText}</span>
                </button>` : ''}
                <button type="button" class="receipt-doc-btn is-primary btn-download-biz" data-receipt-id="${escapeHtml(r.id)}" title="${btnDownloadText}">
                    <i class="fa-solid fa-download" aria-hidden="true"></i>
                    <span data-i18n="btn_download">${btnDownloadText}</span>
                </button>
            </div>
        </article>
    `;
}

function renderPersonalCard(r, t) {
    const lang = getLang();
    const isPdf = r.file_type === 'application/pdf';
    const isImage = r.file_type && r.file_type.startsWith('image/');
    const iconClass = isPdf ? 'fa-file-pdf' : isImage ? 'fa-file-image' : 'fa-file-invoice';
    const typeKey = isPdf ? 'receipt_type_pdf' : isImage ? 'receipt_type_image' : 'receipt_type_file';
    const typeFallback = isPdf ? 'PDF' : isImage ? (window.t('receipt_type_image')) : (window.t('receipt_type_file'));
    const typeLabel = escapeHtml(t[typeKey] || typeFallback);

    const amountVal = parseFloat(r.display_amount);
    const hasAmount = Number.isFinite(amountVal) && amountVal > 0;
    const priceFormatted = hasAmount
        ? escapeHtml(window.formatCurrency(amountVal, r.display_currency || 'EUR', lang))
        : '';
    const displayDateObj = r.display_date ? parseLocalDate(r.display_date) : null;
    const dateStr = displayDateObj
        ? escapeHtml(displayDateObj.toLocaleDateString((window.getValuonLocale ? window.getValuonLocale(lang) : (lang === 'ru' ? 'ru-RU' : 'en-US'))))
        : '';

    const displayName = escapeHtml(r.display_name);
    const storeHtml = r.display_store ? `
        <div class="receipt-doc-subtitle" title="${escapeHtml(r.display_store)}">
            <i class="fa-solid fa-store" aria-hidden="true"></i>
            <span>${escapeHtml(r.display_store)}</span>
        </div>` : '';

    const heroHtml = (hasAmount || dateStr) ? `
        <div class="receipt-doc-hero${!hasAmount ? ' is-date-only' : ''}">
            ${hasAmount ? `<div class="receipt-doc-amount-wrap"><span class="receipt-doc-amount">${priceFormatted}</span></div>` : ''}
            ${dateStr ? `<span class="receipt-doc-date"><i class="fa-regular fa-calendar" aria-hidden="true"></i><span>${dateStr}</span></span>` : ''}
        </div>` : '';

    const linkedList = Array.isArray(r.linked_items) ? r.linked_items : [];
    const linkedSummaryText = linkedList.length > 2
        ? `${linkedList.slice(0, 2).map(it => it.name).filter(Boolean).join(', ')} +${linkedList.length - 2}`
        : (r.item_name || '');
    const linkedLabelKey = linkedList.length > 1 ? 'receipt_linked_items_label' : 'receipt_linked_label';
    const linkedLabelText = linkedList.length > 1
        ? (t.receipt_linked_items_label || (window.t('nav_tab_items')))
        : (t.receipt_linked_label || (window.t('item_name_unknown')));
    const linkedHtml = r.is_linked ? `
        <div class="receipt-doc-linked" title="${escapeHtml(r.item_name || '')}">
            <i class="fa-solid fa-link" aria-hidden="true"></i>
            <span class="receipt-doc-linked-label" data-i18n="${linkedLabelKey}">${escapeHtml(linkedLabelText)}${linkedList.length > 1 ? ` (${linkedList.length})` : ''}:</span>
            <span class="receipt-doc-linked-val">${escapeHtml(linkedSummaryText)}</span>
        </div>` : '';

    const btnViewText = escapeHtml(t.btn_view || 'Просмотр');
    const btnDownloadText = escapeHtml(t.btn_download || 'Скачать');
    const btnEditText = escapeHtml(window.t('btn_edit'));
    const btnDeleteText = escapeHtml(t.btn_delete || 'Удалить');

    const attachments = getReceiptAttachments(r);
    const attCount = attachments.length;
    const multiBadgeTpl = t.receipt_files_badge_few || (lang === 'ru' ? '{n} файла' : '{n} files');
    const badgeHtml = attCount > 1
        ? `<span class="receipt-type-badge is-multi"><i class="fa-solid fa-paperclip" aria-hidden="true"></i> ${escapeHtml(multiBadgeTpl.replace('{n}', String(attCount)))}</span>`
        : `<span class="receipt-type-badge" data-i18n="${typeKey}">${typeLabel}</span>`;

    const downloadBtnHtml = attCount > 1 ? '' : `
                <button type="button" class="receipt-doc-btn is-secondary btn-download-receipt"
                        data-url="${escapeHtml(r.file_url)}"
                        data-name="${displayName}"
                        data-file-type="${escapeHtml(r.file_type || '')}"
                        data-file-path="${escapeHtml(r.file_path || '')}"
                        title="${btnDownloadText}">
                    <i class="fa-solid fa-download" aria-hidden="true"></i>
                    <span data-i18n="btn_download">${btnDownloadText}</span>
                </button>`;

    return `
        <article class="receipt-doc-card is-personal" data-id="${escapeHtml(r.id)}">
            <div class="receipt-doc-top">
                <div class="receipt-doc-identity">
                    <div class="receipt-doc-icon is-personal" aria-hidden="true">
                        <i class="fa-solid ${iconClass}"></i>
                    </div>
                    <div class="receipt-doc-heading">
                        <h3 class="receipt-doc-title" title="${displayName}">${displayName}</h3>
                        ${storeHtml}
                    </div>
                </div>
                ${badgeHtml}
            </div>

            ${heroHtml}

            <div class="receipt-doc-content">
                ${linkedHtml}
            </div>

            <div class="receipt-doc-actions">
                <button type="button" class="receipt-doc-btn is-primary btn-view-receipt"
                        data-receipt-id="${escapeHtml(r.id)}"
                        data-url="${escapeHtml(r.file_url)}"
                        data-file-path="${escapeHtml(r.file_path || '')}"
                        title="${btnViewText}">
                    <i class="fa-solid fa-eye" aria-hidden="true"></i>
                    <span data-i18n="btn_view">${btnViewText}</span>
                </button>
                ${downloadBtnHtml}
                <button type="button" class="receipt-doc-btn is-secondary is-icon btn-edit-receipt"
                        data-id="${escapeHtml(r.id)}"
                        title="${btnEditText}" aria-label="${btnEditText}">
                    <i class="fa-solid fa-pen" aria-hidden="true"></i>
                </button>
                <button type="button" class="receipt-doc-btn is-danger is-icon btn-delete-receipt"
                        data-id="${escapeHtml(r.id)}"
                        title="${btnDeleteText}" aria-label="${btnDeleteText}">
                    <i class="fa-solid fa-trash" aria-hidden="true"></i>
                </button>
            </div>
        </article>
    `;
}

function setupUploadListeners(modal) {
    if (!modal) return;
    document.getElementById('upload-receipt-btn')?.addEventListener('click', modal.open);
    document.getElementById('empty-upload-receipt-btn')?.addEventListener('click', modal.open);

    const dropZone = document.getElementById('drop-zone');
    if (dropZone) {
        dropZone.addEventListener('click', modal.open);
        dropZone.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                modal.open();
            }
        });

        let dragCounter = 0;

        dropZone.addEventListener('dragenter', (e) => {
            e.preventDefault();
            dragCounter++;
            dropZone.classList.add('drag-over');
        });
        dropZone.addEventListener('dragover', (e) => {
            e.preventDefault();
            dropZone.classList.add('drag-over');
        });
        dropZone.addEventListener('dragleave', (e) => {
            e.preventDefault();
            dragCounter = Math.max(0, dragCounter - 1);
            if (dragCounter === 0) {
                dropZone.classList.remove('drag-over');
            }
        });
        dropZone.addEventListener('drop', (e) => {
            e.preventDefault();
            dragCounter = 0;
            dropZone.classList.remove('drag-over');
            const files = e.dataTransfer?.files;
            if (files && files.length > 0) {
                modal.open();
                if (typeof modal.addFiles === 'function') {
                    modal.addFiles(files);
                } else {
                    modal.setFile(files[0]);
                }
            }
        });
    }

    if (!window.__valuonReceiptsWindowDropBound) {
        window.__valuonReceiptsWindowDropBound = true;
        attachWindowFileDrop({
            icon: 'fa-solid fa-receipt',
            getText: () => {
                const lang = getLang();
                const dict = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
                const tr = typeof window.t === 'function' ? window.t : (k) => dict[k] || k;
                return {
                    title: dict.window_drop_receipt_title || tr('window_drop_receipt_title'),
                    subtitle: dict.window_drop_receipt_subtitle || tr('window_drop_receipt_subtitle'),
                };
            },
            shouldHandle: () => {
                const receiptsView = document.getElementById('view-receipts');
                if (!receiptsView || !receiptsView.classList.contains('active')) return false;
                // Do not intercept if an unrelated modal (delete, QR, viewer) is open
                const blockingModal = document.querySelector('.modal-overlay.active:not(#upload-modal)');
                return !blockingModal;
            },
            onDropFiles: (files) => {
                if (!files || !files.length) return;
                const uploadModalEl = document.getElementById('upload-modal');
                const alreadyOpen = Boolean(uploadModalEl?.classList.contains('active'));
                if (!alreadyOpen) modal.open();
                if (typeof modal.addFiles === 'function') {
                    modal.addFiles(files);
                } else {
                    modal.setFile(files[0]);
                }
            },
        });
    }
}

function restoreListeners(client, userId) {
    const lang = getLang();

    // Кнопка в пустом состоянии сетки — сам элемент каждый раз создаётся
    // заново при обновлении содержимого, поэтому биндим её здесь, а не
    // один раз при инициализации (в отличие от статичных upload-zone/шапки).
    document.getElementById('empty-upload-receipt-btn')?.addEventListener('click', () => uploadModal?.open());
    document.getElementById('ghost-upload-receipt-card')?.addEventListener('click', () => uploadModal?.open());

    const resolveFreshReceiptUrl = async (btn) => {
        const filePath = btn.dataset.filePath;
        const currentUrl = btn.dataset.url;
        const signedAt = Number(btn.dataset.signedAt) || 0;
        const isExpiring = !signedAt || (Date.now() - signedAt > (SIGNED_URL_TTL - 300) * 1000);
        if (filePath && (!currentUrl || isExpiring)) {
            const { data, error } = await client.storage
                .from('receipts')
                .createSignedUrl(filePath, SIGNED_URL_TTL);
            if (!error && data?.signedUrl) {
                btn.dataset.url = data.signedUrl;
                btn.dataset.signedAt = String(Date.now());
                return data.signedUrl;
            }
            return '';
        }
        return currentUrl || '';
    };

    document.querySelectorAll('.btn-edit-receipt').forEach(btn => {
        btn.addEventListener('click', () => {
            const rec = (lastPersonalReceipts || []).find(x => String(x.id) === String(btn.dataset.id));
            if (rec && uploadModal?.openEdit) {
                uploadModal.openEdit(rec);
            }
        });
    });

    document.querySelectorAll('.btn-view-receipt').forEach(btn => {
        btn.addEventListener('click', async () => {
            const receiptId = btn.dataset.receiptId;
            const rec = receiptId
                ? (lastPersonalReceipts || []).find(x => String(x.id) === String(receiptId))
                : null;
            const atts = rec ? getReceiptAttachments(rec) : [];
            if (atts.length >= 1) {
                openAttachmentsViewer(rec, atts, client);
                return;
            }
            const rawUrl = await resolveFreshReceiptUrl(btn);
            const safeUrl = getSafeReceiptUrl(rawUrl);
            if (safeUrl) {
                window.open(safeUrl, '_blank', 'noopener,noreferrer');
            }
        });
    });

    document.querySelectorAll('.btn-download-receipt').forEach(btn => {
        btn.addEventListener('click', async () => {
            const name = btn.dataset.name || 'receipt';
            const originalHTML = btn.innerHTML;
            btn.disabled = true;
            btn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i>';

            try {
                const url = await resolveFreshReceiptUrl(btn);
                const safeUrl = getSafeReceiptUrl(url);
                if (!safeUrl) throw new Error('Invalid or missing receipt URL');
                if (isTelegramMiniApp()) {
                    const fileName = buildDownloadFilename(name, btn.dataset.fileType, btn.dataset.filePath, '');
                    if (downloadFileInMiniApp(safeUrl, fileName)) return;
                }
                const response = await fetch(safeUrl);
                if (!response.ok) throw new Error('Network response was not ok');
                const blob = await response.blob();
                const blobUrl = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = blobUrl;
                a.download = buildDownloadFilename(name, btn.dataset.fileType, btn.dataset.filePath, blob.type);
                document.body.appendChild(a);
                a.click();
                setTimeout(() => {
                    document.body.removeChild(a);
                    URL.revokeObjectURL(blobUrl);
                }, 200);
            } catch (err) {
                logError('receipts:download', err);
                showToast(window.t('receipt_msg_download'), 'error');
            } finally {
                btn.innerHTML = originalHTML;
                btn.disabled = false;
            }
        });
    });

    // ===== Apple Wallet Buyer Receipt Inspector Sheet =====
    const brEls = {
        backdrop: document.getElementById('buyer-receipt-inspector-backdrop'),
        drawer: document.getElementById('buyer-receipt-inspector-drawer'),
        title: document.getElementById('br-sheet-title'),
        sub: document.getElementById('br-sheet-sub'),
        prevBtn: document.getElementById('br-sheet-prev-btn'),
        nextBtn: document.getElementById('br-sheet-next-btn'),
        closeBtn: document.getElementById('br-sheet-close-btn'),
        body: document.getElementById('br-sheet-body'),
        foot: document.getElementById('br-sheet-foot'),
    };

    function syncBuyerReceiptRowHighlight() {
        document.querySelectorAll('#receipts-feed-root .receipt-doc-card.is-inspector-selected')
            .forEach((el) => el.classList.remove('is-inspector-selected'));
        if (!activeBuyerReceiptInspector) return;
        const escaped = CSS.escape(String(activeBuyerReceiptInspector.id));
        const kind = activeBuyerReceiptInspector.kind;
        const card = document.querySelector(`#receipts-feed-root .receipt-doc-card[data-receipt-id="${escaped}"][data-receipt-kind="${kind}"]`);
        if (card) card.classList.add('is-inspector-selected');
    }

    async function resolvePersonalReceiptSignedUrl(rec) {
        const atts = getReceiptAttachments(rec);
        const firstAtt = atts[0] || {};
        const filePath = firstAtt.path || rec.file_path || '';
        const currentUrl = firstAtt.url || rec.file_url || '';
        const signedAt = Number(rec._signedAt) || 0;
        const isExpiring = !signedAt || (Date.now() - signedAt > (SIGNED_URL_TTL - 300) * 1000);
        if (filePath && (!currentUrl || isExpiring) && client) {
            const { data, error } = await client.storage
                .from('receipts')
                .createSignedUrl(filePath, SIGNED_URL_TTL);
            if (!error && data?.signedUrl) {
                rec.file_url = data.signedUrl;
                if (firstAtt) firstAtt.url = data.signedUrl;
                rec._signedAt = Date.now();
                return data.signedUrl;
            }
            return '';
        }
        return currentUrl || '';
    }

    async function viewPersonalReceiptDirect(rec) {
        if (!rec) return;
        const atts = getReceiptAttachments(rec);
        if (atts.length >= 1) {
            openAttachmentsViewer(rec, atts, client);
            return;
        }
        const rawUrl = await resolvePersonalReceiptSignedUrl(rec);
        const safeUrl = getSafeReceiptUrl(rawUrl);
        if (safeUrl) window.open(safeUrl, '_blank', 'noopener,noreferrer');
    }

    async function downloadPersonalReceiptDirect(rec, btn) {
        if (!rec || !btn || btn.disabled) return;
        const name = rec.receipt_name || rec.file_name || 'receipt';
        const atts = getReceiptAttachments(rec);
        if (atts.length > 1 && isTelegramMiniApp()) {
            openAttachmentsViewer(rec, atts, client);
            return;
        }
        const targets = atts.length > 0
            ? atts
            : [{ path: rec.file_path || '', url: rec.file_url || '', type: rec.file_type || '' }];
        const iconSlot = btn.querySelector('.sig-act-circle') || btn;
        const originalHTML = iconSlot.innerHTML;
        btn.disabled = true;
        iconSlot.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin" aria-hidden="true"></i>';
        try {
            for (let i = 0; i < targets.length; i++) {
                const att = targets[i];
                const fileType = att.type || rec.file_type || '';
                const filePath = att.path || rec.file_path || '';
                const baseName = targets.length > 1 ? `${name}-${i + 1}` : name;
                let rawUrl = await ensureFreshAttachmentUrl(att, client, rec);
                let safeUrl = getSafeReceiptUrl(rawUrl);
                if (!safeUrl) throw new Error('Invalid or missing receipt URL');
                if (isTelegramMiniApp()) {
                    const fileName = buildDownloadFilename(baseName, fileType, filePath, '');
                    if (downloadFileInMiniApp(safeUrl, fileName)) return;
                }
                let response = await fetch(safeUrl);
                if ((response.status === 401 || response.status === 403) && att.path && client) {
                    rawUrl = await ensureFreshAttachmentUrl(att, client, rec, { force: true });
                    safeUrl = getSafeReceiptUrl(rawUrl);
                    if (!safeUrl) throw new Error('Network response was not ok');
                    response = await fetch(safeUrl);
                }
                if (!response.ok) throw new Error('Network response was not ok');
                const blob = await response.blob();
                const blobUrl = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = blobUrl;
                a.download = buildDownloadFilename(baseName, fileType, filePath, blob.type);
                document.body.appendChild(a);
                a.click();
                setTimeout(() => {
                    document.body.removeChild(a);
                    URL.revokeObjectURL(blobUrl);
                }, 200);
                if (i < targets.length - 1) {
                    await new Promise(r => setTimeout(r, 180));
                }
            }
        } catch (err) {
            logError('receipts:download', err);
            showToast(window.t('receipt_msg_download'), 'error');
        } finally {
            iconSlot.innerHTML = originalHTML;
            btn.disabled = false;
        }
    }

    function openDeletePersonalReceiptModal(recId) {
        pendingDeleteId = recId;
        const cached = (lastPersonalReceipts || []).find(x => String(x.id) === String(recId));
        pendingDeleteRevision = cached?.revision ?? null;
        const delModal = document.getElementById('delete-receipt-modal');
        if (delModal?._closeTimer) {
            clearTimeout(delModal._closeTimer);
            delModal._closeTimer = null;
            delModal.classList.remove('closing');
        }
        delModal?.classList.add('active');
        document.documentElement.classList.add('modal-open');
    }

    function renderPersonalReceiptInspectorContent(r) {
        if (!r || !brEls.drawer) return;
        const langNow = getLang();
        renderedInspectorLang = langNow;
        const locale = window.getValuonLocale(langNow);

        const storeName = (r.display_store || '').trim();
        const docName = (r.receipt_name || r.file_name || (window.t('pass_label_uploaded_receipt'))).trim();
        const title = storeName || docName;
        const dt = r.display_date || r.created_at;
        const dateStr = dt
            ? new Date(dt).toLocaleDateString(locale, { year: 'numeric', month: 'long', day: 'numeric' })
            : '—';

        if (brEls.title) brEls.title.textContent = title;
        if (brEls.sub) brEls.sub.textContent = window.t('pass_label_personal_receipt');

        const atts = getReceiptAttachments(r);
        const fileCount = Math.max(1, atts.length);
        const firstAtt = atts[0] || {};
        const ft = String(firstAtt.type || r.file_type || '').toLowerCase();
        const isPdf = ft.includes('pdf') || String(firstAtt.path || r.file_path || '').toLowerCase().endsWith('.pdf');
        const typeLabel = isPdf ? 'PDF' : (ft.includes('image') ? (window.t('pass_label_image')) : (window.t('receipt_type_file')));

        const fmtCur = (v, cur) => (typeof window.formatCurrency === 'function' ? window.formatCurrency(v, cur || 'EUR', langNow) : `${(Number(v) || 0).toFixed(2)} ${cur || 'EUR'}`);
        const rawAmt = parseFloat(r.display_amount);
        const amountStr = Number.isFinite(rawAmt) && rawAmt > 0 ? fmtCur(rawAmt, r.display_currency || r.currency || userDefaultCurrency || 'EUR') : '';
        const initials = getStoreInitials(storeName);
        const toneIdx = getStoreAvatarTone(storeName);

        const linkedItems = getLinkedItemsArray(r);
        const linkedHtml = linkedItems.length ? `
            <div class="sig-ios-card">
                <div class="sig-ios-head">${escapeHtml(window.t('pass_label_linked_items'))}, ${linkedItems.length}</div>
                ${linkedItems.map((it) => {
                    const subParts = [];
                    if (it.brand) subParts.push(it.brand);
                    if (it.store_name && it.store_name !== it.brand) subParts.push(it.store_name);
                    if (it.warranty_end_date) {
                        const wEnd = new Date(it.warranty_end_date).toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' });
                        subParts.push(`${window.t('pass_label_warranty_until')} ${wEnd}`);
                    }
                    const pVal = parseFloat(it.price);
                    const priceHtml = Number.isFinite(pVal) && pVal > 0
                        ? `<span class="sig-ios-r">${escapeHtml(fmtCur(pVal, it.currency))}</span>`
                        : '';
                    return `
                        <div class="sig-ios-row">
                            <div class="sig-ios-l">
                                <span class="sig-ios-title">${escapeHtml(it.name || '')}</span>
                                ${subParts.length ? `<span class="sig-ios-sub">${escapeHtml(subParts.join(', '))}</span>` : ''}
                            </div>
                            ${priceHtml}
                        </div>`;
                }).join('')}
            </div>` : `
            <div class="sig-ios-card">
                <div class="sig-ios-row">
                    <span class="sig-ios-sub">${escapeHtml(window.t('pass_label_no_items_linked_to_this_receipt_yet'))}</span>
                    <button type="button" class="btn btn-outline" id="br-personal-link-btn" style="height:30px;padding:0 10px;font-size:12px;flex-shrink:0;">
                        <i class="fa-solid fa-link" aria-hidden="true"></i>
                        <span>${escapeHtml(window.t('pass_label_link_item'))}</span>
                    </button>
                </div>
            </div>`;

        if (brEls.body) {
            brEls.body.innerHTML = `
                <div class="sig-receipt-hero is-neutral">
                    <div class="sig-hero-logo${initials ? ` tone-${toneIdx}` : ' is-file-icon'}">
                        ${initials ? `<span>${escapeHtml(initials)}</span>` : `<i class="fa-solid ${isPdf ? 'fa-file-pdf' : 'fa-image'}" aria-hidden="true"></i>`}
                    </div>
                    <div class="sig-hero-shop">${escapeHtml(title)}</div>
                    ${amountStr ? `<div class="sig-hero-amount">${escapeHtml(amountStr)}</div>` : ''}
                    <div class="sig-hero-pill is-neutral">${escapeHtml(window.t('pass_label_personal_receipt'))}, ${escapeHtml(typeLabel)}${fileCount > 1 ? ` (${fileCount})` : ''}</div>
                    <div class="sig-hero-date">${escapeHtml(dateStr)}</div>
                </div>
                <div class="sig-quick-actions">
                    <button type="button" class="sig-act-btn is-primary" id="br-personal-view-btn">
                        <span class="sig-act-circle"><i class="fa-solid fa-eye" aria-hidden="true"></i></span>
                        <span class="sig-act-label">${escapeHtml(window.t('btn_view'))}</span>
                    </button>
                    <button type="button" class="sig-act-btn" id="br-personal-dl-btn">
                        <span class="sig-act-circle"><i class="fa-solid fa-download" aria-hidden="true"></i></span>
                        <span class="sig-act-label">${escapeHtml(window.t('btn_download'))}${fileCount > 1 ? ` (${fileCount})` : ''}</span>
                    </button>
                    <button type="button" class="sig-act-btn" id="br-personal-edit-btn">
                        <span class="sig-act-circle"><i class="fa-solid fa-pen" aria-hidden="true"></i></span>
                        <span class="sig-act-label">${escapeHtml(window.t('btn_edit'))}</span>
                    </button>
                    <button type="button" class="sig-act-btn is-danger" id="br-personal-del-btn">
                        <span class="sig-act-circle"><i class="fa-solid fa-trash" aria-hidden="true"></i></span>
                        <span class="sig-act-label">${escapeHtml(window.t('btn_delete'))}</span>
                    </button>
                </div>
                ${linkedHtml}
                <div class="sig-ios-card">
                    ${docName && docName !== title ? `<div class="sig-ios-row is-wrap-row"><span class="sig-ios-sub">${window.t('receipt_type_file')}</span><span class="sig-ios-r is-muted is-wrap">${escapeHtml(docName)}</span></div>` : ''}
                    <div class="sig-ios-row"><span class="sig-ios-sub">${escapeHtml(window.t('pass_label_format'))}</span><span class="sig-ios-r is-muted">${escapeHtml(typeLabel)}${fileCount > 1 ? `, ${fileCount}` : ''}</span></div>
                    <div class="sig-ios-row"><span class="sig-ios-sub">${escapeHtml(window.t('pass_label_uploaded'))}</span><span class="sig-ios-r is-muted">${escapeHtml(dateStr)}</span></div>
                </div>
            `;

            brEls.body.querySelector('#br-personal-link-btn')?.addEventListener('click', () => uploadModal?.openEdit?.(r));
            brEls.body.querySelector('#br-personal-view-btn')?.addEventListener('click', () => viewPersonalReceiptDirect(r));
            brEls.body.querySelector('#br-personal-dl-btn')?.addEventListener('click', (ev) => downloadPersonalReceiptDirect(r, ev.currentTarget));
            brEls.body.querySelector('#br-personal-edit-btn')?.addEventListener('click', () => uploadModal?.openEdit?.(r));
            brEls.body.querySelector('#br-personal-del-btn')?.addEventListener('click', () => openDeletePersonalReceiptModal(r.id));
        }

        if (brEls.foot) {
            brEls.foot.innerHTML = '';
            brEls.foot.style.display = 'none';
        }

        updateInspectorPosition('personal', String(r.id));
    }

    function renderBuyerReceiptInspectorContent(r) {
        if (!r || !brEls.drawer) return;
        const langNow = getLang();
        renderedInspectorLang = langNow;
        const locale = window.getValuonLocale(langNow);

        const num = r.receipt_number ? `#RCP-${String(r.receipt_number).replace(/^#/, '').replace(/^RCP-/i, '')}` : `#${String(r.id || '').slice(0, 8).toUpperCase()}`;
        const shopName = r.shop_name || (window.t('pass_label_partner_store'));
        const currency = r.currency || 'EUR';
        const grossVal = parseFloat(r.gross_total) || 0;
        const netVal = parseFloat(r.net_total);
        const vatVal = parseFloat(r.vat_amount);
        const refundedVal = parseFloat(r.refunded_amount) || 0;
        const lc = String(r.lifecycle_status || 'active').toLowerCase();
        const closed = lc === 'voided' || lc === 'refunded';
        const isPartial = lc === 'partially_refunded';

        const dt = r.purchase_date || r.created_at;
        const dateStr = dt
            ? new Date(dt).toLocaleString(locale, { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })
            : '—';

        if (brEls.title) brEls.title.textContent = num;
        if (brEls.sub) brEls.sub.textContent = window.t('pass_label_ed25519_verified');

        const fmtCur = (v) => (typeof window.formatCurrency === 'function' ? window.formatCurrency(v, currency, langNow) : `${(Number(v) || 0).toFixed(2)} ${currency}`);
        const netRevenueVal = Math.max(0, grossVal - refundedVal);

        let heroTone = 'is-verified';
        let pillClass = 'is-ok';
        let pillIcon = '<i class="fa-solid fa-check" aria-hidden="true"></i>';
        let pillLabel = window.t('email_verified_badge');
        if (lc === 'voided') {
            heroTone = 'is-danger';
            pillClass = 'is-danger';
            pillIcon = '<i class="fa-solid fa-xmark" aria-hidden="true"></i>';
            pillLabel = window.t('lifecycle_voided');
        } else if (lc === 'refunded') {
            heroTone = 'is-danger';
            pillClass = 'is-danger';
            pillIcon = '<i class="fa-solid fa-rotate-left" aria-hidden="true"></i>';
            pillLabel = window.t('lifecycle_refunded');
        } else if (isPartial) {
            heroTone = 'is-warning';
            pillClass = 'is-warn';
            pillIcon = '<i class="fa-solid fa-rotate-left" aria-hidden="true"></i>';
            pillLabel = `${window.t('lifecycle_partially_refunded')} (−${fmtCur(refundedVal)})`;
        }

        const payMap = {
            card: window.t('pass_label_card'),
            cash: window.t('pass_label_cash'),
            online: window.t('pass_label_online'),
            bank_transfer: window.t('pass_label_bank_transfer'),
            transfer: window.t('pass_label_bank_transfer'),
            other: window.t('pass_label_other'),
        };
        const payLabel = payMap[r.payment_method] || r.payment_method || '—';

        const items = Array.isArray(r.receipt_items)
            ? [...r.receipt_items].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
            : [];

        const itemsHtml = items.length ? `
            <div class="sig-ios-card">
                <div class="sig-ios-head">${escapeHtml(window.t('pass_label_line_items'))}, ${items.length}</div>
                ${items.map((it) => {
                    const qty = Math.max(1, parseInt(it.qty, 10) || 1);
                    const refQty = Math.max(0, parseInt(it.refunded_qty, 10) || 0);
                    const remQty = Math.max(0, qty - refQty);
                    const isItemVoided = lc === 'voided';
                    const fullRef = !isItemVoided && (lc === 'refunded' || refQty >= qty);
                    const partialRef = !isItemVoided && !fullRef && refQty > 0;
                    const lineGross = parseFloat(it.gross_total);
                    const wDays = Math.trunc(Number(it.warranty_days) || 0);
                    const wMonths = Math.trunc(Number(it.warranty_months) || 0);
                    let wText;
                    if (isItemVoided) {
                        wText = window.t('warranty_void_voided') || 'Warranty void (receipt voided)';
                    } else if (fullRef) {
                        wText = window.t('warranty_void_refund') || 'Warranty void (refunded)';
                    } else {
                        wText = wDays > 0
                            ? `${wDays} ${window.t('pass_label_d_warranty')}`
                            : wMonths > 0
                                ? `${wMonths} ${window.t('pass_label_mo_warranty')}`
                                : (window.t('no_warranty'));
                    }
                    const sn = it.serial_number && String(it.serial_number).trim();
                    const snChip = sn
                        ? `<button type="button" class="pass-line-sn" data-copy-sn="${escapeHtml(sn)}">S/N: ${escapeHtml(sn)}</button>`
                        : '';
                    const svcBadge = it.item_kind === 'service'
                        ? `<span class="service-kind-badge">${escapeHtml(window.t('pass_label_service'))}</span>`
                        : '';
                    let refBadge = '';
                    if (isItemVoided) {
                        refBadge = `<span class="apple-tx-badge is-danger">${escapeHtml(window.t('lifecycle_voided'))}</span>`;
                    } else if (fullRef) {
                        refBadge = `<span class="apple-tx-badge is-danger">${escapeHtml(window.t('lifecycle_refunded'))}</span>`;
                    } else if (partialRef) {
                        const partTpl = window.t('item_refunded_partial_meta') || 'Returned {ref} of {qty} · {rem} left';
                        const partTxt = partTpl
                            .replace('{ref}', String(refQty))
                            .replace('{qty}', String(qty))
                            .replace('{rem}', String(remQty));
                        refBadge = `<span class="apple-tx-badge is-warning">${escapeHtml(partTxt)}</span>`;
                    }
                    return `
                        <div class="sig-ios-row${(fullRef || isItemVoided) ? ' is-refunded' : ''}">
                            <div class="sig-ios-l">
                                <span class="sig-ios-title">${escapeHtml(it.item_name || '')}${qty > 1 ? ` × ${qty}` : ''} ${svcBadge} ${refBadge}</span>
                                <span class="sig-ios-sub">${escapeHtml(wText)} ${snChip}</span>
                            </div>
                            <span class="sig-ios-r">${Number.isFinite(lineGross) ? escapeHtml(fmtCur(lineGross)) : '—'}</span>
                        </div>`;
                }).join('')}
                <div class="sig-ios-row is-total">
                    <span>${window.t('ui_total')}</span>
                    <span class="sig-ios-r">${escapeHtml(fmtCur(isPartial ? netRevenueVal : grossVal))}</span>
                </div>
            </div>` : '';

        const buyerPassSummary = summarizeBuyerRefundPass(r);
        const buyerRefundRowsHtml = buyerPassSummary.events.length > 0
            ? buyerPassSummary.events.map((ev) => {
                const evTitleKey = ev.event_type === 'voided'
                    ? 'lifecycle_voided'
                    : (ev.event_type === 'partially_refunded' ? 'lifecycle_partially_refunded' : 'lifecycle_refunded');
                const evDt = ev.created_at ? parseLocalDate(ev.created_at) : null;
                const evDateStr = evDt ? evDt.toLocaleDateString(locale) : '';
                const evSub = evDateStr;
                return `
                <div class="sig-ios-row">
                    <div class="sig-ios-l">
                        <span class="sig-ios-title">${escapeHtml(window.t(evTitleKey))}</span>
                        ${evSub ? `<span class="sig-ios-sub">${escapeHtml(evSub)}</span>` : ''}
                        ${ev.pass_verified ? `<span class="receipt-pass-verified-badge"><i class="fa-solid fa-shield-halved" aria-hidden="true"></i> ${escapeHtml(window.t('refund_pass_verified_badge') || 'Buyer verified (Valuon Pass)')}</span>` : ''}
                    </div>
                    ${ev.amount_delta > 0 ? `<span class="sig-ios-r is-warn">−${escapeHtml(fmtCur(ev.amount_delta))}</span>` : ''}
                </div>`;
            }).join('') + (buyerPassSummary.mode === 'legacy' ? `
                <div class="sig-ios-row">
                    <div class="sig-ios-l">
                        <span class="receipt-pass-verified-badge is-legacy"><i class="fa-solid fa-shield-halved" aria-hidden="true"></i> ${escapeHtml(window.t('refund_pass_verified_legacy') || 'Valuon Pass used for this receipt (operation not specified)')}</span>
                    </div>
                </div>` : '')
            : `
                <div class="sig-ios-row">
                    <div class="sig-ios-l">
                        <span class="sig-ios-title">${escapeHtml(lc === 'voided' ? window.t('lifecycle_voided') : (isPartial ? window.t('lifecycle_partially_refunded') : window.t('lifecycle_refunded')))}</span>
                        ${r.status_changed_at ? `<span class="sig-ios-sub">${escapeHtml(parseLocalDate(r.status_changed_at)?.toLocaleDateString(locale) || '')}</span>` : ''}
                        ${r.refund_pass_verified ? `<span class="receipt-pass-verified-badge"><i class="fa-solid fa-shield-halved" aria-hidden="true"></i> ${escapeHtml(window.t('refund_pass_verified_badge') || 'Buyer verified (Valuon Pass)')}</span>` : ''}
                    </div>
                    ${refundedVal > 0 ? `<span class="sig-ios-r is-warn">−${escapeHtml(fmtCur(refundedVal))}</span>` : ''}
                </div>`;

        const refundHistoryHtml = (refundedVal > 0 || closed) ? `
            <div class="sig-ios-card">
                <div class="sig-ios-head">${window.t('ui_refund_history')}</div>
                ${buyerRefundRowsHtml}
            </div>` : '';

        const cachedShopInfo = r.shop_id ? buyerShopInfoCache.get(String(r.shop_id)) : null;
        const logoPath = r.logo_path || cachedShopInfo?.logo_path || '';
        const logoUrl = logoPath ? buildShopLogoUrl(logoPath, currentClient) : '';
        const initials = getStoreInitials(shopName) || 'V';
        const toneIdx = getStoreAvatarTone(shopName);

        const buildBrTermsHtml = (info) => {
            const sigVer = Number(r.sig_version ?? 1);
            const rawTerms = sigVer >= 3
                ? r.warranty_terms
                : (r.warranty_terms ?? info?.warranty_terms);
            const terms = typeof rawTerms === 'string' ? rawTerms.trim() : '';
            if (!terms) return '';
            const sellerDisplay = resolveReceiptSellerDisplay(r, info || null);
            const contacts = [sellerDisplay.phone, sellerDisplay.email].filter(Boolean).join(', ');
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
        const termsSlotHtml = r.shop_id ? `<div id="br-warranty-terms-slot">${buildBrTermsHtml(cachedShopInfo)}</div>` : '';

        const verifyUrl = buildBuyerVerifyUrl(r);
        const authBlockHtml = r.fiscal_hash ? `
            <div class="sig-ios-card">
                <button type="button" class="sig-auth-toggle" id="br-auth-toggle" aria-expanded="false">
                    <span class="sig-auth-left">
                        <i class="fa-solid fa-shield-halved" aria-hidden="true"></i>
                        <span>${window.t('ui_receipt_authenticity_verified')}</span>
                    </span>
                    <i class="fa-solid fa-chevron-right sig-auth-caret" aria-hidden="true"></i>
                </button>
                <div class="sig-auth-details" id="br-auth-details">
                    <p>${window.t('ui_ed25519_digital_signature_verified_by_valuon')}</p>
                    <div class="sig-auth-hash-row">
                        <code>${escapeHtml(formatShortSig(r.fiscal_hash))}</code>
                        <button type="button" class="sig-auth-copy-btn" id="br-copy-sig-btn" title="${window.t('ui_copy_signature')}">
                            <i class="fa-regular fa-copy" aria-hidden="true"></i>
                        </button>
                    </div>
                </div>
            </div>` : '';

        if (brEls.body) {
            brEls.body.innerHTML = `
                <div class="sig-receipt-hero ${heroTone}">
                    <div class="sig-hero-logo tone-${toneIdx}${logoUrl ? ' has-logo' : ''}">
                        ${logoUrl ? `<img class="sig-hero-logo-img" src="${escapeHtml(logoUrl)}" alt="" onerror="this.remove()">` : ''}
                        <span>${escapeHtml(initials)}</span>
                    </div>
                    <div class="sig-hero-shop">${escapeHtml(shopName)}</div>
                    <div class="sig-hero-amount${closed ? ' is-striked' : ''}">${escapeHtml(fmtCur(isPartial ? netRevenueVal : grossVal))}</div>
                    <div class="sig-hero-pill ${pillClass}"><span class="sig-pill-check">${pillIcon}</span> ${escapeHtml(pillLabel)}</div>
                    <div class="sig-hero-date">${escapeHtml(dateStr)}</div>
                </div>
                <div class="sig-quick-actions">
                    ${r.fiscal_hash ? `
                        <button type="button" class="sig-act-btn is-primary" id="br-qr-btn">
                            <span class="sig-act-circle"><i class="fa-solid fa-qrcode" aria-hidden="true"></i></span>
                            <span class="sig-act-label">${escapeHtml(window.t('pass_label_qr_pass'))}</span>
                        </button>` : ''}
                    <button type="button" class="sig-act-btn${!r.fiscal_hash ? ' is-primary' : ''}" id="br-pdf-btn">
                        <span class="sig-act-circle"><i class="fa-solid fa-file-arrow-down" aria-hidden="true"></i></span>
                        <span class="sig-act-label">PDF</span>
                    </button>
                    ${verifyUrl ? `
                        <button type="button" class="sig-act-btn" id="br-share-btn">
                            <span class="sig-act-circle"><i class="fa-solid fa-arrow-up-from-bracket" aria-hidden="true"></i></span>
                            <span class="sig-act-label">${window.t('buyer_qr_share')}</span>
                        </button>` : ''}
                </div>
                ${refundHistoryHtml}
                ${itemsHtml}
                <div class="sig-ios-card">
                    <div class="sig-ios-row"><span class="sig-ios-sub">${escapeHtml(window.t('pass_label_payment'))}</span><span class="sig-ios-r is-muted">${escapeHtml(payLabel)}</span></div>
                    ${Number.isFinite(netVal) && netVal > 0 ? `<div class="sig-ios-row"><span class="sig-ios-sub">${escapeHtml(window.t('pass_label_net'))}</span><span class="sig-ios-r is-muted">${escapeHtml(fmtCur(netVal))}</span></div>` : ''}
                    ${Number.isFinite(vatVal) && vatVal > 0 ? `<div class="sig-ios-row"><span class="sig-ios-sub">${escapeHtml(window.t('pass_label_vat'))}</span><span class="sig-ios-r is-muted">${escapeHtml(fmtCur(vatVal))}</span></div>` : ''}
                    <div class="sig-ios-row">
                        <span class="sig-ios-sub">${window.t('ui_receipt')}</span>
                        <button type="button" class="sig-copy-num-btn" id="br-copy-num-btn" data-copy-num="${escapeHtml(num)}">
                            <span>${escapeHtml(num)}</span>
                            <i class="fa-regular fa-copy" aria-hidden="true"></i>
                        </button>
                    </div>
                </div>
                ${termsSlotHtml}
                ${authBlockHtml}
            `;
        }

        const qrBtn = brEls.body?.querySelector('#br-qr-btn');
        const pdfBtn = brEls.body?.querySelector('#br-pdf-btn');
        bindReceiptLibraryPreload(qrBtn, generator => generator.ensureQrLibLoaded());
        bindReceiptLibraryPreload(pdfBtn, generator => generator.ensurePdfLibsLoaded());
        qrBtn?.addEventListener('click', () => openBuyerReceiptQrModal(r));
        pdfBtn?.addEventListener('click', (ev) => downloadBuyerBizReceiptPdf(ev.currentTarget, r.id));
        brEls.body?.querySelector('#br-share-btn')?.addEventListener('click', async () => {
            if (!verifyUrl) return;
            if (typeof navigator.share === 'function') {
                try {
                    await navigator.share({ title: `${num} — ${shopName}`, url: verifyUrl });
                    return;
                } catch (err) {
                    if (err?.name === 'AbortError') return;
                }
            }
            try {
                await copyTextToClipboard(verifyUrl);
                showToast(window.t('buyer_qr_link_copied'), 'success');
            } catch (_) { /* ignore */ }
        });

        brEls.body?.querySelector('#br-auth-toggle')?.addEventListener('click', (ev) => {
            const btn = ev.currentTarget;
            const details = document.getElementById('br-auth-details');
            if (!details) return;
            const isOpen = details.classList.toggle('is-open');
            btn.classList.toggle('is-open', isOpen);
            btn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
        });

        brEls.body?.querySelector('#br-copy-sig-btn')?.addEventListener('click', async (ev) => {
            const btn = ev.currentTarget;
            if (!r.fiscal_hash) return;
            try {
                await copyTextToClipboard(r.fiscal_hash);
                morphCopyButton(btn, 1500);
                showToast(window.t('buyer_qr_sig_copied'), 'success');
            } catch (_) { /* ignore */ }
        });

        brEls.body?.querySelector('#br-copy-num-btn')?.addEventListener('click', async (ev) => {
            const btn = ev.currentTarget;
            try {
                await copyTextToClipboard(num);
                morphCopyButton(btn, 1500);
                showToast(window.t('receipt_msg_copied', { n: num }), 'success');
            } catch (_) { /* ignore */ }
        });

        brEls.body?.querySelectorAll('.pass-line-sn[data-copy-sn]').forEach((snBtn) => {
            snBtn.addEventListener('click', async () => {
                const sn = snBtn.dataset.copySn || '';
                if (!sn) return;
                try {
                    await copyTextToClipboard(sn);
                    const prev = snBtn.textContent;
                    snBtn.textContent = (window.t && window.t('btn_copied')) || 'Copied';
                    snBtn.style.color = 'var(--success)';
                    setTimeout(() => { snBtn.textContent = prev; snBtn.style.color = ''; }, 1400);
                } catch (_) { /* ignore */ }
            });
        });

        if (r.shop_id && currentClient && (!buyerShopInfoCache.has(String(r.shop_id)) || buyerShopInfoCache.get(String(r.shop_id)) === undefined)) {
            const targetId = String(r.id);
            const sKey = String(r.shop_id);
            fetchBuyerShopInfo(currentClient, sKey).then((row) => {
                if (!activeBuyerReceiptInspector || activeBuyerReceiptInspector.kind !== 'business' || String(activeBuyerReceiptInspector.id) !== targetId) return;
                const slot = document.getElementById('br-warranty-terms-slot');
                if (slot) slot.innerHTML = buildBrTermsHtml(row || null);
            });
        }

        if (brEls.foot) {
            brEls.foot.innerHTML = '';
            brEls.foot.style.display = 'none';
        }

        updateInspectorPosition('business', String(r.id));
    }

    function updateInspectorPosition(kind, id) {
        const feedList = getUnifiedFilteredReceipts(currentReceiptsTab);
        const idx = feedList.findIndex((x) => x.kind === kind && String(x.id) === id);
        if (brEls.prevBtn) brEls.prevBtn.disabled = idx <= 0;
        if (brEls.nextBtn) brEls.nextBtn.disabled = idx < 0 || (idx >= feedList.length - 1
            && !needsReceiptPage(currentReceiptsTab));
        syncBuyerReceiptRowHighlight();
    }

    function openBuyerReceiptInspector(receipt, kind = 'business', { animateEntry = true } = {}) {
        if (!receipt || !brEls.drawer) return;
        const isSwitching = !activeBuyerReceiptInspector || activeBuyerReceiptInspector.kind !== kind || String(activeBuyerReceiptInspector.id) !== String(receipt.id);
        if (animateEntry && isSwitching) cancelInspectorDrum(brEls.body);
        if (!activeBuyerReceiptInspector) buyerReceiptListScroll = { left: window.scrollX, top: window.scrollY };
        activeBuyerReceiptInspector = { kind, id: String(receipt.id), receipt };
        setBuyerReceiptLocation(activeBuyerReceiptInspector.id);
        if (kind === 'personal') renderPersonalReceiptInspectorContent(receipt);
        else renderBuyerReceiptInspectorContent(receipt);
        if (isSwitching && brEls.body) {
            brEls.body.scrollTop = 0;
            if (animateEntry && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
                for (const el of [brEls.body, brEls.foot]) {
                    el?.animate?.([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }],
                        { duration: 230, easing: 'cubic-bezier(.22,1,.36,1)' });
                }
            }
        }
        brEls.drawer.classList.add('is-open');
        brEls.drawer.setAttribute('aria-hidden', 'false');
        brEls.backdrop?.classList.add('is-open');
        brEls.backdrop?.setAttribute('aria-hidden', 'false');
        document.documentElement.classList.add('modal-open');
    }

    function closeBuyerReceiptInspector({ historyAction = 'back' } = {}) {
        if (!activeBuyerReceiptInspector) return;
        if (historyAction === 'back' && window.history.state?.[BUYER_RECEIPT_HISTORY_KEY]) {
            if (!returningToBuyerReceipts) {
                returningToBuyerReceipts = true;
                window.history.back();
            }
            return;
        }
        returningToBuyerReceipts = false;
        const closedId = activeBuyerReceiptInspector?.id || null;
        const steppedToOther = Boolean(activeBuyerReceiptInspector?.stepped);
        activeBuyerReceiptInspector = null;
        ++highlightSequence;
        if (historyAction !== 'pop') clearBuyerReceiptLocation();
        cancelInspectorDrum(brEls.body);
        brEls.drawer?.classList.remove('is-open');
        brEls.drawer?.setAttribute('aria-hidden', 'true');
        brEls.backdrop?.classList.remove('is-open');
        brEls.backdrop?.setAttribute('aria-hidden', 'true');
        const hasOtherModal = Boolean(
            document.querySelector('.modal-overlay.active:not(.closing), .modal-overlay.open, .pass-sheet-drawer.is-open')
        );
        if (!hasOtherModal) document.documentElement.classList.remove('modal-open');
        syncBuyerReceiptRowHighlight();
        const scroll = buyerReceiptListScroll;
        buyerReceiptListScroll = null;
        if (steppedToOther && closedId) {
            setTimeout(() => {
                if (activeBuyerReceiptInspector) return;
                const card = findReceiptCard(closedId, '#receipts-feed-root');
                try { card?.scrollIntoView({ behavior: 'instant', block: 'center' }); } catch (_) { /* ignore */ }
            }, 0);
        } else if (scroll && historyAction !== 'replace') {
            // Wait for the browser to finish restoring the underlying history entry.
            setTimeout(() => {
                if (!activeBuyerReceiptInspector) window.scrollTo({ ...scroll, behavior: 'instant' });
            }, 0);
        }
    }

    async function stepBuyerReceiptInspector(delta) {
        const active = activeBuyerReceiptInspector;
        const tab = currentReceiptsTab;
        if (!active || receiptQueryPending) return;
        let feedList = getUnifiedFilteredReceipts(tab);
        const locate = x => x.kind === active.kind && String(x.id) === active.id;
        let idx = feedList.findIndex(locate);
        if (idx === -1) return;
        if (delta > 0 && needsReceiptPage(tab, idx + delta + 1)) {
            try {
                if (!await extendReceiptFeed(currentClient, currentUserId, tab, idx + delta + 1)) return;
            } catch (error) {
                if (error?.name === 'AbortError') return;
                logError('receipts:inspectorPage', error);
                showToast(window.dashboardTranslations?.[getLang()]?.receipt_page_error || 'Could not load receipts.', 'error');
                return;
            }
            if (active !== activeBuyerReceiptInspector || currentReceiptsTab !== tab) return;
            feedList = getUnifiedFilteredReceipts(tab);
            idx = feedList.findIndex(locate);
        }
        const nextIdx = idx + delta;
        const next = feedList[nextIdx];
        if (next) {
            if (nextIdx >= visibleReceiptsFeedLimit) {
                visibleReceiptsFeedLimit = Math.max(visibleReceiptsFeedLimit, nextIdx + 1);
                if (tab === 'business') visibleBusinessReceiptsLimit = Math.max(visibleBusinessReceiptsLimit, nextIdx + 1);
                if (tab === 'personal') visiblePersonalReceiptsLimit = Math.max(visiblePersonalReceiptsLimit, nextIdx + 1);
                renderSplitReceipts(lastBusinessReceipts, lastPersonalReceipts, currentClient, currentUserId, { preservePosition: true });
            }
            animateInspectorDrum(brEls.body, delta, () => {
                if (active !== activeBuyerReceiptInspector || currentReceiptsTab !== tab) return;
                openBuyerReceiptInspector(next.receipt, next.kind, { animateEntry: false });
                if (activeBuyerReceiptInspector) activeBuyerReceiptInspector.stepped = true;
            });
        }
    }

    if (!buyerReceiptInspectorBound && brEls.drawer) {
        buyerReceiptInspectorBound = true;
        attachModalA11y(brEls.drawer, {
            mode: 'is-open',
            backdrop: brEls.backdrop,
            initialFocus: '#br-sheet-close-btn',
            swipeToDismiss: false,
            onClose: closeBuyerReceiptInspector,
        });
        window.addEventListener('popstate', () => {
            ++highlightSequence;
            unresolvedHighlightId = null;
            const id = new URLSearchParams(window.location.search).get('highlight');
            if (id && isReceiptsViewActive()) {
                if (activeBuyerReceiptInspector?.id !== id) focusAndHighlightReceiptCard(id);
            } else if (activeBuyerReceiptInspector) {
                closeBuyerReceiptInspector({ historyAction: 'pop' });
            }
        });
        window.addEventListener('hashchange', () => {
            if (!isReceiptsViewActive()) {
                ++highlightSequence;
                unresolvedHighlightId = null;
                if (activeBuyerReceiptInspector) {
                    closeBuyerReceiptInspector({ historyAction: 'pop' });
                }
            }
        });
        openDirectReceipt = (receipt, kind) => {
            openBuyerReceiptInspector(receipt, kind);
            activeBuyerReceiptInspector.direct = true;
        };

        const openRowFromFeed = (card) => {
            if (!card) return;
            ++highlightSequence;
            const rId = card.dataset.receiptId || card.dataset.id;
            const kind = card.dataset.receiptKind === 'personal' ? 'personal' : 'business';
            if (!rId) return;
            if (activeBuyerReceiptInspector && activeBuyerReceiptInspector.kind === kind && String(activeBuyerReceiptInspector.id) === String(rId)) {
                closeBuyerReceiptInspector();
                return;
            }
            const list = kind === 'personal' ? lastPersonalReceipts : lastBusinessReceipts;
            const receipt = list.find((x) => String(x.id) === String(rId));
            if (receipt) {
                haptic?.(8);
                openBuyerReceiptInspector(receipt, kind);
            }
        };

        const feedEl = document.getElementById('receipts-feed-root');
        feedEl?.addEventListener('click', (e) => {
            if (e.target.closest('button, a, input')) return;
            openRowFromFeed(e.target.closest('.receipt-doc-card'));
        });
        feedEl?.addEventListener('keydown', (e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            const card = e.target.closest('.receipt-doc-card');
            if (!card) return;
            e.preventDefault();
            openRowFromFeed(card);
        });

        brEls.closeBtn?.addEventListener('click', closeBuyerReceiptInspector);
        brEls.backdrop?.addEventListener('click', closeBuyerReceiptInspector);
        attachSheetSwipeToDismiss(brEls.drawer, brEls.backdrop, closeBuyerReceiptInspector, { bodyEl: brEls.body });
        brEls.prevBtn?.addEventListener('click', () => stepBuyerReceiptInspector(-1));
        brEls.nextBtn?.addEventListener('click', () => stepBuyerReceiptInspector(1));

        document.addEventListener('keydown', (e) => {
            if (!activeBuyerReceiptInspector) return;
            if (document.querySelector('.modal-overlay.active, .modal-overlay.open')) return;
            const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
            if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
            if (e.key === 'ArrowUp') { e.preventDefault(); stepBuyerReceiptInspector(-1); }
            else if (e.key === 'ArrowDown') { e.preventDefault(); stepBuyerReceiptInspector(1); }
        });

        window.addEventListener('lang-changed', () => {
            if (!activeBuyerReceiptInspector || renderedInspectorLang === getLang()) return;
            const list = activeBuyerReceiptInspector.kind === 'personal' ? lastPersonalReceipts : lastBusinessReceipts;
            const fresh = list.find((x) => String(x.id) === String(activeBuyerReceiptInspector.id));
            const open = activeBuyerReceiptInspector.direct ? openDirectReceipt : openBuyerReceiptInspector;
            open(fresh || activeBuyerReceiptInspector.receipt, activeBuyerReceiptInspector.kind);
        });

        document.querySelectorAll('.sidebar-nav .nav-item[data-view], .bottom-nav-item[data-view]').forEach((nav) => {
            nav.addEventListener('click', () => {
                highlightSequence++;
                unresolvedHighlightId = null;
                if (!activeBuyerReceiptInspector) return;
                if (nav.dataset.view === 'view-receipts') {
                    closeBuyerReceiptInspector({ historyAction: 'back' });
                } else {
                    closeBuyerReceiptInspector({ historyAction: 'pop' });
                }
            });
        });
    }

    refreshOpenReceipt = () => {
        const active = activeBuyerReceiptInspector;
        if (!active) return;
        const applyFreshReceipt = (target, fresh, { keepDirect = false } = {}) => {
            const sameContent = target.kind === 'personal'
                ? JSON.stringify(stripReceiptFileLinks(fresh)) === JSON.stringify(stripReceiptFileLinks(target.receipt))
                : JSON.stringify(fresh) === JSON.stringify(target.receipt);
            if (sameContent && renderedInspectorLang === getLang()) {
                if (!keepDirect) updateInspectorPosition(target.kind, target.id);
            } else {
                const scrollTop = brEls.body?.scrollTop || 0;
                target.receipt = fresh;
                if (target.kind === 'personal') renderPersonalReceiptInspectorContent(fresh);
                else renderBuyerReceiptInspectorContent(fresh);
                if (brEls.body) brEls.body.scrollTop = scrollTop;
            }
            target.direct = keepDirect;
        };

        const list = active.kind === 'personal' ? lastPersonalReceipts : lastBusinessReceipts;
        const fresh = list.find(x => String(x.id) === active.id);
        if (!fresh) {
            if (!active.direct) {
                const confirmedDeleted = active.kind === 'personal' && deletedPersonalReceiptIds.has(active.id);
                if (!receiptSnapshot || confirmedDeleted) {
                    if (active.kind === 'personal') closeAttachmentsViewerForReceipt(active.id);
                    closeBuyerReceiptInspector({ historyAction: 'replace' });
                }
                return;
            }
            if (receiptSnapshot || navigator.onLine === false || !currentClient || !currentUserId) return;
            const seq = ++openReceiptRefreshSeq;
            const targetId = active.id;
            const targetKind = active.kind;
            const reqClient = currentClient;
            const reqUserId = currentUserId;
            const reqEmail = currentUserEmail;
            fetchSingleReceipt(reqClient, reqUserId, reqEmail, targetId, targetKind)
                .then(({ data, error }) => {
                    if (seq !== openReceiptRefreshSeq) return;
                    const cur = activeBuyerReceiptInspector;
                    if (!cur || !cur.direct || cur.id !== targetId || cur.kind !== targetKind) return;
                    if (error) {
                        logError('receipts:refreshDirect', error);
                        return;
                    }
                    if (!data) {
                        if (!receiptSnapshot) {
                            if (targetKind === 'personal') closeAttachmentsViewerForReceipt(targetId);
                            closeBuyerReceiptInspector({ historyAction: 'replace' });
                        }
                        return;
                    }
                    applyFreshReceipt(cur, data, { keepDirect: true });
                })
                .catch((err) => {
                    if (seq === openReceiptRefreshSeq) logError('receipts:refreshDirect', err);
                });
            return;
        }
        ++openReceiptRefreshSeq;
        applyFreshReceipt(active, fresh, { keepDirect: false });
    };
    refreshOpenReceipt();

    document.querySelectorAll('.btn-show-biz-qr').forEach(btn => {
        btn.addEventListener('click', () => {
            const r = lastBusinessReceipts.find((x) => String(x.id) === String(btn.dataset.receiptId));
            if (r) openBuyerReceiptQrModal(r);
        });
    });

    async function downloadBuyerBizReceiptPdf(btn, receiptId) {
        if (!btn || !receiptId || btn.disabled) return;
        const iconSlot = btn.querySelector('.sig-act-circle') || btn;
        const originalHTML = iconSlot.innerHTML;
        btn.disabled = true;
        iconSlot.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin" aria-hidden="true"></i>';
        try {
            const cachedReceipt = lastBusinessReceipts.find((x) => String(x.id) === String(receiptId))
                || (activeBuyerReceiptInspector?.kind === 'business' && String(activeBuyerReceiptInspector.id) === String(receiptId)
                    ? activeBuyerReceiptInspector.receipt
                    : null);
            const { ensurePdfLibsLoaded, downloadReceiptPDF } = await loadReceiptGenerator();
            let receipt = null;
            if (navigator.onLine !== false) {
                try {
                    const userPhoneForPdf = await fetchCurrentUserPhone(client, userId);
                    const pdfOrFilter = buildBuyerReceiptOrFilter({ userId, email: currentUserEmail, phone: userPhoneForPdf });
                    let [pdfRes] = await Promise.all([
                        pdfOrFilter ? client
                            .from('business_receipts')
                            .select(BUYER_BUSINESS_RECEIPT_WITH_ITEMS_SELECT)
                            .eq('id', receiptId)
                            .or(pdfOrFilter)
                            .order('sort_order', { referencedTable: 'receipt_items', ascending: true })
                            .single()
                            : { data: null, error: new Error('Receipt not found') },
                        ensurePdfLibsLoaded(),
                    ]);

                    if (pdfRes.error && pdfRes.error.code === '42703' && currentUserEmail) {
                        pdfRes = await client
                            .from('business_receipts')
                            .select(BUYER_BUSINESS_RECEIPT_WITH_ITEMS_SELECT)
                            .eq('id', receiptId)
                            .eq('customer_email', currentUserEmail)
                            .order('sort_order', { referencedTable: 'receipt_items', ascending: true })
                            .single();
                    }

                    if (!pdfRes.error && pdfRes.data) {
                        receipt = pdfRes.data;
                    } else if (!cachedReceipt) {
                        throw pdfRes.error || new Error('Receipt not found');
                    }
                } catch (fetchErr) {
                    if (!cachedReceipt) throw fetchErr;
                    await ensurePdfLibsLoaded();
                }
            } else {
                await ensurePdfLibsLoaded();
            }

            if (!receipt) {
                if (!cachedReceipt) throw new Error('Receipt not found');
                receipt = { ...cachedReceipt };
            }

            if (navigator.onLine !== false && (!Array.isArray(receipt.receipt_items) || receipt.receipt_items.length === 0)) {
                try {
                    const { data: items } = await client
                        .from('receipt_items')
                        .select('*')
                        .eq('receipt_id', receipt.id)
                        .order('sort_order');
                    if (items?.length) receipt.receipt_items = items;
                } catch (_) { }
            }

            let shopMeta = {};
            if (receipt.shop_id) {
                const cached = buyerShopInfoCache.get(String(receipt.shop_id));
                if (cached) {
                    shopMeta = cached;
                } else if (navigator.onLine !== false) {
                    try {
                        const { data: sData } = await client
                            .rpc('get_shop_public_info', { p_shop_id: receipt.shop_id });
                        const row = Array.isArray(sData) ? sData[0] : sData;
                        if (row) {
                            shopMeta = row;
                            buyerShopInfoCache.set(String(receipt.shop_id), row);
                        }
                    } catch (_) { }
                }
            }

            const mockShop = {
                shop_name: receipt.shop_name || shopMeta.shop_name || 'Partner Store',
                address: receipt.address || shopMeta.address || '',
                country: receipt.country || shopMeta.country || null,
                currency: receipt.currency || 'EUR',
                tax_id: receipt.tax_id || shopMeta.tax_id || '',
                logo_path: receipt.logo_path || shopMeta.logo_path || null,
                contact_email: shopMeta.contact_email || '',
                contact_phone: shopMeta.contact_phone || '',
                warranty_terms: Number(receipt.sig_version ?? 1) >= 3
                    ? (receipt.warranty_terms || '')
                    : (receipt.warranty_terms ?? shopMeta.warranty_terms ?? '')
            };
            await downloadReceiptPDF(receipt, mockShop);
        } catch (e) {
            logError('receipts:pdfGen', e);
            showToast(
                window.t('receipt_msg_pdf'),
                'error'
            );
        } finally {
            iconSlot.innerHTML = originalHTML;
            btn.disabled = false;
        }
    }

    document.querySelectorAll('.btn-download-biz').forEach(btn => {
        btn.addEventListener('click', () => {
            downloadBuyerBizReceiptPdf(btn, btn.dataset.receiptId);
        });
    });

    document.querySelectorAll('.btn-delete-receipt').forEach(btn => {
        btn.addEventListener('click', () => {
            pendingDeleteId = btn.dataset.id;
            const cached = (lastPersonalReceipts || []).find(x => String(x.id) === String(btn.dataset.id));
            pendingDeleteRevision = cached?.revision ?? null;
            const delModal = document.getElementById('delete-receipt-modal');
            if (delModal?._closeTimer) {
                clearTimeout(delModal._closeTimer);
                delModal._closeTimer = null;
                delModal.classList.remove('closing');
            }
            delModal?.classList.add('active');
            document.documentElement.classList.add('modal-open');
        });
    });
}

let availableLinkItemsList = [];
let availableLinkItemsById = new Map();
let busyLinkedItemIds = new Set();

function renderLinkItemSelectOptions(selectedIds = []) {
    const select = document.getElementById('linked-item-select');
    if (!select) return;
    const selectedSet = new Set((selectedIds || []).map(String));
    const lang = getLang();
    const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};

    const placeholderOpt = select.querySelector('option[value=""]');
    if (placeholderOpt) {
        if (selectedSet.size > 0) {
            placeholderOpt.textContent = window.t('option_link_another');
            placeholderOpt.setAttribute('data-i18n', 'option_link_another');
        } else {
            placeholderOpt.textContent = t.option_no_link || (lang === 'ru' ? 'Не привязывать' : "Don't link");
            placeholderOpt.setAttribute('data-i18n', 'option_no_link');
        }
    }

    Array.from(select.options).forEach((opt) => {
        if (opt.value !== '') opt.remove();
    });
    select.value = '';

    availableLinkItemsList.forEach((item) => {
        const idStr = String(item.id);
        if (busyLinkedItemIds.has(idStr) || selectedSet.has(idStr)) return;
        const opt = document.createElement('option');
        opt.value = idStr;
        opt.textContent = item.name;
        opt.dataset.price = item.price ?? '';
        opt.dataset.date = item.purchase_date || '';
        opt.dataset.store = item.store_name || '';
        opt.dataset.name = item.name || '';
        opt.dataset.currency = item.currency || 'EUR';
        const icon = deviceIconMarkup(item.type);
        if (icon) {
            opt.setAttribute('data-icon', icon);
        }
        select.appendChild(opt);
    });

    if (select._cs) {
        select._cs.refresh();
    } else if (typeof CustomSelect !== 'undefined') {
        CustomSelect.refreshAll();
    }
}

let itemSelectLastLoadFailed = false;

function setItemSelectErrorUI(select, show, onRetry) {
    const parent = select?.closest('.form-group') || select?.parentElement;
    if (!parent) return;
    let errEl = parent.querySelector('#linked-items-load-err');
    if (!show) {
        errEl?.remove();
        return;
    }
    if (!errEl) {
        errEl = document.createElement('div');
        errEl.id = 'linked-items-load-err';
        errEl.className = 'form-hint';
        errEl.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:6px;color:var(--error,#dc2626);';
        errEl.setAttribute('role', 'alert');
        parent.appendChild(errEl);
    }
    const errText = window.t('load_error') || 'Failed to load items list';
    const retryText = window.t('ui_retry') || 'Try again';
    errEl.innerHTML = `<span>${escapeHtml(errText)}</span><button type="button" class="btn btn-outline btn-sm" style="padding:2px 10px;font-size:0.78rem;">${escapeHtml(retryText)}</button>`;
    errEl.querySelector('button')?.addEventListener('click', () => {
        if (typeof onRetry === 'function') onRetry();
    }, { once: true });
}

async function populateItemSelect(userId, client, { excludeReceiptId = null, selectedItemIds = [], onLoaded = null } = {}) {
    const select = document.getElementById('linked-item-select');
    if (!select) return { ok: false };

    let itemsRes;
    let linksRes;
    let legacyRes;
    try {
        [itemsRes, linksRes, legacyRes] = await Promise.all([
            readPages(options => client
                .from('items')
                .select('id, name, price, purchase_date, store_name, type, currency', options)
                .eq('user_id', userId)
                .order('name')),
            readPages(options => client
                .from('receipt_item_links')
                .select('receipt_id, item_id', options)
                .eq('user_id', userId), 'item_id'),
            readPages(options => client
                .from('receipts')
                .select('id, item_id', options)
                .eq('user_id', userId)
                .not('item_id', 'is', null)),
        ]);
    } catch (err) {
        itemsRes = { data: null, error: err };
        linksRes = { data: null, error: err };
        legacyRes = { data: null, error: err };
    }

    if (itemsRes?.error || linksRes?.error || legacyRes?.error) {
        itemSelectLastLoadFailed = true;
        setItemSelectErrorUI(select, true, () => {
            populateItemSelect(userId, client, { excludeReceiptId, selectedItemIds, onLoaded })
                .then((res) => { if (res?.ok && typeof onLoaded === 'function') onLoaded(); })
                .catch(() => {});
        });
        renderLinkItemSelectOptions(selectedItemIds);
        return { ok: false, error: itemsRes?.error || linksRes?.error || legacyRes?.error };
    }

    itemSelectLastLoadFailed = false;
    setItemSelectErrorUI(select, false);

    const itemsData = itemsRes.data;
    const linkRows = linksRes.data;
    const legacyReceipts = legacyRes.data;

    const excludeIdStr = excludeReceiptId ? String(excludeReceiptId) : null;
    const busy = new Set();
    (linkRows || []).forEach((row) => {
        if (!row?.item_id) return;
        if (excludeIdStr && String(row.receipt_id) === excludeIdStr) return;
        busy.add(String(row.item_id));
    });
    (legacyReceipts || []).forEach((row) => {
        if (!row?.item_id) return;
        if (excludeIdStr && String(row.id) === excludeIdStr) return;
        busy.add(String(row.item_id));
    });

    availableLinkItemsList = Array.isArray(itemsData) ? itemsData : [];
    availableLinkItemsById = new Map(availableLinkItemsList.map((it) => [String(it.id), it]));
    busyLinkedItemIds = busy;

    renderLinkItemSelectOptions(selectedItemIds);
    return { ok: true };
}

function syncModalOpenClass() {
    if (!document.querySelector('.modal-overlay.active:not(.closing), .modal.active:not(.closing), .pass-sheet-drawer.is-open')) {
        document.documentElement.classList.remove('modal-open');
    }
}

function renderPendingDeleteCleanupBanner(client, userId) {
    const existingEl = document.getElementById('receipts-pending-cleanup-banner');
    const entries = loadPendingDeleteCleanups(userId).filter((e) => e.dbDeleted && e.paths.length > 0);
    if (!entries.length) {
        existingEl?.remove();
        return;
    }
    const feedRoot = document.getElementById('receipts-feed-root');
    if (!feedRoot) return;

    const totalFiles = entries.reduce((sum, e) => sum + e.paths.length, 0);
    const tpl = window.t('receipt_cleanup_pending_notice')
        || 'Receipt deleted, but {count} file(s) could not be removed from storage. Retry cleanup.';
    const retryLabel = window.t('receipt_cleanup_retry_btn') || 'Retry cleanup';

    const banner = existingEl || document.createElement('div');
    banner.id = 'receipts-pending-cleanup-banner';
    banner.className = 'snapshot-notice is-cleanup';
    banner.setAttribute('role', 'status');
    banner.innerHTML = `
        <span><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> ${escapeHtml(tpl.replace('{count}', String(totalFiles)))}</span>
        <button type="button" class="btn btn-outline btn-sm" id="receipts-retry-cleanup-btn">
            <i class="fa-solid fa-rotate-right" aria-hidden="true"></i>
            <span>${escapeHtml(retryLabel)}</span>
        </button>`;
    if (!existingEl) feedRoot.before(banner);

    const retryBtn = banner.querySelector('#receipts-retry-cleanup-btn');
    retryBtn?.addEventListener('click', async () => {
        if (retryBtn.disabled) return;
        retryBtn.disabled = true;
        const origHtml = retryBtn.innerHTML;
        retryBtn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin" aria-hidden="true"></i>';
        let anyRemaining = false;
        let anyCompleted = false;
        try {
            const currentEntries = loadPendingDeleteCleanups(userId).filter((e) => e.dbDeleted && e.paths.length > 0);
            for (const entry of currentEntries) {
                const res = await executePersonalReceiptDelete({
                    client,
                    userId,
                    receiptId: entry.receiptId,
                    receiptName: entry.receiptName,
                    cachedPaths: entry.paths,
                });
                if (res.status === 'deleted') anyCompleted = true;
                else anyRemaining = true;
            }
            renderPendingDeleteCleanupBanner(client, userId);
            if (!anyRemaining && anyCompleted) {
                haptic(10);
                showToast(window.t('receipt_msg_deleted'), 'success');
            } else if (anyRemaining) {
                showToast(
                    window.t('receipt_msg_delete_files_retry')
                        || 'Receipt removed, but some files could not be deleted from storage. Retry cleanup.',
                    'warning'
                );
            }
        } catch (err) {
            logError('receipts:retryStorageCleanup', err);
            showToast(window.t('receipt_msg_delete_files_retry') || window.t('receipt_msg_delete_error'), 'warning');
        } finally {
            if (retryBtn.isConnected) {
                retryBtn.innerHTML = origHtml;
                retryBtn.disabled = false;
            }
        }
    });
}

function setupDeleteModal(client, userId) {
    const modal = document.getElementById('delete-receipt-modal');
    const confirmBtn = document.getElementById('confirm-delete-receipt');
    const cancelBtn = document.getElementById('cancel-delete-receipt');

    function closeDeleteModal() {
        if (modal?.classList.contains('closing')) return;
        modal?.classList.add('closing');
        modal._closeTimer = setTimeout(() => {
            modal._closeTimer = null;
            modal?.classList.remove('active', 'closing');
            syncModalOpenClass();
            pendingDeleteId = null;
            pendingDeleteRevision = null;
        }, 250);
    }

    attachModalA11y(modal, { mode: 'active', onClose: closeDeleteModal });

    cancelBtn?.addEventListener('click', closeDeleteModal);
    modal?.addEventListener('click', (e) => { if (e.target === modal) closeDeleteModal(); });

    reconcilePendingDeleteCleanups({ client, userId })
        .then(() => renderPendingDeleteCleanupBanner(client, userId))
        .catch(() => renderPendingDeleteCleanupBanner(client, userId));

    confirmBtn?.addEventListener('click', async () => {
        const deletedId = pendingDeleteId;
        if (!deletedId) return;

        const deletedIdKey = String(deletedId);
        const cachedRec = (lastPersonalReceipts || []).find(x => String(x.id) === deletedIdKey) || null;
        const expectedRevision = pendingDeleteRevision ?? cachedRec?.revision ?? null;
        const cachedPaths = collectReceiptAttachmentPaths(userId, cachedRec);
        const originalHTML = confirmBtn.innerHTML;
        confirmBtn.disabled = true;
        confirmBtn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i>';

        try {
            const res = await executePersonalReceiptDelete({
                client,
                userId,
                receiptId: deletedId,
                receiptName: cachedRec?.receipt_name || '',
                expectedRevision,
                cachedPaths,
            });

            if (res.status === 'storage_unavailable') {
                showToast(
                    window.t('receipt_delete_storage_unavailable')
                        || 'Cannot prepare safe file cleanup because browser storage is full or unavailable. Free up space and try deleting again.',
                    'warning'
                );
                return;
            }

            if (res.status === 'conflict') {
                showToast(
                    window.t('receipt_delete_conflict')
                        || 'This receipt was modified in another tab. Refreshing the latest version.',
                    'warning'
                );
                closeDeleteModal();
                await loadAllReceipts(currentUserEmail, userId, client, { silent: true });
                await populateItemSelect(userId, client);
                return;
            }

            await invalidateSavedReceipt(userId, deletedId, { deleted: true });
            lastPersonalReceipts = lastPersonalReceipts.filter(r => String(r.id) !== deletedIdKey);
            closeAttachmentsViewerForReceipt(deletedIdKey);
            if (activeBuyerReceiptInspector?.kind === 'personal' && activeBuyerReceiptInspector.id === deletedIdKey) {
                document.getElementById('br-sheet-close-btn')?.click();
            }

            if (res.status === 'cleanup_incomplete') {
                logError('receipts:storageDelete', res.error || new Error('storage_remove_unconfirmed'));
                showToast(
                    window.t('receipt_msg_delete_files_retry')
                        || 'Receipt removed, but some files could not be deleted from storage. Retry cleanup.',
                    'warning'
                );
                closeDeleteModal();
                renderPendingDeleteCleanupBanner(client, userId);
                await loadAllReceipts(currentUserEmail, userId, client, { silent: true });
                await populateItemSelect(userId, client);
                window.dispatchEvent(new CustomEvent('valuon:items-receipt-link-changed'));
                return;
            }

            renderPendingDeleteCleanupBanner(client, userId);
            haptic(10);
            showToast(window.t('receipt_msg_deleted'), 'success');
            closeDeleteModal();

            const deletedCard = findReceiptCard(deletedId, '#receipts-feed-root');
            if (deletedCard) {
                await new Promise((resolve) => collapseAndRemove(deletedCard, resolve));
            }

            await loadAllReceipts(currentUserEmail, userId, client, { silent: true });
            await populateItemSelect(userId, client);
            window.dispatchEvent(new CustomEvent('valuon:items-receipt-link-changed'));

        } catch (err) {
            logError('receipts:delete', err);
            showToast(
                window.t('receipt_msg_delete_error'),
                'error'
            );
        } finally {
            confirmBtn.innerHTML = originalHTML;
            confirmBtn.disabled = false;
        }
    });
}


function createUploadModal(client, userId) {
    const modal = document.getElementById('upload-modal');
    const closeBtn = document.getElementById('close-upload-modal');
    const cancelBtn = document.getElementById('cancel-upload-modal');
    const form = document.getElementById('upload-receipt-form');
    const fileInput = document.getElementById('modal-file-input');
    const fileNameDisplay = document.getElementById('file-name-display');
    const miniDropZone = document.getElementById('modal-drop-zone');
    const linkedItemSelect = document.getElementById('linked-item-select');

    if (!modal || !form) {
        return { open: () => { }, openEdit: () => { }, setFile: () => { }, addFiles: () => { } };
    }

    const modalTitleEl = modal.querySelector('.modal-header h2');
    const modalSubmitBtn = form.querySelector('button[type="submit"]');
    let editingReceiptId = null;
    let editOpenSeq = 0;

    const receiptNameInput = form.querySelector('[name="receipt_name"]');
    const amountInput = form.querySelector('[name="amount"]');
    const dateInput = form.querySelector('[name="purchase_date"]');
    if (dateInput) {
        const now = new Date();
        dateInput.max = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    }
    const storeInput = form.querySelector('[name="store_name"]');
    const currencySelect = form.querySelector('[name="currency"]');
    const userEditedFields = new Set();
    let isApplyingOcr = false;
    const ocrFieldMap = {
        store: storeInput,
        amount: amountInput,
        date: dateInput,
        name: receiptNameInput,
        currency: currencySelect,
    };

    function getOcrFieldContainer(el) {
        if (!el) return null;
        return el.closest('.input-group, .form-group') || el.parentElement;
    }

    function clearFieldOcrConfidence(keyOrEl) {
        const el = typeof keyOrEl === 'string' ? ocrFieldMap[keyOrEl] : keyOrEl;
        const container = getOcrFieldContainer(el);
        if (!container) return;
        container.classList.remove('ocr-field-high', 'ocr-field-medium', 'ocr-field-low');
        container.querySelector('.ocr-conf-badge')?.remove();
    }

    function clearAllOcrConfidence() {
        Object.keys(ocrFieldMap).forEach((k) => clearFieldOcrConfidence(k));
    }

    function setFieldOcrConfidence(el, level) {
        const container = getOcrFieldContainer(el);
        if (!container) return;
        clearFieldOcrConfidence(el);
        const norm = level === 'high' || level === 'medium' || level === 'low' ? level : 'medium';
        container.classList.add(`ocr-field-${norm}`);
        const label = container.querySelector('label');
        if (!label) return;
        const labels = {
            high: window.t('ocr_conf_high'),
            medium: window.t('ocr_conf_medium'),
            low: window.t('ocr_conf_low'),
        };
        const badge = document.createElement('span');
        badge.className = `ocr-conf-badge is-${norm}`;
        badge.textContent = labels[norm];
        label.appendChild(badge);
    }

    const markUserEdited = (key) => {
        if (!isApplyingOcr) {
            userEditedFields.add(key);
            clearFieldOcrConfidence(key);
        }
    };
    storeInput?.addEventListener('input', () => markUserEdited('store'));
    amountInput?.addEventListener('input', () => markUserEdited('amount'));
    dateInput?.addEventListener('change', () => markUserEdited('date'));
    receiptNameInput?.addEventListener('input', () => markUserEdited('name'));
    currencySelect?.addEventListener('change', () => markUserEdited('currency'));
    const lockIcons = form.querySelectorAll('.lock-icon');
    const linkHint = document.getElementById('link-hint');
    const linkedItemsChipsEl = document.getElementById('linked-items-chips');
    const lockedFields = [receiptNameInput, amountInput, dateInput, storeInput];
    let selectedLinkedItemIds = [];

    function updateAmountSuffix() {
        const suffix = form.querySelector('.input-with-lock .suffix-hint');
        if (suffix && typeof window.currencySymbol === 'function') {
            suffix.textContent = window.currencySymbol(currencySelect?.value || userDefaultCurrency);
        }
    }
    currencySelect?.addEventListener('change', updateAmountSuffix);

    function updateHintText(linkedCount = 0) {
        if (!linkHint) return;
        const lang = getLang();
        const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
        linkHint.classList.remove('locked');
        if (linkedCount > 0) {
            linkHint.textContent = t.link_hint_prefilled
                || (window.t('link_hint_prefilled'));
        } else {
            linkHint.textContent = window.t('link_hint_manual');
        }
    }

    function setFieldLock(input, locked) {
        if (!input) return;
        input.readOnly = locked;
        if (input._cdp) input._cdp.setLocked(locked);
        const group = input.closest('.input-group');
        group?.querySelector('.lock-icon')?.classList.toggle('hidden', !locked);
    }

    function setFieldsLocked(locked) {
        lockedFields.forEach(input => setFieldLock(input, locked));
        if (currencySelect) {
            currencySelect.disabled = locked;
            currencySelect.closest('.input-group')?.querySelector('.lock-icon')?.classList.toggle('hidden', !locked);
            if (typeof CustomSelect !== 'undefined') CustomSelect.refreshAll();
        }
        if (!locked) {
            lockIcons.forEach(icon => icon.classList.add('hidden'));
        }
        updateHintText(selectedLinkedItemIds.length);
        syncOcrBarVisibility();
    }

    function renderLinkedItemChips() {
        if (linkedItemsChipsEl) {
            if (selectedLinkedItemIds.length === 0) {
                linkedItemsChipsEl.innerHTML = '';
                linkedItemsChipsEl.classList.add('hidden');
            } else {
                const lang = getLang();
                const removeLabel = window.t('pass_label_unlink_item');
                linkedItemsChipsEl.innerHTML = selectedLinkedItemIds.map((idStr) => {
                    const it = availableLinkItemsById.get(idStr);
                    const name = it?.name || `#${idStr}`;
                    return `<span class="linked-item-chip" role="listitem" data-item-id="${escapeHtml(idStr)}">
                        <span class="linked-item-chip-name" title="${escapeHtml(name)}">${escapeHtml(name)}</span>
                        <button type="button" class="linked-item-chip-remove" data-remove-linked-item="${escapeHtml(idStr)}" aria-label="${escapeHtml(removeLabel)}" title="${escapeHtml(removeLabel)}">
                            <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                        </button>
                    </span>`;
                }).join('');
                linkedItemsChipsEl.classList.remove('hidden');
            }
        }
        renderLinkItemSelectOptions(selectedLinkedItemIds);
        updateHintText(selectedLinkedItemIds.length);
        if (storeInput) storeInput.required = !editingReceiptId || selectedLinkedItemIds.length === 0;
        syncOcrBarVisibility();
        syncUploadSubmitState();
    }

    function autofillFromSelectedItems({ preserveExisting = false } = {}) {
        const items = selectedLinkedItemIds
            .map((idStr) => availableLinkItemsById.get(idStr))
            .filter(Boolean);
        if (items.length === 0) {
            updateHintText(0);
            return;
        }
        const first = items[0];
        const autoName = items.length === 1
            ? String(first.name || '').trim()
            : `${String(first.name || '').trim()} +${items.length - 1}`;

        const currencies = [...new Set(items.map((it) => String(it.currency || '').trim()).filter(Boolean))];
        const sameCurrency = currencies.length <= 1;
        const sumPrice = sameCurrency
            ? items.reduce((acc, it) => {
                const p = Number(it.price);
                return Number.isFinite(p) && p > 0 ? acc + p : acc;
            }, 0)
            : 0;
        const firstDate = items.map((it) => it.purchase_date ? String(it.purchase_date).slice(0, 10) : '').find(Boolean) || '';
        const firstStore = items.map((it) => String(it.store_name || '').trim()).find(Boolean) || '';
        const firstCurrency = currencies[0] || '';

        if (receiptNameInput && autoName && !userEditedFields.has('name') && (!preserveExisting || !receiptNameInput.value.trim())) {
            receiptNameInput.value = autoName;
        }
        if (amountInput && sumPrice > 0 && !userEditedFields.has('amount') && (!preserveExisting || !amountInput.value.trim())) {
            amountInput.value = String(Number(sumPrice.toFixed(2)));
        }
        if (dateInput && firstDate && !userEditedFields.has('date') && (!preserveExisting || !dateInput.value)) {
            dateInput.value = firstDate;
            if (dateInput._cdp) dateInput._cdp.syncDisplay();
        }
        if (storeInput && firstStore && !userEditedFields.has('store') && (!preserveExisting || !storeInput.value.trim())) {
            storeInput.value = firstStore;
        }
        if (currencySelect && firstCurrency && !userEditedFields.has('currency') && (!preserveExisting || !currencySelect.value)) {
            currencySelect.value = firstCurrency;
            if (typeof CustomSelect !== 'undefined') CustomSelect.refreshAll();
            updateAmountSuffix();
        }
        setFieldsLocked(false);
        syncUploadSubmitState();
    }

    function clearLockedFields() {
        lockedFields.forEach(input => { if (input && input.readOnly) input.value = ''; });
        if (currencySelect && currencySelect.disabled) {
            currencySelect.value = userDefaultCurrency;
            if (typeof CustomSelect !== 'undefined') CustomSelect.refreshAll();
            updateAmountSuffix();
        }
        syncUploadSubmitState();
    }

    function setUploadModalMode(isEdit) {
        const lang = getLang();
        const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
        if (modalTitleEl) {
            const titleKey = isEdit ? 'modal_edit_receipt' : 'modal_upload_receipt';
            modalTitleEl.setAttribute('data-i18n', titleKey);
            modalTitleEl.textContent = isEdit
                ? (window.t('modal_edit_receipt'))
                : (window.t('modal_upload_receipt'));
        }
        if (modalSubmitBtn) {
            const btnKey = isEdit ? 'btn_save' : 'btn_submit_upload';
            modalSubmitBtn.setAttribute('data-i18n', btnKey);
            modalSubmitBtn.textContent = isEdit
                ? (window.t('btn_save'))
                : (window.t('btn_submit_upload'));
        }
    }

    // Keep the baseline tied to the form, even when the feed refreshes underneath it.
    const review = document.getElementById('receipt-edit-review') || document.createElement('div');
    if (!review.isConnected) {
        // A PWA can still have the previous dashboard shell during an update.
        review.id = 'receipt-edit-review';
        review.setAttribute('role', 'status');
        review.tabIndex = -1;
        review.hidden = true;
        form.prepend(review);
    }
    const editFields = [
        [receiptNameInput, 'label_receipt_name'], [storeInput, 'label_store_name'],
        [amountInput, 'label_amount'], [dateInput, 'label_purchase_date'],
        [currencySelect, 'label_receipt_currency'],
    ];
    let editBase = null;
    let editBlocked = false;
    let editingReceiptSnapshot = null;

    function hasEditChanges() {
        if (!editingReceiptId || !editBase) return true;
        const fieldsChanged = editFields.some(([input], i) => (input?.value ?? '') !== editBase.fields[i]);
        const linksChanged = selectedLinkedItemIds.join(',') !== editBase.ids.join(',');
        const filesChanged = selectedFiles.some((f) => f.kind === 'new')
            || pendingRemovalPaths.size > 0
            || selectedFiles.length !== editBase.paths.length
            || selectedFiles.some((f, i) => f.path !== editBase.paths[i]);
        return fieldsChanged || linksChanged || filesChanged;
    }

    function syncUploadSubmitState() {
        if (!modalSubmitBtn) return;
        if (isSubmitting || editBlocked) {
            modalSubmitBtn.disabled = true;
            return;
        }
        const receiptNameOk = Boolean(String(receiptNameInput?.value || '').trim());
        const storeOk = Boolean(String(storeInput?.value || '').trim())
            || (Boolean(editingReceiptId) && selectedLinkedItemIds.length > 0);
        const rawAmountStr = String(amountInput?.value ?? '').trim();
        const parsedAmount = rawAmountStr === '' ? NaN : Number(rawAmountStr);
        const amountOk = rawAmountStr !== ''
            && Number.isFinite(parsedAmount)
            && parsedAmount >= 0
            && !amountInput?.validity?.badInput;
        const dateOk = Boolean(String(dateInput?.value || '').trim());
        const filesOk = editingReceiptId
            ? selectedFiles.length > 0
            : selectedFiles.some((entry) => entry.kind === 'new');
        const requiredOk = receiptNameOk && storeOk && amountOk && dateOk && filesOk;
        const isDirty = !editingReceiptId || hasEditChanges();
        modalSubmitBtn.disabled = !(requiredOk && isDirty);
    }

    form.addEventListener('input', syncUploadSubmitState);
    form.addEventListener('change', syncUploadSubmitState);

    function resetEditReview() {
        editBase = null;
        editBlocked = false;
        editingReceiptSnapshot = null;
        review.replaceChildren();
        review.hidden = true;
        syncUploadSubmitState();
    }

    function reviewLine(text, action) {
        const el = document.createElement(action ? 'button' : 'p');
        el.textContent = text;
        if (action) {
            el.type = 'button';
            el.className = 'btn btn-outline';
            el.addEventListener('click', action);
        }
        review.append(el);
        return el;
    }

    function blockEdit(message, retry = true) {
        editBlocked = true;
        modalSubmitBtn.disabled = true;
        review.hidden = false;
        review.replaceChildren();
        if (message === 'receipt_edit_conflict') {
            const heading = document.createElement('h3');
            const icon = document.createElement('i');
            icon.className = 'fa-solid fa-triangle-exclamation';
            icon.setAttribute('aria-hidden', 'true');
            heading.append(icon, window.t('receipt_edit_conflict_title'));
            review.append(heading);
        }
        reviewLine(window.t(message));
        if (retry) reviewLine(window.t('receipt_edit_reload'), reloadEdit);
        review.focus();
    }

    async function reloadEdit(event) {
        const seq = editOpenSeq;
        const button = event.currentTarget;
        button.disabled = true;
        try {
            const { data, error } = await fetchSingleReceipt(client, userId, null, editingReceiptId, 'personal');
            if (seq !== editOpenSeq) return;
            if (error) throw error;
            if (!data) return blockEdit('receipt_edit_missing', false);
            if (!data.revision) return blockEdit('receipt_edit_unversioned');

            // Only offer the user's own changes. Never copy a removed server path or
            // reinstate a deleted item when switching to the new revision.
            const changes = editFields.flatMap(([input, label], i) =>
                input.value === editBase.fields[i] ? [] : [{ input, label, value: input.value }]);
            const files = selectedFiles.filter(f => f.kind === 'new').map(f => f.file);
            const draftLinks = selectedLinkedItemIds.map(id => availableLinkItemsById.get(id)?.name || '#' + id);
            const linksChanged = selectedLinkedItemIds.join() !== editBase.ids.join();
            const fileNames = selectedFiles.map(f => f.file?.name || f.name);
            const filesChanged = files.length || pendingRemovalPaths.size ||
                selectedFiles.some((f, i) => f.path !== editBase.paths[i]);
            await applyConfirmedPersonalReceipt(userId, client, data, { keepFreshRevision: true });
            openEdit(data);
            review.hidden = false;
            reviewLine(window.t('receipt_edit_review'));
            for (const { input, label, value } of changes) {
                if (value === input.value) continue;
                const line = reviewLine(window.t('receipt_edit_apply') + ' · ' + window.t(label) +
                    ' (' + (input.value || '—') + ' → ' + (value || '—') + ')', () => {
                    input.value = value;
                    input._cdp?.syncDisplay();
                    input._cs?.refresh();
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                    input.dispatchEvent(new Event('change', { bubbles: true }));
                    line.disabled = true;
                });
            }
            if (linksChanged) reviewLine(window.t('label_linked_items') + ' · ' + (draftLinks.join(', ') || '—'));
            if (filesChanged) reviewLine(window.t('label_receipt_file') + ' · ' + (fileNames.join(', ') || '—'));
            for (const file of files) {
                const line = reviewLine(window.t('receipt_edit_apply') + ' · ' + file.name, async () => {
                    line.disabled = true;
                    if (!await addFiles([file])) line.disabled = false;
                });
            }
            review.focus();
        } catch (error) {
            if (seq !== editOpenSeq) return;
            logError('receipts:reloadEdit', error);
            button.disabled = false;
            showToast(window.t('receipt_page_error'), 'error');
        }
    }

    function open() {
        if (isSubmitting) return;
        resetEditReview();
        editOpenSeq++;
        editingReceiptId = null;
        userEditedFields.clear();
        if (modal._closeTimer) {
            clearTimeout(modal._closeTimer);
            modal._closeTimer = null;
            modal.classList.remove('closing');
        }
        modal.classList.add('active');
        document.documentElement.classList.add('modal-open');
        setUploadModalMode(false);
        selectedLinkedItemIds = [];
        userEditedFields.clear();
        clearSelectedFile();
        clearLockedFields();
        setFieldsLocked(false);
        renderLinkedItemChips();
        if (dateInput) {
            const now = new Date();
            const y = now.getFullYear();
            const m = String(now.getMonth() + 1).padStart(2, '0');
            const d = String(now.getDate()).padStart(2, '0');
            dateInput.max = `${y}-${m}-${d}`;
            dateInput.value = `${y}-${m}-${d}`;
            if (dateInput._cdp) dateInput._cdp.syncDisplay();
        }
        if (currencySelect) {
            currencySelect.value = userDefaultCurrency;
            if (typeof CustomSelect !== 'undefined') CustomSelect.refreshAll();
        }
        updateAmountSuffix();
        syncUploadSubmitState();
        populateItemSelect(userId, client, { selectedItemIds: selectedLinkedItemIds })
            .then(() => renderLinkedItemChips())
            .catch(() => { });
    }

    function openEdit(rec) {
        if (!rec || isSubmitting) return;
        resetEditReview();
        const openSeq = ++editOpenSeq;
        editingReceiptId = rec.id;
        editingReceiptSnapshot = rec;
        if (modal._closeTimer) {
            clearTimeout(modal._closeTimer);
            modal._closeTimer = null;
            modal.classList.remove('closing');
        }
        modal.classList.add('active');
        document.documentElement.classList.add('modal-open');
        setUploadModalMode(true);
        setFieldsLocked(false);
        userEditedFields.clear();
        clearSelectedFile();

        const existingAtts = getReceiptAttachments(rec);
        selectedFiles = existingAtts.slice(0, MAX_RECEIPT_ATTACHMENTS).map((att, idx) => {
            const type = att.type || '';
            const isImg = type.startsWith('image/');
            const fallbackName = att.path
                ? String(att.path).split('/').pop()
                : `${rec.receipt_name || 'receipt'}_${idx + 1}`;
            return {
                kind: 'existing',
                path: att.path || '',
                url: att.url || '',
                type,
                name: att.name || fallbackName,
                previewUrl: isImg ? (att.url || '') : '',
            };
        });
        renderSelectedFiles();

        if (receiptNameInput) receiptNameInput.value = rec.receipt_name || '';
        if (storeInput) storeInput.value = rec.store_name || '';
        if (amountInput) amountInput.value = (rec.amount !== null && rec.amount !== undefined) ? rec.amount : '';
        if (dateInput) {
            const now = new Date();
            dateInput.max = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
            dateInput.value = rec.purchase_date ? String(rec.purchase_date).slice(0, 10) : '';
            if (dateInput._cdp) dateInput._cdp.syncDisplay();
        }
        if (currencySelect) {
            currencySelect.value = rec.currency || userDefaultCurrency;
            if (typeof CustomSelect !== 'undefined') CustomSelect.refreshAll();
        }
        updateAmountSuffix();

        const initialLinkedIds = getLinkedItemIds(rec);
        // Direct reads of receipt_item_links have no guaranteed row order.
        const primaryIndex = initialLinkedIds.indexOf(String(rec.item_id));
        if (primaryIndex > 0) initialLinkedIds.unshift(...initialLinkedIds.splice(primaryIndex, 1));
        selectedLinkedItemIds = initialLinkedIds.slice();
        editBase = {
            revision: rec.revision,
            ids: initialLinkedIds,
            fields: editFields.map(([input]) => input.value),
            paths: selectedFiles.map(entry => entry.path),
        };
        if (shouldBlockPersonalReceiptEdit(rec, invalidatedPersonalReceiptIds)) {
            blockEdit('receipt_edit_unversioned');
        }
        getLinkedItemsArray(rec).forEach((it) => {
            if (it?.id != null && !availableLinkItemsById.has(String(it.id))) {
                availableLinkItemsById.set(String(it.id), it);
            }
        });
        renderLinkedItemChips();

        populateItemSelect(userId, client, {
            excludeReceiptId: rec.id,
            selectedItemIds: selectedLinkedItemIds,
            onLoaded: () => {
                if (openSeq !== editOpenSeq || editingReceiptId !== rec.id) return;
                renderLinkedItemChips();
            },
        })
            .then(() => {
                if (openSeq !== editOpenSeq || editingReceiptId !== rec.id) return;
                renderLinkedItemChips();
            })
            .catch(() => { });
    }

    let isSubmitting = false;

    function close(force = false) {
        if (isSubmitting && !force) return;
        if (modal.classList.contains('closing')) return;
        cancelOcr();
        ocrModRef?.disposeOcrWorker?.();
        editOpenSeq++;
        modal.classList.add('closing');
        modal._closeTimer = setTimeout(() => {
            modal._closeTimer = null;
            modal.classList.remove('active', 'closing');
            syncModalOpenClass();
            clearLockedFields();
            setFieldsLocked(false);
            selectedLinkedItemIds = [];
            renderLinkedItemChips();
            editingReceiptId = null;
            resetEditReview();
            setUploadModalMode(false);
            form.reset();
            if (dateInput?._cdp) dateInput._cdp.syncDisplay();
            if (typeof CustomSelect !== 'undefined') CustomSelect.refreshAll();
            clearSelectedFile();
        }, 250);
    }

    attachModalA11y(modal, { mode: 'active', onClose: close });

    const modalCameraBtn = document.getElementById('modal-camera-btn');
    const modalCameraInput = document.getElementById('modal-camera-input');
    const quickCameraBtn = document.getElementById('take-photo-receipt-btn');
    const quickCameraInput = document.getElementById('quick-camera-input');
    const pickerRowEl = document.getElementById('modal-file-picker-row');
    const filesListEl = document.getElementById('modal-files-list');
    const filesCounterEl = document.getElementById('modal-files-counter');
    let selectedFiles = []; // [{ kind: 'existing', path, url, type, name, previewUrl } | { kind: 'new', file, previewUrl }]
    let pendingRemovalPaths = new Set();

    function formatFileSize(bytes) {
        if (!bytes) return '';
        if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    }

    function renderSelectedFiles({ promotePrimary = false } = {}) {
        const count = selectedFiles.length;
        const lang = getLang();
        const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
        if (filesCounterEl) {
            filesCounterEl.textContent = `${count} / ${MAX_RECEIPT_ATTACHMENTS}`;
            filesCounterEl.classList.toggle('is-full', count >= MAX_RECEIPT_ATTACHMENTS);
        }
        pickerRowEl?.classList.toggle('is-limit-reached', count >= MAX_RECEIPT_ATTACHMENTS);
        miniDropZone?.classList.toggle('has-file', count > 0);

        if (fileNameDisplay) {
            if (count === 0) {
                fileNameDisplay.textContent = t.upload_select_hint || (lang === 'ru' ? 'Нажмите для выбора файлов (до 3)' : 'Click to select files (up to 3)');
            } else if (count >= MAX_RECEIPT_ATTACHMENTS) {
                fileNameDisplay.textContent = window.t('pass_label_maximum_attached_3_of_3');
            } else {
                fileNameDisplay.textContent = window.t('receipt_add_more', { n: count });
            }
        }

        if (!filesListEl) {
            syncOcrBarVisibility();
            syncUploadSubmitState();
            return;
        }
        if (count === 0) {
            filesListEl.innerHTML = '';
            filesListEl.classList.add('hidden');
            syncOcrBarVisibility();
            syncUploadSubmitState();
            return;
        }
        const primaryLabel = window.t('receipt_file_primary');
        const makePrimaryLabel = window.t('receipt_file_make_primary');
        const showRoleControls = count >= 2;

        filesListEl.classList.remove('hidden');
        filesListEl.innerHTML = selectedFiles.map((entry, idx) => {
            const isExisting = entry.kind === 'existing';
            const mimeType = isExisting ? (entry.type || '') : (entry.file?.type || '');
            const fileName = isExisting ? (entry.name || 'file') : (entry.file?.name || 'file');
            const isPdf = mimeType === 'application/pdf';
            const isImage = mimeType.startsWith('image/');
            const safePreviewUrl = isExisting ? getSafeReceiptUrl(entry.previewUrl) : entry.previewUrl;
            const thumbHtml = isPdf
                ? '<span class="receipt-photo-pdf-thumb"><i class="fa-solid fa-file-pdf"></i></span>'
                : (isImage && safePreviewUrl)
                    ? `<img src="${escapeHtml(safePreviewUrl)}" alt="">`
                    : '<span class="receipt-photo-pdf-thumb"><i class="fa-solid fa-file-invoice"></i></span>';
            const metaText = isExisting
                ? (isPdf ? 'PDF' : isImage ? (window.t('pass_label_saved_photo')) : (window.t('pass_label_saved_file')))
                : formatFileSize(entry.file?.size);
            const isPrimary = showRoleControls && idx === 0;
            const extraCls = `${isPrimary ? ' is-primary-file' : ''}${isPrimary && promotePrimary ? ' is-promoted' : ''}`;
            const primaryBadgeHtml = isPrimary
                ? `<span class="receipt-file-primary-badge"><i class="fa-solid fa-star" aria-hidden="true"></i> ${escapeHtml(primaryLabel)}</span>`
                : '';
            const makePrimaryBtnHtml = showRoleControls && idx > 0
                ? `<button type="button" class="receipt-photo-primary-btn" data-make-primary-idx="${idx}" title="${escapeHtml(makePrimaryLabel)}" aria-label="${escapeHtml(makePrimaryLabel)}"><i class="fa-regular fa-star" aria-hidden="true"></i></button>`
                : '';
            return `
                <div class="receipt-photo-preview${extraCls}" data-file-idx="${idx}">
                    <div class="receipt-photo-thumb-wrap">${thumbHtml}</div>
                    <div class="receipt-photo-preview-info">
                        <span class="receipt-photo-preview-name">${escapeHtml(fileName)}</span>
                        <span class="receipt-photo-preview-meta">${primaryBadgeHtml}<span>${escapeHtml(metaText)}</span></span>
                    </div>
                    <div class="receipt-photo-preview-actions">
                        ${makePrimaryBtnHtml}
                        <button type="button" class="receipt-photo-remove-btn" data-remove-file-idx="${idx}" aria-label="Remove">
                            <i class="fa-solid fa-xmark"></i>
                        </button>
                    </div>
                </div>`;
        }).join('');
        syncOcrBarVisibility();
        syncUploadSubmitState();
    }

    const ocrBarEl = document.getElementById('receipt-ocr-bar');
    const ocrBtnEl = document.getElementById('receipt-ocr-btn');
    const ocrCancelEl = document.getElementById('receipt-ocr-cancel');
    const ocrStatusEl = document.getElementById('receipt-ocr-status');
    let ocrAbortController = null;
    let ocrModRef = null;
    let ocrFlashTimers = [];

    function clearOcrFlashTimers() {
        ocrFlashTimers.forEach((id) => clearTimeout(id));
        ocrFlashTimers = [];
        Object.values(ocrFieldMap).forEach((el) => {
            getOcrFieldContainer(el)?.classList.remove('is-ocr-filled-flash');
        });
    }

    function setPreviewScanningState(active, pct = null) {
        const previewEl = filesListEl?.querySelector('.receipt-photo-preview[data-file-idx="0"]');
        if (!previewEl) return;
        previewEl.classList.toggle('is-ocr-scanning', Boolean(active));
        if (active) {
            previewEl.classList.remove('is-ocr-complete');
            if (typeof pct === 'number' && Number.isFinite(pct)) {
                previewEl.style.setProperty('--ocr-progress', `${Math.max(4, Math.min(100, Math.round(pct)))}%`);
            }
        } else {
            previewEl.style.removeProperty('--ocr-progress');
        }
    }

    function flashPreviewComplete() {
        const previewEl = filesListEl?.querySelector('.receipt-photo-preview[data-file-idx="0"]');
        if (!previewEl) return;
        previewEl.classList.remove('is-ocr-complete');
        void previewEl.offsetWidth;
        previewEl.classList.add('is-ocr-complete');
        const id = setTimeout(() => previewEl.classList.remove('is-ocr-complete'), 720);
        ocrFlashTimers.push(id);
    }

    function flashOcrFilledFields(containers) {
        clearOcrFlashTimers();
        const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
        containers.forEach((container, idx) => {
            if (!container) return;
            const delay = reduced ? 0 : idx * 115;
            const startId = setTimeout(() => {
                container.classList.remove('is-ocr-filled-flash');
                void container.offsetWidth;
                container.classList.add('is-ocr-filled-flash');
                const endId = setTimeout(() => {
                    container.classList.remove('is-ocr-filled-flash');
                }, 1050);
                ocrFlashTimers.push(endId);
            }, delay);
            ocrFlashTimers.push(startId);
        });
    }

    function getOcrT() {
        const lang = getLang();
        return window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
    }

    function resetOcrBtnLabel() {
        if (!ocrBtnEl) return;
        const t = getOcrT();
        const lang = getLang();
        ocrBtnEl.disabled = false;
        ocrBtnEl.innerHTML = `<i class="fa-solid fa-expand" aria-hidden="true"></i> <span data-i18n="ocr_scan_btn">${escapeHtml(window.t('ocr_scan_btn'))}</span>`;
    }

    function setOcrStatus(text, tone = '') {
        if (!ocrStatusEl) return;
        ocrStatusEl.classList.remove('is-success', 'is-warn');
        if (!text) {
            ocrStatusEl.textContent = '';
            ocrStatusEl.classList.add('hidden');
            return;
        }
        ocrStatusEl.textContent = text;
        if (tone) ocrStatusEl.classList.add(tone);
        ocrStatusEl.classList.remove('hidden');
    }

    function cancelOcr() {
        if (ocrAbortController) {
            ocrAbortController.abort();
            ocrAbortController = null;
        }
        clearOcrFlashTimers();
        setPreviewScanningState(false);
        window.ValuonIsland?.dismiss('ocr');
        resetOcrBtnLabel();
        ocrCancelEl?.classList.add('hidden');
        setOcrStatus('');
    }

    function syncOcrBarVisibility() {
        if (!ocrBarEl) return;
        const primary = selectedFiles[0];
        const hasScannable = Boolean(primary && primary.kind === 'new' && primary.file);
        const hasEditableField = lockedFields.some((f) => f && !f.readOnly);
        const shouldShow = hasScannable && hasEditableField;
        const wasHidden = ocrBarEl.classList.contains('hidden');
        ocrBarEl.classList.toggle('hidden', !shouldShow);
        if (shouldShow && wasHidden) {
            ocrBarEl.classList.remove('is-entering');
            void ocrBarEl.offsetWidth;
            ocrBarEl.classList.add('is-entering');
        }
        if (!shouldShow) cancelOcr();
    }

    ocrCancelEl?.addEventListener('click', () => {
        haptic(8);
        cancelOcr();
    });

    async function runReceiptOcr({ auto = false } = {}) {
        if (ocrAbortController) return;
        const targetEntry = selectedFiles[0];
        if (!targetEntry || targetEntry.kind !== 'new' || !targetEntry.file) return;
        const hasEditableField = lockedFields.some((f) => f && !f.readOnly);
        if (!hasEditableField) return;

        const t = getOcrT();
        const lang = getLang();
        const isRu = lang === 'ru';
        const scanningLabel = window.t('ocr_scanning');

        ocrAbortController = new AbortController();
        const { signal } = ocrAbortController;
        if (!auto) haptic(8);
        clearOcrFlashTimers();
        setPreviewScanningState(true, 6);
        window.ValuonIsland?.start('ocr', {
            text: window.t('receipt_msg_scan'),
            icon: 'fa-solid fa-expand',
            progress: 6,
            priority: 25,
        });
        if (ocrBtnEl) {
            ocrBtnEl.disabled = true;
            ocrBtnEl.innerHTML = `<i class="fa-solid fa-circle-notch fa-spin" aria-hidden="true"></i> <span>${escapeHtml(scanningLabel)}</span>`;
        }
        ocrCancelEl?.classList.remove('hidden');
        setOcrStatus(
            auto
                ? (window.t('ocr_auto_scanning'))
                : (t.ocr_preparing || (isRu ? 'Загрузка распознавания (в браузере, фото никуда не отправляется)…' : 'Running local OCR in your browser…'))
        );

        try {
            const ocrMod = await import('./receipt-ocr.js?v=202701020450');
            ocrModRef = ocrMod;
            const { scanReceiptFile } = ocrMod;
            if (signal.aborted) return;

            const result = await scanReceiptFile(targetEntry.file, {
                signal,
                onProgress: (pct) => {
                    if (signal.aborted) return;
                    const clamped = Math.max(1, Math.min(100, Math.round(pct)));
                    setPreviewScanningState(true, clamped);
                    window.ValuonIsland?.update('ocr', { progress: clamped });
                    if (ocrBtnEl) {
                        ocrBtnEl.innerHTML = `<i class="fa-solid fa-circle-notch fa-spin" aria-hidden="true"></i> <span>${escapeHtml(scanningLabel)} ${clamped}%</span>`;
                    }
                },
            });
            if (signal.aborted) return;

            const conf = result.confidence || {};
            const filledLabels = [];
            const filledContainers = [];
            const canFill = (input, key) => Boolean(input && !input.readOnly && (!input.value.trim() || !userEditedFields.has(key)));

            isApplyingOcr = true;
            try {
                if (canFill(receiptNameInput, 'name') && result.receipt_name) {
                    receiptNameInput.value = result.receipt_name;
                    setFieldOcrConfidence(receiptNameInput, conf.receipt_name);
                    filledContainers.push(getOcrFieldContainer(receiptNameInput));
                    filledLabels.push(window.t('ocr_field_name'));
                }
                if (canFill(storeInput, 'store') && result.store_name) {
                    storeInput.value = result.store_name;
                    setFieldOcrConfidence(storeInput, conf.store_name);
                    filledContainers.push(getOcrFieldContainer(storeInput));
                    const nameLbl = window.t('ocr_field_name');
                    const storeLbl = window.t('ocr_field_store');
                    if (filledLabels[filledLabels.length - 1] === nameLbl) {
                        filledLabels[filledLabels.length - 1] = storeLbl;
                    } else {
                        filledLabels.push(storeLbl);
                    }
                }
                if (canFill(amountInput, 'amount') && result.amount > 0) {
                    amountInput.value = Number(result.amount).toFixed(2);
                    setFieldOcrConfidence(amountInput, conf.amount);
                    filledContainers.push(getOcrFieldContainer(amountInput));
                    filledLabels.push(window.t('ocr_field_amount'));
                }
                if (canFill(dateInput, 'date') && result.purchase_date) {
                    dateInput.value = result.purchase_date;
                    if (dateInput._cdp) dateInput._cdp.syncDisplay();
                    setFieldOcrConfidence(dateInput, conf.purchase_date);
                    filledContainers.push(getOcrFieldContainer(dateInput));
                    filledLabels.push(window.t('ocr_field_date'));
                }
                if (currencySelect && !currencySelect.disabled && !userEditedFields.has('currency') && result.currency) {
                    const hasOpt = Array.from(currencySelect.options).some((o) => o.value === result.currency);
                    if (hasOpt && currencySelect.value !== result.currency) {
                        currencySelect.value = result.currency;
                        if (typeof CustomSelect !== 'undefined') CustomSelect.refreshAll();
                        updateAmountSuffix();
                        setFieldOcrConfidence(currencySelect, conf.currency);
                        filledContainers.push(getOcrFieldContainer(currencySelect));
                        filledLabels.push(window.t('ocr_field_currency'));
                    }
                }
            } finally {
                isApplyingOcr = false;
                syncUploadSubmitState();
            }

            setPreviewScanningState(false);

            if (filledLabels.length > 0) {
                flashPreviewComplete();
                flashOcrFilledFields(filledContainers);
                haptic([10, 25, 14]);
                window.ValuonIsland?.done('ocr', window.t('receipt_msg_scanned'));
                const tpl = t.ocr_done_filled || (isRu
                    ? 'Заполнено: {fields} — проверьте перед сохранением'
                    : 'Filled: {fields} — please double-check before saving');
                setOcrStatus(tpl.replace('{fields}', filledLabels.join(', ')), 'is-success');
            } else {
                window.ValuonIsland?.dismiss('ocr');
                setOcrStatus(
                    window.t('ocr_nothing_found'),
                    'is-warn'
                );
            }
        } catch (err) {
            if (err?.name === 'AbortError' || signal.aborted) return;
            logError('receipts:ocr', err);
            window.ValuonIsland?.error('ocr', window.t('receipt_msg_ocr'));
            setOcrStatus(
                window.t('ocr_failed'),
                'is-warn'
            );
        } finally {
            ocrAbortController = null;
            setPreviewScanningState(false);
            resetOcrBtnLabel();
            ocrCancelEl?.classList.add('hidden');
        }
    }

    ocrBtnEl?.addEventListener('click', () => {
        runReceiptOcr({ auto: false });
    });

    function clearSelectedFile() {
        cancelOcr();
        clearAllOcrConfidence();
        selectedFiles.forEach(entry => {
            if (entry.kind === 'new' && entry.previewUrl) URL.revokeObjectURL(entry.previewUrl);
        });
        selectedFiles = [];
        pendingRemovalPaths = new Set();
        if (fileInput) fileInput.value = '';
        if (modalCameraInput) modalCameraInput.value = '';
        if (quickCameraInput) quickCameraInput.value = '';
        renderSelectedFiles();
    }

    async function normalizeReceiptPhoto(file) {
        if (!file || !String(file.type || '').startsWith('image/')) return file;
        const needsConvert = !['image/jpeg', 'image/png', 'image/webp'].includes(file.type);
        const needsCompress = file.size > 2.5 * 1024 * 1024;
        if (!needsConvert && !needsCompress) return file;
        try {
            const url = URL.createObjectURL(file);
            const img = await new Promise((resolve, reject) => {
                const i = new Image();
                i.onload = () => resolve(i);
                i.onerror = reject;
                i.src = url;
            });
            URL.revokeObjectURL(url);
            const maxDim = 2000;
            let w = img.naturalWidth || img.width;
            let h = img.naturalHeight || img.height;
            if (w > maxDim || h > maxDim) {
                const scale = maxDim / Math.max(w, h);
                w = Math.round(w * scale);
                h = Math.round(h * scale);
            }
            const canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, w, h);
            ctx.drawImage(img, 0, 0, w, h);
            const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.86));
            if (!blob) return file;
            const base = (file.name || 'receipt_photo').replace(/\.[^/.]+$/, '');
            return new File([blob], `${base}.jpg`, { type: 'image/jpeg', lastModified: Date.now() });
        } catch (_) {
            return file;
        }
    }

    async function addFiles(rawList) {
        const seq = editOpenSeq;
        const incoming = Array.from(rawList || []);
        if (!incoming.length) return false;
        const lang = getLang();
        const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
        let addedAny = false;

        for (const rawFile of incoming) {
            if (selectedFiles.length >= MAX_RECEIPT_ATTACHMENTS) {
                showToast(
                    window.t('receipt_files_limit_toast'),
                    'warning'
                );
                break;
            }
            const file = await normalizeReceiptPhoto(rawFile);
            if (seq !== editOpenSeq || selectedFiles.length >= MAX_RECEIPT_ATTACHMENTS) return addedAny;
            const stillHeic = file && (
                file.type === 'image/heic' ||
                file.type === 'image/heif' ||
                /\.(heic|heif)$/i.test(file.name || '')
            );
            if (stillHeic) {
                showToast(
                    t.msg_heic_unsupported || (lang === 'ru'
                        ? 'Формат HEIC не поддерживается этим браузером. Сохраните фото как JPG или PNG.'
                        : 'HEIC format is not supported in this browser. Please convert the photo to JPG or PNG.'),
                    'warning'
                );
                continue;
            }
            if (!validateReceiptFile(file)) continue;
            const previewUrl = String(file.type || '').startsWith('image/')
                ? URL.createObjectURL(file)
                : '';
            selectedFiles.push({ kind: 'new', file, previewUrl });
            addedAny = true;
        }
        renderSelectedFiles();
        return addedAny;
    }

    async function setFile(rawFile) {
        return addFiles(rawFile ? [rawFile] : []);
    }

    async function uploadNewFileBatch(filesToUpload, uploadedPaths) {
        const ts = Date.now();
        const results = await Promise.allSettled(filesToUpload.map(async (file, idx) => {
            const resolvedMime = resolveReceiptMime(file) || 'application/octet-stream';
            const ext = ALLOWED_RECEIPT_MIME_EXT[resolvedMime] || 'bin';
            const baseName = file.name
                .replace(/\.[^/.]+$/, '')
                .normalize('NFKD')
                .replace(/[\u0300-\u036f]/g, '')
                .replace(/[^a-zA-Z0-9_-]/g, '_')
                .replace(/_+/g, '_')
                .replace(/^_|_$/g, '')
                .slice(0, 50)
                .toLowerCase() || 'receipt';
            const filePath = `${userId}/${ts}_${idx + 1}_${baseName}.${ext}`;

            const { error: uploadError } = await client.storage
                .from('receipts')
                .upload(filePath, file, { upsert: false, contentType: resolvedMime });
            if (uploadError) throw uploadError;
            uploadedPaths.push(filePath);

            const { data: signedData, error: signError } = await client.storage
                .from('receipts')
                .createSignedUrl(filePath, SIGNED_URL_TTL);
            if (signError) throw signError;

            return {
                path: filePath,
                url: signedData.signedUrl,
                type: resolvedMime,
                name: file.name,
            };
        }));
        // Wait for late uploads so cleanup sees every successful path.
        const failed = results.find(result => result.status === 'rejected');
        if (failed) throw failed.reason;
        return results.map(result => result.value);
    }

    closeBtn?.addEventListener('click', () => close());
    cancelBtn?.addEventListener('click', () => close());
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
    miniDropZone?.addEventListener('click', () => {
        if (isSubmitting) return;
        if (selectedFiles.length < MAX_RECEIPT_ATTACHMENTS) fileInput?.click();
    });
    miniDropZone?.addEventListener('keydown', (e) => {
        if (isSubmitting) return;
        if ((e.key === 'Enter' || e.key === ' ') && selectedFiles.length < MAX_RECEIPT_ATTACHMENTS) {
            e.preventDefault();
            fileInput?.click();
        }
    });
    if (miniDropZone) {
        miniDropZone.addEventListener('dragenter', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (selectedFiles.length < MAX_RECEIPT_ATTACHMENTS) {
                miniDropZone.classList.add('drag-over');
            }
        });
        miniDropZone.addEventListener('dragover', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (selectedFiles.length < MAX_RECEIPT_ATTACHMENTS) {
                miniDropZone.classList.add('drag-over');
            }
        });
        miniDropZone.addEventListener('dragleave', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!miniDropZone.contains(e.relatedTarget)) {
                miniDropZone.classList.remove('drag-over');
            }
        });
        miniDropZone.addEventListener('drop', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            miniDropZone.classList.remove('drag-over');
            if (isSubmitting) return;
            if (e.dataTransfer?.files?.length) {
                await addFiles(e.dataTransfer.files);
            }
        });
    }
    // Prevent browser from opening a dropped file if user slightly misses #modal-drop-zone
    modal.addEventListener('dragover', (e) => {
        e.preventDefault();
    });
    modal.addEventListener('drop', async (e) => {
        e.preventDefault();
        miniDropZone?.classList.remove('drag-over');
        if (isSubmitting) return;
        if (e.dataTransfer?.files?.length) {
            await addFiles(e.dataTransfer.files);
        }
    });
    modalCameraBtn?.addEventListener('click', () => {
        if (isSubmitting) return;
        if (selectedFiles.length < MAX_RECEIPT_ATTACHMENTS) modalCameraInput?.click();
    });
    filesListEl?.addEventListener('click', (e) => {
        if (isSubmitting) return;
        const primaryBtn = e.target.closest('[data-make-primary-idx]');
        if (primaryBtn) {
            const idx = parseInt(primaryBtn.dataset.makePrimaryIdx, 10);
            if (!isNaN(idx) && idx > 0 && idx < selectedFiles.length) {
                cancelOcr();
                const [picked] = selectedFiles.splice(idx, 1);
                selectedFiles.unshift(picked);
                haptic(8);
                renderSelectedFiles({ promotePrimary: true });
            }
            return;
        }
        const rmBtn = e.target.closest('[data-remove-file-idx]');
        if (!rmBtn) return;
        const idx = parseInt(rmBtn.dataset.removeFileIdx, 10);
        if (!isNaN(idx) && idx >= 0 && idx < selectedFiles.length) {
            if (idx === 0) cancelOcr();
            const [removed] = selectedFiles.splice(idx, 1);
            if (removed?.kind === 'new' && removed.previewUrl) {
                URL.revokeObjectURL(removed.previewUrl);
            } else if (removed?.kind === 'existing' && removed.path) {
                pendingRemovalPaths.add(removed.path);
            }
            renderSelectedFiles({ promotePrimary: idx === 0 && selectedFiles.length > 0 });
        }
    });

    fileInput?.addEventListener('change', async () => {
        if (fileInput.files.length > 0) {
            await addFiles(fileInput.files);
            fileInput.value = '';
        }
    });

    modalCameraInput?.addEventListener('change', async () => {
        if (modalCameraInput.files.length > 0) {
            const wasEmpty = selectedFiles.length === 0;
            const added = await addFiles(modalCameraInput.files);
            modalCameraInput.value = '';
            if (added && wasEmpty) {
                runReceiptOcr({ auto: true });
            }
        }
    });

    quickCameraBtn?.addEventListener('click', () => quickCameraInput?.click());
    quickCameraInput?.addEventListener('change', async () => {
        if (quickCameraInput.files.length > 0) {
            const captured = quickCameraInput.files[0];
            quickCameraInput.value = '';
            open();
            const added = await addFiles([captured]);
            if (added) {
                runReceiptOcr({ auto: true });
            }
        }
    });

    if (linkedItemSelect) {
        linkedItemSelect.addEventListener('change', () => {
            const val = String(linkedItemSelect.value || '').trim();
            if (!val) return;
            if (!selectedLinkedItemIds.includes(val)) {
                selectedLinkedItemIds.push(val);
                haptic('light');
                renderLinkedItemChips();
                autofillFromSelectedItems({ preserveExisting: Boolean(editingReceiptId) });
            } else {
                linkedItemSelect.value = '';
                linkedItemSelect._cs?.refresh();
            }
        });
    }

    linkedItemsChipsEl?.addEventListener('click', (e) => {
        if (isSubmitting) return;
        const btn = e.target.closest('[data-remove-linked-item]');
        if (!btn) return;
        const removeId = String(btn.dataset.removeLinkedItem || '');
        if (!removeId) return;
        selectedLinkedItemIds = selectedLinkedItemIds.filter((id) => id !== removeId);
        haptic('light');
        renderLinkedItemChips();
        if (!editingReceiptId) {
            autofillFromSelectedItems({ preserveExisting: false });
        }
    });

    form.addEventListener('submit', async (e) => {
        e.preventDefault();

        if (isSubmitting || editBlocked || modal.classList.contains('closing') || modalSubmitBtn?.disabled) return;

        const btn = form.querySelector('button[type="submit"]');
        const originalHTML = btn.innerHTML;
        const lang = getLang();

        const purchaseDateVal = form.querySelector('[name="purchase_date"]')?.value || '';
        const nowDate = new Date();
        const todayIso = `${nowDate.getFullYear()}-${String(nowDate.getMonth() + 1).padStart(2, '0')}-${String(nowDate.getDate()).padStart(2, '0')}`;
        if (purchaseDateVal && purchaseDateVal > todayIso) {
            showToast(window.t('receipt_msg_future'), 'warning');
            return;
        }

        const receiptId = editingReceiptId;
        const baseline = editBase;
        const uploadedPaths = [];
        let editRemovedPaths = [];
        let editExpectedFinalPaths = [];
        let saveState = 'uploading';

        function collectAllFormUploadedPaths() {
            const set = new Set(uploadedPaths);
            selectedFiles.forEach((entry) => {
                if (entry?.kind === 'new' && entry?.uploaded?.path) {
                    set.add(entry.uploaded.path);
                }
            });
            return [...set];
        }

        async function cleanupStoragePaths(paths, logTag = 'receipts:cleanup') {
            const list = [...new Set((paths || []).filter(Boolean))];
            if (!list.length) return;
            try {
                const { error } = await client.storage.from('receipts').remove(list);
                if (error) logError(logTag, error);
            } catch (cleanupError) {
                logError(logTag, cleanupError);
            }
        }

        async function finalizeAlreadyCommittedEdit(latestReceipt, oldToRemove) {
            await applyConfirmedPersonalReceipt(userId, client, latestReceipt, { keepFreshRevision: true });
            window.dispatchEvent(new CustomEvent('valuon:items-receipt-link-changed', { detail: { receiptId } }));
            if (oldToRemove.length > 0) {
                await cleanupStoragePaths(oldToRemove, 'receipts:editStorageDelete');
                oldToRemove.forEach((p) => pendingRemovalPaths.delete(p));
            }
            if (activeBuyerReceiptInspector?.direct && activeBuyerReceiptInspector.kind === 'personal'
                && activeBuyerReceiptInspector.id === String(receiptId)) {
                document.getElementById('br-sheet-close-btn')?.click();
            }
            showToast(window.t('receipt_msg_updated'), 'success');
            close(true);
            await loadAllReceipts(currentUserEmail, userId, client, { silent: true });
            await populateItemSelect(userId, client);
        }

        async function persistReceipt(payload, ids, finalAttachments = null) {
            // A lost response can mean a committed transaction. Never remove its files.
            saveState = 'unknown';
            const { data, error } = await client.rpc('save_personal_receipt', {
                p_receipt_id: receiptId || null,
                p_receipt: receiptId ? {
                    ...payload,
                    expected_revision: baseline.revision,
                    expected_item_ids: baseline.ids,
                } : payload,
                p_item_ids: ids
            });
            if (error) {
                if (/^(22|23|42|P0)[A-Z0-9]{3}$/.test(error.code)) saveState = 'rolledBack';
                throw error;
            }
            if (!data || (receiptId && data !== receiptId)) throw new Error('Unconfirmed receipt save');
            saveState = 'saved';
            const existingRec = receiptId
                ? ((lastPersonalReceipts || []).find(r => String(r.id) === String(receiptId)) || editingReceiptSnapshot || null)
                : null;
            const confirmedReceipt = buildConfirmedPersonalReceipt({
                existing: existingRec,
                receiptId: data,
                payload,
                finalAttachments: finalAttachments || payload.attachments || [],
                linkedIds: ids,
                availableItemsById: availableLinkItemsById,
                normalizeReceipt: normalizePersonalReceipt,
            });
            await applyConfirmedPersonalReceipt(userId, client, confirmedReceipt);
        }

        async function handleSaveFailure(err) {
            if (err?.message !== 'RECEIPT_VERSION_CONFLICT') logError('receipts:save:' + saveState, err);
            if (saveState === 'saved') {
                showToast(window.t('receipt_msg_refresh'), 'warning');
                return;
            }
            if (saveState === 'unknown') {
                showToast(window.t('receipt_msg_unknown'), 'warning');
                return;
            }
            if (receiptId && err?.message === 'RECEIPT_VERSION_CONFLICT') {
                // Verify actual DB state BEFORE removing uploaded files (4.2.58):
                // a lost response before headers can cause a retry that hits RECEIPT_VERSION_CONFLICT
                // even though the first request already committed our new attachment paths.
                const { data: latestReceipt, error: verifyErr } = await fetchSingleReceipt(client, userId, null, receiptId, 'personal')
                    .catch((e) => ({ data: null, error: e }));
                if (verifyErr) {
                    // Fail closed: cannot confirm DB state -> keep uploaded files for retry.
                    showToast(window.t('receipt_msg_unknown'), 'warning');
                    return;
                }
                if (!latestReceipt) {
                    if (uploadedPaths.length) {
                        const removedSet = new Set(uploadedPaths);
                        selectedFiles.forEach(entry => {
                            if (entry?.uploaded && removedSet.has(entry.uploaded.path)) entry.uploaded = null;
                        });
                        await cleanupStoragePaths(uploadedPaths);
                    }
                    return blockEdit('receipt_edit_missing', false);
                }
                const reconciled = reconcileEditConflictAttachments({
                    latestReceipt,
                    attemptedUploadedPaths: collectAllFormUploadedPaths(),
                    removedPaths: editRemovedPaths,
                    expectedFinalPaths: editExpectedFinalPaths,
                });
                if (reconciled.outcome === 'already_committed') {
                    await finalizeAlreadyCommittedEdit(latestReceipt, reconciled.oldToRemove);
                    return;
                }
                if (reconciled.uploadedToRemove.length) {
                    const removedSet = new Set(reconciled.uploadedToRemove);
                    selectedFiles.forEach(entry => {
                        if (entry?.uploaded && removedSet.has(entry.uploaded.path)) {
                            entry.uploaded = null;
                        }
                    });
                    await cleanupStoragePaths(reconciled.uploadedToRemove);
                }
            } else if (uploadedPaths.length) {
                const removedSet = new Set(uploadedPaths);
                selectedFiles.forEach(entry => {
                    if (entry?.uploaded && removedSet.has(entry.uploaded.path)) {
                        entry.uploaded = null;
                    }
                });
                await cleanupStoragePaths(uploadedPaths);
            }
            if (receiptId && err?.message === 'RECEIPT_NOT_AVAILABLE') {
                return blockEdit('receipt_edit_missing', false);
            }
            if (err?.code === '23503' || (receiptId && err?.message === 'RECEIPT_VERSION_CONFLICT')) {
                const prevNames = new Map(selectedLinkedItemIds.map(id => [id, availableLinkItemsById.get(id)?.name || `#${id}`]));
                const popRes = await populateItemSelect(userId, client, {
                    excludeReceiptId: receiptId || null,
                    selectedItemIds: selectedLinkedItemIds,
                }).catch(() => ({ ok: false }));
                if (popRes?.ok) {
                    const missingIds = selectedLinkedItemIds.filter(id => !availableLinkItemsById.has(id));
                    if (missingIds.length > 0) {
                        const missingNames = missingIds.map(id => prevNames.get(id) || `#${id}`).join(', ');
                        selectedLinkedItemIds = selectedLinkedItemIds.filter(id => availableLinkItemsById.has(id));
                        if (editBase?.ids) {
                            editBase = { ...editBase, ids: editBase.ids.filter(id => !missingIds.includes(id)) };
                        }
                        renderLinkedItemChips();
                        const tpl = window.t('receipt_msg_item_unavailable')
                            || 'Item "{names}" is no longer available and was removed from links. Click Save again.';
                        showToast(tpl.replace('{names}', missingNames), 'warning');
                        return;
                    }
                }
            }
            if (receiptId && ['RECEIPT_VERSION_CONFLICT', 'RECEIPT_VERSION_REQUIRED'].includes(err?.message)) {
                return blockEdit('receipt_edit_conflict');
            }
            showToast(window.t('receipt_msg_save'), 'error');
        }

        if (receiptId) {
            const removedPaths = [...pendingRemovalPaths];
            editRemovedPaths = removedPaths;
            const receiptName = form.querySelector('[name="receipt_name"]').value.trim();
            const storeName = form.querySelector('[name="store_name"]').value.trim();
            const amount = form.querySelector('[name="amount"]').value;
            const rawAmount = parseFloat(amount);
            const parsedAmount = isNaN(rawAmount) ? null : Math.max(0, rawAmount);
            const linkedIdsSnapshot = selectedLinkedItemIds.slice();

            if (!receiptName || (!storeName && linkedIdsSnapshot.length === 0)) {
                showToast(window.t('receipt_msg_required'), 'warning');
                return;
            }
            if (selectedFiles.length === 0) {
                showToast(
                    window.t('receipt_msg_attach'),
                    'warning'
                );
                return;
            }

            const entriesSnapshot = selectedFiles.slice(0, MAX_RECEIPT_ATTACHMENTS);
            const newEntries = entriesSnapshot.filter(entry => entry.kind === 'new');
            for (const entry of newEntries) {
                if (!validateReceiptFile(entry.file)) return;
            }

            isSubmitting = true;
            form.classList.add('is-submitting');
            btn.disabled = true;
            btn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i>';

            try {
                for (const entry of newEntries) {
                    const magicOk = await verifyReceiptMagicBytes(entry.file);
                    if (!magicOk) {
                        showToast(
                            window.t('receipt_msg_invalid'),
                            'error'
                        );
                        return;
                    }
                }

                // Avoid sending large uploads for an already stale form. The RPC
                // still checks under lock if another writer commits during upload.
                if (newEntries.length) {
                    const { data, error } = await fetchSingleReceipt(client, userId, null, receiptId, 'personal');
                    if (error) throw error;
                    if (!data) return blockEdit('receipt_edit_missing', false);
                    const ids = getLinkedItemIds(data);
                    if (data.revision !== baseline.revision || ids.length !== baseline.ids.length ||
                        ids.some(id => !baseline.ids.includes(id))) {
                        const priorUploaded = collectAllFormUploadedPaths();
                        if (priorUploaded.length > 0) {
                            const plannedPaths = entriesSnapshot.map((entry) =>
                                entry.kind === 'existing' ? entry.path : (entry.uploaded?.path || '')
                            );
                            const reconciled = reconcileEditConflictAttachments({
                                latestReceipt: data,
                                attemptedUploadedPaths: priorUploaded,
                                removedPaths,
                                expectedFinalPaths: plannedPaths,
                            });
                            if (reconciled.outcome === 'already_committed') {
                                await finalizeAlreadyCommittedEdit(data, reconciled.oldToRemove);
                                return;
                            }
                        }
                        return blockEdit('receipt_edit_conflict');
                    }
                }

                if (linkedIdsSnapshot.length > 0) {
                    const numericIds = linkedIdsSnapshot.map(Number).filter(Number.isFinite);
                    const { data: existingLinks } = await client
                        .from('receipt_item_links')
                        .select('receipt_id, item_id')
                        .eq('user_id', userId)
                        .in('item_id', numericIds)
                        .neq('receipt_id', receiptId)
                        .limit(1);
                    if (existingLinks && existingLinks.length > 0) {
                        if (baseline.ids.includes(String(existingLinks[0].item_id))) {
                            return blockEdit('receipt_edit_conflict');
                        }
                        showToast(
                            window.t('receipt_msg_linked'),
                            'warning'
                        );
                        await populateItemSelect(userId, client, { excludeReceiptId: receiptId, selectedItemIds: linkedIdsSnapshot });
                        return;
                    }
                }

                const entriesNeedingUpload = newEntries.filter(entry => !entry.uploaded);
                const uploadedNew = entriesNeedingUpload.length > 0
                    ? await uploadNewFileBatch(entriesNeedingUpload.map(entry => entry.file), uploadedPaths)
                    : [];
                entriesNeedingUpload.forEach((entry, i) => {
                    entry.uploaded = uploadedNew[i];
                });

                const finalAttachments = entriesSnapshot.map(entry => {
                    if (entry.kind === 'existing') {
                        return {
                            path: entry.path,
                            url: entry.url,
                            type: entry.type,
                            name: entry.name,
                        };
                    }
                    return entry.uploaded;
                });
                editExpectedFinalPaths = finalAttachments.map(a => a?.path).filter(Boolean);

                const primary = finalAttachments[0];
                const primaryChanged = Boolean(primary?.path) && primary.path !== (baseline?.paths?.[0] || '');
                const primaryIsFreshUpload = entriesSnapshot[0]?.kind === 'new' && Boolean(primary?.url);
                let primaryUrl = primary?.url || '';
                if (primary?.path && !primaryIsFreshUpload && (primaryChanged || !primaryUrl)) {
                    const { data: signedPrimary, error: signPrimaryErr } = await client.storage
                        .from('receipts')
                        .createSignedUrl(primary.path, SIGNED_URL_TTL);
                    if (!signPrimaryErr && signedPrimary?.signedUrl) {
                        primaryUrl = signedPrimary.signedUrl;
                        primary.url = primaryUrl;
                    } else if (primaryChanged) {
                        throw signPrimaryErr || new Error('Failed to sign primary receipt URL');
                    }
                }
                if (primaryChanged && !primaryUrl) {
                    throw new Error('Failed to resolve primary receipt URL');
                }
                const updatePayload = {
                    receipt_name: receiptName,
                    store_name: storeName,
                    amount: parsedAmount,
                    purchase_date: purchaseDateVal || null,
                    currency: currencySelect?.value || userDefaultCurrency,
                    file_path: primary.path || '',
                    file_url: primaryUrl || null,
                    file_type: primary.type || '',
                    attachments: finalAttachments.map(({ path, type, name }) => ({ path, type, name })),
                };
                await persistReceipt(updatePayload, linkedIdsSnapshot, finalAttachments);
                window.dispatchEvent(new CustomEvent('valuon:items-receipt-link-changed', { detail: { receiptId } }));

                const finalPathSet = new Set(finalAttachments.map(a => a.path).filter(Boolean));
                const pathsToDelete = removedPaths.filter(p => p && !finalPathSet.has(p));
                if (pathsToDelete.length > 0) {
                    const { error: rmErr } = await client.storage.from('receipts').remove(pathsToDelete);
                    if (rmErr) logError('receipts:editStorageDelete', rmErr);
                }

                if (activeBuyerReceiptInspector?.direct && activeBuyerReceiptInspector.kind === 'personal'
                    && activeBuyerReceiptInspector.id === String(receiptId)) {
                    document.getElementById('br-sheet-close-btn')?.click();
                }
                showToast(window.t('receipt_msg_updated'), 'success');
                close(true);
                await loadAllReceipts(currentUserEmail, userId, client, { silent: true });
                await populateItemSelect(userId, client);
            } catch (err) {
                await handleSaveFailure(err);
            } finally {
                isSubmitting = false;
                form.classList.remove('is-submitting');
                btn.innerHTML = originalHTML;
                syncUploadSubmitState();
            }
            return;
        }

        const newFilesOnly = selectedFiles.filter(entry => entry.kind === 'new');
        if (newFilesOnly.length === 0) {
            showToast(window.t('receipt_msg_attach'), 'warning');
            return;
        }

        const createEntries = newFilesOnly.slice(0, MAX_RECEIPT_ATTACHMENTS);
        const filesToUpload = createEntries.map(e => e.file);
        for (const f of filesToUpload) {
            if (!validateReceiptFile(f)) return;
        }

        isSubmitting = true;
        form.classList.add('is-submitting');
        btn.disabled = true;
        btn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i>';

        try {
            for (const f of filesToUpload) {
                const magicOk = await verifyReceiptMagicBytes(f);
                if (!magicOk) {
                    showToast(
                        window.t('receipt_msg_invalid'),
                        'error'
                    );
                    return;
                }
            }

            const linkedIdsSnapshot = selectedLinkedItemIds.slice();
            if (linkedIdsSnapshot.length > 0) {
                const numericIds = linkedIdsSnapshot.map(Number).filter(Number.isFinite);
                const { data: existingLinks } = await client
                    .from('receipt_item_links')
                    .select('receipt_id, item_id')
                    .eq('user_id', userId)
                    .in('item_id', numericIds)
                    .limit(1);
                if (existingLinks && existingLinks.length > 0) {
                    showToast(
                        window.t('receipt_msg_linked'),
                        'warning'
                    );
                    await populateItemSelect(userId, client, { selectedItemIds: linkedIdsSnapshot });
                    return;
                }
            }

            const receiptName = form.querySelector('[name="receipt_name"]').value.trim();
            const amount = form.querySelector('[name="amount"]').value;
            const purchaseDate = form.querySelector('[name="purchase_date"]').value;
            const storeName = form.querySelector('[name="store_name"]').value.trim();
            if (!receiptName || !storeName) {
                showToast(
                    window.t('receipt_msg_required'),
                    'warning'
                );
                return;
            }

            const createNeedingUpload = createEntries.filter(entry => !entry.uploaded);
            const newlyUploaded = createNeedingUpload.length > 0
                ? await uploadNewFileBatch(createNeedingUpload.map(entry => entry.file), uploadedPaths)
                : [];
            createNeedingUpload.forEach((entry, i) => {
                entry.uploaded = newlyUploaded[i];
            });
            const uploadedAttachments = createEntries.map(entry => entry.uploaded);

            const primary = uploadedAttachments[0];
            const rawAmount = parseFloat(amount);
            const parsedAmount = isNaN(rawAmount) ? null : Math.max(0, rawAmount);

            await persistReceipt({
                receipt_name: receiptName,
                file_url: primary.url,
                file_path: primary.path,
                file_type: primary.type,
                attachments: uploadedAttachments.map(({ path, type, name }) => ({ path, type, name })),
                amount: parsedAmount,
                purchase_date: purchaseDate,
                store_name: storeName,
                currency: currencySelect?.value || userDefaultCurrency
            }, linkedIdsSnapshot, uploadedAttachments);

            showToast(window.t('receipt_msg_uploaded'), 'success');
            close(true);
            activateReceiptsTab('personal');
            await loadAllReceipts(currentUserEmail, userId, client, { silent: true });
            await populateItemSelect(userId, client);
            if (linkedIdsSnapshot.length > 0) {
                window.dispatchEvent(new CustomEvent('valuon:items-receipt-link-changed'));
            }

        } catch (err) {
            await handleSaveFailure(err);
        } finally {
            isSubmitting = false;
            form.classList.remove('is-submitting');
            btn.innerHTML = originalHTML;
            syncUploadSubmitState();
        }
    });

    window.addEventListener('online', () => {
        if (!modal?.classList.contains('active') || !itemSelectLastLoadFailed) return;
        populateItemSelect(userId, client, {
            excludeReceiptId: editingReceiptId || null,
            selectedItemIds: selectedLinkedItemIds,
            onLoaded: () => renderLinkedItemChips(),
        })
            .then((res) => { if (res?.ok) renderLinkedItemChips(); })
            .catch(() => {});
    });

    syncUploadSubmitState();

    return { open, openEdit, setFile, addFiles };
}

let receiptsInitPromise = null;
let receiptsInitialized = false;

export async function ensureReceiptsLoaded() {
    if (receiptsInitialized) {
        if (_receiptsTabsIndicator?.update) {
            requestAnimationFrame(() => _receiptsTabsIndicator.update(true));
        }
        return;
    }
    if (receiptsInitPromise) return receiptsInitPromise;
    receiptsInitPromise = initReceipts()
        .then(() => {
            receiptsInitialized = true;
        })
        .catch((e) => {
            receiptsInitPromise = null;
            logError('init:receipts', e);
            const feedEl = document.getElementById('receipts-feed-root');
            renderReceiptsLoadError(feedEl, () => {
                ensureReceiptsLoaded();
            });
        });
    return receiptsInitPromise;
}

let pendingHighlight = null;
export async function highlightReceiptCard(receiptId) {
    if (!receiptId) return false;
    if (openDirectReceipt) return focusAndHighlightReceiptCard(receiptId);
    pendingHighlight?.resolve(false);
    return new Promise(resolve => {
        pendingHighlight = { id: receiptId, resolve };
        ensureReceiptsLoaded().finally(() => {
            if (pendingHighlight?.resolve === resolve) {
                pendingHighlight = null;
                resolve(false);
            }
        });
    });
}

if (typeof window !== 'undefined') {
    window.addEventListener('valuon:dashboard-session-reset', () => {
        ++loadReceiptsSeq;
        ++highlightSequence;
        ++attViewerRequest;
        receiptRequest?.abort();
        receiptQueryPending = false;
        ++openReceiptRefreshSeq;
        currentClient = currentUserId = currentUserEmail = null;
        lastBusinessReceipts = [];
        lastPersonalReceipts = [];
        invalidatedPersonalReceiptIds.clear();
        deletedPersonalReceiptIds.clear();
        businessPage = personalPage = receiptSnapshot = null;
        renderedFeedHtml = renderedReceiptCounts = null;
        receiptsLoaded = false;
        activeBuyerReceiptInspector = activeBuyerQrData = null;
        buyerReceiptListScroll = null;
        returningToBuyerReceipts = false;
        clearBuyerReceiptLocation();
        attViewerItems = [];
        cancelInspectorDrum(document.getElementById('br-sheet-body'));
        const feed = document.getElementById('receipts-feed-root');
        if (feed) {
            showSnapshotStatus(feed, null);
            feed.replaceChildren();
        }
        pendingDeleteId = null;
        pendingDeleteRevision = null;
        document.getElementById('receipts-pending-cleanup-banner')?.remove();
        for (const id of ['br-sheet-title', 'br-sheet-sub', 'br-sheet-body', 'br-sheet-foot',
            'receipts-count-all', 'receipts-count-business', 'receipts-count-personal']) {
            document.getElementById(id)?.replaceChildren();
        }
        for (const id of ['buyer-receipt-inspector-drawer', 'buyer-receipt-inspector-backdrop',
            'buyer-receipt-qr-modal', 'attachments-viewer-modal', 'upload-modal', 'delete-receipt-modal']) {
            const el = document.getElementById(id);
            el?.classList.remove('active', 'open', 'is-open');
            el?.setAttribute('aria-hidden', 'true');
        }
        syncModalOpenClass();
    });
    window.addEventListener('online', () => {
        if (currentClient && currentUserId) {
            loadAllReceipts(currentUserEmail, currentUserId, currentClient, { silent: true }).catch(() => {});
        }
    });
}

// Auto-run only if loaded on a standalone receipts page (not inside dashboard.html)
if (!document.getElementById('view-receipts')) {
    ensureReceiptsLoaded();
}
