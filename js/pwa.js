// Valuon PWA registration & Install UI controller
(function () {
    let deferredInstallPrompt = null;

    function isStandalone() {
        return window.matchMedia('(display-mode: standalone)').matches
            || window.navigator.standalone === true;
    }

    function isIOS() {
        return /iPad|iPhone|iPod/.test(navigator.userAgent)
            || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    }

    function isInAppBrowser() {
        const ua = navigator.userAgent || '';
        return /Instagram|FBAN|FBAV|FB_IAB|Telegram|BytedanceWebview|TikTok|Line\/|Twitter|LinkedInApp|Snapchat|MicroMessenger/i.test(ua)
            || (isIOS() && /AppleWebKit/i.test(ua) && !/Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS/i.test(ua));
    }

    function isMacSafari() {
        const ua = navigator.userAgent || '';
        return !isIOS() && /Macintosh/i.test(ua) && /Safari/i.test(ua) && !/Chrome|Chromium|Edg|Firefox|OPR/i.test(ua);
    }

    function isRuLang() {
        try {
            return (typeof window.getValuonLang === 'function' ? window.getValuonLang() : document.documentElement.lang) === 'ru';
        } catch (_) {
            return false;
        }
    }

    const SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;
    const MAX_SNOOZES = 3;

    function promptStorageKey(userId) {
        return userId ? `valuon-pwa-prompt:${userId}` : 'valuon-pwa-prompt:anon';
    }

    function pushPhase2StorageKey(userId) {
        return userId ? `valuon-pwa-push-dismissed:${userId}` : 'valuon-pwa-push-dismissed:anon';
    }

    function readLocalPromptState(userId) {
        try {
            const raw = localStorage.getItem(promptStorageKey(userId));
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && typeof parsed === 'object') {
                    return {
                        snoozeUntil: Number(parsed.snoozeUntil) || 0,
                        count: Number(parsed.count) || 0,
                        permanent: Boolean(parsed.permanent),
                    };
                }
            }
        } catch (_) { /* ignore */ }
        return { snoozeUntil: 0, count: 0, permanent: false };
    }

    function writeLocalPromptState(userId, state) {
        try {
            localStorage.setItem(promptStorageKey(userId), JSON.stringify(state));
        } catch (_) { /* ignore */ }
    }

    function getPromptState(user) {
        const userId = user?.id || null;
        const local = readLocalPromptState(userId);
        const metaDismissed = Boolean(user?.user_metadata?.pwa_prompt_dismissed);
        return {
            snoozeUntil: local.snoozeUntil,
            count: local.count,
            permanent: local.permanent || metaDismissed,
        };
    }

    function shouldShowInstallPrompt(user) {
        if (isStandalone()) return false;
        const st = getPromptState(user);
        if (st.permanent) return false;
        if (st.snoozeUntil && Date.now() < st.snoozeUntil) return false;
        return true;
    }

    function shouldShowPushPhase2Prompt(user) {
        if (!isStandalone()) return false;
        if (typeof Notification === 'undefined' || Notification.permission !== 'default') return false;
        if (!('serviceWorker' in navigator) || !('PushManager' in window)) return false;
        try {
            if (localStorage.getItem(pushPhase2StorageKey(user?.id)) === '1') return false;
        } catch (_) { /* ignore */ }
        return true;
    }

    async function dismissInstallPromptForever(user, client, { silent = false } = {}) {
        const userId = user?.id || null;
        const prev = readLocalPromptState(userId);
        writeLocalPromptState(userId, { ...prev, permanent: true });
        if (user?.user_metadata) {
            user.user_metadata.pwa_prompt_dismissed = true;
        }
        window.dispatchEvent(new CustomEvent('valuon:pwa-prompt-changed'));
        if (!silent && typeof window.showToast === 'function') {
            const isRu = isRuLang();
            window.showToast(
                isRu
                    ? 'Напоминания отключены. Вы всегда сможете установить Valuon в Настройках → Приложение'
                    : 'Reminders turned off. You can always install Valuon later in Settings → App',
                'info'
            );
        }
        if (client?.auth?.updateUser) {
            try {
                await client.auth.updateUser({ data: { pwa_prompt_dismissed: true } });
            } catch (_) { /* non-critical */ }
        }
    }

    async function snoozeInstallPrompt(user, client) {
        const userId = user?.id || null;
        const prev = readLocalPromptState(userId);
        const nextCount = (prev.count || 0) + 1;
        if (nextCount >= MAX_SNOOZES) {
            return dismissInstallPromptForever(user, client);
        }
        writeLocalPromptState(userId, {
            snoozeUntil: Date.now() + SNOOZE_MS,
            count: nextCount,
            permanent: false,
        });
        window.dispatchEvent(new CustomEvent('valuon:pwa-prompt-changed'));
        if (typeof window.showToast === 'function') {
            const isRu = isRuLang();
            window.showToast(
                isRu
                    ? 'Напомним через 7 дней. Установить можно в любой момент в Настройках → Приложение'
                    : 'We’ll remind you in 7 days. You can install anytime in Settings → App',
                'info'
            );
        }
    }

    function dismissPushPhase2Prompt(user) {
        try {
            localStorage.setItem(pushPhase2StorageKey(user?.id), '1');
        } catch (_) { /* ignore */ }
        window.dispatchEvent(new CustomEvent('valuon:pwa-prompt-changed'));
        if (typeof window.showToast === 'function') {
            const isRu = isRuLang();
            window.showToast(
                isRu
                    ? 'Включить уведомления можно в любой момент в Настройках → Уведомления'
                    : 'You can enable push notifications anytime in Settings → Notifications',
                'info'
            );
        }
    }

    function syncInstallUI() {
        const card = document.getElementById('pwa-install-card');
        if (!card) return;

        const installBtn = document.getElementById('pwa-install-btn');
        const iosHint = document.getElementById('pwa-ios-hint');
        const installedBadge = document.getElementById('pwa-installed-badge');

        card.classList.remove('hidden');

        if (isStandalone()) {
            installBtn?.classList.add('hidden');
            iosHint?.classList.add('hidden');
            installedBadge?.classList.remove('hidden');
            return;
        }

        installedBadge?.classList.add('hidden');
        iosHint?.classList.add('hidden');

        if (installBtn) {
            installBtn.classList.remove('hidden');
            const labelSpan = installBtn.querySelector('span');
            if (labelSpan) {
                const isRu = isRuLang();
                const lang = (window.getValuonLang ? window.getValuonLang() : document.documentElement.lang) || 'en';
                const dict = window.dashboardTranslations?.[lang] || window.i18n?.dict || {};
                const key = deferredInstallPrompt ? 'btn_install_app' : 'btn_how_to_install';
                const fallback = deferredInstallPrompt
                    ? (isRu ? 'Установить' : 'Install')
                    : (isRu ? 'Как установить' : 'How to install');
                const translated = (typeof window.t === 'function' && window.t(key) !== key)
                    ? window.t(key)
                    : (dict[key] || fallback);
                labelSpan.setAttribute('data-i18n', key);
                labelSpan.textContent = translated;
            }
        }
    }

    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        deferredInstallPrompt = e;
        syncInstallUI();
        window.dispatchEvent(new CustomEvent('valuon:pwa-prompt-changed'));
    });

    window.addEventListener('appinstalled', () => {
        deferredInstallPrompt = null;
        syncInstallUI();
        window.dispatchEvent(new CustomEvent('valuon:pwa-prompt-changed'));
        if (typeof window.showToast === 'function') {
            const isRu = isRuLang();
            window.showToast(
                isRu ? 'Valuon установлен на устройство!' : 'Valuon installed on your device!',
                'success'
            );
        }
    });

    async function promptInstall() {
        if (!deferredInstallPrompt) return false;
        const promptEvent = deferredInstallPrompt;
        deferredInstallPrompt = null;
        promptEvent.prompt();
        const choice = await promptEvent.userChoice.catch(() => null);
        syncInstallUI();
        return choice?.outcome === 'accepted';
    }

    function closeInstallModal() {
        const modal = document.getElementById('pwa-install-modal');
        if (modal) modal.classList.remove('active');
    }

    function openInstallModal() {
        if (deferredInstallPrompt) {
            promptInstall();
            return;
        }

        const isRu = isRuLang();
        const inApp = isInAppBrowser();
        const ios = isIOS();
        const macSafari = isMacSafari();

        let modal = document.getElementById('pwa-install-modal');
        if (!modal) {
            modal = document.createElement('div');
            modal.id = 'pwa-install-modal';
            modal.className = 'pwa-guide-overlay';
            modal.setAttribute('role', 'dialog');
            modal.setAttribute('aria-modal', 'true');
            modal.setAttribute('aria-labelledby', 'pwa-guide-title');
            modal.addEventListener('click', (e) => {
                if (e.target === modal) closeInstallModal();
            });
            document.addEventListener('keydown', (e) => {
                if (e.key === 'Escape' && modal.classList.contains('active')) {
                    closeInstallModal();
                }
            });
            document.body.appendChild(modal);
        }

        const shareSvg = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="M8 7l4-4 4 4"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg>`;

        let title = isRu ? 'Установите Valuon на экран «Домой»' : 'Install Valuon to Home Screen';
        let subtitle = isRu
            ? 'Запускается как обычное приложение и присылает напоминания о гарантиях — без App Store.'
            : 'Launches like a native app and sends warranty expiry alerts — no App Store needed.';
        let stepsHtml = '';

        if (ios && inApp) {
            title = isRu ? 'Откройте Valuon в Safari' : 'Open Valuon in Safari';
            subtitle = isRu
                ? 'Во встроенном браузере iOS нельзя установить приложение на экран «Домой».'
                : 'iOS in-app browsers don’t allow installing apps to the Home Screen.';
            stepsHtml = `
                <div class="pwa-guide-steps">
                    <div class="pwa-guide-step">
                        <span class="pwa-step-num">1</span>
                        <div class="pwa-step-body">
                            <strong>${isRu ? 'Нажмите кнопку меню (··· или 🧭)' : 'Tap the menu button (··· or 🧭)'}</strong>
                            <span>${isRu ? 'В углу экрана выберите «Открыть в Safari».' : 'Choose “Open in Safari” to continue.'}</span>
                        </div>
                    </div>
                    <div class="pwa-guide-step">
                        <span class="pwa-step-num">2</span>
                        <div class="pwa-step-body">
                            <strong>${isRu ? 'Добавьте на экран «Домой» в Safari' : 'Add to Home Screen in Safari'}</strong>
                            <span>${isRu ? 'Поделиться (↑) → «На экран „Домой“».' : 'Tap Share (↑) → “Add to Home Screen”.'}</span>
                        </div>
                    </div>
                </div>`;
        } else if (ios) {
            stepsHtml = `
                <div class="pwa-guide-steps">
                    <div class="pwa-guide-step">
                        <span class="pwa-step-num">1</span>
                        <div class="pwa-step-body">
                            <strong>${isRu ? 'Нажмите «Поделиться»' : 'Tap “Share”'} <span class="pwa-inline-icon">${shareSvg}</span></strong>
                            <span>${isRu ? 'Квадрат со стрелкой вверх на нижней панели Safari.' : 'The square with an upward arrow at the bottom of Safari.'}</span>
                        </div>
                    </div>
                    <div class="pwa-guide-step">
                        <span class="pwa-step-num">2</span>
                        <div class="pwa-step-body">
                            <strong>${isRu ? 'Выберите «На экран „Домой“»' : 'Choose “Add to Home Screen”'} <span class="pwa-inline-icon"><i class="fa-regular fa-square-plus"></i></span></strong>
                            <span>${isRu ? 'Пролистайте меню чуть ниже и нажмите «Добавить».' : 'Scroll down the share sheet and tap “Add”.'}</span>
                        </div>
                    </div>
                    <div class="pwa-guide-step">
                        <span class="pwa-step-num">3</span>
                        <div class="pwa-step-body">
                            <strong>${isRu ? 'Откройте Valuon с рабочего стола' : 'Open Valuon from your Home Screen'} <span class="pwa-inline-icon"><i class="fa-regular fa-bell"></i></span></strong>
                            <span>${isRu ? 'После открытия включите пуш-уведомления в 1 тап.' : 'Once opened, enable push reminders in 1 tap.'}</span>
                        </div>
                    </div>
                </div>`;
        } else if (macSafari) {
            stepsHtml = `
                <div class="pwa-guide-steps">
                    <div class="pwa-guide-step">
                        <span class="pwa-step-num">1</span>
                        <div class="pwa-step-body">
                            <strong>${isRu ? 'Меню Safari → «Файл» → «Добавить в Dock»' : 'Safari menu → File → Add to Dock'}</strong>
                            <span>${isRu ? 'Valuon появится в Dock как отдельное приложение.' : 'Valuon will launch from your Dock like a native macOS app.'}</span>
                        </div>
                    </div>
                </div>`;
        } else {
            stepsHtml = `
                <div class="pwa-guide-steps">
                    <div class="pwa-guide-step">
                        <span class="pwa-step-num">1</span>
                        <div class="pwa-step-body">
                            <strong>${isRu ? 'Откройте меню браузера' : 'Open your browser menu'}</strong>
                            <span>${isRu ? 'Выберите «Установить приложение» или «Добавить на главный экран» (Chrome / Edge).' : 'Select “Install app” or “Add to Home Screen” in Chrome or Edge.'}</span>
                        </div>
                    </div>
                </div>`;
        }

        const hasCalendarExport = typeof window.__valuonExportAllCalendar === 'function'
            && (typeof window.__valuonHasActiveWarranties !== 'function' || window.__valuonHasActiveWarranties());
        const calendarBtnHtml = hasCalendarExport
            ? `<button type="button" class="btn btn-outline pwa-guide-cal-btn" id="pwa-guide-cal-btn">
                    <i class="fa-regular fa-calendar-plus" aria-hidden="true"></i>
                    <span>${isRu ? 'Или добавить гарантии в Календарь (.ics)' : 'Or add warranties to Apple / Google Calendar (.ics)'}</span>
               </button>`
            : '';

        const settingsHint = isRu
            ? 'Вы всегда сможете вернуться к этой инструкции в Настройках → Приложение'
            : 'You can always return to this guide later in Settings → App';

        modal.innerHTML = `
            <div class="pwa-guide-sheet">
                <div class="pwa-guide-header">
                    <div class="pwa-guide-icon-badge"><i class="fa-solid fa-mobile-screen-button" aria-hidden="true"></i></div>
                    <button type="button" class="pwa-guide-close" id="pwa-guide-close-btn" aria-label="Close">
                        <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                    </button>
                </div>
                <h3 id="pwa-guide-title">${title}</h3>
                <p class="pwa-guide-sub">${subtitle}</p>
                ${stepsHtml}
                <div class="pwa-guide-footer">
                    ${calendarBtnHtml}
                    <button type="button" class="btn btn-primary pwa-guide-done-btn" id="pwa-guide-done-btn">
                        ${isRu ? 'Понятно' : 'Got it'}
                    </button>
                    <p class="pwa-guide-settings-hint">${settingsHint}</p>
                </div>
            </div>`;

        modal.querySelector('#pwa-guide-close-btn')?.addEventListener('click', closeInstallModal);
        modal.querySelector('#pwa-guide-done-btn')?.addEventListener('click', closeInstallModal);
        modal.querySelector('#pwa-guide-cal-btn')?.addEventListener('click', () => {
            closeInstallModal();
            window.__valuonExportAllCalendar?.();
        });

        requestAnimationFrame(() => modal.classList.add('active'));
    }

    window.ValuonPWA = {
        isStandalone,
        isIOS,
        isInAppBrowser,
        canInstall: () => Boolean(deferredInstallPrompt),
        promptInstall,
        openInstallModal,
        closeInstallModal,
        syncInstallUI,
        getPromptState,
        shouldShowInstallPrompt,
        shouldShowPushPhase2Prompt,
        snoozeInstallPrompt,
        dismissInstallPromptForever,
        dismissPushPhase2Prompt,
    };

    // Notify modules that loaded earlier (e.g. dashboard-notifications.js) that ValuonPWA is ready
    window.dispatchEvent(new CustomEvent('valuon:pwa-prompt-changed'));

    document.addEventListener('DOMContentLoaded', () => {
        const installBtn = document.getElementById('pwa-install-btn');
        if (installBtn) {
            installBtn.addEventListener('click', () => {
                openInstallModal();
            });
        }
        syncInstallUI();
    });

    window.addEventListener('lang-changed', syncInstallUI);

    // Keep internal navigation strictly inside iOS/Android standalone PWA window
    // (avoids Vercel cleanUrls 308 redirects breaking out into Safari browser sheet)
    if (isStandalone()) {
        document.addEventListener('click', (e) => {
            if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            const link = e.target.closest?.('a[href]');
            if (!link) return;
            if (link.hasAttribute('download') || link.target === '_blank') return;

            const rawHref = link.getAttribute('href') || '';
            if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('mailto:') || rawHref.startsWith('tel:') || rawHref.startsWith('javascript:')) {
                return;
            }

            let targetUrl;
            try {
                targetUrl = new URL(link.href, window.location.href);
            } catch (_) {
                return;
            }
            if (targetUrl.origin !== window.location.origin) return;

            const isLocal = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
            if (!isLocal) {
                if (targetUrl.pathname === '/index.html') {
                    targetUrl.pathname = '/';
                } else if (targetUrl.pathname.endsWith('.html')) {
                    targetUrl.pathname = targetUrl.pathname.slice(0, -5);
                }
            }

            // Same-page hash navigation — let native scroll/router handle it
            if (targetUrl.pathname === window.location.pathname && targetUrl.search === window.location.search && targetUrl.hash) {
                return;
            }

            e.preventDefault();
            window.location.href = targetUrl.href;
        });
    }

    // Prefetch internal HTML pages on hover / touchstart for instant navigation
    (function initLinkPrefetch() {
        const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
        if (conn && (conn.saveData || conn.effectiveType === 'slow-2g' || conn.effectiveType === '2g')) {
            return;
        }
        const prefetched = new Set();

        function prefetchLink(link) {
            if (!link || prefetched.size >= 12) return;
            if (link.hasAttribute('download') || link.target === '_blank') return;
            const rawHref = link.getAttribute('href') || '';
            if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('mailto:') || rawHref.startsWith('tel:') || rawHref.startsWith('javascript:')) {
                return;
            }
            let url;
            try {
                url = new URL(link.href, window.location.href);
            } catch (_) {
                return;
            }
            if (url.origin !== window.location.origin) return;
            if (url.pathname === window.location.pathname && url.search === window.location.search) return;

            const key = url.pathname + url.search;
            if (prefetched.has(key)) return;
            prefetched.add(key);

            const el = document.createElement('link');
            el.rel = 'prefetch';
            el.as = 'document';
            el.href = url.href;
            document.head.appendChild(el);
        }

        document.addEventListener('pointerover', (e) => {
            if (e.pointerType !== 'mouse') return;
            const link = e.target.closest?.('a[href]');
            if (link) prefetchLink(link);
        }, { passive: true });
    })();

    // Register Service Worker on HTTPS or localhost
    const isSecure = window.location.protocol === 'https:'
        || window.location.hostname === 'localhost'
        || window.location.hostname === '127.0.0.1';

    if ('serviceWorker' in navigator && isSecure) {
        const hadController = Boolean(navigator.serviceWorker.controller);
        let swUpdateNotified = false;
        navigator.serviceWorker.addEventListener('controllerchange', () => {
            if (!hadController || swUpdateNotified) return;
            swUpdateNotified = true;
            if (typeof window.showToast === 'function') {
                const isRu = (typeof window.getValuonLang === 'function' ? window.getValuonLang() : 'en') === 'ru';
                window.showToast(
                    isRu ? 'Доступна новая версия Valuon — обновите страницу' : 'A new version of Valuon is ready — refresh to update',
                    'info'
                );
            }
        });
        window.addEventListener('load', () => {
            navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
                // Ignore SW registration errors (e.g. private browsing restrictions)
            });
        });
    }

    // Network online/offline compact status pill
    (function initNetworkBanner() {
        let pill = null;
        let hideTimer = null;

        function isRu() {
            try {
                return (typeof window.getValuonLang === 'function' ? window.getValuonLang() : document.documentElement.lang) === 'ru';
            } catch (_) {
                return false;
            }
        }

        function ensurePill() {
            if (pill) return pill;
            pill = document.createElement('div');
            pill.className = 'net-status-pill';
            pill.setAttribute('role', 'status');
            pill.setAttribute('aria-live', 'polite');
            document.body.appendChild(pill);
            return pill;
        }

        function showOffline() {
            if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
            const el = ensurePill();
            el.classList.remove('is-online');
            el.innerHTML = `<i class="fa-solid fa-wifi" aria-hidden="true"></i> <span>${isRu() ? 'Нет подключения к интернету' : 'You are offline'}</span>`;
            requestAnimationFrame(() => el.classList.add('is-visible'));
        }

        function showOnline() {
            if (!pill || !pill.classList.contains('is-visible')) return;
            if (hideTimer) clearTimeout(hideTimer);
            pill.classList.add('is-online');
            pill.innerHTML = `<i class="fa-solid fa-check" aria-hidden="true"></i> <span>${isRu() ? 'Соединение восстановлено' : 'Back online'}</span>`;
            hideTimer = setTimeout(() => {
                hideTimer = null;
                pill?.classList.remove('is-visible');
            }, 2500);
        }

        window.addEventListener('offline', showOffline);
        window.addEventListener('online', showOnline);
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            if (document.body) showOffline();
            else document.addEventListener('DOMContentLoaded', showOffline, { once: true });
        }
    })();
})();
