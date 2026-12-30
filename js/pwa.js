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

    const PWA_I18N = {
        en: {
            dismiss_toast: 'Reminders turned off. You can always install Valuon later in Settings → App',
            snooze_toast: 'We’ll remind you in 7 days. You can install anytime in Settings → App',
            push_phase2_toast: 'You can enable push notifications anytime in Settings → Notifications',
            btn_install: 'Install',
            btn_how_to_install: 'How to install',
            installed_toast: 'Valuon installed on your device!',
            guide_title: 'Install Valuon to Home Screen',
            guide_sub: 'Launches like a native app and sends warranty expiry alerts — no App Store needed.',
            inapp_title: 'Open Valuon in Safari',
            inapp_sub: 'iOS in-app browsers don’t allow installing apps to the Home Screen.',
            inapp_s1_t: 'Tap the menu button (··· or {compass})',
            inapp_s1_d: 'Choose “Open in Safari” to continue.',
            inapp_s2_t: 'Add to Home Screen in Safari',
            inapp_s2_d: 'Tap Share (↑) → “Add to Home Screen”.',
            ios_s1_t: 'Tap “Share”',
            ios_s1_d: 'The square with an upward arrow at the bottom of Safari.',
            ios_s2_t: 'Choose “Add to Home Screen”',
            ios_s2_d: 'Scroll down the share sheet and tap “Add”.',
            ios_s3_t: 'Open Valuon from your Home Screen',
            ios_s3_d: 'Once opened, enable push reminders in 1 tap.',
            mac_s1_t: 'Safari menu → File → Add to Dock',
            mac_s1_d: 'Valuon will launch from your Dock like a native macOS app.',
            gen_s1_t: 'Open your browser menu',
            gen_s1_d: 'Select “Install app” or “Add to Home Screen” in Chrome or Edge.',
            cal_btn: 'Or add warranties to Apple / Google Calendar (.ics)',
            settings_hint: 'You can always return to this guide later in Settings → App',
            got_it: 'Got it',
            close: 'Close',
            sw_update: 'New version of Valuon is ready',
            sw_update_btn: 'Update',
            offline: 'You are offline',
            online: 'Back online',
        },
        ru: {
            dismiss_toast: 'Напоминания отключены. Вы всегда сможете установить Valuon в Настройках → Приложение',
            snooze_toast: 'Напомним через 7 дней. Установить можно в любой момент в Настройках → Приложение',
            push_phase2_toast: 'Включить уведомления можно в любой момент в Настройках → Уведомления',
            btn_install: 'Установить',
            btn_how_to_install: 'Как установить',
            installed_toast: 'Valuon установлен на устройство!',
            guide_title: 'Установите Valuon на экран «Домой»',
            guide_sub: 'Запускается как обычное приложение и присылает напоминания о гарантиях — без App Store.',
            inapp_title: 'Откройте Valuon в Safari',
            inapp_sub: 'Во встроенном браузере iOS нельзя установить приложение на экран «Домой».',
            inapp_s1_t: 'Нажмите кнопку меню (··· или {compass})',
            inapp_s1_d: 'В углу экрана выберите «Открыть в Safari».',
            inapp_s2_t: 'Добавьте на экран «Домой» в Safari',
            inapp_s2_d: 'Поделиться (↑) → «На экран „Домой“».',
            ios_s1_t: 'Нажмите «Поделиться»',
            ios_s1_d: 'Квадрат со стрелкой вверх на нижней панели Safari.',
            ios_s2_t: 'Выберите «На экран „Домой“»',
            ios_s2_d: 'Пролистайте меню чуть ниже и нажмите «Добавить».',
            ios_s3_t: 'Откройте Valuon с рабочего стола',
            ios_s3_d: 'После открытия включите пуш-уведомления в 1 тап.',
            mac_s1_t: 'Меню Safari → «Файл» → «Добавить в Dock»',
            mac_s1_d: 'Valuon появится в Dock как отдельное приложение.',
            gen_s1_t: 'Откройте меню браузера',
            gen_s1_d: 'Выберите «Установить приложение» или «Добавить на главный экран» (Chrome / Edge).',
            cal_btn: 'Или добавить гарантии в Календарь (.ics)',
            settings_hint: 'Вы всегда сможете вернуться к этой инструкции в Настройках → Приложение',
            got_it: 'Понятно',
            close: 'Закрыть',
            sw_update: 'Доступна новая версия Valuon',
            sw_update_btn: 'Обновить',
            offline: 'Нет подключения к интернету',
            online: 'Соединение восстановлено',
        },
        et: {
            dismiss_toast: 'Meeldetuletused on välja lülitatud. Saad Valuoni alati paigaldada Seaded → Rakendus alt',
            snooze_toast: 'Tuletame 7 päeva pärast uuesti meelde. Saad paigaldada igal ajal Seaded → Rakendus alt',
            push_phase2_toast: 'Push-teavitused saad igal ajal lubada Seaded → Teavitused alt',
            btn_install: 'Paigalda',
            btn_how_to_install: 'Kuidas paigaldada',
            installed_toast: 'Valuon on sinu seadmesse paigaldatud!',
            guide_title: 'Lisa Valuon avakuvale',
            guide_sub: 'Avaneb nagu päris rakendus ja saadab garantiiteavitusi — ilma App Store’ita.',
            inapp_title: 'Ava Valuon Safaris',
            inapp_sub: 'iOS-i rakendusesisene brauser ei luba rakendusi avakuvale lisada.',
            inapp_s1_t: 'Puuduta menüünuppu (··· või {compass})',
            inapp_s1_d: 'Vali jätkamiseks «Ava Safaris».',
            inapp_s2_t: 'Lisa Safaris avakuvale',
            inapp_s2_d: 'Puuduta Jaga (↑) → «Lisa avakuvale».',
            ios_s1_t: 'Puuduta «Jaga»',
            ios_s1_d: 'Üles suunatud noolega ruut Safari alumisel ribal.',
            ios_s2_t: 'Vali «Lisa avakuvale»',
            ios_s2_d: 'Keri jagamismenüüs allapoole ja puuduta «Lisa».',
            ios_s3_t: 'Ava Valuon avakuvalt',
            ios_s3_d: 'Pärast avamist lülita push-teavitused sisse ühe puudutusega.',
            mac_s1_t: 'Safari menüü → Fail → Lisa Docki',
            mac_s1_d: 'Valuon avaneb Dockist nagu tavaline macOS-i rakendus.',
            gen_s1_t: 'Ava brauseri menüü',
            gen_s1_d: 'Vali Chrome’is või Edge’is «Installi rakendus» või «Lisa avakuvale».',
            cal_btn: 'Või lisa garantiid Apple / Google Kalendrisse (.ics)',
            settings_hint: 'Selle juhendi juurde saad alati naasta Seaded → Rakendus alt',
            got_it: 'Selge',
            close: 'Sulge',
            sw_update: 'Valuoni uus versioon on saadaval',
            sw_update_btn: 'Värskenda',
            offline: 'Internetiühendus puudub',
            online: 'Ühendus taastatud',
        },
        de: {
            dismiss_toast: 'Erinnerungen deaktiviert. Du kannst Valuon jederzeit unter Einstellungen → App installieren',
            snooze_toast: 'Wir erinnern dich in 7 Tagen. Installation jederzeit unter Einstellungen → App möglich',
            push_phase2_toast: 'Push-Benachrichtigungen kannst du jederzeit unter Einstellungen → Benachrichtigungen aktivieren',
            btn_install: 'Installieren',
            btn_how_to_install: 'So installieren',
            installed_toast: 'Valuon wurde auf deinem Gerät installiert!',
            guide_title: 'Valuon zum Home-Bildschirm hinzufügen',
            guide_sub: 'Startet wie eine native App und sendet Garantieerinnerungen — ganz ohne App Store.',
            inapp_title: 'Valuon in Safari öffnen',
            inapp_sub: 'In-App-Browser unter iOS erlauben kein Hinzufügen zum Home-Bildschirm.',
            inapp_s1_t: 'Menü-Symbol antippen (··· oder {compass})',
            inapp_s1_d: 'Wähle „In Safari öffnen“, um fortzufahren.',
            inapp_s2_t: 'In Safari zum Home-Bildschirm hinzufügen',
            inapp_s2_d: 'Teilen (↑) → „Zum Home-Bildschirm“.',
            ios_s1_t: 'Auf „Teilen“ tippen',
            ios_s1_d: 'Das Quadrat mit dem Pfeil nach oben unten in Safari.',
            ios_s2_t: '„Zum Home-Bildschirm“ wählen',
            ios_s2_d: 'Im Teilen-Menü nach unten scrollen und „Hinzufügen“ tippen.',
            ios_s3_t: 'Valuon vom Home-Bildschirm öffnen',
            ios_s3_d: 'Danach Push-Erinnerungen mit einem Tipp aktivieren.',
            mac_s1_t: 'Safari-Menü → Ablage → Zum Dock hinzufügen',
            mac_s1_d: 'Valuon startet aus dem Dock wie eine native macOS-App.',
            gen_s1_t: 'Browser-Menü öffnen',
            gen_s1_d: 'Wähle in Chrome oder Edge „App installieren“ oder „Zum Startbildschirm hinzufügen“.',
            cal_btn: 'Oder Garantien zu Apple / Google Kalender (.ics) hinzufügen',
            settings_hint: 'Diese Anleitung findest du jederzeit unter Einstellungen → App',
            got_it: 'Verstanden',
            close: 'Schließen',
            sw_update: 'Neue Version von Valuon verfügbar',
            sw_update_btn: 'Aktualisieren',
            offline: 'Du bist offline',
            online: 'Wieder online',
        },
        fr: {
            dismiss_toast: 'Rappels désactivés. Vous pourrez installer Valuon à tout moment dans Paramètres → Application',
            snooze_toast: 'Nous vous le rappellerons dans 7 jours. Installation possible dans Paramètres → Application',
            push_phase2_toast: 'Activez les notifications push à tout moment dans Paramètres → Notifications',
            btn_install: 'Installer',
            btn_how_to_install: 'Comment installer',
            installed_toast: 'Valuon est installé sur votre appareil !',
            guide_title: 'Ajouter Valuon à l’écran d’accueil',
            guide_sub: 'S’ouvre comme une application native et envoie des alertes de garantie — sans App Store.',
            inapp_title: 'Ouvrir Valuon dans Safari',
            inapp_sub: 'Les navigateurs intégrés sur iOS ne permettent pas l’ajout à l’écran d’accueil.',
            inapp_s1_t: 'Appuyez sur le bouton de menu (··· ou {compass})',
            inapp_s1_d: 'Choisissez « Ouvrir dans Safari » pour continuer.',
            inapp_s2_t: 'Ajoutez à l’écran d’accueil dans Safari',
            inapp_s2_d: 'Partager (↑) → « Sur l’écran d’accueil ».',
            ios_s1_t: 'Appuyez sur « Partager »',
            ios_s1_d: 'Le carré avec une flèche vers le haut en bas de Safari.',
            ios_s2_t: 'Choisissez « Sur l’écran d’accueil »',
            ios_s2_d: 'Faites défiler vers le bas puis appuyez sur « Ajouter ».',
            ios_s3_t: 'Ouvrez Valuon depuis l’écran d’accueil',
            ios_s3_d: 'Activez ensuite les rappels push en 1 geste.',
            mac_s1_t: 'Menu Safari → Fichier → Ajouter au Dock',
            mac_s1_d: 'Valuon se lancera depuis votre Dock comme une application macOS.',
            gen_s1_t: 'Ouvrez le menu du navigateur',
            gen_s1_d: 'Sélectionnez « Installer l’application » ou « Ajouter à l’écran d’accueil » (Chrome / Edge).',
            cal_btn: 'Ou ajouter les garanties à Apple / Google Calendar (.ics)',
            settings_hint: 'Retrouvez ce guide à tout moment dans Paramètres → Application',
            got_it: 'Compris',
            close: 'Fermer',
            sw_update: 'Nouvelle version de Valuon disponible',
            sw_update_btn: 'Mettre à jour',
            offline: 'Vous êtes hors ligne',
            online: 'Connexion rétablie',
        },
        es: {
            dismiss_toast: 'Recordatorios desactivados. Puedes instalar Valuon en Ajustes → Aplicación cuando quieras',
            snooze_toast: 'Te lo recordaremos en 7 días. Puedes instalarlo cuando quieras en Ajustes → Aplicación',
            push_phase2_toast: 'Puedes activar las notificaciones push en Ajustes → Notificaciones',
            btn_install: 'Instalar',
            btn_how_to_install: 'Cómo instalar',
            installed_toast: '¡Valuon instalado en tu dispositivo!',
            guide_title: 'Añadir Valuon a la pantalla de inicio',
            guide_sub: 'Funciona como una app nativa y envía alertas de garantía — sin App Store.',
            inapp_title: 'Abre Valuon en Safari',
            inapp_sub: 'Los navegadores integrados en iOS no permiten añadir apps a la pantalla de inicio.',
            inapp_s1_t: 'Pulsa el botón de menú (··· o {compass})',
            inapp_s1_d: 'Elige «Abrir en Safari» para continuar.',
            inapp_s2_t: 'Añádelo a la pantalla de inicio en Safari',
            inapp_s2_d: 'Pulsa Compartir (↑) → «Añadir a pantalla de inicio».',
            ios_s1_t: 'Pulsa «Compartir»',
            ios_s1_d: 'El cuadrado con la flecha hacia arriba en la parte inferior de Safari.',
            ios_s2_t: 'Elige «Añadir a pantalla de inicio»',
            ios_s2_d: 'Desplázate hacia abajo y pulsa «Añadir».',
            ios_s3_t: 'Abre Valuon desde tu pantalla de inicio',
            ios_s3_d: 'Una vez abierto, activa los recordatorios push en 1 toque.',
            mac_s1_t: 'Menú Safari → Archivo → Añadir al Dock',
            mac_s1_d: 'Valuon se abrirá desde tu Dock como una app nativa de macOS.',
            gen_s1_t: 'Abre el menú del navegador',
            gen_s1_d: 'Selecciona «Instalar aplicación» o «Añadir a pantalla de inicio» en Chrome o Edge.',
            cal_btn: 'O añadir garantías a Apple / Google Calendar (.ics)',
            settings_hint: 'Siempre puedes volver a esta guía en Ajustes → Aplicación',
            got_it: 'Entendido',
            close: 'Cerrar',
            sw_update: 'Nueva versión de Valuon disponible',
            sw_update_btn: 'Actualizar',
            offline: 'Sin conexión a internet',
            online: 'Conexión restablecida',
        },
    };

    function getPwaLang() {
        try {
            const raw = (typeof window.getValuonLang === 'function' ? window.getValuonLang() : document.documentElement.lang) || 'en';
            const code = String(raw).toLowerCase().slice(0, 2);
            return PWA_I18N[code] ? code : 'en';
        } catch (_) {
            return 'en';
        }
    }

    function pwaT(key) {
        const lang = getPwaLang();
        return PWA_I18N[lang]?.[key] || PWA_I18N.en[key] || '';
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

    function isTelegramMiniAppEnv() {
        return Boolean(typeof window !== 'undefined' && window.Telegram?.WebApp?.initData);
    }

    function shouldShowInstallPrompt(user) {
        if (isStandalone()) return false;
        if (isTelegramMiniAppEnv() || isInAppBrowser()) return false;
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
            window.showToast(pwaT('dismiss_toast'), 'info');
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
            window.showToast(pwaT('snooze_toast'), 'info');
        }
    }

    function dismissPushPhase2Prompt(user) {
        try {
            localStorage.setItem(pushPhase2StorageKey(user?.id), '1');
        } catch (_) { /* ignore */ }
        window.dispatchEvent(new CustomEvent('valuon:pwa-prompt-changed'));
        if (typeof window.showToast === 'function') {
            window.showToast(pwaT('push_phase2_toast'), 'info');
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
                const lang = getPwaLang();
                const dict = window.dashboardTranslations?.[lang] || window.i18n?.dict || {};
                const key = deferredInstallPrompt ? 'btn_install_app' : 'btn_how_to_install';
                const fallback = deferredInstallPrompt ? pwaT('btn_install') : pwaT('btn_how_to_install');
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
            window.showToast(pwaT('installed_toast'), 'success');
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

    let pwaModalPrevFocus = null;

    function closeInstallModal() {
        const modal = document.getElementById('pwa-install-modal');
        if (modal) modal.classList.remove('active');
        if (pwaModalPrevFocus && pwaModalPrevFocus.isConnected) {
            try { pwaModalPrevFocus.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
        }
        pwaModalPrevFocus = null;
    }

    function openInstallModal() {
        if (deferredInstallPrompt) {
            promptInstall();
            return;
        }
        pwaModalPrevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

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
                if (!modal.classList.contains('active')) return;
                if (e.key === 'Escape') {
                    closeInstallModal();
                    return;
                }
                if (e.key === 'Tab') {
                    const focusables = Array.from(modal.querySelectorAll('button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'));
                    if (!focusables.length) return;
                    const first = focusables[0];
                    const last = focusables[focusables.length - 1];
                    if (e.shiftKey && (document.activeElement === first || !modal.contains(document.activeElement))) {
                        e.preventDefault();
                        last.focus();
                    } else if (!e.shiftKey && (document.activeElement === last || !modal.contains(document.activeElement))) {
                        e.preventDefault();
                        first.focus();
                    }
                }
            });
            document.body.appendChild(modal);
        }

        const shareSvg = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="M8 7l4-4 4 4"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg>`;
        const compassSvg = `<span class="pwa-inline-icon"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg></span>`;

        let title = pwaT('guide_title');
        let subtitle = pwaT('guide_sub');
        let stepsHtml = '';

        if (ios && inApp) {
            title = pwaT('inapp_title');
            subtitle = pwaT('inapp_sub');
            stepsHtml = `
                <div class="pwa-guide-steps">
                    <div class="pwa-guide-step">
                        <span class="pwa-step-num">1</span>
                        <div class="pwa-step-body">
                            <strong>${pwaT('inapp_s1_t').replace('{compass}', compassSvg)}</strong>
                            <span>${pwaT('inapp_s1_d')}</span>
                        </div>
                    </div>
                    <div class="pwa-guide-step">
                        <span class="pwa-step-num">2</span>
                        <div class="pwa-step-body">
                            <strong>${pwaT('inapp_s2_t')}</strong>
                            <span>${pwaT('inapp_s2_d')}</span>
                        </div>
                    </div>
                </div>`;
        } else if (ios) {
            stepsHtml = `
                <div class="pwa-guide-steps">
                    <div class="pwa-guide-step">
                        <span class="pwa-step-num">1</span>
                        <div class="pwa-step-body">
                            <strong>${pwaT('ios_s1_t')} <span class="pwa-inline-icon">${shareSvg}</span></strong>
                            <span>${pwaT('ios_s1_d')}</span>
                        </div>
                    </div>
                    <div class="pwa-guide-step">
                        <span class="pwa-step-num">2</span>
                        <div class="pwa-step-body">
                            <strong>${pwaT('ios_s2_t')} <span class="pwa-inline-icon"><i class="fa-regular fa-square-plus"></i></span></strong>
                            <span>${pwaT('ios_s2_d')}</span>
                        </div>
                    </div>
                    <div class="pwa-guide-step">
                        <span class="pwa-step-num">3</span>
                        <div class="pwa-step-body">
                            <strong>${pwaT('ios_s3_t')} <span class="pwa-inline-icon"><i class="fa-regular fa-bell"></i></span></strong>
                            <span>${pwaT('ios_s3_d')}</span>
                        </div>
                    </div>
                </div>`;
        } else if (macSafari) {
            stepsHtml = `
                <div class="pwa-guide-steps">
                    <div class="pwa-guide-step">
                        <span class="pwa-step-num">1</span>
                        <div class="pwa-step-body">
                            <strong>${pwaT('mac_s1_t')}</strong>
                            <span>${pwaT('mac_s1_d')}</span>
                        </div>
                    </div>
                </div>`;
        } else {
            stepsHtml = `
                <div class="pwa-guide-steps">
                    <div class="pwa-guide-step">
                        <span class="pwa-step-num">1</span>
                        <div class="pwa-step-body">
                            <strong>${pwaT('gen_s1_t')}</strong>
                            <span>${pwaT('gen_s1_d')}</span>
                        </div>
                    </div>
                </div>`;
        }

        const hasCalendarExport = typeof window.__valuonExportAllCalendar === 'function'
            && (typeof window.__valuonHasActiveWarranties !== 'function' || window.__valuonHasActiveWarranties());
        const calendarBtnHtml = hasCalendarExport
            ? `<button type="button" class="btn btn-outline pwa-guide-cal-btn" id="pwa-guide-cal-btn">
                    <i class="fa-regular fa-calendar-plus" aria-hidden="true"></i>
                    <span>${pwaT('cal_btn')}</span>
               </button>`
            : '';

        const settingsHint = pwaT('settings_hint');

        modal.innerHTML = `
            <div class="pwa-guide-sheet">
                <div class="pwa-guide-header">
                    <div class="pwa-guide-icon-badge"><i class="fa-solid fa-mobile-screen-button" aria-hidden="true"></i></div>
                    <button type="button" class="pwa-guide-close" id="pwa-guide-close-btn" aria-label="${pwaT('close')}">
                        <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                    </button>
                </div>
                <h3 id="pwa-guide-title">${title}</h3>
                <p class="pwa-guide-sub">${subtitle}</p>
                ${stepsHtml}
                <div class="pwa-guide-footer">
                    ${calendarBtnHtml}
                    <button type="button" class="btn btn-primary pwa-guide-done-btn" id="pwa-guide-done-btn">
                        ${pwaT('got_it')}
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

        requestAnimationFrame(() => {
            modal.classList.add('active');
            const firstFocus = modal.querySelector('#pwa-guide-done-btn, #pwa-guide-close-btn');
            firstFocus?.focus?.({ preventScroll: true });
        });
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

    const PAGE_ASSET_VERSION = (() => {
        try {
            const src = document.currentScript?.src
                || document.querySelector('script[src*="pwa.js"]')?.getAttribute('src')
                || '';
            const m = src.match(/[?&]v=([^&#]+)/);
            return m ? m[1] : '';
        } catch (_) {
            return '';
        }
    })();

    let updatePillEl = null;
    let notifiedSwVersion = null;

    function showSwUpdateBanner(newVersion) {
        if (!newVersion || !PAGE_ASSET_VERSION) return;
        const nextNum = Number(newVersion);
        const curNum = Number(PAGE_ASSET_VERSION);
        if (Number.isFinite(nextNum) && Number.isFinite(curNum)) {
            if (nextNum <= curNum) return;
        } else if (String(newVersion) <= String(PAGE_ASSET_VERSION)) {
            return;
        }
        if (notifiedSwVersion === newVersion) return;
        notifiedSwVersion = newVersion;

        if (!document.getElementById('valuon-sw-update-style')) {
            const st = document.createElement('style');
            st.id = 'valuon-sw-update-style';
            st.textContent = `
                .valuon-update-pill {
                    position: fixed;
                    top: max(12px, env(safe-area-inset-top, 12px));
                    left: 50%;
                    transform: translate(-50%, -140%) scale(0.94);
                    z-index: 15020;
                    display: inline-flex;
                    align-items: center;
                    gap: 10px;
                    max-width: calc(100vw - 24px);
                    padding: 7px 8px 7px 14px;
                    border-radius: 999px;
                    background: rgba(255, 255, 255, 0.9);
                    color: #0b0d10;
                    border: 1px solid rgba(15, 23, 42, 0.1);
                    font-family: inherit;
                    font-size: 0.82rem;
                    font-weight: 600;
                    letter-spacing: -0.01em;
                    box-shadow: 0 12px 32px -6px rgba(15, 23, 42, 0.14), 0 2px 6px rgba(15, 23, 42, 0.05);
                    backdrop-filter: saturate(180%) blur(20px);
                    -webkit-backdrop-filter: saturate(180%) blur(20px);
                    opacity: 0;
                    transition: transform 0.38s cubic-bezier(0.32, 0.72, 0, 1), opacity 0.24s ease;
                }
                [data-theme="dark"] .valuon-update-pill {
                    background: rgba(22, 23, 26, 0.88);
                    color: #f5f5f7;
                    border-color: rgba(255, 255, 255, 0.12);
                    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 18px 42px -8px rgba(0, 0, 0, 0.65);
                }
                .valuon-update-pill.is-visible {
                    transform: translate(-50%, 0) scale(1);
                    opacity: 1;
                }
                .valuon-update-pill-dot {
                    width: 7px;
                    height: 7px;
                    border-radius: 50%;
                    background: #10b981;
                    box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.2);
                    flex-shrink: 0;
                }
                .valuon-update-pill-text {
                    white-space: nowrap;
                    overflow: hidden;
                    text-overflow: ellipsis;
                }
                .valuon-update-pill-btn {
                    border: none;
                    border-radius: 999px;
                    padding: 6px 13px;
                    background: #0b0d10;
                    color: #ffffff;
                    font: inherit;
                    font-size: 0.78rem;
                    font-weight: 600;
                    letter-spacing: -0.01em;
                    cursor: pointer;
                    flex-shrink: 0;
                    transition: background 0.16s ease, transform 0.12s ease, opacity 0.16s ease;
                }
                .valuon-update-pill-btn:hover {
                    background: #1f2329;
                }
                .valuon-update-pill-btn:active {
                    transform: scale(0.96);
                }
                [data-theme="dark"] .valuon-update-pill-btn {
                    background: #f5f5f7;
                    color: #0b0d10;
                }
                [data-theme="dark"] .valuon-update-pill-btn:hover {
                    background: #ffffff;
                }
                .valuon-update-pill-close {
                    border: none;
                    background: transparent;
                    color: #6e6e73;
                    width: 26px;
                    height: 26px;
                    border-radius: 50%;
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                    cursor: pointer;
                    padding: 0;
                    flex-shrink: 0;
                    transition: background 0.16s ease, color 0.16s ease, transform 0.12s ease;
                }
                .valuon-update-pill-close:hover {
                    color: #0b0d10;
                    background: rgba(15, 23, 42, 0.06);
                }
                .valuon-update-pill-close:active {
                    transform: scale(0.92);
                }
                [data-theme="dark"] .valuon-update-pill-close {
                    color: #8e8e93;
                }
                [data-theme="dark"] .valuon-update-pill-close:hover {
                    color: #ffffff;
                    background: rgba(255, 255, 255, 0.1);
                }
                @media (prefers-reduced-motion: reduce) {
                    .valuon-update-pill {
                        transition: opacity 0.15s ease;
                    }
                }
            `;
            document.head.appendChild(st);
        }

        if (updatePillEl) updatePillEl.remove();
        const pill = document.createElement('div');
        pill.className = 'valuon-update-pill';
        pill.setAttribute('role', 'status');
        pill.setAttribute('aria-live', 'polite');

        const dot = document.createElement('span');
        dot.className = 'valuon-update-pill-dot';
        dot.setAttribute('aria-hidden', 'true');

        const textEl = document.createElement('span');
        textEl.className = 'valuon-update-pill-text';
        textEl.textContent = pwaT('sw_update');

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'valuon-update-pill-btn';
        btn.textContent = pwaT('sw_update_btn');
        btn.addEventListener('click', () => {
            if (window.dispatchEvent(new Event('valuon:before-update', { cancelable: true }))) {
                window.location.reload();
            }
        });

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'valuon-update-pill-close';
        closeBtn.setAttribute('aria-label', pwaT('close') || 'Close');
        closeBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
        closeBtn.addEventListener('click', () => {
            pill.classList.remove('is-visible');
            setTimeout(() => pill.remove(), 300);
        });

        pill.append(dot, textEl, btn, closeBtn);
        document.body.appendChild(pill);
        updatePillEl = pill;
        requestAnimationFrame(() => pill.classList.add('is-visible'));
    }

    if ('serviceWorker' in navigator && isSecure) {
        navigator.serviceWorker.addEventListener('message', (event) => {
            if (event.data?.type === 'VALUON_NAVIGATE' && typeof event.data.url === 'string') {
                try {
                    const target = new URL(event.data.url, window.location.origin);
                    if (target.origin === window.location.origin) {
                        window.location.href = target.href;
                    }
                } catch (_) { /* ignore */ }
            } else if ((event.data?.type === 'VALUON_SW_ACTIVATED' || event.data?.type === 'VALUON_SW_VERSION') && event.data.version) {
                showSwUpdateBanner(event.data.version);
            }
        });

        const hadController = Boolean(navigator.serviceWorker.controller);
        let swRegistration = null;
        let lastSwUpdateCheckAt = 0;
        const SW_UPDATE_THROTTLE_MS = 5 * 60 * 1000;

        function checkForSwUpdate(force = false) {
            if (!swRegistration) return;
            const now = Date.now();
            if (!force && now - lastSwUpdateCheckAt < SW_UPDATE_THROTTLE_MS) return;
            lastSwUpdateCheckAt = now;
            swRegistration.update().catch(() => {});
        }

        navigator.serviceWorker.addEventListener('controllerchange', () => {
            if (!hadController) return;
            try {
                navigator.serviceWorker.controller?.postMessage({ type: 'GET_VERSION' });
            } catch (_) { /* ignore */ }
        });

        window.addEventListener('load', () => {
            navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).then((reg) => {
                swRegistration = reg;
                lastSwUpdateCheckAt = Date.now();
                if (reg.waiting) {
                    try { reg.waiting.postMessage({ type: 'SKIP_WAITING' }); } catch (_) { /* ignore */ }
                }
                if (hadController && reg.active) {
                    try {
                        reg.active.postMessage({ type: 'GET_VERSION' });
                    } catch (_) { /* ignore */ }
                }
            }).catch(() => {
                // Ignore SW registration errors (e.g. private browsing restrictions)
            });
        });

        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                checkForSwUpdate(false);
            }
        });
        window.addEventListener('online', () => checkForSwUpdate(false));
    }

    // Network online/offline compact status pill
    (function initNetworkBanner() {
        let pill = null;
        let hideTimer = null;

        function ensurePill() {
            if (pill) return pill;
            pill = document.createElement('div');
            pill.className = 'net-status-pill';
            pill.setAttribute('role', 'status');
            pill.setAttribute('aria-live', 'polite');
            document.body.appendChild(pill);
            return pill;
        }

        let offlineShownInIsland = false;

        function showOffline() {
            if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
            if (window.ValuonIsland) {
                offlineShownInIsland = true;
                window.ValuonIsland.start('network', {
                    text: pwaT('offline'),
                    icon: 'fa-solid fa-wifi',
                    tone: 'offline',
                    priority: 30,
                });
                return;
            }
            const el = ensurePill();
            el.classList.remove('is-online');
            el.innerHTML = `<i class="fa-solid fa-wifi" aria-hidden="true"></i> <span>${pwaT('offline')}</span>`;
            requestAnimationFrame(() => el.classList.add('is-visible'));
        }

        function showOnline() {
            if (offlineShownInIsland && window.ValuonIsland) {
                offlineShownInIsland = false;
                window.ValuonIsland.done('network', pwaT('online'), { holdMs: 2000 });
                return;
            }
            if (!pill || !pill.classList.contains('is-visible')) return;
            if (hideTimer) clearTimeout(hideTimer);
            pill.classList.add('is-online');
            pill.innerHTML = `<i class="fa-solid fa-check" aria-hidden="true"></i> <span>${pwaT('online')}</span>`;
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
