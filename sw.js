// Valuon Service Worker — Stage 1 (App Shell + Static Cache + Offline Fallback + Web Push)
const CACHE_VERSION = 'valuon-static-202701020458';
const ASSET_VERSION = CACHE_VERSION.replace(/^valuon-static-/, '');
const OFFLINE_URL = '/offline.html';

// Public HTML routes + static dashboard app shell safe to cache (normalized by pathname, no query strings).
// Note: dashboard.html contains only static shell markup; all user data is fetched client-side via Supabase.
const CACHEABLE_NAV_PATHS = new Set([
    '/',
    '/index.html',
    '/dashboard',
    '/dashboard.html',
    '/verify',
    '/verify.html',
    '/docs',
    '/docs.html',
    '/repair-shops',
    '/repair-shops.html',
    '/about',
    '/about.html',
    '/privacy',
    '/privacy.html',
    '/terms',
    '/terms.html',
    '/dpa',
    '/dpa.html',
    '/roadmap',
    '/roadmap.html',
    '/offline.html',
]);

function isCacheableNavPath(pathname) {
    if (CACHEABLE_NAV_PATHS.has(pathname)) return true;
    const stripped = pathname.replace(/^\/(ru|de|et|fr|es)(?=\/|$)/i, '') || '/';
    const normalized = stripped.length > 1 ? stripped.replace(/\/+$/, '') : '/';
    return CACHEABLE_NAV_PATHS.has(normalized);
}

// Static dependencies of the pinned browser SDK. Keep in sync with supabase-client.js.
const CDN_MODULES = new Set([
    ...['supabase', 'auth', 'functions', 'postgrest', 'realtime', 'storage']
        .map(name => '@supabase/' + name + '-js@2.111.0/+esm'),
    '@supabase/phoenix@0.4.5/+esm',
    'iceberg-js@0.8.1/+esm',
    'tslib@2.8.1/+esm',
    'qrcode-generator@1.4.4/qrcode.min.js',
].map(path => 'https://cdn.jsdelivr.net/npm/' + path));

const SHELL_URLS = [
    OFFLINE_URL,
    '/dashboard',
    ...['en', 'ru', 'et', 'de', 'fr', 'es'].map(lang => '/i18n/' + lang + '/dashboard.json?v=' + ASSET_VERSION),
    ...['brands', 'regular', 'solid'].map(name => '/assets/icons/font/' + name + '.woff2'),
    ...['icons-subset', 'dashboard', 'buyer-pass', 'custom-select', 'custom-datepicker'].map(name => '/css/' + name + '.css?v=' + ASSET_VERSION),
    ...[
        'icons', 'devices', 'custom-select', 'custom-datepicker', 'currencies', 'rotating-loader',
        'lazy-panel', 'buyer-pass', 'dashboard-item-forms', 'dashboard-item-inspector', 'dashboard-item-documents',
        'dashboard-auth', 'dashboard-items', 'dashboard-items-list', 'dashboard-notifications', 'dashboard-nav',
        'animations', 'cookie-banner', 'supabase-client', 'security', 'telegram-miniapp',
        'receipt-generator', 'receipt-template', 'seller-display', 'password-strength', 'calendar-export',
        'offline-cache', 'read-pages', 'modal-a11y', 'phone-utils', 'push-helper',
        'segmented-indicator', 'ui-effects', 'warranty-utils', 'personal-receipt-sync', 'personal-receipt-delete', 'receipts', 'dashboard-settings',
    ].map(name => '/js/' + name + '.js?v=' + ASSET_VERSION),
    ...CDN_MODULES,
    `/css/style.css?v=${ASSET_VERSION}`,
    `/css/toast.css?v=${ASSET_VERSION}`,
    `/js/i18n.js?v=${ASSET_VERSION}`,
    `/js/theme.js?v=${ASSET_VERSION}`,
    `/js/toast.js?v=${ASSET_VERSION}`,
    `/js/pwa.js?v=${ASSET_VERSION}`,
];

const OPTIONAL_URLS = [
    `/js/landing.min.js?v=${ASSET_VERSION}`,
    `/js/cart-currency-guard.js?v=${ASSET_VERSION}`,
    `/js/catalog-currency-confirm.js?v=${ASSET_VERSION}`,
    '/index.html',
    '/manifest.webmanifest',
    '/assets/icons/icon-192.png',
    '/assets/icons/icon-512.png',
    '/assets/icons/icon-512-maskable.png',
    '/assets/icons/apple-touch-icon.png',
    '/repair-shops',
    ...['ru', 'et', 'de', 'fr', 'es'].map(lang => '/' + lang + '/repair-shops'),
];

async function installShell() {
    const cache = await caches.open(CACHE_VERSION);
    // addAll is atomic. A failed upgrade leaves the active worker and its cache intact.
    await cache.addAll(SHELL_URLS);
    await Promise.allSettled(OPTIONAL_URLS.map(url => cache.add(url)));
    await self.skipWaiting();
}

self.addEventListener('install', event => event.waitUntil(installShell()));

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(
                keys
                    .filter((key) => key.startsWith('valuon-static-') && key !== CACHE_VERSION)
                    .map((key) => caches.delete(key))
            ))
            .then(() => self.clients.claim())
            .then(() => self.clients.matchAll({ type: 'window', includeUncontrolled: true }))
            .then((clients) => {
                clients.forEach((client) => {
                    try {
                        client.postMessage({ type: 'VALUON_SW_ACTIVATED', version: ASSET_VERSION });
                    } catch (_) { /* ignore */ }
                });
            })
    );
});

self.addEventListener('message', (event) => {
    if (event.data?.type === 'SKIP_WAITING') {
        self.skipWaiting();
    } else if (event.data?.type === 'GET_VERSION') {
        try {
            event.source?.postMessage({ type: 'VALUON_SW_VERSION', version: ASSET_VERSION });
        } catch (_) { /* ignore */ }
    } else if (event.data?.type === 'CLEAR_CACHES') {
        event.waitUntil(
            caches.keys().then((keys) => Promise.all(keys.filter(k => k.startsWith('valuon-static-')).map(k => caches.delete(k))))
        );
    }
});

self.addEventListener('push', (event) => {
    let data = {};
    try {
        data = event.data ? event.data.json() : {};
    } catch (_) {
        data = { title: 'Valuon', body: event.data ? event.data.text() : '' };
    }
    const title = data.title || 'Valuon';
    const options = {
        body: data.body || '',
        icon: '/assets/icons/icon-192.png',
        badge: '/assets/icons/icon-192.png',
        tag: data.tag || 'valuon-notification',
        data: { url: data.url || '/dashboard#view-notifications' },
    };
    event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const rawTarget = event.notification?.data?.url || '/dashboard#view-notifications';
    let parsedTarget;
    try {
        parsedTarget = new URL(rawTarget, self.location.origin);
    } catch (_) {
        parsedTarget = new URL('/dashboard#view-notifications', self.location.origin);
    }
    if (parsedTarget.origin !== self.location.origin) {
        parsedTarget = new URL('/dashboard#view-notifications', self.location.origin);
    }
    const targetUrl = parsedTarget.href;

    event.waitUntil(
        self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clientList) => {
            // Prefer an existing /dashboard tab so we never hijack an active /business POS session
            const dashboardClient = clientList.find((c) => {
                if (!c.url.startsWith(self.location.origin) || !('focus' in c)) return false;
                try {
                    const p = new URL(c.url).pathname;
                    return p === '/dashboard' || p === '/dashboard.html';
                } catch (_) {
                    return false;
                }
            });
            if (dashboardClient) {
                try { dashboardClient.postMessage({ type: 'VALUON_NAVIGATE', url: targetUrl }); } catch (_) {}
                return dashboardClient.focus();
            }
            const nonBusinessClient = clientList.find((c) => {
                if (!c.url.startsWith(self.location.origin) || !('focus' in c)) return false;
                try {
                    const p = new URL(c.url).pathname;
                    return p !== '/business' && p !== '/business.html' && p !== '/founder' && p !== '/founder.html';
                } catch (_) {
                    return false;
                }
            });
            if (nonBusinessClient) {
                try { await nonBusinessClient.navigate(targetUrl); } catch (_) {}
                return nonBusinessClient.focus();
            }
            if (self.clients.openWindow) {
                return self.clients.openWindow(targetUrl);
            }
        })
    );
});

function isCacheableStaticAsset(url) {
    if (url.origin !== self.location.origin) return false;
    const p = url.pathname;
    if (p === '/sw.js') return false;
    if (
        p === '/js/founder.js'
        || p === '/js/founder-supabase.js'
        || p === '/js/founder-partners.js'
        || p === '/css/founder.css'
        || p === '/css/founder-partners.css'
    ) return false;
    return p.startsWith('/css/')
        || p.startsWith('/js/')
        || p.startsWith('/i18n/')
        || p.startsWith('/assets/')
        || p === '/manifest.webmanifest';
}

async function navigate(request, key) {
    // Only give up on a slow server when the requested page is already saved.
    const controller = new AbortController();
    let timer;
    let cached;
    try {
        if (key) cached = await caches.match(key).catch(() => undefined);
        if (cached) timer = setTimeout(() => controller.abort(), 4500);
        const response = await fetch(request, { signal: controller.signal });
        if (cached && response.status >= 500) return cached;
        if (key && response.ok && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_VERSION).then(cache => cache.put(key, copy)).catch(() => {});
        }
        return response;
    } catch {
        return cached || (await caches.match(OFFLINE_URL)) || Response.error();
    } finally {
        clearTimeout(timer);
    }
}

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;

    const url = new URL(req.url);

    // Never intercept localhost/127.0.0.1 dev servers, Supabase API, Vercel analytics, or sw.js
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') return;

    if (CDN_MODULES.has(url.href)) {
        event.respondWith(
            caches.open(CACHE_VERSION).then(async (cache) => {
                const cached = await cache.match(req);
                if (cached) return cached;
                try {
                    const res = await fetch(req);
                    if (res && res.ok) {
                        cache.put(req, res.clone()).catch(() => {});
                    }
                    return res;
                } catch (_) {
                    return Response.error();
                }
            })
        );
        return;
    }

    if (url.origin !== self.location.origin) return;
    if (url.pathname.startsWith('/_vercel/')) return;
    if (url.pathname === '/sw.js') return;
    if (url.pathname === '/founder' || url.pathname === '/founder.html' || url.pathname.startsWith('/founder/')) return;

    // HTML navigations: Network-First; cache only allowlisted public pages by pathname (no query strings)
    if (req.mode === 'navigate') {
        const canCacheNav = isCacheableNavPath(url.pathname);
        const navCacheKey = url.pathname === '/' ? '/index.html'
            : url.pathname.replace(/(\/(?:dashboard|repair-shops))(?:\.html|\/)$/, '$1');
        event.respondWith(navigate(req, canCacheNav ? navCacheKey : null));
        return;
    }

    // Same-origin static assets:
    // - Versioned JS/CSS (?v=...): Cache-First (immutable per version, instant load)
    // - Unversioned JS/CSS: Network-First with cache fallback
    // - Images/icons: Stale-While-Revalidate
    if (isCacheableStaticAsset(url)) {
        const isCodeAsset = url.pathname.startsWith('/js/') || url.pathname.startsWith('/css/') || url.pathname.startsWith('/i18n/');
        if (isCodeAsset) {
            if (url.searchParams.has('v')) {
                const versionedKey = url.pathname + url.search;
                event.respondWith(
                    caches.open(CACHE_VERSION).then(async (cache) => {
                        const cached = await cache.match(versionedKey);
                        if (cached) return cached;
                        try {
                            const res = await fetch(req);
                            if (res && res.ok && res.type === 'basic') {
                                cache.put(versionedKey, res.clone()).catch(() => {});
                            }
                            return res;
                        } catch (_) {
                            const fallback = await cache.match(url.pathname)
                                || await caches.match(req, { ignoreSearch: true });
                            return fallback || Response.error();
                        }
                    })
                );
                return;
            }
            const cacheKey = url.pathname;
            event.respondWith(
                fetch(req, { cache: 'no-cache' })
                    .then((res) => {
                        if (res && res.ok && res.type === 'basic') {
                            const copy = res.clone();
                            caches.open(CACHE_VERSION).then((cache) => cache.put(cacheKey, copy)).catch(() => {});
                        }
                        return res;
                    })
                    .catch(async () => {
                        const cached = (await caches.match(cacheKey))
                            || (await caches.match(req, { ignoreSearch: true }));
                        return cached || Response.error();
                    })
            );
            return;
        }
        event.respondWith(
            caches.open(CACHE_VERSION).then(async (cache) => {
                const cached = await cache.match(req);
                const networkPromise = fetch(req)
                    .then((res) => {
                        if (res && res.ok && res.type === 'basic') {
                            cache.put(req, res.clone()).catch(() => {});
                        }
                        return res;
                    })
                    .catch(async () => cached || (await cache.match(req, { ignoreSearch: true })) || Response.error());
                return cached || networkPromise;
            })
        );
    }
});
