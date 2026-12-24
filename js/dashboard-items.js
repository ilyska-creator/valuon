import { readPages } from './read-pages.js?v=202612240301';
import { requireAuth, setupLogout, getCurrentProfile } from './dashboard-auth.js?v=202612240301';
import { escapeHtml, logError, copyTextToClipboard, setButtonSuccess, clearButtonSuccess } from './security.js?v=202612240301';
import { refreshNotifBadge } from './dashboard-notifications.js?v=202612240301';
import { attachModalA11y } from './modal-a11y.js?v=202612240301';
import { calculateDaysLeft, isNoWarranty, parseLocalDate, getWarrantyTotalDays } from './warranty-utils.js?v=202612240301';
import { buildBuyerReceiptOrFilter, fetchCurrentUserPhone } from './phone-utils.js?v=202612240301';
import { createSegmentedIndicator } from './segmented-indicator.js?v=202612240301';
import { collapseAndRemove, haptic, morphCopyButton, pulseHighlight, attachSheetSwipeToDismiss, animateInspectorDrum } from './ui-effects.js?v=202612240301';
import { saveOfflineSnapshot, loadOfflineSnapshot, showSnapshotStatus } from './offline-cache.js?v=202612240301';

let currentClient = null;
let currentUserId = null;
let currentUserObj = null;
let currentUserEmail = null;
let pendingDeleteItemId = null;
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
                renderItems(lastMineItems, { animateCount: false, skipLangApply: true });
            }
            if (Array.isArray(lastVerifiedReceipts) && document.getElementById('items-grid-verified')) {
                renderVerifiedItems(lastVerifiedReceipts, t, { animateCount: false, skipLangApply: true });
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
    let saved = 'verified';
    try { saved = localStorage.getItem('valuon-items-tab') || 'verified'; } catch (_) { }
    if (saved === 'verified') return;

    document.querySelector('#items-tabs .items-tab[data-items-tab="verified"]')?.classList.remove('active');
    document.querySelector('#items-tabs .items-tab[data-items-tab="verified"]')?.setAttribute('aria-selected', 'false');
    document.querySelector('#items-tabs .items-tab[data-items-tab="mine"]')?.classList.add('active');
    document.querySelector('#items-tabs .items-tab[data-items-tab="mine"]')?.setAttribute('aria-selected', 'true');

    document.getElementById('items-grid-verified')?.classList.add('hidden');
    document.getElementById('items-grid-mine')?.classList.remove('hidden');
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
    const [profile] = await Promise.all([
        getCurrentProfile(auth.client, auth.user.id),
        loadItems(auth.user.id, auth.client),
        loadVerifiedItems(auth.user.email, auth.client)
    ]);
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
    let hasSavedItemsTab = false;
    try { hasSavedItemsTab = Boolean(localStorage.getItem('valuon-items-tab')); } catch (_) { }
    if (!hasSavedItemsTab && lastVerifiedReceipts.length === 0 && lastMineItems.length > 0) {
        activateItemsTab('mine', { instant: false });
    }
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
    window.addEventListener('valuon:items-receipt-link-changed', () => {
        loadItems(auth.user.id, auth.client, { silent: true });
    });
    setupModal(auth.client, auth.user.id);
    setupEditModal(auth.client, auth.user.id);
    setupDeleteItemModal(auth.client, auth.user.id);
}

const VALID_ITEMS_SORTS = new Set(['newest', 'warranty_asc', 'price_desc', 'price_asc']);
let currentItemsSearch = '';
const ITEMS_PAGE_SIZE = 12;
let visibleMineItemsLimit = ITEMS_PAGE_SIZE;
let visibleVerifiedItemsLimit = ITEMS_PAGE_SIZE;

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
const dirtySearchTabs = { mine: false, verified: false };

function getActiveItemsTab() {
    const active = document.querySelector('#items-tabs .items-tab.active');
    return active?.dataset?.itemsTab === 'mine' ? 'mine' : 'verified';
}

function renderActiveItemsTabForSearch() {
    const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
    const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
    const activeTab = getActiveItemsTab();
    if (activeTab === 'mine') {
        renderItems(lastMineItems, { animateCount: false });
        dirtySearchTabs.mine = false;
        dirtySearchTabs.verified = true;
    } else {
        renderVerifiedItems(lastVerifiedReceipts, t, { animateCount: false });
        dirtySearchTabs.verified = false;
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
    visibleMineItemsLimit = ITEMS_PAGE_SIZE;
    visibleVerifiedItemsLimit = ITEMS_PAGE_SIZE;
    updateKpiFilterUI();

    const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
    const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
    renderItems(lastMineItems, { animateCount: false, skipLangApply: true });
    renderVerifiedItems(lastVerifiedReceipts, t, { animateCount: false });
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
        visibleMineItemsLimit = ITEMS_PAGE_SIZE;
        visibleVerifiedItemsLimit = ITEMS_PAGE_SIZE;
        sessionStorage.setItem('valuon-items-sort', nextSort);
        const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
        const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
        renderItems(lastMineItems, { animateCount: false });
        renderVerifiedItems(lastVerifiedReceipts, t, { animateCount: false });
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
        const val = parseFloat(isVerified ? it.gross_total : it.price);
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

async function openLinkedPersonalReceipt(itemId, btn) {
    let receipt = linkedReceiptsByItemId.get(String(itemId));
    if (!receipt || !currentClient) return;
    const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
    const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};

    const iconSlot = btn?.querySelector('.sig-act-circle') || btn;
    const originalHTML = iconSlot.innerHTML;
    btn.disabled = true;
    iconSlot.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>';

    try {
        // List queries only need the link. Resolve attachments once on demand.
        if (receipt.detailsPending) {
            const link = receipt;
            const { data, error } = await currentClient.from('receipts')
                .select('id, item_id, file_url, file_path, file_type, receipt_name, attachments, created_at')
                .eq('id', link.id).single();
            if (error || !data) throw error || new Error('Missing receipt');
            if (linkedReceiptsByItemId.get(String(itemId)) !== link) return;
            receipt = data;
            linkedReceiptsByItemId.set(String(itemId), data);
        }
        const { openPersonalReceiptViewer } = await import('./receipts.js?v=202612240301');
        await openPersonalReceiptViewer(receipt, currentClient);
    } catch (e) {
        logError('items:openLinkedReceipt', e);
        showToast(t.receipt_open_error || (lang === 'ru' ? 'Не удалось открыть файл чека' : 'Failed to open receipt file'), 'error');
    } finally {
        iconSlot.innerHTML = originalHTML;
        btn.disabled = false;
    }
}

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
    return Number.isFinite(m) && m > 0 ? Math.min(600, m) : 0;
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
    if (numInput) numInput.max = norm === 'days' ? '3650' : '600';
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

async function downloadVerifiedReceiptPDF(receiptId, btn) {
    if (!receiptId || !currentClient || (!currentUserId && !currentUserEmail)) return;
    const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
    const iconSlot = btn?.querySelector('.sig-act-circle') || btn;
    const originalHTML = iconSlot.innerHTML;
    btn.disabled = true;
    iconSlot.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>';

    try {
        const { ensurePdfLibsLoaded, downloadReceiptPDF } = await import('./receipt-generator.js?v=202612240301');
        await ensurePdfLibsLoaded();
        let receipt = verifiedReceiptPdfCache.get(String(receiptId));

        if (!receipt) {
            const userPhone = await fetchCurrentUserPhone(currentClient, currentUserId);
            const buyerOrFilter = buildBuyerReceiptOrFilter({ userId: currentUserId, email: currentUserEmail, phone: userPhone });

            let pdfRes = buyerOrFilter
                ? await currentClient
                    .from('business_receipts')
                    .select('*, receipt_items(*)')
                    .eq('id', receiptId)
                    .or(buyerOrFilter)
                    .order('sort_order', { referencedTable: 'receipt_items', ascending: true })
                    .single()
                : { data: null, error: new Error('Receipt not found') };

            if (pdfRes.error && pdfRes.error.code === '42703' && currentUserEmail) {
                pdfRes = await currentClient
                    .from('business_receipts')
                    .select('*, receipt_items(*)')
                    .eq('id', receiptId)
                    .eq('customer_email', currentUserEmail)
                    .order('sort_order', { referencedTable: 'receipt_items', ascending: true })
                    .single();
            }

            const { data, error } = pdfRes;
            if (error || !data) throw error || new Error('Receipt not found');
            receipt = data;

            if (!Array.isArray(receipt.receipt_items) || receipt.receipt_items.length === 0) {
                const { data: items } = await currentClient
                    .from('receipt_items')
                    .select('*')
                    .eq('receipt_id', receipt.id)
                    .order('sort_order');
                if (items?.length) receipt.receipt_items = items;
            }
            verifiedReceiptPdfCache.set(String(receiptId), receipt);
        }

        let shopMeta = {};
        if (receipt.shop_id) {
            try {
                const { data: sData } = await currentClient
                    .rpc('get_shop_public_info', { p_shop_id: receipt.shop_id });
                const row = Array.isArray(sData) ? sData[0] : sData;
                if (row) shopMeta = row;
            } catch (_) { }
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
            warranty_terms: shopMeta.warranty_terms || ''
        };
        await downloadReceiptPDF(receipt, mockShop);
    } catch (e) {
        logError('items:downloadVerifiedReceipt', e);
        showToast(
            window.t('ui_pdf_generator_is_not_available_yet'),
            'error'
        );
    } finally {
        iconSlot.innerHTML = originalHTML;
        btn.disabled = false;
    }
}


let loadItemsSeq = 0;
let loadItemsRequest;

async function loadItems(userId, client, { silent = false } = {}) {
    const grid = document.querySelector('#items-grid-mine');
    if (!grid) return;

    const seq = ++loadItemsSeq;
    loadItemsRequest?.abort();
    loadItemsRequest = new AbortController();
    const { signal } = loadItemsRequest;

    if (!silent) {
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

    let itemsRes;
    let receiptsRes;
    let receiptLinksRes;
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
                .select('id, item_id', options)
                .eq('user_id', userId)
                .not('item_id', 'is', null)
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

    if (seq !== loadItemsSeq) return;

    const { data: items, error } = itemsRes;

    if (!error) showSnapshotStatus(grid, null);
    if (error) {
        const snap = await loadOfflineSnapshot(userId, 'items_mine');
        if (seq !== loadItemsSeq) return;
        showSnapshotStatus(grid, snap);
        if (snap?.payload && Array.isArray(snap.payload.items)) {
            linkedReceiptsByItemId = new Map(Array.isArray(snap.payload.linkedReceipts) ? snap.payload.linkedReceipts : []);
            lastMineItems = snap.payload.items;
            renderItems(lastMineItems);
            updateStats(lastMineItems);
            if (typeof window.applyDashboardLang === 'function') {
                window.applyDashboardLang((window.getValuonLang ? window.getValuonLang() : 'en'));
            }
            return;
        }
        logError('items:load', error);
        grid.innerHTML = '<p class="empty-state error">' + (window.t('ui_data_load_error')) + '</p>';
        return;
    }

    linkedReceiptsByItemId = new Map();
    if (!receiptLinksRes?.error && Array.isArray(receiptLinksRes?.data)) {
        receiptLinksRes.data.forEach(link => {
            const rec = link?.receipt_id;
            if (!rec || !link?.item_id) return;
            const key = String(link.item_id);
            if (!linkedReceiptsByItemId.has(key)) {
                linkedReceiptsByItemId.set(key, { id: rec, detailsPending: true });
            }
        });
    }
    if (!receiptsRes.error && Array.isArray(receiptsRes.data)) {
        receiptsRes.data.forEach(r => {
            const key = String(r.item_id);
            if (!linkedReceiptsByItemId.has(key)) {
                linkedReceiptsByItemId.set(key, { id: r.id, detailsPending: true });
            }
        });
    }

    const safeItems = items || [];

    lastMineItems = safeItems;
    // Never replace a complete offline snapshot with a partial link query.
    if (!receiptsRes.error && !receiptLinksRes.error) {
        saveOfflineSnapshot(userId, 'items_mine', {
            items: safeItems,
            linkedReceipts: Array.from(linkedReceiptsByItemId.entries()),
        });
    }
    renderItems(safeItems);
    updateStats(safeItems);

    if (typeof window.applyDashboardLang === 'function') {
        window.applyDashboardLang((window.getValuonLang ? window.getValuonLang() : 'en'));
    }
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

    grid.querySelector('[data-onboarding-upload]')?.addEventListener('click', () => {
        const navBtn = document.querySelector('.sidebar-nav .nav-item[data-view="receipts"]')
            || document.querySelector('.bottom-nav-item[data-view="receipts"]');
        navBtn?.click();
        setTimeout(() => {
            document.getElementById('upload-receipt-btn')?.click();
        }, 120);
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
        if (lastVerifiedItems.length === 0) {
            renderNewUserOnboarding(grid, t, lang);
            return;
        }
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
        return;
    }

    const filteredItems = items.filter(it =>
        (!currentItemsSearch || matchesItemSearch(it, false)) && matchesStatusFilter(it)
    );

    if (filteredItems.length === 0) {
        renderItemsSearchEmpty(grid, t);
        return;
    }

    const sortedItems = sortDashboardItems(filteredItems, currentItemsSort, false);
    const visibleItems = sortedItems.slice(0, visibleMineItemsLimit);

    grid.innerHTML = visibleItems.map(item => {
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

        const btnEditText = escapeHtml(t.btn_edit || (lang === 'ru' ? 'Изменить' : 'Edit'));
        const btnDeleteText = escapeHtml(t.btn_delete || (lang === 'ru' ? 'Удалить' : 'Delete'));
        const btnCalendarText = escapeHtml(t.add_to_calendar || (lang === 'ru' ? 'В календарь' : 'Add to calendar'));
        const btnOpenReceiptText = escapeHtml(t.btn_open_receipt || (lang === 'ru' ? 'Открыть чек' : 'Open receipt'));
        const hasLinkedReceipt = linkedReceiptsByItemId.has(String(item.id));
        const linkedReceiptButtonHtml = hasLinkedReceipt ? `
                        <button type="button" class="btn-action btn-open-linked-receipt" data-item-id="${escapeHtml(item.id)}"
                                title="${btnOpenReceiptText}" aria-label="${btnOpenReceiptText}">
                            <i class="fa-solid fa-receipt"></i>
                        </button>` : '';
        const calendarButtonHtml = !noWarranty && item.warranty_end_date && daysLeft !== null && daysLeft >= 0 ? `
                        <button type="button" class="btn-action btn-add-calendar btn-calendar-wide" data-id="${escapeHtml(item.id)}"
                                title="${btnCalendarText}" aria-label="${btnCalendarText}">
                            <i class="fa-solid fa-calendar-plus" aria-hidden="true"></i>
                            <span data-i18n="add_to_calendar">${btnCalendarText}</span>
                        </button>` : '';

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
            <div class="mine-item-card is-${statusClass}" data-item-id="${escapeHtml(item.id)}">
                <div class="mine-item-header">
                    <div class="mine-item-icon"><i class="fa-solid ${iconClass}"></i></div>
                    <div class="mine-item-heading">
                        <h3 class="mine-item-title" title="${escapeHtml(item.name)}"><button type="button" class="mine-item-open" aria-controls="item-inspector-drawer" aria-haspopup="dialog">${escapeHtml(item.name)}</button></h3>
                        <div class="mine-item-brand">${escapeHtml(item.brand) || escapeHtml(t.brand_not_specified || 'Brand not specified')}${dateStr ? `<span class="wallet-card-date"> · ${escapeHtml(dateStr)}</span>` : ''}</div>
                    </div>
                    <i class="fa-solid fa-chevron-right mine-card-chevron" aria-hidden="true"></i>
                </div>

                <div class="mine-item-body">
                    ${stats.length ? `<div class="mine-stats-grid">${statsHtml}</div>` : ''}

                    ${progressSectionHtml}
                </div>
            </div>
        `;
    }).join('') + buildItemsLoadMoreHtml(visibleItems.length, sortedItems.length, 'mine', t, lang);

    const prevMineCount = Number(opts.prevVisibleCount) || 0;
    if (prevMineCount > 0) {
        grid.querySelectorAll('.mine-item-card').forEach((card, idx) => {
            if (idx < prevMineCount) {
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
        renderItems(items, { animateCount: false, prevVisibleCount: prevCount });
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

    grid.querySelectorAll('.btn-edit-item').forEach(btn => {
        btn.addEventListener('click', () => {
            openEditModal(btn.dataset.id, currentClient, currentUserId).catch(e => {
                logError('items:openEditModal', e);
            });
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
            pendingDeleteItemId = btn.dataset.id;
            const delModal = document.getElementById('delete-item-modal');
            if (delModal?._closeTimer) {
                clearTimeout(delModal._closeTimer);
                delModal._closeTimer = null;
                delModal.classList.remove('closing');
            }
            delModal?.classList.add('active');
            document.documentElement.classList.add('modal-open');
        });
    });

    grid.querySelectorAll('.btn-add-calendar').forEach(btn => {
        btn.addEventListener('click', async () => {
            const item = lastMineItems.find(it => String(it.id) === btn.dataset.id);
            if (!item) {
                logError('items:calendar', new Error('Item not found'));
                showToast(t.msg_calendar_error || 'Не удалось создать событие календаря', 'error');
                return;
            }
            try {
                const { downloadICS } = await import('./calendar-export.js?v=202612240301');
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

    if (!opts.skipLangApply && typeof window.applyDashboardLang === 'function') {
        window.applyDashboardLang(lang);
    }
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

            if (activeQty <= VERIFIED_EXPAND_UNIT_LIMIT) {
                const unitGross = Math.max(0, Math.round((origGross / origQty) * 100) / 100);
                for (let u = 0; u < activeQty; u++) {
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
                    });
                }
            } else {
                const activeGross = refQty > 0
                    ? Math.max(0, Math.round(origGross * (activeQty / origQty) * 100) / 100)
                    : origGross;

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
                });
            }
        });
    });
    return activeItems;
}

function renderVerifiedItems(receipts, t, opts = {}) {
    const grid = document.querySelector('#items-grid-verified');
    if (!grid) return;

    const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
    const allItems = extractActiveVerifiedItems(receipts);

    const countEl = document.getElementById('items-count-verified');
    if (countEl && opts.animateCount !== false) window.animateCount(countEl, allItems.length);

    if (allItems.length === 0) {
        lastVerifiedItems = [];
        if (lastMineItems.length === 0) {
            renderNewUserOnboarding(grid, t, lang);
            return;
        }
        grid.innerHTML = `
            <div class="empty-state" data-animate="zoom">
                <div class="empty-icon"><i class="fa-solid fa-shield-halved"></i></div>
                <h3 data-i18n="verified_empty_title">${escapeHtml(t.verified_empty_title || 'Пока нет подтвержденных товаров')}</h3>
                <p data-i18n="verified_empty_text">${escapeHtml(t.verified_empty_text || 'Товары из чеков от партнёров появятся здесь автоматически.')}</p>
            </div>`;
        return;
    }

    const filteredVerified = allItems.filter(it =>
        (!currentItemsSearch || matchesItemSearch(it, true)) && matchesStatusFilter(it)
    );

    if (filteredVerified.length === 0) {
        renderItemsSearchEmpty(grid, t);
        return;
    }

    const sortedItems = sortDashboardItems(filteredVerified, currentItemsSort, true);
    lastVerifiedItems = sortedItems;
    const visibleItems = sortedItems.slice(0, visibleVerifiedItemsLimit);

    grid.innerHTML = visibleItems.map(item => {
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

        const btnCalendarText = escapeHtml(t.add_to_calendar || (lang === 'ru' ? 'В календарь' : 'Add to calendar'));
        const btnReceiptPdfText = escapeHtml(t.btn_receipt_pdf || (lang === 'ru' ? 'Чек PDF' : 'PDF Receipt'));
        const calendarButtonHtml = !noWarranty && item.warranty_end_date && daysLeft !== null && daysLeft >= 0 ? `
                        <button type="button" class="btn-action btn-add-calendar btn-calendar-wide" data-id="${escapeHtml(item.id)}"
                                title="${btnCalendarText}" aria-label="${btnCalendarText}">
                            <i class="fa-solid fa-calendar-plus" aria-hidden="true"></i>
                            <span data-i18n="add_to_calendar">${btnCalendarText}</span>
                        </button>` : '';
        const receiptButtonHtml = item.receipt_id ? `
                        <button type="button" class="btn-action btn-download-item-receipt" data-receipt-id="${escapeHtml(item.receipt_id)}"
                                title="${btnReceiptPdfText}">
                            <i class="fa-solid fa-file-arrow-down"></i>
                            <span data-i18n="btn_receipt_pdf">${btnReceiptPdfText}</span>
                        </button>` : '';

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
            <div class="mine-item-card verified is-${statusClass}${item.item_kind === 'service' ? ' is-service-card' : ''}" data-item-id="${escapeHtml(item.id)}">
                <div class="mine-item-header">
                    <div class="mine-item-icon">
                        <i class="fa-solid ${iconClass}"></i>
                        <span class="verified-check" title="${verifiedLabel}" aria-label="${verifiedLabel}"><i class="fa-solid fa-check"></i></span>
                    </div>
                    <div class="mine-item-heading">
                        <h3 class="mine-item-title" title="${itemName}"><button type="button" class="mine-item-open" aria-controls="item-inspector-drawer" aria-haspopup="dialog">${itemName}</button></h3>
                        <div class="mine-item-subrow">
                            <span class="mine-item-brand">${escapeHtml(item.shop_name || '—')}${dateStr ? `<span class="wallet-card-date"> · ${escapeHtml(dateStr)}</span>` : ''}</span>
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
    }).join('');

    const prevVerCount = Number(opts.prevVisibleCount) || 0;
    if (prevVerCount > 0) {
        grid.querySelectorAll('.mine-item-card').forEach((card, idx) => {
            if (idx < prevVerCount) {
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

    grid.querySelectorAll('.btn-add-calendar').forEach(btn => {
        btn.addEventListener('click', async () => {
            const item = lastVerifiedItems.find(it => String(it.id) === btn.dataset.id);
            if (!item) {
                logError('items:calendar', new Error('Item not found'));
                showToast(t.msg_calendar_error || 'Не удалось создать событие календаря', 'error');
                return;
            }
            try {
                const { downloadICS } = await import('./calendar-export.js?v=202612240301');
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

    if (sortedItems.length > visibleItems.length) {
        grid.insertAdjacentHTML('beforeend', buildItemsLoadMoreHtml(visibleItems.length, sortedItems.length, 'verified', t, lang));
        grid.querySelector('[data-load-more-items="verified"]')?.addEventListener('click', () => {
            const prevCount = visibleItems.length;
            visibleVerifiedItemsLimit += ITEMS_PAGE_SIZE;
            renderVerifiedItems(receipts, t, { animateCount: false, prevVisibleCount: prevCount });
        });
    }

    if (!opts.skipLangApply && typeof window.applyDashboardLang === 'function') {
        window.applyDashboardLang(lang);
    }
    syncItemPassInspectorAfterRender();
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

let qrPassPrewarmScheduled = false;
function prewarmQrPassLibs() {
    if (qrPassPrewarmScheduled) return;
    qrPassPrewarmScheduled = true;
    const run = () => {
        if (typeof window.__valuonLoadReceipts === 'function') {
            window.__valuonLoadReceipts().catch(() => {});
        }
        import('./receipt-generator.js?v=202612240301')
            .then((m) => m.ensureQrLibLoaded?.())
            .catch(() => {});
    };
    if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(run, { timeout: 2500 });
    } else {
        setTimeout(run, 1200);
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
    const gridId = activePassInspector.kind === 'verified' ? 'items-grid-verified' : 'items-grid-mine';
    const card = document.querySelector(`#${gridId} .mine-item-card[data-item-id="${CSS.escape(String(activePassInspector.id))}"]`);
    if (card) card.classList.add('is-inspector-selected');
}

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
        : ([item.brand, item.store_name].filter(Boolean).join(' · ') || (t.brand_not_specified || ''));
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
    const currency = item.currency || userDefaultCurrency || 'EUR';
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
            <div class="sig-ios-row">
                <div class="sig-ios-l">
                    <span class="sig-ios-sub">${escapeHtml(t.stat_serial || 'IMEI / Serial No.')}</span>
                    <span class="sig-ios-title" style="font-family:var(--font-mono);font-size:13px;">${escapeHtml(serial)}</span>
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
        if (!info) return '';
        const terms = typeof info.warranty_terms === 'string' ? info.warranty_terms.trim() : '';
        if (!terms) return '';
        const contacts = [info.contact_phone, info.contact_email].filter(Boolean).join(' · ');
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
        const hasLinkedReceipt = linkedReceiptsByItemId.has(String(item.id));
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
        quickActionsHtml = `<div class="sig-quick-actions">${editBtn}${linkedBtn}${calBtn}${delBtn}</div>`;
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
                ${subtitle ? `<div class="sig-hero-date">${escapeHtml(subtitle)}${item.purchase_date ? ` · ${escapeHtml(startDateStr)}` : ''}</div>` : ''}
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
            if (!activePassInspector || activePassInspector.kind !== 'verified' || String(activePassInspector.id) !== targetItemId) return;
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
            const { downloadICS } = await import('./calendar-export.js?v=202612240301');
            downloadICS(item);
        } catch (err) {
            logError('pass:calendarImport', err);
            showToast(t.msg_calendar_error || 'Calendar error', 'error');
        }
    });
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
        openEditModal(item.id, currentClient, currentUserId).catch((e) => logError('pass:openEditModal', e));
    });
    els.body?.querySelector('#pass-delete-btn')?.addEventListener('click', () => {
        pendingDeleteItemId = item.id;
        const delModal = document.getElementById('delete-item-modal');
        if (delModal?._closeTimer) {
            clearTimeout(delModal._closeTimer);
            delModal._closeTimer = null;
            delModal.classList.remove('closing');
        }
        delModal?.classList.add('active');
        document.documentElement.classList.add('modal-open');
    });

    if (els.foot) {
        els.foot.innerHTML = '';
        els.foot.style.display = 'none';
    }

    // Update prev/next buttons
    const list = getFilteredActiveItemsList(kind);
    const idx = list.findIndex((x) => String(x.id) === String(item.id));
    if (els.prevBtn) els.prevBtn.disabled = idx <= 0;
    if (els.nextBtn) els.nextBtn.disabled = idx === -1 || idx >= list.length - 1;
    syncPassInspectorCardHighlight();
}

function openItemPassInspector(kind, item) {
    const els = getPassSheetEls();
    if (!els.drawer || !item) return;
    const isSwitching = !activePassInspector || activePassInspector.kind !== kind || String(activePassInspector.id) !== String(item.id);
    activePassInspector = { kind, id: String(item.id) };
    renderItemPassInspectorContent(kind, item);
    if (isSwitching && els.body) els.body.scrollTop = 0;
    els.drawer.classList.add('is-open');
    els.drawer.setAttribute('aria-hidden', 'false');
    els.backdrop?.classList.add('is-open');
    els.backdrop?.setAttribute('aria-hidden', 'false');
    document.documentElement.classList.add('modal-open');
}

function closeItemPassInspector() {
    if (!activePassInspector) return;
    const els = getPassSheetEls();
    activePassInspector = null;
    if (els.drawer?.contains(document.activeElement)) {
        passKeyboardTrigger?.focus({ preventScroll: true });
    }
    passKeyboardTrigger = null;
    els.drawer?.classList.remove('is-open');
    els.drawer?.setAttribute('aria-hidden', 'true');
    els.backdrop?.classList.remove('is-open');
    els.backdrop?.setAttribute('aria-hidden', 'true');
    const hasOtherModal = Array.from(document.querySelectorAll('.modal-overlay.active, .modal-overlay.open')).length > 0;
    if (!hasOtherModal) document.documentElement.classList.remove('modal-open');
    syncPassInspectorCardHighlight();
}

function stepItemPassInspector(delta) {
    if (!activePassInspector) return;
    const list = getFilteredActiveItemsList(activePassInspector.kind);
    const idx = list.findIndex((x) => String(x.id) === String(activePassInspector.id));
    if (idx === -1) return;
    const next = list[idx + delta];
    if (!next) return;
    const els = getPassSheetEls();
    animateInspectorDrum(els.body, delta, () => {
        openItemPassInspector(activePassInspector.kind, next);
    });
}

function syncItemPassInspectorAfterRender() {
    if (!activePassInspector) return;
    const list = getFilteredActiveItemsList(activePassInspector.kind);
    const fresh = list.find((x) => String(x.id) === String(activePassInspector.id));
    if (fresh) {
        renderItemPassInspectorContent(activePassInspector.kind, fresh);
    } else {
        closeItemPassInspector();
    }
}

function setupItemPassInspector() {
    const els = getPassSheetEls();
    if (!els.drawer) return;

    const bindGridClick = (gridId, kind) => {
        const grid = document.getElementById(gridId);
        if (!grid) return;
        grid.addEventListener('click', (e) => {
            if (e.target.closest('button:not(.mine-item-open), a, input, .mine-stat-copyable')) return;
            const card = e.target.closest('.mine-item-card[data-item-id]');
            if (!card) return;
            const itemId = card.dataset.itemId;
            if (activePassInspector && activePassInspector.kind === kind && String(activePassInspector.id) === String(itemId)) {
                closeItemPassInspector();
                return;
            }
            const list = getFilteredActiveItemsList(kind);
            const item = list.find((x) => String(x.id) === String(itemId));
            if (item) {
                haptic?.(8);
                passKeyboardTrigger = e.detail === 0 ? e.target.closest('.mine-item-open') : null;
                openItemPassInspector(kind, item);
                if (passKeyboardTrigger) els.closeBtn?.focus({ preventScroll: true });
            }
        });
    };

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

async function loadVerifiedItems(userEmail, client, { silent = false } = {}) {
    const grid = document.querySelector('#items-grid-verified');
    if (!grid) return;

    const seq = ++loadVerifiedItemsSeq;
    loadVerifiedItemsRequest?.abort();
    loadVerifiedItemsRequest = new AbortController();
    const { signal } = loadVerifiedItemsRequest;

    if (!silent) {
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

    let res;
    try {
        if (navigator.onLine === false) throw new Error('Offline');
        const userPhone = await fetchCurrentUserPhone(client, currentUserId);
        if (seq !== loadVerifiedItemsSeq) return;
        const buyerOrFilter = buildBuyerReceiptOrFilter({ userId: currentUserId, email: userEmail, phone: userPhone });

        res = buyerOrFilter
            ? await readPages(options => client
                .from('business_receipts')
                .select('id, shop_id, receipt_number, short_code, fiscal_hash, gross_total, currency, lifecycle_status, purchase_date, shop_name, receipt_items(id, item_name, item_kind, serial_number, qty, refunded_qty, gross_total, currency, warranty_months, warranty_days, warranty_end_date, category)', options)
                .or(buyerOrFilter)
                .order('purchase_date', { ascending: false }).abortSignal(signal))
            : { data: [], error: null };

        if (res.error && res.error.code === '42703' && userEmail) {
            res = await readPages(options => client
                .from('business_receipts')
                .select('id, shop_id, receipt_number, short_code, fiscal_hash, gross_total, currency, lifecycle_status, purchase_date, shop_name, receipt_items(id, item_name, item_kind, serial_number, qty, refunded_qty, gross_total, currency, warranty_months, warranty_days, warranty_end_date, category)', options)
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

    let { data, error } = res;
    let fromOfflineCache = false;

    if (!error) showSnapshotStatus(grid, null);
    if (error) {
        const snap = await loadOfflineSnapshot(currentUserId, 'items_verified');
        if (seq !== loadVerifiedItemsSeq) return;
        showSnapshotStatus(grid, snap);
        if (snap?.payload && Array.isArray(snap.payload.receipts)) {
            data = snap.payload.receipts;
            error = null;
            fromOfflineCache = true;
        }
    }

    if (error) {
        logError('items:loadVerified', error);
        grid.innerHTML = `<p class="empty-state error">${window.t('ui_data_load_error')}</p>`;
        return;
    }

    const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
    const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
    lastVerifiedReceipts = data || [];
    if (!fromOfflineCache && currentUserId) {
        saveOfflineSnapshot(currentUserId, 'items_verified', { receipts: lastVerifiedReceipts });
    }
    renderVerifiedItems(lastVerifiedReceipts, t);
    prefetchShopPublicInfo(client, lastVerifiedReceipts);
    if (lastVerifiedReceipts.length > 0) prewarmQrPassLibs();

    const activeItems = extractActiveVerifiedItems(data || []);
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
    if (target === 'mine' && dirtySearchTabs.mine) {
        renderItems(lastMineItems, { animateCount: false });
        dirtySearchTabs.mine = false;
    } else if (target === 'verified' && dirtySearchTabs.verified) {
        const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
        const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
        renderVerifiedItems(lastVerifiedReceipts, t, { animateCount: false });
        dirtySearchTabs.verified = false;
    }
    const mineGrid = document.querySelector('#items-grid-mine');
    const verifiedGrid = document.querySelector('#items-grid-verified');
    if (instant) {
        if (target === 'mine') {
            verifiedGrid?.classList.add('hidden');
            mineGrid?.classList.remove('hidden');
        } else {
            mineGrid?.classList.add('hidden');
            verifiedGrid?.classList.remove('hidden');
        }
    } else {
        const oldGrid = target === 'mine' ? verifiedGrid : mineGrid;
        const newGrid = target === 'mine' ? mineGrid : verifiedGrid;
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
            ? (t.calendar_all_sub_one || '{n} active warranty · reminder 7 days before expiry (.ics)')
            : (t.calendar_all_sub_many || '{n} active warranties · reminders 7 days before expiry (.ics)');
        return tpl.replace('{n}', String(n));
    }
    const mod10 = n % 10;
    const mod100 = n % 100;
    let tpl;
    if (mod10 === 1 && mod100 !== 11) tpl = t.calendar_all_sub_one || '{n} активная гарантия · напоминание за 7 дней (.ics)';
    else if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) tpl = t.calendar_all_sub_few || '{n} активные гарантии · напоминания за 7 дней (.ics)';
    else tpl = t.calendar_all_sub_many || '{n} активных гарантий · напоминания за 7 дней (.ics)';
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
            const { downloadAllICS } = await import('./calendar-export.js?v=202612240301');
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
    if (!modal || !form) return;

    const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
    const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};

    // Данные вещи уже есть в памяти после последней загрузки списка (loadItems),
    // так что открываем модалку сразу без похода в сеть. Сетевой запрос —
    // только запасной вариант, если по какой-то причине кэш пуст/устарел.
    let item = lastMineItems.find(it => String(it.id) === String(itemId));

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
    setFormWarrantyUnit(form, initialUnit);
    form.querySelector('[name="warranty_months"]').value = initialVal;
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
    if (!document.querySelector('.modal-overlay.active:not(.closing), .modal.active:not(.closing), .item-pass-drawer.is-open, .buyer-receipt-drawer.is-open')) {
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
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';

        try {
            const itemId = form.querySelector('[name="item_id"]').value;
            const trimmedName = form.querySelector('[name="name"]').value.trim();
            if (!trimmedName) {
                showToast(t.msg_name_required || (lang === 'ru' ? 'Введите название товара' : 'Item name is required'), 'warning');
                resetSubmitState();
                return;
            }

            const editWarranty = readFormWarranty(form);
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
        confirmBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';

        try {
            const { error } = await client.from('items').delete()
                .eq('id', deletedId)
                .eq('user_id', userId);
            if (error) throw error;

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
            priceSuffix.textContent = window.currencySymbol(currencySelect?.value || userDefaultCurrency);
        }
    }

    currencySelect?.addEventListener('change', updatePriceSuffix);

    const addWarrantyPresets = modal.querySelector('.warranty-presets');
    const addWarrantyInput = form?.querySelector('[name="warranty_months"]');
    wireWarrantyUnitAndPresets(modal, form);

    addBtn.addEventListener('click', () => {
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
            currencySelect.value = userDefaultCurrency;
        }
        const typeSelect = form?.querySelector('[name="type"]');
        if (typeSelect) {
            typeSelect.value = 'other';
        }
        if (typeof CustomSelect !== 'undefined') CustomSelect.refreshAll();
        updatePriceSuffix();
    });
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
            btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';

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
                currency: currencySelect?.value || userDefaultCurrency
            }]);

            if (error) throw error;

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
}

const itemsInitPromise = initDashboardItems().catch(e => {
    logError('init:dashboardItems', e);
    const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
    const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
    const msg = t.load_error || (lang === 'ru' ? 'Ошибка загрузки. Обновите страницу.' : 'Load error. Please refresh.');
    const el = document.querySelector('#items-grid-verified:not(.hidden), #items-grid-mine:not(.hidden)')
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
    window.addEventListener('online', () => {
        if (currentClient && currentUserId) {
            loadItems(currentUserId, currentClient, { silent: true }).catch(() => {});
            loadVerifiedItems(currentUserEmail, currentClient, { silent: true }).catch(() => {});
        }
    });
}