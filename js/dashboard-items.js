import { readPages } from './read-pages.js?v=202612291744';
import { requireAuth, setupLogout, getCurrentProfile } from './dashboard-auth.js?v=202612291744';
import { escapeHtml, logError, copyTextToClipboard } from './security.js?v=202612291744';
import { lazyPanel } from './lazy-panel.js?v=202612291744';
import { calculateDaysLeft, isNoWarranty, parseLocalDate, getWarrantyTotalDays } from './warranty-utils.js?v=202612291744';
import { buildBuyerReceiptOrFilter, fetchCurrentUserPhone } from './phone-utils.js?v=202612291744';
import { createSegmentedIndicator } from './segmented-indicator.js?v=202612291744';
import { haptic, morphCopyButton, pulseHighlight, attachSheetSwipeToDismiss, animateInspectorDrum, cancelInspectorDrum } from './ui-effects.js?v=202612291744';
import { saveOfflineSnapshot, loadOfflineSnapshot, removeOfflineSnapshot, showSnapshotStatus } from './offline-cache.js?v=202612291744';

let currentClient = null;
let currentUserId = null;
let currentUserObj = null;
let currentUserEmail = null;

let verifiedStats = { total: 0, active: 0, expiring: 0, expired: 0 };
let lastMineItems = [];
let lastVerifiedReceipts = [];
let lastVerifiedItems = [];
let linkedReceiptsByItemId = new Map();
let currentItemsSort = sessionStorage.getItem('valuon-items-sort') || 'newest';
let currentStatusFilter = 'all';
let activePassInspector = null;
let passKeyboardTrigger = null;
const shopPublicInfoCache = window.__valuonShopPublicInfoCache || (window.__valuonShopPublicInfoCache = new Map());

function prefetchShopPublicInfo(client, receipts) {
    if (!client || !Array.isArray(receipts) || !receipts.length) return;
    const uniqueIds = Array.from(new Set(receipts.map((r) => r?.shop_id).filter(Boolean).map(String)));
    uniqueIds.forEach((shopId) => {
        if (shopPublicInfoCache.has(shopId)) return;
        shopPublicInfoCache.set(shopId, undefined); // mark in-flight
        client.rpc('get_shop_public_info', { p_shop_id: shopId }).then(({ data: sData }) => {
            const row = Array.isArray(sData) ? sData[0] : sData;
            shopPublicInfoCache.set(shopId, row || null);
            if (activePassInspector && activePassInspector.kind === 'verified') {
                syncItemPassInspectorAfterRender();
            }
        }).catch(() => {
            shopPublicInfoCache.delete(shopId);
        });
    });
}
let currentItemsViewMode = 'grid';
try {
    const savedMode = localStorage.getItem('valuon-items-view-mode');
    if (savedMode === 'list' || savedMode === 'grid') currentItemsViewMode = savedMode;
} catch (_) { }
let userDefaultCurrency = 'EUR';
let calendarPromoDismissed = null;
const CALENDAR_PROMO_THRESHOLD = 5;
const verifiedReceiptPdfCache = new Map();
const SIGNED_URL_TTL = 60 * 60;

function renderItemCurrencySelects() {
    const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
    document.querySelectorAll('#add-modal select[name="currency"], #edit-modal select[name="currency"]').forEach((select) => {
        if (typeof window.renderCurrencyOptions === 'function') window.renderCurrencyOptions(select, lang);
    });
    if (typeof CustomSelect !== 'undefined') CustomSelect.refreshAll();
}

function renderItemTypeSelects() {
    const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
    document.querySelectorAll('#add-modal select[name="type"], #edit-modal select[name="type"]').forEach((select) => {
        if (typeof window.renderDeviceTypeOptions === 'function') window.renderDeviceTypeOptions(select, lang, { withIcons: true });
    });
    if (typeof CustomSelect !== 'undefined') CustomSelect.refreshAll();
}

let lastHandledItemsLang = (window.getValuonLang ? window.getValuonLang() : 'en');
let isHandlingItemsLangChange = false;

function formatProgressLabel(t, lang, progressTextKey, daysLeft) {
    let text = t?.[progressTextKey] || '';
    if (!text) {
        if (progressTextKey === 'days_left') text = window.t('days_left');
        else if (progressTextKey === 'warranty_expires_today') text = window.t('warranty_expires_today');
        else text = window.t('warranty_expired_text');
    }
    if (daysLeft > 0) {
        const count = Math.trunc(daysLeft);
        if (lang === 'ru') {
            const abs = Math.abs(count);
            const d = abs % 10;
            const dd = abs % 100;
            text = text.replace(/({count}\s*)([а-яА-ЯёЁ]+)/, (_, p, w) => {
                if (!w.toLowerCase().startsWith('дн')) return p + w;
                if (d === 1 && dd !== 11) return p + 'день';
                if (d >= 2 && d <= 4 && (dd < 10 || dd >= 20)) return p + 'дня';
                return p + 'дней';
            });
        } else if (Math.abs(count) === 1) {
            text = text.replace(/({count}\s*)days\b/i, '$1day');
        }
        text = text.replace('{count}', String(count));
    }
    return text;
}

window.addEventListener('lang-changed', () => {
    if (isHandlingItemsLangChange) return;
    const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
    const langActuallyChanged = lang !== lastHandledItemsLang;
    lastHandledItemsLang = lang;
    isHandlingItemsLangChange = true;
    try {
        renderItemCurrencySelects();
        renderItemTypeSelects();
        if (langActuallyChanged) {
            const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
            if (Array.isArray(lastMineItems) && document.getElementById('items-grid-mine')) {
                renderItems(lastMineItems, { animateCount: false, skipLangApply: true, skipAllSync: true });
            }
            if (Array.isArray(lastVerifiedReceipts) && document.getElementById('items-grid-verified')) {
                renderVerifiedItems(lastVerifiedReceipts, t, { animateCount: false, skipLangApply: true, skipAllSync: true });
            }
            if (document.getElementById('items-grid-all')) {
                renderAllItems({ animateCount: false, skipLangApply: true });
            }
        }
    } finally {
        isHandlingItemsLangChange = false;
    }
});

// Настройки — отдельная вкладка того же SPA (dashboard.html), которая
// подгружается один раз при заходе на страницу. Без этого слушателя смена
// валюты по умолчанию в настройках не долетала бы до модалки добавления
// вещи до перезагрузки страницы.
window.addEventListener('currency-changed', (e) => {
    if (e.detail?.currency) userDefaultCurrency = e.detail.currency;
});

function applySavedItemsTab() {
    let saved = 'all';
    try { saved = localStorage.getItem('valuon-items-tab') || 'all'; } catch (_) { }
    if (!['all', 'verified', 'mine'].includes(saved)) saved = 'all';
    if (saved === 'all') return;

    document.querySelectorAll('#items-tabs .items-tab').forEach((btn) => {
        const isTarget = btn.dataset.itemsTab === saved;
        btn.classList.toggle('active', isTarget);
        btn.setAttribute('aria-selected', isTarget ? 'true' : 'false');
    });

    document.getElementById('items-grid-all')?.classList.toggle('hidden', saved !== 'all');
    document.getElementById('items-grid-verified')?.classList.toggle('hidden', saved !== 'verified');
    document.getElementById('items-grid-mine')?.classList.toggle('hidden', saved !== 'mine');
}

async function initDashboardItems() {
    const auth = await requireAuth();
    if (!auth) return;

    currentClient = auth.client;
    currentUserId = auth.user.id;
    currentUserObj = auth.user;
    currentUserEmail = auth.user.email;
    setupLogout(auth.client);

    const renderSidebarProfile = (override) => {
        const triggerEl = document.getElementById('sidebar-profile-trigger');
        const avatarEl = document.getElementById('sidebar-profile-avatar');
        const nameEl = document.getElementById('sidebar-profile-name');
        const emailEl = document.getElementById('sidebar-profile-email');
        if (!avatarEl && !nameEl && !emailEl) return;
        const rawEmail = auth.user?.email || '';
        const isSyntheticTg = /@telegram\.valuon\.local$/i.test(rawEmail);
        const meta = auth.user?.user_metadata || {};
        const phoneDisplay = String(meta.phone || '').trim();
        const email = isSyntheticTg ? (phoneDisplay || 'Telegram') : rawEmail;
        const googleFull = String(meta.full_name || meta.name || '').trim();
        const spacePos = googleFull.indexOf(' ');
        const fallbackFirst = spacePos > 0 ? googleFull.slice(0, spacePos).trim() : googleFull;
        const fallbackLast = spacePos > 0 ? googleFull.slice(spacePos + 1).trim() : '';
        const firstName = String(override?.firstName !== undefined && override.firstName !== null ? override.firstName : (meta.first_name || meta.given_name || fallbackFirst || '')).trim();
        const lastName = String(override?.lastName !== undefined && override.lastName !== null ? override.lastName : (meta.last_name || meta.family_name || fallbackLast || '')).trim();
        const combined = [firstName, lastName].filter(Boolean).join(' ');
        const rawName = String(override?.displayName !== undefined ? override.displayName : (combined || meta.display_name || googleFull || '')).trim();
        const fallbackName = isSyntheticTg ? (phoneDisplay || 'Telegram') : (rawEmail ? rawEmail.split('@')[0] : 'Account');
        const displayName = rawName || fallbackName;

        let initials = '';
        if (firstName && lastName) {
            initials = (Array.from(firstName)[0] + Array.from(lastName)[0]).toUpperCase();
        } else if (firstName) {
            initials = Array.from(firstName)[0].toUpperCase();
        } else if (lastName) {
            initials = Array.from(lastName)[0].toUpperCase();
        } else {
            const parts = displayName.split(/\s+/).filter(Boolean);
            initials = parts.length >= 2
                ? (Array.from(parts[0])[0] + Array.from(parts[parts.length - 1])[0]).toUpperCase()
                : (Array.from(displayName)[0] || 'U').toUpperCase();
        }
        const safeInitials = initials || 'U';
        if (avatarEl) avatarEl.textContent = safeInitials;
        if (nameEl) nameEl.textContent = displayName;
        if (emailEl) emailEl.textContent = email;
        if (triggerEl) triggerEl.classList.remove('is-profile-loading');
        try {
            const payload = JSON.stringify({
                initials: safeInitials,
                displayName,
                email,
            });
            const isSessionOnly = sessionStorage.getItem('valuon-session-only') === '1';
            if (isSessionOnly) {
                sessionStorage.setItem('valuon-sidebar-profile', payload);
                localStorage.removeItem('valuon-sidebar-profile');
            } else {
                localStorage.setItem('valuon-sidebar-profile', payload);
                sessionStorage.removeItem('valuon-sidebar-profile');
            }
        } catch (_) { /* storage unavailable */ }
    };

    // Paint sidebar immediately from auth session (before profile/items/receipts queries)
    renderSidebarProfile();
    window.addEventListener('valuon:profile-updated', (e) => {
        renderSidebarProfile(e.detail || {});
    });

    applySavedItemsTab();
    setupItemsTabs(auth.user.id, auth.user.email, auth.client);
    setupItemsSort();
    setupItemsSearch();
    setupKpiStatusFilters();
    setupItemsViewToggle();
    setupQuickSearchHotkey();
    setupItemPassInspector();

    // Fetch profile, personal items, and verified receipts in parallel (shared profile cache)
    const profileTask = getCurrentProfile(auth.client, auth.user.id).then(profile => {
        if (currentUserId !== auth.user.id) return;
        userDefaultCurrency = profile?.currency || 'EUR';
        calendarPromoDismissed = Boolean(profile?.calendar_promo_dismissed);
        updateExportAllCalendarBar();
        if (profile && (profile.first_name || profile.last_name)) {
            renderSidebarProfile({
                firstName: profile.first_name || '',
                lastName: profile.last_name || '',
            });
        }
        renderItemCurrencySelects();
        renderItemTypeSelects();
        document.getElementById('add-item-btn')?.addEventListener('click', () => {
            if (currentUserId === auth.user.id) itemForms.run(forms => forms.openAdd());
        });
    });
    await Promise.all([
        profileTask,
        loadItems(auth.user.id, auth.client, { warm: true }),
        loadVerifiedItems(auth.user.email, auth.client, { warm: true })
    ]);
    if (currentUserId !== auth.user.id) return;
    maybeSelectMineDefault();
    const urlParams = new URLSearchParams(window.location.search);
    const highlightItemId = urlParams.get('highlight_item');
    if (highlightItemId) {
        urlParams.delete('highlight_item');
        const nextQs = urlParams.toString();
        try { history.replaceState(null, '', `${window.location.pathname}${nextQs ? `?${nextQs}` : ''}${window.location.hash}`); } catch (_) { }
        focusAndHighlightItemCard(highlightItemId);
    }
    window.addEventListener('phone-changed', () => {
        verifiedReceiptPdfCache.clear();
        loadVerifiedItems(auth.user.email, auth.client);
    });

    let liveReceiptsRefreshTimer = null;
    window.addEventListener('valuon:receipts-updated', () => {
        clearTimeout(liveReceiptsRefreshTimer);
        liveReceiptsRefreshTimer = setTimeout(() => {
            verifiedReceiptPdfCache.clear();
            loadVerifiedItems(auth.user.email, auth.client, { silent: true });
        }, 250);
    });
    window.addEventListener('valuon:items-receipt-link-changed', async event => {
        const receiptId = event.detail?.receiptId;
        for (const [id, link] of linkedReceiptsByItemId) {
            if (!receiptId || link.id === receiptId) {
                linkedReceiptsByItemId.set(id, { id: link.id, detailsPending: true });
            }
        }
        await invalidateMineSnapshot(auth.user.id);
        loadItems(auth.user.id, auth.client, { silent: true });
    });
}

const VALID_ITEMS_SORTS = new Set(['newest', 'warranty_asc', 'price_desc', 'price_asc']);
let currentItemsSearch = '';
const ITEMS_PAGE_SIZE = 12;
let visibleAllItemsLimit = ITEMS_PAGE_SIZE;
let visibleMineItemsLimit = ITEMS_PAGE_SIZE;
let visibleVerifiedItemsLimit = ITEMS_PAGE_SIZE;
let lastAllVerifiedItems = [];

function buildItemsLoadMoreHtml(shown, total, kind, t, lang) {
    const remaining = Math.max(0, total - shown);
    if (remaining <= 0) return '';
    const nextBatch = Math.min(ITEMS_PAGE_SIZE, remaining);
    const btnLabel = escapeHtml(t.btn_load_more || (lang === 'ru' ? 'Показать ещё' : 'Show more'));
    const metaTpl = t.load_more_shown || (lang === 'ru' ? 'Показано {shown} из {total}' : 'Showing {shown} of {total}');
    const metaText = escapeHtml(metaTpl.replace('{shown}', String(shown)).replace('{total}', String(total)));
    return `
        <div class="list-load-more-wrap">
            <button type="button" class="btn-load-more" data-load-more-items="${kind}">
                <i class="fa-solid fa-chevron-down" aria-hidden="true"></i>
                <span>${btnLabel}</span>
                <span class="btn-load-more-count">+${nextBatch}</span>
            </button>
            <span class="list-load-more-meta">${metaText}</span>
        </div>`;
}
const dirtySearchTabs = { all: false, mine: false, verified: false };

function getActiveItemsTab() {
    const active = document.querySelector('#items-tabs .items-tab.active');
    const tab = active?.dataset?.itemsTab;
    return (tab === 'mine' || tab === 'verified') ? tab : 'all';
}

function renderActiveItemsTabForSearch() {
    const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
    const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
    const activeTab = getActiveItemsTab();
    if (activeTab === 'all') {
        renderAllItems({ animateCount: false });
        dirtySearchTabs.all = false;
        dirtySearchTabs.mine = true;
        dirtySearchTabs.verified = true;
    } else if (activeTab === 'mine') {
        renderItems(lastMineItems, { animateCount: false, skipAllSync: true });
        dirtySearchTabs.mine = false;
        dirtySearchTabs.all = true;
        dirtySearchTabs.verified = true;
    } else {
        renderVerifiedItems(lastVerifiedReceipts, t, { animateCount: false, skipAllSync: true });
        dirtySearchTabs.verified = false;
        dirtySearchTabs.all = true;
        dirtySearchTabs.mine = true;
    }
}

function setupItemsSearch() {
    const input = document.getElementById('items-search-input');
    const clearBtn = document.getElementById('items-search-clear');
    if (!input) return;

    let searchDebounceTimer = null;

    const applySearch = (val) => {
        currentItemsSearch = String(val || '').trim().toLowerCase();
        visibleAllItemsLimit = ITEMS_PAGE_SIZE;
        visibleMineItemsLimit = ITEMS_PAGE_SIZE;
        visibleVerifiedItemsLimit = ITEMS_PAGE_SIZE;
        if (clearBtn) clearBtn.style.display = currentItemsSearch ? '' : 'none';
        renderActiveItemsTabForSearch();
    };

    input.addEventListener('input', () => {
        const val = input.value;
        if (clearBtn) clearBtn.style.display = String(val || '').trim() ? '' : 'none';
        clearTimeout(searchDebounceTimer);
        searchDebounceTimer = setTimeout(() => applySearch(val), 120);
    });
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && input.value) {
            clearTimeout(searchDebounceTimer);
            input.value = '';
            applySearch('');
        }
    });
    clearBtn?.addEventListener('click', () => {
        clearTimeout(searchDebounceTimer);
        input.value = '';
        applySearch('');
        input.focus();
    });
}

function clearItemsSearch() {
    if (!currentItemsSearch) return false;
    currentItemsSearch = '';
    const input = document.getElementById('items-search-input');
    const clearBtn = document.getElementById('items-search-clear');
    if (input) input.value = '';
    if (clearBtn) clearBtn.style.display = 'none';
    renderActiveItemsTabForSearch();
    return true;
}

function findItemCard(itemId, gridSelector) {
    if (!itemId) return null;
    const escaped = CSS.escape(String(itemId));
    const direct = document.querySelector(`${gridSelector} .mine-item-card[data-item-id="${escaped}"]`);
    if (direct) return direct;
    const byAttr = document.querySelector(`${gridSelector} [data-item-id="${escaped}"], ${gridSelector} [data-id="${escaped}"]`)?.closest('.mine-item-card');
    if (byAttr) return byAttr;
    const unitPrefix = CSS.escape(`${String(itemId)}__unit_`);
    return document.querySelector(`${gridSelector} .mine-item-card[data-item-id^="${unitPrefix}"]`) || null;
}

function focusAndHighlightItemCard(itemId) {
    if (!itemId) return false;
    const locate = () => {
        if (getActiveItemsTab() === 'all') {
            const allCard = findItemCard(itemId, '#items-grid-all');
            if (allCard) return { card: allCard, tab: 'all' };
        }
        const mineCard = findItemCard(itemId, '#items-grid-mine');
        if (mineCard) return { card: mineCard, tab: 'mine' };
        const verifiedCard = findItemCard(itemId, '#items-grid-verified');
        if (verifiedCard) return { card: verifiedCard, tab: 'verified' };
        return null;
    };
    let found = locate();
    if (!found && clearItemsSearch()) {
        found = locate();
    }
    if (!found && currentStatusFilter !== 'all') {
        setKpiStatusFilter('all');
        found = locate();
    }
    if (!found) {
        const targetStr = String(itemId);
        const inMine = Array.isArray(lastMineItems) && lastMineItems.some(it => String(it.id) === targetStr);
        const inVerified = Array.isArray(lastVerifiedItems) && lastVerifiedItems.some(it => String(it.id) === targetStr || String(it.id).startsWith(`${targetStr}__unit_`));
        if (inMine && visibleMineItemsLimit < lastMineItems.length) {
            visibleMineItemsLimit = lastMineItems.length;
            renderItems(lastMineItems, { animateCount: false });
            found = locate();
        } else if (inVerified && visibleVerifiedItemsLimit < lastVerifiedItems.length) {
            visibleVerifiedItemsLimit = lastVerifiedItems.length;
            const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
            const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
            renderVerifiedItems(lastVerifiedReceipts, t, { animateCount: false });
            found = locate();
        }
    }
    if (!found) return false;
    activateItemsTab(found.tab, { instant: true });
    requestAnimationFrame(() => {
        _itemsTabsIndicator?.update(true);
        setTimeout(() => pulseHighlight(found.card), 120);
    });
    return true;
}

function matchesStatusFilter(item) {
    if (!currentStatusFilter || currentStatusFilter === 'all') return true;
    if (isNoWarranty(item)) return false;
    const daysLeft = calculateDaysLeft(item.warranty_end_date);
    const status = getStatusInfo(daysLeft);
    if (currentStatusFilter === 'warning') {
        return status?.class === 'warning' || status?.class === 'urgent';
    }
    return status?.class === currentStatusFilter;
}

function updateKpiFilterUI() {
    const bar = document.getElementById('dashboard-kpi-bar');
    if (!bar) return;
    bar.querySelectorAll('.stat-card[data-status-filter]').forEach((btn) => {
        const isActive = btn.dataset.statusFilter === currentStatusFilter;
        btn.classList.toggle('is-active', isActive);
        btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });
}

let _itemsViewIndicator = null;

function setKpiStatusFilter(nextFilter) {
    const normalized = ['all', 'active', 'warning', 'expired'].includes(nextFilter) ? nextFilter : 'all';
    const resolved = (normalized !== 'all' && currentStatusFilter === normalized) ? 'all' : normalized;
    if (resolved === currentStatusFilter) return;

    currentStatusFilter = resolved;
    visibleAllItemsLimit = ITEMS_PAGE_SIZE;
    visibleMineItemsLimit = ITEMS_PAGE_SIZE;
    visibleVerifiedItemsLimit = ITEMS_PAGE_SIZE;
    updateKpiFilterUI();

    const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
    const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
    renderItems(lastMineItems, { animateCount: false, skipLangApply: true, skipAllSync: true });
    renderVerifiedItems(lastVerifiedReceipts, t, { animateCount: false, skipAllSync: true });
    renderAllItems({ animateCount: false });
}

function setupKpiStatusFilters() {
    const bar = document.getElementById('dashboard-kpi-bar');
    if (!bar) return;
    updateKpiFilterUI();
    bar.addEventListener('click', (e) => {
        const btn = e.target.closest('.stat-card[data-status-filter]');
        if (!btn) return;
        haptic?.(10);
        setKpiStatusFilter(btn.dataset.statusFilter);
    });
}

function animateGridViewSwitch() {
    const grids = [
        document.getElementById('items-grid-all'),
        document.getElementById('items-grid-mine'),
        document.getElementById('items-grid-verified')
    ].filter(Boolean);
    grids.forEach((grid) => {
        if (grid.classList.contains('hidden')) return;
        // Mark existing cards settled so removing the switch class never replays cardStaggerIn
        grid.querySelectorAll('.mine-item-card:not(.is-settled)').forEach((card) => {
            card.classList.add('is-settled');
        });
        grid.classList.remove('is-view-switching');
        void grid.offsetWidth;
        grid.classList.add('is-view-switching');
        clearTimeout(grid._viewSwitchTimer);
        grid._viewSwitchTimer = setTimeout(() => {
            grid.classList.remove('is-view-switching');
        }, 240);
    });
}

function applyItemsViewMode(mode, { animate = false } = {}) {
    const nextMode = mode === 'list' ? 'list' : 'grid';
    const changed = nextMode !== currentItemsViewMode;
    currentItemsViewMode = nextMode;
    const isList = currentItemsViewMode === 'list';
    document.getElementById('items-grid-all')?.classList.toggle('is-list-view', isList);
    document.getElementById('items-grid-mine')?.classList.toggle('is-list-view', isList);
    document.getElementById('items-grid-verified')?.classList.toggle('is-list-view', isList);
    document.querySelectorAll('#items-view-toggle .items-view-btn').forEach((btn) => {
        const active = btn.dataset.viewMode === currentItemsViewMode;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    _itemsViewIndicator?.update(!animate);
    if (animate && changed) {
        animateGridViewSwitch();
    }
    try { localStorage.setItem('valuon-items-view-mode', currentItemsViewMode); } catch (_) { }
}

function setupQuickSearchHotkey() {
    const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
    const kbdLabel = isMac ? '⌘K' : 'Ctrl K';
    document.querySelectorAll('#header-search-kbd, #receipts-search-kbd').forEach((el) => {
        el.textContent = kbdLabel;
    });

    // Keep search next to primary CTA on desktop, and directly under section heading on mobile/tablet
    const placements = [
        {
            searchBox: document.getElementById('header-search-box'),
            headerActions: document.querySelector('#view-items .content-header-actions'),
            primaryBtn: document.getElementById('add-item-btn'),
            toolbar: document.querySelector('#view-items .section-toolbar-controls')
        },
        {
            searchBox: document.getElementById('receipts-header-search-box'),
            headerActions: document.querySelector('#view-receipts .content-header-actions'),
            primaryBtn: document.getElementById('upload-receipt-btn'),
            toolbar: document.querySelector('#view-receipts .section-toolbar-controls')
        }
    ].filter((p) => p.searchBox && p.headerActions && p.toolbar);

    if (placements.length) {
        const mq = window.matchMedia('(max-width: 768px)');
        const placeAll = () => {
            placements.forEach(({ searchBox, headerActions, primaryBtn, toolbar }) => {
                if (mq.matches) {
                    if (searchBox.parentElement !== toolbar) {
                        toolbar.prepend(searchBox);
                    }
                } else if (searchBox.parentElement !== headerActions) {
                    headerActions.insertBefore(searchBox, primaryBtn || headerActions.firstChild);
                }
            });
        };
        placeAll();
        mq.addEventListener?.('change', placeAll);
    }

    const focusActiveSearch = () => {
        const itemsView = document.getElementById('view-items');
        const receiptsView = document.getElementById('view-receipts');
        const isItemsActive = itemsView && itemsView.classList.contains('active');
        const isReceiptsActive = receiptsView && receiptsView.classList.contains('active');
        if (!isItemsActive && !isReceiptsActive) return false;
        const targetInput = document.getElementById(isReceiptsActive ? 'receipts-search-input' : 'items-search-input');
        if (!targetInput) return false;
        const rect = targetInput.getBoundingClientRect();
        const isVisible = rect.top >= 0 && rect.bottom <= window.innerHeight;
        if (!isVisible) {
            targetInput.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
        targetInput.focus({ preventScroll: true });
        targetInput.select?.();
        return true;
    };

    document.addEventListener('keydown', (e) => {
        if ((e.metaKey || e.ctrlKey) && String(e.key).toLowerCase() === 'k') {
            if (document.querySelector('.modal-overlay.open, .modal-overlay.is-open, .modal.open')) return;
            if (focusActiveSearch()) {
                e.preventDefault();
            }
        }
    });
}

function setupItemsViewToggle() {
    const toggle = document.getElementById('items-view-toggle');
    const indicator = document.getElementById('items-view-indicator');
    if (toggle && indicator) {
        _itemsViewIndicator = createSegmentedIndicator(toggle, indicator, {
            itemSelector: '.items-view-btn',
            activeClass: 'active'
        });
    }
    applyItemsViewMode(currentItemsViewMode, { animate: false });
    if (!toggle) return;
    toggle.addEventListener('click', (e) => {
        const btn = e.target.closest('.items-view-btn[data-view-mode]');
        if (!btn) return;
        haptic?.(10);
        applyItemsViewMode(btn.dataset.viewMode, { animate: true });
    });
    window.addEventListener('lang-changed', () => {
        requestAnimationFrame(() => _itemsViewIndicator?.update(true));
    });
    window.addEventListener('resize', () => {
        _itemsViewIndicator?.update(true);
    });
}

function matchesItemSearch(item, isVerified) {
    if (!currentItemsSearch) return true;
    const fields = isVerified
        ? [item.item_name, item.name, item.shop_name, item.category, item.serial_number, item.receipt_number]
        : [item.name, item.brand, item.store_name, item.serial_number, item.location, item.type];
    return fields.some(v => v && String(v).toLowerCase().includes(currentItemsSearch));
}

function renderItemsSearchEmpty(grid, t) {
    grid.innerHTML = `
        <div class="empty-state">
            <div class="empty-icon"><i class="fa-solid fa-magnifying-glass"></i></div>
            <h3 data-i18n="search_empty_title">${escapeHtml(t.search_empty_title || 'Nothing found')}</h3>
            <p data-i18n="search_empty_desc">${escapeHtml(t.search_empty_desc || 'Try a different search query')}</p>
            <button type="button" class="btn btn-outline empty-state-cta btn-reset-items-search">
                <span data-i18n="search_reset_btn">${escapeHtml(t.search_reset_btn || 'Reset search')}</span>
            </button>
        </div>`;
    grid.querySelector('.btn-reset-items-search')?.addEventListener('click', () => {
        const hadFilter = currentStatusFilter !== 'all';
        if (hadFilter) {
            currentStatusFilter = 'all';
            updateKpiFilterUI();
        }
        const input = document.getElementById('items-search-input');
        if (input && input.value) {
            input.value = '';
            input.dispatchEvent(new Event('input'));
        } else if (hadFilter) {
            const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
            const tr = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
            renderItems(lastMineItems, { animateCount: false });
            renderVerifiedItems(lastVerifiedReceipts, tr, { animateCount: false });
        }
    });
}

function setupItemsSort() {
    const select = document.getElementById('items-sort-select');
    if (!select) return;
    if (!VALID_ITEMS_SORTS.has(currentItemsSort)) {
        currentItemsSort = 'newest';
    }
    select.value = currentItemsSort;
    if (typeof CustomSelect !== 'undefined') CustomSelect.refreshAll();

    select.addEventListener('change', () => {
        const nextSort = VALID_ITEMS_SORTS.has(select.value) ? select.value : 'newest';
        currentItemsSort = nextSort;
        visibleAllItemsLimit = ITEMS_PAGE_SIZE;
        visibleMineItemsLimit = ITEMS_PAGE_SIZE;
        visibleVerifiedItemsLimit = ITEMS_PAGE_SIZE;
        sessionStorage.setItem('valuon-items-sort', nextSort);
        const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
        const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
        renderItems(lastMineItems, { animateCount: false, skipAllSync: true });
        renderVerifiedItems(lastVerifiedReceipts, t, { animateCount: false, skipAllSync: true });
        renderAllItems({ animateCount: false });
    });
}

function getItemDateTs(item) {
    const raw = item.purchase_date || item.created_at;
    if (!raw) return 0;
    const dt = (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.trim()))
        ? parseLocalDate(raw)
        : new Date(raw);
    const ms = dt ? dt.getTime() : NaN;
    return Number.isFinite(ms) ? ms : 0;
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

const CARD_DATE_LOCALES = {
    en: 'en-GB',
    ru: 'ru-RU',
    et: 'et-EE',
    de: 'de-DE',
    fr: 'fr-FR',
    es: 'es-ES',
};

function formatCardDate(isoStr, lang) {
    if (!isoStr) return '';
    const d = String(isoStr).slice(0, 10).split('-');
    if (d.length !== 3) return String(isoStr);
    const y = Number(d[0]), m = Number(d[1]), day = Number(d[2]);
    if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(day)) return String(isoStr);
    try {
        const locale = CARD_DATE_LOCALES[lang] || 'en-GB';
        return new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' })
            .format(new Date(Date.UTC(y, m - 1, day)));
    } catch (_) {
        return `${d[2]}.${d[1]}.${d[0]}`;
    }
}

function sortDashboardItems(items, mode, isVerified) {
    const copy = [...(items || [])];
    const getPrice = (it) => {
        const verified = isVerified === 'mixed' ? Boolean(it._isVerified) : Boolean(isVerified);
        const val = parseFloat(verified ? it.gross_total : it.price);
        if (!Number.isFinite(val) || val <= 0) return null;
        const cur = String(it.currency || 'EUR').trim().toUpperCase();
        const rate = APPROX_EUR_RATES[cur] || 1;
        return val * rate;
    };

    copy.sort((a, b) => {
        if (mode === 'warranty_asc') {
            const noA = isNoWarranty(a);
            const noB = isNoWarranty(b);
            const daysA = noA ? null : calculateDaysLeft(a.warranty_end_date);
            const daysB = noB ? null : calculateDaysLeft(b.warranty_end_date);
            const bucketA = noA ? 2 : (daysA >= 0 ? 0 : 1);
            const bucketB = noB ? 2 : (daysB >= 0 ? 0 : 1);
            if (bucketA !== bucketB) return bucketA - bucketB;
            if (bucketA === 0 && daysA !== daysB) return daysA - daysB;
            if (bucketA === 1 && daysA !== daysB) return daysB - daysA;
            return getItemDateTs(b) - getItemDateTs(a);
        }
        if (mode === 'price_desc' || mode === 'price_asc') {
            const pa = getPrice(a);
            const pb = getPrice(b);
            if (pa === null && pb === null) return getItemDateTs(b) - getItemDateTs(a);
            if (pa === null) return 1;
            if (pb === null) return -1;
            if (pa !== pb) return mode === 'price_desc' ? pb - pa : pa - pb;
            return getItemDateTs(b) - getItemDateTs(a);
        }
        return getItemDateTs(b) - getItemDateTs(a);
    });
    return copy;
}

// Lists and preferences can change while a panel is loading or already open.
const state = {
    get userId() { return currentUserId; },
    get mine() { return lastMineItems; },
    get links() { return linkedReceiptsByItemId; },
    get receiptLinksPartialError() { return receiptLinksPartialError; },
    retryReceiptLinks: () => {
        if (currentUserId && currentClient) return loadItems(currentUserId, currentClient);
    },
    removeMineItemLocally: (deletedId) => {
        const target = String(deletedId);
        lastMineItems = lastMineItems.filter(it => String(it.id) !== target);
        linkedReceiptsByItemId.delete(target);
        if (activePassInspector?.kind === 'mine' && String(activePassInspector.id) === target) {
            closeItemPassInspector();
        }
        const mineCountEl = document.getElementById('items-count-mine');
        if (mineCountEl) window.animateCount(mineCountEl, lastMineItems.length);
        renderAllItems({ animateCount: true });
        updateStats(lastMineItems);
    },
    get currency() { return userDefaultCurrency; },
    get inspector() { return activePassInspector; },
};

const itemForms = lazyPanel(
    () => import('./dashboard-item-forms.js?v=202612291744'),
    () => ({ currentClient, currentUserId, currentUserObj, state, findItemCard, loadItems, invalidateMineSnapshot, activateItemsTab }),
    'load_error'
);
const itemInspector = lazyPanel(
    () => import('./dashboard-item-inspector.js?v=202612291744'),
    () => ({
        currentClient, state, shopPublicInfoCache, formatProgressLabel, formatCardDate, getStatusInfo,
        getPassSheetEls, updateItemPassInspectorPosition, openEditModal,
        openDeleteModal, openVerifiedQrPassFromBtn, downloadVerifiedReceiptPDF, openLinkedPersonalReceipt,
    }),
    'load_error'
);
const itemDocuments = lazyPanel(
    () => import('./dashboard-item-documents.js?v=202612291744'),
    () => ({ currentClient, currentUserId, currentUserEmail, state, verifiedReceiptPdfCache }),
    'load_error'
);

function openEditModal(id) {
    return itemForms.run(forms => forms.openEdit(id));
}

function openDeleteModal(id) {
    return itemForms.run(forms => forms.openDelete(id));
}

let itemReceiptOpenSeq = 0;

function openLinkedPersonalReceipt(id, btn) {
    const seq = ++itemReceiptOpenSeq;
    const openedFromInspector = Boolean(btn?.closest?.('#item-inspector-drawer') && activePassInspector);
    const expectedInspectorId = openedFromInspector ? String(activePassInspector.id) : null;
    const isCurrent = () => (
        seq === itemReceiptOpenSeq
        && (!openedFromInspector || (Boolean(activePassInspector) && String(activePassInspector.id) === expectedInspectorId))
    );
    return itemDocuments.run(docs => (
        isCurrent() ? docs.openLinkedPersonalReceipt(id, btn, { isCurrent }) : undefined
    ));
}

function downloadVerifiedReceiptPDF(id, btn) {
    return itemDocuments.run(docs => docs.downloadVerifiedReceiptPDF(id, btn));
}

let loadItemsSeq = 0;
let loadItemsRequest;
let mineSnapshotInvalidated = false;
let mineRenderKey = null;
let verifiedRenderKey = null;

function invalidateMineSnapshot(userId) {
    if (userId !== currentUserId) return;
    mineSnapshotInvalidated = true;
    ++loadItemsSeq;
    loadItemsRequest?.abort();
    return removeOfflineSnapshot(userId, 'items_mine');
}

function setItemsSnapshotStatus(grid, snapshot) {
    const visible = window.scrollY > 0 && grid.getClientRects().length > 0;
    const top = visible ? grid.getBoundingClientRect().top : 0;
    showSnapshotStatus(grid, snapshot);
    if (visible) {
        const offset = grid.getBoundingClientRect().top - top;
        if (Math.abs(offset) > 1) window.scrollBy({ top: offset, behavior: 'instant' });
    }
}

function refreshItemGrid(grid, render) {
    const cards = [...grid.querySelectorAll('.mine-item-card')];
    const anchor = window.scrollY > 0 && !grid.classList.contains('hidden')
        ? cards.find(card => card.getClientRects().length && card.getBoundingClientRect().bottom > 0)
        : null;
    const y = anchor?.getBoundingClientRect().top;
    render({ settledIds: new Set(cards.map(card => card.dataset.itemId)) });
    const next = anchor && findItemCard(anchor.dataset.itemId, '#' + grid.id);
    if (next?.getClientRects().length) {
        const offset = next.getBoundingClientRect().top - y;
        if (Math.abs(offset) > 1) window.scrollBy({ top: offset, behavior: 'instant' });
    }
}

function maybeSelectMineDefault() {
    // 'all' tab is now the default and already displays both confirmed and personal items
}

function applyMineItems(grid, items, links) {
    const key = JSON.stringify([items, Array.from(links, ([id, link]) => [id, link.id]), items.length === 0 && lastVerifiedItems.length > 0]);
    lastMineItems = items;
    for (const [id, link] of links) {
        const old = linkedReceiptsByItemId.get(id);
        const sameRevision = old?.revision != null && link.revision != null && old.revision === link.revision;
        if (old?.id === link.id && !old.detailsPending && sameRevision) {
            links.set(id, old);
        }
    }
    linkedReceiptsByItemId = links;
    if (key !== mineRenderKey) {
        mineRenderKey = key;
        refreshItemGrid(grid, opts => renderItems(items, opts));
        updateStats(items);
        maybeSelectMineDefault();
    }
}

function applyMineSnapshot(grid, snapshot, offline) {
    if (!Array.isArray(snapshot?.payload?.items)) return false;
    setItemsSnapshotStatus(grid, offline ? snapshot : null);
    applyMineItems(grid, snapshot.payload.items, new Map(snapshot.payload.linkedReceipts || []));
    return true;
}

async function loadItems(userId, client, { silent = false, warm = false } = {}) {
    const grid = document.querySelector('#items-grid-mine');
    if (!grid || userId !== currentUserId) return;

    const seq = ++loadItemsSeq;
    loadItemsRequest?.abort();
    loadItemsRequest = new AbortController();
    const { signal } = loadItemsRequest;

    if (!silent && mineRenderKey === null) {
        const allGrid = document.querySelector('#items-grid-all');
        const targetGrids = (allGrid && verifiedRenderKey === null && !allGrid.querySelector('.mine-item-card'))
            ? [grid, allGrid]
            : [grid];
        const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
        const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
        targetGrids.forEach((g) => {
            g.innerHTML = '<div class="rotating-loader"></div>';
            const loaderEl = g.querySelector('.rotating-loader');
            if (loaderEl && typeof RotatingTextLoader !== 'undefined') {
                new RotatingTextLoader(loaderEl, [
                    t.loading_items || 'Загружаем покупки…',
                    t.loading_items_check || 'Проверяем данные…',
                    t.loading_items_update || 'Обновляем статусы…'
                ], { interval: 800 });
            }
        });
    }

    let itemsRes;
    let receiptsRes;
    let receiptLinksRes;
    const cached = warm && !mineSnapshotInvalidated ? loadOfflineSnapshot(userId, 'items_mine') : null;
    let responseReady = false;
    if (cached && navigator.onLine !== false) {
        cached.then(snapshot => {
            if (!responseReady && seq === loadItemsSeq && !mineSnapshotInvalidated) applyMineSnapshot(grid, snapshot, false);
        }).catch(error => logError('items:snapshot', error));
    }
    try {
        if (navigator.onLine === false) throw new Error('Offline');
        [itemsRes, receiptsRes, receiptLinksRes] = await Promise.all([
            readPages(options => client
                .from('items')
                .select('*', options)
                .eq('user_id', userId)
                .order('created_at', { ascending: false }).abortSignal(signal)),
            readPages(options => client
                .from('receipts')
                .select('id, item_id, revision', options)
                .eq('user_id', userId)
                .order('created_at', { ascending: false }).abortSignal(signal)),
            readPages(options => client
                .from('receipt_item_links')
                .select('item_id, receipt_id', options)
                .eq('user_id', userId).abortSignal(signal), 'item_id')
        ]);
    } catch (netErr) {
        itemsRes = { data: null, error: netErr };
        receiptsRes = { data: null, error: netErr };
        receiptLinksRes = { data: null, error: netErr };
    }

    responseReady = true;
    if (seq !== loadItemsSeq) return;

    const { data: items, error } = itemsRes;

    if (!error) setItemsSnapshotStatus(grid, null);
    if (error) {
        const snap = mineSnapshotInvalidated ? null : await (cached || loadOfflineSnapshot(userId, 'items_mine'));
        if (seq !== loadItemsSeq) return;
        if (applyMineSnapshot(grid, snap, true)) return;
        logError('items:load', error);
        mineRenderKey = null;
        if (mineSnapshotInvalidated && activePassInspector?.kind === 'mine') closeItemPassInspector();
        showSnapshotStatus(grid, null);
        grid.innerHTML = '<p class="empty-state error">' + (window.t('ui_data_load_error')) + '</p>';
        return;
    }

    const partialLinksFailed = Boolean(receiptLinksRes?.error || receiptsRes?.error);
    receiptLinksPartialError = partialLinksFailed;

    const links = new Map();
    const revisionByReceiptId = new Map();
    if (!receiptsRes.error && Array.isArray(receiptsRes.data)) {
        receiptsRes.data.forEach(r => {
            if (r?.id != null && r?.revision != null) {
                revisionByReceiptId.set(String(r.id), r.revision);
            }
        });
    }
    if (!receiptLinksRes?.error && Array.isArray(receiptLinksRes?.data)) {
        receiptLinksRes.data.forEach(link => {
            const rec = link?.receipt_id;
            if (!rec || !link?.item_id) return;
            const key = String(link.item_id);
            if (!links.has(key)) {
                links.set(key, {
                    id: rec,
                    revision: revisionByReceiptId.get(String(rec)) ?? null,
                    detailsPending: true,
                });
            }
        });
    }
    if (!receiptsRes.error && Array.isArray(receiptsRes.data)) {
        receiptsRes.data.forEach(r => {
            if (r?.item_id == null) return;
            const key = String(r.item_id);
            if (!links.has(key)) {
                links.set(key, {
                    id: r.id,
                    revision: r.revision ?? null,
                    detailsPending: true,
                });
            }
        });
    }

    const safeItems = items || [];

    if (partialLinksFailed) {
        // Preserve previously known links from memory or offline snapshot until links reload succeeds.
        const itemIdSet = new Set(safeItems.map(it => String(it.id)));
        linkedReceiptsByItemId.forEach((val, key) => {
            if (itemIdSet.has(key) && !links.has(key)) links.set(key, val);
        });
        try {
            const snap = await (cached || loadOfflineSnapshot(userId, 'items_mine'));
            if (seq !== loadItemsSeq) return;
            const snapLinks = snap?.payload?.linkedReceipts;
            if (Array.isArray(snapLinks)) {
                snapLinks.forEach(([key, val]) => {
                    const k = String(key);
                    if (itemIdSet.has(k) && !links.has(k) && val) links.set(k, val);
                });
            }
        } catch (_) { /* ignore snapshot read error */ }
        showReceiptLinksPartialNotice(grid, () => loadItems(userId, client));
    } else {
        showReceiptLinksPartialNotice(grid, null);
    }

    // Never replace a complete offline snapshot with a partial link query.
    if (!partialLinksFailed) {
        saveOfflineSnapshot(userId, 'items_mine', {
            items: safeItems,
            linkedReceipts: Array.from(links.entries()),
        }).then(saved => {
            if (saved && seq === loadItemsSeq) mineSnapshotInvalidated = false;
        });
    }
    applyMineItems(grid, safeItems, links);
}

let receiptLinksPartialError = false;

function showReceiptLinksPartialNotice(grid, onRetry) {
    if (!grid) return;
    const id = 'items-links-partial-notice';
    document.getElementById(id)?.remove();
    if (!onRetry) return;
    const lang = window.getValuonLang ? window.getValuonLang() : 'en';
    const dt = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
    const msg = dt.receipt_links_partial_error
        || (lang !== 'ru' ? 'Could not verify all receipt links. Retry to refresh.' : 'Не удалось проверить все связи с чеками. Повторите загрузку.');
    const retryTxt = window.t('ui_retry') || (lang !== 'ru' ? 'Try again' : 'Повторить');
    const notice = document.createElement('div');
    notice.id = id;
    notice.className = 'snapshot-notice';
    notice.setAttribute('role', 'status');
    notice.style.display = 'flex';
    notice.style.alignItems = 'center';
    notice.style.justifyContent = 'space-between';
    notice.style.gap = '10px';
    notice.style.flexWrap = 'wrap';
    notice.innerHTML = `<span>${escapeHtml(msg)}</span>
        <button type="button" class="btn btn-outline btn-sm items-links-retry-btn">
            <i class="fa-solid fa-rotate-right" aria-hidden="true"></i>
            <span>${escapeHtml(retryTxt)}</span>
        </button>`;
    const btn = notice.querySelector('.items-links-retry-btn');
    btn?.addEventListener('click', () => {
        btn.disabled = true;
        onRetry();
    }, { once: true });
    grid.before(notice);
}

export { calculateDaysLeft };

function getStatusInfo(daysLeft) {
    if (daysLeft > 30) return { class: 'active' };
    if (daysLeft > 3) return { class: 'warning' };
    if (daysLeft >= 0) return { class: 'urgent' };
    return { class: 'expired' };
}

function renderNewUserOnboarding(grid, t, lang) {
    const isRu = lang === 'ru';
    const langPrefix = (lang && lang !== 'en' && ['ru', 'et', 'de', 'fr', 'es'].includes(lang)) ? `/${lang}` : '';
    const title = t.onboarding_title || (isRu ? 'Добро пожаловать в Valuon' : 'Welcome to Valuon');
    const subtitle = t.onboarding_subtitle || (isRu
        ? 'Сохраняйте чеки и гарантии или протестируйте криптографическую верификацию за 10 секунд.'
        : 'Store receipts and warranties, or test cryptographic verification in 10 seconds.');
    const uploadTitle = t.onboarding_upload_title || (isRu ? 'Загрузить первый чек (авто-OCR)' : 'Upload your first receipt (auto-OCR)');
    const uploadDesc = t.onboarding_upload_desc || (isRu
        ? 'Сфоткайте или загрузите PDF — данные заполнятся локально в браузере.'
        : 'Snap a photo or upload a PDF — details are parsed locally in your browser.');
    const bizTitle = t.onboarding_business_title || (isRu ? 'Попробовать Valuon Business' : 'Try Valuon Business');
    const bizDesc = t.onboarding_business_desc || (isRu
        ? 'Выпишите тестовый чек с цифровой подписью Ed25519 и QR-кодом.'
        : 'Issue a test receipt signed with Ed25519 and an instant QR code.');
    const demoText = t.onboarding_demo_link || (isRu
        ? 'Или откройте живой демо-чек Ed25519'
        : 'Or open a live Ed25519 demo receipt');

    grid.innerHTML = `
        <div class="onboarding-empty-card" data-animate="zoom">
            <div class="onboarding-empty-head">
                <h3 data-i18n="onboarding_title">${escapeHtml(title)}</h3>
                <p data-i18n="onboarding_subtitle">${escapeHtml(subtitle)}</p>
            </div>
            <div class="onboarding-actions-grid">
                <button type="button" class="onboarding-action-tile is-blue" data-onboarding-upload>
                    <span class="onboarding-tile-icon" aria-hidden="true"><i class="fa-solid fa-cloud-arrow-up"></i></span>
                    <span class="onboarding-tile-copy">
                        <strong data-i18n="onboarding_upload_title">${escapeHtml(uploadTitle)}</strong>
                        <span data-i18n="onboarding_upload_desc">${escapeHtml(uploadDesc)}</span>
                    </span>
                    <i class="fa-solid fa-arrow-right onboarding-tile-arrow" aria-hidden="true"></i>
                </button>
                <a href="business.html" class="onboarding-action-tile is-emerald">
                    <span class="onboarding-tile-icon" aria-hidden="true"><i class="fa-solid fa-store"></i></span>
                    <span class="onboarding-tile-copy">
                        <strong data-i18n="onboarding_business_title">${escapeHtml(bizTitle)}</strong>
                        <span data-i18n="onboarding_business_desc">${escapeHtml(bizDesc)}</span>
                    </span>
                    <i class="fa-solid fa-arrow-up-right-from-square onboarding-tile-arrow" aria-hidden="true"></i>
                </a>
            </div>
            <a href="${escapeHtml(langPrefix)}/verify?demo=active" class="onboarding-demo-link">
                <span class="onboarding-demo-dot" aria-hidden="true"></span>
                <span data-i18n="onboarding_demo_link">${escapeHtml(demoText)}</span>
                <i class="fa-solid fa-arrow-right" aria-hidden="true"></i>
            </a>
        </div>`;

    grid.querySelector('[data-onboarding-upload]')?.addEventListener('click', async () => {
        const navBtn = document.querySelector('.sidebar-nav .nav-item[data-view="receipts"]')
            || document.querySelector('.bottom-nav-item[data-view="receipts"]');
        navBtn?.click();
        try {
            if (typeof window.__valuonLoadReceipts === 'function') {
                const mod = await window.__valuonLoadReceipts();
                if (typeof mod?.ensureReceiptsLoaded === 'function') {
                    await mod.ensureReceiptsLoaded();
                }
            }
        } catch (_) { /* ignore */ }
        requestAnimationFrame(() => {
            document.getElementById('upload-receipt-btn')?.click();
        });
    });
}

function buildMineItemCardHtml(item, t, lang) {
        const iconClass = (item.type && Object.prototype.hasOwnProperty.call(window.DEVICE_ICONS, item.type))
            ? window.DEVICE_ICONS[item.type]
            : window.DEVICE_ICONS.other;
        const noWarranty = isNoWarranty(item);
        const daysLeft = noWarranty ? null : calculateDaysLeft(item.warranty_end_date);
        const status = noWarranty ? null : getStatusInfo(daysLeft);
        const totalDays = getWarrantyTotalDays(item);
        const progress = noWarranty ? 0
            : totalDays > 0 ? Math.max(0, Math.min(100, (daysLeft / totalDays) * 100)) : 0;
        const statusClass = noWarranty ? 'none' : status.class;

        const stats = [];
        if (item.serial_number) {
            const shortSerial = item.serial_number.length > 10
                ? escapeHtml(item.serial_number.substring(0, 10)) + '…'
                : escapeHtml(item.serial_number);
            stats.push({
                icon: 'fa-barcode',
                labelKey: 'stat_serial',
                fallback: 'Serial #',
                value: shortSerial,
                copyValue: item.serial_number,
                titleText: item.serial_number,
            });
        }
        if (item.store_name) {
            stats.push({ icon: 'fa-store', labelKey: 'stat_store', fallback: 'Store', value: escapeHtml(item.store_name) });
        }
        if (item.location) {
            stats.push({ icon: 'fa-location-dot', labelKey: 'stat_location', fallback: 'Location', value: escapeHtml(item.location) });
        }
        if (item.price && item.price > 0) {
            stats.push({ icon: 'fa-tag', labelKey: 'stat_price', fallback: 'Price', value: escapeHtml(window.formatCurrency(item.price, item.currency || 'EUR', lang)) });
        }
        let dateStr = '';
        if (item.purchase_date) {
            dateStr = formatCardDate(item.purchase_date, lang);
            stats.push({ icon: 'fa-regular fa-calendar', labelKey: 'stat_date', fallback: 'Date', value: escapeHtml(dateStr) });
        }
        const statsHtml = stats.map(s => s.copyValue ? `
                        <button type="button" class="mine-stat mine-stat-copyable${s.accent ? ' accent' : ''}" data-stat-key="${escapeHtml(s.labelKey)}" data-copy-serial="${escapeHtml(s.copyValue)}" title="${escapeHtml(s.titleText)}">
                            <span class="mine-stat-icon"><i class="fa-solid ${s.icon}"></i></span>
                            <div class="mine-stat-text">
                                <div class="mine-stat-label" data-i18n="${s.labelKey}">${escapeHtml(t[s.labelKey] || s.fallback)}</div>
                                <div class="mine-stat-value">${s.value} <i class="fa-regular fa-copy mine-stat-copy-icon" aria-hidden="true"></i></div>
                            </div>
                        </button>` : `
                        <div class="mine-stat${s.accent ? ' accent' : ''}" data-stat-key="${escapeHtml(s.labelKey)}">
                            <span class="mine-stat-icon"><i class="fa-solid ${s.icon}"></i></span>
                            <div class="mine-stat-text">
                                <div class="mine-stat-label" data-i18n="${s.labelKey}">${escapeHtml(t[s.labelKey] || s.fallback)}</div>
                                <div class="mine-stat-value" title="${s.value}">${s.value}</div>
                            </div>
                        </div>`).join('');

        let progressSectionHtml;
        if (noWarranty) {
            progressSectionHtml = `
                        <div class="mine-progress">
                            <div class="mine-progress-top">
                                <span class="days-left-text none" data-i18n="no_warranty">${escapeHtml(t.no_warranty || 'No warranty')}</span>
                            </div>
                            <div class="no-warranty-track"><i class="fa-solid fa-shield-slash"></i></div>
                        </div>`;
        } else {
            const progressTextKey = daysLeft > 0 ? 'days_left' : (daysLeft === 0 ? 'warranty_expires_today' : 'warranty_expired_text');
            const progressLabel = escapeHtml(formatProgressLabel(t, lang, progressTextKey, daysLeft));
            const untilLabel = escapeHtml(t.progress_until || 'until');
            const endDateStr = item.warranty_end_date ? formatCardDate(item.warranty_end_date, lang) : '';
            progressSectionHtml = `
                        <div class="mine-progress">
                            <div class="mine-progress-top">
                                <span class="days-left-text ${status.class}"
                                      data-i18n="${progressTextKey}"
                                      data-i18n-count="${daysLeft > 0 ? daysLeft : ''}">${progressLabel}</span>
                                <span class="mine-progress-until">${endDateStr ? `<span data-i18n="progress_until">${untilLabel}</span> ${escapeHtml(endDateStr)}` : ''}</span>
                            </div>
                            <div class="mine-progress-track">
                                <div class="mine-progress-fill ${status.class}" data-progress="${progress}"></div>
                            </div>
                        </div>`;
        }

        return `
            <div class="mine-item-card is-${statusClass}" data-item-id="${escapeHtml(item.id)}" data-item-kind="mine">
                <div class="mine-item-header">
                    <div class="mine-item-icon"><i class="fa-solid ${iconClass}"></i></div>
                    <div class="mine-item-heading">
                        <h3 class="mine-item-title" title="${escapeHtml(item.name)}"><button type="button" class="mine-item-open" aria-controls="item-inspector-drawer" aria-haspopup="dialog">${escapeHtml(item.name)}</button></h3>
                        <div class="mine-item-brand">${escapeHtml(item.brand) || escapeHtml(t.brand_not_specified || 'Brand not specified')}${dateStr ? `<span class="wallet-card-date">, ${escapeHtml(dateStr)}</span>` : ''}</div>
                    </div>
                    <i class="fa-solid fa-chevron-right mine-card-chevron" aria-hidden="true"></i>
                </div>

                <div class="mine-item-body">
                    ${stats.length ? `<div class="mine-stats-grid">${statsHtml}</div>` : ''}

                    ${progressSectionHtml}
                </div>
            </div>
        `;
}

function wireMineGridHandlers(grid, t) {
    grid.querySelectorAll('.btn-edit-item').forEach(btn => {
        btn.addEventListener('click', () => {
            openEditModal(btn.dataset.id);
        });
    });

    grid.querySelectorAll('.mine-stat-copyable[data-copy-serial]').forEach(btn => {
        btn.addEventListener('click', async () => {
            const serial = btn.dataset.copySerial || '';
            if (!serial) return;
            try {
                await copyTextToClipboard(serial);
                morphCopyButton(btn, 1500);
                showToast(
                    window.t('receipt_msg_copied', { n: serial }),
                    'success'
                );
            } catch (_) { /* ignore clipboard errors */ }
        });
    });

    grid.querySelectorAll('.btn-delete-item').forEach(btn => {
        btn.addEventListener('click', () => {
            openDeleteModal(btn.dataset.id);
        });
    });

    grid.querySelectorAll('.mine-item-card:not(.verified) .btn-add-calendar').forEach(btn => {
        btn.addEventListener('click', async () => {
            const item = lastMineItems.find(it => String(it.id) === btn.dataset.id);
            if (!item) {
                logError('items:calendar', new Error('Item not found'));
                showToast(t.msg_calendar_error || 'Не удалось создать событие календаря', 'error');
                return;
            }
            try {
                const { downloadICS } = await import('./calendar-export.js?v=202612291744');
                downloadICS(item);
            } catch (err) {
                logError('items:calendarImport', err);
                showToast(t.msg_calendar_error || 'Не удалось создать событие календаря', 'error');
            }
        });
    });

    grid.querySelectorAll('.btn-open-linked-receipt').forEach(btn => {
        btn.addEventListener('click', () => {
            openLinkedPersonalReceipt(btn.dataset.itemId, btn);
        });
    });
}

function renderItems(items, opts = {}) {
    const grid = document.querySelector('#items-grid-mine');
    if (!grid) return;

    const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
    const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};

    const countEl = document.getElementById('items-count-mine');
    if (countEl && opts.animateCount !== false) window.animateCount(countEl, items.length);

    if (items.length === 0) {
        if (lastAllVerifiedItems.length === 0) {
            renderNewUserOnboarding(grid, t, lang);
        } else {
            const previewLabel = escapeHtml(t.ghost_preview_badge || (lang === 'ru' ? 'Пример' : 'Example'));
            grid.innerHTML = `
                <div class="empty-state empty-state-ghost" data-animate="zoom">
                    <button type="button" class="ghost-preview-card is-clickable" id="ghost-add-item-card" aria-label="${escapeHtml(t.empty_state_cta || 'Add item')}">
                        <div class="ghost-preview-top">
                            <span class="ghost-preview-brand"><i class="fa-solid fa-mobile-screen-button"></i> Apple</span>
                            <span class="ghost-preview-pill" data-i18n="ghost_preview_badge">${previewLabel}</span>
                        </div>
                        <div class="ghost-preview-main">
                            <span class="ghost-preview-title">iPhone 15 Pro 256GB</span>
                            <strong class="ghost-preview-price">£999.00</strong>
                        </div>
                        <div class="ghost-preview-bar"><span style="width: 78%;"></span></div>
                        <div class="ghost-preview-foot">
                            <span class="ghost-chip ghost-chip-ok"><i class="fa-solid fa-shield-halved"></i> 365d</span>
                            <span class="ghost-chip ghost-chip-mono">S/N: F2L9…8X4K</span>
                        </div>
                    </button>
                    <h3 data-i18n="empty_state_title">${escapeHtml(t.empty_state_title || 'Пока нет добавленных вещей')}</h3>
                    <p data-i18n="empty_state">${escapeHtml(t.empty_state || 'Добавьте первую покупку — чек, гарантию, серийный номер.')}</p>
                    <button type="button" class="btn btn-outline empty-state-cta" id="empty-add-item-btn">
                        <i class="fa-solid fa-plus"></i> <span data-i18n="empty_state_cta">${escapeHtml(t.empty_state_cta || 'Добавить вещь')}</span>
                    </button>
                </div>`;

            const triggerAdd = () => document.getElementById('add-item-btn')?.click();
            document.getElementById('empty-add-item-btn')?.addEventListener('click', triggerAdd);
            document.getElementById('ghost-add-item-card')?.addEventListener('click', triggerAdd);
        }
        if (!opts.skipAllSync) renderAllItems({ animateCount: opts.animateCount, skipLangApply: opts.skipLangApply });
        return;
    }

    const filteredItems = items.filter(it =>
        (!currentItemsSearch || matchesItemSearch(it, false)) && matchesStatusFilter(it)
    );

    if (filteredItems.length === 0) {
        renderItemsSearchEmpty(grid, t);
        if (!opts.skipAllSync) renderAllItems({ animateCount: opts.animateCount, skipLangApply: opts.skipLangApply });
        return;
    }

    const sortedItems = sortDashboardItems(filteredItems, currentItemsSort, false);
    const visibleItems = sortedItems.slice(0, visibleMineItemsLimit);

    grid.innerHTML = visibleItems.map(item => buildMineItemCardHtml(item, t, lang)).join('')
        + buildItemsLoadMoreHtml(visibleItems.length, sortedItems.length, 'mine', t, lang);

    const prevMineCount = Number(opts.prevVisibleCount) || 0;
    if (prevMineCount > 0 || opts.settledIds?.size) {
        grid.querySelectorAll('.mine-item-card').forEach((card, idx) => {
            if (idx < prevMineCount || opts.settledIds?.has(card.dataset.itemId)) {
                card.classList.add('is-settled');
                card.querySelectorAll('.mine-progress-fill[data-progress]').forEach((el) => {
                    el.style.width = `${parseFloat(el.dataset.progress)}%`;
                    el.removeAttribute('data-progress');
                });
            } else {
                card.style.animationDelay = `${Math.min(idx - prevMineCount, 8) * 35}ms`;
            }
        });
    }

    grid.querySelector('[data-load-more-items="mine"]')?.addEventListener('click', () => {
        const prevCount = visibleItems.length;
        visibleMineItemsLimit += ITEMS_PAGE_SIZE;
        renderItems(items, { animateCount: false, prevVisibleCount: prevCount, skipAllSync: true });
    });

    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            grid.querySelectorAll('.mine-progress-fill[data-progress]').forEach(el => {
                const progress = parseFloat(el.dataset.progress);
                el.style.width = `${progress}%`;
                el.removeAttribute('data-progress');
            });
        });
    });

    wireMineGridHandlers(grid, t);

    if (!opts.skipLangApply && typeof window.applyDashboardLang === 'function') {
        window.applyDashboardLang(lang);
    }
    if (!opts.skipAllSync) renderAllItems({ animateCount: opts.animateCount, skipLangApply: opts.skipLangApply });
    syncItemPassInspectorAfterRender();
}

const VERIFIED_EXPAND_UNIT_LIMIT = 20;

function extractActiveVerifiedItems(receipts) {
    const activeItems = [];
    (receipts || []).forEach(r => {
        const lc = r.lifecycle_status || 'active';
        if (lc === 'voided' || lc === 'refunded') return;
        (r.receipt_items || []).forEach(it => {
            if (it.item_kind === 'service' && (!Number(it.warranty_months) || Number(it.warranty_months) <= 0) && (!Number(it.warranty_days) || Number(it.warranty_days) <= 0)) return;
            const origQty = Math.max(1, parseInt(it.qty, 10) || 1);
            const refQty = Math.max(0, parseInt(it.refunded_qty, 10) || 0);
            const activeQty = origQty - refQty;
            if (activeQty <= 0) return;

            const origGross = parseFloat(it.gross_total) || 0;
            const origCents = Math.max(0, Math.round(origGross * 100));
            const refundedCents = refQty > 0
                ? Math.min(origCents, Math.round((origGross * refQty / origQty) * 100))
                : 0;
            const activeCents = Math.max(0, origCents - refundedCents);

            if (activeQty <= VERIFIED_EXPAND_UNIT_LIMIT) {
                const baseCents = Math.floor(activeCents / activeQty);
                const extraCents = activeCents - baseCents * activeQty;
                for (let u = 0; u < activeQty; u++) {
                    const unitGross = (baseCents + (u < extraCents ? 1 : 0)) / 100;
                    activeItems.push({
                        ...it,
                        id: activeQty === 1 ? String(it.id) : `${it.id}__unit_${u + 1}`,
                        receipt_id: r.id,
                        receipt_number: r.receipt_number,
                        shop_id: r.shop_id || null,
                        currency: r.currency || it.currency || 'EUR',
                        qty: 1,
                        gross_total: unitGross,
                        shop_name: r.shop_name,
                        purchase_date: r.purchase_date,
                        receipt_sig_version: r.sig_version ?? 1,
                        receipt_warranty_terms: r.warranty_terms ?? null,
                    });
                }
            } else {
                const activeGross = activeCents / 100;

                activeItems.push({
                    ...it,
                    receipt_id: r.id,
                    receipt_number: r.receipt_number,
                    shop_id: r.shop_id || null,
                    currency: r.currency || it.currency || 'EUR',
                    qty: activeQty,
                    gross_total: activeGross,
                    shop_name: r.shop_name,
                    purchase_date: r.purchase_date,
                    receipt_sig_version: r.sig_version ?? 1,
                    receipt_warranty_terms: r.warranty_terms ?? null,
                });
            }
        });
    });
    return activeItems;
}

function buildVerifiedItemCardHtml(item, t, lang) {
        const iconClass = (item.category && Object.prototype.hasOwnProperty.call(window.DEVICE_ICONS, item.category))
            ? window.DEVICE_ICONS[item.category]
            : (item.item_kind === 'service' ? 'fa-screwdriver-wrench' : window.DEVICE_ICONS.other);
        const dateStr = item.purchase_date ? formatCardDate(item.purchase_date, lang) : '';
        const qty = parseInt(item.qty, 10) || 1;
        const noWarranty = isNoWarranty(item);
        const daysLeft = noWarranty ? null : calculateDaysLeft(item.warranty_end_date);
        const status = noWarranty ? null : getStatusInfo(daysLeft);
        const totalDays = getWarrantyTotalDays(item);
        const progress = noWarranty ? 0
            : totalDays > 0 ? Math.max(0, Math.min(100, (daysLeft / totalDays) * 100)) : 0;
        const statusClass = noWarranty ? 'none' : status.class;

        const stats = [];
        if (qty > 1) {
            stats.push({ icon: 'fa-layer-group', labelKey: 'stat_qty', fallback: 'Qty', value: '×' + escapeHtml(String(qty)) });
        }
        stats.push({ icon: 'fa-tag', labelKey: 'stat_price', fallback: 'Price', value: escapeHtml(window.formatCurrency(parseFloat(item.gross_total) || 0, item.currency || 'EUR', lang)) });
        if (!noWarranty) {
            const wDays = Math.trunc(Number(item.warranty_days) || 0);
            const wMonths = Math.trunc(Number(item.warranty_months) || 0);
            const wDisplay = wDays > 0
                ? `${escapeHtml(String(wDays))} ${escapeHtml(t.days_short || (lang !== 'ru' ? 'd' : 'дн'))}.`
                : `${escapeHtml(String(wMonths))} ${escapeHtml(t.months_short || 'mo')}.`;
            stats.push({ icon: 'fa-shield-halved', labelKey: 'stat_warranty', fallback: 'Warranty', value: wDisplay });
        }
        if (dateStr) {
            stats.push({ icon: 'fa-regular fa-calendar', labelKey: 'stat_date', fallback: 'Date', value: escapeHtml(dateStr) });
        }
        const statsHtml = stats.map(s => `
                        <div class="mine-stat" data-stat-key="${escapeHtml(s.labelKey)}">
                            <span class="mine-stat-icon"><i class="fa-solid ${s.icon}"></i></span>
                            <div class="mine-stat-text">
                                <div class="mine-stat-label" data-i18n="${s.labelKey}">${escapeHtml(t[s.labelKey] || s.fallback)}</div>
                                <div class="mine-stat-value" title="${s.value}">${s.value}</div>
                            </div>
                        </div>`).join('');

        let progressSectionHtml;
        if (noWarranty) {
            progressSectionHtml = `
                        <div class="mine-progress">
                            <div class="mine-progress-top">
                                <span class="days-left-text none" data-i18n="no_warranty">${escapeHtml(t.no_warranty || 'No warranty')}</span>
                            </div>
                            <div class="no-warranty-track"><i class="fa-solid fa-shield-slash"></i></div>
                        </div>`;
        } else {
            const progressTextKey = daysLeft > 0 ? 'days_left' : (daysLeft === 0 ? 'warranty_expires_today' : 'warranty_expired_text');
            const progressLabel = escapeHtml(formatProgressLabel(t, lang, progressTextKey, daysLeft));
            const untilLabel = escapeHtml(t.progress_until || 'until');
            const endDateStr = item.warranty_end_date ? formatCardDate(item.warranty_end_date, lang) : '';
            progressSectionHtml = `
                        <div class="mine-progress">
                            <div class="mine-progress-top">
                                <span class="days-left-text ${status.class}"
                                      data-i18n="${progressTextKey}"
                                      data-i18n-count="${daysLeft > 0 ? daysLeft : ''}">${progressLabel}</span>
                                <span class="mine-progress-until">${endDateStr ? `<span data-i18n="progress_until">${untilLabel}</span> ${escapeHtml(endDateStr)}` : ''}</span>
                            </div>
                            <div class="mine-progress-track">
                                <div class="mine-progress-fill ${status.class}" data-progress="${progress}"></div>
                            </div>
                        </div>`;
        }

        const itemName = escapeHtml(item.item_name || (t.item_name_unknown || 'Товар'));
        const isSvc = item.item_kind === 'service';
        const svcBadgeHtml = isSvc ? `<span class="service-kind-badge">${escapeHtml(window.t('pass_label_service'))}</span>` : '';
        const itemQty = Math.max(1, parseInt(item.qty, 10) || 1);
        const qtyBadgeHtml = itemQty > 1 ? `<span class="item-qty-badge">×${itemQty}</span>` : '';

        const verifiedLabel = escapeHtml(t.verified_badge || 'Confirmed');
        const qrPassLabel = escapeHtml(window.t('pass_label_qr_pass'));
        const qrQuickButtonHtml = item.receipt_id ? `
                    <div class="mine-item-actions-wrap verified-actions-wrap">
                        <div class="mine-item-actions verified-actions">
                            <button type="button" class="btn-action btn-verified-qr-pass" data-receipt-id="${escapeHtml(item.receipt_id)}" title="${qrPassLabel}">
                                <i class="fa-solid fa-qrcode" aria-hidden="true"></i>
                                <span>${qrPassLabel}</span>
                            </button>
                        </div>
                    </div>` : '';

        return `
            <div class="mine-item-card verified is-${statusClass}${item.item_kind === 'service' ? ' is-service-card' : ''}" data-item-id="${escapeHtml(item.id)}" data-item-kind="verified">
                <div class="mine-item-header">
                    <div class="mine-item-icon">
                        <i class="fa-solid ${iconClass}"></i>
                        <span class="verified-check" title="${verifiedLabel}" aria-label="${verifiedLabel}"><i class="fa-solid fa-check"></i></span>
                    </div>
                    <div class="mine-item-heading">
                        <h3 class="mine-item-title" title="${itemName}"><button type="button" class="mine-item-open" aria-controls="item-inspector-drawer" aria-haspopup="dialog">${itemName}</button></h3>
                        <div class="mine-item-subrow">
                            <span class="mine-item-brand">${escapeHtml(item.shop_name || '—')}${dateStr ? `<span class="wallet-card-date">, ${escapeHtml(dateStr)}</span>` : ''}</span>
                            ${qtyBadgeHtml}
                            ${svcBadgeHtml}
                        </div>
                    </div>
                    <i class="fa-solid fa-chevron-right mine-card-chevron" aria-hidden="true"></i>
                </div>

                <div class="mine-item-body">
                    ${stats.length ? `<div class="mine-stats-grid">${statsHtml}</div>` : ''}

                    ${progressSectionHtml}

                    ${qrQuickButtonHtml}
                </div>
            </div>`;
}

function wireVerifiedGridHandlers(grid, t) {
    grid.querySelectorAll('.mine-item-card.verified .btn-add-calendar').forEach(btn => {
        btn.addEventListener('click', async () => {
            const item = lastVerifiedItems.find(it => String(it.id) === btn.dataset.id)
                || lastAllVerifiedItems.find(it => String(it.id) === btn.dataset.id);
            if (!item) {
                logError('items:calendar', new Error('Item not found'));
                showToast(t.msg_calendar_error || 'Не удалось создать событие календаря', 'error');
                return;
            }
            try {
                const { downloadICS } = await import('./calendar-export.js?v=202612291744');
                downloadICS(item);
            } catch (err) {
                logError('items:calendarImport', err);
                showToast(t.msg_calendar_error || 'Не удалось создать событие календаря', 'error');
            }
        });
    });

    grid.querySelectorAll('.btn-download-item-receipt').forEach(btn => {
        btn.addEventListener('click', () => {
            downloadVerifiedReceiptPDF(btn.dataset.receiptId, btn);
        });
    });

    grid.querySelectorAll('.btn-verified-qr-pass').forEach(btn => {
        btn.addEventListener('click', () => {
            openVerifiedQrPassFromBtn(btn, btn.dataset.receiptId);
        });
    });
}

function renderVerifiedItems(receipts, t, opts = {}) {
    const grid = document.querySelector('#items-grid-verified');
    if (!grid) return;

    const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
    const allItems = opts.activeItems || extractActiveVerifiedItems(receipts);
    lastAllVerifiedItems = allItems;

    const countEl = document.getElementById('items-count-verified');
    if (countEl && opts.animateCount !== false) window.animateCount(countEl, allItems.length);

    if (allItems.length === 0) {
        lastVerifiedItems = [];
        syncItemPassInspectorAfterRender();
        if (lastMineItems.length === 0) {
            renderNewUserOnboarding(grid, t, lang);
        } else {
            grid.innerHTML = `
                <div class="empty-state" data-animate="zoom">
                    <div class="empty-icon"><i class="fa-solid fa-shield-halved"></i></div>
                    <h3 data-i18n="verified_empty_title">${escapeHtml(t.verified_empty_title || 'Пока нет подтвержденных товаров')}</h3>
                    <p data-i18n="verified_empty_text">${escapeHtml(t.verified_empty_text || 'Товары из чеков от партнёров появятся здесь автоматически.')}</p>
                </div>`;
        }
        if (!opts.skipAllSync) renderAllItems({ animateCount: opts.animateCount, skipLangApply: opts.skipLangApply });
        return;
    }

    const filteredVerified = allItems.filter(it =>
        (!currentItemsSearch || matchesItemSearch(it, true)) && matchesStatusFilter(it)
    );

    if (filteredVerified.length === 0) {
        lastVerifiedItems = [];
        syncItemPassInspectorAfterRender();
        renderItemsSearchEmpty(grid, t);
        if (!opts.skipAllSync) renderAllItems({ animateCount: opts.animateCount, skipLangApply: opts.skipLangApply });
        return;
    }

    const sortedItems = sortDashboardItems(filteredVerified, currentItemsSort, true);
    lastVerifiedItems = sortedItems;
    const visibleItems = sortedItems.slice(0, visibleVerifiedItemsLimit);

    grid.innerHTML = visibleItems.map(item => buildVerifiedItemCardHtml(item, t, lang)).join('');

    const prevVerCount = Number(opts.prevVisibleCount) || 0;
    if (prevVerCount > 0 || opts.settledIds?.size) {
        grid.querySelectorAll('.mine-item-card').forEach((card, idx) => {
            if (idx < prevVerCount || opts.settledIds?.has(card.dataset.itemId)) {
                card.classList.add('is-settled');
                card.querySelectorAll('.mine-progress-fill[data-progress]').forEach((el) => {
                    el.style.width = `${parseFloat(el.dataset.progress)}%`;
                    el.removeAttribute('data-progress');
                });
            } else {
                card.style.animationDelay = `${Math.min(idx - prevVerCount, 8) * 35}ms`;
            }
        });
    }

    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            grid.querySelectorAll('.mine-progress-fill[data-progress]').forEach(el => {
                const progress = parseFloat(el.dataset.progress);
                el.style.width = `${progress}%`;
                el.removeAttribute('data-progress');
            });
        });
    });

    wireVerifiedGridHandlers(grid, t);

    if (sortedItems.length > visibleItems.length) {
        grid.insertAdjacentHTML('beforeend', buildItemsLoadMoreHtml(visibleItems.length, sortedItems.length, 'verified', t, lang));
        grid.querySelector('[data-load-more-items="verified"]')?.addEventListener('click', () => {
            const prevCount = visibleItems.length;
            visibleVerifiedItemsLimit += ITEMS_PAGE_SIZE;
            renderVerifiedItems(receipts, t, { animateCount: false, prevVisibleCount: prevCount, skipAllSync: true });
        });
    }

    if (!opts.skipLangApply && typeof window.applyDashboardLang === 'function') {
        window.applyDashboardLang(lang);
    }
    if (!opts.skipAllSync) renderAllItems({ animateCount: opts.animateCount, skipLangApply: opts.skipLangApply });
    syncItemPassInspectorAfterRender();
}

function renderAllItems(opts = {}) {
    const grid = document.querySelector('#items-grid-all');
    if (!grid) return;

    const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
    const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};

    const mineSrc = Array.isArray(lastMineItems) ? lastMineItems : [];
    const verifiedSrc = Array.isArray(lastAllVerifiedItems) ? lastAllVerifiedItems : [];
    const totalCount = mineSrc.length + verifiedSrc.length;

    const countEl = document.getElementById('items-count-all');
    if (countEl) {
        if (opts.animateCount !== false) window.animateCount(countEl, totalCount);
        else countEl.textContent = String(totalCount);
    }

    if (totalCount === 0) {
        if (mineRenderKey === null && verifiedRenderKey === null) return;
        renderNewUserOnboarding(grid, t, lang);
        return;
    }

    const combined = [
        ...verifiedSrc
            .filter(it => (!currentItemsSearch || matchesItemSearch(it, true)) && matchesStatusFilter(it))
            .map(it => ({ ...it, _isVerified: true })),
        ...mineSrc
            .filter(it => (!currentItemsSearch || matchesItemSearch(it, false)) && matchesStatusFilter(it))
            .map(it => ({ ...it, _isVerified: false })),
    ];

    if (combined.length === 0) {
        renderItemsSearchEmpty(grid, t);
        return;
    }

    const sortedItems = sortDashboardItems(combined, currentItemsSort, 'mixed');
    const visibleItems = sortedItems.slice(0, visibleAllItemsLimit);

    grid.innerHTML = visibleItems.map(item =>
        item._isVerified ? buildVerifiedItemCardHtml(item, t, lang) : buildMineItemCardHtml(item, t, lang)
    ).join('');

    const prevCount = Number(opts.prevVisibleCount) || 0;
    if (prevCount > 0 || opts.settledIds?.size) {
        grid.querySelectorAll('.mine-item-card').forEach((card, idx) => {
            if (idx < prevCount || opts.settledIds?.has(card.dataset.itemId)) {
                card.classList.add('is-settled');
                card.querySelectorAll('.mine-progress-fill[data-progress]').forEach((el) => {
                    el.style.width = `${parseFloat(el.dataset.progress)}%`;
                    el.removeAttribute('data-progress');
                });
            } else {
                card.style.animationDelay = `${Math.min(idx - prevCount, 8) * 35}ms`;
            }
        });
    }

    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            grid.querySelectorAll('.mine-progress-fill[data-progress]').forEach(el => {
                const progress = parseFloat(el.dataset.progress);
                el.style.width = `${progress}%`;
                el.removeAttribute('data-progress');
            });
        });
    });

    wireMineGridHandlers(grid, t);
    wireVerifiedGridHandlers(grid, t);

    if (sortedItems.length > visibleItems.length) {
        grid.insertAdjacentHTML('beforeend', buildItemsLoadMoreHtml(visibleItems.length, sortedItems.length, 'all', t, lang));
        grid.querySelector('[data-load-more-items="all"]')?.addEventListener('click', () => {
            const prev = visibleItems.length;
            visibleAllItemsLimit += ITEMS_PAGE_SIZE;
            renderAllItems({ animateCount: false, prevVisibleCount: prev });
        });
    }

    if (!opts.skipLangApply && typeof window.applyDashboardLang === 'function') {
        window.applyDashboardLang(lang);
    }
    syncPassInspectorCardHighlight();
}

async function openVerifiedQrPassFromBtn(btn, receiptId) {
    if (!receiptId) return;
    const cachedReceipt = (lastVerifiedReceipts || []).find((r) => String(r.id) === String(receiptId));
    const hasQrData = Boolean(cachedReceipt && (cachedReceipt.short_code || cachedReceipt.fiscal_hash));

    if (hasQrData && typeof window.openBuyerReceiptQrModal === 'function') {
        window.openBuyerReceiptQrModal(cachedReceipt);
        return;
    }
    if (!hasQrData && typeof window.openBuyerReceiptQrById === 'function') {
        window.openBuyerReceiptQrById(receiptId);
        return;
    }
    if (typeof window.__valuonLoadReceipts !== 'function') return;

    const iconSlot = btn ? (btn.querySelector('.sig-act-circle') || btn) : null;
    const origHtml = iconSlot ? iconSlot.innerHTML : '';
    if (btn && iconSlot) {
        btn.disabled = true;
        iconSlot.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>';
    }
    try {
        const mod = await window.__valuonLoadReceipts();
        if (hasQrData && typeof mod.openBuyerReceiptQrModal === 'function') {
            await mod.openBuyerReceiptQrModal(cachedReceipt);
        } else if (typeof mod.openBuyerReceiptQrById === 'function') {
            await mod.openBuyerReceiptQrById(receiptId);
        }
    } catch (err) {
        logError('pass:openQr', err);
    } finally {
        if (btn && iconSlot) {
            iconSlot.innerHTML = origHtml;
            btn.disabled = false;
        }
    }
}


function getFilteredActiveItemsList(kind) {
    const src = kind === 'verified' ? lastVerifiedItems : lastMineItems;
    return Array.isArray(src) ? src : [];
}

function getPassSheetEls() {
    return {
        backdrop: document.getElementById('item-inspector-backdrop'),
        drawer: document.getElementById('item-inspector-drawer'),
        icon: document.getElementById('pass-sheet-icon'),
        title: document.getElementById('pass-sheet-title'),
        sub: document.getElementById('pass-sheet-sub'),
        prevBtn: document.getElementById('pass-sheet-prev-btn'),
        nextBtn: document.getElementById('pass-sheet-next-btn'),
        closeBtn: document.getElementById('pass-sheet-close-btn'),
        body: document.getElementById('pass-sheet-body'),
        foot: document.getElementById('pass-sheet-foot'),
    };
}

function syncPassInspectorCardHighlight() {
    document.querySelectorAll('.mine-item-card.is-inspector-selected').forEach((c) => c.classList.remove('is-inspector-selected'));
    if (!activePassInspector) return;
    const escapedId = CSS.escape(String(activePassInspector.id));
    const gridId = activePassInspector.kind === 'verified' ? 'items-grid-verified' : 'items-grid-mine';
    const card = document.querySelector(`#${gridId} .mine-item-card[data-item-id="${escapedId}"]`);
    if (card) card.classList.add('is-inspector-selected');
    const allCard = document.querySelector(`#items-grid-all .mine-item-card[data-item-id="${escapedId}"][data-item-kind="${activePassInspector.kind}"]`);
    if (allCard) allCard.classList.add('is-inspector-selected');
}


function itemInspectorKey(kind, item) {
    const related = kind === 'mine' ? linkedReceiptsByItemId.get(String(item.id))?.id
        : shopPublicInfoCache.get(String(item.shop_id));
    return JSON.stringify([item, related, window.getValuonLang?.(), userDefaultCurrency]);
}

function updateItemPassInspectorPosition(kind, item) {
    const els = getPassSheetEls();
    const list = getFilteredActiveItemsList(kind);
    const idx = list.findIndex(x => String(x.id) === String(item.id));
    if (els.prevBtn) els.prevBtn.disabled = idx <= 0;
    if (els.nextBtn) els.nextBtn.disabled = idx === -1 || idx >= list.length - 1;
    syncPassInspectorCardHighlight();
}

function openItemPassInspector(kind, item) {
    const els = getPassSheetEls();
    if (!els.drawer || !item) return;
    const isSwitching = !activePassInspector || activePassInspector.kind !== kind || String(activePassInspector.id) !== String(item.id);
    if (isSwitching) ++itemReceiptOpenSeq;
    cancelInspectorDrum(els.body);
    activePassInspector = { kind, id: String(item.id), key: itemInspectorKey(kind, item) };
    itemInspector.current.render(kind, item);
    if (isSwitching && els.body) els.body.scrollTop = 0;
    els.drawer.classList.add('is-open');
    els.drawer.setAttribute('aria-hidden', 'false');
    els.backdrop?.classList.add('is-open');
    els.backdrop?.setAttribute('aria-hidden', 'false');
    document.documentElement.classList.add('modal-open');
}

function closeItemPassInspector() {
    if (!activePassInspector) return;
    ++itemReceiptOpenSeq;
    const els = getPassSheetEls();
    cancelInspectorDrum(els.body);
    activePassInspector = null;
    const triggerToRestore = passKeyboardTrigger;
    passKeyboardTrigger = null;
    els.drawer?.classList.remove('is-open');
    els.drawer?.setAttribute('aria-hidden', 'true');
    els.backdrop?.classList.remove('is-open');
    els.backdrop?.setAttribute('aria-hidden', 'true');
    const hasOtherModal = Boolean(
        document.querySelector('.modal-overlay.active:not(.closing), .modal-overlay.open, .pass-sheet-drawer.is-open')
    );
    if (!hasOtherModal) document.documentElement.classList.remove('modal-open');
    syncPassInspectorCardHighlight();
    if (triggerToRestore?.isConnected) {
        triggerToRestore.focus({ preventScroll: true });
    }
}

function stepItemPassInspector(delta) {
    if (!activePassInspector) return;
    const active = activePassInspector;
    const list = getFilteredActiveItemsList(active.kind);
    const idx = list.findIndex((x) => String(x.id) === active.id);
    if (idx === -1) return;
    const nextIdx = idx + delta;
    const next = list[nextIdx];
    if (!next) return;
    if (active.kind === 'verified' && nextIdx >= visibleVerifiedItemsLimit) {
        visibleVerifiedItemsLimit = nextIdx + 1;
        const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
        const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
        renderVerifiedItems(lastVerifiedReceipts, t, { animateCount: false });
    } else if (active.kind === 'mine' && nextIdx >= visibleMineItemsLimit) {
        visibleMineItemsLimit = nextIdx + 1;
        renderItems(lastMineItems, { animateCount: false });
    }
    const els = getPassSheetEls();
    animateInspectorDrum(els.body, delta, () => {
        if (activePassInspector !== active) return;
        openItemPassInspector(active.kind, next);
        const gridSelector = active.kind === 'verified' ? '#items-grid-verified' : '#items-grid-mine';
        const nextCard = findItemCard(next.id, gridSelector);
        if (nextCard) {
            try { nextCard.scrollIntoView({ block: 'nearest' }); } catch (_) { /* ignore */ }
            if (passKeyboardTrigger) {
                passKeyboardTrigger = nextCard.querySelector('.mine-item-open') || nextCard;
            }
        }
    });
}

function syncItemPassInspectorAfterRender() {
    if (!activePassInspector) return;
    const list = getFilteredActiveItemsList(activePassInspector.kind);
    const fresh = list.find((x) => String(x.id) === String(activePassInspector.id));
    if (fresh) {
        const key = itemInspectorKey(activePassInspector.kind, fresh);
        if (key === activePassInspector.key) {
            updateItemPassInspectorPosition(activePassInspector.kind, fresh);
            return;
        }
        activePassInspector.key = key;
        const { body } = getPassSheetEls();
        const scroll = body?.scrollTop || 0;
        itemInspector.current.render(activePassInspector.kind, fresh);
        if (body) body.scrollTop = scroll;
    } else {
        closeItemPassInspector();
    }
}

function setupItemPassInspector() {
    const els = getPassSheetEls();
    if (!els.drawer) return;

    const bindGridClick = (gridId, fixedKind) => {
        const grid = document.getElementById(gridId);
        if (!grid) return;
        grid.addEventListener('click', (e) => {
            if (e.target.closest('button:not(.mine-item-open), a, input, .mine-stat-copyable')) return;
            const card = e.target.closest('.mine-item-card[data-item-id]');
            if (!card) return;
            const kind = fixedKind === 'all'
                ? (card.classList.contains('verified') ? 'verified' : 'mine')
                : fixedKind;
            const itemId = card.dataset.itemId;
            if (activePassInspector && activePassInspector.kind === kind && String(activePassInspector.id) === String(itemId)) {
                closeItemPassInspector();
                return;
            }
            const trigger = e.detail === 0 ? e.target.closest('.mine-item-open') : null;
            itemInspector.run(() => {
                if (!document.getElementById('view-items')?.classList.contains('active') || grid.classList.contains('hidden')) return;
                const item = getFilteredActiveItemsList(kind).find(x => String(x.id) === String(itemId));
                if (!item) return;
                haptic?.(8);
                passKeyboardTrigger = trigger;
                openItemPassInspector(kind, item);
                if (passKeyboardTrigger) els.closeBtn?.focus({ preventScroll: true });
            });
        });
    };

    bindGridClick('items-grid-all', 'all');
    bindGridClick('items-grid-mine', 'mine');
    bindGridClick('items-grid-verified', 'verified');

    els.closeBtn?.addEventListener('click', closeItemPassInspector);
    els.backdrop?.addEventListener('click', closeItemPassInspector);
    attachSheetSwipeToDismiss(els.drawer, els.backdrop, closeItemPassInspector, { bodyEl: els.body });
    els.prevBtn?.addEventListener('click', () => stepItemPassInspector(-1));
    els.nextBtn?.addEventListener('click', () => stepItemPassInspector(1));

    document.addEventListener('keydown', (e) => {
        if (!activePassInspector) return;
        if (document.querySelector('.modal-overlay.active, .modal-overlay.open')) return;
        if (e.key === 'Escape') {
            e.preventDefault();
            closeItemPassInspector();
            return;
        }
        if (e.key === 'Tab' && els.drawer) {
            const focusables = [...els.drawer.querySelectorAll(
                'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
            )].filter((el) => el.offsetParent !== null && !el.closest('.is-hidden, [hidden], [aria-hidden="true"]'));
            if (focusables.length > 0) {
                const first = focusables[0];
                const last = focusables[focusables.length - 1];
                const activeEl = document.activeElement;
                if (!els.drawer.contains(activeEl)) {
                    e.preventDefault();
                    (e.shiftKey ? last : first).focus();
                    return;
                }
                if (e.shiftKey && activeEl === first) {
                    e.preventDefault();
                    last.focus();
                    return;
                }
                if (!e.shiftKey && activeEl === last) {
                    e.preventDefault();
                    first.focus();
                    return;
                }
            }
            return;
        }
        const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
        if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
        if (e.key === 'ArrowUp') { e.preventDefault(); stepItemPassInspector(-1); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); stepItemPassInspector(1); }
    });

    window.addEventListener('lang-changed', () => {
        if (activePassInspector) syncItemPassInspectorAfterRender();
    });

    document.querySelectorAll('.sidebar-nav .nav-item[data-view], .bottom-nav-item[data-view]').forEach((nav) => {
        nav.addEventListener('click', () => {
            if (activePassInspector) closeItemPassInspector();
        });
    });
}

let loadVerifiedItemsSeq = 0;
let loadVerifiedItemsRequest;

async function loadVerifiedItems(userEmail, client, { silent = false, warm = false } = {}) {
    const grid = document.querySelector('#items-grid-verified');
    const userId = currentUserId;
    if (!grid || !userId) return;

    const seq = ++loadVerifiedItemsSeq;
    loadVerifiedItemsRequest?.abort();
    loadVerifiedItemsRequest = new AbortController();
    const { signal } = loadVerifiedItemsRequest;

    if (!silent && verifiedRenderKey === null) {
        grid.innerHTML = '<div class="rotating-loader"></div>';
        const loaderEl = grid.querySelector('.rotating-loader');
        if (loaderEl && typeof RotatingTextLoader !== 'undefined') {
            const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
            const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
            new RotatingTextLoader(loaderEl, [
                t.loading_items || 'Загружаем покупки…',
                t.loading_items_check || 'Проверяем данные…',
                t.loading_items_update || 'Обновляем статусы…'
            ], { interval: 800 });
        }
    }

    const cached = warm ? loadOfflineSnapshot(userId, 'items_verified') : null;
    let responseReady = false;
    if (cached && navigator.onLine !== false) {
        cached.then(snapshot => {
            if (!responseReady && seq === loadVerifiedItemsSeq) applyVerifiedSnapshot(grid, snapshot, false);
        }).catch(error => logError('items:verifiedSnapshot', error));
    }
    let res;
    try {
        if (navigator.onLine === false) throw new Error('Offline');
        const userPhone = await fetchCurrentUserPhone(client, userId);
        if (seq !== loadVerifiedItemsSeq) return;
        const buyerOrFilter = buildBuyerReceiptOrFilter({ userId, email: userEmail, phone: userPhone });

        res = buyerOrFilter
            ? await readPages(options => client
                .from('business_receipts')
                .select('id, shop_id, receipt_number, sig_version, warranty_terms, short_code, fiscal_hash, gross_total, currency, lifecycle_status, purchase_date, shop_name, receipt_items(id, item_name, item_kind, serial_number, qty, refunded_qty, gross_total, currency, warranty_months, warranty_days, warranty_end_date, category)', options)
                .or(buyerOrFilter)
                .order('purchase_date', { ascending: false }).abortSignal(signal))
            : { data: [], error: null };

        if (res.error && res.error.code === '42703' && userEmail) {
            res = await readPages(options => client
                .from('business_receipts')
                .select('id, shop_id, receipt_number, sig_version, warranty_terms, short_code, fiscal_hash, gross_total, currency, lifecycle_status, purchase_date, shop_name, receipt_items(id, item_name, item_kind, serial_number, qty, refunded_qty, gross_total, currency, warranty_months, warranty_days, warranty_end_date, category)', options)
                .eq('customer_email', userEmail)
                .order('purchase_date', { ascending: false }).abortSignal(signal));
        }

        if (res.error && res.error.code === '42703' && userEmail) {
            res = await readPages(options => client
                .from('business_receipts')
                .select('id, purchase_date, shop_name, receipt_items(id, item_name, qty, gross_total, currency, warranty_months, warranty_end_date, category)', options)
                .eq('customer_email', userEmail)
                .order('purchase_date', { ascending: false }).abortSignal(signal));
        }
    } catch (netErr) {
        res = { data: null, error: netErr };
    }

    if (seq !== loadVerifiedItemsSeq) return;

    responseReady = true;
    const { data, error } = res;
    if (error) {
        const snap = await (cached || loadOfflineSnapshot(userId, 'items_verified'));
        if (seq !== loadVerifiedItemsSeq) return;
        if (applyVerifiedSnapshot(grid, snap, true)) return;
        logError('items:loadVerified', error);
        showSnapshotStatus(grid, null);
        verifiedRenderKey = null;
        grid.innerHTML = `<p class="empty-state error">${window.t('ui_data_load_error')}</p>`;
        return;
    }
    setItemsSnapshotStatus(grid, null);
    saveOfflineSnapshot(userId, 'items_verified', { receipts: data || [] });
    applyVerifiedItems(grid, data || []);
    prefetchShopPublicInfo(client, lastVerifiedReceipts);
}

function applyVerifiedSnapshot(grid, snapshot, offline) {
    if (!Array.isArray(snapshot?.payload?.receipts)) return false;
    setItemsSnapshotStatus(grid, offline ? snapshot : null);
    applyVerifiedItems(grid, snapshot.payload.receipts);
    return true;
}

function applyVerifiedItems(grid, receipts) {
    const key = JSON.stringify([receipts, receipts.length === 0 && lastMineItems.length > 0]);
    if (key === verifiedRenderKey) return;
    verifiedRenderKey = key;
    lastVerifiedReceipts = receipts;
    const lang = window.getValuonLang?.() || 'en';
    const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
    const activeItems = extractActiveVerifiedItems(receipts);
    refreshItemGrid(grid, opts => renderVerifiedItems(receipts, t, { ...opts, activeItems }));
    let verifiedTotal = 0, verifiedActive = 0, verifiedExpiring = 0, verifiedExpired = 0;
    activeItems.forEach(it => {
        const qtyWeight = Math.max(1, parseInt(it.qty, 10) || 1);
        verifiedTotal += qtyWeight;
        if (isNoWarranty({ warranty_months: it.warranty_months, warranty_days: it.warranty_days, purchase_date: it.purchase_date, warranty_end_date: it.warranty_end_date })) return;
        const days = calculateDaysLeft(it.warranty_end_date);
        if (days > 30) verifiedActive += qtyWeight;
        else if (days >= 0 && days <= 30) verifiedExpiring += qtyWeight;
        else verifiedExpired += qtyWeight;
    });

    verifiedStats = { total: verifiedTotal, active: verifiedActive, expiring: verifiedExpiring, expired: verifiedExpired };
    updateStats(lastMineItems);
    maybeSelectMineDefault();
}

let _tabTransitionTimer = null;

function switchGridTab(oldGrid, newGrid) {
    if (!newGrid || oldGrid === newGrid) return;
    if (_tabTransitionTimer) {
        clearTimeout(_tabTransitionTimer);
        _tabTransitionTimer = null;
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

    _tabTransitionTimer = setTimeout(() => {
        newGrid.classList.remove('fade-in');
        _tabTransitionTimer = null;
    }, 310);
}

let _itemsTabsIndicator = null;

function activateItemsTab(target, { instant = false } = {}) {
    const tab = document.querySelector(`#items-tabs .items-tab[data-items-tab="${target}"]`);
    if (!tab || tab.classList.contains('active')) return;

    const tabs = document.querySelectorAll('#items-tabs .items-tab');
    tabs.forEach(b => {
        b.classList.remove('active');
        b.setAttribute('aria-selected', 'false');
    });
    tab.classList.add('active');
    tab.setAttribute('aria-selected', 'true');
    if (_itemsTabsIndicator) _itemsTabsIndicator.update(instant);

    try { localStorage.setItem('valuon-items-tab', target); } catch (_) { }
    if (target === 'all' && dirtySearchTabs.all) {
        renderAllItems({ animateCount: false });
        dirtySearchTabs.all = false;
    } else if (target === 'mine' && dirtySearchTabs.mine) {
        renderItems(lastMineItems, { animateCount: false, skipAllSync: true });
        dirtySearchTabs.mine = false;
    } else if (target === 'verified' && dirtySearchTabs.verified) {
        const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
        const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
        renderVerifiedItems(lastVerifiedReceipts, t, { animateCount: false, skipAllSync: true });
        dirtySearchTabs.verified = false;
    }
    const grids = {
        all: document.querySelector('#items-grid-all'),
        mine: document.querySelector('#items-grid-mine'),
        verified: document.querySelector('#items-grid-verified'),
    };
    const newGrid = grids[target] || grids.all;
    const oldGrid = Object.values(grids).find(g => g && g !== newGrid && !g.classList.contains('hidden')) || null;
    if (instant) {
        Object.values(grids).forEach(g => {
            if (!g) return;
            g.classList.toggle('hidden', g !== newGrid);
        });
    } else {
        Object.values(grids).forEach(g => {
            if (g && g !== oldGrid && g !== newGrid) g.classList.add('hidden');
        });
        switchGridTab(oldGrid, newGrid);
    }
}

function setupItemsTabs(userId, userEmail, client) {
    const tabsWrap = document.getElementById('items-tabs');
    const tabs = document.querySelectorAll('#items-tabs .items-tab');
    const indicatorEl = document.getElementById('items-tab-indicator');
    _itemsTabsIndicator = createSegmentedIndicator(tabsWrap, indicatorEl, {
        itemSelector: '.items-tab',
    });

    tabs.forEach(tab => {
        tab.addEventListener('click', () => {
            activateItemsTab(tab.dataset.itemsTab);
        });
    });

    window.addEventListener('lang-changed', () => _itemsTabsIndicator?.update(true));
    window.addEventListener('dashboard-view-changed', (e) => {
        if (e.detail?.viewId === 'view-items') {
            requestAnimationFrame(() => _itemsTabsIndicator?.update(true));
        } else {
            itemForms.cancelPending();
            itemInspector.cancelPending();
        }
    });
}

function updateStats(items) {
    const totalEl = document.getElementById('stat-total');
    const activeEl = document.getElementById('stat-active');
    const expiringEl = document.getElementById('stat-expiring');
    const expiredEl = document.getElementById('stat-expired');

    if (!totalEl || !activeEl || !expiringEl) return;

    let activeCount = 0;
    let expiringCount = 0;
    let expiredCount = 0;

    items.forEach(item => {
        if (isNoWarranty(item)) return;
        const days = calculateDaysLeft(item.warranty_end_date);
        if (days > 30) activeCount++;
        else if (days >= 0 && days <= 30) expiringCount++;
        else if (days < 0) expiredCount++;
    });

    window.animateCount(totalEl, items.length + verifiedStats.total);
    window.animateCount(activeEl, activeCount + verifiedStats.active);
    window.animateCount(expiringEl, expiringCount + verifiedStats.expiring);
    if (expiredEl) window.animateCount(expiredEl, expiredCount + verifiedStats.expired);
    updateExportAllCalendarBar();
}

function getActiveWarrantyItems() {
    const result = [];
    const verified = extractActiveVerifiedItems(lastVerifiedReceipts || []);
    // Deduplicate multi-qty expanded units back to one calendar event per receipt_item
    const groupedVerified = new Map();
    for (const it of verified) {
        if (isNoWarranty({ warranty_months: it.warranty_months, warranty_days: it.warranty_days, purchase_date: it.purchase_date, warranty_end_date: it.warranty_end_date })) continue;
        const days = calculateDaysLeft(it.warranty_end_date);
        if (!Number.isFinite(days) || days < 0) continue;
        const baseId = String(it.id || '').replace(/__unit_\d+$/, '');
        if (!groupedVerified.has(baseId)) {
            groupedVerified.set(baseId, { item: { ...it, id: baseId }, count: 1 });
        } else {
            groupedVerified.get(baseId).count += 1;
        }
    }
    for (const { item, count } of groupedVerified.values()) {
        if (count > 1) {
            const baseName = item.item_name || item.name || '';
            item.item_name = `${baseName} (×${count})`;
        }
        result.push(item);
    }
    for (const it of (lastMineItems || [])) {
        if (isNoWarranty(it)) continue;
        const days = calculateDaysLeft(it.warranty_end_date);
        if (Number.isFinite(days) && days >= 0) result.push(it);
    }
    return result;
}

function formatCalendarAllSub(n) {
    const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
    const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
    if (lang !== 'ru') {
        const tpl = n === 1
            ? (t.calendar_all_sub_one || '{n} active warranty, reminder 7 days before expiry (.ics)')
            : (t.calendar_all_sub_many || '{n} active warranties, reminders 7 days before expiry (.ics)');
        return tpl.replace('{n}', String(n));
    }
    const mod10 = n % 10;
    const mod100 = n % 100;
    let tpl;
    if (mod10 === 1 && mod100 !== 11) tpl = t.calendar_all_sub_one || '{n} активная гарантия, напоминание за 7 дней (.ics)';
    else if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) tpl = t.calendar_all_sub_few || '{n} активные гарантии, напоминания за 7 дней (.ics)';
    else tpl = t.calendar_all_sub_many || '{n} активных гарантий, напоминания за 7 дней (.ics)';
    return tpl.replace('{n}', String(n));
}

function updateExportAllCalendarBar() {
    const wrap = document.getElementById('export-all-calendar-wrap');
    const sub = document.getElementById('export-all-calendar-sub');
    const settingsBtn = document.getElementById('settings-export-calendar-btn');
    const settingsDesc = document.getElementById('settings-calendar-export-desc');
    const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
    const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};

    const active = getActiveWarrantyItems();
    const count = active.length;

    if (settingsBtn) {
        settingsBtn.disabled = count === 0;
    }
    if (settingsDesc) {
        settingsDesc.textContent = count > 0
            ? formatCalendarAllSub(count)
            : (t.calendar_settings_empty || (lang === 'ru'
                ? 'Нет активных гарантий для экспорта'
                : 'No active warranties to export yet'));
    }

    if (!wrap) return;
    if (calendarPromoDismissed !== false || count <= CALENDAR_PROMO_THRESHOLD) {
        wrap.classList.add('hidden');
        return;
    }
    if (sub) sub.textContent = formatCalendarAllSub(count);
    wrap.classList.remove('hidden', 'is-dismissing');
}

async function persistCalendarPromoDismissed({ showHintToast = false } = {}) {
    calendarPromoDismissed = true;
    const wrap = document.getElementById('export-all-calendar-wrap');
    if (wrap && !wrap.classList.contains('hidden')) {
        wrap.classList.add('is-dismissing');
        setTimeout(() => {
            wrap.classList.add('hidden');
            wrap.classList.remove('is-dismissing');
        }, 220);
    }
    if (showHintToast) {
        const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
        const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
        showToast(
            t.calendar_promo_dismissed_toast || (lang === 'ru'
                ? 'Скрыто. Массовый экспорт всех гарантий в календарь (.ics) всегда доступен в Настройках.'
                : 'Hidden. You can always export all warranties to your calendar (.ics) in Settings.'),
            'info'
        );
    }
    if (currentClient && currentUserId) {
        try {
            await currentClient
                .from('profiles')
                .update({ calendar_promo_dismissed: true })
                .eq('id', currentUserId);
        } catch (err) {
            logError('items:dismissCalendarPromo', err);
        }
    }
}

(function bindExportAllCalendarBtn() {
    const btn = document.getElementById('export-all-calendar-btn');
    const dismissBtn = document.getElementById('dismiss-calendar-promo-btn');
    const iconWrap = document.getElementById('export-all-calendar-icon');
    const settingsBtn = document.getElementById('settings-export-calendar-btn');
    let resetTimer = null;
    let settingsResetTimer = null;

    async function runExportAllCalendar({ fromPromo = false, fromSettings = false } = {}) {
        const active = getActiveWarrantyItems();
        if (active.length === 0) return 0;
        let exported = 0;
        try {
            const { downloadAllICS } = await import('./calendar-export.js?v=202612291744');
            exported = downloadAllICS(active);
        } catch (err) {
            logError('items:calendarAllImport', err);
            const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
            const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
            showToast(t.msg_calendar_error || 'Не удалось создать событие календаря', 'error');
            return 0;
        }
        if (exported > 0) {
            if (fromPromo && iconWrap && btn) {
                if (resetTimer) clearTimeout(resetTimer);
                btn.classList.add('is-exported');
                iconWrap.innerHTML = '<i class="fa-solid fa-check"></i>';
                resetTimer = setTimeout(() => {
                    btn.classList.remove('is-exported');
                    iconWrap.innerHTML = '<i class="fa-solid fa-download"></i>';
                    resetTimer = null;
                    persistCalendarPromoDismissed({ showHintToast: false });
                }, 1400);
            }
            if (fromSettings && settingsBtn) {
                if (settingsResetTimer) clearTimeout(settingsResetTimer);
                const iconEl = settingsBtn.querySelector('i');
                if (iconEl) iconEl.className = 'fa-solid fa-check';
                settingsBtn.classList.add('copied');
                settingsResetTimer = setTimeout(() => {
                    if (iconEl) iconEl.className = 'fa-regular fa-calendar-plus';
                    settingsBtn.classList.remove('copied');
                    settingsResetTimer = null;
                }, 1500);
            }
        }
        return exported;
    }
    window.__valuonExportAllCalendar = () => runExportAllCalendar();
    window.__valuonHasActiveWarranties = () => getActiveWarrantyItems().length > 0;
    btn?.addEventListener('click', () => runExportAllCalendar({ fromPromo: true }));
    dismissBtn?.addEventListener('click', () => {
        haptic(8);
        persistCalendarPromoDismissed({ showHintToast: true });
    });
    settingsBtn?.addEventListener('click', () => runExportAllCalendar({ fromSettings: true }));
    window.addEventListener('lang-changed', updateExportAllCalendarBar);
})();


const itemsInitPromise = initDashboardItems().catch(e => {
    logError('init:dashboardItems', e);
    const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
    const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
    const msg = t.load_error || (lang === 'ru' ? 'Ошибка загрузки. Обновите страницу.' : 'Load error. Please refresh.');
    const el = document.querySelector('#items-grid-all:not(.hidden), #items-grid-verified:not(.hidden), #items-grid-mine:not(.hidden)')
        || document.querySelector('#items-grid-all')
        || document.querySelector('#items-grid-verified')
        || document.querySelector('#items-grid-mine');
    if (el) {
        const p = document.createElement('p');
        p.className = 'empty-state error';
        p.textContent = msg;
        el.replaceChildren(p);
    }
});

export async function highlightItemCard(itemId) {
    if (!itemId) return false;
    try {
        await itemsInitPromise;
    } catch (_) { /* ignore init errors */ }
    return focusAndHighlightItemCard(itemId);
}

if (typeof window !== 'undefined') {
    window.__valuonHighlightItem = highlightItemCard;
    window.addEventListener('valuon:dashboard-session-reset', () => {
        ++loadItemsSeq;
        ++loadVerifiedItemsSeq;
        loadItemsRequest?.abort();
        loadVerifiedItemsRequest?.abort();
        itemForms.cancelPending();
        itemInspector.cancelPending();
        itemDocuments.cancelPending();
        currentClient = currentUserId = currentUserEmail = currentUserObj = null;
        mineSnapshotInvalidated = true;
        mineRenderKey = verifiedRenderKey = null;
        lastMineItems = lastVerifiedReceipts = lastVerifiedItems = lastAllVerifiedItems = [];
        linkedReceiptsByItemId.clear();
        verifiedReceiptPdfCache.clear();
        closeItemPassInspector();
        for (const id of ['items-grid-all', 'items-grid-mine', 'items-grid-verified']) {
            const grid = document.getElementById(id);
            if (grid) {
                showSnapshotStatus(grid, null);
                grid.replaceChildren();
            }
        }
        for (const id of ['pass-sheet-title', 'pass-sheet-sub', 'pass-sheet-body', 'pass-sheet-foot',
            'items-count-all', 'items-count-mine', 'items-count-verified', 'stat-total', 'stat-active', 'stat-expiring', 'stat-expired']) {
            document.getElementById(id)?.replaceChildren();
        }
        for (const id of ['add-modal', 'edit-modal', 'delete-item-modal']) {
            const el = document.getElementById(id);
            el?.classList.remove('active', 'closing');
            el?.setAttribute('aria-hidden', 'true');
        }
        if (!document.querySelector('.modal-overlay.active, .modal-overlay.open, .pass-sheet-drawer.is-open')) {
            document.documentElement.classList.remove('modal-open');
        }
    });
    window.addEventListener('online', () => {
        if (currentClient && currentUserId) {
            for (const [id, link] of linkedReceiptsByItemId) {
                linkedReceiptsByItemId.set(id, { id: link.id, detailsPending: true });
            }
            loadItems(currentUserId, currentClient, { silent: true }).catch(() => {});
            loadVerifiedItems(currentUserEmail, currentClient, { silent: true }).catch(() => {});
        }
    });
}
