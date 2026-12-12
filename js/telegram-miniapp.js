// Telegram Mini App (WebApp) seamless auth & native UI adapter.
// Dormant on regular web browsers / PWA — activates only when launched inside Telegram with valid initData.
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './supabase-client.js?v=202612121319';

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

// Auto-initialize UI chrome as soon as module loads in Telegram Mini App
if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => initTelegramMiniAppUI(), { once: true });
    } else {
        initTelegramMiniAppUI();
    }
}
