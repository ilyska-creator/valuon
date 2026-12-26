(function() {
    function hasConsent() {
        try { return Boolean(localStorage.getItem('cookie-consent')); } catch (_) { return false; }
    }

    var toggleSelector = '#lang-toggle, #lang-toggle-business, #settings-lang-toggle';

    function ensureBannerStyle() {
        if (document.getElementById('valuon-cookie-banner-style') || !document.head) return;
        var st = document.createElement('style');
        st.id = 'valuon-cookie-banner-style';
        st.textContent =
            '.cookie-banner{position:fixed;bottom:20px;right:20px;left:auto;transform:translateY(120%);' +
            'max-width:400px;width:calc(100% - 40px);padding:14px 18px;display:flex;align-items:center;' +
            'justify-content:space-between;gap:14px;z-index:var(--z-cookie,950);font-size:0.84rem;' +
            'opacity:0;visibility:hidden;pointer-events:none;border-radius:14px;' +
            'transition:transform 0.4s ease,opacity 0.3s ease,visibility 0.3s ease;' +
            'box-shadow:var(--shadow-lg,0 14px 36px rgba(15,23,42,0.16));' +
            'backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);will-change:transform,opacity;' +
            'background:rgba(255,255,255,0.95);border:1px solid rgba(15,23,42,0.09);}' +
            '[data-theme="dark"] .cookie-banner{background:rgba(17,19,23,0.94);border:1px solid rgba(255,255,255,0.12);' +
            'box-shadow:var(--shadow-lg,0 16px 40px rgba(0,0,0,0.55));}' +
            '.cookie-banner.show{transform:translateY(0);opacity:1;visibility:visible;pointer-events:auto;}' +
            '.cookie-banner p{margin:0;line-height:1.45;color:var(--text-main,var(--text,#0f172a));}' +
            '.cookie-banner a{color:var(--primary,#2563eb);text-decoration:underline;}' +
            '.cookie-banner .btn{flex-shrink:0;display:inline-flex;align-items:center;justify-content:center;' +
            'padding:8px 14px;border:none;border-radius:9px;font-family:inherit;font-size:0.82rem;font-weight:600;' +
            'line-height:1.2;cursor:pointer;white-space:nowrap;background:var(--cta-bg,var(--primary,#0f1115));' +
            'color:var(--cta-text,#ffffff);transition:opacity 0.16s ease,transform 0.14s ease;}' +
            '.cookie-banner .btn:hover{opacity:0.9;}' +
            '.cookie-banner .btn:active{transform:scale(0.97);}' +
            '@media (max-width:900px){.cookie-banner{top:auto;bottom:calc(12px + env(safe-area-inset-bottom,0px));' +
            'left:50%;right:auto;transform:translateX(-50%) translateY(150%);max-width:600px;width:calc(100% - 24px);' +
            'padding:14px 16px;flex-direction:column;text-align:center;gap:10px;}' +
            '.cookie-banner.show{transform:translateX(-50%) translateY(0);}' +
            '.cookie-banner .btn{width:100%;}}' +
            '@media print{.cookie-banner{display:none!important;}}';
        document.head.prepend(st);
    }

    function ensureBanner() {
        ensureBannerStyle();
        var banner = document.getElementById('cookie-banner');
        if (banner) return banner;

        banner = document.createElement('div');
        banner.id = 'cookie-banner';
        banner.className = 'cookie-banner';

        var text = document.createElement('p');
        text.id = 'cookie-text';

        var btn = document.createElement('button');
        btn.id = 'cookie-btn';
        btn.type = 'button';
        btn.className = 'btn btn-primary small';
        btn.addEventListener('click', function() {
            banner.classList.remove('show');
            try { localStorage.setItem('cookie-consent', '1'); } catch (_) {}
            setTimeout(function() {
                if (banner.parentNode) banner.parentNode.removeChild(banner);
            }, 400);
        });

        banner.appendChild(text);
        banner.appendChild(btn);
        document.body.appendChild(banner);
        return banner;
    }

    var COOKIE_COPY = {
        en: {
            html: 'We use essential browser storage (no tracking cookies) to keep you signed in and remember your language and theme. See our <a href="/privacy">Privacy Policy</a>.',
            btn: 'Got it'
        },
        ru: {
            html: 'Мы используем техническое хранилище браузера (без рекламных cookies) для входа, языка и темы. Подробнее в <a href="/ru/privacy">Политике конфиденциальности</a>.',
            btn: 'Понятно'
        },
        et: {
            html: 'Kasutame brauseri tehnilist mälu (ilma jälgimisküpsisteta) sisselogimise, keele ja teema jaoks. Vaata <a href="/et/privacy">privaatsuspoliitikat</a>.',
            btn: 'Selge'
        },
        de: {
            html: 'Wir nutzen technischen Browser-Speicher (keine Tracking-Cookies) für Anmeldung, Sprache und Design. Details in der <a href="/de/privacy">Datenschutzerklärung</a>.',
            btn: 'Verstanden'
        },
        fr: {
            html: 'Nous utilisons le stockage technique du navigateur (sans cookies publicitaires) pour la session, la langue et le thème. Voir la <a href="/fr/privacy">Politique de confidentialité</a>.',
            btn: 'Compris'
        },
        es: {
            html: 'Usamos almacenamiento técnico del navegador (sin cookies de rastreo) para tu sesión, idioma y tema. Consulta la <a href="/es/privacy">Política de privacidad</a>.',
            btn: 'Entendido'
        }
    };

    function updateBannerText() {
        var l = window.getValuonLang ? window.getValuonLang() : (localStorage.getItem('valuon-lang') || 'en');
        var text = document.getElementById('cookie-text');
        var btn = document.getElementById('cookie-btn');
        if (!text || !btn) return;
        var copy = COOKIE_COPY[l] || COOKIE_COPY.en;
        text.innerHTML = copy.html;
        btn.textContent = copy.btn;
    }

    function init() {
        if (hasConsent()) return;
        var banner = ensureBanner();
        updateBannerText();

        document.addEventListener('click', function(e) {
            if (e.target.closest(toggleSelector) && !hasConsent()) {
                setTimeout(updateBannerText, 50);
            }
        });

        ['lang-changed', 'verify-lang-changed', 'business-lang-changed'].forEach(function(evt) {
            window.addEventListener(evt, updateBannerText);
        });

        setTimeout(function() {
            if (!hasConsent() && banner) {
                banner.classList.add('show');
            }
        }, 800);
    }

    function initScrollTopButton() {
        var b = document.body;
        if (!b || b.classList.contains('auth-body') || b.classList.contains('dashboard-body') || b.classList.contains('business-body')) {
            return;
        }
        if (document.getElementById('valuon-scroll-top-btn')) return;

        if (!document.getElementById('valuon-scroll-top-style')) {
            var st = document.createElement('style');
            st.id = 'valuon-scroll-top-style';
            st.textContent =
                '.valuon-scroll-top{position:fixed;right:20px;bottom:max(20px,env(safe-area-inset-bottom,0px));z-index:900;' +
                'width:44px;height:44px;border-radius:999px;display:inline-flex;align-items:center;justify-content:center;' +
                'border:1px solid rgba(15,23,42,0.12);background:rgba(255,255,255,0.82);color:#0f172a;' +
                'backdrop-filter:blur(12px) saturate(160%);-webkit-backdrop-filter:blur(12px) saturate(160%);' +
                'box-shadow:0 6px 20px rgba(15,23,42,0.12);cursor:pointer;touch-action:manipulation;' +
                'opacity:0;transform:translateY(12px) scale(0.92);pointer-events:none;' +
                'transition:opacity 0.24s ease,transform 0.24s cubic-bezier(0.22,1,0.36,1),border-color 0.18s ease,color 0.18s ease;}' +
                '[data-theme="dark"] .valuon-scroll-top{background:rgba(17,17,17,0.82);color:#f8fafc;border-color:rgba(255,255,255,0.14);box-shadow:0 8px 24px rgba(0,0,0,0.45);}' +
                '.valuon-scroll-top.is-visible{opacity:1;transform:translateY(0) scale(1);pointer-events:auto;}' +
                '.valuon-scroll-top:hover{border-color:#3b82f6;color:#3b82f6;transform:translateY(-2px) scale(1);}' +
                '.valuon-scroll-top:active{transform:translateY(0) scale(0.94);}' +
                '.valuon-scroll-top:focus-visible{outline:2px solid #3b82f6;outline-offset:2px;}' +
                '@media (max-width:640px){.valuon-scroll-top{right:14px;bottom:max(16px,env(safe-area-inset-bottom,0px));width:42px;height:42px;}}' +
                '@media (prefers-reduced-motion:reduce){.valuon-scroll-top{transition:opacity 0.15s ease;transform:none;}}' +
                '@media print{.valuon-scroll-top{display:none!important;}}';
            document.head.appendChild(st);
        }

        var LABELS = {
            en: 'Back to top',
            ru: 'Наверх',
            et: 'Tagasi üles',
            de: 'Nach oben',
            fr: 'Haut de page',
            es: 'Volver arriba'
        };
        var getLabel = function () {
            var code = String((typeof window.getValuonLang === 'function' ? window.getValuonLang() : document.documentElement.lang) || 'en').toLowerCase().split(/[-_]/)[0];
            return LABELS[code] || LABELS.en;
        };

        var btn = document.createElement('button');
        btn.type = 'button';
        btn.id = 'valuon-scroll-top-btn';
        btn.className = 'valuon-scroll-top';
        btn.setAttribute('aria-label', getLabel());
        btn.innerHTML = '<i class="fa-solid fa-arrow-up" aria-hidden="true"></i>';
        b.appendChild(btn);

        var raf = 0;
        var update = function () {
            raf = 0;
            var cookieOpen = Boolean(document.querySelector('.cookie-banner.show'));
            var show = window.scrollY > 420 && !cookieOpen;
            btn.classList.toggle('is-visible', show);
        };
        var onScroll = function () {
            if (!raf) raf = requestAnimationFrame(update);
        };
        update();
        window.addEventListener('scroll', onScroll, { passive: true });
        document.addEventListener('click', function (e) {
            if (e.target && e.target.closest && e.target.closest('#cookie-btn')) {
                setTimeout(update, 120);
            }
        });
        window.addEventListener('lang-changed', function () {
            btn.setAttribute('aria-label', getLabel());
        });

        btn.addEventListener('click', function () {
            var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
        });
    }

    function bootAll() {
        init();
        initScrollTopButton();
    }

    if (document.body) {
        bootAll();
    } else {
        document.addEventListener('DOMContentLoaded', bootAll, { once: true });
    }
})();
