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
    const { getAuthSession } = await import('./dashboard-auth.js?v=202612301953');
    const { session } = await getAuthSession();
    if (typeof window.setHomeAuthUI === 'function') {
        window.setHomeAuthUI(Boolean(session));
    }
}

if (document.querySelector('.hero-actions')) {
    checkAuthOnHome().catch(e => console.warn('checkAuthOnHome failed:', e));
}

// Interactive 3-step Receipt Journey (#process-journey on index.html)
// Keynote-style single-pass auto-play, SVG progress ring, 3D metal card tilt, count-up & Ed25519 scramble
(function initProcessJourney() {
    const root = document.getElementById('process-journey');
    if (!root) return;
    const steps = Array.from(root.querySelectorAll('.pj-step[data-pj-step]'));
    if (!steps.length) return;
    const playbackBtn = document.getElementById('pj-playback-btn');
    const stageEl = root.querySelector('[data-pj-stage]');
    const passCard = document.getElementById('pj-pass-card');
    const warrantyDaysEl = root.querySelector('.pj-warranty-days');
    const cryptoTextEl = root.querySelector('.pj-crypto-pill span');

    const STEP_DURATION_MS = 3500;
    const FINAL_HASH = 'Ed25519 8f3a…c91e';
    const HEX = '0123456789abcdef';
    const reducedMq = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    const finePointerMq = window.matchMedia ? window.matchMedia('(hover: hover) and (pointer: fine)') : null;

    let activeIdx = 0;
    let elapsedMs = 0;
    let lastTick = 0;
    let rafId = 0;
    let countRafId = 0;
    let scrambleTimer = 0;
    let isInView = false;
    let isEnded = Boolean(reducedMq && reducedMq.matches);
    let userPaused = false;

    const isReduced = () => Boolean(reducedMq && reducedMq.matches);

    const syncTotalRing = (stepRatio) => {
        if (!playbackBtn) return;
        const total = isEnded ? 1 : Math.max(0, Math.min(1, (activeIdx + stepRatio) / steps.length));
        playbackBtn.style.setProperty('--pj-total', total.toFixed(4));
    };

    const syncPlaybackBtn = () => {
        if (!playbackBtn) return;
        const ended = isEnded || isReduced();
        const paused = !ended && userPaused;
        playbackBtn.classList.toggle('is-ended', ended);
        playbackBtn.classList.toggle('is-paused', paused);
        playbackBtn.setAttribute('aria-pressed', String(paused));
        playbackBtn.setAttribute('aria-label', ended ? 'Replay animation' : (paused ? 'Play animation' : 'Pause animation'));
        if (ended) syncTotalRing(1);
    };

    const setStepProgress = (ratio) => {
        const clamped = Math.max(0, Math.min(1, ratio));
        const activeBtn = steps[activeIdx];
        if (activeBtn) activeBtn.style.setProperty('--pj-progress', String(clamped));
        syncTotalRing(clamped);
    };

    const runHashScramble = () => {
        if (!cryptoTextEl) return;
        if (scrambleTimer) {
            clearInterval(scrambleTimer);
            scrambleTimer = 0;
        }
        if (isReduced()) {
            cryptoTextEl.textContent = FINAL_HASH;
            return;
        }
        let ticks = 0;
        const randHex = (n) => {
            let s = '';
            for (let i = 0; i < n; i++) s += HEX[Math.floor(Math.random() * 16)];
            return s;
        };
        scrambleTimer = setInterval(() => {
            ticks += 1;
            if (ticks >= 6) {
                clearInterval(scrambleTimer);
                scrambleTimer = 0;
                cryptoTextEl.textContent = FINAL_HASH;
            } else {
                cryptoTextEl.textContent = `Ed25519 ${randHex(4)}…${randHex(4)}`;
            }
        }, 52);
    };

    const runDaysCountUp = () => {
        if (!warrantyDaysEl) return;
        if (countRafId) {
            cancelAnimationFrame(countRafId);
            countRafId = 0;
        }
        if (isReduced()) {
            warrantyDaysEl.textContent = '730 days left';
            return;
        }
        const target = 730;
        const duration = 560;
        const start = performance.now();
        const step = (now) => {
            const t = Math.min(1, (now - start) / duration);
            const eased = 1 - Math.pow(1 - t, 3);
            warrantyDaysEl.textContent = `${Math.round(target * eased)} days left`;
            if (t < 1) countRafId = requestAnimationFrame(step);
            else countRafId = 0;
        };
        countRafId = requestAnimationFrame(step);
    };

    const setStep = (idx, resetElapsed = true) => {
        const nextIdx = ((idx % steps.length) + steps.length) % steps.length;
        activeIdx = nextIdx;
        if (resetElapsed) elapsedMs = 0;
        root.setAttribute('data-pj-active', String(activeIdx));
        const ratio = (isEnded || userPaused || isReduced()) ? 1 : (elapsedMs / STEP_DURATION_MS);
        steps.forEach((btn, i) => {
            const on = i === activeIdx;
            btn.classList.toggle('is-active', on);
            btn.setAttribute('aria-selected', on ? 'true' : 'false');
            if (on) btn.style.setProperty('--pj-progress', String(ratio));
            else btn.style.removeProperty('--pj-progress');
        });
        syncTotalRing(ratio);
        if (activeIdx === 1) runHashScramble();
        else if (cryptoTextEl) {
            if (scrambleTimer) { clearInterval(scrambleTimer); scrambleTimer = 0; }
            cryptoTextEl.textContent = FINAL_HASH;
        }
        if (activeIdx === 2) runDaysCountUp();
        else if (warrantyDaysEl) {
            if (countRafId) { cancelAnimationFrame(countRafId); countRafId = 0; }
            warrantyDaysEl.textContent = '730 days left';
        }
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

    // Subtle Apple Card 3D micro-tilt + pointer-following specular glare
    if (stageEl && passCard) {
        stageEl.addEventListener('pointermove', (e) => {
            if (isReduced() || (finePointerMq && !finePointerMq.matches)) return;
            const rect = passCard.getBoundingClientRect();
            if (!rect.width || !rect.height) return;
            const nx = Math.max(-0.5, Math.min(0.5, (e.clientX - rect.left) / rect.width - 0.5));
            const ny = Math.max(-0.5, Math.min(0.5, (e.clientY - rect.top) / rect.height - 0.5));
            passCard.classList.add('is-tilting');
            passCard.style.setProperty('--rx', `${(-ny * 6).toFixed(2)}deg`);
            passCard.style.setProperty('--ry', `${(nx * 6).toFixed(2)}deg`);
            passCard.style.setProperty('--gx', `${((nx + 0.5) * 100).toFixed(1)}%`);
            passCard.style.setProperty('--gy', `${((ny + 0.5) * 100).toFixed(1)}%`);
        }, { passive: true });
        stageEl.addEventListener('pointerleave', () => {
            passCard.classList.remove('is-tilting');
            passCard.style.setProperty('--rx', '0deg');
            passCard.style.setProperty('--ry', '0deg');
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
