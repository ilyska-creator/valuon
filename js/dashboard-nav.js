document.addEventListener('DOMContentLoaded', () => {
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
    const sidebarNav = document.querySelector('.sidebar-nav');
    const sidebarIndicator = document.querySelector('.sidebar-nav-indicator');
    const bottomNav = document.querySelector('.bottom-nav');
    const bottomIndicator = document.querySelector('.bottom-nav-indicator');
    const sidebarLinks = document.querySelectorAll('.sidebar-nav .nav-item[data-view]');
    const bottomLinks = document.querySelectorAll('.bottom-nav-item[data-view]');
    const views = document.querySelectorAll('.dashboard-view');

    function updateSidebarIndicator(instant = false) {
        if (!sidebarIndicator || !sidebarNav) return;
        const activeLink = sidebarNav.querySelector('.nav-item.active');
        if (!activeLink || sidebarNav.offsetHeight === 0) {
            sidebarIndicator.classList.remove('is-ready');
            sidebarNav.classList.remove('has-sliding-pill');
            return;
        }
        const h = Math.round(activeLink.offsetHeight);
        const y = Math.round(activeLink.offsetTop);
        const shouldInstant = instant || !sidebarIndicator.classList.contains('is-ready');
        if (shouldInstant) sidebarIndicator.classList.add('no-transition');
        sidebarIndicator.style.height = `${h}px`;
        sidebarIndicator.style.transform = `translate3d(0, ${y}px, 0)`;
        sidebarIndicator.classList.add('is-ready');
        sidebarNav.classList.add('has-sliding-pill');
        if (shouldInstant) {
            void sidebarIndicator.offsetHeight;
            sidebarIndicator.classList.remove('no-transition');
        }
    }

    function updateBottomIndicator(instant = false) {
        if (!bottomIndicator || !bottomNav) return;
        const activeLink = bottomNav.querySelector('.bottom-nav-item.active');
        if (!activeLink || bottomNav.offsetWidth === 0 || activeLink.offsetWidth === 0) {
            bottomIndicator.classList.remove('is-ready');
            bottomNav.classList.remove('has-sliding-pill');
            return;
        }
        const inset = 4;
        const x = Math.round(activeLink.offsetLeft + inset);
        const w = Math.max(0, Math.round(activeLink.offsetWidth - inset * 2));
        const shouldInstant = instant || !bottomIndicator.classList.contains('is-ready');
        if (shouldInstant) bottomIndicator.classList.add('no-transition');
        bottomIndicator.style.width = `${w}px`;
        bottomIndicator.style.transform = `translate3d(${x}px, 0, 0)`;
        bottomIndicator.classList.add('is-ready');
        bottomNav.classList.add('has-sliding-pill');
        if (shouldInstant) {
            void bottomIndicator.offsetWidth;
            bottomIndicator.classList.remove('no-transition');
        }
    }

    function syncIndicators(instant = false) {
        updateSidebarIndicator(instant);
        updateBottomIndicator(instant);
    }

    function isDashboardView(id) {
        if (!id) return false;
        const el = document.getElementById(id);
        return Boolean(el && el.classList.contains('dashboard-view'));
    }

    let leaveTimer = null;
    let leavingView = null;

    function clearLeavingView() {
        if (leaveTimer) {
            clearTimeout(leaveTimer);
            leaveTimer = null;
        }
        if (leavingView) {
            leavingView.classList.remove('is-leaving');
            leavingView.style.top = '';
            leavingView.style.left = '';
            leavingView.style.width = '';
            leavingView = null;
        }
    }

    function activateView(targetId, { instant = false } = {}) {
        if (!isDashboardView(targetId)) return;

        const nextView = document.getElementById(targetId);
        const prevView = document.querySelector('.dashboard-view.active');
        const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        const shouldCrossfade = !instant && !reduced && prevView && nextView && prevView !== nextView;

        clearLeavingView();

        let prevTop = 0, prevLeft = 0, prevWidth = 0;
        if (shouldCrossfade) {
            prevTop = prevView.offsetTop;
            prevLeft = prevView.offsetLeft;
            prevWidth = prevView.offsetWidth;
        }

        sidebarLinks.forEach(l => l.classList.remove('active'));
        bottomLinks.forEach(l => l.classList.remove('active'));

        views.forEach(view => {
            view.classList.remove('active', 'is-instant', 'is-leaving');
            view.setAttribute('aria-hidden', 'true');
        });

        const sidebarLink = document.querySelector(`.sidebar-nav .nav-item[href="#${targetId}"]`);
        if (sidebarLink) sidebarLink.classList.add('active');

        const bottomLink = document.querySelector(`.bottom-nav-item[href="#${targetId}"]`)
            || (targetId === 'view-settings' ? document.querySelector('.bottom-nav-item[href="#view-more"]') : null);
        if (bottomLink) bottomLink.classList.add('active');

        syncIndicators(instant);

        if (shouldCrossfade && prevWidth > 0) {
            prevView.style.top = `${prevTop}px`;
            prevView.style.left = `${prevLeft}px`;
            prevView.style.width = `${prevWidth}px`;
            prevView.classList.add('is-leaving');
            leavingView = prevView;
            leaveTimer = setTimeout(clearLeavingView, 220);
        }

        if (nextView) {
            nextView.querySelectorAll('[data-animate]').forEach(el => el.classList.add('is-visible'));
            if (instant) nextView.classList.add('is-instant');
            nextView.classList.add('active');
            nextView.removeAttribute('aria-hidden');
            window.dispatchEvent(new CustomEvent('dashboard-view-changed', { detail: { viewId: targetId } }));
        }
    }

    function handleNavClick(e, link) {
        e.preventDefault();

        const targetId = link.getAttribute('href').replace('#', '');
        if (!isDashboardView(targetId)) return;
        const targetEl = document.getElementById(targetId);
        if (targetEl && targetEl.classList.contains('active')) {
            if (window.scrollY > 10) {
                window.scrollTo({ top: 0, behavior: 'smooth' });
            }
            return;
        }
        activateView(targetId);
        sessionStorage.setItem('dashboard-view', targetId);
        const wasInBuyerReceipt = Boolean(history.state && history.state.valuonBuyerReceipt);
        const nextUrl = new URL(window.location.href);
        if (wasInBuyerReceipt || nextUrl.searchParams.has('highlight')) {
            nextUrl.searchParams.delete('highlight');
            if (nextUrl.searchParams.get('view') === 'view-receipts') {
                nextUrl.searchParams.delete('view');
            }
        }
        nextUrl.hash = '#' + targetId;
        const nextHref = nextUrl.pathname + nextUrl.search + nextUrl.hash;
        if (wasInBuyerReceipt) {
            history.replaceState(null, '', nextHref);
        } else if (window.location.hash !== '#' + targetId || window.location.search !== nextUrl.search) {
            history.pushState(null, '', nextHref);
        }

        window.scrollTo({ top: 0, behavior: 'instant' });
    }

    sidebarLinks.forEach(link => {
        link.addEventListener('click', (e) => handleNavClick(e, link));
    });

    bottomLinks.forEach(link => {
        link.addEventListener('click', (e) => handleNavClick(e, link));
    });

    document.querySelectorAll('[data-open-view]').forEach(link => {
        link.addEventListener('click', (e) => handleNavClick(e, link));
    });

    window.addEventListener('popstate', () => {
        const hash = window.location.hash.replace('#', '') || 'view-items';
        if (isDashboardView(hash)) {
            const viewEl = document.getElementById(hash);
            if (!viewEl?.classList.contains('active')) {
                activateView(hash);
            }
            sessionStorage.setItem('dashboard-view', hash);
        }
    });

    const targetView = sessionStorage.getItem('dashboard-view');
    const hash = window.__targetView || window.location.hash.replace('#', '') || targetView;
    if (isDashboardView(hash)) {
        activateView(hash, { instant: true });
        sessionStorage.setItem('dashboard-view', hash);
        if (window.location.hash !== '#' + hash) {
            history.replaceState(history.state, '', '#' + hash);
        }
        window.scrollTo({ top: 0, behavior: 'instant' });
        requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: 'instant' }));
        window.addEventListener('load', () => {
            window.scrollTo({ top: 0, behavior: 'instant' });
        }, { once: true });
    }

    requestAnimationFrame(() => syncIndicators(true));
    window.addEventListener('load', () => syncIndicators(true));
    window.addEventListener('pageshow', () => syncIndicators(true));
    if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(() => syncIndicators(true)).catch(() => {});
    }
    if (typeof ResizeObserver === 'function') {
        const navResizeObserver = new ResizeObserver(() => syncIndicators(true));
        if (bottomNav) navResizeObserver.observe(bottomNav);
        if (sidebarNav) navResizeObserver.observe(sidebarNav);
    }
    window.addEventListener('resize', () => syncIndicators(true));
    window.addEventListener('orientationchange', () => setTimeout(() => syncIndicators(true), 80));

    // Sidebar profile mini-menu popover
    const profileTrigger = document.getElementById('sidebar-profile-trigger');
    const profileMenu = document.getElementById('sidebar-profile-menu');

    function setProfileMenuOpen(open) {
        if (!profileTrigger || !profileMenu) return;
        profileMenu.classList.toggle('is-open', open);
        profileTrigger.classList.toggle('is-open', open);
        profileTrigger.setAttribute('aria-expanded', String(open));
        profileMenu.setAttribute('aria-hidden', String(!open));
        profileMenu.inert = !open;
    }
    if (profileMenu && !profileMenu.classList.contains('is-open')) {
        profileMenu.inert = true;
    }

    if (profileTrigger && profileMenu) {
        profileTrigger.addEventListener('click', (e) => {
            e.stopPropagation();
            setProfileMenuOpen(!profileMenu.classList.contains('is-open'));
        });

        document.addEventListener('click', (e) => {
            if (!profileMenu.classList.contains('is-open')) return;
            if (!profileMenu.contains(e.target) && !profileTrigger.contains(e.target)) {
                setProfileMenuOpen(false);
            }
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && profileMenu.classList.contains('is-open')) {
                setProfileMenuOpen(false);
                profileTrigger.focus();
            }
        });
    }

    const syncSidebarThemePill = () => {
        const pill = document.getElementById('sidebar-theme-pill');
        const lang = window.getValuonLang ? window.getValuonLang() : 'en';
        const dict = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
        const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
        if (pill) {
            pill.textContent = isDark
                ? (dict.ui_theme_dark || (lang === 'ru' ? 'Тёмная' : 'Dark'))
                : (dict.ui_theme_light || (lang === 'ru' ? 'Светлая' : 'Light'));
        }
        const moreThemeToggle = document.getElementById('more-theme-toggle');
        if (moreThemeToggle) moreThemeToggle.checked = isDark;
    };

    // iOS Settings More view: profile sync, theme switch, native language picker
    const MORE_LANG_LABELS = {
        en: 'English',
        ru: 'Русский',
        et: 'Eesti',
        de: 'Deutsch',
        fr: 'Français',
        es: 'Español',
    };

    const syncMoreProfileCard = () => {
        const sbAvatar = document.getElementById('sidebar-profile-avatar');
        const sbName = document.getElementById('sidebar-profile-name');
        const sbEmail = document.getElementById('sidebar-profile-email');
        const mAvatar = document.getElementById('more-profile-avatar');
        const mName = document.getElementById('more-profile-name');
        const mEmail = document.getElementById('more-profile-email');
        if (!mAvatar || !mName || !mEmail) return;

        const nameVal = (sbName?.textContent || '').trim();
        const emailVal = (sbEmail?.textContent || '').trim();
        const avatarVal = (sbAvatar?.textContent || '').trim();

        if (avatarVal) mAvatar.textContent = avatarVal;
        if (nameVal) mName.textContent = nameVal;
        if (emailVal) mEmail.textContent = emailVal;
    };

    const syncMoreLangControl = () => {
        const valEl = document.getElementById('more-lang-value');
        const curLang = window.getValuonLang ? window.getValuonLang() : 'en';
        if (valEl) valEl.textContent = MORE_LANG_LABELS[curLang] || curLang.toUpperCase();
    };

    const moreThemeToggleEl = document.getElementById('more-theme-toggle');
    moreThemeToggleEl?.addEventListener('change', () => {
        const isDarkNow = document.documentElement.getAttribute('data-theme') === 'dark';
        if (moreThemeToggleEl.checked !== isDarkNow && typeof window.toggleValuonTheme === 'function') {
            window.toggleValuonTheme(moreThemeToggleEl.closest('.ios-switch-wrap') || moreThemeToggleEl);
        }
    });

    syncMoreProfileCard();
    syncMoreLangControl();
    if (profileTrigger && typeof MutationObserver !== 'undefined') {
        const profileMo = new MutationObserver(syncMoreProfileCard);
        profileMo.observe(profileTrigger, { childList: true, subtree: true, characterData: true });
    }

    syncSidebarThemePill();
    window.addEventListener('themeChange', syncSidebarThemePill);
    window.addEventListener('lang-changed', () => {
        syncSidebarThemePill();
        syncMoreLangControl();
        requestAnimationFrame(() => syncIndicators(true));
    });
    window.addEventListener('load', () => syncIndicators(true));
    if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(() => requestAnimationFrame(() => syncIndicators(true))).catch(() => { /* ignore */ });
    }
    if (typeof ResizeObserver !== 'undefined') {
        const navRo = new ResizeObserver(() => {
            requestAnimationFrame(() => syncIndicators(true));
        });
        if (sidebarNav) {
            navRo.observe(sidebarNav);
            sidebarNav.querySelectorAll('.nav-item').forEach((item) => navRo.observe(item));
        }
        if (bottomNav) navRo.observe(bottomNav);
    }
});
