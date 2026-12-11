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

    const icons = {
        error: 'fa-solid fa-circle-exclamation',
        success: 'fa-solid fa-circle-check',
        warning: 'fa-solid fa-triangle-exclamation',
        info: 'fa-solid fa-circle-info'
    };

    const isRu = ((window.getValuonLang ? window.getValuonLang() : 'en')) === 'ru';
    const titles = {
        error: isRu ? 'Ошибка' : 'Error',
        success: isRu ? 'Успешно' : 'Success',
        warning: isRu ? 'Внимание' : 'Warning',
        info: isRu ? 'Информация' : 'Info'
    };

    const safeType = Object.prototype.hasOwnProperty.call(icons, type) ? type : 'info';
    const toastKey = `${safeType}:${String(message ?? '')}`;

    // Deduplicate identical active toasts (e.g. rapid double-submit on iOS autofill)
    const existing = Array.from(container.querySelectorAll('.toast:not(.removing)'))
        .find(el => el.dataset.toastKey === toastKey);
    if (existing) {
        if (typeof existing._resetTimer === 'function') existing._resetTimer(duration);
        return;
    }

    const toast = document.createElement('div');
    toast.className = `toast ${safeType}`;
    toast.dataset.toastKey = toastKey;
    toast.setAttribute('role', safeType === 'error' ? 'alert' : 'status');
    toast.setAttribute('aria-live', safeType === 'error' ? 'assertive' : 'polite');
    const safeDuration = Math.max(1000, Number.isFinite(Number(duration)) && Number(duration) > 0 ? Number(duration) : 4000);
    toast.innerHTML = `
        <div class="toast-icon" aria-hidden="true"><i class="${icons[safeType]}"></i></div>
        <div class="toast-body">
            <div class="toast-title">${titles[safeType]}</div>
            <div class="toast-message">${escapeToastHtml(message)}</div>
        </div>
        <button type="button" class="toast-close" aria-label="${isRu ? 'Закрыть' : 'Close'}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
        <div class="toast-progress" style="animation-duration: ${safeDuration}ms"></div>
    `;

    toast.querySelector('.toast-close').addEventListener('click', () => removeToast(toast));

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