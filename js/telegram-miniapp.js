// Telegram Mini App (WebApp) seamless auth & native UI adapter.
// Dormant on regular web browsers / PWA — activates only when launched inside Telegram with valid initData.
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './supabase-client.js?v=202612121515';

const SUPPORTED_LANGS = ['en', 'ru', 'et', 'de', 'fr', 'es'];

export function getTelegramWebApp() {
    if (typeof window === 'undefined') return null;
    const tg = window.Telegram?.WebApp;
    if (!tg || typeof tg.initData !== 'string' || !tg.initData.trim()) return null;
    return tg;
}

export function isTelegramMiniApp() {
    return Boolean(getTelegramWebApp());
}

function normalizeTgLang(raw) {
    const code = String(raw || '').toLowerCase().split(/[-_]/)[0];
    return SUPPORTED_LANGS.includes(code) ? code : '';
}

function syncTelegramChromeColors(tg) {
    if (!tg) return;
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const bg = isDark ? '#0a0a0f' : '#f8fafc';
    try {
        if (typeof tg.setHeaderColor === 'function') tg.setHeaderColor(bg);
        if (typeof tg.setBackgroundColor === 'function') tg.setBackgroundColor(bg);
    } catch (_) { /* older Telegram clients */ }
}

let uiInitialized = false;

export function initTelegramMiniAppUI() {
    if (uiInitialized) return false;
    const tg = getTelegramWebApp();
    if (!tg) return false;
    uiInitialized = true;

    document.documentElement.classList.add('tg-miniapp');

    try {
        tg.ready();
        tg.expand();
    } catch (_) {}

    // Sync language on first launch inside Telegram if user hasn't explicitly picked one
    try {
        if (!localStorage.getItem('valuon-lang')) {
            const tgLang = normalizeTgLang(tg.initDataUnsafe?.user?.language_code);
            if (tgLang) {
                localStorage.setItem('valuon-lang', tgLang);
                document.documentElement.lang = tgLang;
            }
        }
    } catch (_) {}

    // Sync theme with Telegram colorScheme if user hasn't manually set a Valuon theme
    try {
        if (!localStorage.getItem('valuon-theme') && tg.colorScheme) {
            const scheme = tg.colorScheme === 'dark' ? 'dark' : 'light';
            if (scheme === 'dark') {
                document.documentElement.setAttribute('data-theme', 'dark');
            } else {
                document.documentElement.removeAttribute('data-theme');
            }
        }
    } catch (_) {}

    syncTelegramChromeColors(tg);
    window.addEventListener('theme-changed', () => syncTelegramChromeColors(tg));
    try {
        if (typeof tg.onEvent === 'function') {
            tg.onEvent('themeChanged', () => {
                if (!localStorage.getItem('valuon-theme')) {
                    if (tg.colorScheme === 'dark') {
                        document.documentElement.setAttribute('data-theme', 'dark');
                    } else {
                        document.documentElement.removeAttribute('data-theme');
                    }
                    syncTelegramChromeColors(tg);
                }
            });
        }
    } catch (_) {}

    // Native Telegram HapticFeedback on navigation & interactive taps
    if (tg.HapticFeedback && typeof tg.HapticFeedback.impactOccurred === 'function') {
        document.addEventListener('click', (e) => {
            const target = e.target?.closest?.('.bottom-nav-item, .nav-item, .tab-btn, .items-tab-btn, .receipts-tab-btn, .buyer-qr-btn');
            if (target) {
                try { tg.HapticFeedback.impactOccurred('light'); } catch (_) {}
            }
        }, { passive: true });
    }

    // Native BackButton integration for open modals
    if (tg.BackButton) {
        const getTopOpenModal = () => {
            const modals = Array.from(document.querySelectorAll('.modal.open, .modal.active, .modal-overlay.open, .modal-overlay.active, .custom-modal.active'));
            return modals.length ? modals[modals.length - 1] : null;
        };

        const syncBackButton = () => {
            try {
                if (getTopOpenModal()) {
                    tg.BackButton.show();
                } else {
                    tg.BackButton.hide();
                }
            } catch (_) {}
        };

        try {
            tg.BackButton.onClick(() => {
                const top = getTopOpenModal();
                if (!top) {
                    tg.BackButton.hide();
                    return;
                }
                const closeBtn = top.querySelector('.modal-close, .close-modal, [data-modal-close], button[aria-label*="Close"], button[aria-label*="Закрыть"]');
                if (closeBtn) {
                    closeBtn.click();
                } else {
                    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                }
                setTimeout(syncBackButton, 80);
            });
        } catch (_) {}

        const observer = new MutationObserver(syncBackButton);
        if (document.body) {
            observer.observe(document.body, { attributes: true, subtree: true, attributeFilter: ['class', 'aria-hidden'] });
        }
        syncBackButton();
    }

    // Expose native Telegram QR scanner helper
    window.openTelegramQrScanner = (onScan, promptText) => {
        if (typeof tg.showScanQrPopup !== 'function') return false;
        try {
            const handler = (data) => {
                const text = typeof data === 'string' ? data : (data?.data || '');
                if (!text) return false;
                try { tg.HapticFeedback?.notificationOccurred?.('success'); } catch (_) {}
                try { tg.closeScanQrPopup(); } catch (_) {}
                if (typeof onScan === 'function') onScan(text);
                return true;
            };
            tg.showScanQrPopup({ text: promptText || 'Scan Valuon receipt QR' }, handler);
            return true;
        } catch (_) {
            return false;
        }
    };

    return true;
}

let tgAuthInFlight = null;

/**
 * Attempts 1-click passwordless Supabase Auth using Telegram WebApp initData.
 * Returns { session, linked, telegramUser } or null if not in Telegram Mini App.
 */
export async function tryTelegramMiniAppAuth(supabaseClient) {
    const tg = getTelegramWebApp();
    if (!tg || !supabaseClient) return null;

    if (tgAuthInFlight) return tgAuthInFlight;

    tgAuthInFlight = (async () => {
        try {
            const res = await fetch(`${SUPABASE_URL}/functions/v1/telegram-webapp-auth`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    apikey: SUPABASE_ANON_KEY,
                },
                body: JSON.stringify({ initData: tg.initData }),
            });

            const data = await res.json().catch(() => null);
            if (!res.ok || !data) {
                return { session: null, linked: false, error: data?.error || 'auth_failed' };
            }

            if (!data.linked || !data.token_hash) {
                return { session: null, linked: false, telegramUser: data.telegramUser || null };
            }

            if (data.lang && SUPPORTED_LANGS.includes(data.lang)) {
                try {
                    if (!localStorage.getItem('valuon-lang')) {
                        localStorage.setItem('valuon-lang', data.lang);
                        document.documentElement.lang = data.lang;
                    }
                } catch (_) {}
            }

            const { data: otpData, error: otpErr } = await supabaseClient.auth.verifyOtp({
                token_hash: data.token_hash,
                type: 'magiclink',
            });

            if (otpErr || !otpData?.session) {
                console.error('[tma] verifyOtp failed:', otpErr?.message);
                return { session: null, linked: true, error: 'otp_failed' };
            }

            return { session: otpData.session, linked: true };
        } catch (err) {
            console.error('[tma] auth error:', err);
            return { session: null, linked: false, error: 'network_error' };
        } finally {
            tgAuthInFlight = null;
        }
    })();

    return tgAuthInFlight;
}

/**
 * Downloads a file natively inside Telegram Mini App (iOS/Android/Desktop),
 * avoiding broken <a download> on blob: URLs in mobile WebViews.
 * Returns true if handled by Telegram WebApp, false on regular web browsers.
 */
export function downloadFileInMiniApp(url, fileName) {
    const tg = getTelegramWebApp();
    if (!tg || !url) return false;
    try {
        if (typeof tg.downloadFile === 'function') {
            tg.downloadFile({ url, file_name: fileName || 'receipt' });
            return true;
        }
        if (typeof tg.openLink === 'function') {
            tg.openLink(url, { try_instant_view: false });
            return true;
        }
    } catch (_) {}
    return false;
}

/**
 * Links the verified Telegram account (via initData) to the currently authenticated Valuon user.
 * Safe no-op outside Telegram Mini App.
 */
export async function linkTelegramInMiniApp(supabaseClient) {
    const tg = getTelegramWebApp();
    if (!tg || !supabaseClient) return false;

    try {
        const { data: { session } } = await supabaseClient.auth.getSession();
        const accessToken = session?.access_token;
        if (!accessToken) return false;

        const res = await fetch(`${SUPABASE_URL}/functions/v1/telegram-webapp-auth`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                apikey: SUPABASE_ANON_KEY,
                Authorization: `Bearer ${accessToken}`,
            },
            body: JSON.stringify({ action: 'link', initData: tg.initData }),
        });
        return res.ok;
    } catch (_) {
        return false;
    }
}

/**
 * Returns true if the email is a technical synthetic address created for passwordless Telegram-only accounts.
 */
export function isSyntheticTelegramEmail(email) {
    return typeof email === 'string' && /@telegram\.valuon\.local$/i.test(email.trim());
}

/**
 * Attaches the first real email to a Telegram-only (@telegram.valuon.local) account via Edge Function,
 * avoiding Supabase double-confirm to the non-existent synthetic address.
 */
/**
 * Pre-confirms the synthetic (@telegram.valuon.local) old-email half after supabase.auth.updateUser({ email })
 * so that clicking the single confirmation email sent to the user's real email completes the change.
 */
export async function confirmSyntheticEmailChange(supabaseClient) {
    if (!supabaseClient) return { ok: false, error: 'unauthorized' };
    const { data: { session } } = await supabaseClient.auth.getSession();
    const accessToken = session?.access_token;
    if (!accessToken) return { ok: false, error: 'unauthorized' };

    const res = await fetch(`${SUPABASE_URL}/functions/v1/telegram-webapp-auth`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            apikey: SUPABASE_ANON_KEY,
            Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ action: 'confirm_synthetic_email_change' }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
        return { ok: false, error: data?.error || 'confirm_step_failed' };
    }
    return { ok: true, preconfirmed: Boolean(data.preconfirmed) };
}

/**
 * 1-click onboarding / sign-in inside Telegram Mini App via native WebApp.requestContact().
 * Returns { session, isNew, boundCount } or { session: null, cancelled?, error? }.
 */
export async function requestTelegramContactOnboard(supabaseClient) {
    const tg = getTelegramWebApp();
    if (!tg || !supabaseClient) return { session: null, error: 'not_in_tma' };
    if (typeof tg.requestContact !== 'function') {
        return { session: null, error: 'request_contact_unsupported' };
    }

    const contactResult = await new Promise((resolve) => {
        let settled = false;
        const done = (val) => {
            if (settled) return;
            settled = true;
            resolve(val);
        };
        try {
            tg.requestContact((sent, event) => {
                if (!sent) {
                    done({ cancelled: true });
                    return;
                }
                const signedResp = typeof event?.response === 'string'
                    ? event.response
                    : (typeof event?.responseUnsafe === 'string' ? event.responseUnsafe : '');
                done({ sent: true, contactResponse: signedResp });
            });
        } catch (err) {
            done({ error: err?.message || 'request_contact_failed' });
        }
    });

    if (contactResult.cancelled) return { session: null, cancelled: true };
    if (contactResult.error) return { session: null, error: contactResult.error };

    // Fast path (Bot API 6.9+): signed contactResponse verified server-side immediately
    if (contactResult.contactResponse) {
        try {
            const res = await fetch(`${SUPABASE_URL}/functions/v1/telegram-webapp-auth`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    apikey: SUPABASE_ANON_KEY,
                },
                body: JSON.stringify({
                    action: 'onboard_contact',
                    initData: tg.initData,
                    contactResponse: contactResult.contactResponse,
                }),
            });
            const data = await res.json().catch(() => null);
            if (!res.ok || !data?.token_hash) {
                return { session: null, error: data?.error || 'onboard_failed' };
            }
            const { data: otpData, error: otpErr } = await supabaseClient.auth.verifyOtp({
                token_hash: data.token_hash,
                type: 'magiclink',
            });
            if (otpErr || !otpData?.session) {
                return { session: null, error: 'otp_failed' };
            }
            try { tg.HapticFeedback?.notificationOccurred?.('success'); } catch (_) {}
            return {
                session: otpData.session,
                isNew: Boolean(data.is_new),
                boundCount: Number(data.bound_count || 0),
            };
        } catch (err) {
            console.error('[tma] onboard_contact error:', err);
            return { session: null, error: 'network_error' };
        }
    }

    // Fallback for older Telegram clients: webhook processes shared contact, poll auth briefly
    for (let attempt = 0; attempt < 5; attempt++) {
        await new Promise((r) => setTimeout(r, 850));
        const res = await tryTelegramMiniAppAuth(supabaseClient);
        if (res?.session) {
            try { tg.HapticFeedback?.notificationOccurred?.('success'); } catch (_) {}
            return { session: res.session, isNew: false, boundCount: 0 };
        }
    }
    return { session: null, error: 'webhook_timeout' };
}

/**
 * Starts a Website "Sign in with Telegram" deep-link flow via @Valuonbot.
 */
export async function startTelegramWebLogin(lang) {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/telegram-web-login`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            apikey: SUPABASE_ANON_KEY,
        },
        body: JSON.stringify({ action: 'start', lang: lang || 'en' }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.token || !data?.poll_secret || !data?.bot_url) {
        throw new Error(data?.error || 'tg_web_login_start_failed');
    }
    return data;
}

/**
 * Polls a Website "Sign in with Telegram" token once.
 */
export async function pollTelegramWebLogin(token, pollSecret) {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/telegram-web-login`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            apikey: SUPABASE_ANON_KEY,
        },
        body: JSON.stringify({ action: 'poll', token, poll_secret: pollSecret }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) {
        return { status: 'error', error: data?.error || 'poll_failed' };
    }
    return data;
}

/**
 * Lazy-loads qrcode-generator (already allowed in CSP) and renders a crisp SVG QR
 * inside containerEl for desktop "Sign in with Telegram" scanning.
 */
let _qrLibPromise = null;
function loadQrLib() {
    if (typeof window === 'undefined') return Promise.resolve(null);
    if (typeof window.qrcode === 'function') return Promise.resolve(window.qrcode);
    if (_qrLibPromise) return _qrLibPromise;
    _qrLibPromise = new Promise((resolve) => {
        const script = document.createElement('script');
        script.src = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js';
        script.async = true;
        script.onload = () => resolve(typeof window.qrcode === 'function' ? window.qrcode : null);
        script.onerror = () => resolve(null);
        document.head.appendChild(script);
    });
    return _qrLibPromise;
}

export async function renderTelegramLoginQr(containerEl, url) {
    if (!containerEl || !url) return;
    try {
        const qrcodeFn = await loadQrLib();
        if (!qrcodeFn) return;
        const qr = qrcodeFn(0, 'M');
        qr.addData(String(url));
        qr.make();
        const svgTag = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
        const lang = typeof window.getValuonLang === 'function' ? window.getValuonLang() : 'en';
        const caption = lang === 'ru'
            ? 'Или отсканируйте камерой телефона'
            : (lang === 'et'
                ? 'Või skannige telefoni kaameraga'
                : (lang === 'uk'
                    ? 'Або відскануйте камерою телефону'
                    : (lang === 'lv'
                        ? 'Vai skenējiet ar tālruņa kameru'
                        : (lang === 'lt'
                            ? 'Arba nuskaitykite telefono kamera'
                            : 'Or scan with your phone camera'))));
        containerEl.innerHTML = `<div class="tg-web-qr-box">${svgTag}</div><span class="tg-web-qr-caption">${caption}</span>`;
        containerEl.classList.remove('hidden');
    } catch (_) {
        // Non-critical enhancement; deep-link button still works
    }
}

// Auto-initialize UI chrome as soon as module loads in Telegram Mini App
if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => initTelegramMiniAppUI(), { once: true });
    } else {
        initTelegramMiniAppUI();
    }
}
