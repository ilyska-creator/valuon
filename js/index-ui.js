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
        const scanArea = document.getElementById('hero-demo-scan-area');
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

        function replayScan() {
            if (reduced) {
                const meta = TAB_META[currentTab];
                if (meta) triggerIconAnim(meta.anim);
                return;
            }
            if (scanTimer) {
                clearTimeout(scanTimer);
                scanTimer = null;
            }
            phone.setAttribute('data-demo-state', 'scanning');
            if (qrDemoLoader && typeof qrDemoLoader.reset === 'function') {
                qrDemoLoader.reset();
            }
            if (typeof window.valuonHaptic === 'function') {
                window.valuonHaptic('light');
            }
            scanTimer = setTimeout(() => {
                setReady(false);
                const meta = TAB_META[currentTab];
                if (meta) triggerIconAnim(meta.anim);
            }, 1050);
        }

        if (scanArea) {
            scanArea.addEventListener('click', replayScan);
            scanArea.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    replayScan();
                }
            });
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
        const navKey = navCta?.getAttribute('data-i18n') || '';
        if (navCta && (!navKey || navKey === 'nav_login' || navKey === 'nav_dashboard')) {
            navCta.href = isLoggedIn ? '/dashboard' : '/login';
            navCta.setAttribute('data-i18n', isLoggedIn ? 'nav_dashboard' : 'nav_login');
        }

        const heroPrimary = document.querySelector('.hero-actions a.btn-primary');
        if (heroPrimary) {
            const labelEl = heroPrimary.querySelector('[data-i18n]') || heroPrimary;
            const heroKey = labelEl.getAttribute('data-i18n') || '';
            if (!heroKey || heroKey === 'hero_btn_start' || heroKey === 'hero_btn_dashboard') {
                heroPrimary.href = isLoggedIn ? '/dashboard' : '/register';
                labelEl.setAttribute('data-i18n', isLoggedIn ? 'hero_btn_dashboard' : 'hero_btn_start');
            }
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
        const progressEl = document.getElementById('nav-scroll-progress');
        let scrollRaf = 0;
        const updateNavbarScrollState = () => {
            scrollRaf = 0;
            const y = window.scrollY;
            navbar.classList.toggle('scrolled', y > 12);
            if (progressEl) {
                const docHeight = document.documentElement.scrollHeight - window.innerHeight;
                const ratio = docHeight > 0 ? Math.min(1, Math.max(0, y / docHeight)) : 0;
                progressEl.style.transform = `scaleX(${ratio.toFixed(4)})`;
            }
        };
        const onScroll = () => {
            if (!scrollRaf) scrollRaf = requestAnimationFrame(updateNavbarScrollState);
        };
        updateNavbarScrollState();
        window.addEventListener('scroll', onScroll, { passive: true });
        window.addEventListener('resize', onScroll, { passive: true });
    }

    // Scroll-spy for top navigation links
    (function initNavScrollSpy() {
        const navList = document.querySelector('.nav-list');
        const links = Array.from(document.querySelectorAll('.nav-list a[href^="#"]:not(.btn)'));
        if (!navList || !links.length || typeof IntersectionObserver === 'undefined') return;

        const bar = document.createElement('span');
        bar.className = 'nav-sliding-bar';
        bar.setAttribute('aria-hidden', 'true');
        navList.appendChild(bar);
        navList.classList.add('has-sliding-bar');

        let currentActive = null;
        let clickLockUntil = 0;

        const moveBarTo = (targetLink) => {
            if (!targetLink || !targetLink.offsetParent) {
                bar.style.opacity = '0';
                return;
            }
            const listRect = navList.getBoundingClientRect();
            const linkRect = targetLink.getBoundingClientRect();
            const x = linkRect.left - listRect.left;
            const y = linkRect.bottom - listRect.top + 4;
            bar.style.width = `${linkRect.width}px`;
            bar.style.transform = `translate3d(${x}px, ${y}px, 0)`;
            bar.style.opacity = '1';
        };

        const syncBar = () => moveBarTo(currentActive);

        const entriesMap = new Map();
        const sections = [];
        links.forEach((link) => {
            const id = link.getAttribute('href').slice(1);
            const sec = id ? document.getElementById(id) : null;
            if (sec) {
                sections.push(sec);
                entriesMap.set(sec, link);
            }
            link.addEventListener('click', () => {
                clickLockUntil = Date.now() + 850;
                setActive(link);
            });
        });
        if (!sections.length) return;

        const setActive = (activeLink) => {
            currentActive = activeLink;
            links.forEach((l) => l.classList.toggle('is-active', l === activeLink));
            syncBar();
        };

        const visible = new Set();
        const io = new IntersectionObserver((obsEntries) => {
            obsEntries.forEach((e) => {
                if (e.isIntersecting) visible.add(e.target);
                else visible.delete(e.target);
            });
            if (Date.now() < clickLockUntil) return;
            if (window.scrollY < 160) {
                setActive(null);
                return;
            }
            const firstVisible = sections.find((s) => visible.has(s));
            if (firstVisible) setActive(entriesMap.get(firstVisible));
        }, { rootMargin: '-25% 0px -55% 0px', threshold: 0 });

        sections.forEach((s) => io.observe(s));
        window.addEventListener('scroll', () => {
            if (Date.now() < clickLockUntil) return;
            if (window.scrollY < 160) setActive(null);
        }, { passive: true });
        window.addEventListener('resize', () => requestAnimationFrame(syncBar), { passive: true });
        window.addEventListener('lang-changed', () => requestAnimationFrame(syncBar));
    })();

    // Subtle cursor spotlight on landing cards (desktop pointer devices only)
    if (window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
        document.querySelectorAll('.scenario-card, .feature-item, .verify-scanner-card, .business-card').forEach((card) => {
            card.addEventListener('pointermove', (e) => {
                const rect = card.getBoundingClientRect();
                card.style.setProperty('--mx', `${Math.round(e.clientX - rect.left)}px`);
                card.style.setProperty('--my', `${Math.round(e.clientY - rect.top)}px`);
            }, { passive: true });
        });

        // Stripe Radar-style Ed25519 signature scramble + green lock on Bento preview (hover + first scroll reveal)
        const bentoPreview = document.querySelector('.feature-bento-preview');
        const sigChip = bentoPreview?.querySelector('.bento-sig-chip');
        const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (bentoPreview && sigChip && !reducedMotion) {
            const origSig = sigChip.textContent.trim();
            const charset = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz0123456789/+';
            let scrambleTimer = null;
            let lockTimer = null;
            let beamTimer = null;

            const runSignaturePulse = () => {
                clearInterval(scrambleTimer);
                clearTimeout(lockTimer);
                clearTimeout(beamTimer);
                sigChip.classList.remove('is-sig-locked');
                bentoPreview.classList.remove('is-beam-active');
                void bentoPreview.offsetWidth;
                bentoPreview.classList.add('is-beam-active');
                beamTimer = setTimeout(() => bentoPreview.classList.remove('is-beam-active'), 650);

                let ticks = 0;
                const totalTicks = 7;
                scrambleTimer = setInterval(() => {
                    ticks++;
                    if (ticks >= totalTicks) {
                        clearInterval(scrambleTimer);
                        sigChip.textContent = origSig;
                        sigChip.classList.add('is-sig-locked');
                        lockTimer = setTimeout(() => sigChip.classList.remove('is-sig-locked'), 1200);
                        return;
                    }
                    const next = Array.from(origSig).map((ch, idx) => {
                        if (ch === '…' || ch === '=' || ch === '/' || idx < 2) return ch;
                        return Math.random() < 0.55 ? charset[Math.floor(Math.random() * charset.length)] : ch;
                    }).join('');
                    sigChip.textContent = next;
                }, 36);
            };

            bentoPreview.addEventListener('mouseenter', runSignaturePulse);

            if (typeof IntersectionObserver !== 'undefined') {
                const bentoIo = new IntersectionObserver((entries, obs) => {
                    entries.forEach((entry) => {
                        if (!entry.isIntersecting) return;
                        setTimeout(runSignaturePulse, 260);
                        obs.unobserve(entry.target);
                    });
                }, { threshold: 0.45 });
                bentoIo.observe(bentoPreview);
            }
        }
    }

    // One-shot reveal animations for process timeline and comparison table checkmarks
    (function initSectionReveals() {
        const targets = document.querySelectorAll('.timeline, .comparison-table-wrap');
        if (!targets.length) return;
        const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (reducedMotion || typeof IntersectionObserver === 'undefined') {
            targets.forEach((el) => el.classList.add('is-revealed'));
            return;
        }
        const revealIo = new IntersectionObserver((obsEntries, obs) => {
            obsEntries.forEach((e) => {
                if (!e.isIntersecting) return;
                e.target.classList.add('is-revealed');
                obs.unobserve(e.target);
            });
        }, { threshold: 0.2 });
        targets.forEach((el) => revealIo.observe(el));
    })();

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

    // Subtle magnetic pull (max ±3.5px) on primary landing CTA buttons (desktop mouse only)
    const canMagnet = window.matchMedia
        && window.matchMedia('(hover: hover) and (pointer: fine)').matches
        && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (canMagnet) {
        const MAX_PULL = 3.5;
        const magneticBtns = document.querySelectorAll('.hero-actions .btn, .business-cta-actions .btn, .cta-actions .btn');
        magneticBtns.forEach((btn) => {
            let rafId = 0;
            let targetX = 0;
            let targetY = 0;

            const apply = () => {
                rafId = 0;
                btn.style.translate = `${targetX.toFixed(2)}px ${targetY.toFixed(2)}px`;
            };

            btn.addEventListener('pointerenter', () => {
                btn.style.transition = 'translate 0.14s cubic-bezier(0.22, 1, 0.36, 1), transform 0.2s ease, box-shadow 0.2s ease, background 0.2s ease, border-color 0.2s ease';
            });

            btn.addEventListener('pointermove', (e) => {
                const rect = btn.getBoundingClientRect();
                if (!rect.width || !rect.height) return;
                const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
                const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
                targetX = Math.max(-1, Math.min(1, nx)) * MAX_PULL;
                targetY = Math.max(-1, Math.min(1, ny)) * MAX_PULL;
                if (!rafId) rafId = requestAnimationFrame(apply);
            });

            const reset = () => {
                if (rafId) {
                    cancelAnimationFrame(rafId);
                    rafId = 0;
                }
                btn.style.transition = 'translate 0.32s cubic-bezier(0.22, 1, 0.36, 1), transform 0.2s ease, box-shadow 0.2s ease, background 0.2s ease, border-color 0.2s ease';
                btn.style.translate = '0px 0px';
            };

            btn.addEventListener('pointerleave', reset);
            btn.addEventListener('pointercancel', reset);
        });

        // Gentle mouse parallax for Hero Stripe-style aurora orbs
        const heroSection = document.querySelector('.hero-section');
        const heroAurora = document.getElementById('hero-aurora');
        if (heroSection && heroAurora) {
            const MAX_SHIFT = 14;
            let auroraRaf = 0;
            let ax = 0;
            let ay = 0;

            const applyAurora = () => {
                auroraRaf = 0;
                heroAurora.style.translate = `${ax.toFixed(1)}px ${ay.toFixed(1)}px`;
            };

            heroSection.addEventListener('pointermove', (e) => {
                const rect = heroSection.getBoundingClientRect();
                if (!rect.width || !rect.height) return;
                const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
                const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
                ax = -Math.max(-1, Math.min(1, nx)) * MAX_SHIFT;
                ay = -Math.max(-1, Math.min(1, ny)) * MAX_SHIFT;
                if (!auroraRaf) auroraRaf = requestAnimationFrame(applyAurora);
            }, { passive: true });

            heroSection.addEventListener('pointerleave', () => {
                if (auroraRaf) {
                    cancelAnimationFrame(auroraRaf);
                    auroraRaf = 0;
                }
                heroAurora.style.translate = '0px 0px';
            });
        }
    }
})();
