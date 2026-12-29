// Shared UI micro-interaction helpers (respects prefers-reduced-motion)

function prefersReducedMotion() {
    return typeof window !== 'undefined'
        && window.matchMedia
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

let iosHapticLabel = null;

function isIosTouchDevice() {
    if (typeof navigator === 'undefined') return false;
    return /iPhone|iPad|iPod/i.test(navigator.userAgent || '')
        || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function triggerIosTaptic() {
    if (typeof document === 'undefined' || !document.body) return;
    if (!iosHapticLabel) {
        const id = 'valuon-ios-haptic-switch';
        const input = document.createElement('input');
        input.id = id;
        input.type = 'checkbox';
        input.setAttribute('switch', '');
        input.tabIndex = -1;
        input.setAttribute('aria-hidden', 'true');
        input.style.cssText = 'position:fixed;bottom:0;left:0;width:1px;height:1px;opacity:0.001;pointer-events:none;margin:0;z-index:-1;';
        const label = document.createElement('label');
        label.htmlFor = id;
        label.setAttribute('aria-hidden', 'true');
        label.style.cssText = 'position:fixed;bottom:0;left:0;width:1px;height:1px;opacity:0.001;pointer-events:none;z-index:-1;';
        document.body.appendChild(input);
        document.body.appendChild(label);
        iosHapticLabel = label;
    }
    iosHapticLabel.click();
}

const HAPTIC_PRESETS = {
    selection: 8,
    light: 10,
    medium: 14,
    success: [12, 30, 18],
    warning: [15, 25, 15],
    error: [24, 40, 24],
};

export function haptic(pattern = 12) {
    if (prefersReducedMotion()) return;
    const resolved = typeof pattern === 'string'
        ? (HAPTIC_PRESETS[pattern] ?? 12)
        : pattern;
    try {
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            if (!navigator.userActivation || navigator.userActivation.hasBeenActive) {
                navigator.vibrate(resolved);
            }
            return;
        }
        if (isIosTouchDevice()) {
            triggerIosTaptic();
        }
    } catch (_) { /* ignore unsupported environments */ }
}

if (typeof window !== 'undefined') {
    window.valuonHaptic = haptic;
    window.haptic = haptic;
    if (!window.__valuonNavHapticBound) {
        window.__valuonNavHapticBound = true;
        document.addEventListener('click', (e) => {
            const navItem = e.target && e.target.closest && e.target.closest('.bottom-nav-item');
            if (navItem && !navItem.classList.contains('active')) {
                haptic(8);
            }
        }, true);
    }
}

export function animateCount(el, toValue, { duration = 350, format = (v) => String(Math.round(v)) } = {}) {
    if (!el) return;
    const target = Number(toValue);
    if (!Number.isFinite(target)) {
        el.textContent = format(0);
        return;
    }

    if (el._countRaf) {
        cancelAnimationFrame(el._countRaf);
        el._countRaf = null;
    }

    const from = Number.isFinite(el._countVal) ? el._countVal : 0;
    el._countVal = target;

    if (prefersReducedMotion() || duration <= 0 || from === target) {
        el.textContent = format(target);
        return;
    }

    const start = performance.now();
    const diff = target - from;

    const step = (now) => {
        const progress = Math.min(1, (now - start) / duration);
        const eased = 1 - Math.pow(1 - progress, 3); // easeOutCubic
        el.textContent = format(from + diff * eased);
        if (progress < 1) {
            el._countRaf = requestAnimationFrame(step);
        } else {
            el._countRaf = null;
            el.textContent = format(target);
        }
    };

    el._countRaf = requestAnimationFrame(step);
}

export function animateAmount(el, toValue, duration, currency) {
    const dur = Number.isFinite(duration) && duration > 0 ? duration : 350;
    const format = (v) => (typeof window !== 'undefined' && typeof window.formatCurrency === 'function'
        ? window.formatCurrency(v, currency)
        : `${Number(v || 0).toFixed(2)}${currency ? ` ${currency}` : ''}`);
    animateCount(el, toValue, { duration: dur, format });
}

if (typeof window !== 'undefined') {
    if (typeof window.animateCount !== 'function') window.animateCount = animateCount;
    if (typeof window.animateAmount !== 'function') window.animateAmount = animateAmount;
}

export function collapseAndRemove(el, onDone) {
    if (!el || prefersReducedMotion()) {
        if (typeof onDone === 'function') onDone();
        return;
    }
    const height = el.offsetHeight;
    el.style.height = `${height}px`;
    el.style.boxSizing = 'border-box';
    void el.offsetHeight; // force reflow
    el.classList.add('is-collapsing');
    setTimeout(() => {
        if (typeof onDone === 'function') onDone();
    }, 230);
}

function replaceBtnIcon(btn, className) {
    const cur = btn.querySelector('i, svg.v-icon');
    if (!cur) return;
    const next = document.createElement('i');
    next.className = className;
    next.setAttribute('aria-hidden', 'true');
    cur.replaceWith(next);
}

export function morphCopyButton(btn, duration = 1500) {
    if (!btn) return;
    haptic(10);
    const cur = btn.querySelector('i, svg.v-icon');
    if (cur) {
        if (!btn.dataset.origIconClass) {
            const raw = (cur.getAttribute('class') || '').split(/\s+/).filter((c) => c && c !== 'v-icon');
            const hasFa = raw.some((c) => c.startsWith('fa-'));
            btn.dataset.origIconClass = hasFa ? raw.join(' ') : ['fa-regular', 'fa-copy', ...raw].join(' ');
            const extra = raw.filter((c) => !c.startsWith('fa-')).join(' ');
            btn.dataset.extraIconClass = extra;
        }
        const checkClass = btn.dataset.extraIconClass
            ? `fa-solid fa-check ${btn.dataset.extraIconClass}`
            : 'fa-solid fa-check';
        replaceBtnIcon(btn, checkClass);
    }
    btn.classList.add('is-copied');
    if (btn._copyResetTimer) clearTimeout(btn._copyResetTimer);
    btn._copyResetTimer = setTimeout(() => {
        btn._copyResetTimer = null;
        btn.classList.remove('is-copied');
        if (btn.dataset.origIconClass) {
            replaceBtnIcon(btn, btn.dataset.origIconClass);
        }
    }, duration);
}

export function pulseHighlight(el, duration = 2300) {
    if (!el) return;
    try {
        el.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
    } catch (_) { /* ignore */ }
    el.classList.remove('is-highlighted');
    void el.offsetWidth;
    el.classList.add('is-highlighted');
    if (el._highlightTimer) clearTimeout(el._highlightTimer);
    el._highlightTimer = setTimeout(() => {
        el._highlightTimer = null;
        el.classList.remove('is-highlighted');
    }, duration);
}

export function ringNotificationBell() {
    if (prefersReducedMotion()) return;
    document.querySelectorAll('[data-view="notifications"] i.fa-bell, a[href*="view-notifications"] i.fa-bell').forEach((icon) => {
        icon.classList.remove('bell-ring');
        void icon.offsetWidth;
        icon.classList.add('bell-ring');
        setTimeout(() => icon.classList.remove('bell-ring'), 700);
    });
}


// Auto-select numeric inputs on focus so typing replaces 0 / 1 immediately without manual backspace
if (typeof document !== 'undefined' && !window.__valuonNumAutoSelectBound) {
    window.__valuonNumAutoSelectBound = true;
    document.addEventListener('focusin', (e) => {
        const el = e.target;
        if (!(el instanceof HTMLInputElement) || el.type !== 'number') return;
        if (el.readOnly || el.disabled || !el.value.trim()) return;
        requestAnimationFrame(() => {
            if (document.activeElement === el) {
                try { el.select(); } catch (_) {}
            }
        });
        const onMouseUp = (mu) => {
            mu.preventDefault();
        };
        el.addEventListener('mouseup', onMouseUp, { once: true });
        setTimeout(() => el.removeEventListener('mouseup', onMouseUp), 300);
    });
}

/**
 * Apple Wallet-style Tap-to-Expand Fullscreen QR lightbox on a pure white high-contrast card.
 * Tap anywhere or press Escape to smoothly dismiss.
 */
export function openQrFullscreen(imgSrc, caption = '') {
    if (!imgSrc || typeof document === 'undefined') return;
    if (!document.getElementById('valuon-qr-lightbox-style')) {
        const st = document.createElement('style');
        st.id = 'valuon-qr-lightbox-style';
        st.textContent = `
            .valuon-qr-lightbox {
                position: fixed;
                inset: 0;
                z-index: 20050;
                display: flex;
                flex-direction: column;
                align-items: center;
                justify-content: center;
                gap: 16px;
                padding: 24px;
                background: rgba(5, 8, 15, 0.84);
                backdrop-filter: blur(12px);
                -webkit-backdrop-filter: blur(12px);
                opacity: 0;
                cursor: zoom-out;
                transition: opacity 0.22s ease;
            }
            .valuon-qr-lightbox.is-open {
                opacity: 1;
            }
            .valuon-qr-lightbox-card {
                background: #ffffff;
                padding: 20px;
                border-radius: 26px;
                box-shadow: 0 28px 80px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(255, 255, 255, 0.18), 0 0 64px rgba(59, 130, 246, 0.22);
                transform: scale(0.84);
                transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1);
            }
            .valuon-qr-lightbox.is-open .valuon-qr-lightbox-card {
                transform: scale(1);
            }
            .valuon-qr-lightbox-img {
                display: block;
                width: min(76vw, 310px);
                width: min(76vw, 310px, 62dvh);
                height: min(76vw, 310px);
                height: min(76vw, 310px, 62dvh);
                object-fit: contain;
                image-rendering: pixelated;
                border-radius: 8px;
            }
            .valuon-qr-lightbox-close {
                position: absolute;
                top: max(16px, env(safe-area-inset-top));
                right: max(16px, env(safe-area-inset-right));
                width: 40px;
                height: 40px;
                border-radius: 999px;
                border: 1px solid rgba(255, 255, 255, 0.22);
                background: rgba(15, 23, 42, 0.72);
                color: #f8fafc;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                cursor: pointer;
                font-size: 1.05rem;
            }
            .valuon-qr-lightbox-close:focus-visible {
                outline: 2px solid #60a5fa;
                outline-offset: 2px;
            }
            .valuon-qr-lightbox-caption {
                color: rgba(248, 250, 252, 0.92);
                font-size: 0.9rem;
                font-weight: 700;
                letter-spacing: 0.03em;
                text-align: center;
                margin: 0;
            }
            @media (prefers-reduced-motion: reduce) {
                .valuon-qr-lightbox,
                .valuon-qr-lightbox-card {
                    transition: none !important;
                }
            }
        `;
        document.head.appendChild(st);
    }

    document.querySelector('.valuon-qr-lightbox')?.remove();
    haptic('light');

    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const overlay = document.createElement('div');
    overlay.className = 'valuon-qr-lightbox';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', caption || 'QR Code');

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'valuon-qr-lightbox-close';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.innerHTML = '<i class="fa-solid fa-xmark" aria-hidden="true"></i>';
    overlay.appendChild(closeBtn);

    const card = document.createElement('div');
    card.className = 'valuon-qr-lightbox-card';

    const img = document.createElement('img');
    img.className = 'valuon-qr-lightbox-img';
    img.src = imgSrc;
    img.alt = caption || 'QR Code';
    card.appendChild(img);
    overlay.appendChild(card);

    if (caption) {
        const cap = document.createElement('p');
        cap.className = 'valuon-qr-lightbox-caption';
        cap.textContent = caption;
        overlay.appendChild(cap);
    }

    let closed = false;
    const close = () => {
        if (closed) return;
        closed = true;
        document.removeEventListener('keydown', onKey, true);
        overlay.classList.remove('is-open');
        setTimeout(() => overlay.remove(), 220);
        if (previouslyFocused && previouslyFocused.isConnected) {
            try { previouslyFocused.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
        }
    };
    const onKey = (e) => {
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            close();
            return;
        }
        if (e.key === 'Tab') {
            e.preventDefault();
            closeBtn.focus({ preventScroll: true });
        }
    };
    closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        close();
    });
    overlay.addEventListener('click', close);
    document.addEventListener('keydown', onKey, true);

    document.body.appendChild(overlay);
    requestAnimationFrame(() => {
        if (closed) return;
        overlay.classList.add('is-open');
        try { closeBtn.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
    });
    // A rotating pass must disappear immediately when its token is retired.
    return () => {
        close();
        overlay.remove();
    };
}

// =========================================================================
// Hold-to-Confirm (1.2s) for irreversible actions
// =========================================================================

let holdConfirmStylesInjected = false;

function injectHoldConfirmStyles() {
    if (holdConfirmStylesInjected || typeof document === 'undefined') return;
    holdConfirmStylesInjected = true;
    const style = document.createElement('style');
    style.id = 'valuon-hold-confirm-styles';
    style.textContent = `
        .btn-hold-confirm {
            position: relative;
            overflow: hidden;
            flex-wrap: wrap;
            row-gap: 4px;
            column-gap: 8px;
            white-space: normal;
            text-align: center;
            user-select: none;
            -webkit-user-select: none;
            -webkit-touch-callout: none;
            touch-action: none;
            transition: transform 0.14s ease, border-color 0.16s ease, color 0.16s ease, background-color 0.16s ease;
        }
        .btn-hold-confirm > * {
            position: relative;
            z-index: 1;
        }
        .btn-hold-confirm::before {
            content: '';
            position: absolute;
            inset: 0;
            background: rgba(127, 29, 29, 0.48);
            transform-origin: left center;
            transform: scaleX(0);
            transition: transform 0.14s ease-out;
            pointer-events: none;
            z-index: 0;
        }
        .btn-hold-confirm.btn-outline::before {
            background: rgba(239, 68, 68, 0.24);
        }
        .btn-hold-confirm.btn-outline.is-holding {
            border-color: rgba(239, 68, 68, 0.7);
            color: #dc2626;
        }
        [data-theme="dark"] .btn-hold-confirm.btn-outline.is-holding {
            color: #fca5a5;
        }
        .btn-hold-confirm.is-holding {
            transform: scale(0.985);
        }
        .btn-hold-confirm.is-holding::before {
            transform: scaleX(1);
            transition: transform var(--hold-duration, 1200ms) linear;
        }
        .btn-hold-confirm.is-hold-short {
            animation: valuonHoldShake 0.3s ease;
        }
        .btn-hold-cue {
            display: inline-flex;
            align-items: center;
            padding: 0.14rem 0.48rem;
            border-radius: 999px;
            font-size: 0.7rem;
            font-weight: 600;
            line-height: 1.2;
            letter-spacing: 0.01em;
            background: rgba(255, 255, 255, 0.18);
            color: rgba(255, 255, 255, 0.94);
            white-space: nowrap;
            transition: opacity 0.16s ease;
        }
        .btn-hold-confirm.is-hold-short .btn-hold-cue {
            display: none;
        }
        .btn-hold-confirm:disabled .btn-hold-cue {
            opacity: 0.55;
        }
        @keyframes valuonHoldShake {
            0%, 100% { transform: translateX(0); }
            25% { transform: translateX(-4px); }
            55% { transform: translateX(4px); }
            80% { transform: translateX(-2px); }
        }
        @media (prefers-reduced-motion: reduce) {
            .btn-hold-confirm.is-hold-short {
                animation: none;
            }
            .btn-hold-confirm.is-holding {
                transform: none;
            }
        }
    `;
    document.head.appendChild(style);
}

function getButtonTextTarget(btn, explicitLabelEl) {
    if (explicitLabelEl) return explicitLabelEl;
    const span = btn.querySelector('span');
    return span || btn;
}

function flashShortHoldHint(btn, labelEl, hintText) {
    btn.classList.remove('is-hold-short');
    void btn.offsetWidth;
    btn.classList.add('is-hold-short');
    haptic('selection');

    const target = getButtonTextTarget(btn, labelEl);
    if (!target || !hintText) return;

    if (btn._holdHintTimer) {
        clearTimeout(btn._holdHintTimer);
        btn._holdHintTimer = null;
    } else {
        btn._holdOrigText = target.textContent;
    }
    target.textContent = hintText;
    btn._holdHintTimer = setTimeout(() => {
        btn._holdHintTimer = null;
        if (btn.isConnected && !btn.disabled && typeof btn._holdOrigText === 'string') {
            target.textContent = btn._holdOrigText;
        }
        delete btn._holdOrigText;
        btn.classList.remove('is-hold-short');
    }, 1450);
}

function restoreHintIfActive(btn, labelEl) {
    if (!btn._holdHintTimer) return;
    clearTimeout(btn._holdHintTimer);
    btn._holdHintTimer = null;
    const target = getButtonTextTarget(btn, labelEl);
    if (target && typeof btn._holdOrigText === 'string') {
        target.textContent = btn._holdOrigText;
    }
    delete btn._holdOrigText;
    btn.classList.remove('is-hold-short');
}

export function resetHoldToConfirm(btn) {
    if (!btn) return;
    if (btn._holdHintTimer) {
        clearTimeout(btn._holdHintTimer);
        btn._holdHintTimer = null;
    }
    delete btn._holdOrigText;
    btn.classList.remove('is-hold-short', 'is-holding', 'is-hold-confirmed');
}

export function attachHoldToConfirm(btn, {
    duration = 1200,
    canStart = () => true,
    getHintText = () => 'Hold 1.2s',
    labelEl = null,
    onConfirm = () => {},
} = {}) {
    if (!btn || btn._holdConfirmBound) return;
    btn._holdConfirmBound = true;
    injectHoldConfirmStyles();

    btn.classList.add('btn-hold-confirm');
    btn.style.setProperty('--hold-duration', `${duration}ms`);

    let holdTimer = null;
    let holding = false;
    let confirmed = false;

    const cancelHold = (showHint) => {
        if (!holding) return;
        holding = false;
        if (holdTimer) {
            clearTimeout(holdTimer);
            holdTimer = null;
        }
        btn.classList.remove('is-holding');
        if (showHint && !confirmed && !btn.disabled) {
            flashShortHoldHint(btn, labelEl, getHintText(btn));
        }
    };

    const startHold = () => {
        if (holding || btn.disabled) return;
        if (typeof canStart === 'function' && !canStart(btn)) return;
        restoreHintIfActive(btn, labelEl);
        holding = true;
        confirmed = false;
        haptic('light');
        btn.classList.remove('is-holding');
        void btn.offsetWidth;
        btn.classList.add('is-holding');

        holdTimer = setTimeout(() => {
            holdTimer = null;
            holding = false;
            confirmed = true;
            btn.classList.remove('is-holding');
            haptic('warning');
            onConfirm(btn);
        }, duration);
    };

    btn.addEventListener('click', (e) => {
        e.preventDefault();
    });
    btn.addEventListener('contextmenu', (e) => {
        if (holding) e.preventDefault();
    });
    btn.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        startHold();
    });
    btn.addEventListener('pointerup', () => cancelHold(true));
    btn.addEventListener('pointercancel', () => cancelHold(false));
    btn.addEventListener('pointerleave', () => cancelHold(true));
    btn.addEventListener('blur', () => cancelHold(false));

    btn.addEventListener('keydown', (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
            e.preventDefault();
            startHold();
        }
    });
    btn.addEventListener('keyup', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            cancelHold(true);
        }
    });
}

export function bindDelegatedHoldToConfirm(container, selector, {
    duration = 1200,
    canStart = () => true,
    getHintText = () => 'Hold 1.2s',
    onConfirm = () => {},
} = {}) {
    if (!container || container._delegatedHoldBound) return;
    container._delegatedHoldBound = true;
    injectHoldConfirmStyles();

    let activeBtn = null;
    let holdTimer = null;
    let confirmed = false;

    const cancelActive = (showHint) => {
        if (!activeBtn) return;
        const btn = activeBtn;
        activeBtn = null;
        if (holdTimer) {
            clearTimeout(holdTimer);
            holdTimer = null;
        }
        btn.classList.remove('is-holding');
        if (showHint && !confirmed && !btn.disabled && btn.isConnected) {
            flashShortHoldHint(btn, null, getHintText(btn));
        }
    };

    const startForBtn = (btn) => {
        if (!btn || btn.disabled || activeBtn === btn) return;
        if (typeof canStart === 'function' && !canStart(btn)) return;
        cancelActive(false);
        restoreHintIfActive(btn, null);
        btn.classList.add('btn-hold-confirm');
        btn.style.setProperty('--hold-duration', `${duration}ms`);
        activeBtn = btn;
        confirmed = false;
        haptic('light');
        btn.classList.remove('is-holding');
        void btn.offsetWidth;
        btn.classList.add('is-holding');

        holdTimer = setTimeout(() => {
            holdTimer = null;
            const targetBtn = activeBtn;
            activeBtn = null;
            confirmed = true;
            if (targetBtn) {
                targetBtn.classList.remove('is-holding');
                haptic('warning');
                onConfirm(targetBtn);
            }
        }, duration);
    };

    container.addEventListener('click', (e) => {
        const btn = e.target?.closest?.(selector);
        if (btn) e.preventDefault();
    });
    container.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        const btn = e.target?.closest?.(selector);
        if (btn) startForBtn(btn);
    });
    container.addEventListener('pointerup', () => cancelActive(true));
    container.addEventListener('pointercancel', () => cancelActive(false));
    container.addEventListener('pointerout', (e) => {
        if (activeBtn && !activeBtn.contains(e.relatedTarget)) {
            cancelActive(true);
        }
    });
    container.addEventListener('keydown', (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
            const btn = e.target?.closest?.(selector);
            if (btn) {
                e.preventDefault();
                startForBtn(btn);
            }
        }
    });
    container.addEventListener('keyup', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            cancelActive(true);
        }
    });
}

// =========================================================================
// Dynamic Island Live Activity Pill (OCR, PDF, Walk-in QR, Network status)
// =========================================================================

let liveIslandStylesInjected = false;

function injectLiveIslandStyles() {
    if (liveIslandStylesInjected || typeof document === 'undefined') return;
    liveIslandStylesInjected = true;
    const style = document.createElement('style');
    style.id = 'valuon-live-island-styles';
    style.textContent = `
        #valuon-live-island {
            position: fixed;
            bottom: calc(22px + env(safe-area-inset-bottom, 0px));
            top: auto;
            left: 50%;
            z-index: 12000;
            display: inline-flex;
            align-items: center;
            gap: 0.5rem;
            min-height: 36px;
            max-width: min(92vw, 360px);
            padding: 0.36rem 0.82rem 0.36rem 0.48rem;
            border-radius: 999px;
            background: rgba(255, 255, 255, 0.92);
            color: #0f172a;
            border: 1px solid rgba(15, 23, 42, 0.1);
            box-shadow: 0 12px 32px -6px rgba(15, 23, 42, 0.14), 0 2px 6px rgba(15, 23, 42, 0.06), inset 0 1px 0 rgba(255, 255, 255, 0.8);
            backdrop-filter: blur(16px) saturate(180%);
            -webkit-backdrop-filter: blur(16px) saturate(180%);
            font-family: -apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', sans-serif;
            font-size: 0.8rem;
            font-weight: 500;
            line-height: 1.2;
            letter-spacing: -0.01em;
            overflow: hidden;
            pointer-events: none;
            opacity: 0;
            transform: translate(-50%, 16px) scale(0.96);
            transition: transform 0.32s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.22s ease, border-color 0.22s ease, box-shadow 0.22s ease;
        }
        [data-theme="dark"] #valuon-live-island {
            background: rgba(17, 19, 24, 0.92);
            color: #f4f5f7;
            border-color: rgba(255, 255, 255, 0.11);
            box-shadow: 0 16px 38px -6px rgba(0, 0, 0, 0.6), 0 2px 8px rgba(0, 0, 0, 0.35), inset 0 1px 0 rgba(255, 255, 255, 0.06);
        }
        #valuon-live-island.is-visible {
            opacity: 1;
            transform: translate(-50%, 0) scale(1);
        }
        #valuon-live-island.is-done {
            border-color: rgba(16, 185, 129, 0.32);
        }
        [data-theme="dark"] #valuon-live-island.is-done {
            border-color: rgba(52, 211, 153, 0.28);
        }
        #valuon-live-island.is-error {
            border-color: rgba(239, 68, 68, 0.32);
        }
        [data-theme="dark"] #valuon-live-island.is-error {
            border-color: rgba(248, 113, 113, 0.3);
        }
        #valuon-live-island.is-offline {
            border-color: rgba(245, 158, 11, 0.36);
        }
        [data-theme="dark"] #valuon-live-island.is-offline {
            border-color: rgba(251, 191, 36, 0.3);
        }
        .vli-icon {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 22px;
            height: 22px;
            border-radius: 999px;
            flex-shrink: 0;
            background: rgba(37, 99, 235, 0.1);
            color: #2563eb;
            transition: background-color 0.2s ease, color 0.2s ease;
        }
        [data-theme="dark"] .vli-icon {
            background: rgba(59, 130, 246, 0.16);
            color: #60a5fa;
        }
        #valuon-live-island.has-progress .vli-icon {
            background: transparent;
        }
        #valuon-live-island.is-done .vli-icon {
            background: rgba(16, 185, 129, 0.14);
            color: #059669;
            animation: vliPop 0.28s cubic-bezier(0.22, 1, 0.36, 1);
        }
        [data-theme="dark"] #valuon-live-island.is-done .vli-icon {
            background: rgba(52, 211, 153, 0.16);
            color: #34d399;
        }
        #valuon-live-island.is-error .vli-icon {
            background: rgba(239, 68, 68, 0.14);
            color: #dc2626;
        }
        [data-theme="dark"] #valuon-live-island.is-error .vli-icon {
            background: rgba(248, 113, 113, 0.16);
            color: #f87171;
        }
        #valuon-live-island.is-offline .vli-icon {
            background: rgba(245, 158, 11, 0.15);
            color: #d97706;
        }
        [data-theme="dark"] #valuon-live-island.is-offline .vli-icon {
            background: rgba(251, 191, 36, 0.16);
            color: #fbbf24;
        }
        .vli-svg {
            width: 13px;
            height: 13px;
            display: block;
            flex-shrink: 0;
        }
        .vli-spinner {
            width: 14px;
            height: 14px;
            animation: vliSpin 0.85s linear infinite;
        }
        .vli-ring {
            width: 20px;
            height: 20px;
            transform: rotate(-90deg);
            display: block;
        }
        .vli-ring-track {
            fill: none;
            stroke: rgba(15, 23, 42, 0.12);
            stroke-width: 2.2;
        }
        [data-theme="dark"] .vli-ring-track {
            stroke: rgba(255, 255, 255, 0.14);
        }
        .vli-ring-fill {
            fill: none;
            stroke: #2563eb;
            stroke-width: 2.2;
            stroke-linecap: round;
            transition: stroke-dashoffset 0.24s cubic-bezier(0.22, 1, 0.36, 1), stroke 0.2s ease;
        }
        [data-theme="dark"] .vli-ring-fill {
            stroke: #60a5fa;
        }
        .vli-ring-fill.is-complete {
            stroke: #10b981;
        }
        .vli-dot {
            width: 7px;
            height: 7px;
            border-radius: 50%;
            background: #2563eb;
            box-shadow: 0 0 0 0 rgba(37, 99, 235, 0.55);
            animation: vliPulse 1.7s ease-out infinite;
        }
        [data-theme="dark"] .vli-dot {
            background: #60a5fa;
            box-shadow: 0 0 0 0 rgba(96, 165, 250, 0.55);
        }
        @keyframes vliSpin {
            to { transform: rotate(360deg); }
        }
        @keyframes vliPop {
            0% { transform: scale(0.75); }
            65% { transform: scale(1.08); }
            100% { transform: scale(1); }
        }
        @keyframes vliPulse {
            0% { box-shadow: 0 0 0 0 rgba(59, 130, 246, 0.55); }
            70% { box-shadow: 0 0 0 6px rgba(59, 130, 246, 0); }
            100% { box-shadow: 0 0 0 0 rgba(59, 130, 246, 0); }
        }
        .vli-text {
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            min-width: 0;
            font-variant-numeric: tabular-nums;
        }
        .vli-pct {
            font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
            font-variant-numeric: tabular-nums;
            font-size: 0.72rem;
            font-weight: 600;
            color: #64748b;
            padding-left: 0.35rem;
            margin-left: 0.1rem;
            border-left: 1px solid rgba(15, 23, 42, 0.1);
            flex-shrink: 0;
        }
        [data-theme="dark"] .vli-pct {
            color: #94a3b8;
            border-left-color: rgba(255, 255, 255, 0.12);
        }
        @media (max-width: 768px) {
            #valuon-live-island {
                top: calc(10px + env(safe-area-inset-top, 0px));
                bottom: auto;
                min-height: 34px;
                padding: 0.32rem 0.78rem 0.32rem 0.42rem;
                font-size: 0.78rem;
                transform: translate(-50%, -130%) scale(0.92);
            }
            #valuon-live-island.is-visible {
                transform: translate(-50%, 0) scale(1);
            }
        }
        @media (prefers-reduced-motion: reduce) {
            #valuon-live-island {
                transition: opacity 0.15s ease;
                transform: translate(-50%, 0);
            }
            .vli-dot, .vli-spinner {
                animation: none;
            }
        }
    `;
    document.head.appendChild(style);
}

const VLI_RING_CIRCUMFERENCE = 2 * Math.PI * 7.5; // 47.1239

function buildLiveIslandIconSvg(type, progress) {
    if (typeof progress === 'number' && Number.isFinite(progress)) {
        const clamped = Math.max(0, Math.min(100, progress));
        const offset = VLI_RING_CIRCUMFERENCE * (1 - clamped / 100);
        const doneCls = clamped >= 100 ? ' is-complete' : '';
        return `<svg class="vli-ring" viewBox="0 0 20 20" aria-hidden="true">` +
            `<circle class="vli-ring-track" cx="10" cy="10" r="7.5"></circle>` +
            `<circle class="vli-ring-fill${doneCls}" cx="10" cy="10" r="7.5" stroke-dasharray="${VLI_RING_CIRCUMFERENCE.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}"></circle>` +
            `</svg>`;
    }
    if (type === 'done') {
        return `<svg class="vli-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>`;
    }
    if (type === 'error') {
        return `<svg class="vli-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`;
    }
    if (type === 'offline') {
        return `<svg class="vli-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="2" y1="2" x2="22" y2="22"></line><path d="M8.5 16.5a5 5 0 0 1 7 0"></path><path d="M2 8.82a15 15 0 0 1 4.17-2.65"></path><path d="M10.66 5c4.01-.36 8.14.9 11.34 3.76"></path><path d="M16.85 11.25a10 10 0 0 1 2.22 1.68"></path><path d="M5 13a10 10 0 0 1 5.24-2.76"></path><line x1="12" y1="20" x2="12.01" y2="20"></line></svg>`;
    }
    if (type === 'dot') {
        return `<span class="vli-dot" aria-hidden="true"></span>`;
    }
    return `<svg class="vli-spinner" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9" opacity="0.22"></circle><path d="M21 12a9 9 0 0 0-9-9"></path></svg>`;
}

function createLiveIslandController() {
    const tasks = new Map();
    let el = null;
    let iconEl = null;
    let textEl = null;
    let pctEl = null;
    let transientTimer = null;
    let transientState = null;
    let lastIconMode = '';

    function ensureEl() {
        if (el && el.isConnected) return el;
        if (typeof document === 'undefined' || !document.body) return null;
        injectLiveIslandStyles();
        el = document.createElement('div');
        el.id = 'valuon-live-island';
        el.setAttribute('role', 'status');
        el.setAttribute('aria-live', 'polite');

        iconEl = document.createElement('span');
        iconEl.className = 'vli-icon';
        textEl = document.createElement('span');
        textEl.className = 'vli-text';
        pctEl = document.createElement('span');
        pctEl.className = 'vli-pct';

        el.appendChild(iconEl);
        el.appendChild(textEl);
        el.appendChild(pctEl);
        document.body.appendChild(el);
        return el;
    }

    function pickTopTask() {
        let best = null;
        for (const item of tasks.values()) {
            if (!best || item.priority > best.priority || (item.priority === best.priority && item.updatedAt > best.updatedAt)) {
                best = item;
            }
        }
        return best;
    }

    function render() {
        const node = ensureEl();
        if (!node) return;

        const current = transientState || pickTopTask();
        if (!current) {
            node.classList.remove('is-visible', 'is-done', 'is-error', 'is-offline', 'has-progress');
            lastIconMode = '';
            return;
        }

        node.classList.remove('is-done', 'is-error', 'is-offline', 'has-progress');
        if (current.tone === 'done') node.classList.add('is-done');
        else if (current.tone === 'error') node.classList.add('is-error');
        else if (current.tone === 'offline') node.classList.add('is-offline');

        const hasProgress = typeof current.progress === 'number' && Number.isFinite(current.progress);
        if (hasProgress) {
            const clamped = Math.max(0, Math.min(100, Math.round(current.progress)));
            node.classList.add('has-progress');
            pctEl.textContent = `${clamped}%`;
            pctEl.style.display = '';
            if (lastIconMode === 'progress') {
                const fillCircle = iconEl.querySelector('.vli-ring-fill');
                if (fillCircle) {
                    const offset = VLI_RING_CIRCUMFERENCE * (1 - clamped / 100);
                    fillCircle.setAttribute('stroke-dashoffset', offset.toFixed(2));
                    fillCircle.classList.toggle('is-complete', clamped >= 100);
                }
            } else {
                iconEl.innerHTML = buildLiveIslandIconSvg('progress', clamped);
                lastIconMode = 'progress';
            }
        } else {
            pctEl.textContent = '';
            pctEl.style.display = 'none';
            const mode = current.tone === 'done' ? 'done'
                : (current.tone === 'error' ? 'error'
                    : (current.tone === 'offline' ? 'offline'
                        : (current.icon === 'dot' ? 'dot' : 'spinner')));
            if (lastIconMode !== mode) {
                iconEl.innerHTML = buildLiveIslandIconSvg(mode, null);
                lastIconMode = mode;
            }
        }

        textEl.textContent = current.text || '';

        requestAnimationFrame(() => node.classList.add('is-visible'));
    }

    function clearTransient() {
        if (transientTimer) {
            clearTimeout(transientTimer);
            transientTimer = null;
        }
        transientState = null;
    }

    return {
        start(id, { text = '', icon = 'fa-solid fa-circle-notch fa-spin', progress = null, tone = 'active', priority = 10 } = {}) {
            if (!id) return;
            clearTransient();
            tasks.set(id, { id, text, icon, progress, tone, priority, updatedAt: Date.now() });
            render();
        },
        update(id, patch = {}) {
            const existing = tasks.get(id);
            if (!existing) return;
            Object.assign(existing, patch, { updatedAt: Date.now() });
            if (!transientState) render();
        },
        done(id, text, { holdMs = 1350 } = {}) {
            tasks.delete(id);
            clearTransient();
            haptic('light');
            transientState = {
                text: text || 'Done',
                icon: 'fa-solid fa-circle-check',
                progress: null,
                tone: 'done',
            };
            render();
            transientTimer = setTimeout(() => {
                transientTimer = null;
                transientState = null;
                render();
            }, holdMs);
        },
        error(id, text, { holdMs = 2100 } = {}) {
            tasks.delete(id);
            clearTransient();
            transientState = {
                text: text || 'Error',
                icon: 'fa-solid fa-triangle-exclamation',
                progress: null,
                tone: 'error',
            };
            render();
            transientTimer = setTimeout(() => {
                transientTimer = null;
                transientState = null;
                render();
            }, holdMs);
        },
        dismiss(id) {
            if (tasks.delete(id)) {
                render();
            }
        },
    };
}

export const liveIsland = createLiveIslandController();

if (typeof window !== 'undefined') {
    window.ValuonIsland = liveIsland;
}

// === Full-Window File Drop Overlay (Linear / Vercel style) ===
function ensureWindowDropStyles() {
    if (typeof document === 'undefined' || document.getElementById('valuon-window-drop-styles')) return;
    const style = document.createElement('style');
    style.id = 'valuon-window-drop-styles';
    style.textContent = `
        .valuon-window-drop-overlay {
            position: fixed;
            inset: 0;
            z-index: 10500;
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 20px;
            background: rgba(15, 23, 42, 0.34);
            backdrop-filter: blur(10px);
            -webkit-backdrop-filter: blur(10px);
            opacity: 0;
            pointer-events: none;
            transition: opacity 0.18s cubic-bezier(0.22, 1, 0.36, 1);
        }
        [data-theme="dark"] .valuon-window-drop-overlay {
            background: rgba(6, 8, 12, 0.62);
        }
        .valuon-window-drop-overlay.is-visible {
            opacity: 1;
            pointer-events: auto;
        }
        .valuon-window-drop-frame {
            width: 100%;
            height: 100%;
            border-radius: 26px;
            border: 1.5px dashed rgba(15, 23, 42, 0.18);
            background: rgba(255, 255, 255, 0.18);
            display: flex;
            align-items: center;
            justify-content: center;
            pointer-events: none;
        }
        [data-theme="dark"] .valuon-window-drop-frame {
            border-color: rgba(255, 255, 255, 0.18);
            background: rgba(255, 255, 255, 0.02);
        }
        .valuon-window-drop-card {
            position: relative;
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 10px;
            padding: 32px 40px;
            border-radius: 24px;
            background: rgba(255, 255, 255, 0.88);
            backdrop-filter: blur(28px) saturate(180%);
            -webkit-backdrop-filter: blur(28px) saturate(180%);
            border: 1px solid rgba(15, 23, 42, 0.1);
            box-shadow:
                inset 0 1px 0 rgba(255, 255, 255, 0.85),
                0 28px 64px -16px rgba(15, 23, 42, 0.2);
            text-align: center;
            max-width: 400px;
            transform: scale(0.95) translateY(8px);
            transition: transform 0.24s cubic-bezier(0.22, 1, 0.36, 1);
        }
        [data-theme="dark"] .valuon-window-drop-card {
            background: rgba(20, 23, 29, 0.86);
            border-color: rgba(255, 255, 255, 0.12);
            box-shadow:
                inset 0 1px 0 rgba(255, 255, 255, 0.12),
                0 32px 72px -16px rgba(0, 0, 0, 0.72);
        }
        .valuon-window-drop-overlay.is-visible .valuon-window-drop-card {
            transform: scale(1) translateY(0);
        }
        .valuon-window-drop-icon {
            width: 56px;
            height: 56px;
            border-radius: 16px;
            margin-bottom: 4px;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            font-size: 22px;
            background: #111317;
            color: #ffffff;
            box-shadow: 0 10px 24px -6px rgba(15, 23, 42, 0.35);
            animation: valuonDropFloat 2s ease-in-out infinite;
        }
        [data-theme="dark"] .valuon-window-drop-icon {
            background: #ffffff;
            color: #0b0d10;
            box-shadow: 0 10px 28px -6px rgba(255, 255, 255, 0.22);
        }
        .valuon-window-drop-title {
            font-family: var(--font-main, -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", sans-serif);
            font-size: 1.08rem;
            font-weight: 600;
            letter-spacing: -0.02em;
            color: #0f172a;
            margin: 0;
            line-height: 1.3;
        }
        [data-theme="dark"] .valuon-window-drop-title {
            color: #f3f5f8;
        }
        .valuon-window-drop-subtitle {
            font-family: var(--font-main, -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", sans-serif);
            font-size: 0.84rem;
            color: #64748b;
            margin: 0;
            line-height: 1.45;
        }
        [data-theme="dark"] .valuon-window-drop-subtitle {
            color: #8b95a5;
        }
        @keyframes valuonDropFloat {
            0%, 100% { transform: translateY(0); }
            50% { transform: translateY(-3px); }
        }
        @media (prefers-reduced-motion: reduce) {
            .valuon-window-drop-overlay,
            .valuon-window-drop-card {
                transition: none !important;
            }
            .valuon-window-drop-icon {
                animation: none !important;
            }
        }
    `;
    document.head.appendChild(style);
}

export function attachWindowFileDrop({
    getText = () => ({ title: 'Drop receipt here', subtitle: 'JPG, PNG, WebP, or PDF' }),
    icon = 'fa-solid fa-cloud-arrow-up',
    shouldHandle = () => true,
    onDropFiles,
} = {}) {
    if (typeof window === 'undefined' || typeof document === 'undefined' || typeof onDropFiles !== 'function') {
        return () => {};
    }
    ensureWindowDropStyles();

    const overlay = document.createElement('div');
    overlay.className = 'valuon-window-drop-overlay';
    overlay.setAttribute('aria-hidden', 'true');
    overlay.innerHTML = `
        <div class="valuon-window-drop-frame">
            <div class="valuon-window-drop-card">
                <div class="valuon-window-drop-icon"><i class="${icon}" aria-hidden="true"></i></div>
                <p class="valuon-window-drop-title"></p>
                <p class="valuon-window-drop-subtitle"></p>
            </div>
        </div>
    `;
    const titleEl = overlay.querySelector('.valuon-window-drop-title');
    const subEl = overlay.querySelector('.valuon-window-drop-subtitle');
    document.body.appendChild(overlay);

    let dragDepth = 0;
    let isVisible = false;

    const isFileDrag = (e) => {
        const types = e?.dataTransfer?.types;
        if (!types) return false;
        return Array.from(types).includes('Files');
    };

    const show = () => {
        const copy = getText() || {};
        if (titleEl) titleEl.textContent = copy.title || 'Drop receipt here';
        if (subEl) subEl.textContent = copy.subtitle || 'JPG, PNG, WebP, or PDF';
        if (!isVisible) {
            isVisible = true;
            overlay.classList.add('is-visible');
            overlay.setAttribute('aria-hidden', 'false');
        }
    };

    const hide = () => {
        dragDepth = 0;
        if (isVisible) {
            isVisible = false;
            overlay.classList.remove('is-visible');
            overlay.setAttribute('aria-hidden', 'true');
        }
    };

    const onDragEnter = (e) => {
        if (!isFileDrag(e) || !shouldHandle()) return;
        e.preventDefault();
        dragDepth++;
        show();
    };

    const onDragOver = (e) => {
        if (!isFileDrag(e) || !shouldHandle()) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
        if (!isVisible) show();
    };

    const onDragLeave = (e) => {
        if (!isVisible) return;
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0 || !e.relatedTarget) {
            hide();
        }
    };

    const onDrop = (e) => {
        if (!isVisible && (!isFileDrag(e) || !shouldHandle())) return;
        e.preventDefault();
        e.stopPropagation();
        hide();
        const files = e.dataTransfer?.files;
        if (files && files.length > 0) {
            haptic('light');
            onDropFiles(files);
        }
    };

    const onKeyDown = (e) => {
        if (e.key === 'Escape' && isVisible) hide();
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop, true);
    window.addEventListener('dragend', hide);
    window.addEventListener('blur', hide);
    window.addEventListener('keydown', onKeyDown);

    return () => {
        hide();
        window.removeEventListener('dragenter', onDragEnter);
        window.removeEventListener('dragover', onDragOver);
        window.removeEventListener('dragleave', onDragLeave);
        window.removeEventListener('drop', onDrop, true);
        window.removeEventListener('dragend', hide);
        window.removeEventListener('blur', hide);
        window.removeEventListener('keydown', onKeyDown);
        overlay.remove();
    };
}

/**
 * Interactive iOS-style swipe-down-to-dismiss for mobile bottom-sheet drawers.
 * Follows the finger 1:1 with backdrop fade, respects inner scrollTop, and snaps or dismisses by distance/velocity.
 */
export function attachSheetSwipeToDismiss(drawerEl, backdropEl, onClose, { bodyEl = null, mobileMaxWidth = 768 } = {}) {
    if (!drawerEl || typeof onClose !== 'function' || drawerEl.dataset.swipeDismissBound) return;
    drawerEl.dataset.swipeDismissBound = '1';

    let tracking = false;
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let lastDy = 0;
    let startTime = 0;
    let startedInBody = false;

    const resetStyles = () => {
        drawerEl.classList.remove('is-dragging');
        backdropEl?.classList.remove('is-dragging');
        drawerEl.style.transform = '';
        if (backdropEl) backdropEl.style.opacity = '';
    };

    const onTouchStart = (e) => {
        if (window.innerWidth > mobileMaxWidth) return;
        if (!drawerEl.classList.contains('is-open')) return;
        if (!e.touches || e.touches.length !== 1) return;
        if (e.target.closest('input, textarea, select')) return;

        const touch = e.touches[0];
        startX = touch.clientX;
        startY = touch.clientY;
        lastDy = 0;
        startTime = Date.now();
        startedInBody = Boolean(bodyEl && bodyEl.contains(e.target));
        dragging = false;
        tracking = !startedInBody || (bodyEl.scrollTop <= 1);
    };

    const onTouchMove = (e) => {
        if (!tracking || !e.touches || e.touches.length !== 1) return;
        const touch = e.touches[0];
        const dx = touch.clientX - startX;
        const dy = touch.clientY - startY;

        if (!dragging) {
            if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) {
                tracking = false;
                return;
            }
            if (startedInBody && dy < 0) {
                tracking = false;
                return;
            }
            if (dy > 8 && Math.abs(dy) > Math.abs(dx)) {
                if (startedInBody && bodyEl && bodyEl.scrollTop > 1) {
                    tracking = false;
                    return;
                }
                dragging = true;
                drawerEl.classList.add('is-dragging');
                backdropEl?.classList.add('is-dragging');
            } else {
                return;
            }
        }

        if (e.cancelable) e.preventDefault();
        lastDy = dy;
        const offset = dy < 0 ? dy * 0.16 : dy;
        drawerEl.style.transform = `translate3d(0, ${offset.toFixed(1)}px, 0)`;
        if (backdropEl) {
            const h = Math.max(260, drawerEl.offsetHeight * 0.75);
            const alpha = Math.max(0, Math.min(1, 1 - Math.max(0, dy) / h));
            backdropEl.style.opacity = alpha.toFixed(3);
        }
    };

    const onTouchEnd = () => {
        if (!tracking) return;
        tracking = false;
        if (!dragging) return;
        dragging = false;

        const elapsed = Math.max(1, Date.now() - startTime);
        const velocity = lastDy / elapsed;
        const threshold = Math.min(125, (drawerEl.offsetHeight || 420) * 0.28);
        const shouldClose = lastDy > threshold || (lastDy > 44 && velocity > 0.45);

        resetStyles();
        if (shouldClose) {
            haptic('light');
            onClose();
        }
    };

    drawerEl.addEventListener('touchstart', onTouchStart, { passive: true });
    drawerEl.addEventListener('touchmove', onTouchMove, { passive: false });
    drawerEl.addEventListener('touchend', onTouchEnd, { passive: true });
    drawerEl.addEventListener('touchcancel', onTouchEnd, { passive: true });
}

export function cancelInspectorDrum(bodyEl) {
    if (!bodyEl || (!bodyEl._drumTimer && !bodyEl._drumInTimer)) return;
    clearTimeout(bodyEl._drumTimer);
    clearTimeout(bodyEl._drumInTimer);
    bodyEl._drumTimer = bodyEl._drumInTimer = null;
    bodyEl.style.transition = '';
    bodyEl.style.transform = '';
    bodyEl.style.opacity = '';
}

/**
 * Vertical "drum roll" transition when stepping prev/next (↑ / ↓) inside a desktop
 * inspector drawer. Current content exits in the scroll direction and the new
 * content glides in from the opposite side with an Apple spring curve.
 */
export function animateInspectorDrum(bodyEl, delta, renderFn) {
    if (typeof renderFn !== 'function') return;
    if (!bodyEl || prefersReducedMotion()) {
        renderFn();
        return;
    }

    const dir = delta >= 0 ? 1 : -1; // 1 = next (↓), -1 = prev (↑)
    if (bodyEl._drumTimer) {
        clearTimeout(bodyEl._drumTimer);
        bodyEl._drumTimer = null;
    }
    if (bodyEl._drumInTimer) {
        clearTimeout(bodyEl._drumInTimer);
        bodyEl._drumInTimer = null;
    }

    const runEnter = () => {
        renderFn();
        bodyEl.scrollTop = 0;
        bodyEl.style.transition = 'none';
        bodyEl.style.opacity = '0';
        bodyEl.style.transform = `translate3d(0, ${dir * 22}px, 0) scale(0.988)`;
        void bodyEl.offsetHeight;
        bodyEl.style.transition = 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 190ms ease-out';
        bodyEl.style.opacity = '1';
        bodyEl.style.transform = 'translate3d(0, 0, 0) scale(1)';
        bodyEl._drumInTimer = setTimeout(() => {
            bodyEl._drumInTimer = null;
            bodyEl.style.transition = '';
            bodyEl.style.transform = '';
            bodyEl.style.opacity = '';
        }, 235);
    };

    bodyEl.style.transition = 'transform 105ms cubic-bezier(0.4, 0, 1, 1), opacity 95ms ease-in';
    bodyEl.style.opacity = '0';
    bodyEl.style.transform = `translate3d(0, ${-dir * 16}px, 0) scale(0.988)`;

    bodyEl._drumTimer = setTimeout(() => {
        bodyEl._drumTimer = null;
        runEnter();
    }, 105);
}
