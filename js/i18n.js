/**
 * Valuon Unified i18n Engine
 * Loads per-page JSON dictionaries from /i18n/<lang>/<ns>.json
 * Supports 2..N languages, Intl.PluralRules, fallback to 'en',
 * cross-tab storage sync, and full backward compatibility.
 */
(function () {
    'use strict';

    const SUPPORTED_LANGS = ['en', 'ru'];
    const DEFAULT_LANG = 'en';
    const STORAGE_KEY = 'valuon-lang';
    const HTML_ALLOWLIST = new Set(['hero_title', 'feat_title', 'reg_terms', 'google_terms_note']);

    const scriptEl = document.currentScript;
    const ns = (scriptEl && scriptEl.getAttribute('data-i18n-ns')) || 'index';
    const scriptSrc = (scriptEl && scriptEl.src) || '';
    const verMatch = /[?&]v=([^&#]+)/.exec(scriptSrc);
    const assetVer = verMatch ? verMatch[1] : '';

    function normalizeLang(raw) {
        if (!raw) return null;
        const code = String(raw).trim().toLowerCase().split(/[-_]/)[0];
        return SUPPORTED_LANGS.includes(code) ? code : null;
    }

    function detectDeviceLang() {
        try {
            const list = (navigator.languages && navigator.languages.length)
                ? navigator.languages
                : [navigator.language || ''];
            for (let i = 0; i < list.length; i++) {
                const matched = normalizeLang(list[i]);
                if (matched) return matched;
            }
        } catch (_) { /* ignore */ }
        return DEFAULT_LANG;
    }

    function getValuonLang() {
        try {
            const saved = normalizeLang(localStorage.getItem(STORAGE_KEY));
            if (saved) return saved;
        } catch (_) { /* ignore */ }
        return detectDeviceLang();
    }

    function getLocaleForLang(lang) {
        const map = { en: 'en-US', ru: 'ru-RU', et: 'et-EE', de: 'de-DE', fr: 'fr-FR', es: 'es-ES' };
        return map[lang] || lang || 'en-US';
    }

    const cache = {};
    const inflight = {};
    let currentLang = getValuonLang();
    let domBound = false;

    try { document.documentElement.lang = currentLang; } catch (_) { /* ignore */ }

    // Mirror objects for backward compatibility with existing modules
    const mirrorMap = {
        dashboard: 'dashboardTranslations',
        business: 'businessTranslations',
        auth: 'authTranslations',
    };
    const mirrorGlobal = mirrorMap[ns];
    if (mirrorGlobal && !window[mirrorGlobal]) {
        window[mirrorGlobal] = {};
    }

    function syncMirrors(lang, dict) {
        if (mirrorGlobal) {
            window[mirrorGlobal] = window[mirrorGlobal] || {};
            window[mirrorGlobal][lang] = dict;
        }
        if (ns === 'business') {
            window.businessCurrentLang = currentLang;
        }
    }

    const DICT_CACHE_PREFIX = 'valuon-i18n:';

    function dictCacheKey(lang) {
        return `${DICT_CACHE_PREFIX}${assetVer}:${lang}:${ns}`;
    }

    function readCachedDict(lang) {
        if (!assetVer) return null;
        try {
            const raw = localStorage.getItem(dictCacheKey(lang));
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' ? parsed : null;
        } catch (_) {
            return null;
        }
    }

    function writeCachedDict(lang, data) {
        if (!assetVer || !data) return;
        try {
            const curPrefix = `${DICT_CACHE_PREFIX}${assetVer}:`;
            for (let i = localStorage.length - 1; i >= 0; i--) {
                const k = localStorage.key(i);
                if (k && k.startsWith(DICT_CACHE_PREFIX) && !k.startsWith(curPrefix)) {
                    localStorage.removeItem(k);
                }
            }
            localStorage.setItem(dictCacheKey(lang), JSON.stringify(data));
        } catch (_) { /* quota exceeded or private mode — ignore */ }
    }

    // Hydrate synchronously from versioned localStorage cache (0ms FOUC on repeat visits)
    const hydrated = readCachedDict(currentLang);
    if (hydrated) {
        cache[currentLang] = hydrated;
        syncMirrors(currentLang, hydrated);
    }

    // First-visit FOUC guard for non-default languages (removed on applyDOM or 250ms fail-safe)
    let pendingRevealTimer = null;
    function revealPage() {
        if (pendingRevealTimer) {
            clearTimeout(pendingRevealTimer);
            pendingRevealTimer = null;
        }
        document.documentElement.classList.remove('i18n-pending');
        const st = document.getElementById('i18n-pending-style');
        if (st) st.remove();
    }

    if (!cache[currentLang] && currentLang !== DEFAULT_LANG && document.readyState === 'loading') {
        try {
            const style = document.createElement('style');
            style.id = 'i18n-pending-style';
            style.textContent = 'html.i18n-pending body{opacity:0!important}';
            (document.head || document.documentElement).appendChild(style);
            document.documentElement.classList.add('i18n-pending');
            pendingRevealTimer = setTimeout(revealPage, 250);
        } catch (_) { /* ignore */ }
    }

    function loadDict(lang) {
        const target = normalizeLang(lang) || DEFAULT_LANG;
        if (cache[target]) return Promise.resolve(cache[target]);
        const cached = readCachedDict(target);
        if (cached) {
            cache[target] = cached;
            syncMirrors(target, cached);
            return Promise.resolve(cached);
        }
        if (inflight[target]) return inflight[target];

        const basePath = window.location.protocol === 'file:' ? 'i18n' : '/i18n';
        const url = `${basePath}/${target}/${ns}.json${assetVer ? `?v=${encodeURIComponent(assetVer)}` : ''}`;
        inflight[target] = fetch(url)
            .then((res) => {
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                return res.json();
            })
            .then((data) => {
                cache[target] = data || {};
                syncMirrors(target, cache[target]);
                writeCachedDict(target, cache[target]);
                return cache[target];
            })
            .catch((err) => {
                console.warn(`[i18n] Failed to load ${url}:`, err);
                if (target !== DEFAULT_LANG) return loadDict(DEFAULT_LANG);
                cache[target] = cache[target] || {};
                return cache[target];
            })
            .finally(() => {
                delete inflight[target];
            });

        return inflight[target];
    }

    function getDict(lang) {
        const l = normalizeLang(lang) || currentLang;
        return cache[l] || cache[DEFAULT_LANG] || {};
    }

    function formatTemplate(str, params) {
        if (!params || typeof str !== 'string') return str;
        return str.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, k) => (
            Object.prototype.hasOwnProperty.call(params, k) && params[k] !== undefined && params[k] !== null
                ? String(params[k])
                : match
        ));
    }

    function t(key, params) {
        const active = cache[currentLang];
        const fallback = cache[DEFAULT_LANG];
        let val;
        if (active && Object.prototype.hasOwnProperty.call(active, key)) {
            val = active[key];
        } else if (fallback && Object.prototype.hasOwnProperty.call(fallback, key)) {
            val = fallback[key];
        } else {
            return key;
        }
        return typeof val === 'string' ? formatTemplate(val, params) : val;
    }

    function plural(count, forms, lang) {
        const l = normalizeLang(lang) || currentLang;
        try {
            const cat = new Intl.PluralRules(l).select(Math.abs(count));
            return forms[cat] ?? forms.other ?? '';
        } catch (_) {
            return Math.abs(count) === 1 ? (forms.one ?? forms.other ?? '') : (forms.other ?? '');
        }
    }

    function formatDashboardCountText(text, count, lang) {
        if (lang === 'ru') {
            const abs = Math.abs(count);
            const d = abs % 10;
            const dd = abs % 100;
            text = text.replace(/(\{count\}\s*)([а-яА-ЯёЁ]+)/, (_, p, w) => {
                if (!w.toLowerCase().startsWith('дн')) return p + w;
                if (d === 1 && dd !== 11) return p + 'день';
                if (d >= 2 && d <= 4 && (dd < 10 || dd >= 20)) return p + 'дня';
                return p + 'дней';
            });
        } else if (Math.abs(count) === 1) {
            text = text.replace(/(\{count\}\s*)days\b/i, '$1day');
        }
        return text.replace('{count}', String(count));
    }

    function applyTitleAndMeta(dict) {
        let title = '';
        let desc = '';

        if (ns === 'auth') {
            const path = window.location.pathname;
            let titleKey = 'page_title';
            let descKey = 'meta_description';
            if (path.includes('register')) {
                titleKey = 'page_title_reg';
                descKey = 'meta_description_reg';
            } else if (path.includes('reset-password')) {
                titleKey = 'page_title_reset';
                descKey = 'meta_description_reset';
            }
            title = dict[titleKey] || '';
            desc = dict[descKey] || '';
        } else if (ns === 'about') {
            title = dict.about_title || '';
            desc = dict.about_desc || '';
        } else if (ns === 'privacy') {
            title = dict.privacy_title ? `Valuon — ${dict.privacy_title}` : '';
            desc = dict.meta_description || '';
        } else if (ns === 'terms') {
            title = dict.terms_title ? `Valuon — ${dict.terms_title}` : '';
            desc = dict.meta_description || '';
        } else if (ns === 'dpa') {
            title = dict.dpa_title ? `Valuon — ${dict.dpa_title}` : '';
            desc = dict.meta_description || '';
        } else if (ns === 'roadmap') {
            title = dict.page_title || dict.roadmap_title || '';
            desc = dict.meta_description || '';
        } else {
            title = dict.page_title || '';
            desc = dict.meta_description || '';
        }

        if (title) {
            if (ns === 'dashboard') {
                const badgeMatch = document.title.match(/^\(\d+\+?\)\s+/);
                document.title = (badgeMatch ? badgeMatch[0] : '') + title;
            } else {
                document.title = title;
            }
        }
        if (desc) {
            const metaDesc = document.querySelector('meta[name="description"]');
            if (metaDesc) metaDesc.content = desc;
        }
    }

    function applyDataI18nRoot(root, dict) {
        if (!root) return;

        root.querySelectorAll('[data-i18n]').forEach((el) => {
            const key = el.getAttribute('data-i18n');
            if (!key || !Object.prototype.hasOwnProperty.call(dict, key)) return;
            const raw = dict[key];
            if (typeof raw !== 'string') return;

            if (HTML_ALLOWLIST.has(key) || el.hasAttribute('data-i18n-html')) {
                el.innerHTML = raw;
                return;
            }

            if ((ns === 'about' || ns === 'roadmap') && el.classList.contains('card-status')) {
                const icon = el.querySelector('i');
                const iconHtml = icon ? icon.outerHTML + ' ' : '';
                el.innerHTML = `${iconHtml}${raw}`;
                return;
            }

            if (ns === 'privacy' && /^privacy_s[57]_i\d+$/.test(key) && raw.includes(' — ')) {
                const idx = raw.indexOf(' — ');
                el.textContent = '';
                const strong = document.createElement('strong');
                strong.textContent = raw.slice(0, idx);
                el.appendChild(strong);
                el.appendChild(document.createTextNode(raw.slice(idx)));
                return;
            }

            let text = raw;
            if (ns === 'dashboard' && el.hasAttribute('data-i18n-count')) {
                const countStr = el.getAttribute('data-i18n-count');
                if (countStr !== '') {
                    const count = parseInt(countStr, 10);
                    if (!Number.isNaN(count)) {
                        text = formatDashboardCountText(text, count, currentLang);
                    }
                }
            }
            el.textContent = text;
        });

        root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
            const key = el.getAttribute('data-i18n-placeholder');
            if (key && dict[key]) el.placeholder = dict[key];
        });

        root.querySelectorAll('[data-i18n-title]').forEach((el) => {
            const key = el.getAttribute('data-i18n-title');
            if (key && dict[key]) el.setAttribute('title', dict[key]);
        });

        root.querySelectorAll('[data-i18n-alt]').forEach((el) => {
            const key = el.getAttribute('data-i18n-alt');
            if (key && dict[key]) el.setAttribute('alt', dict[key]);
        });

        root.querySelectorAll('[data-i18n-aria-label]').forEach((el) => {
            const key = el.getAttribute('data-i18n-aria-label');
            if (key && dict[key]) el.setAttribute('aria-label', dict[key]);
        });
    }

    function updateLangToggleUI() {
        const langBtn = document.getElementById('lang-toggle');
        if (langBtn) {
            const codeSpan = langBtn.querySelector('[data-lang-code]') || langBtn.querySelector('span');
            if (codeSpan) {
                codeSpan.textContent = currentLang.toUpperCase();
            } else {
                langBtn.textContent = currentLang.toUpperCase();
            }
            const nextLang = SUPPORTED_LANGS[(SUPPORTED_LANGS.indexOf(currentLang) + 1) % SUPPORTED_LANGS.length];
            langBtn.title = currentLang === 'ru'
                ? `Текущий язык: Русский (нажмите для ${nextLang.toUpperCase()})`
                : `Current language: ${currentLang.toUpperCase()} (click for ${nextLang.toUpperCase()})`;
        }

        const bizLangBtn = document.getElementById('lang-toggle-business');
        if (bizLangBtn) bizLangBtn.textContent = currentLang.toUpperCase();

        const settingsLangLabel = document.getElementById('settings-lang-label');
        if (settingsLangLabel) settingsLangLabel.textContent = currentLang.toUpperCase();
    }

    function applyNamespaceExtras(dict) {
        if (ns === 'dashboard') {
            const themePill = document.getElementById('sidebar-theme-pill');
            if (themePill) {
                const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
                themePill.textContent = isDark
                    ? (dict.ui_theme_dark || (currentLang === 'en' ? 'Dark' : 'Тёмная'))
                    : (dict.ui_theme_light || (currentLang === 'en' ? 'Light' : 'Светлая'));
            }
        }

        if (ns === 'business') {
            const themeBtn = document.getElementById('theme-toggle-btn');
            if (themeBtn && dict.theme_toggle_title) {
                themeBtn.setAttribute('aria-label', dict.theme_toggle_title);
            }
            const periodKeys = ['chart_week', 'chart_month', 'chart_year'];
            document.querySelectorAll('.chart-period-btn').forEach((btn, i) => {
                if (periodKeys[i] && dict[periodKeys[i]]) btn.textContent = dict[periodKeys[i]];
            });
            const locale = getLocaleForLang(currentLang);
            document.querySelectorAll('.receipt-date').forEach((el) => {
                const card = el.closest('.receipt-ledger-item, .item-card');
                const dateStr = card && card.getAttribute('data-receipt-date');
                if (!dateStr) return;
                let parsed = null;
                if (/^\d{4}-\d{2}-\d{2}/.test(dateStr.trim())) {
                    const [y, m, d] = dateStr.trim().slice(0, 10).split('-').map(Number);
                    parsed = new Date(y, m - 1, d);
                } else {
                    parsed = new Date(dateStr);
                }
                if (parsed && !Number.isNaN(parsed.getTime())) {
                    el.textContent = parsed.toLocaleDateString(locale);
                }
            });
            const itemTemplate = document.getElementById('receipt-item-template');
            if (itemTemplate) applyDataI18nRoot(itemTemplate.content, dict);
        }
    }

    function dispatchLangEvents() {
        try {
            window.dispatchEvent(new CustomEvent('lang-changed', { detail: { lang: currentLang } }));
            if (ns === 'business') {
                window.dispatchEvent(new CustomEvent('business-lang-changed', { detail: { lang: currentLang } }));
                document.dispatchEvent(new CustomEvent('valuon:lang-applied'));
            } else if (ns === 'verify') {
                window.dispatchEvent(new CustomEvent('verify-lang-changed', { detail: { lang: currentLang } }));
            }
        } catch (_) { /* ignore */ }
    }

    function applyDOM() {
        const dict = getDict(currentLang);
        document.documentElement.lang = currentLang;
        if (ns === 'business') window.businessCurrentLang = currentLang;

        applyTitleAndMeta(dict);
        applyDataI18nRoot(document, dict);
        applyNamespaceExtras(dict);
        updateLangToggleUI();
        revealPage();

        if (typeof CustomSelect !== 'undefined') CustomSelect.refreshAll();
        if (typeof CustomDatePicker !== 'undefined') CustomDatePicker.refreshAll();

        dispatchLangEvents();
    }

    async function setLang(lang, { persist = true } = {}) {
        const next = normalizeLang(lang) || DEFAULT_LANG;
        currentLang = next;
        if (ns === 'business') window.businessCurrentLang = next;
        if (persist) {
            try { localStorage.setItem(STORAGE_KEY, next); } catch (_) { /* ignore */ }
        }
        document.documentElement.lang = next;
        await loadDict(next);
        applyDOM();
        return next;
    }

    function cycleLang() {
        const idx = SUPPORTED_LANGS.indexOf(currentLang);
        const next = SUPPORTED_LANGS[(idx + 1) % SUPPORTED_LANGS.length];
        return setLang(next, { persist: true });
    }

    function bindDOM() {
        if (domBound) return;
        domBound = true;

        const langToggle = document.getElementById('lang-toggle');
        if (langToggle && !langToggle.dataset.i18nBound) {
            langToggle.dataset.i18nBound = '1';
            langToggle.addEventListener('click', (e) => {
                e.preventDefault();
                cycleLang();
            });
        }

        window.addEventListener('storage', (e) => {
            if (e.key === STORAGE_KEY) {
                const next = normalizeLang(e.newValue) || detectDeviceLang();
                if (next !== currentLang) {
                    setLang(next, { persist: false });
                }
            }
        });
    }

    // Start fetching immediately in parallel with HTML parsing
    const readyPromise = loadDict(currentLang).then((dict) => {
        // Also warm fallback 'en' dictionary in background if active lang is not 'en'
        if (currentLang !== DEFAULT_LANG) {
            loadDict(DEFAULT_LANG).catch(() => { /* ignore */ });
        }
        if (document.readyState === 'loading') {
            return new Promise((resolve) => {
                document.addEventListener('DOMContentLoaded', () => {
                    bindDOM();
                    applyDOM();
                    resolve(dict);
                }, { once: true });
            });
        }
        bindDOM();
        applyDOM();
        return dict;
    });

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bindDOM, { once: true });
    } else {
        bindDOM();
    }

    // Public unified API
    window.getValuonLang = () => currentLang;
    window.setValuonLang = setLang;
    window.t = t;
    window.applyI18n = applyDOM;
    window.i18n = {
        ns,
        supportedLangs: SUPPORTED_LANGS.slice(),
        defaultLang: DEFAULT_LANG,
        getLang: () => currentLang,
        setLang,
        cycleLang,
        t,
        plural,
        getLocale: () => getLocaleForLang(currentLang),
        apply: applyDOM,
        ready: readyPromise,
        dict: cache,
    };

    // Legacy compatibility aliases per namespace
    if (ns === 'dashboard') {
        window.applyDashboardLang = (lang, opts) => setLang(lang, { persist: Boolean(opts && opts.persist) });
    } else if (ns === 'business') {
        window.applyBusinessTranslations = applyDOM;
        window.toggleBusinessLanguage = () => cycleLang();
        window.businessCurrentLang = currentLang;
    } else if (ns === 'auth') {
        window.applyAuthTranslations = (lang) => (lang ? setLang(lang, { persist: false }) : applyDOM());
    } else if (ns === 'verify') {
        window.getVerifyLocale = () => getLocaleForLang(currentLang);
        window.applyVerifyTranslations = applyDOM;
        window.initVerifyLang = () => readyPromise;
    } else if (ns === 'index') {
        window.applyIndexTranslations = applyDOM;
    }
})();
