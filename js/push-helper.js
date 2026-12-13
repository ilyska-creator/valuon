// Shared Web Push subscription helper (used by dashboard-notifications Phase 2 & dashboard-settings)

export const VAPID_PUBLIC_KEY = 'BM8PQ-efLG9aF1Aed640ahohayqvpbTy2aF6gd21Ao0cUmHhTn3PFNr1cfZBZQVt8LLsbQNbaRs6PiaD05YuDk4';

function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = atob(base64);
    const output = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; i++) output[i] = rawData.charCodeAt(i);
    return output;
}

/**
 * Subscribes the current browser/PWA to Web Push and saves the subscription to Supabase.
 * Pass `permissionPromise` created synchronously inside the click handler for iOS Safari compatibility.
 */
export async function subscribeWebPush(client, userId, lang = 'en', { permissionPromise = null } = {}) {
    if (!client || !userId) return { ok: false, reason: 'no_auth' };
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
        return { ok: false, reason: 'unsupported' };
    }

    const permission = Notification.permission === 'granted'
        ? 'granted'
        : await (permissionPromise || Notification.requestPermission());

    if (permission !== 'granted') {
        window.dispatchEvent(new CustomEvent('valuon:pwa-prompt-changed'));
        return { ok: false, reason: permission === 'denied' ? 'denied' : 'dismissed' };
    }

    const SW_READY_TIMEOUT_MS = 8000;
    let swTimer;
    const reg = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise((_, reject) => {
            swTimer = setTimeout(() => reject(new Error('sw_timeout')), SW_READY_TIMEOUT_MS);
        }),
    ]).catch((err) => {
        if (err?.message === 'sw_timeout') return null;
        throw err;
    }).finally(() => clearTimeout(swTimer));

    if (!reg) {
        return { ok: false, reason: 'sw_timeout' };
    }
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
        sub = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
        });
    }

    const json = sub.toJSON();
    const p256dh = json?.keys?.p256dh || '';
    const authKey = json?.keys?.auth || '';
    if (!sub.endpoint || !p256dh || !authKey) {
        throw new Error('Incomplete push subscription');
    }

    const supportedLangs = ['en', 'ru', 'et', 'de', 'fr', 'es'];
    const rawLang = typeof lang === 'string' ? lang.trim().toLowerCase().slice(0, 2) : 'en';
    const normLang = supportedLangs.includes(rawLang) ? rawLang : 'en';

    const { error: saveErr } = await client
        .from('push_subscriptions')
        .upsert({
            user_id: userId,
            endpoint: sub.endpoint,
            p256dh,
            auth: authKey,
            lang: normLang,
            user_agent: (navigator.userAgent || '').slice(0, 250),
            updated_at: new Date().toISOString(),
        }, { onConflict: 'endpoint' });

    if (saveErr) throw saveErr;

    client.functions.invoke('send-push', { body: { test: true } }).catch(() => {});
    window.dispatchEvent(new CustomEvent('valuon:push-subscribed'));
    window.dispatchEvent(new CustomEvent('valuon:pwa-prompt-changed'));
    return { ok: true };
}
