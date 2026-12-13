(function() {
    function hasConsent() {
        try { return Boolean(localStorage.getItem('cookie-consent')); } catch (_) { return false; }
    }

    if (hasConsent()) return;

    var toggleSelector = '#lang-toggle, #lang-toggle-business, #settings-lang-toggle';

    function ensureBanner() {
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
            html: 'We use cookies to operate the site. By continuing, you agree to our <a href="/privacy">Privacy Policy</a>.',
            btn: 'Accept'
        },
        ru: {
            html: 'Мы используем cookies для работы сайта. Продолжая использовать сайт, вы соглашаетесь с <a href="/ru/privacy">Политикой конфиденциальности</a>.',
            btn: 'Принять'
        },
        et: {
            html: 'Kasutame saidi toimimiseks küpsiseid. Jätkates nõustute meie <a href="/et/privacy">privaatsuspoliitikaga</a>.',
            btn: 'Nõustun'
        },
        de: {
            html: 'Wir verwenden Cookies für den Betrieb der Website. Durch die weitere Nutzung stimmen Sie unserer <a href="/de/privacy">Datenschutzerklärung</a> zu.',
            btn: 'Akzeptieren'
        },
        fr: {
            html: 'Nous utilisons des cookies pour faire fonctionner le site. En continuant, vous acceptez notre <a href="/fr/privacy">Politique de confidentialité</a>.',
            btn: 'Accepter'
        },
        es: {
            html: 'Usamos cookies para el funcionamiento del sitio. Al continuar, aceptas nuestra <a href="/es/privacy">Política de privacidad</a>.',
            btn: 'Aceptar'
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

    if (document.body) {
        init();
    } else {
        document.addEventListener('DOMContentLoaded', init, { once: true });
    }
})();
