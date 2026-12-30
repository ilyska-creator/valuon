import {
    founderSupabase,
    founderLoginWithUsername,
    verifyFounderTotp,
    callFounderApi,
    founderSignOut,
} from './founder-supabase.js?v=202612301953';
import { mountTurnstile } from './security.js?v=202612301953';

const TURNSTILE_SITEKEY = '0x4AAAAAADxC9yNLOh3uKLe-';

const STATUS_LABELS = {
    new: 'Новая',
    contacted: 'Связались',
    imported: 'Импортирована',
    archived: 'Архив',
};

const state = {
    founder: null,
    tab: 'leads',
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
            if (errEl && /безопасности|капч/i.test(errEl.textContent || '')) {
                errEl.textContent = '';
            }
        },
        onExpired: () => {
            state.turnstileToken = '';
            const errEl = $('founder-login-error');
            if (errEl && !$('founder-login-form').classList.contains('is-hidden')) {
                errEl.textContent = 'Проверка безопасности истекла. Подтвердите её снова.';
            }
            resetFounderTurnstile();
        },
        onError: () => {
            state.turnstileToken = '';
            state.turnstileError = true;
            const errEl = $('founder-login-error');
            if (errEl && !$('founder-login-form').classList.contains('is-hidden')) {
                errEl.textContent = 'Не удалось загрузить проверку безопасности. Нажмите «Повторить».';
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
    state.founder = founder;
    $('founder-user-email').textContent = founder?.username || founder?.id || '';
    $('founder-auth-shell').classList.add('is-hidden');
    $('founder-app').classList.remove('is-hidden');
}

function clearRuntimeData() {
    state.founder = null;
    state.leads.items = [];
    state.pilots.items = [];
    state.analytics.data = null;
    state.activeLead = null;
    $('leads-tbody').innerHTML = '';
    $('pilots-tbody').innerHTML = '';
    $('analytics-content').innerHTML = '';
    closeDrawer();
}

async function handleSignOut(message = '') {
    await founderSignOut();
    clearRuntimeData();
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
        await loadCurrentTab();
    } catch (err) {
        if (err.code === 'mfa_required') {
            promptTotpStep(err.payload?.mfa_configured !== false);
            return;
        }
        if (err.code === 'mfa_check_unavailable') {
            await handleSignOut('Сервер временно не может проверить второй фактор. Попробуйте позже.');
            return;
        }
        if (err.status === 403) {
            await handleSignOut('Доступ запрещён для этой учётной записи.');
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
        await handleSignOut('Сессия истекла или доступ запрещён.');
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
    if (tab === 'leads' || tab === 'pilots' || tab === 'analytics') {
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

function applyTabUi() {
    document.querySelectorAll('.founder-tab').forEach((btn) => {
        const active = btn.dataset.tab === state.tab;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    $('tab-leads').classList.toggle('is-hidden', state.tab !== 'leads');
    $('tab-pilots').classList.toggle('is-hidden', state.tab !== 'pilots');
    $('tab-analytics').classList.toggle('is-hidden', state.tab !== 'analytics');

    document.querySelectorAll('#leads-status-filters .founder-chip').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.status === state.leads.status);
    });
    document.querySelectorAll('#analytics-period-filters .founder-chip').forEach((btn) => {
        btn.classList.toggle('is-active', Number(btn.dataset.days) === state.analytics.days);
    });
}

async function loadCurrentTab() {
    if (state.tab === 'leads') return loadLeads();
    if (state.tab === 'pilots') return loadPilots();
    return loadAnalytics();
}

// ---------- Tab 1: Leads ----------

async function loadLeads() {
    const tbody = $('leads-tbody');
    tbody.innerHTML = '<tr><td colspan="6" class="founder-empty">Загрузка заявок...</td></tr>';
    try {
        const res = await callFounderApi({
            action: 'list_leads',
            status: state.leads.status,
            search: state.leads.search,
            linked: 'all',
            page: state.leads.page,
            page_size: state.leads.pageSize,
        });
        state.leads.items = Array.isArray(res.items) ? res.items : [];
        state.leads.total = Number(res.total || 0);
        state.leads.totalPages = Number(res.total_pages || 1);
        state.leads.counts = res.counts || null;
        renderLeadsCounts();
        renderLeadsTable();
    } catch (err) {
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
                <tr class="founder-row-clickable" data-lead-id="${escapeHtml(lead.id)}">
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

    $('leads-page-info').textContent = `Страница ${state.leads.page} из ${state.leads.totalPages} (всего ${state.leads.total})`;
    $('leads-prev-btn').disabled = state.leads.page <= 1;
    $('leads-next-btn').disabled = state.leads.page >= state.leads.totalPages;
}

// ---------- Tab 2: Pilots ----------

async function loadPilots() {
    const tbody = $('pilots-tbody');
    tbody.innerHTML = '<tr><td colspan="8" class="founder-empty">Загрузка пилотов...</td></tr>';
    try {
        const res = await callFounderApi({
            action: 'list_leads',
            status: state.pilots.status,
            search: state.pilots.search,
            linked: 'linked',
            page: state.pilots.page,
            page_size: state.pilots.pageSize,
        });
        state.pilots.items = Array.isArray(res.items) ? res.items : [];
        state.pilots.total = Number(res.total || 0);
        state.pilots.totalPages = Number(res.total_pages || 1);
        renderPilotsTable();
    } catch (err) {
        await handleApiError(err, null);
        tbody.innerHTML = `<tr><td colspan="8" class="founder-empty">Не удалось загрузить пилоты (${escapeHtml(err.message)})</td></tr>`;
    }
}

function renderPilotsTable() {
    const tbody = $('pilots-tbody');
    const items = state.pilots.items;

    if (!items.length) {
        tbody.innerHTML = '<tr><td colspan="8" class="founder-empty">Привязанных пилотных магазинов пока нет. Откройте любую заявку во вкладке «Заявки» и свяжите её с магазином вручную.</td></tr>';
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
                <tr class="founder-row-clickable" data-lead-id="${escapeHtml(lead.id)}">
                    <td>
                        <div class="founder-cell-primary">${escapeHtml(p.shop_name || lead.shop_name)}</div>
                        <div class="founder-cell-secondary">Заявка: ${escapeHtml(lead.shop_name)} (${escapeHtml(lead.email)})</div>
                    </td>
                    <td>${renderStatusBadge(lead.status)}</td>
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

    $('pilots-page-info').textContent = `Страница ${state.pilots.page} из ${state.pilots.totalPages} (всего ${state.pilots.total})`;
    $('pilots-prev-btn').disabled = state.pilots.page <= 1;
    $('pilots-next-btn').disabled = state.pilots.page >= state.pilots.totalPages;
}

// ---------- Tab 3: Analytics ----------

async function loadAnalytics() {
    const container = $('analytics-content');
    container.innerHTML = '<div class="founder-panel"><div class="founder-empty">Загрузка аналитики...</div></div>';
    try {
        const res = await callFounderApi({
            action: 'analytics',
            days: state.analytics.days,
        });
        state.analytics.data = res.analytics;
        renderAnalytics(res.analytics);
    } catch (err) {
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
            <span><span class="founder-legend-dot" style="background:var(--f-primary)"></span>Заявки (/repair-shops)</span>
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
    if (!a) return;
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
        <div class="founder-kpi-grid">
            <div class="founder-kpi">
                <div class="founder-kpi-label">Заявки за период</div>
                <div class="founder-kpi-value">${f.total_leads ?? 0}</div>
            </div>
            <div class="founder-kpi">
                <div class="founder-kpi-label">С прайс-листом</div>
                <div class="founder-kpi-value">${f.with_pricelist ?? 0}</div>
            </div>
            <div class="founder-kpi">
                <div class="founder-kpi-label">Привязано к магазину</div>
                <div class="founder-kpi-value">${ps.linked_pilots_count ?? 0}</div>
            </div>
            <div class="founder-kpi">
                <div class="founder-kpi-label">Активированы (5+ за 7д)</div>
                <div class="founder-kpi-value">${ps.activated_count ?? 0} / ${ps.activated_target ?? 3}</div>
            </div>
            <div class="founder-kpi">
                <div class="founder-kpi-label">Повторяемость (2-я нед.)</div>
                <div class="founder-kpi-value">${ps.week2_repeat_count ?? 0} / ${ps.week2_repeat_target ?? 2}</div>
            </div>
            <div class="founder-kpi">
                <div class="founder-kpi-label">Чеков у пилотов</div>
                <div class="founder-kpi-value">${ps.total_pilot_receipts ?? 0}</div>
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
                                <td>${ps.activated_count ?? 0} из ${ps.linked_pilots_count ?? 0} точек с 5+ выдачами за первые 7 дней</td>
                                <td>3 точки по 5 и более выдач</td>
                            </tr>
                            <tr>
                                <td class="founder-cell-primary">Повторяемость (2-я неделя)</td>
                                <td>${ps.week2_repeat_count ?? 0} из ${ps.linked_pilots_count ?? 0} точек (10+ выдач в 3+ разные даты)</td>
                                <td>Минимум 2 из 3 точек, каждая >=50% при >=10 выдачах в >=3 даты</td>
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

        <div class="founder-section founder-analytics-split">
            <div class="founder-chart-box">
                <h2 class="founder-section-title">Динамика по дням</h2>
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
}

// ---------- Lead / Pilot Detail Drawer ----------

async function openLeadDrawer(leadId) {
    $('lead-drawer-backdrop').classList.remove('is-hidden');
    $('drawer-title').textContent = 'Загрузка...';
    $('drawer-body').innerHTML = '<div class="founder-empty">Загрузка карточки...</div>';

    try {
        const res = await callFounderApi({ action: 'get_lead', lead_id: leadId });
        state.activeLead = res.lead;
        renderLeadDrawer(res.lead);
    } catch (err) {
        await handleApiError(err, $('drawer-body'));
    }
}

function closeDrawer() {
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
            <dd><a href="mailto:${encodeURIComponent(lead.email)}">${escapeHtml(lead.email)}</a></dd>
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
            <p id="drawer-save-msg" class="founder-error" role="status"></p>
            <button type="submit" id="drawer-save-btn" class="founder-btn founder-btn--primary">Сохранить изменения</button>
        </form>

        <div class="founder-divider"></div>

        <div>
            <h3 class="founder-block-title">Связь с магазином (только вручную)</h3>
            ${linkedBlock}
        </div>
    `;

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
    const btn = $('drawer-download-pricelist');
    if (btn) btn.disabled = true;
    try {
        const res = await callFounderApi({
            action: 'pricelist_download_url',
            lead_id: leadId,
        });
        if (res?.url) {
            window.open(res.url, '_blank', 'noopener,noreferrer');
        }
    } catch (err) {
        await handleApiError(err, null);
        const msg = $('drawer-save-msg');
        if (msg) msg.textContent = `Не удалось получить ссылку: ${err.message}`;
    } finally {
        if (btn) btn.disabled = false;
    }
}

async function saveLeadChanges(e, leadId) {
    e.preventDefault();
    const btn = $('drawer-save-btn');
    const msg = $('drawer-save-msg');
    btn.disabled = true;
    msg.textContent = '';

    try {
        const res = await callFounderApi({
            action: 'update_lead',
            lead_id: leadId,
            status: $('drawer-status').value,
            founder_notes: $('drawer-founder-notes').value,
        });
        state.activeLead = res.lead;
        renderLeadDrawer(res.lead);
        await loadCurrentTab();
    } catch (err) {
        await handleApiError(err, null);
        msg.textContent = `Ошибка сохранения: ${err.message}`;
    } finally {
        btn.disabled = false;
    }
}

async function searchShopsForDrawer(leadId) {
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
        await handleApiError(err, null);
        box.innerHTML = `<div class="founder-error">Ошибка поиска: ${escapeHtml(err.message)}</div>`;
    }
}

async function linkShopToLead(leadId, shopId) {
    try {
        const res = await callFounderApi({
            action: 'update_lead',
            lead_id: leadId,
            linked_shop_id: shopId,
        });
        state.activeLead = res.lead;
        renderLeadDrawer(res.lead);
        await loadCurrentTab();
    } catch (err) {
        await handleApiError(err, null);
        const msg = $('drawer-save-msg');
        if (msg) msg.textContent = `Ошибка привязки: ${err.message}`;
    }
}

// ---------- Event Wiring ----------

function bindEvents() {
    $('founder-login-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const username = $('founder-username').value.trim();
        const password = $('founder-password').value;
        const errEl = $('founder-login-error');
        const btn = $('founder-login-btn');
        errEl.textContent = '';

        if (!username || !password) {
            errEl.textContent = 'Введите имя пользователя и пароль.';
            return;
        }

        const captchaToken = getFreshTurnstileToken();
        if (!captchaToken) {
            errEl.textContent = state.turnstileError
                ? 'Не удалось загрузить проверку безопасности. Нажмите «Повторить».'
                : 'Подтвердите проверку безопасности и попробуйте снова.';
            return;
        }

        btn.disabled = true;
        try {
            await founderLoginWithUsername(username, password, captchaToken);
            $('founder-password').value = '';
            await verifySessionWithServer();
        } catch (err) {
            if (err?.code === 'captcha_failed') {
                errEl.textContent = 'Проверка безопасности не пройдена. Повторите попытку.';
            } else if (err?.code === 'rate_limited' || err?.status === 429) {
                errEl.textContent = 'Слишком много попыток входа. Попробуйте через 15 минут.';
            } else if (err?.code === 'founder_auth_not_configured') {
                errEl.textContent = 'Вход в кабинет основателя не настроен на сервере.';
            } else if (err?.status === 401 || err?.code === 'invalid_credentials') {
                errEl.textContent = 'Неверное имя пользователя или пароль.';
            } else {
                errEl.textContent = 'Ошибка соединения при входе.';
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
        errEl.textContent = '';

        if (!/^\d{6}$/.test(code)) {
            errEl.textContent = 'Введите 6-значный код.';
            return;
        }

        btn.disabled = true;
        try {
            await verifyFounderTotp(code);
            $('founder-totp-code').value = '';
            await verifySessionWithServer();
        } catch (err) {
            if (err?.code === 'rate_limited' || err?.status === 429) {
                errEl.textContent = 'Слишком много попыток проверки кода. Попробуйте через 15 минут.';
            } else if (err?.code === 'mfa_required' && err?.payload?.mfa_configured === false) {
                promptTotpStep(false);
            } else if (err?.status === 401 || err?.code === 'invalid_totp_code') {
                errEl.textContent = 'Неверный код TOTP. Попробуйте ещё раз.';
                $('founder-totp-code').value = '';
                $('founder-totp-code').focus();
            } else {
                errEl.textContent = 'Ошибка проверки кода. Попробуйте ещё раз.';
            }
        } finally {
            btn.disabled = false;
        }
    });

    $('founder-totp-cancel').addEventListener('click', () => handleSignOut(''));
    $('founder-blocked-cancel').addEventListener('click', () => handleSignOut(''));
    $('founder-logout-btn').addEventListener('click', () => handleSignOut(''));

    $('founder-theme-btn').addEventListener('click', () => {
        const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
        const next = isDark ? 'light' : 'dark';
        document.documentElement.setAttribute('data-theme', next);
        try { localStorage.setItem('valuon-theme', next); } catch (_) { /* ignore */ }
    });

    document.querySelectorAll('.founder-tab').forEach((btn) => {
        btn.addEventListener('click', () => {
            state.tab = btn.dataset.tab;
            applyTabUi();
            syncUrl();
            loadCurrentTab();
        });
    });

    // Leads filters & pagination
    let leadsSearchTimer = null;
    $('leads-search').addEventListener('input', (e) => {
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
    let pilotsSearchTimer = null;
    $('pilots-search').addEventListener('input', (e) => {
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
            document.querySelectorAll('#pilots-status-filters .founder-chip').forEach((c) => {
                c.classList.toggle('is-active', c.dataset.status === state.pilots.status);
            });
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

    $('pilots-tbody').addEventListener('click', (e) => {
        const tr = e.target.closest('tr[data-lead-id]');
        if (tr?.dataset.leadId) openLeadDrawer(tr.dataset.leadId);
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
        if (e.key === 'Escape' && !$('lead-drawer-backdrop').classList.contains('is-hidden')) {
            closeDrawer();
        }
    });
}

async function boot() {
    bindEvents();
    const { data } = await founderSupabase.auth.getSession();
    if (!data?.session?.access_token) {
        showAuthStep('login');
        return;
    }
    await verifySessionWithServer();
}

boot();
