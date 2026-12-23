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
            navigator.vibrate(resolved);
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
                height: min(76vw, 310px);
                object-fit: contain;
                image-rendering: pixelated;
                border-radius: 8px;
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

    const overlay = document.createElement('div');
    overlay.className = 'valuon-qr-lightbox';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', caption || 'QR Code');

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
        document.removeEventListener('keydown', onKey);
        overlay.classList.remove('is-open');
        setTimeout(() => overlay.remove(), 220);
    };
    const onKey = (e) => {
        if (e.key === 'Escape') close();
    };
    overlay.addEventListener('click', close);
    document.addEventListener('keydown', onKey);

    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('is-open'));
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
            margin-left: 0.45rem;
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
            opacity: 0;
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
            top: calc(10px + env(safe-area-inset-top, 0px));
            left: 50%;
            z-index: 12000;
            display: inline-flex;
            align-items: center;
            gap: 0.52rem;
            min-height: 36px;
            max-width: min(92vw, 340px);
            padding: 0.44rem 0.92rem;
            border-radius: 999px;
            background: rgba(15, 23, 42, 0.92);
            color: #f8fafc;
            border: 1px solid rgba(255, 255, 255, 0.13);
            box-shadow: 0 14px 34px rgba(0, 0, 0, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.08);
            backdrop-filter: blur(14px);
            -webkit-backdrop-filter: blur(14px);
            font-family: -apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', sans-serif;
            font-size: 0.8rem;
            font-weight: 600;
            line-height: 1.2;
            letter-spacing: -0.01em;
            overflow: hidden;
            pointer-events: none;
            opacity: 0;
            transform: translate(-50%, -140%) scale(0.86);
            transition: transform 0.36s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.24s ease, border-color 0.24s ease, background-color 0.24s ease;
        }
        #valuon-live-island.is-visible {
            opacity: 1;
            transform: translate(-50%, 0) scale(1);
        }
        #valuon-live-island.is-done {
            background: rgba(6, 78, 59, 0.94);
            border-color: rgba(52, 211, 153, 0.45);
        }
        #valuon-live-island.is-error {
            background: rgba(127, 29, 29, 0.94);
            border-color: rgba(248, 113, 113, 0.45);
        }
        #valuon-live-island.is-offline {
            background: rgba(30, 41, 59, 0.95);
            border-color: rgba(251, 191, 36, 0.45);
        }
        .vli-icon {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 16px;
            height: 16px;
            flex-shrink: 0;
            font-size: 0.82rem;
            color: #60a5fa;
        }
        #valuon-live-island.is-done .vli-icon {
            color: #34d399;
        }
        #valuon-live-island.is-error .vli-icon {
            color: #fca5a5;
        }
        #valuon-live-island.is-offline .vli-icon {
            color: #fbbf24;
        }
        .vli-dot {
            width: 8px;
            height: 8px;
            border-radius: 50%;
            background: #38bdf8;
            box-shadow: 0 0 0 0 rgba(56, 189, 248, 0.7);
            animation: vliPulse 1.6s ease-out infinite;
        }
        @keyframes vliPulse {
            0% { box-shadow: 0 0 0 0 rgba(56, 189, 248, 0.7); }
            70% { box-shadow: 0 0 0 6px rgba(56, 189, 248, 0); }
            100% { box-shadow: 0 0 0 0 rgba(56, 189, 248, 0); }
        }
        .vli-text {
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            min-width: 0;
        }
        .vli-pct {
            font-variant-numeric: tabular-nums;
            font-size: 0.75rem;
            color: #93c5fd;
            flex-shrink: 0;
        }
        .vli-bar {
            position: absolute;
            left: 0;
            right: 0;
            bottom: 0;
            height: 2px;
            background: rgba(255, 255, 255, 0.08);
            overflow: hidden;
            opacity: 0;
            transition: opacity 0.2s ease;
        }
        #valuon-live-island.has-progress .vli-bar {
            opacity: 1;
        }
        .vli-bar-fill {
            height: 100%;
            width: 0%;
            background: linear-gradient(90deg, #3b82f6 0%, #10b981 100%);
            transition: width 0.22s ease;
        }
        @media (prefers-reduced-motion: reduce) {
            #valuon-live-island {
                transition: opacity 0.15s ease;
                transform: translate(-50%, 0);
            }
            .vli-dot {
                animation: none;
            }
        }
    `;
    document.head.appendChild(style);
}

function createLiveIslandController() {
    const tasks = new Map();
    let el = null;
    let iconEl = null;
    let textEl = null;
    let pctEl = null;
    let barFillEl = null;
    let transientTimer = null;
    let transientState = null;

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

        const bar = document.createElement('span');
        bar.className = 'vli-bar';
        barFillEl = document.createElement('span');
        barFillEl.className = 'vli-bar-fill';
        bar.appendChild(barFillEl);

        el.appendChild(iconEl);
        el.appendChild(textEl);
        el.appendChild(pctEl);
        el.appendChild(bar);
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
            return;
        }

        node.classList.remove('is-done', 'is-error', 'is-offline', 'has-progress');
        if (current.tone === 'done') node.classList.add('is-done');
        else if (current.tone === 'error') node.classList.add('is-error');
        else if (current.tone === 'offline') node.classList.add('is-offline');

        iconEl.textContent = '';
        if (current.icon === 'dot') {
            const dot = document.createElement('span');
            dot.className = 'vli-dot';
            iconEl.appendChild(dot);
        } else {
            const i = document.createElement('i');
            i.className = current.icon || 'fa-solid fa-circle-notch fa-spin';
            i.setAttribute('aria-hidden', 'true');
            iconEl.appendChild(i);
        }

        textEl.textContent = current.text || '';

        if (typeof current.progress === 'number' && Number.isFinite(current.progress)) {
            const clamped = Math.max(0, Math.min(100, Math.round(current.progress)));
            pctEl.textContent = `${clamped}%`;
            pctEl.style.display = '';
            barFillEl.style.width = `${clamped}%`;
            node.classList.add('has-progress');
        } else {
            pctEl.textContent = '';
            pctEl.style.display = 'none';
            barFillEl.style.width = '0%';
        }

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
            background: rgba(2, 6, 23, 0.56);
        }
        .valuon-window-drop-overlay.is-visible {
            opacity: 1;
            pointer-events: auto;
        }
        .valuon-window-drop-frame {
            width: 100%;
            height: 100%;
            border-radius: 24px;
            border: 2px dashed rgba(59, 130, 246, 0.78);
            background: rgba(59, 130, 246, 0.06);
            display: flex;
            align-items: center;
            justify-content: center;
            pointer-events: none;
        }
        [data-theme="dark"] .valuon-window-drop-frame {
            border-color: rgba(96, 165, 250, 0.72);
            background: rgba(59, 130, 246, 0.08);
        }
        .valuon-window-drop-card {
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 12px;
            padding: 28px 36px;
            border-radius: 22px;
            background: rgba(255, 255, 255, 0.94);
            border: 1px solid rgba(148, 163, 184, 0.28);
            box-shadow: 0 24px 60px rgba(15, 23, 42, 0.22);
            text-align: center;
            max-width: 420px;
            transform: scale(0.94) translateY(8px);
            transition: transform 0.22s cubic-bezier(0.22, 1, 0.36, 1);
        }
        [data-theme="dark"] .valuon-window-drop-card {
            background: rgba(15, 23, 42, 0.92);
            border-color: rgba(255, 255, 255, 0.14);
            box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55);
        }
        .valuon-window-drop-overlay.is-visible .valuon-window-drop-card {
            transform: scale(1) translateY(0);
        }
        .valuon-window-drop-icon {
            width: 60px;
            height: 60px;
            border-radius: 18px;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            font-size: 26px;
            background: rgba(37, 99, 235, 0.12);
            color: #2563eb;
            animation: valuonDropFloat 1.5s ease-in-out infinite;
        }
        [data-theme="dark"] .valuon-window-drop-icon {
            background: rgba(59, 130, 246, 0.2);
            color: #60a5fa;
        }
        .valuon-window-drop-title {
            font-size: 1.12rem;
            font-weight: 700;
            color: #0f172a;
            margin: 0;
            line-height: 1.3;
        }
        [data-theme="dark"] .valuon-window-drop-title {
            color: #f8fafc;
        }
        .valuon-window-drop-subtitle {
            font-size: 0.86rem;
            color: #64748b;
            margin: 0;
            line-height: 1.4;
        }
        [data-theme="dark"] .valuon-window-drop-subtitle {
            color: #94a3b8;
        }
        @keyframes valuonDropFloat {
            0%, 100% { transform: translateY(0); }
            50% { transform: translateY(-5px); }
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
