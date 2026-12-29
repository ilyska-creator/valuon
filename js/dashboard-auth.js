import { supabase, SUPABASE_URL, SUPABASE_ANON_KEY } from './supabase-client.js?v=202612291144';
import { logError } from './security.js?v=202612291144';
import { getTelegramWebApp, isTelegramMiniApp, tryTelegramMiniAppAuth, initTelegramMiniAppUI } from './telegram-miniapp.js?v=202612291144';
import { clearOfflineSnapshots } from './offline-cache.js?v=202612291144';

if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    console.error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY');
}

export async function getAuthSession() {
    const { data: { session } } = await supabase.auth.getSession();
    return { session, client: supabase };
}

let logoutBound = false;
let isExplicitLogout = false;
let requireAuthInFlight = null;
let profileCache = { userId: null, data: null, promise: null };

export function markExplicitLogout() {
    isExplicitLogout = true;
    clearOfflineSnapshots();
}

export function invalidateProfileCache() {
    profileCache = { userId: null, data: null, promise: null };
}

if (typeof window !== 'undefined') {
    ['phone-changed', 'currency-changed', 'valuon:profile-updated'].forEach((evt) => {
        window.addEventListener(evt, invalidateProfileCache);
    });
}

/**
 * Shared per-page-load cached profile fetch so dashboard-items, dashboard-notifications,
 * phone-utils, and receipts don't each fire redundant SELECTs against `profiles`.
 */
export async function getCurrentProfile(client, userId, { force = false } = {}) {
    if (!client || !userId) return null;
    if (!force && profileCache.userId === userId) {
        if (profileCache.data !== null) return profileCache.data;
        if (profileCache.promise) return profileCache.promise;
    }

    if (navigator.onLine === false) return null;

    const fetchPromise = (async () => {
        try {
            const { data, error } = await client
                .from('profiles')
                .select('id, first_name, last_name, currency, phone, phone_verified, expiry_alerts, calendar_promo_dismissed, timezone')
                .eq('id', userId)
                .maybeSingle();
            if (error) {
                if (profileCache.userId === userId) {
                    profileCache.promise = null;
                }
                return null;
            }
            const resolved = data || {};
            try {
                const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
                if (data?.id && browserTz && browserTz.length <= 64 && resolved.timezone !== browserTz) {
                    resolved.timezone = browserTz;
                    client.from('profiles').update({ timezone: browserTz }).eq('id', userId).then(() => {}, () => {});
                }
            } catch (_) { /* ignore */ }
            if (profileCache.userId === userId) {
                profileCache.data = resolved;
                profileCache.promise = null;
            }
            return resolved;
        } catch (_) {
            if (profileCache.userId === userId) {
                profileCache.promise = null;
            }
            return null;
        }
    })();

    profileCache = { userId, data: null, promise: fetchPromise };
    return fetchPromise;
}

function getCachedOfflineUser() {
    try {
        const re = /^sb-[a-z0-9-]+-auth-token$/i;
        for (const st of [localStorage, sessionStorage]) {
            for (let i = 0; i < st.length; i++) {
                const k = st.key(i);
                if (!k || !re.test(k)) continue;
                const parsed = JSON.parse(st.getItem(k) || 'null');
                if (parsed && parsed.user && parsed.user.id) return parsed.user;
            }
        }
    } catch (_) {}
    return null;
}

function hasStoredRefreshToken() {
    try {
        const re = /^sb-[a-z0-9-]+-auth-token$/i;
        for (const st of [localStorage, sessionStorage]) {
            for (let i = 0; i < st.length; i++) {
                const k = st.key(i);
                if (!k || !re.test(k)) continue;
                const parsed = JSON.parse(st.getItem(k) || 'null');
                if (parsed && parsed.refresh_token) return true;
            }
        }
    } catch (_) {}
    return false;
}

export function resolveAppRoute(slug) {
    const isLocal = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
    if (slug === 'index') return isLocal ? 'index.html' : '/';
    return isLocal ? `${slug}.html` : `/${slug}`;
}

export function setupLogout(currentClient) {
    if (logoutBound) return;
    logoutBound = true;
    document.querySelectorAll('#logout-btn, #logout-btn-mobile').forEach(btn => {
        btn.addEventListener('click', async () => {
            if (isExplicitLogout) return;
            isExplicitLogout = true;
            const clientToSignOut = currentClient || supabase;
            try {
                const { error } = await clientToSignOut.auth.signOut({ scope: 'local' });
                if (error) throw error;
                const state = await clientToSignOut.auth.getSession();
                if (state.error || state.data?.session) throw state.error || new Error('Session still active');
            } catch (err) {
                isExplicitLogout = false;
                logError('auth:logout', err);
                const message = window.t('logout_failed');
                if (window.showToast) window.showToast(message, 'error');
                else window.alert(message);
                return;
            }
            try {
                await resetDashboardSession();
                localStorage.removeItem('valuon-remember-email');
                localStorage.removeItem('valuon-remember-login');
                localStorage.removeItem('valuon-sidebar-profile');
                sessionStorage.clear();
            } finally {
                window.location.href = resolveAppRoute(isTelegramMiniApp() ? 'login' : 'index');
            }
        });
    });
}

let authListenerBound = false;
let dashboardUserId = null;
const bindInFlight = new Map();

function resetDashboardSession() {
    invalidateProfileCache();
    window.dispatchEvent(new Event('valuon:dashboard-session-reset'));
    return clearOfflineSnapshots();
}

async function bindPendingReceiptsOnce(client, user) {
    if (!client || !user?.id) return;
    const emailPart = String(user.email || '').trim().toLowerCase();
    const bindKey = `valuon-bound-pending:${user.id}:${emailPart}`;
    try {
        if (sessionStorage.getItem(bindKey)) return;
    } catch (_) { /* storage unavailable */ }

    if (bindInFlight.has(bindKey)) {
        return bindInFlight.get(bindKey);
    }

    const promise = (async () => {
        try {
            const { data, error } = await client.rpc('bind_pending_receipts');
            if (!error) {
                try { sessionStorage.setItem(bindKey, '1'); } catch (_) { /* ignore */ }
                const boundNum = typeof data === 'number' ? data : (Array.isArray(data) ? data.length : Number(data?.bound_count || 0));
                if (boundNum > 0 && typeof window !== 'undefined') {
                    window.dispatchEvent(new CustomEvent('valuon:receipts-updated', { detail: { source: 'bind_pending_receipts', count: boundNum } }));
                }
            }
        } catch (_) { /* non-critical */ }
        finally {
            bindInFlight.delete(bindKey);
        }
    })();

    bindInFlight.set(bindKey, promise);
    return promise;
}

function watchDashboardSession(client, userId) {
    if (authListenerBound) return;
    dashboardUserId = userId;
    authListenerBound = true;
    client.auth.onAuthStateChange((event, nextSession) => {
        if (nextSession?.user?.id && nextSession.user.id !== dashboardUserId) {
            dashboardUserId = nextSession.user.id;
            resetDashboardSession().finally(() => window.location.reload());
            return;
        }
        if (event === 'USER_UPDATED' && nextSession?.user) {
            invalidateProfileCache();
            bindPendingReceiptsOnce(client, nextSession.user);
            return;
        }
        if (event === 'SIGNED_OUT') {
            dashboardUserId = null;
            resetDashboardSession();
            if (isExplicitLogout) return;
            // Re-check after a short grace window in case another tab just rotated the refresh token
            setTimeout(async () => {
                if (isExplicitLogout) return;
                try {
                    const { data } = await client.auth.getSession();
                    if (data?.session) {
                        if (!dashboardUserId) window.location.reload();
                        return;
                    }
                } catch (_) {}
                const rawHash = (window.location.hash && !/^#tgWebApp/i.test(window.location.hash)) ? window.location.hash : '';
                const hash = rawHash || (window.__targetView ? `#${window.__targetView}` : '');
                const target = `${window.location.pathname}${window.location.search}${hash}`;
                const loginBase = resolveAppRoute('login');
                window.location.href = (target && target !== '/' && !target.startsWith('/login'))
                    ? `${loginBase}?redirect=${encodeURIComponent(target)}`
                    : loginBase;
            }, 350);
        }
    });
}

async function resolveAuthInternal() {
    initTelegramMiniAppUI();
    let { session, client } = await getAuthSession();

    // If session is temporarily null on wake-up / flaky network but a refresh token exists, retry once before redirecting
    if (!session && hasStoredRefreshToken()) {
        await new Promise((r) => setTimeout(r, 450));
        try {
            const { data } = await client.auth.refreshSession();
            session = data?.session || (await client.auth.getSession()).data?.session || null;
        } catch (_) {
            session = (await client.auth.getSession()).data?.session || null;
        }
    }

    // In Telegram Mini App, verify the cached WebView session is still linked to this Telegram user.
    // If phone/Telegram was unlinked (from web or inside TMA), clear the stale local session.
    if (session?.user?.id && isTelegramMiniApp()) {
        const tgUserId = Number(getTelegramWebApp()?.initDataUnsafe?.user?.id || 0);
        if (Number.isSafeInteger(tgUserId) && tgUserId > 0) {
            try {
                const { data: tgProf, error: tgProfErr } = await client
                    .from('profiles')
                    .select('telegram_chat_id')
                    .eq('id', session.user.id)
                    .maybeSingle();
                if (!tgProfErr && Number(tgProf?.telegram_chat_id || 0) !== tgUserId) {
                    invalidateProfileCache();
                    await client.auth.signOut({ scope: 'local' }).catch(() => {});
                    session = null;
                }
            } catch (_) {
                // Transient network error — don't drop session on flaky connection
            }
        }
    }

    // Seamless 1-click auto-login when opened inside Telegram Mini App
    if (!session && isTelegramMiniApp()) {
        const tmaRes = await tryTelegramMiniAppAuth(client);
        if (tmaRes?.session) {
            session = tmaRes.session;
        }
    }

    // Offline PWA read-only fallback: if offline and access_token expired, boot with cached user instead of redirecting to /login
    if (!session && typeof navigator !== 'undefined' && navigator.onLine === false) {
        const cachedUser = getCachedOfflineUser();
        if (cachedUser) {
            watchDashboardSession(client, cachedUser.id);
            return { user: cachedUser, client, offline: true };
        }
    }

    if (!session) {
        const searchParams = new URLSearchParams(window.location.search);
        const hashParams = new URLSearchParams((window.location.hash || '').replace(/^#/, ''));
        const oauthErr = searchParams.get('error') || hashParams.get('error');
        const loginBase = resolveAppRoute('login');
        if (oauthErr) {
            window.location.href = `${loginBase}?oauth_error=${encodeURIComponent(oauthErr)}`;
            return null;
        }
        const rawHash = (window.location.hash && !/^#tgWebApp/i.test(window.location.hash)) ? window.location.hash : '';
        const hash = rawHash || (window.__targetView ? `#${window.__targetView}` : '');
        const target = `${window.location.pathname}${window.location.search}${hash}`;
        const loginUrl = (target && target !== '/' && !target.startsWith('/login'))
            ? `${loginBase}?redirect=${encodeURIComponent(target)}`
            : loginBase;
        window.location.href = loginUrl;
        return null;
    }
    watchDashboardSession(client, session.user.id);
    // Run pending receipt binding in background so initial dashboard/business render isn't blocked
    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
        bindPendingReceiptsOnce(client, session.user).catch(() => {});
    }
    return { user: session.user, client };
}

export async function requireAuth() {
    if (!requireAuthInFlight) {
        requireAuthInFlight = resolveAuthInternal().finally(() => {
            requireAuthInFlight = null;
        });
    }
    return requireAuthInFlight;
}
