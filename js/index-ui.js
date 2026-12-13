/**
 * Landing page UI helpers (separated from i18n):
 * - QR demo rotating text loader
 * - Auth-aware CTA links (Login/Register vs Dashboard)
 * - Smooth anchor scroll, navbar scroll state, FAQ accordion
 * - One-time GDPR account deletion confirmation banner
 */
(function () {
    'use strict';

    let qrDemoLoader = null;

    function getDemoLoaderPhrases() {
        if (typeof window.t === 'function') {
            return [
                window.t('demo_loader_scan'),
                window.t('demo_loader_check'),
                window.t('demo_loader_result'),
            ];
        }
        return ['Scanning receipt...', 'Verifying signature...', 'Receipt verified'];
    }

    const qrDemoEl = document.getElementById('qr-demo-loader');
    if (qrDemoEl && typeof RotatingTextLoader !== 'undefined') {
        qrDemoLoader = new RotatingTextLoader(qrDemoEl, getDemoLoaderPhrases(), { autoRotate: false });
    }

    window.addEventListener('lang-changed', () => {
        if (qrDemoLoader) qrDemoLoader.setPhrases(getDemoLoaderPhrases());
    });

    // Interactive Hero iPhone Demo: one-shot 1.4s cinematic scan + 3 status tabs
    function initHeroDemo() {
        const phone = document.getElementById('hero-demo-phone');
        const tabsWrap = document.getElementById('hero-demo-tabs');
        const indicator = document.getElementById('hero-demo-tab-indicator');
        const iconEl = document.getElementById('hero-demo-icon');
        const titleEl = document.getElementById('hero-demo-title');
        const calBtn = document.getElementById('hero-demo-cal-btn');
        const liveLink = document.getElementById('hero-demo-live-link');
        if (!phone || !tabsWrap) return;

        const tabs = Array.from(tabsWrap.querySelectorAll('.hero-demo-tab[data-demo-tab]'));
        const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        let currentTab = 'active';
        let scanTimer = null;

        const TAB_META = {
            active: {
                icon: 'fa-solid fa-circle-check',
                anim: 'is-pop',
                titleKey: 'demo_qr_verified',
                titleFallback: 'Verified Authentic',
            },
            refunded: {
                icon: 'fa-solid fa-triangle-exclamation',
                anim: 'is-shake',
                titleKey: 'demo_title_refunded',
                titleFallback: 'Fraud Alert',
            },
            alert: {
                icon: 'fa-solid fa-bell',
                anim: 'is-ring',
                titleKey: 'demo_title_alert',
                titleFallback: '30-Day Alert',
            },
        };

        function trKey(key, fallback) {
            if (typeof window.t === 'function') {
                const v = window.t(key);
                if (v && v !== key) return v;
            }
            return fallback;
        }

        function updateIndicator(instant = false) {
            if (!indicator) return;
            const activeBtn = tabsWrap.querySelector('.hero-demo-tab.active');
            if (!activeBtn || activeBtn.offsetWidth <= 0) {
                indicator.style.opacity = '0';
                return;
            }
            if (instant || reduced) indicator.style.transition = 'none';
            indicator.style.width = `${activeBtn.offsetWidth}px`;
            indicator.style.transform = `translateX(${activeBtn.offsetLeft}px)`;
            indicator.style.opacity = '1';
            tabsWrap.classList.add('has-indicator');
            if (instant || reduced) {
                void indicator.offsetWidth;
                indicator.style.transition = '';
            }
        }

        function triggerIconAnim(animClass) {
            if (!iconEl || reduced) return;
            iconEl.classList.remove('is-pop', 'is-shake', 'is-ring');
            void iconEl.offsetWidth;
            iconEl.classList.add(animClass);
        }

        function setReady(withPop = true) {
            if (scanTimer) {
                clearTimeout(scanTimer);
                scanTimer = null;
            }
            if (phone.getAttribute('data-demo-state') !== 'ready') {
                phone.setAttribute('data-demo-state', 'ready');
                if (withPop) triggerIconAnim('is-pop');
            }
        }

        function selectTab(tabName, { userAction = false } = {}) {
            if (!TAB_META[tabName]) return;
            currentTab = tabName;
            setReady(false);

            phone.setAttribute('data-demo-tab', tabName);
            tabsWrap.setAttribute('data-active-tab', tabName);

            tabs.forEach((btn) => {
                const isActive = btn.dataset.demoTab === tabName;
                btn.classList.toggle('active', isActive);
                btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
            });

            const meta = TAB_META[tabName];
            if (iconEl) {
                iconEl.innerHTML = `<i class="${meta.icon}"></i>`;
                triggerIconAnim(meta.anim);
            }
            if (titleEl) {
                titleEl.setAttribute('data-i18n', meta.titleKey);
                titleEl.textContent = trKey(meta.titleKey, meta.titleFallback);
            }
            if (liveLink) {
                const curLang = (window.getValuonLang ? window.getValuonLang() : document.documentElement.lang) || 'en';
                const langPrefix = (curLang && curLang !== 'en' && ['ru', 'et', 'de', 'fr', 'es'].includes(curLang)) ? `/${curLang}` : '';
                const isRefunded = tabName === 'refunded';
                liveLink.setAttribute('href', isRefunded ? `${langPrefix}/verify?demo=refunded` : `${langPrefix}/verify?demo=active`);
                liveLink.classList.toggle('is-refunded', isRefunded);
            }

            updateIndicator(!userAction);
            if (userAction && typeof window.valuonHaptic === 'function') {
                window.valuonHaptic(tabName === 'refunded' ? 'warning' : 'light');
            }
        }

        tabs.forEach((btn, idx) => {
            btn.addEventListener('click', () => {
                if (btn.dataset.demoTab === currentTab && phone.getAttribute('data-demo-state') === 'ready') return;
                selectTab(btn.dataset.demoTab, { userAction: true });
            });
            btn.addEventListener('keydown', (e) => {
                if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                e.preventDefault();
                const dir = e.key === 'ArrowRight' ? 1 : -1;
                const next = tabs[(idx + dir + tabs.length) % tabs.length];
                next.focus();
                selectTab(next.dataset.demoTab, { userAction: true });
            });
        });

        if (calBtn) {
            let calAdded = false;
            const syncCalBtn = () => {
                const key = calAdded ? 'demo_btn_calendar_added' : 'demo_btn_calendar';
                const fb = calAdded ? 'Added to Calendar' : 'Add to Calendar';
                const icon = calAdded ? 'fa-solid fa-check' : 'fa-regular fa-calendar-plus';
                calBtn.classList.toggle('is-added', calAdded);
                calBtn.innerHTML = `<i class="${icon}" aria-hidden="true"></i> <span data-i18n="${key}">${trKey(key, fb)}</span>`;
            };
            calBtn.addEventListener('click', () => {
                calAdded = !calAdded;
                syncCalBtn();
                if (typeof window.valuonHaptic === 'function') {
                    window.valuonHaptic(calAdded ? 'success' : 'light');
                }
            });
            window.addEventListener('lang-changed', () => {
                syncCalBtn();
            });
        }

        tabsWrap.setAttribute('data-active-tab', 'active');
        requestAnimationFrame(() => updateIndicator(true));
        window.addEventListener('resize', () => updateIndicator(true), { passive: true });
        window.addEventListener('lang-changed', () => {
            const meta = TAB_META[currentTab];
            if (titleEl && meta) {
                titleEl.textContent = trKey(meta.titleKey, meta.titleFallback);
            }
            requestAnimationFrame(() => updateIndicator(true));
        });
        if (document.fonts && document.fonts.ready) {
            document.fonts.ready.then(() => updateIndicator(true)).catch(() => {});
        }

        if (reduced) {
            setReady(false);
        } else {
            scanTimer = setTimeout(() => setReady(true), 1350);
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initHeroDemo, { once: true });
    } else {
        initHeroDemo();
    }

    function hasLocalAuthSession() {
        try {
            const tokenRe = /^sb-[a-z0-9-]+-auth-token$/i;
            for (const storage of [sessionStorage, localStorage]) {
                for (let i = 0; i < storage.length; i++) {
                    const k = storage.key(i);
                    if (!k || !tokenRe.test(k)) continue;
                    const raw = storage.getItem(k);
                    if (!raw) continue;
                    const parsed = JSON.parse(raw);
                    if (parsed && parsed.access_token) return true;
                }
            }
            return false;
        } catch (_) {
            return false;
        }
    }

    function setHomeAuthUI(isLoggedIn) {
        const navCta = document.querySelector('.nav-list .controls a.btn');
        if (navCta) {
            navCta.href = isLoggedIn ? '/dashboard' : '/login';
            navCta.setAttribute('data-i18n', isLoggedIn ? 'nav_dashboard' : 'nav_login');
        }

        const heroPrimary = document.querySelector('.hero-actions a.btn-primary');
        if (heroPrimary) {
            heroPrimary.href = isLoggedIn ? '/dashboard' : '/register';
            const labelEl = heroPrimary.querySelector('[data-i18n]') || heroPrimary;
            labelEl.setAttribute('data-i18n', isLoggedIn ? 'hero_btn_dashboard' : 'hero_btn_start');
        }

        document.querySelectorAll('.hero-actions a[href="/login"], .hero-actions a[href="login.html"]').forEach((link) => {
            link.hidden = isLoggedIn;
            link.style.display = isLoggedIn ? 'none' : '';
        });

        if (typeof window.applyI18n === 'function') window.applyI18n();
    }

    window.setHomeAuthUI = setHomeAuthUI;
    if (hasLocalAuthSession()) {
        setHomeAuthUI(true);
    }

    // Smooth anchor scroll & navbar scroll state
    const navbar = document.querySelector('.navbar');

    document.querySelectorAll('a[href^="#"]').forEach((anchor) => {
        anchor.addEventListener('click', function (e) {
            e.preventDefault();

            const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            const targetId = this.getAttribute('href');
            if (targetId === '#') {
                window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
                return;
            }

            const target = document.querySelector(targetId);
            if (target) {
                window.scrollTo({ top: target.offsetTop - 80, behavior: reduced ? 'auto' : 'smooth' });
                if (!target.hasAttribute('tabindex')) {
                    target.setAttribute('tabindex', '-1');
                }
                try { target.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
            }
        });
    });

    if (navbar) {
        const updateNavbarScrollState = () => {
            navbar.classList.toggle('scrolled', window.scrollY > 12);
        };
        updateNavbarScrollState();
        window.addEventListener('scroll', updateNavbarScrollState, { passive: true });
    }

    // One-time confirmation banner after GDPR account deletion redirect
    try {
        const params = new URLSearchParams(window.location.search);
        if (params.get('account_deleted') === '1') {
            params.delete('account_deleted');
            const qs = params.toString();
            history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`);
            const rawLang = (window.getValuonLang ? window.getValuonLang() : document.documentElement.lang) || 'en';
            const langCode = String(rawLang).toLowerCase().split(/[-_]/)[0];
            const deletedMessages = {
                en: 'Your account and personal data have been deleted',
                ru: 'Ваш аккаунт и личные данные удалены',
                et: 'Sinu konto ja isikuandmed on kustutatud',
                de: 'Ihr Konto und Ihre personenbezogenen Daten wurden gelöscht',
                fr: 'Votre compte et vos données personnelles ont été supprimés',
                es: 'Tu cuenta y tus datos personales han sido eliminados',
            };
            const banner = document.createElement('div');
            banner.setAttribute('role', 'status');
            banner.style.cssText = 'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:9999;background:var(--card-bg,#0f172a);color:var(--text-main,#fff);border:1px solid var(--border,rgba(255,255,255,0.14));padding:12px 18px;border-radius:14px;box-shadow:0 12px 32px rgba(0,0,0,0.22);font-size:0.9rem;font-weight:600;display:flex;align-items:center;gap:10px;max-width:92vw;';
            banner.innerHTML = `<i class="fa-solid fa-circle-check" style="color:#10b981;"></i><span>${deletedMessages[langCode] || deletedMessages.en}</span>`;
            document.body.appendChild(banner);
            setTimeout(() => banner.remove(), 5500);
        }
    } catch (_) { /* ignore */ }

    // Smooth FAQ accordion toggle
    document.querySelectorAll('.faq-trigger').forEach((btn) => {
        btn.addEventListener('click', () => {
            const item = btn.closest('.faq-item');
            if (!item) return;
            const willOpen = !item.classList.contains('is-open');
            item.classList.toggle('is-open', willOpen);
            btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
        });
    });
})();
