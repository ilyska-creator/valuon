/**
 * Google Identity Services (GSI) integration for Supabase signInWithIdToken.
 * Shows "Valuon" (valuon.online) in Google's sign-in window instead of *.supabase.co.
 * Gracefully falls back to the existing #google-oauth-btn (signInWithOAuth) on non-prod
 * origins or if accounts.google.com is blocked.
 */

const GOOGLE_CLIENT_ID = '422568054112-n61uqq6vp15d232nmtg1k8ft0qcbp26b.apps.googleusercontent.com';
const GSI_SCRIPT_URL = 'https://accounts.google.com/gsi/client';
const ALLOWED_ORIGINS = new Set(['https://valuon.online', 'https://www.valuon.online']);

let gsiScriptPromise = null;

function loadGsiScript() {
    if (typeof window === 'undefined') return Promise.resolve(false);
    if (window.google?.accounts?.id) return Promise.resolve(true);
    if (gsiScriptPromise) return gsiScriptPromise;

    gsiScriptPromise = new Promise((resolve) => {
        const existing = document.querySelector(`script[src="${GSI_SCRIPT_URL}"]`);
        if (existing) {
            existing.addEventListener('load', () => resolve(Boolean(window.google?.accounts?.id)), { once: true });
            existing.addEventListener('error', () => resolve(false), { once: true });
            return;
        }
        const s = document.createElement('script');
        s.src = GSI_SCRIPT_URL;
        s.async = true;
        s.defer = true;
        s.onload = () => resolve(Boolean(window.google?.accounts?.id));
        s.onerror = () => resolve(false);
        document.head.appendChild(s);
    });
    return gsiScriptPromise;
}

async function generateNoncePair() {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    const rawNonce = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    const encoded = new TextEncoder().encode(rawNonce);
    const hashBuf = await crypto.subtle.digest('SHA-256', encoded);
    const hashedNonce = Array.from(new Uint8Array(hashBuf), (b) => b.toString(16).padStart(2, '0')).join('');
    return { rawNonce, hashedNonce };
}

function resolveGsiLocale() {
    const raw = (typeof window.getValuonLang === 'function' ? window.getValuonLang() : document.documentElement.lang) || 'en';
    const code = String(raw).toLowerCase().split(/[-_]/)[0];
    return ['en', 'ru', 'et', 'de', 'fr', 'es'].includes(code) ? code : 'en';
}

export async function mountGoogleGsi({
    slotEl,
    fallbackBtn,
    supabase,
    getRedirectUrl,
    setSessionOnly,
    onSuccess,
    onError,
}) {
    if (!slotEl || !fallbackBtn || !supabase) return false;
    if (!ALLOWED_ORIGINS.has(window.location.origin)) return false;
    if (!window.crypto?.subtle) return false;

    const loaded = await loadGsiScript();
    if (!loaded || !window.google?.accounts?.id) return false;

    let currentRawNonce = '';
    let isSigningIn = false;

    async function initAndRender() {
        if (!slotEl.isConnected) return;
        const { rawNonce, hashedNonce } = await generateNoncePair();
        currentRawNonce = rawNonce;

        window.google.accounts.id.initialize({
            client_id: GOOGLE_CLIENT_ID,
            nonce: hashedNonce,
            ux_mode: 'popup',
            auto_select: false,
            itp_support: true,
            callback: async (response) => {
                if (isSigningIn) return;
                const token = response?.credential;
                if (!token) {
                    onError?.(new Error('missing_google_credential'));
                    return;
                }
                isSigningIn = true;
                slotEl.classList.add('is-busy');
                try {
                    if (typeof setSessionOnly === 'function') setSessionOnly(false);
                    const { data, error } = await supabase.auth.signInWithIdToken({
                        provider: 'google',
                        token,
                        nonce: currentRawNonce,
                    });
                    if (error || !data?.session) {
                        throw error || new Error('google_id_token_failed');
                    }
                    try {
                        await supabase.rpc('bind_pending_receipts');
                    } catch (_) { /* non-fatal */ }

                    const redirect = typeof getRedirectUrl === 'function' ? getRedirectUrl() : '/dashboard';
                    const targetUrl = new URL(redirect, window.location.href);
                    if (targetUrl.hash && /^#view-/i.test(targetUrl.hash)) {
                        try { sessionStorage.setItem('dashboard-view', targetUrl.hash.slice(1)); } catch (_) {}
                    }
                    if (typeof onSuccess === 'function') {
                        await onSuccess(targetUrl.href);
                    } else {
                        window.location.href = targetUrl.href;
                    }
                } catch (err) {
                    isSigningIn = false;
                    slotEl.classList.remove('is-busy');
                    onError?.(err);
                    // Re-generate fresh nonce for next attempt
                    initAndRender().catch(() => {});
                }
            },
        });

        const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
        const btnWidth = Math.min(400, Math.max(240, Math.round(slotEl.parentElement?.clientWidth || fallbackBtn.offsetWidth || 340)));

        slotEl.innerHTML = '';
        window.google.accounts.id.renderButton(slotEl, {
            type: 'standard',
            theme: isDark ? 'filled_black' : 'outline',
            size: 'large',
            text: 'continue_with',
            shape: 'pill',
            logo_alignment: 'center',
            width: btnWidth,
            locale: resolveGsiLocale(),
        });

        slotEl.classList.remove('hidden');
        fallbackBtn.classList.add('hidden');
    }

    try {
        await initAndRender();
    } catch (_) {
        slotEl.classList.add('hidden');
        fallbackBtn.classList.remove('hidden');
        return false;
    }

    let rerenderTimer = null;
    const scheduleRerender = () => {
        if (isSigningIn) return;
        clearTimeout(rerenderTimer);
        rerenderTimer = setTimeout(() => {
            if (!slotEl.classList.contains('hidden')) {
                initAndRender().catch(() => {});
            }
        }, 80);
    };

    window.addEventListener('themeChange', scheduleRerender);
    window.addEventListener('lang-changed', scheduleRerender);
    return true;
}
