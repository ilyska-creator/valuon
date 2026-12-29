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
    const { getAuthSession } = await import('./dashboard-auth.js?v=202612291744');
    const { session } = await getAuthSession();
    if (typeof window.setHomeAuthUI === 'function') {
        window.setHomeAuthUI(Boolean(session));
    }
}

if (document.querySelector('.hero-actions')) {
    checkAuthOnHome().catch(e => console.warn('checkAuthOnHome failed:', e));
}

// Interactive 3-step Receipt Journey (#process-journey on index.html)
// Keynote-style single-pass auto-play with real-time progress bar, click-to-switch & Pause/Replay control
(function initProcessJourney() {
    const root = document.getElementById('process-journey');
    if (!root) return;
    const steps = Array.from(root.querySelectorAll('.pj-step[data-pj-step]'));
    if (!steps.length) return;
    const playbackBtn = document.getElementById('pj-playback-btn');

    const STEP_DURATION_MS = 3500;
    const reducedMq = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

    let activeIdx = 0;
    let elapsedMs = 0;
    let lastTick = 0;
    let rafId = 0;
    let isInView = false;
    let isEnded = Boolean(reducedMq && reducedMq.matches);
    let userPaused = false;

    const isReduced = () => Boolean(reducedMq && reducedMq.matches);

    const syncPlaybackBtn = () => {
        if (!playbackBtn) return;
        const ended = isEnded || isReduced();
        const paused = !ended && userPaused;
        playbackBtn.classList.toggle('is-ended', ended);
        playbackBtn.classList.toggle('is-paused', paused);
        playbackBtn.setAttribute('aria-pressed', String(paused));
        playbackBtn.setAttribute('aria-label', ended ? 'Replay animation' : (paused ? 'Play animation' : 'Pause animation'));
    };

    const setStepProgress = (ratio) => {
        const activeBtn = steps[activeIdx];
        if (!activeBtn) return;
        activeBtn.style.setProperty('--pj-progress', String(Math.max(0, Math.min(1, ratio))));
    };

    const setStep = (idx, resetElapsed = true) => {
        const nextIdx = ((idx % steps.length) + steps.length) % steps.length;
        activeIdx = nextIdx;
        if (resetElapsed) elapsedMs = 0;
        root.setAttribute('data-pj-active', String(activeIdx));
        steps.forEach((btn, i) => {
            const on = i === activeIdx;
            btn.classList.toggle('is-active', on);
            btn.setAttribute('aria-selected', on ? 'true' : 'false');
            if (on) {
                btn.style.setProperty('--pj-progress', (isEnded || userPaused || isReduced()) ? '1' : String(elapsedMs / STEP_DURATION_MS));
            } else {
                btn.style.removeProperty('--pj-progress');
            }
        });
    };

    const stopLoop = () => {
        if (rafId) {
            cancelAnimationFrame(rafId);
            rafId = 0;
        }
        lastTick = 0;
    };

    const finishPlayback = () => {
        isEnded = true;
        userPaused = false;
        stopLoop();
        setStepProgress(1);
        syncPlaybackBtn();
    };

    const tick = (now) => {
        rafId = 0;
        if (!isInView || isEnded || userPaused || isReduced()) {
            lastTick = 0;
            return;
        }
        if (!lastTick) lastTick = now;
        const dt = Math.min(120, Math.max(0, now - lastTick));
        lastTick = now;
        elapsedMs += dt;
        if (elapsedMs >= STEP_DURATION_MS) {
            if (activeIdx >= steps.length - 1) {
                finishPlayback();
                return;
            }
            setStep(activeIdx + 1, true);
        } else {
            setStepProgress(elapsedMs / STEP_DURATION_MS);
        }
        rafId = requestAnimationFrame(tick);
    };

    const startLoop = () => {
        if (rafId || !isInView || isEnded || userPaused || isReduced()) return;
        lastTick = 0;
        rafId = requestAnimationFrame(tick);
    };

    steps.forEach((btn) => {
        btn.addEventListener('click', () => {
            const idx = Number(btn.dataset.pjStep) || 0;
            setStep(idx, true);
            if (!isEnded && !userPaused && !isReduced()) startLoop();
        });
    });

    if (playbackBtn) {
        playbackBtn.addEventListener('click', () => {
            if (isEnded || isReduced()) {
                isEnded = false;
                userPaused = false;
                setStep(0, true);
                syncPlaybackBtn();
                startLoop();
                return;
            }
            userPaused = !userPaused;
            syncPlaybackBtn();
            if (userPaused) {
                stopLoop();
            } else {
                startLoop();
            }
        });
    }

    if (reducedMq && reducedMq.addEventListener) {
        reducedMq.addEventListener('change', () => {
            if (isReduced()) finishPlayback();
            else syncPlaybackBtn();
        });
    }

    if ('IntersectionObserver' in window) {
        const io = new IntersectionObserver((entries) => {
            isInView = entries.some((e) => e.isIntersecting);
            if (isInView) startLoop();
            else stopLoop();
        }, { threshold: 0.25 });
        io.observe(root);
    } else {
        isInView = true;
    }

    syncPlaybackBtn();
    setStep(0, true);
    if (isInView) startLoop();
})();
