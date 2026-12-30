const LOGIN_RL_STORAGE_KEY = 'valuon-rl-login';
const SIGNUP_RL_STORAGE_KEY = 'valuon-rl-signup';
const RESET_RL_STORAGE_KEY = 'valuon-rl-reset';
const loginAttempts = new Map();
const MAX_LOGIN_ATTEMPTS = 10;
const LOGIN_TIMEOUT_MS = 15 * 60 * 1000;

function readRateLimitBucket(storageKey, fallbackMap, key, windowMs) {
    const now = Date.now();
    try {
        const raw = localStorage.getItem(storageKey);
        const parsed = raw ? JSON.parse(raw) : {};
        const list = Array.isArray(parsed?.[key]) ? parsed[key] : [];
        return list.filter(t => typeof t === 'number' && now - t < windowMs);
    } catch (_) {
        const list = fallbackMap.get(key) || [];
        return list.filter(t => now - t < windowMs);
    }
}

function writeRateLimitBucket(storageKey, fallbackMap, key, list, windowMs) {
    fallbackMap.set(key, list);
    try {
        const now = Date.now();
        const raw = localStorage.getItem(storageKey);
        const parsed = raw ? JSON.parse(raw) : {};
        const next = {};
        Object.keys(parsed || {}).forEach((k) => {
            const cleaned = Array.isArray(parsed[k]) ? parsed[k].filter(t => typeof t === 'number' && now - t < windowMs) : [];
            if (cleaned.length > 0) next[k] = cleaned;
        });
        if (list.length > 0) next[key] = list;
        else delete next[key];
        localStorage.setItem(storageKey, JSON.stringify(next));
    } catch (_) { /* storage unavailable */ }
}

export function resetLoginRateLimit(identifier) {
    if (!identifier) return;
    const key = String(identifier).toLowerCase().trim();
    writeRateLimitBucket(LOGIN_RL_STORAGE_KEY, loginAttempts, key, [], LOGIN_TIMEOUT_MS);
}

export function checkLoginRateLimit(identifier, lang = 'ru') {
    const key = identifier.toLowerCase().trim();
    const now = Date.now();

    const recentAttempts = readRateLimitBucket(LOGIN_RL_STORAGE_KEY, loginAttempts, key, LOGIN_TIMEOUT_MS);

    if (recentAttempts.length >= MAX_LOGIN_ATTEMPTS) {
        writeRateLimitBucket(LOGIN_RL_STORAGE_KEY, loginAttempts, key, recentAttempts, LOGIN_TIMEOUT_MS);
        const oldestAttempt = Math.min(...recentAttempts);
        const resetTime = new Date(oldestAttempt + LOGIN_TIMEOUT_MS);
        const minutes = Math.ceil((resetTime - now) / 60000);

        return {
            allowed: false,
            remainingAttempts: 0,
            resetIn: `${minutes} ${lang === 'ru' ? 'мин' : 'min'}`
        };
    }

    recentAttempts.push(now);
    writeRateLimitBucket(LOGIN_RL_STORAGE_KEY, loginAttempts, key, recentAttempts, LOGIN_TIMEOUT_MS);

    return {
        allowed: true,
        remainingAttempts: MAX_LOGIN_ATTEMPTS - recentAttempts.length,
        resetIn: null
    };
}


const signupAttempts = new Map();
const MAX_SIGNUP_ATTEMPTS = 10;
const SIGNUP_TIMEOUT_MS = 15 * 60 * 1000;

export function checkSignupRateLimit(email) {
    const key = email.toLowerCase().trim();
    const now = Date.now();

    const recentAttempts = readRateLimitBucket(SIGNUP_RL_STORAGE_KEY, signupAttempts, key, SIGNUP_TIMEOUT_MS);

    if (recentAttempts.length >= MAX_SIGNUP_ATTEMPTS) {
        writeRateLimitBucket(SIGNUP_RL_STORAGE_KEY, signupAttempts, key, recentAttempts, SIGNUP_TIMEOUT_MS);
        return { allowed: false };
    }

    recentAttempts.push(now);
    writeRateLimitBucket(SIGNUP_RL_STORAGE_KEY, signupAttempts, key, recentAttempts, SIGNUP_TIMEOUT_MS);

    return { allowed: true };
}

const resetAttempts = new Map();
const MAX_RESET_GLOBAL_PER_MINUTE = 5;
const RESET_GLOBAL_WINDOW_MS = 60 * 1000;
const RESET_EMAIL_COOLDOWN_MS = 60 * 1000;

export function checkPasswordResetRateLimit(email, lang = 'en') {
    const emailKey = `email:${String(email || '').toLowerCase().trim()}`;
    const globalKey = 'global';
    const now = Date.now();
    const secUnit = lang === 'ru' ? 'с' : 's';

    const recentGlobal = readRateLimitBucket(RESET_RL_STORAGE_KEY, resetAttempts, globalKey, RESET_GLOBAL_WINDOW_MS);
    if (recentGlobal.length >= MAX_RESET_GLOBAL_PER_MINUTE) {
        writeRateLimitBucket(RESET_RL_STORAGE_KEY, resetAttempts, globalKey, recentGlobal, RESET_GLOBAL_WINDOW_MS);
        const oldest = Math.min(...recentGlobal);
        const seconds = Math.max(1, Math.ceil((oldest + RESET_GLOBAL_WINDOW_MS - now) / 1000));
        return {
            allowed: false,
            remainingAttempts: 0,
            resetIn: `${seconds} ${secUnit}`,
        };
    }

    const recentEmail = readRateLimitBucket(RESET_RL_STORAGE_KEY, resetAttempts, emailKey, RESET_EMAIL_COOLDOWN_MS);
    if (recentEmail.length >= 1) {
        writeRateLimitBucket(RESET_RL_STORAGE_KEY, resetAttempts, emailKey, recentEmail, RESET_EMAIL_COOLDOWN_MS);
        const last = Math.max(...recentEmail);
        const seconds = Math.max(1, Math.ceil((last + RESET_EMAIL_COOLDOWN_MS - now) / 1000));
        return {
            allowed: false,
            remainingAttempts: 0,
            resetIn: `${seconds} ${secUnit}`,
        };
    }

    recentGlobal.push(now);
    recentEmail.push(now);
    writeRateLimitBucket(RESET_RL_STORAGE_KEY, resetAttempts, globalKey, recentGlobal, RESET_GLOBAL_WINDOW_MS);
    writeRateLimitBucket(RESET_RL_STORAGE_KEY, resetAttempts, emailKey, recentEmail, RESET_EMAIL_COOLDOWN_MS);

    return {
        allowed: true,
        remainingAttempts: MAX_RESET_GLOBAL_PER_MINUTE - recentGlobal.length,
        resetIn: null,
    };
}

export function clearPasswordResetEmailCooldown(email) {
    if (!email) return;
    const emailKey = `email:${String(email).toLowerCase().trim()}`;
    writeRateLimitBucket(RESET_RL_STORAGE_KEY, resetAttempts, emailKey, [], RESET_EMAIL_COOLDOWN_MS);
}






export function setLoadingButton(button) {
    if (!button) return;
    button.disabled = true;
    button.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i>';
}


export function resetLoadingButton(button, originalHTML) {
    if (!button) return;
    button.disabled = false;
    button.innerHTML = originalHTML;
}

const BTN_SUCCESS_STYLE_ID = 'valuon-btn-success-style';
let btnSuccessStyleInjected = false;

function ensureButtonSuccessStyle() {
    if (btnSuccessStyleInjected || typeof document === 'undefined' || !document.head) return;
    if (document.getElementById(BTN_SUCCESS_STYLE_ID)) {
        btnSuccessStyleInjected = true;
        return;
    }
    const style = document.createElement('style');
    style.id = BTN_SUCCESS_STYLE_ID;
    style.textContent = `
        .is-btn-success {
            background: var(--success, #10b981) !important;
            border-color: var(--success, #10b981) !important;
            color: #ffffff !important;
        }
        .btn-success-check {
            display: inline-block;
        }
        @keyframes valuonBtnSuccessPop {
            0% { transform: scale(0.4); opacity: 0; }
            60% { transform: scale(1.12); }
            100% { transform: scale(1); opacity: 1; }
        }
        @media (prefers-reduced-motion: reduce) {
            .btn-success-check { animation: none !important; }
        }
    `;
    document.head.appendChild(style);
    btnSuccessStyleInjected = true;
}

/**
 * Morphs a button into a short green success state (✓ + optional label).
 * The caller keeps its own restore logic; call clearButtonSuccess() (or restore
 * innerHTML) to revert. Respects prefers-reduced-motion.
 */
export function setButtonSuccess(button, label = '') {
    if (!button) return;
    ensureButtonSuccessStyle();
    const reduced = typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const anim = reduced ? '' : 'animation:valuonBtnSuccessPop 0.28s cubic-bezier(0.34,1.56,0.64,1) both;';
    const check = `<i class="fa-solid fa-circle-check btn-success-check" style="font-size:1.1em;${anim}" aria-hidden="true"></i>`;
    const text = label ? ` <span>${escapeHtml(label)}</span>` : '';
    button.classList.add('is-btn-success');
    button.setAttribute('aria-live', 'polite');
    button.innerHTML = check + text;
}

export function clearButtonSuccess(button) {
    if (!button) return;
    button.classList.remove('is-btn-success');
    button.removeAttribute('aria-live');
}





export function logError(context, error) {
    const isDev = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    if (isDev) {
        console.error(`[${context}]`, error);
    } else {
        const msg = error?.message || error;
        console.error(`[${context}] ${msg}`);
    }
}

export function escapeHtml(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#x27;')
        .replace(/\//g, '&#x2F;');
}

export function isValidEmail(email) {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return emailRegex.test(email);
}

/**
 * Selects the Russian plural form (one/few/many) for integer n.
 */
export function pluralRu(n, one, few, many) {
    const abs = Math.abs(Math.trunc(Number(n) || 0));
    const m10 = abs % 10;
    const m100 = abs % 100;
    if (m10 === 1 && m100 !== 11) return one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
    return many;
}

/**
 * Copies text to clipboard with an execCommand fallback for Telegram Mini App / WebView / iOS Safari.
 */
export async function copyTextToClipboard(text) {
    const value = String(text ?? '');
    if (!value) throw new Error('Nothing to copy');
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
            await navigator.clipboard.writeText(value);
            return;
        } catch (_) {
            // Fall through to execCommand fallback (WKWebView / TMA / restricted contexts)
        }
    }
    if (typeof document === 'undefined') {
        throw new Error('Clipboard unavailable');
    }
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    ta.style.fontSize = '16px';
    document.body.appendChild(ta);
    let ok = false;
    try {
        ta.focus({ preventScroll: true });
        ta.select();
        ta.setSelectionRange(0, value.length);
        ok = document.execCommand('copy');
    } finally {
        ta.remove();
    }
    if (!ok) {
        throw new Error('Clipboard copy failed');
    }
}

let cleanupInterval = null;

export function cleanupOldAttempts() {
    if (cleanupInterval) clearInterval(cleanupInterval);
    cleanupInterval = setInterval(() => {
        const now = Date.now();

        for (const [key, attempts] of loginAttempts.entries()) {
            const recent = attempts.filter(t => now - t < LOGIN_TIMEOUT_MS);
            if (recent.length === 0) {
                loginAttempts.delete(key);
            } else {
                loginAttempts.set(key, recent);
            }
        }

        for (const [key, attempts] of signupAttempts.entries()) {
            const recent = attempts.filter(t => now - t < SIGNUP_TIMEOUT_MS);
            if (recent.length === 0) {
                signupAttempts.delete(key);
            } else {
                signupAttempts.set(key, recent);
            }
        }
    }, 60 * 60 * 1000);
}

if (typeof window !== 'undefined') {
    window.addEventListener('load', cleanupOldAttempts);
    window.addEventListener('beforeunload', () => { if (cleanupInterval) clearInterval(cleanupInterval); });
}

const TURNSTILE_SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js';

function getTurnstileCopy() {
    const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
    const isRu = lang === 'ru';
    const dict = (typeof window !== 'undefined' && (window.authTranslations?.[lang] || window.authTranslations?.en)) || {};
    return {
        checking: dict.turnstile_checking || (isRu ? 'Проверка...' : 'Verifying...'),
        error: dict.turnstile_error || (isRu
            ? 'Не удалось загрузить проверку. Отключите блокировщик или повторите'
            : 'Verification failed to load. Disable ad blocker or retry'),
        retry: dict.turnstile_retry || (isRu ? 'Повторить' : 'Retry'),
    };
}

function resolveTurnstileLang() {
    const raw = (window.getValuonLang ? window.getValuonLang() : 'en');
    return ['en', 'de', 'fr', 'es', 'ru'].includes(raw) ? raw : 'en';
}

function reloadTurnstileScript() {
    if (typeof turnstile !== 'undefined') return Promise.resolve(true);

    document.querySelectorAll('script[src*="challenges.cloudflare.com/turnstile"]').forEach(s => s.remove());

    return new Promise((resolve) => {
        const script = document.createElement('script');
        script.src = `${TURNSTILE_SCRIPT_URL}?retry=${Date.now()}`;
        script.async = true;
        script.defer = true;
        script.onload = () => resolve(true);
        script.onerror = () => resolve(false);
        document.head.appendChild(script);
    });
}

function waitForTurnstileReady(timeoutMs = 6000) {
    return new Promise((resolve) => {
        if (typeof turnstile !== 'undefined') return resolve(true);
        const existingScript = document.querySelector('script[src*="challenges.cloudflare.com/turnstile"]');
        if (!existingScript) return resolve(false);

        let settled = false;
        const finish = (ok) => {
            if (settled) return;
            settled = true;
            clearInterval(checkTimer);
            clearTimeout(timeoutTimer);
            existingScript.removeEventListener('error', onScriptError);
            resolve(ok);
        };

        const onScriptError = () => finish(false);
        existingScript.addEventListener('error', onScriptError, { once: true });

        const checkTimer = setInterval(() => {
            if (typeof turnstile !== 'undefined') finish(true);
        }, 50);

        const timeoutTimer = setTimeout(() => finish(false), timeoutMs);
    });
}

export function preloadTurnstileScript() {
    if (typeof turnstile !== 'undefined') return;
    if (document.querySelector('script[src*="challenges.cloudflare.com/turnstile"]')) return;
    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT_URL;
    script.async = true;
    script.defer = true;
    document.head.appendChild(script);
}

function setTurnstileSkeletonLoading(skeletonEl) {
    if (!skeletonEl) return;
    const copy = getTurnstileCopy();
    skeletonEl.classList.remove('loaded', 'is-error');
    skeletonEl.innerHTML = '';

    const pulse = document.createElement('span');
    pulse.className = 'skel-pulse';

    const label = document.createElement('span');
    label.setAttribute('data-i18n', 'turnstile_checking');
    label.textContent = copy.checking;

    skeletonEl.append(pulse, label);
}

function setTurnstileSkeletonError(skeletonEl, onRetry) {
    if (!skeletonEl) return;
    const copy = getTurnstileCopy();
    skeletonEl.classList.remove('loaded');
    skeletonEl.classList.add('is-error');
    skeletonEl.innerHTML = '';

    const msgWrap = document.createElement('div');
    msgWrap.className = 'turnstile-error-msg';

    const icon = document.createElement('i');
    icon.className = 'fa-solid fa-circle-exclamation';
    icon.setAttribute('aria-hidden', 'true');

    const text = document.createElement('span');
    text.setAttribute('data-i18n', 'turnstile_error');
    text.textContent = copy.error;
    msgWrap.append(icon, text);

    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'turnstile-retry-btn';
    retryBtn.innerHTML = `<i class="fa-solid fa-rotate-right" aria-hidden="true"></i> `;
    const retryLabel = document.createElement('span');
    retryLabel.setAttribute('data-i18n', 'turnstile_retry');
    retryLabel.textContent = copy.retry;
    retryBtn.appendChild(retryLabel);
    retryBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        onRetry();
    });

    skeletonEl.append(msgWrap, retryBtn);
}

/**
 * Mounts a Cloudflare Turnstile widget with timeout/error handling and a retry button.
 */
export function mountTurnstile({ containerId, skeletonId, sitekey, theme = 'auto', timeoutMs = 6000, onRender, shouldRender, onAbort, onToken, onExpired, onError }) {
    const container = document.getElementById(containerId);
    const skeleton = skeletonId ? document.getElementById(skeletonId) : null;
    if (!container) return;

    let widgetId = null;
    let lastRenderedWidth = 0;

    const renderWidget = () => {
        if (typeof shouldRender === 'function' && !shouldRender()) {
            if (typeof onAbort === 'function') onAbort();
            return;
        }
        if (widgetId !== null && typeof turnstile !== 'undefined') {
            try { turnstile.remove(widgetId); } catch (_) { /* ignore */ }
            widgetId = null;
        }
        container.innerHTML = '';
        lastRenderedWidth = container.clientWidth || 0;
        const resolvedTheme = theme === 'auto'
            ? (document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light')
            : theme;
        const resolvedLang = resolveTurnstileLang();
        widgetId = turnstile.render(`#${containerId}`, {
            sitekey,
            theme: resolvedTheme,
            language: resolvedLang,
            size: 'flexible',
            callback: (token) => {
                if (typeof onToken === 'function') onToken(token);
            },
            'expired-callback': () => {
                if (typeof onExpired === 'function') onExpired();
            },
            'timeout-callback': () => {
                if (typeof onExpired === 'function') onExpired();
            },
            'error-callback': (code) => {
                setTurnstileSkeletonError(skeleton, retry);
                if (typeof onError === 'function') onError(code);
            },
        });
        skeleton?.classList.remove('is-error');
        skeleton?.classList.add('loaded');
        if (typeof onRender === 'function') onRender(widgetId);
    };

    const attempt = async () => {
        const ready = await waitForTurnstileReady(timeoutMs);
        if (!ready) {
            setTurnstileSkeletonError(skeleton, retry);
            if (typeof onError === 'function') onError('script_timeout');
            return;
        }
        renderWidget();
    };

    const retry = async () => {
        setTurnstileSkeletonLoading(skeleton);
        if (typeof turnstile === 'undefined') {
            const loaded = await reloadTurnstileScript();
            if (!loaded) {
                setTurnstileSkeletonError(skeleton, retry);
                return;
            }
        }
        await attempt();
    };

    const handleContextChange = () => {
        if (!container.isConnected || widgetId === null || typeof turnstile === 'undefined') return;
        renderWidget();
    };

    let resizeTimer = null;
    const handleResize = () => {
        if (!container.isConnected || widgetId === null || typeof turnstile === 'undefined') return;
        if (resizeTimer) clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
            resizeTimer = null;
            const w = container.clientWidth || 0;
            if (w > 0 && Math.abs(w - lastRenderedWidth) > 24) {
                renderWidget();
            }
        }, 260);
    };

    if (typeof container._valuonTurnstileCleanup === 'function') {
        container._valuonTurnstileCleanup();
    }
    window.addEventListener('themeChange', handleContextChange);
    window.addEventListener('lang-changed', handleContextChange);
    window.addEventListener('resize', handleResize);
    const cleanup = () => {
        window.removeEventListener('themeChange', handleContextChange);
        window.removeEventListener('lang-changed', handleContextChange);
        window.removeEventListener('resize', handleResize);
        if (resizeTimer) { clearTimeout(resizeTimer); resizeTimer = null; }
        if (container._valuonTurnstileCleanup === cleanup) {
            delete container._valuonTurnstileCleanup;
        }
    };
    container._valuonTurnstileCleanup = cleanup;

    attempt();
    return cleanup;
}

const onDemandTurnstileWidgets = new Map();

/**
 * Removes any on-demand Turnstile widget rendered in the given container.
 */
export function clearTurnstileOnDemand(containerId) {
    const prevId = onDemandTurnstileWidgets.get(containerId);
    if (prevId !== undefined && typeof turnstile !== 'undefined') {
        try { turnstile.remove(prevId); } catch (_) { /* ignore */ }
    }
    onDemandTurnstileWidgets.delete(containerId);
    const container = document.getElementById(containerId);
    if (container) container.innerHTML = '';
}

/**
 * Executes a Cloudflare Turnstile check on demand (interaction-only).
 * Invisible for ~95% of real users; reveals the challenge inline only when needed.
 */
export async function executeTurnstileOnDemand({ containerId, sitekey, theme = 'auto', timeoutMs = 45000 }) {
    const container = document.getElementById(containerId);
    if (!container) throw new Error('turnstile_container_missing');

    let ready = await waitForTurnstileReady(6000);
    if (!ready) {
        ready = await reloadTurnstileScript();
    }
    if (!ready || typeof turnstile === 'undefined') {
        throw new Error('turnstile_unavailable');
    }

    clearTurnstileOnDemand(containerId);

    const resolvedTheme = theme === 'auto'
        ? (document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light')
        : theme;
    const resolvedLang = resolveTurnstileLang();

    return new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            clearTurnstileOnDemand(containerId);
            reject(new Error('turnstile_timeout'));
        }, timeoutMs);

        const done = (fn, val) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            fn(val);
        };

        try {
            const widgetId = turnstile.render(`#${containerId}`, {
                sitekey,
                theme: resolvedTheme,
                language: resolvedLang,
                size: 'flexible',
                execution: 'execute',
                appearance: 'interaction-only',
                callback: (token) => done(resolve, token),
                'error-callback': () => {
                    clearTurnstileOnDemand(containerId);
                    done(reject, new Error('turnstile_error'));
                },
                'expired-callback': () => {
                    clearTurnstileOnDemand(containerId);
                    done(reject, new Error('turnstile_expired'));
                },
                'timeout-callback': () => {
                    clearTurnstileOnDemand(containerId);
                    done(reject, new Error('turnstile_timeout'));
                },
            });
            onDemandTurnstileWidgets.set(containerId, widgetId);
            turnstile.execute(widgetId);
        } catch (err) {
            clearTurnstileOnDemand(containerId);
            done(reject, err);
        }
    });
}

const RESEND_COOLDOWN_PREFIX = 'valuon_resend_cd:';

export function getResendCooldownLeft(email) {
    if (!email) return 0;
    try {
        const key = RESEND_COOLDOWN_PREFIX + String(email).trim().toLowerCase();
        const until = Number(sessionStorage.getItem(key) || '0');
        if (!Number.isFinite(until) || until <= Date.now()) {
            if (until) sessionStorage.removeItem(key);
            return 0;
        }
        return Math.ceil((until - Date.now()) / 1000);
    } catch (_) {
        return 0;
    }
}

export function setResendCooldown(email, seconds = 60) {
    if (!email) return;
    try {
        const key = RESEND_COOLDOWN_PREFIX + String(email).trim().toLowerCase();
        sessionStorage.setItem(key, String(Date.now() + seconds * 1000));
    } catch (_) { /* ignore */ }
}
