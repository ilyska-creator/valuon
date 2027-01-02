import {
    founderSupabase,
    founderLoginWithUsername,
    verifyFounderTotp,
    callFounderApi,
    founderSignOut,
} from './founder-supabase.js?v=202701020402';
import { mountTurnstile } from './security.js?v=202701020402';

const TURNSTILE_SITEKEY = '0x4AAAAAADxC9yNLOh3uKLe-';

const STATUS_LABELS = {
    new: 'Новая',
    contacted: 'Связались',
    imported: 'Импортирована',
    archived: 'Архив',
};

const state = {
    founder: null,
    tab: 'overview',
    turnstileWidgetId: null,
    turnstileToken: '',
    turnstileError: false,
    leads: {
        status: 'all',
        search: '',
        page: 1,
        pageSize: 25,
        total: 0,
        totalPages: 1,
        items: [],
        counts: null,
    },
    pilots: {
        status: 'all',
        search: '',
        page: 1,
        pageSize: 25,
        total: 0,
        totalPages: 1,
        items: [],
    },
    analytics: {
        days: 30,
        data: null,
    },
    activeLead: null,
};

function $(id) {
    return document.getElementById(id);
}

function escapeHtml(val) {
    return String(val ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function formatDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return new Intl.DateTimeFormat('ru-RU', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
    }).format(d);
}

function formatDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return new Intl.DateTimeFormat('ru-RU', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(d);
}

function renderStatusBadge(status) {
    const safe = STATUS_LABELS[status] ? status : 'new';
    return `<span class="founder-status founder-status--${safe}">${escapeHtml(STATUS_LABELS[safe])}</span>`;
}

function mountFounderTurnstile() {
    state.turnstileToken = '';
    state.turnstileError = false;
    mountTurnstile({
        containerId: 'founder-turnstile',
        skeletonId: 'founder-turnstile-skel',
        sitekey: TURNSTILE_SITEKEY,
        onRender: (id) => {
            state.turnstileWidgetId = id;
            state.turnstileError = false;
        },
        onToken: (token) => {
            state.turnstileToken = String(token || '');
            state.turnstileError = false;
            const errEl = $('founder-login-error');
            if (errEl && /security check/i.test(errEl.textContent || '')) {
                errEl.textContent = '';
            }
        },
        onExpired: () => {
            state.turnstileToken = '';
            const errEl = $('founder-login-error');
            if (errEl && !$('founder-login-form').classList.contains('is-hidden')) {
                errEl.textContent = 'Your security check expired. Please try again.';
            }
            resetFounderTurnstile();
        },
        onError: () => {
            state.turnstileToken = '';
            state.turnstileError = true;
            const errEl = $('founder-login-error');
            if (errEl && !$('founder-login-form').classList.contains('is-hidden')) {
                errEl.textContent = 'The security check could not load. Select Retry.';
            }
        },
    });
}

function resetFounderTurnstile() {
    state.turnstileToken = '';
    if (typeof window.turnstile !== 'undefined' && state.turnstileWidgetId !== null) {
        try { window.turnstile.reset(state.turnstileWidgetId); } catch (_) { /* ignore */ }
    }
}

function getFreshTurnstileToken() {
    if (state.turnstileToken) return state.turnstileToken;
    if (typeof window.turnstile !== 'undefined' && state.turnstileWidgetId !== null) {
        try {
            return String(window.turnstile.getResponse(state.turnstileWidgetId) || '').trim();
        } catch (_) {
            return '';
        }
    }
    return '';
}

function showAuthStep(step) {
    document.documentElement.lang = 'en';
    const title = { login: 'Sign in', totp: 'Two-factor authentication', blocked: 'Sign-in unavailable' }[step];
    document.title = 'Valuon — ' + title;
    $('founder-auth-title').textContent = title;
    $('founder-login-btn').disabled = false;
    $('founder-auth-shell').classList.remove('is-hidden');
    $('founder-app').classList.add('is-hidden');
    $('founder-login-form').classList.toggle('is-hidden', step !== 'login');
    $('founder-totp-form').classList.toggle('is-hidden', step !== 'totp');
    $('founder-mfa-blocked').classList.toggle('is-hidden', step !== 'blocked');
    $('founder-login-error').textContent = '';
    $('founder-totp-error').textContent = '';
    if (step === 'login') {
        if (state.turnstileWidgetId === null) {
            mountFounderTurnstile();
        } else {
            resetFounderTurnstile();
        }
    }
}

function showAppShell(founder) {
    document.documentElement.lang = 'ru';
    document.title = 'Valuon CRM — Кабинет основателя';
    state.founder = founder;
    $('founder-user-email').textContent = founder?.username || founder?.id || '';
    $('founder-auth-shell').classList.add('is-hidden');
    $('founder-app').classList.remove('is-hidden');
}

// Ignore late responses after another search, drawer change or session end.
const requests = { overview: 0, businesses: 0, leads: 0, pilots: 0, analytics: 0, drawer: 0, shops: 0 };
let leadsSearchTimer, pilotsSearchTimer, drawerOrigin;

function hidePassword() {
    $('founder-password').type = 'password';
    $('founder-show-password').setAttribute('aria-label', 'Show password');
}

function clearRuntimeData() {
    resetPartners();
    try { sessionStorage.removeItem('valuon-founder-pos'); sessionStorage.removeItem('valuon-founder-demo'); } catch {}
    for (const key of Object.keys(requests)) requests[key]++;
    clearTimeout(leadsSearchTimer);
    clearTimeout(pilotsSearchTimer);
    clearTimeout(businessTimer);
    $('overview-content').replaceChildren();
    $('business-rows').replaceChildren();
    $('business-page').textContent = '';
    $('business-search').value = '';
    $('business-filter').value = 'all';
    $('include-tests').checked = false;
    businessPage = 1;
    for (const tab of ['leads', 'pilots']) {
        Object.assign(state[tab], { search: '', page: 1, totalPages: 1, total: 0, status: 'all' });
        $(tab + '-search').value = '';
        $(tab + '-page-info').textContent = '';
        $(tab + '-prev-btn').disabled = $(tab + '-next-btn').disabled = true;
    }
    state.leads.counts = null;
    document.querySelectorAll('#leads-status-filters button').forEach(btn => {
        btn.textContent = btn.textContent.replace(/ [(]\d+[)]$/, '');
    });
    $('founder-user-email').textContent = '';
    hidePassword();
    state.founder = null;
    state.leads.items = [];
    state.pilots.items = [];
    state.analytics.data = null;
    state.activeLead = null;
    $('leads-tbody').innerHTML = '';
    $('pilots-tbody').innerHTML = '';
    $('analytics-content').innerHTML = '';
    closeDrawer(true);
}

// Never persist founder drafts or contacts in browser storage.
let recovery, recoveryTimer, requestedPartner
function forgetDraft() {
    clearTimeout(recoveryTimer)
    recovery = null
}
async function handleSignOut(message = '', expired = false) {
    if (!expired) forgetDraft()
    else if (state.founder?.id) {
        const draft = partnersFrame?.contentWindow?.partnerDraft?.()
        if (draft?.length) {
            forgetDraft()
            recovery = { id:state.founder.id, draft, until:Date.now()+600000 }
            recoveryTimer = setTimeout(forgetDraft,600000)
        }
    }
    requestedPartner = null
    $('founder-app').classList.add('is-hidden');
    $('founder-auth-shell').classList.add('is-hidden');
    $('founder-totp-code').value = '';
    clearRuntimeData();
    $('founder-username').value = '';
    await founderSignOut();
    showAuthStep('login');
    $('founder-password').value = '';
    $('founder-totp-code').value = '';
    if (message) {
        $('founder-login-error').textContent = message;
    }
}

function promptTotpStep(mfaConfigured) {
    clearRuntimeData();
    if (mfaConfigured === false) {
        showAuthStep('blocked');
        return;
    }
    showAuthStep('totp');
    $('founder-totp-code').value = '';
    $('founder-totp-code').focus();
}

async function verifySessionWithServer() {
    try {
        const res = await callFounderApi({ action: 'session' });
        showAppShell(res.founder);
        initFromUrl();
        if (recovery) {
            if (recovery.id !== res.founder.id || recovery.until <= Date.now() ||
                !confirm('Восстановить несохранённые карточки партнёров ('+recovery.draft.length+')?')) forgetDraft()
            else { state.tab='partners'; applyTabUi(); syncUrl() }
        }
        await loadCurrentTab();
    } catch (err) {
        if (err.code === 'mfa_required') {
            promptTotpStep(err.payload?.mfa_configured !== false);
            return;
        }
        if (err.code === 'mfa_check_unavailable') {
            await handleSignOut('Two-factor verification is temporarily unavailable. Please try again later.');
            return;
        }
        if (err.status === 403) {
            await handleSignOut('This account does not have access.');
            return;
        }
        await handleSignOut('');
    }
}

async function handleApiError(err, fallbackTarget) {
    if (err?.status === 401 || err?.status === 403 || err?.code === 'mfa_check_unavailable') {
        if (err.code === 'mfa_required') {
            promptTotpStep(err.payload?.mfa_configured !== false);
            return;
        }
        await handleSignOut('Your session expired or access was denied. Please sign in again.', err.status === 401);
        return;
    }
    if (fallbackTarget) {
        fallbackTarget.innerHTML = `<div class="founder-empty">Ошибка загрузки данных: ${escapeHtml(err?.message || 'unknown')}</div>`;
    }
}

// ---------- URL & Tabs ----------

function initFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const tab = params.get('tab');
    if (['overview','partners','leads','businesses','pilots','analytics'].includes(tab)) {
        state.tab = tab;
    }
    const status = params.get('status');
    if (status && ['all', 'new', 'contacted', 'imported', 'archived'].includes(status)) {
        state.leads.status = status;
    }
    const days = Number(params.get('days'));
    if ([0, 7, 30, 90].includes(days) && params.has('days')) {
        state.analytics.days = days;
    }
    applyTabUi();
}

function syncUrl() {
    const params = new URLSearchParams();
    params.set('tab', state.tab);
    if (state.tab === 'leads' && state.leads.status !== 'all') {
        params.set('status', state.leads.status);
    }
    if (state.tab === 'analytics') {
        params.set('days', String(state.analytics.days));
    }
    const next = `${window.location.pathname}?${params.toString()}`;
    window.history.replaceState(null, '', next);
}

function updateNavIndicator() {
    const nav = document.querySelector('.founder-nav');
    const active = nav.querySelector('.nav-item.active');
    const pill = nav.querySelector('.sidebar-nav-indicator');
    const ready = !!active?.offsetHeight;
    nav.classList.toggle('has-sliding-pill',ready);
    pill.classList.toggle('is-ready',ready);
    if (!ready) return;
    pill.style.height = active.offsetHeight+'px';
    pill.style.transform = 'translateY('+active.offsetTop+'px)';
}
function applyTabUi() {
    document.querySelectorAll('.founder-tab').forEach((btn) => {
        const active = btn.dataset.tab === state.tab;
        btn.classList.toggle('is-active', active);
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
        btn.tabIndex = active ? 0 : -1;
        btn.id = 'nav-' + btn.dataset.tab;
        btn.setAttribute('aria-controls', 'tab-' + btn.dataset.tab);
        $('tab-' + btn.dataset.tab).setAttribute('aria-labelledby', btn.id);
    });
    document.querySelectorAll('.founder-main > section').forEach(section => {
        section.classList.toggle('is-hidden', section.id !== 'tab-' + state.tab);
    });
    updateNavIndicator();
    document.querySelector('.workspace-scope').classList.toggle('is-hidden', state.tab==='partners');

    for (const tab of ['leads', 'pilots']) {
        document.querySelectorAll('#' + tab + '-status-filters .founder-chip').forEach(btn => {
            btn.classList.toggle('is-active', btn.dataset.status === state[tab].status);
        });
    }
    document.querySelectorAll('#analytics-period-filters .founder-chip').forEach((btn) => {
        btn.classList.toggle('is-active', Number(btn.dataset.days) === state.analytics.days);
    });
    document.querySelectorAll('.founder-chip').forEach(btn => btn.setAttribute('aria-pressed', btn.classList.contains('is-active')));
}

// Keep the partner desk's dialogs, shortcuts and receipt renderer scoped to its tab.
let partnersFrame, partnersLoading = false, partnersVersion = 0;
// Expand only while a native dialog is open, so the iframe doesn't clip its backdrop.
function syncModalViewport() {
    const viewport = window.visualViewport;
    const overlay = $('lead-drawer-backdrop');
    const target = partnersFrame?.classList.contains('dialog-open') ? partnersFrame :
        !overlay.classList.contains('is-hidden') ? overlay : null;
    if (!target) return;
    target.style.setProperty('--crm-height', (viewport?.height || innerHeight) + 'px');
    target.style.setProperty('--crm-top', (viewport?.offsetTop || 0) + 'px');
}
window.visualViewport?.addEventListener('resize', syncModalViewport);
window.visualViewport?.addEventListener('scroll', syncModalViewport);
window.addEventListener('resize', syncModalViewport);

function partnerDialog(open) {
    if (!partnersFrame || partnersFrame.classList.contains('dialog-open') === open) return;
    const bounds = $('tab-partners').getBoundingClientRect();
    const root = partnersFrame.contentDocument.documentElement;
    if (open) {
        root.style.setProperty('--desk-x', bounds.left+'px');
        root.style.setProperty('--desk-y', bounds.top+'px');
        root.style.setProperty('--desk-width', bounds.width+'px');
        root.style.setProperty('--desk-height', bounds.height+'px');
    }
    root.classList.toggle('dialog-open',open);
    document.querySelector('.crm-shell').inert = open;
    partnersFrame.classList.toggle('dialog-open',open);
    syncModalViewport();
}
function resetPartners() {
    partnerDialog(false);
    partnersVersion++;
    partnersLoading = false;
    partnersFrame?.remove();
    partnersFrame = null;
    $('partners-state').replaceChildren();
    $('partner-warning').hidden = true;
}
function syncPartnersTheme() {
    const root = partnersFrame?.contentDocument?.documentElement;
    if (!root) return;
    root.dataset.theme = document.documentElement.dataset.theme || 'light';
    const palette = getComputedStyle(document.documentElement);
    for(const [local,shared] of Object.entries({
        bg:'bg-body',card:'card-bg',subtle:'bg-subtle',text:'text-main',muted:'text-muted',
        border:'border','border-strong':'border-strong','cta-bg':'cta-bg','cta-text':'cta-text',
        'radius-xl':'radius-xl','shadow':'shadow-sm','shadow-lg':'shadow-lg'
    })) {
        const value = palette.getPropertyValue('--'+shared);
        if(value) root.style.setProperty('--'+local,value);
    }
}
new MutationObserver(syncPartnersTheme).observe(document.documentElement, {
    attributes:true, attributeFilter:['data-theme']
});
window.addEventListener('beforeunload', event => {
    if (drawerDirty() || partnersFrame?.contentWindow?.isDirty?.()) {
        event.preventDefault();
        event.returnValue = '';
    }
});
async function loadPartners() {
    if (partnersLoading || partnersFrame) return;
    partnersLoading = true;
    const version = ++partnersVersion;
    const message = $('partners-state');
    message.hidden = false;
    message.textContent = 'Загружаем мастерские…';
    function failed(text) {
        if (version !== partnersVersion) return;
        resetPartners();
        message.hidden = false;
        message.textContent = text + ' ';
        const retry = document.createElement('button');
        retry.className = 'founder-btn founder-btn--sm';
        retry.textContent = 'Обновить';
        retry.onclick = loadPartners;
        message.append(retry);
    }
    try {
        const {items} = await callFounderApi({action:'prospects'});
        if (version !== partnersVersion) return;
        if (!items?.length) return failed('Справочник мастерских пока пуст.');
        const frame = partnersFrame = document.createElement('iframe');
        frame.title = 'Поиск партнёров';
        frame.id = 'partners-frame';
        frame.setAttribute('allow','clipboard-write');
        frame.desk = {
            items,
            draft: recovery?.id===state.founder?.id ? recovery?.draft : null,
            warning(value) { if(version===partnersVersion) $('partner-warning').hidden=!value },
            dialog(open) { if(version===partnersVersion) partnerDialog(open) },
            showBusiness:openBusiness,
            reloadDirectory() { resetPartners(); loadPartners(); },
            async request(payload) {
                if (version !== partnersVersion) throw new Error('expired');
                try { return await callFounderApi(payload); }
                catch (err) {
                    if (version === partnersVersion) await handleApiError(err);
                    throw err;
                }
            },
            ready() {
                if (version !== partnersVersion) return;
                forgetDraft()
                frame.desk.draft=null
                if(requestedPartner)frame.contentWindow.openPartner(requestedPartner)
                requestedPartner=null
                syncPartnersTheme();
                partnersLoading = false;
                message.hidden = true;
            }
        };
        frame.onload = () => {
            if (partnersLoading) failed('Не удалось открыть рабочую область.');
        };
        frame.srcdoc = '<!doctype html><html lang="ru" data-theme="' +
            (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light') +
            '"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer">' +
            '<title>Поиск партнёров</title>' +
            '<link href="https://fonts.googleapis.com/css2?family=Big+Shoulders+Display:wght@700;800&family=JetBrains+Mono:wght@400;500;600&family=Manrope:wght@400;500;600;700;800&display=swap" rel="stylesheet">' +
            '<link rel="stylesheet" href="/css/founder-partners.css?v=202701010241">' +
            '</head><body id="top">' +
            $('partners-template').innerHTML + '</body></html>';
        $('tab-partners').append(frame);
    } catch (err) {
        if (version !== partnersVersion) return;
        await handleApiError(err);
        failed(err.code === 'unknown_action' ? 'Обнови founder-api в Supabase.' : 'Ошибка загрузки мастерских.');
    }
}

async function loadCurrentTab() {
    if (state.tab === 'partners') return loadPartners();
    partnersFrame?.contentWindow?.flushDesk?.();
    if (state.tab === 'overview') return loadOverview();
    if (state.tab === 'businesses') return loadBusinesses();
    if (state.tab === 'leads') return loadLeads();
    if (state.tab === 'pilots') return loadPilots();
    return loadAnalytics();
}

// ---------- Tab 1: Leads ----------

async function loadLeads() {
    const request = ++requests.leads;
    const tbody = $('leads-tbody');
    tbody.innerHTML = '<tr><td colspan="6" class="founder-empty">Загрузка заявок...</td></tr>';
    try {
        const res = await callFounderApi({
            action: 'list_leads', include_tests: includeTests(),
            status: state.leads.status,
            search: state.leads.search,
            linked: 'all',
            page: state.leads.page,
            page_size: state.leads.pageSize,
        });
        if (request !== requests.leads) return;
        const lastPage = Math.max(1, Number(res.total_pages) || 1);
        if (state.leads.page > lastPage) {
            state.leads.page = lastPage;
            return loadLeads();
        }
        state.leads.items = Array.isArray(res.items) ? res.items : [];
        state.leads.total = Number(res.total || 0);
        state.leads.totalPages = Number(res.total_pages || 1);
        state.leads.counts = res.counts || null;
        renderLeadsCounts();
        renderLeadsTable();
    } catch (err) {
        if (request !== requests.leads) return;
        await handleApiError(err, null);
        tbody.innerHTML = `<tr><td colspan="6" class="founder-empty">Не удалось загрузить заявки (${escapeHtml(err.message)})</td></tr>`;
    }
}

function renderLeadsCounts() {
    const c = state.leads.counts;
    if (!c) return;
    const labels = {
        all: `Все (${c.all ?? 0})`,
        new: `Новые (${c.new ?? 0})`,
        contacted: `Связались (${c.contacted ?? 0})`,
        imported: `Импортированы (${c.imported ?? 0})`,
        archived: `Архив (${c.archived ?? 0})`,
    };
    document.querySelectorAll('#leads-status-filters .founder-chip').forEach((btn) => {
        const key = btn.dataset.status;
        if (labels[key]) btn.textContent = labels[key];
    });
}

// Reuse the column headings when rows stack on small screens.
function labelMobileRows(tbody) {
    const headers = tbody.closest('table').tHead.rows[0].cells;
    for (const row of tbody.rows) {
        if (row.cells.length !== headers.length) continue;
        for (const cell of row.cells) cell.dataset.label = headers[cell.cellIndex].textContent;
    }
}

function renderLeadsTable() {
    const tbody = $('leads-tbody');
    const items = state.leads.items;

    if (!items.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="founder-empty">Заявок по выбранным условиям нет.</td></tr>';
    } else {
        tbody.innerHTML = items.map((lead) => {
            const linkedLabel = lead.pilot?.shop_name
                ? `<div class="founder-cell-secondary">Пилот: ${escapeHtml(lead.pilot.shop_name)}</div>`
                : '';
            const pricelistCell = lead.has_pricelist
                ? `<span class="founder-cell-primary">${escapeHtml(lead.pricelist_name || 'Файл')}</span>`
                : '<span class="founder-cell-secondary">Нет</span>';
            return `
                <tr class="founder-row-clickable" tabindex="0" data-lead-id="${escapeHtml(lead.id)}">
                    <td>
                        <div class="founder-cell-primary">${escapeHtml(lead.shop_name)}</div>
                        <div class="founder-cell-secondary">${escapeHtml(lead.email)}</div>
                        ${linkedLabel}
                    </td>
                    <td>
                        <div class="founder-cell-truncate" title="${escapeHtml(lead.notes || '')}">${escapeHtml(lead.notes || '—')}</div>
                        ${lead.founder_notes ? `<div class="founder-cell-secondary founder-cell-truncate">Заметка: ${escapeHtml(lead.founder_notes)}</div>` : ''}
                    </td>
                    <td>${escapeHtml((lead.lang || 'en').toUpperCase())}</td>
                    <td>${pricelistCell}</td>
                    <td>${renderStatusBadge(lead.status)}</td>
                    <td class="mono">${escapeHtml(formatDateTime(lead.created_at))}</td>
                </tr>
            `;
        }).join('');
    }

    labelMobileRows(tbody);
    $('leads-page-info').textContent = `Страница ${state.leads.page} из ${state.leads.totalPages} (всего ${state.leads.total})`;
    $('leads-prev-btn').disabled = state.leads.page <= 1;
    $('leads-next-btn').disabled = state.leads.page >= state.leads.totalPages;
}

// ---------- Tab 2: Pilots ----------

async function loadPilots() {
    const request = ++requests.pilots;
    const tbody = $('pilots-tbody');
    tbody.innerHTML = '<tr><td colspan="8" class="founder-empty">Загрузка пилотов...</td></tr>';
    try {
        const res = await callFounderApi({
            action: 'directory', pilots: true, include_tests: includeTests(),
            filter: state.pilots.status,
            search: state.pilots.search,
            page: state.pilots.page,
            page_size: state.pilots.pageSize,
        });
        if (request !== requests.pilots) return;
        const lastPage = Math.max(1, Number(res.total_pages) || 1);
        if (state.pilots.page > lastPage) {
            state.pilots.page = lastPage;
            return loadPilots();
        }
        state.pilots.items = Array.isArray(res.items) ? res.items : [];
        state.pilots.total = Number(res.total || 0);
        state.pilots.totalPages = Number(res.total_pages || 1);
        renderPilotsTable();
    } catch (err) {
        if (request !== requests.pilots) return;
        await handleApiError(err, null);
        tbody.innerHTML = `<tr><td colspan="8" class="founder-empty">Не удалось загрузить пилоты (${escapeHtml(err.message)})</td></tr>`;
    }
}

function renderPilotsTable() {
    const tbody = $('pilots-tbody');
    const items = state.pilots.items;

    if (!items.length) {
        tbody.innerHTML = '<tr><td colspan="8" class="founder-empty">Пилотов по этим условиям нет. Добавьте бизнес в пилот через его карточку или привяжите заявку.</td></tr>';
    } else {
        tbody.innerHTML = items.map((lead) => {
            const p = lead.pilot || {};
            const firstLast = p.first_receipt_at
                ? `<div>${escapeHtml(formatDate(p.first_receipt_at))}</div><div class="founder-cell-secondary">${escapeHtml(formatDate(p.last_receipt_at))}</div>`
                : '—';
            const actText = `${p.first_7d_receipts ?? 0} ${p.activated_5_plus ? '(да)' : ''}`;
            const w2Text = `${p.week2_receipts ?? 0} / ${p.week2_active_days ?? 0} дн. ${p.week2_repeat_met ? '(да)' : ''}`;
            const buyerText = p.mature_7d_receipts > 0
                ? `${p.opened_within_7d ?? 0} откр. (${p.open_rate_7d_pct ?? 0}%) / ${p.claimed_within_7d ?? 0} сохр. (${p.claim_rate_7d_pct ?? 0}%)`
                : `0 зрелых (всего сохр.: ${p.claimed_total ?? 0})`;
            return `
                <tr class="founder-row-clickable" tabindex="0" data-shop-id="${escapeHtml(lead.shop_id)}">
                    <td>
                        <div class="founder-cell-primary">${escapeHtml(p.shop_name || lead.shop_name)}</div>
                        <div class="founder-cell-secondary">${escapeHtml(lead.email || p.contact_email || 'Без заявки')}</div>
                    </td>
                    <td>${lead.id ? renderStatusBadge(lead.status) : 'Прямой пилот'}</td>
                    <td class="mono">${firstLast}</td>
                    <td><strong>${p.total_receipts ?? 0}</strong><div class="founder-cell-secondary">7д: ${p.receipts_last_7d ?? 0}</div></td>
                    <td>${escapeHtml(actText)}</td>
                    <td>${escapeHtml(w2Text)}</td>
                    <td>${escapeHtml(buyerText)}</td>
                    <td>${p.refund_events_count ?? 0}</td>
                </tr>
            `;
        }).join('');
    }

    labelMobileRows(tbody);
    $('pilots-page-info').textContent = `Страница ${state.pilots.page} из ${state.pilots.totalPages} (всего ${state.pilots.total})`;
    $('pilots-prev-btn').disabled = state.pilots.page <= 1;
    $('pilots-next-btn').disabled = state.pilots.page >= state.pilots.totalPages;
}

// ---------- Tab 3: Analytics ----------

async function loadAnalytics() {
    const request = ++requests.analytics;
    const container = $('analytics-content');
    container.innerHTML = '<div class="founder-panel"><div class="founder-empty">Загрузка аналитики...</div></div>';
    try {
        const res = await callFounderApi({
            action: 'analytics', include_tests: includeTests(),
            days: state.analytics.days,
        });
        if (request !== requests.analytics) return;
        state.analytics.data = res.analytics;
        renderAnalytics(res.analytics);
    } catch (err) {
        if (request !== requests.analytics) return;
        await handleApiError(err, container);
    }
}

function renderSvgSeriesChart(series) {
    if (!Array.isArray(series) || series.length === 0) {
        return '<div class="founder-empty">Нет данных за выбранный период.</div>';
    }
    const width = 760;
    const height = 210;
    const padL = 36;
    const padR = 16;
    const padT = 16;
    const padB = 28;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;

    const maxVal = Math.max(
        1,
        ...series.map((d) => Math.max(Number(d.leads || 0), Number(d.pilot_receipts || 0))),
    );

    const xAt = (idx) => series.length === 1
        ? padL + plotW / 2
        : padL + (idx / (series.length - 1)) * plotW;
    const yAt = (val) => padT + plotH - (Number(val || 0) / maxVal) * plotH;

    const leadPoints = series.map((d, i) => `${xAt(i).toFixed(1)},${yAt(d.leads).toFixed(1)}`).join(' ');
    const receiptPoints = series.map((d, i) => `${xAt(i).toFixed(1)},${yAt(d.pilot_receipts).toFixed(1)}`).join(' ');

    const leadMarks = series.map((d, i) => {
        const x = xAt(i) - 3;
        const y = yAt(d.leads) - 3;
        return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="6" height="6" fill="var(--f-primary)"><title>${escapeHtml(d.date)}: заявок ${d.leads}</title></rect>`;
    }).join('');

    const receiptMarks = series.map((d, i) => {
        const x = xAt(i) - 3;
        const y = yAt(d.pilot_receipts) - 3;
        return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="6" height="6" fill="var(--f-success)"><title>${escapeHtml(d.date)}: чеков пилотов ${d.pilot_receipts}</title></rect>`;
    }).join('');

    const firstDate = series[0]?.date || '';
    const midDate = series[Math.floor(series.length / 2)]?.date || '';
    const lastDate = series[series.length - 1]?.date || '';

    return `
        <div class="founder-chart-legend">
            <span><span class="founder-legend-dot" style="background:var(--f-primary)"></span>Заявки</span>
            <span><span class="founder-legend-dot" style="background:var(--f-success)"></span>Чеки пилотных точек</span>
        </div>
        <svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" role="img" aria-label="Динамика заявок и пилотных чеков">
            <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="var(--f-border-strong)" />
            <line x1="${padL}" y1="${padT + plotH}" x2="${width - padR}" y2="${padT + plotH}" stroke="var(--f-border-strong)" />
            <text x="${padL - 8}" y="${padT + 4}" text-anchor="end" font-size="11" fill="var(--f-text-muted)">${maxVal}</text>
            <text x="${padL - 8}" y="${padT + plotH + 4}" text-anchor="end" font-size="11" fill="var(--f-text-muted)">0</text>
            <text x="${padL}" y="${height - 6}" text-anchor="start" font-size="11" fill="var(--f-text-muted)">${escapeHtml(firstDate)}</text>
            <text x="${(padL + width - padR) / 2}" y="${height - 6}" text-anchor="middle" font-size="11" fill="var(--f-text-muted)">${escapeHtml(midDate)}</text>
            <text x="${width - padR}" y="${height - 6}" text-anchor="end" font-size="11" fill="var(--f-text-muted)">${escapeHtml(lastDate)}</text>
            <polyline fill="none" stroke="var(--f-primary)" stroke-width="2" points="${leadPoints}" />
            <polyline fill="none" stroke="var(--f-success)" stroke-width="2" points="${receiptPoints}" />
            ${leadMarks}
            ${receiptMarks}
        </svg>
    `;
}

function renderAnalytics(a) {
    if (!a) {
        $('analytics-content').textContent = 'Нет данных за выбранный период.';
        return;
    }
    const f = a.funnel || {};
    const ps = a.pilot_summary || {};
    const pl = a.platform || {};
    const byLang = Array.isArray(a.by_lang) ? a.by_lang : [];

    const openRateText = ps.mature_7d_receipts > 0
        ? `${ps.opened_within_7d}/${ps.mature_7d_receipts} (${ps.open_rate_7d_pct ?? 0}%)`
        : 'Нет чеков с окном 7 дн.';
    const claimRateText = ps.mature_7d_receipts > 0
        ? `${ps.claimed_within_7d}/${ps.mature_7d_receipts} (${ps.claim_rate_7d_pct ?? 0}%)`
        : 'Нет чеков с окном 7 дн.';

    $('analytics-content').innerHTML = `
        <p class="workspace-caption">Период меняет воронку заявок и график. Показатели пилотов учитывают всю историю каждой мастерской.</p>
        <div class="founder-kpi-grid">
            <div class="founder-kpi stat-card">
                <div class="founder-kpi-label stat-label">Заявки за период</div>
                <div class="founder-kpi-value stat-value">${f.total_leads ?? 0}</div>
            </div>
            <div class="founder-kpi stat-card">
                <div class="founder-kpi-label stat-label">С прайс-листом</div>
                <div class="founder-kpi-value stat-value">${f.with_pricelist ?? 0}</div>
            </div>
            <div class="founder-kpi stat-card">
                <div class="founder-kpi-label stat-label">Пилотных бизнесов</div>
                <div class="founder-kpi-value stat-value">${ps.linked_pilots_count ?? 0}</div>
            </div>
            <div class="founder-kpi stat-card">
                <div class="founder-kpi-label stat-label">Активированы (5+ за 7д)</div>
                <div class="founder-kpi-value stat-value">${ps.activated_count ?? 0} / ${ps.activated_target ?? 3}</div>
            </div>
            <div class="founder-kpi stat-card">
                <div class="founder-kpi-label stat-label">Повторяемость (2-я нед.)</div>
                <div class="founder-kpi-value stat-value">${ps.week2_repeat_count ?? 0} / ${ps.week2_repeat_target ?? 2}</div>
            </div>
            <div class="founder-kpi stat-card">
                <div class="founder-kpi-label stat-label">Чеков у пилотов</div>
                <div class="founder-kpi-value stat-value">${ps.total_pilot_receipts ?? 0}</div>
            </div>
        </div>

        <div class="founder-section">
            <h2 class="founder-section-title">Показатели пилота (план UK Repair Pilot)</h2>
            <div class="founder-panel">
                <div class="founder-table-wrap">
                    <table class="founder-table">
                        <thead>
                            <tr>
                                <th>Показатель</th>
                                <th>Текущее значение</th>
                                <th>Порог следующего шага</th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr>
                                <td class="founder-cell-primary">Активация</td>
                                <td>${ps.activated_count ?? 0} из ${ps.linked_pilots_count ?? 0} мастерских с 5+ выдачами за первые 7 дней</td>
                                <td>3 мастерские по 5 и более выдач</td>
                            </tr>
                            <tr>
                                <td class="founder-cell-primary">Повторяемость (2-я неделя)</td>
                                <td>${ps.week2_repeat_count ?? 0} из ${ps.linked_pilots_count ?? 0} мастерских (10+ выдач в 3+ разные даты)</td>
                                <td>Минимум 2 мастерские с 10 выдачами в 3 разных дня второй недели</td>
                            </tr>
                            <tr>
                                <td class="founder-cell-primary">Польза для покупателя (открытия /verify за 7 дн.)</td>
                                <td>${escapeHtml(openRateText)}</td>
                                <td>Ориентир 35%, оценивать после 100 зрелых выдач</td>
                            </tr>
                            <tr>
                                <td class="founder-cell-primary">Сохранение в аккаунт за 7 дн. (отдельно от открытий)</td>
                                <td>${escapeHtml(claimRateText)}</td>
                                <td>Считается отдельно от открытий по ссылке</td>
                            </tr>
                            <tr>
                                <td class="founder-cell-primary">Возвраты и аннулирования по пилотам</td>
                                <td>${ps.refund_events_count ?? 0} событий</td>
                                <td>Сверять время поиска на реальном или учебном возврате</td>
                            </tr>
                            <tr>
                                <td class="founder-cell-primary">Трудозатраты и спрос на платную версию</td>
                                <td>Фиксируется вручную в заметках основателя</td>
                                <td>Медиана <=30 сек после обучения; первая оплата £19/мес после акции</td>
                            </tr>
                        </tbody>
                    </table>
                </div>
            </div>
        </div>

        <div class="founder-section">
            <h2 class="founder-section-title">Источники заявок за период</h2>
            <div class="founder-panel founder-table-wrap">
                <table class="founder-table">
                    <thead><tr><th>Источник</th><th>Заявки</th><th>Связанные бизнесы</th></tr></thead>
                    <tbody>${(a.by_channel || []).map(c => `<tr><td>${channelLabel(c.channel)}</td><td>${c.leads}</td><td>${c.shops}</td></tr>`).join('') || '<tr><td colspan="3">Нет заявок за период</td></tr>'}</tbody>
                </table>
            </div>
            <p class="workspace-caption">Один бизнес учитывается один раз в каждом источнике, где у него есть заявки.</p>
        </div>

        <div class="founder-section founder-analytics-split">
            <div class="founder-chart-box">
                <h2 class="founder-section-title">Динамика по дням · Лондон${a.period_days === 0 ? ' · последние 30 дней' : ''}</h2>
                ${renderSvgSeriesChart(a.series)}
            </div>

            <div class="founder-panel">
                <table class="founder-table">
                    <thead>
                        <tr>
                            <th>Воронка и платформа</th>
                            <th>Значение</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr><td>Новые заявки</td><td>${f.status_new ?? 0}</td></tr>
                        <tr><td>Связались</td><td>${f.status_contacted ?? 0}</td></tr>
                        <tr><td>Импортированы</td><td>${f.status_imported ?? 0}</td></tr>
                        <tr><td>Архив</td><td>${f.status_archived ?? 0}</td></tr>
                        <tr><td>Выпустили 1+ чек (из периода)</td><td>${f.issued_first_receipt ?? 0}</td></tr>
                        <tr><td>Всего магазинов на платформе</td><td>${pl.total_shops ?? 0}</td></tr>
                        <tr><td>Активных магазинов за 30д</td><td>${pl.active_shops_30d ?? 0}</td></tr>
                        <tr><td>Всего чеков на платформе</td><td>${pl.total_receipts ?? 0} (30д: ${pl.receipts_30d ?? 0})</td></tr>
                        <tr><td>Языки заявок</td><td>${byLang.length ? byLang.map((x) => `${escapeHtml(x.lang.toUpperCase())}: ${x.count}`).join(', ') : '—'}</td></tr>
                    </tbody>
                </table>
            </div>
        </div>
    `;
    $('analytics-content').querySelectorAll('.founder-table-wrap tbody').forEach(labelMobileRows);
}

// ---------- Lead / Pilot Detail Drawer ----------

function startDrawer() {
    const request = ++requests.drawer;
    drawerOrigin = document.activeElement;
    const overlay = $('lead-drawer-backdrop');
    overlay.classList.remove('is-hidden');
    syncModalViewport();
    overlay.classList.add('active');
    $('founder-app').inert = true;
    $('drawer-close-btn').focus();
    $('drawer-body').scrollTop = 0;
    $('drawer-title').textContent = 'Загрузка...';
    $('drawer-body').innerHTML = '<div class="founder-empty">Загрузка карточки...</div>';

    return request;
}

async function openLeadDrawer(leadId) {
    const request = startDrawer();
    try {
        const res = await callFounderApi({ action: 'get_lead', lead_id: leadId });
        if (request !== requests.drawer) return;
        state.activeLead = res.lead;
        renderLeadDrawer(res.lead);
    } catch (err) {
        if (request !== requests.drawer) return;
        await handleApiError(err, $('drawer-body'));
    }
}

function drawerDirty() {
    return !!$('drawer-body').querySelector('form[data-dirty="yes"]')
}
function allowDiscard() {
    return !drawerDirty() || confirm('Закрыть без сохранения изменений?')
}
function closeDrawer(force=false) {
    if (force!==true && !allowDiscard()) return
    requests.drawer++;
    requests.shops++;
    $('founder-app').inert = false;
    $('drawer-body').replaceChildren();
    $('drawer-title').textContent = '';
    if (drawerOrigin?.isConnected) drawerOrigin.focus();
    drawerOrigin = null;
    $('lead-drawer-backdrop').classList.remove('active');
    $('lead-drawer-backdrop').classList.add('is-hidden');
    state.activeLead = null;
}

function renderPilotMetricsBlock(pilot) {
    if (!pilot) return '';
    return `
        <div class="founder-metrics-mini">
            <div class="founder-metric-cell">
                <span>Первая выдача</span>
                <strong class="mono">${escapeHtml(formatDateTime(pilot.first_receipt_at))}</strong>
            </div>
            <div class="founder-metric-cell">
                <span>Последняя выдача</span>
                <strong class="mono">${escapeHtml(formatDateTime(pilot.last_receipt_at))}</strong>
            </div>
            <div class="founder-metric-cell">
                <span>Всего чеков / активных</span>
                <strong>${pilot.total_receipts ?? 0} / ${pilot.active_receipts ?? 0}</strong>
            </div>
            <div class="founder-metric-cell">
                <span>За 7 дн. / за 30 дн.</span>
                <strong>${pilot.receipts_last_7d ?? 0} / ${pilot.receipts_last_30d ?? 0}</strong>
            </div>
            <div class="founder-metric-cell">
                <span>Активация (первые 7 дн.)</span>
                <strong>${pilot.first_7d_receipts ?? 0} ${pilot.activated_5_plus ? '(выполнено)' : '(цель 5+)'}</strong>
            </div>
            <div class="founder-metric-cell">
                <span>Повторяемость (2-я нед.)</span>
                <strong>${pilot.week2_receipts ?? 0} чек. / ${pilot.week2_active_days ?? 0} дн. ${pilot.week2_repeat_met ? '(да)' : ''}</strong>
            </div>
            <div class="founder-metric-cell">
                <span>Открытия /verify (7д зрелые)</span>
                <strong>${pilot.mature_7d_receipts > 0 ? `${pilot.opened_within_7d}/${pilot.mature_7d_receipts} (${pilot.open_rate_7d_pct ?? 0}%)` : '0 зрелых'}</strong>
            </div>
            <div class="founder-metric-cell">
                <span>Сохранено в аккаунт (7д / всего)</span>
                <strong>${pilot.claimed_within_7d ?? 0} / ${pilot.claimed_total ?? 0}</strong>
            </div>
            <div class="founder-metric-cell">
                <span>События возвратов</span>
                <strong>${pilot.refund_events_count ?? 0}</strong>
            </div>
            <div class="founder-metric-cell">
                <span>Позиций в каталоге</span>
                <strong>${pilot.products_count ?? 0}</strong>
            </div>
        </div>
    `;
}

function renderLeadDrawer(lead) {
    $('drawer-title').textContent = lead.shop_name || 'Карточка заявки';

    const pricelistHtml = lead.has_pricelist
        ? `<button type="button" id="drawer-download-pricelist" class="founder-btn founder-btn--sm">Скачать ${escapeHtml(lead.pricelist_name || 'прайс-лист')}</button>`
        : 'Не прикреплён';

    const linkedBlock = lead.linked_shop_id && lead.pilot
        ? `
            <div class="founder-shop-item">
                <div>
                    <div class="founder-cell-primary">${escapeHtml(lead.pilot.shop_name)}</div>
                    <div class="founder-cell-secondary">${escapeHtml(lead.pilot.contact_email || '—')} · ${escapeHtml(lead.pilot.country || '—')} · ${escapeHtml(lead.pilot.plan || 'starter')}</div>
                    <div class="founder-cell-secondary mono">ID: ${escapeHtml(lead.linked_shop_id)}</div>
                </div>
                <button type="button" id="drawer-unlink-shop" class="founder-btn founder-btn--sm founder-btn--danger">Отвязать</button>
            </div>
            ${renderPilotMetricsBlock(lead.pilot)}
        `
        : `
            <div class="founder-inline-row">
                <input type="search" id="drawer-shop-query" class="founder-input" placeholder="Поиск магазина по названию, email или ID...">
                <button type="button" id="drawer-shop-search-btn" class="founder-btn founder-btn--sm">Найти</button>
            </div>
            <div id="drawer-shop-results" class="founder-shop-results"></div>
        `;

    $('drawer-body').innerHTML = `
        <dl class="founder-dl">
            <dt>ID заявки</dt>
            <dd class="mono">${escapeHtml(lead.id)}</dd>
            <dt>Мастерская</dt>
            <dd>${escapeHtml(lead.shop_name)}</dd>
            <dt>Email</dt>
            <dd>${lead.email ? `<a href="mailto:${encodeURIComponent(lead.email)}">${escapeHtml(lead.email)}</a>` : '—'}</dd>
            ${lead.campaign ? `<dt>Кампания</dt><dd>${escapeHtml(lead.campaign)}</dd>` : ''}
            <dt>Дата</dt>
            <dd class="mono">${escapeHtml(formatDateTime(lead.created_at))}</dd>
            <dt>Язык</dt>
            <dd>${escapeHtml((lead.lang || 'en').toUpperCase())}</dd>
            <dt>Прайс-лист</dt>
            <dd>${pricelistHtml}</dd>
            <dt>Комментарий</dt>
            <dd>${escapeHtml(lead.notes || '—')}</dd>
        </dl>

        <div class="founder-divider"></div>

        <form id="drawer-edit-form" class="founder-form">
            <div class="founder-field">
                <label for="drawer-status">Статус заявки</label>
                <select id="drawer-status" class="founder-select">
                    <option value="new" ${lead.status === 'new' ? 'selected' : ''}>Новая</option>
                    <option value="contacted" ${lead.status === 'contacted' ? 'selected' : ''}>Связались</option>
                    <option value="imported" ${lead.status === 'imported' ? 'selected' : ''}>Импортирована</option>
                    <option value="archived" ${lead.status === 'archived' ? 'selected' : ''}>Архив</option>
                </select>
            </div>
            <div class="founder-field">
                <label for="drawer-founder-notes">Заметки основателя</label>
                <textarea id="drawer-founder-notes" class="founder-textarea" maxlength="4000" placeholder="Личные заметки по пилоту, замерам времени, договорённостям...">${escapeHtml(lead.founder_notes || '')}</textarea>
            </div>
            ${followFields(lead)}
            <p id="drawer-save-msg" class="founder-error" role="status"></p>
            <button type="submit" id="drawer-save-btn" class="founder-btn founder-btn--primary">Сохранить изменения</button>
        </form>

        <div class="founder-divider"></div>

        <div>
            <h3 class="founder-block-title">Связь с магазином (только вручную)</h3>
            ${linkedBlock}
        </div>
    `;

    $('drawer-edit-form').addEventListener('input', () => {
        $('drawer-edit-form').dataset.dirty = 'yes';
        $('drawer-save-msg').classList.remove('is-saved');
        $('drawer-save-msg').textContent = '';
    });
    $('drawer-download-pricelist')?.addEventListener('click', () => downloadPricelist(lead.id));
    $('drawer-edit-form')?.addEventListener('submit', (e) => saveLeadChanges(e, lead.id));
    $('drawer-unlink-shop')?.addEventListener('click', () => linkShopToLead(lead.id, null));
    $('drawer-shop-search-btn')?.addEventListener('click', () => searchShopsForDrawer(lead.id));
    $('drawer-shop-query')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            searchShopsForDrawer(lead.id);
        }
    });
}

async function downloadPricelist(leadId) {
    const request = requests.drawer;
    const btn = $('drawer-download-pricelist');
    if (btn) btn.disabled = true;
    try {
        const res = await callFounderApi({
            action: 'pricelist_download_url',
            lead_id: leadId,
        });
        if (request !== requests.drawer) return;
        if (res?.url) {
            window.open(res.url, '_blank', 'noopener,noreferrer');
        }
    } catch (err) {
        if (request !== requests.drawer) return;
        await handleApiError(err, null);
        const msg = $('drawer-save-msg');
        if (msg) msg.textContent = `Не удалось получить ссылку: ${err.message}`;
    } finally {
        if (btn) btn.disabled = false;
    }
}

async function saveLeadChanges(e, leadId) {
    const request = requests.drawer;
    e.preventDefault();
    const btn = $('drawer-save-btn');
    const msg = $('drawer-save-msg');
    btn.disabled = true;
    msg.classList.remove('is-saved');
    msg.textContent = '';

    try {
        const res = await callFounderApi({
            action: 'save_lead', id: leadId, ...readFollowFields(),
            status: $('drawer-status').value,
            notes: $('drawer-founder-notes').value,
        });
        if (request !== requests.drawer) return;
        state.activeLead = res.result;
        renderLeadDrawer(res.result);
        $('drawer-save-msg').classList.add('is-saved');
        $('drawer-save-msg').textContent = 'Изменения сохранены';
        await loadCurrentTab();
    } catch (err) {
        if (request !== requests.drawer) return;
        await handleApiError(err, null);
        msg.textContent = `Ошибка сохранения: ${err.message}`;
    } finally {
        btn.disabled = false;
    }
}

async function searchShopsForDrawer(leadId) {
    const request = ++requests.shops;
    const query = $('drawer-shop-query')?.value || '';
    const box = $('drawer-shop-results');
    if (!box) return;
    box.innerHTML = '<div class="founder-cell-secondary">Поиск...</div>';

    try {
        const res = await callFounderApi({
            action: 'search_shops',
            query,
            limit: 20,
        });
        if (request !== requests.shops) return;
        const items = Array.isArray(res.items) ? res.items : [];
        if (!items.length) {
            box.innerHTML = '<div class="founder-cell-secondary">Магазины не найдены.</div>';
            return;
        }
        box.innerHTML = items.map((s) => `
            <div class="founder-shop-item">
                <div>
                    <div class="founder-cell-primary">${escapeHtml(s.shop_name)}</div>
                    <div class="founder-cell-secondary">${escapeHtml(s.contact_email || '—')} · чеков: ${s.total_receipts ?? 0}</div>
                    <div class="founder-cell-secondary mono">${escapeHtml(s.id)}</div>
                </div>
                <button type="button" class="founder-btn founder-btn--sm" data-link-shop-id="${escapeHtml(s.id)}">Привязать</button>
            </div>
        `).join('');

        box.querySelectorAll('[data-link-shop-id]').forEach((btn) => {
            btn.addEventListener('click', () => linkShopToLead(leadId, btn.dataset.linkShopId));
        });
    } catch (err) {
        if (request !== requests.shops) return;
        await handleApiError(err, null);
        box.innerHTML = `<div class="founder-error">Ошибка поиска: ${escapeHtml(err.message)}</div>`;
    }
}

async function linkShopToLead(leadId, shopId) {
    const request = requests.drawer;
    const draft = { status: $('drawer-status').value, notes: $('drawer-founder-notes').value };
    const dirty = $('drawer-edit-form').dataset.dirty || draft.notes !== (state.activeLead.founder_notes || '') || draft.status !== state.activeLead.status;
    if (dirty) {
        $('drawer-save-msg').textContent = 'Сохраните изменения перед привязкой или отвязкой магазина.';
        $('drawer-save-btn').focus();
        return;
    }
    const prevShopId = state.activeLead?.linked_shop_id || null;
    try {
        const res = await callFounderApi({
            action: 'update_lead',
            lead_id: leadId,
            linked_shop_id: shopId,
        });
        if (request !== requests.drawer) return;
        state.activeLead = res.lead;
        renderLeadDrawer(res.lead);
        if (partnersFrame?.contentWindow?.refreshPilot) {
            if (shopId) partnersFrame.contentWindow.refreshPilot(shopId, true);
            if (prevShopId && prevShopId !== shopId) {
                callFounderApi({ action: 'business', id: prevShopId })
                    .then((b) => partnersFrame?.contentWindow?.refreshPilot?.(prevShopId, Boolean(b?.is_pilot)))
                    .catch(() => {});
            }
        }
        await loadCurrentTab();
    } catch (err) {
        if (request !== requests.drawer) return;
        await handleApiError(err, null);
        const msg = $('drawer-save-msg');
        if (msg) msg.textContent = `Ошибка привязки: ${err.message}`;
    }
}

// Founder workspace
const kinds = { real: 'Реальный', demo: 'Демо', internal: 'Внутренний', qa: 'QA' };
const channels = { unknown: 'Неизвестно', website: 'Сайт', instagram: 'Instagram', email: 'Email',
    whatsapp: 'WhatsApp', google: 'Google', referral: 'Рекомендация', direct: 'Напрямую', other: 'Другое' };
const activity = { empty: 'Нет чеков', active: 'Активен', quiet: 'Пауза 3+ дня', idle: 'Пауза 7+ дней' };
let businessPage = 1, businessTimer;
const includeTests = () => $('include-tests').checked;
const channelLabel = key => escapeHtml(Object.hasOwn(channels, key) ? channels[key] : key || channels.unknown);

function options(dict, selected) {
    return Object.entries(dict).map(([key, title]) =>
        `<option value="${escapeHtml(key)}" ${key === selected ? 'selected' : ''}>${escapeHtml(title)}</option>`).join('');
}

function followFields(item) {
    const channel = item.channel || 'unknown';
    const choices = Object.hasOwn(channels, channel) ? channels : { ...channels, [channel]: channel };
    const date = item.follow_at && new Date(item.follow_at);
    const local = date ? new Date(date.getTime() - date.getTimezoneOffset()*60000).toISOString().slice(0,16) : '';
    return `<label class="founder-field">Источник<select class="founder-select" id="follow-channel">${options(choices,channel)}</select></label>
        <label class="founder-field">Следующее действие<input class="founder-input" id="follow-action" maxlength="240" placeholder="Например, обсудить первую выдачу" value="${escapeHtml(item.follow_action || '')}"></label>
        <label class="founder-field">Когда · местное время<input type="datetime-local" class="founder-input" id="follow-at" value="${local}"></label>
        <span class="founder-cell-secondary">Для напоминания заполните действие и время. Очистите оба поля, чтобы снять напоминание.</span>`;
}

function readFollowFields() {
    const action = $('follow-action').value.trim();
    const date = $('follow-at').value;
    if (Boolean(action) !== Boolean(date)) throw new Error('Укажите и действие, и время напоминания.');
    return { channel: $('follow-channel').value, follow_action: action, follow_at: date ? new Date(date).toISOString() : null };
}

function showSection(tab) {
    document.querySelector('[data-tab="' + tab + '"]').click();
}

async function loadOverview() {
    const request = ++requests.overview;
    const target = $('overview-content');
    target.innerHTML = '<div class="founder-empty">Загрузка обзора…</div>';
    try {
        const d = await callFounderApi({ action: 'overview', include_tests: includeTests() });
        if (request !== requests.overview) return;
        const metrics = [['Чеки сегодня', d.today], ['Чеки за 7 дней', d.receipts_week],
            ['Бизнесы', d.businesses], ['Новые сегодня', d.joined], ['Пилоты', d.pilots], ['Выдавали в 3+ дня за неделю', d.regular]];
        const attention = [['new','Новые заявки',d.new_leads], ['waiting','Без первого чека больше суток',d.waiting],
            ['inactive','Без выдач больше трёх дней',d.inactive]];
        const events = { registered: 'Регистрация бизнеса', issued: 'Первый чек', lead: 'Новая заявка' };
        const tasks = d.tasks || [];
        const followUps = d.partner_tasks || [];
        target.innerHTML = `
            <p class="workspace-caption">Сегодня по Лондону · активность за последние 7 дней</p>
            <div class="founder-kpi-grid">${metrics.map(([label,value]) => `<div class="founder-kpi stat-card">
                <span class="founder-kpi-label stat-label">${label}</span><strong class="founder-kpi-value stat-value">${value ?? 0}</strong></div>`).join('')}</div>
            <div class="workspace-columns">
                <div>
                    <h2 class="founder-section-title">Требуют внимания</h2>
                    <div class="founder-panel">${attention.map(([key,label,count]) => `<button class="workspace-row" data-queue="${key}">
                        <span>${label}</span><strong>${count ?? 0} →</strong></button>`).join('')}</div>
                    <h2 class="founder-section-title">Партнёры · запланировано на сегодня и ранее · ${followUps.length}</h2>
                    <div class="founder-panel">${followUps.map(t=>`<button class="workspace-row" data-partner-id="${escapeHtml(t.id)}"><span>${escapeHtml(t.name)}</span><small>${escapeHtml(t.due)} →</small></button>`).join('') || '<div class="founder-empty">Нет запланированных контактов</div>'}</div>
                    <h2 class="founder-section-title">Следующие действия · ${d.task_count || 0}</h2>
                    <div class="founder-panel">${tasks.map((t,i) => {
                        const due = new Date(t.follow_at);
                        const late = due < new Date();
                        const title = late ? 'Просрочено · ' : due.toDateString() === new Date().toDateString() ? 'Сегодня · ' : '';
                        return `<div class="workspace-row">
                            <button class="workspace-open" data-${t.target}-id="${escapeHtml(t.id)}">
                                <b>${escapeHtml(t.shop_name)}</b><span>${escapeHtml(t.follow_action)}</span>
                                <small class="${late ? 'is-late' : ''}">${title}${formatDateTime(t.follow_at)}</small>
                            </button><button class="founder-btn founder-btn--sm" data-done="${i}">Готово</button></div>`;
                    }).join('') || '<div class="founder-empty">Нет запланированных действий</div>'}</div>
                    ${d.task_count > 100 ? '<p>Показаны ближайшие 100 действий.</p>' : ''}
                    <p class="workspace-caption">Напоминания по местному времени. Для переноса откройте карточку.</p>
                </div>
                <div><h2 class="founder-section-title">Последние события</h2><div class="founder-panel">
                    ${(d.events || []).map(e => `<button class="workspace-row" data-${e.target}-id="${escapeHtml(e.id)}">
                        <span><b>${escapeHtml(e.shop_name)}</b><small>${events[e.event]}</small></span>
                        <small>${formatDateTime(e.at_time)}</small></button>`).join('') || '<div class="founder-empty">Событий пока нет</div>'}
                </div></div>
            </div>`;
        target.querySelectorAll('[data-done]').forEach(btn => btn.onclick = async () => {
            btn.disabled = true;
            const t = tasks[Number(btn.dataset.done)];
            try {
                await callFounderApi({ action: 'complete_task', id: t.id, target:t.target,
                    follow_at:t.follow_at, follow_action:t.follow_action });
                if (request === requests.overview) await loadOverview();
            } catch (error) {
                if (request !== requests.overview) return;
                await handleApiError(error);
                btn.textContent = 'Повторить';
                btn.disabled = false;
            }
        });
    } catch (error) {
        if (request === requests.overview) await handleApiError(error, target);
    }
}

async function loadBusinesses() {
    const request = ++requests.businesses;
    const rows = $('business-rows');
    rows.innerHTML = '<tr><td class="founder-empty" colspan="6">Загрузка…</td></tr>';
    $('business-back').disabled = $('business-next').disabled = true;
    $('business-page').textContent = '';
    try {
        const data = await callFounderApi({ action: 'directory', search: $('business-search').value,
            filter: $('business-filter').value, page: businessPage, include_tests: includeTests() });
        if (request !== requests.businesses) return;
        if (businessPage > data.total_pages) {
            businessPage = Math.max(1,data.total_pages);
            return loadBusinesses();
        }
        rows.innerHTML = data.items.map(s => `<tr tabindex="0" class="founder-row-clickable" data-shop-id="${escapeHtml(s.id)}">
            <td><b>${escapeHtml(s.shop_name)}</b><div class="founder-cell-secondary">
            ${[s.country,s.contact_email,s.kind !== 'real' && kinds[s.kind],s.is_pilot && 'Пилот'].filter(Boolean).map(escapeHtml).join(' · ')}</div></td>
            <td>${escapeHtml(s.plan)}</td><td>${channelLabel(s.channel)}</td>
            <td>${s.week_count || 0} / ${s.receipts || 0}</td><td>${formatDateTime(s.last_at)}</td>
            <td><span class="founder-status founder-status--${s.activity === 'active' ? 'imported' : 'archived'}">${activity[s.activity]}</span></td></tr>`).join('')
            || '<tr><td colspan="6" class="founder-empty">Нет бизнесов по выбранным условиям</td></tr>';
        labelMobileRows(rows);
        $('business-page').textContent = `Страница ${businessPage} из ${data.total_pages} · всего ${data.total}`;
        $('business-back').disabled = businessPage <= 1;
        $('business-next').disabled = businessPage >= data.total_pages;
    } catch (error) {
        if (request !== requests.businesses) return;
        rows.innerHTML = '<tr><td colspan="6" class="founder-empty">Не удалось загрузить бизнесы. Нажмите «Обновить».</td></tr>';
        await handleApiError(error);
    }
}

async function openBusiness(id) {
    const request = startDrawer();
    try {
        const s = await callFounderApi({ action:'business', id });
        if (request === requests.drawer) renderWorkspaceForm(s);
    } catch (error) {
        if (request === requests.drawer) await handleApiError(error, $('drawer-body'));
    }
}

function renderWorkspaceForm(shop) {
    const request = requests.drawer;
    const id = shop?.id || crypto.randomUUID();
    $('drawer-title').textContent = shop ? shop.shop_name : 'Новая заявка';
    const summary = shop ? [
        ['ID',shop.id],['Регистрация',formatDateTime(shop.created_at)],['Страна / валюта',[shop.country,shop.currency].filter(Boolean).join(' · ')],
        ['Тариф',shop.plan],['Email',shop.contact_email],['Телефон',shop.contact_phone],['Логотип',shop.logo ? 'Есть' : 'Нет'],
        ['Точки / кассы',(shop.locations ?? '—')+' / '+(shop.terminals ?? '—')],['Сотрудники',shop.staff],['Товары и услуги',shop.products],
        ['Чеки сегодня · Лондон',shop.today],['Дни выдач за неделю',shop.active_days || 0],
    ] : [];
    $('drawer-body').innerHTML = `
        ${shop ? `<details><summary>Данные бизнеса</summary><dl class="founder-dl">${summary.map(([k,v])=>`<dt>${k}</dt><dd>${escapeHtml(v ?? '—') || '—'}</dd>`).join('')}</dl>
            </details>
            ${shop.pilot ? `<details ${state.tab==='pilots'?'open':''}><summary>Показатели пилота</summary>${renderPilotMetricsBlock(shop.pilot)}</details>` : ''}` : ''}
        <form class="founder-form" id="workspace-form">
            ${shop ? `<label class="founder-field">Тип бизнеса<select id="shop-kind" class="founder-select">${options(kinds,shop.kind)}</select></label>
                ${shop.lead_id ? '<button class="founder-btn" type="button" id="linked-contact">Открыть привязанную заявку →</button>' : ''}
                <label><input id="direct-pilot" type="checkbox" ${shop.direct_pilot ? 'checked' : ''}> Участие в пилоте без заявки</label>
                ${shop.lead_id ? '<small>Пока к бизнесу привязана заявка, он также учитывается в пилоте по ней.</small>' : ''}`
            : `<label class="founder-field">Мастерская<input class="founder-input" id="contact-name" maxlength="160" required></label>
                <label class="founder-field">Email · необязательно<input class="founder-input" type="email" id="contact-email" maxlength="254"></label>`}
            ${followFields(shop || {})}
            <label class="founder-field">Заметки основателя<textarea class="founder-textarea" id="workspace-notes" maxlength="4000">${escapeHtml(shop?.notes || '')}</textarea></label>
            <p id="workspace-message" class="founder-error" role="status"></p>
            <button type="submit" class="founder-btn founder-btn--primary">${shop ? 'Сохранить изменения' : 'Создать заявку'}</button>
        </form>`;
    $('linked-contact')?.addEventListener('click', () => allowDiscard() && openLeadDrawer(shop.lead_id));
    if (!shop) $('contact-name').focus();
    $('workspace-form').oninput = () => {
        $('workspace-form').dataset.dirty='yes';
        $('workspace-message').textContent = '';
        $('workspace-message').classList.remove('is-saved');
    };
    $('workspace-form').onsubmit = async e => {
        e.preventDefault();
        const button = e.currentTarget.querySelector('[type=submit]');
        if (button.disabled) return;
        button.disabled = true;
        const msg = $('workspace-message');
        try {
            const payload = shop ? { action:'save_business', kind:$('shop-kind').value, direct_pilot:$('direct-pilot').checked }
                : { action:'create_lead', name:$('contact-name').value.trim(), email:$('contact-email').value.trim() };
            const res = await callFounderApi({ ...payload, id, ...readFollowFields(), notes:$('workspace-notes').value });
            if (request !== requests.drawer) return;
            if (shop) {
                delete $('workspace-form').dataset.dirty
                partnersFrame?.contentWindow?.refreshPilot?.(id,$('direct-pilot').checked || !!shop.lead_id)
                msg.classList.add('is-saved');
                msg.textContent = 'Изменения сохранены';
            } else {
                state.leads.page = 1;
                state.leads.status = 'all';
                $('leads-search').value = state.leads.search = '';
                applyTabUi();
                syncUrl();
                renderLeadDrawer(res.result);
                state.activeLead = res.result;
            }
            await loadCurrentTab();
        } catch (error) {
            if (request !== requests.drawer) return;
            await handleApiError(error);
            msg.classList.remove('is-saved');
            msg.textContent = error.message || 'Не удалось сохранить изменения';
        } finally { button.disabled = false; }
    };
}

function bindWorkspace() {
    $('partner-warning').onclick=()=>showSection('partners')
    $('overview-content').addEventListener('click',e=>{
        const target=e.target.closest('[data-partner-id]')
        if(!target)return
        requestedPartner=target.dataset.partnerId
        showSection('partners')
        if(partnersFrame?.contentWindow?.openPartner){
            partnersFrame.contentWindow.openPartner(requestedPartner)
            requestedPartner=null
        }
    })
    $('overview-refresh').onclick = loadOverview;
    $('business-refresh').onclick = loadBusinesses;
    $('new-lead').onclick = () => { startDrawer(); renderWorkspaceForm(null); };
    $('business-back').onclick = () => { businessPage--; loadBusinesses(); };
    $('business-next').onclick = () => { businessPage++; loadBusinesses(); };
    $('business-filter').onchange = () => {
        businessPage = 1;
        if (['demo','qa','internal'].includes($('business-filter').value)) $('include-tests').checked = true;
        loadBusinesses();
    };
    $('business-search').oninput = () => {
        requests.businesses++;
        clearTimeout(businessTimer);
        businessPage = 1;
        businessTimer = setTimeout(loadBusinesses,250);
    };
    $('include-tests').onchange = () => {
        if (!includeTests() && ['demo','qa','internal'].includes($('business-filter').value)) $('business-filter').value = 'all';
        state.leads.page = state.pilots.page = businessPage = 1;
        loadCurrentTab();
    };
    $('founder-app').addEventListener('click', e => {
        const el = e.target.closest('[data-shop-id],[data-queue],#overview-content [data-lead-id]');
        if (!el) return;
        if (el.dataset.shopId) return openBusiness(el.dataset.shopId);
        if (el.dataset.leadId) return openLeadDrawer(el.dataset.leadId);
        if (el.dataset.queue === 'new') {
            clearTimeout(leadsSearchTimer);
            state.leads.status = 'new';
            state.leads.page = 1;
            $('leads-search').value = state.leads.search = '';
            showSection('leads');
        } else {
            businessPage = 1;
            $('business-search').value = '';
            $('business-filter').value = el.dataset.queue;
            showSection('businesses');
        }
    });
}

// ---------- Event Wiring ----------

function bindEvents() {
    bindWorkspace();
    for (const step of ['login', 'totp']) {
        $('founder-' + step + '-form').addEventListener('input', () => {
            $('founder-' + step + '-error').textContent = '';
        });
    }
    $('founder-login-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const username = $('founder-username').value.trim();
        const password = $('founder-password').value;
        const errEl = $('founder-login-error');
        const btn = $('founder-login-btn');
        if (btn.disabled) return;
        errEl.textContent = '';

        if (!username || !password) {
            errEl.textContent = 'Enter your username and password.';
            return;
        }

        const captchaToken = getFreshTurnstileToken();
        if (!captchaToken) {
            errEl.textContent = state.turnstileError
                ? 'The security check could not load. Select Retry.'
                : 'Complete the security check and try again.';
            return;
        }

        btn.disabled = true;
        try {
            await founderLoginWithUsername(username, password, captchaToken);
            $('founder-password').value = '';
            await verifySessionWithServer();
        } catch (err) {
            if (err?.code === 'captcha_failed') {
                errEl.textContent = 'Security check failed. Please try again.';
            } else if (err?.code === 'rate_limited' || err?.status === 429) {
                errEl.textContent = 'Too many sign-in attempts. Try again in 15 minutes.';
            } else if (err?.code === 'founder_auth_not_configured') {
                errEl.textContent = 'Sign-in is temporarily unavailable.';
            } else if (err?.status === 401 || err?.code === 'invalid_credentials') {
                errEl.textContent = 'Incorrect username or password.';
            } else {
                errEl.textContent = 'Unable to sign in. Check your connection and try again.';
            }
        } finally {
            resetFounderTurnstile();
            btn.disabled = false;
        }
    });

    $('founder-totp-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const code = $('founder-totp-code').value.replace(/\s+/g, '');
        const errEl = $('founder-totp-error');
        const btn = $('founder-totp-btn');
        if (btn.disabled) return;
        errEl.textContent = '';

        if (!/^\d{6}$/.test(code)) {
            errEl.textContent = 'Enter the six-digit code.';
            return;
        }

        btn.disabled = $('founder-totp-cancel').disabled = true;
        try {
            await verifyFounderTotp(code);
            $('founder-totp-code').value = '';
            await verifySessionWithServer();
        } catch (err) {
            if (err?.code === 'rate_limited' || err?.status === 429) {
                errEl.textContent = 'Too many attempts. Try again in 15 minutes.';
            } else if (err?.code === 'mfa_required' && err?.payload?.mfa_configured === false) {
                promptTotpStep(false);
            } else if (err?.status === 401 || err?.code === 'invalid_totp_code') {
                errEl.textContent = 'Invalid code. Try again.';
                $('founder-totp-code').value = '';
                $('founder-totp-code').focus();
            } else {
                errEl.textContent = 'Unable to verify the code. Please try again.';
            }
        } finally {
            btn.disabled = $('founder-totp-cancel').disabled = false;
        }
    });

    $('founder-totp-cancel').addEventListener('click', () => handleSignOut(''));
    $('founder-blocked-cancel').addEventListener('click', () => handleSignOut(''));
    $('founder-logout-btn').addEventListener('click', async () => {
        if (partnersFrame?.contentWindow?.isDirty?.() && !await partnersFrame.contentWindow.flushDesk()
            && !confirm('Есть несохранённые изменения в поиске партнёров. Выйти без сохранения?')) return;
        await handleSignOut('');
    });

    $('founder-show-password').addEventListener('click', e => {
        const input = $('founder-password');
        if (input.type === 'text') return hidePassword();
        input.type = 'text';
        e.currentTarget.setAttribute('aria-label', 'Hide password');
    });
    $('theme-toggle-btn').addEventListener('click', e => window.toggleValuonTheme(e.currentTarget));
    window.addEventListener('themeChange', () => {
        if (!$('founder-login-form').classList.contains('is-hidden') && !state.founder) state.turnstileToken = '';
    });

    const compact = window.matchMedia('(max-width: 900px)');
    const profile = $('founder-profile');
    const actions = $('founder-actions');
    const footer = profile.parentElement;
    function setProfileOpen(open) {
        profile.setAttribute('aria-expanded', String(open));
        profile.classList.toggle('is-open',open);
        actions.classList.toggle('is-open',open);
        actions.inert = !compact.matches && !open;
    }
    profile.onclick = () => setProfileOpen(!actions.classList.contains('is-open'));
    for (const event of ['pointerdown','focusin']) {
        document.addEventListener(event,e=>{
            if(actions.classList.contains('is-open') && !footer.contains(e.target)) setProfileOpen(false);
        });
    }
    footer.addEventListener('keydown',e=>{
        if(e.key==='Escape' && actions.classList.contains('is-open')){
            setProfileOpen(false);
            profile.focus();
        }
    });
    $('founder-logout-btn').addEventListener('click',()=>setProfileOpen(false));
    const nav = document.querySelector('.founder-nav');
    function layoutNavigation() {
        const mobile = compact.matches;
        footer.classList.toggle('sidebar-footer',!mobile);
        actions.classList.toggle('sidebar-profile-menu',!mobile);
        for(const button of actions.querySelectorAll('button')){
            button.classList.toggle('sidebar-menu-item',!mobile);
            button.classList.toggle('founder-btn',mobile);
        }
        $('founder-logout-btn').classList.toggle('is-danger',!mobile);
        $('founder-logout-btn').classList.toggle('founder-btn--danger',mobile);
        setProfileOpen(false);
        document.querySelector('.crm-shell').classList.toggle('sidebar', !mobile);
        document.querySelector('.crm-top').classList.toggle('mobile-top-bar', mobile);
        nav.classList.toggle('sidebar-nav', !mobile);
        nav.classList.toggle('bottom-nav', mobile);
        nav.setAttribute('aria-orientation', mobile ? 'horizontal' : 'vertical');
        nav.querySelectorAll('.founder-tab').forEach(button => {
            button.classList.toggle('nav-item', !mobile);
            button.classList.toggle('bottom-nav-item', mobile);
        });
    }
    new ResizeObserver(updateNavIndicator).observe(nav);
    compact.addEventListener('change', layoutNavigation);
    layoutNavigation();
    nav.addEventListener('keydown', e => {
        if (compact.matches && ['ArrowDown','ArrowUp'].includes(e.key)) return;
        const tabs = [...document.querySelectorAll('.founder-tab')];
        const i = tabs.indexOf(e.target);
        const index = { ArrowDown: (i+1)%tabs.length, ArrowUp: (i+tabs.length-1)%tabs.length, ArrowRight: (i+1)%tabs.length, ArrowLeft: (i+tabs.length-1)%tabs.length, Home: 0, End: tabs.length-1 }[e.key];
        if (index === undefined) return;
        e.preventDefault();
        tabs[index].focus();
        tabs[index].click();
    });
    $('founder-app').addEventListener('keydown', e => {
        if (e.target.matches('tr[data-lead-id], tr[data-shop-id]') && ['Enter',' '].includes(e.key)) {
            e.preventDefault();
            e.target.click();
        }
    });

    document.querySelectorAll('.founder-tab').forEach((btn) => {
        btn.addEventListener('click', () => {
            state.tab = btn.dataset.tab;
            document.querySelector('.founder-main').scrollTop = 0;
            window.scrollTo({ top: 0, behavior: 'instant' });
            applyTabUi();
            syncUrl();
            loadCurrentTab();
        });
    });

    // Leads filters & pagination

    $('leads-search').addEventListener('input', (e) => {
        requests.leads++;
        clearTimeout(leadsSearchTimer);
        leadsSearchTimer = setTimeout(() => {
            state.leads.search = e.target.value.trim();
            state.leads.page = 1;
            loadLeads();
        }, 250);
    });

    document.querySelectorAll('#leads-status-filters .founder-chip').forEach((btn) => {
        btn.addEventListener('click', () => {
            state.leads.status = btn.dataset.status;
            state.leads.page = 1;
            applyTabUi();
            syncUrl();
            loadLeads();
        });
    });

    $('leads-refresh-btn').addEventListener('click', () => loadLeads());
    $('leads-prev-btn').addEventListener('click', () => {
        if (state.leads.page > 1) {
            state.leads.page -= 1;
            loadLeads();
        }
    });
    $('leads-next-btn').addEventListener('click', () => {
        if (state.leads.page < state.leads.totalPages) {
            state.leads.page += 1;
            loadLeads();
        }
    });

    $('leads-tbody').addEventListener('click', (e) => {
        const tr = e.target.closest('tr[data-lead-id]');
        if (tr?.dataset.leadId) openLeadDrawer(tr.dataset.leadId);
    });

    // Pilots filters & pagination

    $('pilots-search').addEventListener('input', (e) => {
        requests.pilots++;
        clearTimeout(pilotsSearchTimer);
        pilotsSearchTimer = setTimeout(() => {
            state.pilots.search = e.target.value.trim();
            state.pilots.page = 1;
            loadPilots();
        }, 250);
    });

    document.querySelectorAll('#pilots-status-filters .founder-chip').forEach((btn) => {
        btn.addEventListener('click', () => {
            state.pilots.status = btn.dataset.status;
            state.pilots.page = 1;
            applyTabUi();
            loadPilots();
        });
    });

    $('pilots-refresh-btn').addEventListener('click', () => loadPilots());
    $('pilots-prev-btn').addEventListener('click', () => {
        if (state.pilots.page > 1) {
            state.pilots.page -= 1;
            loadPilots();
        }
    });
    $('pilots-next-btn').addEventListener('click', () => {
        if (state.pilots.page < state.pilots.totalPages) {
            state.pilots.page += 1;
            loadPilots();
        }
    });



    // Analytics period selector
    document.querySelectorAll('#analytics-period-filters .founder-chip').forEach((btn) => {
        btn.addEventListener('click', () => {
            state.analytics.days = Number(btn.dataset.days);
            applyTabUi();
            syncUrl();
            loadAnalytics();
        });
    });
    $('analytics-refresh-btn').addEventListener('click', () => loadAnalytics());

    // Drawer close
    $('drawer-close-btn').addEventListener('click', closeDrawer);
    $('lead-drawer-backdrop').addEventListener('click', (e) => {
        if (e.target === $('lead-drawer-backdrop')) closeDrawer();
    });
    document.addEventListener('keydown', (e) => {
        if ($('lead-drawer-backdrop').classList.contains('is-hidden')) return;
        if (e.key === 'Tab') {
            const controls = $('lead-drawer-backdrop').querySelectorAll('button:enabled, input:enabled, textarea:enabled, select:enabled, a[href]');
            const first = controls[0], last = controls[controls.length - 1];
            if (document.activeElement === (e.shiftKey ? first : last)) {
                e.preventDefault();
                (e.shiftKey ? last : first).focus();
            }
        }
        if (e.key === 'Escape') {
            closeDrawer();
        }
    });
}

async function boot() {
    bindEvents();
    const { data } = await founderSupabase.auth.getSession().catch(() => ({ data: null }));
    if (!data?.session?.access_token) {
        showAuthStep('login');
        return;
    }
    await verifySessionWithServer();
}

boot();
