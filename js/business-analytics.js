import { escapeHtml, logError } from './security.js?v=202612290936';
import { haptic } from './ui-effects.js?v=202612290936';

export function createPanel({
    panelState, getAnalyticsRefDate, activeAnalytics, getActiveAnalyticsReceipts, isReceiptClosed,
    getNetReceiptRevenue, calcLineRefundAmount, bizLang, bizT, navigateAnalyticsOffset,
    switchActiveLocation, filterReceiptsByStaff,
}) {
    let receiptsChartInstance = null;
    let revenueChartInstance = null;
    let unifiedChartInstance = null;
    let activeAnalyticsMetric = 'revenue';
    let chartLibPromise = null;

    const crosshairPlugin = {
        id: 'crosshair',
        afterDraw: function (chart) {
            const active = chart.tooltip?._active?.[0];
            if (!active) return;
            const ctx = chart.ctx;
            const chartArea = chart.chartArea;
            const x = active.element.x;
            if (x < chartArea.left || x > chartArea.right) return;
            ctx.save();
            ctx.beginPath();
            ctx.setLineDash([4, 4]);
            ctx.strokeStyle = 'rgba(148, 163, 184, 0.4)';
            ctx.lineWidth = 1;
            ctx.moveTo(x, chartArea.top);
            ctx.lineTo(x, chartArea.bottom);
            ctx.stroke();
            ctx.restore();
        }
    };

    function getMonday(date) {
        const d = new Date(date);
        const day = d.getDay();
        const diff = d.getDate() - day + (day === 0 ? -6 : 1);
        d.setDate(diff);
        d.setHours(0, 0, 0, 0);
        return d;
    }

    function getCalendarPeriod(period, now) {
        const d = new Date(now);
        if (period === 'week') {
            const mon = getMonday(d);
            const sun = new Date(mon);
            sun.setDate(sun.getDate() + 6);
            const prevMon = new Date(mon);
            prevMon.setDate(prevMon.getDate() - 7);
            const prevSun = new Date(prevMon);
            prevSun.setDate(prevSun.getDate() + 6);
            return { currentStart: mon, currentEnd: sun, previousStart: prevMon, previousEnd: prevSun };
        }
        if (period === 'month') {
            const year = d.getFullYear();
            const month = d.getMonth();
            const curStart = new Date(year, month, 1);
            const curEnd = new Date(year, month + 1, 0);
            const prevMonth = month === 0 ? 11 : month - 1;
            const prevYear = month === 0 ? year - 1 : year;
            const prevStart = new Date(prevYear, prevMonth, 1);
            const prevEnd = new Date(prevYear, prevMonth + 1, 0);
            return { currentStart: curStart, currentEnd: curEnd, previousStart: prevStart, previousEnd: prevEnd };
        }
        const year = d.getFullYear();
        return {
            currentStart: new Date(year, 0, 1),
            currentEnd: new Date(year, 11, 31),
            previousStart: new Date(year - 1, 0, 1),
            previousEnd: new Date(year - 1, 11, 31),
        };
    }

    function buildDayMap(startDate, endDate, lang) {
        const groups = {};
        const daysMap = {};
        const cur = new Date(startDate);
        while (cur <= endDate) {
            const y = cur.getFullYear();
            const m = String(cur.getMonth() + 1).padStart(2, '0');
            const dd = String(cur.getDate()).padStart(2, '0');
            const key = `${y}-${m}-${dd}`;
            const label = cur.toLocaleDateString((window.getValuonLocale ? window.getValuonLocale(lang) : (lang === 'ru' ? 'ru-RU' : 'en-US')), {
                day: 'numeric', month: 'short'
            });
            groups[key] = { label, count: 0, total: 0 };
            daysMap[key] = true;
            cur.setDate(cur.getDate() + 1);
        }
        return { groups, daysMap };
    }

    function toLocalDateParts(rawDate) {
        if (!rawDate) return null;
        const str = String(rawDate).trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
            const [y, m, d] = str.split('-').map(Number);
            return { y, m, d };
        }
        const dt = new Date(str);
        if (Number.isNaN(dt.getTime())) return null;
        return { y: dt.getFullYear(), m: dt.getMonth() + 1, d: dt.getDate() };
    }

    function toLocalBucketKey(rawDate, mode) {
        const p = toLocalDateParts(rawDate);
        if (!p) return null;
        const mm = String(p.m).padStart(2, '0');
        if (mode === 'month') return `${p.y}-${mm}`;
        const dd = String(p.d).padStart(2, '0');
        return `${p.y}-${mm}-${dd}`;
    }

    function buildMonthMap(year, lang) {
        const groups = {};
        const keysMap = {};
        const locale = (window.getValuonLocale ? window.getValuonLocale(lang) : (lang === 'ru' ? 'ru-RU' : 'en-US'));
        for (let m = 0; m < 12; m++) {
            const d = new Date(year, m, 1);
            const key = `${year}-${String(m + 1).padStart(2, '0')}`;
            const label = d.toLocaleDateString(locale, { month: 'short' });
            groups[key] = { label, count: 0, total: 0 };
            keysMap[key] = true;
        }
        return { groups, daysMap: keysMap };
    }

    function fillReceiptCounts(receipts, groups, daysMap, mode = 'day') {
        receipts.forEach(r => {
            if (!r.purchase_date || isReceiptClosed(r)) return;
            const key = toLocalBucketKey(r.purchase_date, mode);
            if (key && daysMap[key]) {
                groups[key].count++;
            }
        });
    }

    function fillRevenueTotals(receipts, groups, daysMap, mode = 'day') {
        receipts.forEach(r => {
            if (!r.purchase_date || isReceiptClosed(r)) return;
            const key = toLocalBucketKey(r.purchase_date, mode);
            if (key && daysMap[key]) {
                const net = getNetReceiptRevenue(r);
                if (Number.isFinite(net)) {
                    groups[key].total += net;
                }
            }
        });
    }

    function extractSeries(groups, field) {
        const labels = [];
        const data = [];
        const sortedKeys = Object.keys(groups).sort();
        sortedKeys.forEach(k => {
            labels.push(groups[k].label);
            const g = groups[k];
            data.push(field === 'revenue' ? parseFloat(g.total.toFixed(2)) : g.count);
        });
        return { labels, data };
    }

    function formatCompactCurrency(value) {
        const amount = Number.isFinite(value) ? value : 0;
        const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
        const code = panelState.currentShop?.currency || 'EUR';
        try {
            return new Intl.NumberFormat((window.getValuonLocale ? window.getValuonLocale(lang) : (lang === 'ru' ? 'ru-RU' : 'en-US')), {
                style: 'currency', currency: code, notation: 'compact', maximumFractionDigits: 1
            }).format(amount);
        } catch (e) {
            return window.formatCurrency(amount, code, lang);
        }
    }

    function computeChange(currentData, previousData) {
        const curSum = currentData.reduce((s, v) => s + (v || 0), 0);
        const prevSum = previousData.reduce((s, v) => s + (v || 0), 0);
        const abs = curSum - prevSum;
        const pct = prevSum > 0 ? ((curSum - prevSum) / prevSum) * 100 : (curSum > 0 ? 100 : 0);
        return { absolute: parseFloat(abs.toFixed(2)), percent: parseFloat(pct.toFixed(1)) };
    }

    function updateChangeBadge(badgeId, change) {
        const badge = document.getElementById(badgeId);
        if (!badge) return;
        const abs = change.absolute;
        const pct = change.percent;
        if (abs === 0 && pct === 0) {
            badge.textContent = '—';
            badge.className = 'chart-change-badge';
            return;
        }
        const arrow = abs >= 0 ? '▲' : '▼';
        const cls = abs >= 0 ? 'up' : 'down';
        badge.textContent = `${arrow} ${pct >= 0 ? '+' : ''}${pct}%`;
        badge.className = `chart-change-badge ${cls}`;
    }

    function updatePeriodLabel(elementId, period) {
        const el = document.getElementById(elementId);
        if (!el) return;
        const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
        const refDate = getAnalyticsRefDate(period, panelState.chartPeriodOffset);
        const cal = getCalendarPeriod(period, refDate);
        const fmt = { day: 'numeric', month: 'short' };
        const loc = (window.getValuonLocale ? window.getValuonLocale(lang) : (lang === 'ru' ? 'ru-RU' : 'en-US'));
        const start = cal.currentStart.toLocaleDateString(loc, fmt);
        const end = cal.currentEnd.toLocaleDateString(loc, fmt);
        const year = cal.currentEnd.getFullYear();
        el.textContent = `${start} — ${end} ${year}`;

        const nextBtn = document.getElementById('analytics-next-btn');
        const todayBtn = document.getElementById('analytics-today-btn');
        if (nextBtn) nextBtn.disabled = panelState.chartPeriodOffset >= 0;
        if (todayBtn) {
            todayBtn.classList.toggle('is-hidden', panelState.chartPeriodOffset >= 0);
            todayBtn.textContent = window.t('filter_period_today');
        }
    }

    function getChartColors(isDark) {
        return {
            gridColor: isDark ? 'rgba(255,255,255,0.055)' : 'rgba(15,23,42,0.055)',
            textColor: isDark ? '#7b8494' : '#64748b',
            tooltipBg: isDark ? '#0f1117' : '#ffffff',
            tooltipTitle: isDark ? '#f3f4f6' : '#0f172a',
            tooltipBody: isDark ? '#cbd5e1' : '#475569',
            tooltipBorder: isDark ? 'rgba(255,255,255,0.14)' : 'rgba(15,23,42,0.12)',
        };
    }

    function getPeriodCompareLabel(period, lang) {
        const isRu = lang === 'ru';
        if (period === 'week') return window.t('ui_vs_prev_week');
        if (period === 'year') return window.t('ui_vs_prev_year');
        return window.t('ui_vs_prev_month');
    }

    function createHeaderScrubPlugin(totalElId, subElId, defaultTotalText, defaultSubText, formatVal) {
        let lastIdx = -1;
        return {
            id: 'headerScrub_' + totalElId,
            afterDraw(chart) {
                const active = chart.tooltip?._active?.[0];
                const totalEl = document.getElementById(totalElId);
                const subEl = document.getElementById(subElId);
                if (!totalEl) return;
                if (active && typeof active.index === 'number') {
                    if (active.index === lastIdx) return;
                    lastIdx = active.index;
                    const rawVal = chart.data?.datasets?.[0]?.data?.[active.index];
                    const lbl = chart.data?.labels?.[active.index] || '';
                    totalEl.textContent = formatVal(Number(rawVal) || 0);
                    totalEl.classList.add('is-scrubbing');
                    if (subEl) {
                        subEl.textContent = String(lbl);
                        subEl.classList.add('is-scrubbing');
                    }
                } else if (lastIdx !== -1) {
                    lastIdx = -1;
                    totalEl.textContent = defaultTotalText;
                    totalEl.classList.remove('is-scrubbing');
                    if (subEl) {
                        subEl.textContent = defaultSubText;
                        subEl.classList.remove('is-scrubbing');
                    }
                }
            },
        };
    }

    function updateChartHeaderSummary(period, kind, totalVal, lang) {
        const totalEl = document.getElementById(kind === 'revenue' ? 'chart-total-revenue' : 'chart-total-receipts');
        const subEl = document.getElementById(kind === 'revenue' ? 'change-revenue-sub' : 'change-receipts-sub');
        if (totalEl) {
            totalEl.textContent = kind === 'revenue'
                ? window.formatCurrency(Number(totalVal) || 0, panelState.currentShop?.currency || 'EUR', lang)
                : String(Math.round(Number(totalVal) || 0));
        }
        if (subEl) {
            subEl.textContent = getPeriodCompareLabel(period, lang);
        }
    }

    function getChartContext(canvasId, wrapperSelector) {
        let wrapper = document.querySelector(wrapperSelector);
        if (!wrapper) return null;
        let canvas = document.getElementById(canvasId);
        if (!canvas || !wrapper.contains(canvas)) {
            wrapper.innerHTML = `<canvas id="${canvasId}"></canvas>`;
        }
        canvas = document.getElementById(canvasId);
        wrapper = canvas.parentElement;
        return { canvas, wrapper, ctx: canvas.getContext('2d') };
    }

    function showChartEmpty(canvasId, wrapperSelector, chartInstanceRef, emptyText, period) {
        const ref = chartInstanceRef();
        if (ref) { ref.destroy(); }
        const wrapper = document.querySelector(wrapperSelector);
        if (!wrapper) return;
        const lang = (window.getValuonLang ? window.getValuonLang() : (window.businessCurrentLang || 'en'));
        const isRu = lang === 'ru';
        const nextPeriod = period === 'week' ? 'month' : (period === 'month' ? 'year' : null);
        const switchLabel = nextPeriod === 'month'
            ? (window.t('ui_view_this_month'))
            : nextPeriod === 'year'
                ? (window.t('ui_view_this_year'))
                : '';
        const switchBtnHtml = nextPeriod
            ? `<button type="button" class="chart-empty-switch-btn" data-switch-period="${nextPeriod}">${escapeHtml(switchLabel)}</button>`
            : '';
        const emptyHtml = `<div class="chart-empty"><span class="chart-empty-text">${escapeHtml(emptyText)}</span>${switchBtnHtml}</div>`;

        const canvas = document.getElementById(canvasId);
        let targetEl = wrapper;
        if (canvas && wrapper.contains(canvas) && canvas.parentElement?.classList.contains('chart-wrapper')) {
            targetEl = canvas.parentElement;
        }
        targetEl.innerHTML = emptyHtml;
        targetEl.querySelector('[data-switch-period]')?.addEventListener('click', (e) => {
            const targetPeriod = e.currentTarget.dataset.switchPeriod;
            document.querySelector(`.chart-period-btn[data-period="${targetPeriod}"]`)?.click();
        });
    }

    function aggregateDualPeriod(field, receipts, period) {
        const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
        const now = getAnalyticsRefDate(period, panelState.chartPeriodOffset);
        const cal = getCalendarPeriod(period, now);
        const isYear = period === 'year';

        const serverAnalytics = activeAnalytics(period);
        if (serverAnalytics && typeof serverAnalytics === 'object') {
            const cur = isYear
                ? buildMonthMap(now.getFullYear(), lang)
                : buildDayMap(cal.currentStart, cal.currentEnd, lang);

            const buckets = serverAnalytics.buckets || {};
            Object.keys(buckets).forEach(key => {
                if (cur.groups[key]) {
                    const b = buckets[key] || {};
                    cur.groups[key].count = Number(b.count) || 0;
                    cur.groups[key].total = Number(b.total) || 0;
                }
            });

            const curSeries = extractSeries(cur.groups, field);
            const curSum = curSeries.data.reduce((s, v) => s + (v || 0), 0);
            const prevSum = field === 'revenue'
                ? (Number(serverAnalytics.prev_total) || 0)
                : (Number(serverAnalytics.prev_count) || 0);
            const abs = curSum - prevSum;
            const pct = prevSum > 0 ? ((curSum - prevSum) / prevSum) * 100 : (curSum > 0 ? 100 : 0);
            const change = {
                absolute: parseFloat(abs.toFixed(2)),
                percent: parseFloat(pct.toFixed(1)),
            };
            let prevSeriesData = null;
            const prevMap = isYear
                ? buildMonthMap(now.getFullYear() - 1, lang)
                : buildDayMap(cal.previousStart, cal.previousEnd, lang);
            for (const [key, bucket] of Object.entries(serverAnalytics.prev_buckets)) {
                if (prevMap.groups[key]) Object.assign(prevMap.groups[key], bucket);
            }
            const previous = extractSeries(prevMap.groups, field).data;
            if (previous.some(value => value > 0)) prevSeriesData = previous;
            return { labels: curSeries.labels, data: curSeries.data, prevData: prevSeriesData, change };
        }

        if (!receipts || receipts.length === 0) {
            return { labels: [], data: [], change: { absolute: 0, percent: 0 } };
        }

        const cur = isYear
            ? buildMonthMap(now.getFullYear(), lang)
            : buildDayMap(cal.currentStart, cal.currentEnd, lang);
        const prev = isYear
            ? buildMonthMap(now.getFullYear() - 1, lang)
            : buildDayMap(cal.previousStart, cal.previousEnd, lang);

        const bucketMode = isYear ? 'month' : 'day';
        const fillFn = field === 'revenue' ? fillRevenueTotals : fillReceiptCounts;
        fillFn(receipts, cur.groups, cur.daysMap, bucketMode);
        fillFn(receipts, prev.groups, prev.daysMap, bucketMode);

        const curSeries = extractSeries(cur.groups, field);
        const prevSeries = extractSeries(prev.groups, field);

        let limit;
        if (panelState.chartPeriodOffset < 0) {
            limit = curSeries.data.length;
        } else if (isYear) {
            limit = Math.min(now.getMonth() + 1, curSeries.data.length);
        } else {
            const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
            const startUtc = Date.UTC(cal.currentStart.getFullYear(), cal.currentStart.getMonth(), cal.currentStart.getDate());
            const daysElapsed = Math.max(0, Math.round((todayUtc - startUtc) / 86400000) + 1);
            limit = Math.min(daysElapsed, curSeries.data.length);
        }
        const curData = limit > 0 ? curSeries.data.slice(0, limit) : [];
        const prevData = limit > 0 ? prevSeries.data.slice(0, limit) : [];
        const change = computeChange(curData, prevData);

        return { labels: curSeries.labels, data: curSeries.data, prevData: prevSeries.data, change };
    }

    function buildReceiptChartDef(aggregated, t, lang, colors, period) {
        const opts = buildCommonChartOptions(period, colors, t, lang);
        const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        opts.animation = reducedMotion
            ? false
            : {
                duration: 540,
                easing: 'easeOutQuart',
                delay: (ctx) => (ctx.type === 'data' && ctx.mode === 'default' ? Math.min(ctx.dataIndex * 28, 280) : 0),
            };
        opts.plugins.tooltip.callbacks = {
            label: function (context) {
                const val = context.parsed.y;
                const label = t.chart_label_receipts || (lang !== 'ru' ? 'Sales' : 'Продажи');
                return label + ': ' + (Number.isFinite(val) ? val : '0');
            }
        };
        const periodSum = aggregated.data.reduce((s, v) => s + (Number(v) || 0), 0);
        const defaultTotalText = String(Math.round(periodSum));
        const defaultSubText = getPeriodCompareLabel(period, lang);
        const scrubPlugin = createHeaderScrubPlugin(
            'chart-total-receipts',
            'change-receipts-sub',
            defaultTotalText,
            defaultSubText,
            (v) => String(Math.round(v))
        );
        return {
            type: 'bar',
            data: {
                labels: aggregated.labels,
                datasets: [{
                    label: t.chart_label_receipts || (lang !== 'ru' ? 'Sales count' : 'Количество продаж'),
                    data: aggregated.data,
                    backgroundColor: function (context) {
                        const chart = context.chart;
                        const { ctx, chartArea } = chart;
                        if (!chartArea) return 'rgba(59, 130, 246, 0.72)';
                        const grad = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
                        grad.addColorStop(0, 'rgba(96, 165, 250, 0.88)');
                        grad.addColorStop(1, 'rgba(59, 130, 246, 0.42)');
                        return grad;
                    },
                    hoverBackgroundColor: 'rgba(59, 130, 246, 0.96)',
                    borderWidth: 0,
                    borderSkipped: false,
                    borderRadius: 6,
                    maxBarThickness: 18,
                    barPercentage: 0.55,
                    categoryPercentage: 0.72,
                }]
            },
            options: opts,
            plugins: [crosshairPlugin, scrubPlugin]
        };
    }

    function buildRevenueChartDef(aggregated, t, lang, colors, period, isDark) {
        const opts = buildCommonChartOptions(period, colors, t, lang);
        opts.scales.y.ticks.callback = function (v) { return formatCompactCurrency(v); };
        opts.plugins.tooltip.callbacks = {
            label: function (context) {
                const val = context.parsed.y;
                const formatted = window.formatCurrency(Number.isFinite(val) ? val : 0, panelState.currentShop?.currency || 'EUR', lang);
                return `${context.dataset.label}: ${formatted}`;
            }
        };

        const datasets = [{
            label: t.revenue_chart_label || (lang !== 'ru' ? 'Revenue' : 'Выручка'),
            data: aggregated.data,
            borderColor: '#10b981',
            backgroundColor: function (context) {
                const chart = context.chart;
                const { ctx, chartArea } = chart;
                if (!chartArea) return 'rgba(16, 185, 129, 0.15)';
                const gradient = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
                gradient.addColorStop(0, 'rgba(16, 185, 129, 0.28)');
                gradient.addColorStop(1, 'rgba(16, 185, 129, 0.0)');
                return gradient;
            },
            borderWidth: 2.2,
            pointRadius: 0,
            pointHoverRadius: 5.5,
            pointHitRadius: 18,
            pointBackgroundColor: '#10b981',
            pointBorderColor: isDark ? '#111317' : '#ffffff',
            pointBorderWidth: 2.5,
            cubicInterpolationMode: 'monotone',
            tension: 0.32,
            fill: true,
        }];

        if (Array.isArray(aggregated.prevData) && aggregated.prevData.length === aggregated.data.length && aggregated.prevData.some(v => v > 0)) {
            datasets.push({
                label: window.t('ui_previous_period'),
                data: aggregated.prevData,
                borderColor: isDark ? 'rgba(148, 163, 184, 0.34)' : 'rgba(100, 116, 139, 0.32)',
                borderDash: [4, 4],
                borderWidth: 1.5,
                pointRadius: 0,
                pointHoverRadius: 3.5,
                pointHitRadius: 14,
                pointBackgroundColor: isDark ? '#94a3b8' : '#64748b',
                pointBorderWidth: 0,
                cubicInterpolationMode: 'monotone',
                tension: 0.32,
                fill: false,
            });
        }

        const currency = panelState.currentShop?.currency || 'EUR';
        const periodRevSum = aggregated.data.reduce((s, v) => s + (Number(v) || 0), 0);
        const defaultTotalText = window.formatCurrency(periodRevSum, currency, lang);
        const defaultSubText = getPeriodCompareLabel(period, lang);
        const scrubPlugin = createHeaderScrubPlugin(
            'chart-total-revenue',
            'change-revenue-sub',
            defaultTotalText,
            defaultSubText,
            (v) => window.formatCurrency(v, currency, lang)
        );

        return {
            type: 'line',
            data: { labels: aggregated.labels, datasets },
            options: opts,
            plugins: [{
                id: 'revenueFill',
                beforeDraw: function (chart) {
                    const ctx = chart.ctx;
                    const chartArea = chart.chartArea;
                    if (!chartArea) return;
                    const gradient = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
                    gradient.addColorStop(0, 'rgba(16, 185, 129, 0.32)');
                    gradient.addColorStop(1, 'rgba(16, 185, 129, 0.0)');
                    chart.data.datasets[0].backgroundColor = gradient;
                }
            }, crosshairPlugin, scrubPlugin]
        };
    }

    function buildCommonChartOptions(period, colors, t, lang) {
        return {
            responsive: true,
            maintainAspectRatio: false,
            animation: { duration: 600, easing: 'easeOutQuart' },
            interaction: { mode: 'index', axis: 'x', intersect: false },
            plugins: {
                legend: { display: false },
                tooltip: {
                    enabled: true,
                    backgroundColor: colors.tooltipBg,
                    titleColor: colors.tooltipTitle,
                    bodyColor: colors.tooltipBody,
                    borderColor: colors.tooltipBorder,
                    borderWidth: 1,
                    cornerRadius: 10,
                    padding: 11,
                    titleFont: { weight: '600', size: 12 },
                    bodyFont: { size: 12.5, weight: '600' },
                    displayColors: true,
                    boxPadding: 5,
                },
            },
            scales: {
                x: {
                    border: { display: false },
                    grid: { display: false },
                    ticks: {
                        color: colors.textColor,
                        font: { size: 11 },
                        maxRotation: 0,
                        autoSkip: true,
                        maxTicksLimit: period === 'year' ? 12 : (period === 'week' ? 7 : 8),
                    },
                },
                y: {
                    beginAtZero: true,
                    border: { display: false },
                    grid: { color: colors.gridColor },
                    ticks: {
                        color: colors.textColor,
                        font: { size: 11 },
                        maxTicksLimit: 5,
                        padding: 8,
                    },
                },
            },
        };
    }

    function renderReceiptChart(period) {
        if (!window.Chart) return;
        const isDark = document.documentElement.getAttribute('data-theme') === 'dark';

        const context = getChartContext('receipts-chart', '.chart-box:first-child .chart-wrapper');
        if (!context) return;

        const lang = (window.getValuonLang ? window.getValuonLang() : (window.businessCurrentLang || 'en'));
        const bt = window.businessTranslations || {};
        const t = bt[lang] || bt.en || {};
        const colors = getChartColors(isDark);

        const aggregated = aggregateDualPeriod('count', getActiveAnalyticsReceipts(period), period);
        const periodSum = aggregated.data.reduce((s, v) => s + (Number(v) || 0), 0);
        updateChartHeaderSummary(period, 'count', periodSum, lang);
        const hasData = aggregated.data.some(v => v > 0);

        if (!hasData) {
            showChartEmpty('receipts-chart', '.chart-box:first-child .chart-wrapper',
                () => receiptsChartInstance, t['chart_empty_' + period] || t.chart_empty || (lang === 'ru' ? 'За этот период продаж не было' : 'No sales in this period'), period);
            receiptsChartInstance = null;
            updateChangeBadge('change-receipts', aggregated.change);
            return;
        }

        if (receiptsChartInstance) { receiptsChartInstance.destroy(); receiptsChartInstance = null; }

        const chartDef = buildReceiptChartDef(aggregated, t, lang, colors, period);
        chartDef.options.scales.y.ticks.stepSize = 1;
        chartDef.options.scales.y.ticks.precision = 0;

        try {
            receiptsChartInstance = new Chart(context.ctx, chartDef);
        } catch (e) {
            logError('biz:receiptsChart', e);
        }
        updateChangeBadge('change-receipts', aggregated.change);
    }

    function renderRevenueChart(period) {
        if (!window.Chart) return;
        const isDark = document.documentElement.getAttribute('data-theme') === 'dark';

        const context = getChartContext('revenue-chart', '.chart-box:last-child .chart-wrapper');
        if (!context) return;

        const lang = (window.getValuonLang ? window.getValuonLang() : (window.businessCurrentLang || 'en'));
        const bt = window.businessTranslations || {};
        const t = bt[lang] || bt.en || {};
        const colors = getChartColors(isDark);

        const aggregated = aggregateDualPeriod('revenue', getActiveAnalyticsReceipts(period), period);
        const periodRevSum = aggregated.data.reduce((s, v) => s + (Number(v) || 0), 0);
        updateChartHeaderSummary(period, 'revenue', periodRevSum, lang);
        const hasData = aggregated.data.some(v => v > 0);

        if (!hasData) {
            showChartEmpty('revenue-chart', '.chart-box:last-child .chart-wrapper',
                () => revenueChartInstance, t['chart_empty_' + period] || t.chart_empty || (lang === 'ru' ? 'За этот период выручки не было' : 'No revenue in this period'), period);
            revenueChartInstance = null;
            updateChangeBadge('change-revenue', aggregated.change);
            return;
        }

        if (revenueChartInstance) { revenueChartInstance.destroy(); revenueChartInstance = null; }

        const chartDef = buildRevenueChartDef(aggregated, t, lang, colors, period, isDark);
        try {
            revenueChartInstance = new Chart(context.ctx, chartDef);
        } catch (e) {
            logError('biz:revenueChart', e);
        }
        updateChangeBadge('change-revenue', aggregated.change);
    }

    function aggregateRefundsDualPeriod(period, serverAnalytics) {
        const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
        const now = getAnalyticsRefDate(period, panelState.chartPeriodOffset);
        const cal = getCalendarPeriod(period, now);
        const isYear = period === 'year';

        const cur = isYear
            ? buildMonthMap(now.getFullYear(), lang)
            : buildDayMap(cal.currentStart, cal.currentEnd, lang);
        const prev = isYear
            ? buildMonthMap(now.getFullYear() - 1, lang)
            : buildDayMap(cal.previousStart, cal.previousEnd, lang);
        const currentBuckets = serverAnalytics?.refund_buckets;
        const previousBuckets = serverAnalytics?.prev_refund_buckets;
        const available = Boolean(currentBuckets && previousBuckets);

        const fill = (buckets, { groups }) => {
            for (const [key, total] of Object.entries(buckets || {})) {
                const target = groups[key];
                if (target) target.total = Number(total) || 0;
            }
        };
        fill(currentBuckets, cur);
        fill(previousBuckets, prev);

        const curSeries = extractSeries(cur.groups, 'revenue');
        const prevSeries = extractSeries(prev.groups, 'revenue');
        const curSum = curSeries.data.reduce((sum, total) => sum + total, 0);
        const prevSum = prevSeries.data.reduce((sum, total) => sum + total, 0);
        const abs = curSum - prevSum;
        const pct = prevSum > 0 ? (abs / prevSum) * 100 : (curSum > 0 ? 100 : 0);

        return {
            available,
            labels: curSeries.labels,
            data: curSeries.data,
            prevData: prevSeries.data.some(value => value > 0) ? prevSeries.data : null,
            total: curSum,
            change: { absolute: Number(abs.toFixed(2)), percent: Number(pct.toFixed(1)) },
        };
    }

    function computeUnifiedAnalyticsMetrics(period) {
        const list = getActiveAnalyticsReceipts(period);
        const rev = aggregateDualPeriod('revenue', list, period);
        const cnt = aggregateDualPeriod('count', list, period);
        const serverAnalytics = activeAnalytics(period);
        const ref = aggregateRefundsDualPeriod(period, serverAnalytics);

        const revSum = rev.data.reduce((s, v) => s + (Number(v) || 0), 0);
        const cntSum = cnt.data.reduce((s, v) => s + (Number(v) || 0), 0);
        const avgTotal = cntSum > 0 ? revSum / cntSum : 0;

        const prevRevData = Array.isArray(rev.prevData) ? rev.prevData : [];
        const prevCntData = Array.isArray(cnt.prevData) ? cnt.prevData : [];
        const prevRevSum = (serverAnalytics && typeof serverAnalytics.prev_total === 'number')
            ? serverAnalytics.prev_total
            : prevRevData.reduce((s, v) => s + (Number(v) || 0), 0);
        const prevCntSum = (serverAnalytics && typeof serverAnalytics.prev_count === 'number')
            ? serverAnalytics.prev_count
            : prevCntData.reduce((s, v) => s + (Number(v) || 0), 0);
        const prevAvgTotal = prevCntSum > 0 ? prevRevSum / prevCntSum : 0;

        const avgData = rev.data.map((rVal, i) => {
            const cVal = Number(cnt.data[i]) || 0;
            return cVal > 0 ? parseFloat(((Number(rVal) || 0) / cVal).toFixed(2)) : 0;
        });
        const prevAvgRaw = prevRevData.length === rev.data.length && prevCntData.length === rev.data.length
            ? prevRevData.map((rVal, i) => {
                const cVal = Number(prevCntData[i]) || 0;
                return cVal > 0 ? parseFloat(((Number(rVal) || 0) / cVal).toFixed(2)) : 0;
            })
            : null;
        const prevAvgData = prevAvgRaw && prevAvgRaw.some((v) => v > 0) ? prevAvgRaw : null;
        const avgPct = prevAvgTotal > 0 ? ((avgTotal - prevAvgTotal) / prevAvgTotal) * 100 : (avgTotal > 0 ? 100 : 0);

        return {
            revenue: { ...rev, total: revSum },
            count: { ...cnt, total: cntSum },
            avg: {
                labels: rev.labels,
                data: avgData,
                prevData: prevAvgData,
                total: avgTotal,
                change: {
                    absolute: parseFloat((avgTotal - prevAvgTotal).toFixed(2)),
                    percent: parseFloat(avgPct.toFixed(1)),
                },
            },
            refunds: ref,
        };
    }

    function renderKpiSparkline(svgEl, series) {
        if (!svgEl) return;
        const vals = Array.isArray(series) ? series.map((v) => Math.max(0, Number(v) || 0)) : [];
        if (vals.length === 0) {
            svgEl.innerHTML = '';
            return;
        }
        const w = 96;
        const h = 22;
        const padY = 3;
        const max = Math.max(...vals, 0);
        if (max <= 0) {
            svgEl.innerHTML = `<line x1="0" y1="${h - padY}" x2="${w}" y2="${h - padY}" stroke="currentColor" stroke-width="1.2" stroke-dasharray="2 3" opacity="0.45" vector-effect="non-scaling-stroke" />`;
            return;
        }
        const n = vals.length;
        const stepX = n > 1 ? w / (n - 1) : 0;
        const pts = vals.map((v, i) => {
            const x = n > 1 ? +(i * stepX).toFixed(2) : w / 2;
            const y = +(h - padY - (v / max) * (h - padY * 2)).toFixed(2);
            return [x, y];
        });
        const pointsAttr = pts.map(([x, y]) => `${x},${y}`).join(' ');
        const [lastX, lastY] = pts[pts.length - 1];
        svgEl.innerHTML = `<polyline fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" points="${pointsAttr}" /><circle cx="${lastX}" cy="${lastY}" r="2.2" fill="currentColor" />`;
    }

    function updateUnifiedKpiStrip(metrics, period, lang) {
        const currency = panelState.currentShop?.currency || 'EUR';
        const subText = getPeriodCompareLabel(period, lang);
        const fmt = (v) => window.formatCurrency(Number(v) || 0, currency, lang);

        const setKpi = (key, formattedVal, change, series, invertGood = false) => {
            const valEl = document.getElementById(`kpi-val-${key}`);
            const subEl = document.getElementById(`kpi-sub-${key}`);
            if (valEl) valEl.textContent = formattedVal;
            if (subEl) subEl.textContent = subText;
            const badgeEl = document.getElementById(`kpi-delta-${key}`);
            if (badgeEl) {
                const abs = Number(change?.absolute) || 0;
                const pct = Number(change?.percent) || 0;
                badgeEl.classList.remove('up', 'down');
                if (abs === 0 && pct === 0) {
                    badgeEl.textContent = '—';
                } else {
                    const isUpTrend = pct > 0 || (pct === 0 && abs > 0);
                    const isGood = invertGood ? !isUpTrend : isUpTrend;
                    const arrow = isUpTrend ? '▲' : '▼';
                    badgeEl.textContent = `${arrow} ${pct >= 0 ? '+' : ''}${pct}%`;
                    badgeEl.classList.add(isGood ? 'up' : 'down');
                }
            }
            renderKpiSparkline(document.getElementById(`kpi-spark-${key}`), series);
        };

        setKpi('revenue', fmt(metrics.revenue.total), metrics.revenue.change, metrics.revenue.data, false);
        setKpi('count', String(Math.round(metrics.count.total)), metrics.count.change, metrics.count.data, false);
        setKpi('avg', fmt(metrics.avg.total), metrics.avg.change, metrics.avg.data, false);
        setKpi('refunds', metrics.refunds.available ? fmt(metrics.refunds.total) : '—', metrics.refunds.change, metrics.refunds.available ? metrics.refunds.data : [], true);
    }

    function renderUnifiedAnalyticsChart(period) {
        const lang = (window.getValuonLang ? window.getValuonLang() : (window.businessCurrentLang || 'en'));
        const bt = window.businessTranslations || {};
        const t = bt[lang] || bt.en || {};
        const metrics = computeUnifiedAnalyticsMetrics(period);
        updateUnifiedKpiStrip(metrics, period, lang);

        const activeData = metrics[activeAnalyticsMetric] || metrics.revenue;
        const metricMeta = {
            revenue: { color: '#10b981', rgba: '16, 185, 129', isCurrency: true, label: t.chart_sub_revenue || (lang === 'ru' ? 'Выручка' : 'Revenue') },
            count: { color: '#3b82f6', rgba: '59, 130, 246', isCurrency: false, label: t.chart_sub_receipts || (lang === 'ru' ? 'Продажи' : 'Sales') },
            avg: { color: '#8b5cf6', rgba: '139, 92, 246', isCurrency: true, label: t.avg_receipt_label || (lang === 'ru' ? 'Средний чек' : 'Avg Receipt') },
            refunds: { color: '#f59e0b', rgba: '245, 158, 11', isCurrency: true, label: t.ledger_summary_refunded || (lang === 'ru' ? 'Возвраты' : 'Refunded') },
        }[activeAnalyticsMetric] || { color: '#10b981', rgba: '16, 185, 129', isCurrency: true, label: 'Revenue' };

        const swatchEl = document.getElementById('unified-legend-swatch');
        const currLblEl = document.getElementById('unified-legend-curr');
        const prevLblEl = document.getElementById('unified-legend-prev');
        const prevWrapEl = document.getElementById('unified-legend-prev-wrap');
        const periodLabelText = document.getElementById('analytics-period')?.textContent || (lang === 'ru' ? 'Текущий период' : 'Current period');
        if (swatchEl) swatchEl.style.background = metricMeta.color;
        if (currLblEl) currLblEl.textContent = `${metricMeta.label} — ${periodLabelText}`;
        if (prevLblEl) prevLblEl.textContent = window.t('ui_previous_period');
        const hasPrev = Array.isArray(activeData.prevData) && activeData.prevData.length === activeData.data.length && activeData.prevData.some((v) => v > 0);
        if (prevWrapEl) prevWrapEl.style.display = hasPrev ? '' : 'none';

        if (!window.Chart) return;
        const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
        const colors = getChartColors(isDark);
        const context = getChartContext('unified-analytics-chart', '#unified-chart-wrapper');
        if (!context) return;

        const hasData = activeData.data.some((v) => v > 0) || hasPrev;
        if (!hasData) {
            showChartEmpty(
                'unified-analytics-chart',
                '#unified-chart-wrapper',
                () => unifiedChartInstance,
                t['chart_empty_' + period] || t.chart_empty || (lang === 'ru' ? 'За этот период данных нет' : 'No data in this period'),
                period
            );
            unifiedChartInstance = null;
            return;
        }

        if (unifiedChartInstance) {
            unifiedChartInstance.destroy();
            unifiedChartInstance = null;
        }

        const currency = panelState.currentShop?.currency || 'EUR';
        const opts = buildCommonChartOptions(period, colors, t, lang);
        if (metricMeta.isCurrency) {
            opts.scales.y.ticks.callback = (v) => formatCompactCurrency(v);
        } else {
            opts.scales.y.ticks.stepSize = 1;
            opts.scales.y.ticks.precision = 0;
        }
        opts.plugins.tooltip.callbacks = {
            label: (ctx) => {
                const val = Number(ctx.parsed.y) || 0;
                const formatted = metricMeta.isCurrency
                    ? window.formatCurrency(val, currency, lang)
                    : String(Math.round(val));
                return `${ctx.dataset.label}: ${formatted}`;
            },
        };

        const datasets = [{
            label: metricMeta.label,
            data: activeData.data,
            borderColor: metricMeta.color,
            backgroundColor: `rgba(${metricMeta.rgba}, 0.16)`,
            borderWidth: 2.3,
            pointRadius: 0,
            pointHoverRadius: 5.5,
            pointHitRadius: 18,
            pointBackgroundColor: metricMeta.color,
            pointBorderColor: isDark ? '#111317' : '#ffffff',
            pointBorderWidth: 2.5,
            cubicInterpolationMode: 'monotone',
            tension: 0.32,
            fill: true,
        }];

        if (hasPrev) {
            datasets.push({
                label: window.t('ui_previous_period'),
                data: activeData.prevData,
                borderColor: isDark ? 'rgba(148, 163, 184, 0.36)' : 'rgba(100, 116, 139, 0.34)',
                borderDash: [4, 4],
                borderWidth: 1.6,
                pointRadius: 0,
                pointHoverRadius: 3.5,
                pointHitRadius: 14,
                pointBackgroundColor: isDark ? '#94a3b8' : '#64748b',
                pointBorderWidth: 0,
                cubicInterpolationMode: 'monotone',
                tension: 0.32,
                fill: false,
            });
        }

        const unifiedFillPlugin = {
            id: 'unifiedMetricFill',
            beforeDraw: (chart) => {
                const { ctx, chartArea } = chart;
                if (!chartArea) return;
                const grad = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
                grad.addColorStop(0, `rgba(${metricMeta.rgba}, ${isDark ? 0.24 : 0.18})`);
                grad.addColorStop(1, `rgba(${metricMeta.rgba}, 0.0)`);
                chart.data.datasets[0].backgroundColor = grad;
            },
        };

        try {
            unifiedChartInstance = new Chart(context.ctx, {
                type: 'line',
                data: { labels: activeData.labels, datasets },
                options: opts,
                plugins: [unifiedFillPlugin, crosshairPlugin],
            });
        } catch (e) {
            logError('biz:unifiedChart', e);
        }
    }

    document.getElementById('biz-analytics-kpis')?.addEventListener('click', (e) => {
        const tab = e.target.closest('.biz-kpi-tab[data-metric]');
        if (!tab) return;
        const nextMetric = tab.dataset.metric;
        if (!nextMetric || nextMetric === activeAnalyticsMetric) return;
        haptic('light');
        activeAnalyticsMetric = nextMetric;
        document.querySelectorAll('#biz-analytics-kpis .biz-kpi-tab').forEach((btn) => {
            const active = btn.dataset.metric === nextMetric;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        renderUnifiedAnalyticsChart(panelState.chartPeriod);
    });

    function ensureChartLibLoaded() {
        if (window.Chart) return Promise.resolve();
        if (!chartLibPromise) {
            chartLibPromise = new Promise((resolve, reject) => {
                const s = document.createElement('script');
                s.src = 'https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js';
                s.integrity = 'sha384-9nhczxUqK87bcKHh20fSQcTGD4qq5GhayNYSYWqwBkINBhOfQLg/P5HG5lF1urn4';
                s.crossOrigin = 'anonymous';
                s.onload = resolve;
                s.onerror = reject;
                document.head.appendChild(s);
            }).catch((err) => {
                chartLibPromise = null;
                throw err;
            });
        }
        return chartLibPromise;
    }

    function renderAnalyticsInsights(period) {
        const topBody = document.getElementById('insight-top-items-body');
        const payBody = document.getElementById('insight-payments-body');
        const regBody = document.getElementById('insight-registers-body');
        const refundPill = document.getElementById('insight-refund-rate-pill');
        if (!topBody || !payBody || !regBody) return;

        const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
        const t = window.businessTranslations?.[lang] || window.businessTranslations?.en || {};
        const currency = panelState.currentShop?.currency || 'EUR';
        const fmtMoney = (v) => (typeof window.formatCurrency === 'function'
            ? window.formatCurrency(Number(v) || 0, currency, lang)
            : `${(Number(v) || 0).toFixed(2)} ${currency}`);

        const emptyHtml = `<div class="insight-empty">${escapeHtml(t.insight_empty || (lang === 'ru' ? 'Нет данных за выбранный период' : 'No data for this period'))}</div>`;

        const payLabels = {
            card: t.pay_card || (lang === 'ru' ? 'Карта' : 'Card'),
            cash: t.pay_cash || (lang === 'ru' ? 'Наличные' : 'Cash'),
            online: t.pay_online || (lang === 'ru' ? 'Онлайн' : 'Online'),
            transfer: t.pay_transfer || (lang === 'ru' ? 'Перевод' : 'Bank transfer'),
            other: t.pay_other || (lang === 'ru' ? 'Другое' : 'Other'),
        };
        const normalizePayKey = (raw) => {
            const k = String(raw || 'other').trim().toLowerCase();
            if (k === 'bank_transfer') return 'transfer';
            return Object.prototype.hasOwnProperty.call(payLabels, k) ? k : 'other';
        };
        const unknownReg = t.insight_register_unknown || (lang === 'ru' ? 'Без кассы' : 'Unassigned');

        const serverAnalytics = activeAnalytics(period);
        const serverInsights = serverAnalytics?.insights;
        const refundBuckets = serverAnalytics?.refund_buckets;

        let periodCount = 0;
        let grossIssued = 0;
        let refundedTotal = 0;
        let refundedCount = 0;
        let topItems = [];
        let payRows = [];
        let regRows = [];
        let locRows = [];
        let staffRows = [];
        let totalActiveRev = 0;

        if (serverInsights && typeof serverInsights === 'object') {
            periodCount = Number(serverInsights.period_count) || 0;
            grossIssued = Number(serverInsights.gross_issued) || 0;
            if (refundBuckets) {
                refundedTotal = Number(serverInsights.refunded_total) || 0;
                refundedCount = Number(serverInsights.refunded_count) || 0;
            }

            topItems = (Array.isArray(serverInsights.top_items) ? serverInsights.top_items : [])
                .map((it) => ({
                    name: String(it.name || '').trim(),
                    qty: Number(it.qty) || 0,
                    revenue: Number(it.revenue) || 0,
                    isService: Boolean(it.is_service),
                }))
                .filter((it) => it.name && it.qty > 0);

            const payMap = new Map();
            (Array.isArray(serverInsights.payments) ? serverInsights.payments : []).forEach((p) => {
                const rev = Number(p.revenue) || 0;
                if (rev <= 0) return;
                const method = normalizePayKey(p.method);
                const prev = payMap.get(method) || { key: method, label: payLabels[method], revenue: 0, count: 0 };
                prev.revenue += rev;
                prev.count += Number(p.count) || 0;
                payMap.set(method, prev);
                totalActiveRev += rev;
            });
            payRows = Array.from(payMap.values()).sort((a, b) => b.revenue - a.revenue);

            regRows = (Array.isArray(serverInsights.registers) ? serverInsights.registers : [])
                .map((r) => ({
                    label: String(r.serial || '').trim() || unknownReg,
                    revenue: Number(r.revenue) || 0,
                    count: Number(r.count) || 0,
                }))
                .filter((r) => r.revenue > 0);

            locRows = (Array.isArray(serverInsights.locations) ? serverInsights.locations : [])
                .map((l) => ({
                    location_id: l.location_id || null,
                    name: String(l.name || '').trim() || (lang === 'ru' ? 'Основная' : 'Main'),
                    revenue: Number(l.revenue) || 0,
                    count: Number(l.count) || 0,
                    total_count: Number(l.total_count) || 0,
                    refunded_total: Number(l.refunded_total) || 0,
                    refunded_count: (Number(l.refunded_count) || 0) + (Number(l.voided_count) || 0),
                }))
                .filter((l) => l.total_count > 0 || l.revenue > 0);

            staffRows = (Array.isArray(serverInsights.staff) ? serverInsights.staff : [])
                .map((s) => ({
                    user_id: s.user_id || null,
                    name: String(s.name || '').trim() || (t.team_role_owner || (lang === 'ru' ? 'Владелец' : 'Owner')),
                    role: String(s.role || 'owner').toLowerCase(),
                    revenue: Number(s.revenue) || 0,
                    count: Number(s.count) || 0,
                    total_count: Number(s.total_count) || 0,
                    refunded_total: Number(s.refunded_total) || 0,
                    refunded_count: (Number(s.refunded_count) || 0) + (Number(s.voided_count) || 0),
                }))
                .filter((s) => s.total_count > 0 || s.revenue > 0);
        } else {
            const { currentStart, currentEnd } = getCalendarPeriod(period, getAnalyticsRefDate(period, panelState.chartPeriodOffset));
            const startTs = currentStart.getTime();
            const endTs = currentEnd.getTime();

            const periodReceipts = getActiveAnalyticsReceipts(period).filter((r) => {
                const p = toLocalDateParts(r.purchase_date);
                if (!p) return false;
                const ts = new Date(p.y, p.m - 1, p.d).getTime();
                return ts >= startTs && ts <= endTs;
            });
            periodCount = periodReceipts.length;

            grossIssued = periodReceipts.reduce((sum, receipt) => sum + (Number(receipt.gross_total) || 0), 0);

            const activeReceipts = periodReceipts.filter((r) => !isReceiptClosed(r));

            const itemsMap = new Map();
            activeReceipts.forEach((r) => {
                const list = Array.isArray(r.receipt_items) ? r.receipt_items : [];
                list.forEach((it) => {
                    const name = String(it.item_name || '').trim();
                    if (!name) return;
                    const origQty = Math.max(1, parseInt(it.qty, 10) || 1);
                    const refQty = Math.max(0, parseInt(it.refunded_qty, 10) || 0);
                    const netQty = Math.max(0, origQty - refQty);
                    if (netQty <= 0) return;
                    const netGross = calcLineRefundAmount(it, netQty);
                    const key = name.toLowerCase();
                    const prev = itemsMap.get(key) || { name, qty: 0, revenue: 0, isService: it.item_kind === 'service' };
                    prev.qty += netQty;
                    prev.revenue += netGross;
                    itemsMap.set(key, prev);
                });
            });
            topItems = Array.from(itemsMap.values())
                .sort((a, b) => b.revenue - a.revenue || b.qty - a.qty)
                .slice(0, 5);

            const payMap = new Map();
            activeReceipts.forEach((r) => {
                const net = getNetReceiptRevenue(r);
                if (!Number.isFinite(net) || net <= 0) return;
                const method = normalizePayKey(r.payment_method);
                const prev = payMap.get(method) || { key: method, label: payLabels[method], revenue: 0, count: 0 };
                prev.revenue += net;
                prev.count++;
                payMap.set(method, prev);
                totalActiveRev += net;
            });
            payRows = Array.from(payMap.values()).sort((a, b) => b.revenue - a.revenue);

            const regMap = new Map();
            activeReceipts.forEach((r) => {
                const net = getNetReceiptRevenue(r);
                if (!Number.isFinite(net) || net <= 0) return;
                const rawSerial = String(r.pos_serial || '').trim();
                const label = rawSerial || unknownReg;
                const prev = regMap.get(label) || { label, revenue: 0, count: 0 };
                prev.revenue += net;
                prev.count++;
                regMap.set(label, prev);
            });
            regRows = Array.from(regMap.values())
                .sort((a, b) => b.revenue - a.revenue)
                .slice(0, 6);
        }

        // 1. Refund rate & total refunded/voided
        const periodRefunds = Object.values(refundBuckets || {}).reduce((sum, total) => sum + Number(total), 0);
        const refundPct = grossIssued > 0 ? (periodRefunds / grossIssued) * 100 : 0;
        if (refundPill) {
            if (!refundBuckets || periodCount === 0 || grossIssued <= 0) {
                refundPill.textContent = '—';
                refundPill.className = 'insight-refund-pill';
            } else {
                const lbl = t.insight_refund_rate || (lang === 'ru' ? 'Возвраты' : 'Refunds');
                const pctStr = refundPct.toFixed(refundPct >= 10 || refundPct === 0 ? 0 : 1);
                refundPill.textContent = `${lbl}: ${pctStr}%`;
                refundPill.className = 'insight-refund-pill ' + (refundPct > 15 ? 'is-high' : refundPct > 5 ? 'is-warn' : 'is-ok');
            }
        }

        // 2. Top 5 Products & Services
        if (topItems.length === 0) {
            topBody.innerHTML = emptyHtml;
        } else {
            const maxRev = Math.max(topItems[0].revenue, 0.01);
            const svcLabel = escapeHtml(t.item_kind_service || (lang === 'ru' ? 'Услуга' : 'Service'));
            topBody.innerHTML = topItems.map((it) => {
                const pct = Math.max(4, Math.round((it.revenue / maxRev) * 100));
                const svcBadge = it.isService ? `<span class="insight-svc-pill">${svcLabel}</span>` : '';
                return `
                    <div class="insight-bar-row">
                        <div class="insight-bar-top">
                            <span class="insight-bar-label" title="${escapeHtml(it.name)}">${escapeHtml(it.name)}${svcBadge}</span>
                            <span class="insight-bar-val">
                                <span class="insight-bar-sub">×${it.qty}</span>
                                <strong>${escapeHtml(fmtMoney(it.revenue))}</strong>
                            </span>
                        </div>
                        <div class="insight-bar-track"><div class="insight-bar-fill is-primary" style="width:${pct}%"></div></div>
                    </div>`;
            }).join('');
        }

        // 3. Payment methods + refund summary
        const refundNoteHtml = refundedCount > 0
            ? `<div class="insight-refund-note">
                    <i class="fa-solid fa-rotate-left" aria-hidden="true"></i>
                    <span>${escapeHtml((t.insight_refunded_meta || (lang === 'ru' ? 'Возвраты/отмены ({count}): −{amount}' : 'Refunds/voids ({count}): −{amount}'))
                        .replace('{count}', String(refundedCount))
                        .replace('{amount}', fmtMoney(refundedTotal)))}</span>
               </div>`
            : '';

        if (payRows.length === 0 && !refundNoteHtml) {
            payBody.innerHTML = emptyHtml;
        } else {
            payBody.innerHTML = payRows.map((row) => {
                const share = totalActiveRev > 0 ? Math.round((row.revenue / totalActiveRev) * 100) : 0;
                const barWidth = Math.max(4, share);
                return `
                    <div class="insight-bar-row">
                        <div class="insight-bar-top">
                            <span class="insight-bar-label">${escapeHtml(row.label)}</span>
                            <span class="insight-bar-val">
                                <span class="insight-bar-sub">${share}%</span>
                                <strong>${escapeHtml(fmtMoney(row.revenue))}</strong>
                            </span>
                        </div>
                        <div class="insight-bar-track"><div class="insight-bar-fill is-emerald" style="width:${barWidth}%"></div></div>
                    </div>`;
            }).join('') + refundNoteHtml;
        }

        // 4. Revenue by Register (pos_serial)
        const rcptShort = escapeHtml(t.insight_receipts_short || (lang === 'ru' ? 'чек.' : 'rcpt'));
        if (regRows.length === 0) {
            regBody.innerHTML = emptyHtml;
        } else {
            regBody.innerHTML = regRows.map((row) => {
                const share = totalActiveRev > 0 ? Math.round((row.revenue / totalActiveRev) * 100) : 0;
                const barWidth = Math.max(4, share);
                return `
                    <div class="insight-bar-row">
                        <div class="insight-bar-top">
                            <span class="insight-bar-label" title="${escapeHtml(row.label)}">${escapeHtml(row.label)}</span>
                            <span class="insight-bar-val">
                                <span class="insight-bar-sub">${row.count} ${rcptShort} (${share}%)</span>
                                <strong>${escapeHtml(fmtMoney(row.revenue))}</strong>
                            </span>
                        </div>
                        <div class="insight-bar-track"><div class="insight-bar-fill is-violet" style="width:${barWidth}%"></div></div>
                    </div>`;
            }).join('');
        }

        // 5. Revenue by Location & Sales by Employee (owner / manager only)
        const teamGrid = document.getElementById('analytics-team-insights-grid');
        const locCard = document.getElementById('insight-locations-card');
        const locBody = document.getElementById('insight-locations-body');
        const staffCard = document.getElementById('insight-staff-card');
        const staffBody = document.getElementById('insight-staff-body');

        if (teamGrid) {
            const canSeeTeam = Boolean(panelState.isManagerOrOwner);
            const knownLocs = Array.isArray(panelState.currentLocations) ? panelState.currentLocations : [];
            const showLocations = canSeeTeam && (knownLocs.length > 1 || locRows.length > 1);
            const showStaff = canSeeTeam && staffRows.length > 0;

            teamGrid.classList.toggle('is-hidden', !showLocations && !showStaff);
            teamGrid.classList.toggle('is-single-col', showLocations !== showStaff);
            if (locCard) locCard.classList.toggle('is-hidden', !showLocations);
            if (staffCard) staffCard.classList.toggle('is-hidden', !showStaff);

            if (showLocations && locBody) {
                if (locRows.length === 0) {
                    locBody.innerHTML = emptyHtml;
                } else {
                    const maxLocRev = Math.max(locRows[0].revenue, 0.01);
                    const activeLocId = String(panelState.activeLocationId || '');
                    const canSwitchLoc = typeof switchActiveLocation === 'function' && knownLocs.length > 1;
                    locBody.innerHTML = locRows.map((row) => {
                        const pct = row.revenue > 0 ? Math.max(4, Math.round((row.revenue / maxLocRev) * 100)) : 0;
                        const isSelected = Boolean(activeLocId && row.location_id && activeLocId === String(row.location_id));
                        const clickable = Boolean(canSwitchLoc && row.location_id && knownLocs.some((l) => String(l.id) === String(row.location_id)));
                        const refHtml = row.refunded_count > 0
                            ? `<span class="insight-refund-mini">−${escapeHtml(fmtMoney(row.refunded_total))}</span>`
                            : '';
                        const tag = clickable ? 'button' : 'div';
                        const extraAttr = clickable
                            ? ` type="button" data-loc-id="${escapeHtml(row.location_id)}" aria-pressed="${isSelected ? 'true' : 'false'}"`
                            : '';
                        return `
                            <${tag} class="insight-bar-row${clickable ? ' is-clickable' : ''}${isSelected ? ' is-active' : ''}"${extraAttr}>
                                <div class="insight-bar-top">
                                    <span class="insight-bar-label" title="${escapeHtml(row.name)}">${escapeHtml(row.name)}</span>
                                    <span class="insight-bar-val">
                                        <span class="insight-bar-sub">${row.total_count} ${rcptShort}</span>
                                        ${refHtml}
                                        <strong>${escapeHtml(fmtMoney(row.revenue))}</strong>
                                    </span>
                                </div>
                                <div class="insight-bar-track"><div class="insight-bar-fill is-primary" style="width:${pct}%"></div></div>
                            </${tag}>`;
                    }).join('');

                    locBody.querySelectorAll('button[data-loc-id]').forEach((btn) => {
                        btn.addEventListener('click', () => {
                            const locId = btn.dataset.locId;
                            if (!locId || typeof switchActiveLocation !== 'function') return;
                            haptic('light');
                            const nextId = String(panelState.activeLocationId || '') === locId ? null : locId;
                            void switchActiveLocation(nextId);
                        });
                    });
                }
            }

            if (showStaff && staffBody) {
                const maxStaffRev = Math.max(staffRows[0]?.revenue || 0, 0.01);
                const activeStaffId = String(panelState.receiptIssuedByFilter || '');
                const canFilterStaff = typeof filterReceiptsByStaff === 'function';
                staffBody.innerHTML = staffRows.map((row) => {
                    const pct = row.revenue > 0 ? Math.max(4, Math.round((row.revenue / maxStaffRev) * 100)) : 0;
                    const roleTxt = t[`team_role_${row.role}`] || row.role;
                    const isSelected = Boolean(activeStaffId && row.user_id && activeStaffId === String(row.user_id));
                    const clickable = Boolean(canFilterStaff && row.user_id);
                    const refHtml = row.refunded_count > 0
                        ? `<span class="insight-refund-mini">−${escapeHtml(fmtMoney(row.refunded_total))}</span>`
                        : '';
                    const tag = clickable ? 'button' : 'div';
                    const extraAttr = clickable
                        ? ` type="button" data-staff-id="${escapeHtml(row.user_id)}" aria-pressed="${isSelected ? 'true' : 'false'}"`
                        : '';
                    return `
                        <${tag} class="insight-bar-row${clickable ? ' is-clickable' : ''}${isSelected ? ' is-active' : ''}"${extraAttr}>
                            <div class="insight-bar-top">
                                <span class="insight-bar-label" title="${escapeHtml(row.name)}">
                                    ${escapeHtml(row.name)}<span class="insight-role-pill">${escapeHtml(roleTxt)}</span>
                                </span>
                                <span class="insight-bar-val">
                                    <span class="insight-bar-sub">${row.total_count} ${rcptShort}</span>
                                    ${refHtml}
                                    <strong>${escapeHtml(fmtMoney(row.revenue))}</strong>
                                </span>
                            </div>
                            <div class="insight-bar-track"><div class="insight-bar-fill is-emerald" style="width:${pct}%"></div></div>
                        </${tag}>`;
                }).join('');

                staffBody.querySelectorAll('button[data-staff-id]').forEach((btn) => {
                    btn.addEventListener('click', () => {
                        const uid = btn.dataset.staffId;
                        if (!uid || typeof filterReceiptsByStaff !== 'function') return;
                        haptic('light');
                        filterReceiptsByStaff(uid);
                    });
                });
            }
        }
    }

    function syncAnalyticsZeroState() {
        const zeroEl = document.getElementById('analytics-zero-state');
        const gridEl = document.getElementById('analytics-chart-grid');
        const insightsEl = document.getElementById('analytics-insights-grid');
        const teamInsightsEl = document.getElementById('analytics-team-insights-grid');
        const controlsEl = document.querySelector('.chart-controls');
        if (!zeroEl) return false;

        const hasAnyReceipts = (Number(panelState.receiptsAllCount) || 0) > 0
            || (Array.isArray(panelState.currentReceiptsList) && panelState.currentReceiptsList.length > 0)
            || Boolean(activeAnalytics(panelState.chartPeriod)?.total_count > 0);

        zeroEl.classList.toggle('is-hidden', hasAnyReceipts);
        if (gridEl) gridEl.style.display = hasAnyReceipts ? '' : 'none';
        if (insightsEl) insightsEl.style.display = hasAnyReceipts ? '' : 'none';
        if (teamInsightsEl && !hasAnyReceipts) teamInsightsEl.classList.add('is-hidden');
        const navEl = document.getElementById('analytics-period-nav');
        if (navEl) navEl.style.display = hasAnyReceipts ? '' : 'none';
        if (controlsEl) controlsEl.style.display = hasAnyReceipts ? '' : 'none';

        if (!hasAnyReceipts) {
            const isRu = bizLang() === 'ru';
            const titleEl = document.getElementById('analytics-zero-title');
            const descEl = document.getElementById('analytics-zero-desc');
            const ctaLbl = document.getElementById('analytics-zero-cta-label');
            if (titleEl) titleEl.textContent = window.t('ui_sales_analytics_will_appear_here');
            if (descEl) descEl.textContent = window.t('ui_issue_your_first_digital_receipt_revenue');
            if (ctaLbl) ctaLbl.textContent = window.t('ui_issue_first_receipt');
        }
        return !hasAnyReceipts;
    }

    document.getElementById('analytics-zero-cta-btn')?.addEventListener('click', () => {
        document.getElementById('open-create-receipt-btn')?.click();
    });

    function updateChart() {
        updatePeriodLabel('analytics-period', panelState.chartPeriod);
        document.getElementById('analytics-retry')?.remove();
        if (!activeAnalytics(panelState.chartPeriod)) {
            const grid = document.getElementById('analytics-chart-grid');
            for (const id of ['analytics-zero-state', 'analytics-chart-grid', 'analytics-insights-grid', 'analytics-team-insights-grid']) {
                const el = document.getElementById(id);
                if (el) el.style.display = 'none';
            }
            const retry = document.createElement('button');
            retry.id = 'analytics-retry';
            retry.type = 'button';
            retry.className = 'btn-load-more';
            retry.textContent = bizT().analytics_retry || 'Analytics unavailable. Retry';
            retry.onclick = () => navigateAnalyticsOffset(panelState.chartPeriodOffset, true);
            grid?.before(retry);
            return;
        }
        document.getElementById('analytics-zero-state')?.style.removeProperty('display');
        document.getElementById('analytics-team-insights-grid')?.style.removeProperty('display');
        if (syncAnalyticsZeroState()) return;
        renderAnalyticsInsights(panelState.chartPeriod);
        if (!window.Chart) {
            renderUnifiedAnalyticsChart(panelState.chartPeriod);
            ensureChartLibLoaded().then(() => {
                if (!activeAnalytics(panelState.chartPeriod)) return;
                renderUnifiedAnalyticsChart(panelState.chartPeriod);
            }).catch(() => {});
            return;
        }
        renderUnifiedAnalyticsChart(panelState.chartPeriod);
    }

    return { updateChart };
}
