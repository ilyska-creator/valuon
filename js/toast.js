function escapeToastHtml(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function showToast(message, type = 'error', duration = 4000) {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const opts = (duration && typeof duration === 'object') ? duration : {};
    const rawDuration = (duration && typeof duration === 'object') ? opts.duration : duration;

    const icons = {
        error: 'fa-solid fa-circle-exclamation',
        success: 'fa-solid fa-circle-check',
        warning: 'fa-solid fa-triangle-exclamation',
        info: 'fa-solid fa-circle-info'
    };

    const rawLang = String((window.getValuonLang ? window.getValuonLang() : document.documentElement.lang) || 'en').toLowerCase().slice(0, 2);
    const TOAST_I18N = {
        en: { error: 'Error', success: 'Success', warning: 'Warning', info: 'Info', close: 'Close' },
        ru: { error: 'Ошибка', success: 'Успешно', warning: 'Внимание', info: 'Информация', close: 'Закрыть' },
        et: { error: 'Viga', success: 'Õnnestus', warning: 'Hoiatus', info: 'Teave', close: 'Sulge' },
        de: { error: 'Fehler', success: 'Erfolg', warning: 'Warnung', info: 'Hinweis', close: 'Schließen' },
        fr: { error: 'Erreur', success: 'Succès', warning: 'Attention', info: 'Info', close: 'Fermer' },
        es: { error: 'Error', success: 'Éxito', warning: 'Aviso', info: 'Información', close: 'Cerrar' },
    };
    const titles = TOAST_I18N[rawLang] || TOAST_I18N.en;

    const safeType = Object.prototype.hasOwnProperty.call(icons, type) ? type : 'info';
    const toastKey = `${safeType}:${String(message ?? '')}:${opts.actionLabel || ''}`;

    // Deduplicate identical active toasts (e.g. rapid double-submit on iOS autofill)
    const existing = Array.from(container.querySelectorAll('.toast:not(.removing)'))
        .find(el => el.dataset.toastKey === toastKey);
    if (existing) {
        if (typeof existing._resetTimer === 'function') existing._resetTimer(rawDuration);
        return;
    }

    const toast = document.createElement('div');
    toast.className = `toast ${safeType}`;
    toast.dataset.toastKey = toastKey;
    toast.setAttribute('role', safeType === 'error' ? 'alert' : 'status');
    toast.setAttribute('aria-live', safeType === 'error' ? 'assertive' : 'polite');
    const safeDuration = Math.max(1000, Number.isFinite(Number(rawDuration)) && Number(rawDuration) > 0 ? Number(rawDuration) : (opts.actionLabel ? 6500 : 4000));
    const actionHtml = (opts.actionLabel && typeof opts.onAction === 'function')
        ? `<button type="button" class="toast-action-btn" style="margin-top:0.4rem;padding:0.25rem 0.65rem;font-size:0.8rem;font-weight:600;border-radius:6px;border:1px solid currentColor;background:transparent;color:inherit;cursor:pointer;">${escapeToastHtml(opts.actionLabel)}</button>`
        : '';
    toast.innerHTML = `
        <div class="toast-icon" aria-hidden="true"><i class="${icons[safeType]}"></i></div>
        <div class="toast-body">
            <div class="toast-title">${titles[safeType]}</div>
            <div class="toast-message">${escapeToastHtml(message)}</div>
            ${actionHtml}
        </div>
        <button type="button" class="toast-close" aria-label="${titles.close}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
        <div class="toast-progress" style="animation-duration: ${safeDuration}ms"></div>
    `;

    toast.querySelector('.toast-close').addEventListener('click', () => removeToast(toast));
    const actionBtn = toast.querySelector('.toast-action-btn');
    if (actionBtn && typeof opts.onAction === 'function') {
        actionBtn.addEventListener('click', () => {
            removeToast(toast);
            opts.onAction();
        });
    }

    const MAX_TOASTS = 4;
    const activeToasts = Array.from(container.querySelectorAll('.toast:not(.removing)'));
    while (activeToasts.length >= MAX_TOASTS) {
        const oldest = activeToasts.shift();
        removeToast(oldest);
    }

    container.appendChild(toast);

    let lastResumeTime = Date.now();
    let remaining = safeDuration;
    let isPaused = false;
    toast._timer = setTimeout(() => removeToast(toast), safeDuration);

    toast._resetTimer = (newDuration = safeDuration) => {
        if (toast.classList.contains('removing')) return;
        const nextDur = Math.max(1000, Number.isFinite(Number(newDuration)) && Number(newDuration) > 0 ? Number(newDuration) : safeDuration);
        clearTimeout(toast._timer);
        remaining = nextDur;
        lastResumeTime = Date.now();
        isPaused = false;
        const bar = toast.querySelector('.toast-progress');
        if (bar) {
            bar.style.animation = 'none';
            void bar.offsetWidth;
            bar.style.animation = '';
            bar.style.animationDuration = `${nextDur}ms`;
            bar.style.animationPlayState = 'running';
        }
        toast._timer = setTimeout(() => removeToast(toast), nextDur);
    };

    toast.addEventListener('pointerenter', (e) => {
        if (e.pointerType !== 'mouse' || isPaused) return;
        isPaused = true;
        clearTimeout(toast._timer);
        toast._timer = null;
        remaining = Math.max(0, remaining - (Date.now() - lastResumeTime));
        const bar = toast.querySelector('.toast-progress');
        if (bar) bar.style.animationPlayState = 'paused';
    });

    toast.addEventListener('pointerleave', (e) => {
        if (e.pointerType !== 'mouse' || !isPaused) return;
        isPaused = false;
        if (toast.classList.contains('removing')) return;
        lastResumeTime = Date.now();
        const bar = toast.querySelector('.toast-progress');
        if (bar) bar.style.animationPlayState = 'running';
        toast._timer = setTimeout(() => removeToast(toast), remaining);
    });
}

function removeToast(toast) {
    if (!toast || toast.classList.contains('removing')) return;
    clearTimeout(toast._timer);
    toast._timer = null;
    toast.classList.add('removing');
    setTimeout(() => toast.remove(), 300);
}