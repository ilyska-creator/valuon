// Переводы, мобильное меню, плавный скролл и состояние шапки работают
// в js/index-ui.js (не-модульный скрипт, не зависит от Supabase CDN).
// Этот модуль отвечает только за подмену CTA для авторизованных пользователей.
// Для незалогиненных гостей Supabase SDK (~150 КБ) вообще не загружается.

function hasStoredAuthToken() {
    try {
        const re = /^sb-[a-z0-9-]+-auth-token$/i;
        for (const st of [localStorage, sessionStorage]) {
            for (let i = 0; i < st.length; i++) {
                const k = st.key(i);
                if (k && re.test(k) && st.getItem(k)) return true;
            }
        }
    } catch (_) { /* storage unavailable */ }
    return false;
}

async function checkAuthOnHome() {
    if (!hasStoredAuthToken()) {
        if (typeof window.setHomeAuthUI === 'function') {
            window.setHomeAuthUI(false);
        }
        return;
    }
    const { getAuthSession } = await import('./dashboard-auth.js?v=202612261555');
    const { session } = await getAuthSession();
    if (typeof window.setHomeAuthUI === 'function') {
        window.setHomeAuthUI(Boolean(session));
    }
}

if (document.querySelector('.hero-actions')) {
    checkAuthOnHome().catch(e => console.warn('checkAuthOnHome failed:', e));
}

// Interactive 3-step Receipt Journey (#process-journey on index.html)
// Desktop (>=901px & >=680px tall): Apple-style sticky scroll runway; Mobile/reduced-motion: tap + auto-cycle
(function initProcessJourney() {
    const root = document.getElementById('process-journey');
    const section = document.getElementById('process');
    if (!root || !section) return;
    const steps = Array.from(root.querySelectorAll('.pj-step[data-pj-step]'));
    if (!steps.length) return;

    let activeIdx = 0;
    let timer = null;
    let userPaused = false;
    let isInView = false;
    let rafId = null;
    let journeyDone = false;

    const reducedMq = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    const stickyMq = window.matchMedia ? window.matchMedia('(min-width: 901px) and (min-height: 680px)') : null;

    const isStickyMode = () => Boolean(!journeyDone && stickyMq && stickyMq.matches && !(reducedMq && reducedMq.matches));

    const completeJourney = (compensateScroll = true) => {
        if (journeyDone) return;
        const beforeHeight = section.offsetHeight;
        journeyDone = true;
        section.classList.add('is-journey-done');
        root.classList.remove('is-scroll-driven');
        const afterHeight = section.offsetHeight;
        const delta = beforeHeight - afterHeight;
        if (compensateScroll && delta > 0) {
            const html = document.documentElement;
            const prevBehavior = html.style.scrollBehavior;
            html.style.scrollBehavior = 'auto';
            window.scrollTo(0, Math.max(0, window.scrollY - delta));
            html.style.scrollBehavior = prevBehavior;
        }
        setStep(steps.length - 1, 1);
    };

    // Pre-collapse sticky runway before anchor smooth-scroll to any section below #process
    document.addEventListener('click', (e) => {
        if (journeyDone) return;
        const link = e.target && e.target.closest ? e.target.closest('a[href^="#"]') : null;
        if (!link) return;
        const href = link.getAttribute('href');
        if (!href || href === '#') return;
        const target = document.querySelector(href);
        if (!target || target === section || section.contains(target)) return;
        if (target.getBoundingClientRect().top > section.getBoundingClientRect().top) {
            completeJourney(false);
        }
    }, { capture: true });

    const setStep = (idx, stepProgress = 1) => {
        const nextIdx = Math.max(0, Math.min(steps.length - 1, idx));
        activeIdx = nextIdx;
        root.setAttribute('data-pj-active', String(activeIdx));
        steps.forEach((btn, i) => {
            const on = i === activeIdx;
            btn.classList.toggle('is-active', on);
            btn.setAttribute('aria-selected', on ? 'true' : 'false');
            if (on) {
                btn.style.setProperty('--pj-progress', String(Math.max(0.06, Math.min(1, stepProgress))));
            } else {
                btn.style.removeProperty('--pj-progress');
            }
        });
    };

    const stopAuto = () => {
        if (timer) {
            clearInterval(timer);
            timer = null;
        }
    };

    const startAuto = () => {
        if (journeyDone || isStickyMode() || (reducedMq && reducedMq.matches) || userPaused || !isInView || timer) return;
        timer = setInterval(() => setStep((activeIdx + 1) % steps.length, 1), 3600);
    };

    const syncFromScroll = () => {
        rafId = null;
        if (!isStickyMode()) return;
        const rect = section.getBoundingClientRect();
        if (rect.bottom <= window.innerHeight + 4) {
            completeJourney();
            return;
        }
        const travel = Math.max(1, section.offsetHeight - window.innerHeight);
        const progress = Math.max(0, Math.min(1, -rect.top / travel));
        const scaled = progress * steps.length;
        const idx = Math.min(steps.length - 1, Math.floor(scaled));
        const localProgress = idx === steps.length - 1 && progress >= 1 ? 1 : (scaled - idx);
        setStep(idx, localProgress);
    };

    const onScroll = () => {
        if (!isStickyMode() || rafId) return;
        rafId = requestAnimationFrame(syncFromScroll);
    };

    const updateMode = () => {
        const sticky = isStickyMode();
        root.classList.toggle('is-scroll-driven', sticky);
        if (sticky) {
            stopAuto();
            syncFromScroll();
        } else {
            setStep(activeIdx, 1);
            startAuto();
        }
    };

    steps.forEach((btn) => {
        btn.addEventListener('click', () => {
            const idx = Number(btn.dataset.pjStep) || 0;
            if (isStickyMode()) {
                const sectionTop = section.getBoundingClientRect().top + window.scrollY;
                const travel = Math.max(1, section.offsetHeight - window.innerHeight);
                const targetY = sectionTop + ((idx + 0.12) / steps.length) * travel;
                window.scrollTo({ top: targetY, behavior: 'smooth' });
            } else {
                userPaused = true;
                stopAuto();
                setStep(idx, 1);
            }
        });
    });

    root.addEventListener('mouseenter', stopAuto);
    root.addEventListener('mouseleave', () => { if (!userPaused) startAuto(); });

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', updateMode, { passive: true });
    if (stickyMq && stickyMq.addEventListener) stickyMq.addEventListener('change', updateMode);
    if (reducedMq && reducedMq.addEventListener) reducedMq.addEventListener('change', updateMode);

    if ('IntersectionObserver' in window) {
        const io = new IntersectionObserver((entries) => {
            isInView = entries.some((e) => e.isIntersecting);
            if (isInView) startAuto();
            else stopAuto();
        }, { threshold: 0.25 });
        io.observe(root);
    } else {
        isInView = true;
    }

    updateMode();
})();
