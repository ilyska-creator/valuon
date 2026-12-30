import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.111.0/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './supabase-client.js?v=202612301953';

// Dedicated storage key & sessionStorage so /founder sign-in and sign-out
// never affect the regular buyer/business cabinet session.
export const FOUNDER_AUTH_STORAGE_KEY = 'valuon-founder-auth-token';
const FUNCTIONS_BASE = `${SUPABASE_URL.replace(/\/+$/, '')}/functions/v1`;
export const FOUNDER_API_URL = `${FUNCTIONS_BASE}/founder-api`;
export const FOUNDER_LOGIN_URL = `${FUNCTIONS_BASE}/founder-login`;

const founderSessionStorage = {
    getItem(key) {
        try {
            return window.sessionStorage.getItem(key);
        } catch (_) {
            return null;
        }
    },
    setItem(key, value) {
        try {
            window.sessionStorage.setItem(key, value);
        } catch (_) { /* storage unavailable */ }
    },
    removeItem(key) {
        try {
            window.sessionStorage.removeItem(key);
        } catch (_) { /* storage unavailable */ }
    },
};

export const founderSupabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: {
        storageKey: FOUNDER_AUTH_STORAGE_KEY,
        storage: founderSessionStorage,
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: false,
    },
});

export async function getFounderAccessToken() {
    const { data, error } = await founderSupabase.auth.getSession();
    if (error || !data?.session?.access_token) return null;
    return data.session.access_token;
}

export async function founderLoginWithUsername(username, password, captchaToken) {
    const res = await fetch(FOUNDER_LOGIN_URL, {
        method: 'POST',
        cache: 'no-store',
        credentials: 'omit',
        headers: {
            'apikey': SUPABASE_ANON_KEY,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            username: String(username ?? '').trim(),
            password: String(password ?? ''),
            captchaToken: String(captchaToken ?? '').trim(),
        }),
    });

    let data = null;
    try {
        data = await res.json();
    } catch (_) {
        data = null;
    }

    if (!res.ok) {
        const code = (data && typeof data.error === 'string') ? data.error : `http_${res.status}`;
        const err = new Error(code);
        err.status = res.status;
        err.code = code;
        err.payload = data;
        throw err;
    }

    const accessToken = data?.session?.access_token;
    const refreshToken = data?.session?.refresh_token;
    if (!accessToken || !refreshToken) {
        const err = new Error('invalid_session');
        err.status = 500;
        err.code = 'invalid_session';
        throw err;
    }

    const { error: setErr } = await founderSupabase.auth.setSession({
        access_token: accessToken,
        refresh_token: refreshToken,
    });
    if (setErr) {
        const err = new Error('session_store_failed');
        err.status = 500;
        err.code = 'session_store_failed';
        throw err;
    }

    return data.session;
}

export async function callFounderApi(payload) {
    const token = await getFounderAccessToken();
    if (!token) {
        const err = new Error('unauthorized');
        err.status = 401;
        err.code = 'unauthorized';
        throw err;
    }

    const res = await fetch(FOUNDER_API_URL, {
        method: 'POST',
        cache: 'no-store',
        credentials: 'omit',
        headers: {
            'Authorization': `Bearer ${token}`,
            'apikey': SUPABASE_ANON_KEY,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload || {}),
    });

    let data = null;
    try {
        data = await res.json();
    } catch (_) {
        data = null;
    }

    if (!res.ok) {
        const code = (data && typeof data.error === 'string') ? data.error : `http_${res.status}`;
        const err = new Error(code);
        err.status = res.status;
        err.code = code;
        err.payload = data;
        throw err;
    }

    return data;
}

export async function verifyFounderTotp(code) {
    const data = await callFounderApi({
        action: 'verify_totp',
        code: String(code ?? '').replace(/\s+/g, ''),
    });

    const accessToken = data?.session?.access_token;
    const refreshToken = data?.session?.refresh_token;
    if (!accessToken || !refreshToken) {
        const err = new Error('mfa_session_failed');
        err.status = 500;
        err.code = 'mfa_session_failed';
        throw err;
    }

    const { error: setErr } = await founderSupabase.auth.setSession({
        access_token: accessToken,
        refresh_token: refreshToken,
    });
    if (setErr) {
        const err = new Error('session_store_failed');
        err.status = 500;
        err.code = 'session_store_failed';
        throw err;
    }

    return data.session;
}

export async function founderSignOut() {
    try {
        const token = await getFounderAccessToken();
        if (token) {
            await fetch(FOUNDER_API_URL, {
                method: 'POST',
                cache: 'no-store',
                credentials: 'omit',
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'apikey': SUPABASE_ANON_KEY,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ action: 'logout' }),
            });
        }
    } catch (_) { /* ignore network errors on server session revoke */ }

    try {
        await founderSupabase.auth.signOut({ scope: 'local' });
    } catch (_) { /* ignore network errors on sign out */ }
    founderSessionStorage.removeItem(FOUNDER_AUTH_STORAGE_KEY);
}
