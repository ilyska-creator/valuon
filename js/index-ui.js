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
            const isRu = (window.getValuonLang ? window.getValuonLang() : document.documentElement.lang) === 'ru';
            const banner = document.createElement('div');
            banner.setAttribute('role', 'status');
            banner.style.cssText = 'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:9999;background:var(--card-bg,#0f172a);color:var(--text-main,#fff);border:1px solid var(--border,rgba(255,255,255,0.14));padding:12px 18px;border-radius:14px;box-shadow:0 12px 32px rgba(0,0,0,0.22);font-size:0.9rem;font-weight:600;display:flex;align-items:center;gap:10px;max-width:92vw;';
            banner.innerHTML = `<i class="fa-solid fa-circle-check" style="color:#10b981;"></i><span>${isRu ? 'Ваш аккаунт и личные данные удалены' : 'Your account and personal data have been deleted'}</span>`;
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
