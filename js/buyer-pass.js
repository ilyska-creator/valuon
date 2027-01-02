import { haptic, openQrFullscreen } from './ui-effects.js?v=202701020458';
import { attachModalA11y } from './modal-a11y.js?v=202701020458';

const t = (key, fallback = '') => {
    const val = window.t?.('vp_' + key);
    return (val && val !== 'vp_' + key) ? val : fallback;
};

const money = data => new Intl.NumberFormat(document.documentElement.lang || 'en', {
    style: 'currency', currency: data.currency
}).format(data.amount);

const EXPAND_BADGE_SVG = '<span class="qr-expand-badge" aria-hidden="true"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg></span>';

const SUCCESS_CHECK_SVG = '<svg class="vp-success-svg" viewBox="0 0 52 52" width="52" height="52" fill="none" aria-hidden="true"><circle class="vp-success-circle" cx="26" cy="26" r="23" stroke="currentColor" stroke-width="2.6"/><path class="vp-success-check" d="M15.5 27.2L22.6 34.2L36.8 19.2" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

async function call(client, action, params = {}) {
    const { data, error } = await client.functions.invoke('issue-receipt', {
        body: { ...params, pass_action: action }
    });
    if (error || !data) {
        let body = (data && typeof data === 'object') ? data : null;
        if (!body && error?.context && typeof error.context.json === 'function') {
            try {
                body = await (typeof error.context.clone === 'function' ? error.context.clone().json() : error.context.json());
            } catch (_) { /* non-JSON body */ }
        }
        if (body?.error === 'currency_mismatch') {
            const err = new Error('currency_mismatch');
            err.code = 'currency_mismatch';
            err.expectedCurrency = typeof body.expected_currency === 'string' ? body.expected_currency.trim().toUpperCase() : null;
            err.receivedCurrency = typeof body.received_currency === 'string' ? body.received_currency.trim().toUpperCase() : null;
            err.receiptExists = typeof body.receipt_exists === 'boolean' ? body.receipt_exists : null;
            throw err;
        }
        throw new Error(t(error?.context?.status === 429 ? 'limit' : 'error'));
    }
    return data;
}

async function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        return;
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (!ok) throw new Error('copy_failed');
}

function createWakeLock(signal) {
    let sentinel = null;
    async function acquire() {
        if (signal.aborted || document.hidden || sentinel || !navigator.wakeLock?.request) return;
        try {
            sentinel = await navigator.wakeLock.request('screen');
            sentinel.addEventListener('release', () => { sentinel = null; });
        } catch { /* unsupported or low battery */ }
    }
    function release() {
        const current = sentinel;
        sentinel = null;
        current?.release().catch(() => {});
    }
    signal.addEventListener('abort', release);
    return { acquire, release };
}

function sheet(canClose) {
    const dialog = document.createElement('dialog');
    dialog.className = 'vp-sheet';
    dialog.setAttribute('aria-label', 'Valuon Pass');
    dialog.innerHTML = `
        <header class="vp-sheet-head">
            <div class="vp-sheet-brand">
                <span class="vp-sheet-icon"><i class="fa-solid fa-wallet" aria-hidden="true"></i></span>
                <b>Valuon Pass</b>
            </div>
            <div class="vp-sheet-head-right">
                <span class="vp-sheet-clock"></span>
                <button type="button" class="vp-sheet-close"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
            </div>
        </header>
        <section class="vp-sheet-body" aria-live="polite"></section>`;
    const closeBtn = dialog.querySelector('.vp-sheet-close');
    closeBtn.setAttribute('aria-label', t('close', 'Close'));
    closeBtn.onclick = () => { if (!canClose || canClose()) dialog.close(); };
    dialog.addEventListener('cancel', event => {
        if (canClose && !canClose()) event.preventDefault();
    });
    const body = dialog.querySelector('.vp-sheet-body');
    const clock = dialog.querySelector('.vp-sheet-clock');
    document.body.append(dialog);
    dialog.addEventListener('keydown', event => event.stopPropagation());
    dialog.showModal();
    const controller = new AbortController();
    const { signal } = controller;
    window.addEventListener('pagehide', () => dialog.close(), { signal });
    dialog.addEventListener('close', () => {
        controller.abort();
        dialog.remove();
    });
    return { ...controls(dialog, body, signal), clock, closeBtn };
}

function wallet(beforeClose) {
    const overlay = document.createElement('div');
    overlay.id = 'buyer-pass-modal';
    overlay.className = 'modal-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Valuon Pass');
    overlay.innerHTML = `
        <div class="modal-content modal-sm buyer-qr-modal-content buyer-wallet-pass">
            <div class="buyer-pass-top is-verified">
                <div class="buyer-pass-head-row">
                    <span class="buyer-pass-shop">Valuon Pass</span>
                    <div class="buyer-pass-head-right">
                        <span class="vp-clock"></span>
                        <button type="button" class="btn-close buyer-pass-close"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                    </div>
                </div>
                <div class="buyer-pass-amount-slot">
                    <div class="buyer-pass-amount"></div>
                </div>
                <div class="buyer-pass-meta-row"><p class="buyer-pass-meta"></p></div>
            </div>
            <div class="buyer-pass-perf" aria-hidden="true">
                <span class="buyer-pass-notch is-left"></span><span class="buyer-pass-notch is-right"></span>
            </div>
            <div class="buyer-qr-body" aria-live="polite"></div>
        </div>`;
    const controller = new AbortController();
    const top = overlay.querySelector('.buyer-pass-top');
    const shopEl = overlay.querySelector('.buyer-pass-shop');
    const body = overlay.querySelector('.buyer-qr-body');
    const amountSlot = overlay.querySelector('.buyer-pass-amount-slot');
    const meta = overlay.querySelector('.buyer-pass-meta');
    const clock = overlay.querySelector('.vp-clock');
    let dismissQr;
    function hideQr() {
        dismissQr?.();
        dismissQr = null;
    }
    function expandQr(src, code) {
        hideQr();
        dismissQr = openQrFullscreen(src, 'Valuon Pass · ' + code);
    }
    function setTone(tone = 'verified') {
        top.classList.remove('is-verified', 'is-bound', 'is-partial', 'is-refunded', 'is-neutral');
        if (tone) top.classList.add('is-' + tone);
    }
    function setHeader({ title = 'Valuon Pass', value = '', label = '', tone = 'verified', copyValue = '' } = {}) {
        setTone(tone);
        shopEl.textContent = title;
        amountSlot.replaceChildren();
        amountSlot.hidden = !value;
        if (value) {
            if (copyValue) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'buyer-pass-amount vp-code-copy';
                btn.setAttribute('aria-label', t('copy_code', 'Copy code'));
                btn.innerHTML = `<span>${value}</span><i class="fa-regular fa-copy vp-copy-icon" aria-hidden="true"></i>`;
                let copiedTimer;
                btn.onclick = async () => {
                    try {
                        await copyText(copyValue);
                        haptic('light');
                        btn.classList.add('is-copied');
                        const icon = btn.querySelector('.vp-copy-icon');
                        if (icon) icon.className = 'fa-solid fa-check vp-copy-icon';
                        const origLabel = meta.textContent;
                        meta.textContent = t('copied', 'Copied');
                        clearTimeout(copiedTimer);
                        copiedTimer = setTimeout(() => {
                            btn.classList.remove('is-copied');
                            if (icon) icon.className = 'fa-regular fa-copy vp-copy-icon';
                            if (meta.textContent === t('copied', 'Copied')) meta.textContent = origLabel;
                        }, 1600);
                    } catch { /* ignore */ }
                };
                amountSlot.append(btn);
            } else {
                const el = document.createElement('div');
                el.className = 'buyer-pass-amount';
                el.textContent = value;
                amountSlot.append(el);
            }
        }
        meta.textContent = label;
        meta.parentElement.hidden = !label;
    }
    function reset(opts = {}) {
        hideQr();
        overlay.removeAttribute('aria-busy');
        body.replaceChildren();
        clock.replaceChildren();
        if (typeof opts === 'string') setHeader({ value: opts });
        else setHeader(opts);
    }
    function forceClose() {
        if (controller.signal.aborted) return;
        hideQr();
        controller.abort();
        overlay.classList.remove('active');
        if (!document.querySelector('.modal-overlay.active, .pass-sheet-drawer.is-open')) {
            document.documentElement.classList.remove('modal-open');
        }
        setTimeout(() => overlay.remove(), 280);
    }
    function requestClose() {
        if (beforeClose && !beforeClose(forceClose)) return;
        forceClose();
    }
    const dismiss = overlay.querySelector('.buyer-pass-close');
    dismiss.setAttribute('aria-label', t('close', 'Close'));
    dismiss.onclick = requestClose;
    overlay.onclick = event => { if (event.target === overlay) requestClose(); };
    window.addEventListener('pagehide', forceClose, { signal: controller.signal });
    document.body.append(overlay);
    attachModalA11y(overlay, { onClose: requestClose });
    document.documentElement.classList.add('modal-open');
    requestAnimationFrame(() => {
        if (!controller.signal.aborted) overlay.classList.add('active');
    });
    const dialog = { close: forceClose, requestClose, get open() { return !controller.signal.aborted; } };
    return { ...controls(dialog, body, controller.signal), reset, setHeader, clock, overlay, amountSlot, expandQr, hideQr };
}

function controls(dialog, body, signal) {
    function node(tag, text, className = '') {
        const element = document.createElement(tag);
        element.textContent = text;
        element.className = className;
        body.append(element);
        return element;
    }
    function button(label, fn, secondary = false) {
        const el = node('button', label, secondary ? 'btn btn-outline' : 'btn btn-primary');
        el.type = 'button';
        el.onclick = fn;
        return el;
    }
    return { dialog, body, node, button, signal };
}

function countdown(parent, data, expired, tone = 'verified') {
    const end = performance.now() + Date.parse(data.expires) - Date.parse(data.now);
    const timer = document.createElement('span');
    timer.className = `buyer-pass-pill is-${tone}`;
    timer.setAttribute('aria-live', 'off');
    timer.innerHTML = '<span class="buyer-pass-dot" aria-hidden="true"></span><b></b>';
    parent.replaceChildren(timer);
    function tick() {
        if (!timer.isConnected) return;
        const seconds = Math.min(300, Math.ceil((end - performance.now()) / 1000));
        if (seconds <= 0) return expired();
        timer.lastChild.textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
        const short = seconds <= 30;
        timer.classList.toggle('is-partial', short);
        timer.classList.toggle(`is-${tone}`, !short);
        setTimeout(tick, 500);
    }
    tick();
}

const PASS_CACHE_KEY = 'valuon-active-pass-v1';

function getPassStorage() {
    try {
        if (typeof localStorage !== 'undefined') return localStorage;
    } catch { /* ignore */ }
    try {
        if (typeof sessionStorage !== 'undefined') return sessionStorage;
    } catch { /* ignore */ }
    return null;
}

function readCachedPass(userId) {
    if (!userId) return null;
    try {
        const storage = getPassStorage();
        const raw = storage?.getItem(PASS_CACHE_KEY) || sessionStorage?.getItem?.(PASS_CACHE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || parsed.userId !== userId || !parsed.id || !parsed.code || !parsed.token || !parsed.expires) {
            clearCachedPass();
            return null;
        }
        if (Date.parse(parsed.expires) <= Date.now() + 4000) {
            clearCachedPass();
            return null;
        }
        return parsed;
    } catch {
        return null;
    }
}

function writeCachedPass(userId, data, qrSrc = '') {
    if (!userId || !data?.id || !data?.code || !data?.token || !data?.expires) return;
    try {
        const payload = JSON.stringify({
            userId,
            id: data.id,
            code: data.code,
            token: data.token,
            expires: data.expires,
            qrSrc: qrSrc || '',
        });
        getPassStorage()?.setItem(PASS_CACHE_KEY, payload);
    } catch { /* ignore */ }
}

function clearCachedPass() {
    try { localStorage.removeItem(PASS_CACHE_KEY); } catch { /* ignore */ }
    try { sessionStorage.removeItem(PASS_CACHE_KEY); } catch { /* ignore */ }
}

export async function showBuyerPass(client) {
    let pass, state, timeout, busy = false, activePolls = 0, boundCloseConfirm = false;
    let owner;

    const ui = wallet((forceClose) => {
        if (state === 'bound' && !boundCloseConfirm) {
            boundCloseConfirm = true;
            renderBoundCloseConfirm(forceClose);
            return false;
        }
        return true;
    });
    const { dialog, body, node, button, signal, reset, clock, overlay, amountSlot, expandQr, hideQr } = ui;
    const wakeLock = createWakeLock(signal);

    function renderBoundCloseConfirm(forceClose) {
        const existing = body.querySelector('.vp-confirm-bar');
        if (existing) return;
        const bar = document.createElement('div');
        bar.className = 'vp-confirm-bar';
        bar.innerHTML = `<p>${t('bound_close_prompt', 'The store is issuing your receipt. Leave it running in the background or cancel the link?')}</p>`;
        const actions = document.createElement('div');
        actions.className = 'vp-confirm-actions';
        const keep = document.createElement('button');
        keep.type = 'button';
        keep.className = 'btn btn-primary btn-sm';
        keep.textContent = t('keep_bg', 'Keep in background');
        keep.onclick = () => forceClose();
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'btn btn-outline btn-sm';
        cancel.textContent = t('cancel', 'Cancel link');
        cancel.onclick = () => {
            boundCloseConfirm = false;
            bar.remove();
            update('revoke');
        };
        actions.append(keep, cancel);
        bar.append(actions);
        body.append(bar);
        keep.focus();
    }

    const { data: listener } = client.auth.onAuthStateChange((event, session) => {
        if (event === 'SIGNED_OUT' || (owner && owner !== session?.user?.id)) {
            clearCachedPass();
            dialog.close();
        }
        owner = session?.user?.id;
    });
    signal.addEventListener('abort', () => {
        listener.subscription.unsubscribe();
        clearTimeout(timeout);
        pass = null;
    });

    function nextPollDelay() {
        if (state === 'bound') return 1800;
        activePolls += 1;
        if (activePolls <= 3) return 2500;
        if (activePolls <= 8) return 4000;
        return 6000;
    }

    function renderActivePass(data, { animate = true } = {}) {
        activePolls = 0;
        wakeLock.acquire();
        const code = data.code.slice(0, 3) + ' ' + data.code.slice(3);
        reset({ value: code, label: t('code'), tone: 'verified', copyValue: data.code });
        const amountEl = amountSlot.firstElementChild;
        if (animate && amountEl && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            amountEl.animate([{ opacity: 0, transform: 'translateY(5px)' }, { opacity: 1, transform: 'none' }],
                { duration: 240, easing: 'ease-out' });
        }
        const hasInstantQr = Boolean(data.qrSrc);
        const box = node('button', '', hasInstantQr ? 'buyer-qr-box' : 'buyer-qr-box is-loading');
        box.type = 'button';
        box.title = t('expand_qr', 'Tap to expand QR');
        box.setAttribute('aria-label', t('expand_qr', 'Tap to expand QR'));
        box.setAttribute('aria-haspopup', 'dialog');
        box.disabled = !hasInstantQr;
        const image = new Image();
        image.className = hasInstantQr ? 'buyer-qr-img is-ready' : 'buyer-qr-img';
        image.alt = 'Valuon Pass QR';
        if (hasInstantQr) {
            image.src = data.qrSrc;
            box.onclick = () => expandQr(data.qrSrc, code);
        }
        box.append(image);
        box.insertAdjacentHTML('beforeend', EXPAND_BADGE_SVG);
        node('p', t('hint'), 'buyer-qr-hint');
        const tools = node('div', '', 'buyer-qr-tools');
        const refresh = document.createElement('button');
        refresh.type = 'button';
        refresh.className = 'btn btn-primary';
        refresh.innerHTML = `<i class="fa-solid fa-rotate-right" aria-hidden="true"></i><span>${t('refresh')}</span>`;
        refresh.onclick = () => update('create', true);
        tools.append(refresh);
        countdown(clock, data, () => {
            reset({ tone: 'neutral' });
            node('p', '…', 'buyer-qr-hint');
            update();
        }, 'verified');
        if (!hasInstantQr) {
            import('./receipt-generator.js?v=202701020458').then(async qr => {
                await qr.ensureQrLibLoaded();
                if (!image.isConnected) return;
                const src = qr.generateQRDataURL('valuon:u:' + data.token, 280);
                image.src = src;
                await image.decode();
                if (!image.isConnected) return;
                box.classList.remove('is-loading');
                image.classList.add('is-ready');
                box.disabled = false;
                box.onclick = () => expandQr(src, code);
                writeCachedPass(owner, data, src);
            }).catch(() => {
                if (!box.isConnected) return;
                box.classList.remove('is-loading');
                box.classList.add('vp-qr-fallback');
                box.disabled = false;
                box.innerHTML = `<i class="fa-solid fa-qrcode" aria-hidden="true"></i><span>${t('qr_fallback', 'Use the 6-digit code above')}</span>`;
                box.onclick = () => update('create', true);
            });
        }
    }

    async function update(action = 'status', replace = false) {
        if (busy || !dialog.open || state === 'consumed') return;
        if (action === 'status' && (!pass || document.hidden)) return;
        if (action === 'create' || (action === 'status' && !state)) {
            if (action === 'create' && replace) clearCachedPass();
            activePolls = 0;
            boundCloseConfirm = false;
            reset({ value: '••• •••', label: t('code', 'Cashier code'), tone: 'verified' });
            overlay.setAttribute('aria-busy', 'true');
            const placeholder = node('div', '', 'buyer-qr-box is-loading vp-placeholder');
            placeholder.setAttribute('aria-hidden', 'true');
            node('p', t('hint'), 'buyer-qr-hint');
            const tools = node('div', '', 'buyer-qr-tools');
            const loading = document.createElement('button');
            loading.type = 'button';
            loading.className = 'btn btn-primary';
            loading.disabled = true;
            loading.innerHTML = `<i class="fa-solid fa-rotate-right" aria-hidden="true"></i><span>${t('refresh')}</span>`;
            tools.append(loading);
        }
        clearTimeout(timeout);
        busy = true;
        try {
            const data = await call(client, action, action === 'create' ? { replace } : { id: pass.id });
            if (action === 'create' && !data.existing && data.code && data.token) {
                writeCachedPass(owner, data);
            }
            if (!dialog.open) return;
            if (action === 'status' && data.state === 'active' && !data.code && pass?.code && pass?.token) {
                data.code = pass.code;
                data.token = pass.token;
            }
            if (data.state === 'active' && (data.existing || (!data.code && state !== 'active'))) {
                const cached = readCachedPass(owner);
                if (cached && cached.id === data.id) {
                    pass = { id: cached.id, code: cached.code, token: cached.token };
                    state = '';
                    timeout = setTimeout(() => update('status'), 0);
                    return;
                }
                wakeLock.release();
                reset({ tone: 'neutral' });
                node('p', t('existing'), 'buyer-qr-hint');
                button(t('refresh'), () => update('create', true));
                return;
            }
            if (action === 'create') pass = { id: data.id, code: data.code || '', token: data.token || '' };
            if (data.existing) {
                state = '';
                timeout = setTimeout(() => update(), 0);
                return;
            }
            if (data.state !== state || action === 'create') {
                const prevState = state;
                boundCloseConfirm = false;
                state = data.state;
                if (state === 'active') {
                    renderActivePass(data, { animate: action === 'create' });
                } else if (state === 'bound') {
                    wakeLock.acquire();
                    haptic('light');
                    reset({ title: data.shop || 'Valuon Pass', value: money(data), label: 'Valuon Pass', tone: 'bound' });
                    const card = node('div', '', 'vp-bound-card');
                    card.innerHTML = `<span class="vp-bound-spinner" aria-hidden="true"></span><div class="vp-bound-text"><strong>${t('waiting')}</strong><small>${t('waiting_sub', 'Your receipt will appear here automatically')}</small></div>`;
                    countdown(clock, data, () => update(), 'bound');
                    button(t('cancel'), () => update('revoke'), true);
                } else if (state === 'consumed') {
                    clearCachedPass();
                    wakeLock.release();
                    haptic([12, 40, 18]);
                    reset({ title: data.shop || 'Valuon Pass', value: money(data), label: t('summary_linked', 'Linked to your account'), tone: 'verified' });
                    const statusPill = document.createElement('span');
                    statusPill.className = 'buyer-pass-pill is-verified';
                    statusPill.innerHTML = `<i class="fa-solid fa-check" aria-hidden="true"></i><span>${t('received_pill', 'Received')}</span>`;
                    clock.replaceChildren(statusPill);

                    const hero = node('div', '', 'vp-received-hero');
                    hero.innerHTML = SUCCESS_CHECK_SVG;
                    node('h2', t('received'), 'vp-received-title');

                    const summary = node('div', '', 'vp-receipt-summary');
                    const rows = [
                        [t('summary_shop', 'Merchant'), data.shop || 'Valuon'],
                        [t('summary_status', 'Status'), t('summary_linked', 'Linked to your account')],
                    ];
                    for (const [k, v] of rows) {
                        const row = document.createElement('div');
                        row.className = 'vp-summary-row';
                        const labelEl = document.createElement('span');
                        labelEl.textContent = k;
                        const valEl = document.createElement('strong');
                        valEl.textContent = v;
                        row.append(labelEl, valEl);
                        summary.append(row);
                    }

                    const actions = node('div', '', 'vp-received-actions');
                    const open = document.createElement('button');
                    open.type = 'button';
                    open.className = 'btn btn-primary';
                    open.textContent = t('open');
                    open.onclick = async () => {
                        if (open.disabled) return;
                        open.disabled = true;
                        open.setAttribute('aria-busy', 'true');
                        body.querySelector('[role="alert"]')?.remove();
                        try {
                            const receipts = await (window.__valuonLoadReceipts?.() ?? import('./receipts.js?v=202701020458'));
                            if (!await receipts.openPassReceipt(data.receipt, signal)) throw new Error('Receipt unavailable');
                            dialog.close();
                        } catch {
                            if (signal.aborted) return;
                            node('p', window.t('receipt_open_error'), 'buyer-qr-hint').setAttribute('role', 'alert');
                            open.disabled = false;
                            open.removeAttribute('aria-busy');
                            open.focus();
                        }
                    };
                    const done = document.createElement('button');
                    done.type = 'button';
                    done.className = 'btn btn-outline';
                    done.textContent = t('done', 'Done');
                    done.onclick = () => dialog.close();
                    actions.append(open, done);

                    window.dispatchEvent(new CustomEvent('valuon:receipts-updated', { detail: { type: 'receipt_issued' } }));
                    return;
                } else if (state === 'expired' && !document.hidden) {
                    clearCachedPass();
                    wakeLock.release();
                    timeout = setTimeout(() => update('create'), 0);
                    return;
                } else {
                    clearCachedPass();
                    wakeLock.release();
                    if (action === 'status' && prevState !== 'bound' && !document.hidden) {
                        pass = null;
                        state = '';
                        timeout = setTimeout(() => update('create'), 0);
                        return;
                    }
                    reset({ tone: 'neutral' });
                    node('p', t('cancelled'), 'buyer-qr-hint');
                    button(t('refresh'), () => update('create'));
                    return;
                }
            }
            timeout = setTimeout(() => update(), nextPollDelay());
        } catch {
            if (!dialog.open) return;
            if (action === 'status' && (!state || activePolls === 0)) {
                clearCachedPass();
                pass = null;
                state = '';
                busy = false;
                timeout = setTimeout(() => update('create'), 0);
                return;
            }
            state = '';
            wakeLock.release();
            reset({ tone: 'neutral' });
            node('p', t('error'), 'buyer-qr-hint');
            button(t('retry'), () => update(pass ? 'status' : 'create'));
            if (pass) timeout = setTimeout(() => update(), 5000);
        } finally {
            busy = false;
        }
    }
    window.addEventListener('valuon:receipts-updated', () => update(), { signal });
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            wakeLock.release();
            if (state === 'active') {
                hideQr();
                overlay.style.visibility = 'hidden';
            }
        } else {
            activePolls = 0;
            if (state === 'active' || state === 'bound') wakeLock.acquire();
            update().then(() => { overlay.style.visibility = ''; });
        }
    }, { signal });
    try {
        const { data: sessData } = await client.auth.getSession();
        owner = sessData?.session?.user?.id || owner;
    } catch { /* ignore */ }
    const cached = readCachedPass(owner);
    if (cached) {
        pass = { id: cached.id, code: cached.code, token: cached.token };
        state = 'active';
        renderActivePass({ ...cached, now: new Date().toISOString() }, { animate: false });
        await update('status');
    } else {
        await update('create');
    }
}

function loadJsQr() {
    if (window.jsQR) return Promise.resolve();
    const sources = [
        { src: new URL('./vendor/jsqr.min.js', import.meta.url).href },
        {
            src: 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.min.js',
            integrity: 'sha384-hStSInNIZ8ljtOVrmrgf7zdHMapaLBWoSnPTtF0nzsybp4+LuhDz6sHuEVpWIX8o',
        },
    ];
    return sources.reduce((prev, item) => prev.catch(() => new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = item.src;
        if (item.integrity) {
            script.integrity = item.integrity;
            script.crossOrigin = 'anonymous';
        }
        script.onload = () => (window.jsQR ? resolve() : reject(new Error('jsQR missing')));
        script.onerror = () => { script.remove(); reject(new Error('load failed')); };
        document.head.append(script);
    })), Promise.reject());
}

async function openCamera(video, onScan, signal, facingMode = 'environment') {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode } });
    const stop = () => stream.getTracks().forEach(track => track.stop());
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    video.srcObject = stream;
    await video.play();
    const native = window.BarcodeDetector && (await BarcodeDetector.getSupportedFormats()).includes('qr_code');
    const detector = native ? new BarcodeDetector({ formats: ['qr_code'] }) : null;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!native) await loadJsQr();
    while (!signal.aborted) {
        let value;
        if (detector) value = (await detector.detect(video))[0]?.rawValue;
        else if (video.videoWidth && video.videoHeight) {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            context.drawImage(video, 0, 0);
            value = window.jsQR(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)?.data;
        }
        if (value && !signal.aborted) return onScan(value);
        await new Promise(resolve => setTimeout(resolve, 160));
    }
}

export function reviewPass(client, payload, items, fmtMoney, payment, onIssue) {
    let issuing = false;
    const { dialog, body, node, button, signal, clock, closeBtn } = sheet(() => !issuing);
    const draft = crypto.randomUUID();
    let binding, camera, approved, busy = false;
    let actor;
    let facing = 'environment';

    const { data: listener } = client.auth.onAuthStateChange((event, session) => {
        if (event === 'SIGNED_OUT' || (actor && actor !== session?.user?.id)) dialog.close();
        actor = session?.user?.id;
    });
    signal.addEventListener('abort', () => listener.subscription.unsubscribe());
    const result = new Promise(resolve => signal.addEventListener('abort', () => {
        camera?.abort();
        resolve(approved);
    }));
    const release = id => call(client, 'release', { shop_id: payload.shop_id, draft, binding: id }).catch(() => {});
    signal.addEventListener('abort', () => {
        if (!approved && binding) release(binding);
    });

    // Background USB/Bluetooth QR scanner capture (rapid keystrokes ending in Enter)
    let scanBuffer = '';
    let scanTimer;
    let activeResolveFn = null;
    dialog.addEventListener('keydown', event => {
        if (!activeResolveFn || binding || busy || issuing) return;
        if (event.key === 'Enter' && scanBuffer.startsWith('valuon:u:')) {
            event.preventDefault();
            const captured = scanBuffer;
            scanBuffer = '';
            clearTimeout(scanTimer);
            activeResolveFn(captured);
            return;
        }
        if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
            if (scanBuffer || event.key === 'v') {
                scanBuffer += event.key;
                if (!'valuon:u:'.startsWith(scanBuffer) && !scanBuffer.startsWith('valuon:u:')) {
                    scanBuffer = '';
                }
                clearTimeout(scanTimer);
                scanTimer = setTimeout(() => { scanBuffer = ''; }, 300);
            }
        }
    }, { signal });

    function scan(message = '') {
        clock.replaceChildren();
        body.replaceChildren();
        node('p', t('prompt'), 'vp-scan-prompt');

        const viewfinder = node('div', '', 'vp-viewfinder');
        viewfinder.hidden = true;
        const video = document.createElement('video');
        video.playsInline = true;
        video.muted = true;
        const corners = document.createElement('span');
        corners.className = 'vp-vf-corners';
        corners.setAttribute('aria-hidden', 'true');
        const vfActions = document.createElement('div');
        vfActions.className = 'vp-vf-actions';
        const flipBtn = document.createElement('button');
        flipBtn.type = 'button';
        flipBtn.className = 'vp-vf-btn';
        flipBtn.setAttribute('aria-label', t('flip_camera', 'Switch camera'));
        flipBtn.innerHTML = '<i class="fa-solid fa-arrows-rotate" aria-hidden="true"></i>';
        const stopCamBtn = document.createElement('button');
        stopCamBtn.type = 'button';
        stopCamBtn.className = 'vp-vf-btn';
        stopCamBtn.setAttribute('aria-label', t('close', 'Close'));
        stopCamBtn.innerHTML = '<i class="fa-solid fa-xmark" aria-hidden="true"></i>';
        vfActions.append(flipBtn, stopCamBtn);
        viewfinder.append(video, corners, vfActions);

        const cameraButton = document.createElement('button');
        cameraButton.type = 'button';
        cameraButton.className = 'btn btn-primary vp-cam-btn';
        cameraButton.innerHTML = `<i class="fa-solid fa-camera" aria-hidden="true"></i><span>${t('camera')}</span>`;
        body.append(cameraButton);

        async function startCam() {
            camera?.abort();
            const attempt = new AbortController();
            camera = attempt;
            cameraButton.hidden = true;
            viewfinder.hidden = false;
            feedback.textContent = '';
            try {
                await openCamera(video, resolve, attempt.signal, facing);
            } catch {
                if (attempt.signal.aborted) return;
                attempt.abort();
                viewfinder.hidden = true;
                cameraButton.hidden = false;
                feedback.textContent = t('camera_error');
            }
        }
        cameraButton.onclick = startCam;
        stopCamBtn.onclick = () => {
            camera?.abort();
            viewfinder.hidden = true;
            cameraButton.hidden = false;
        };
        flipBtn.onclick = () => {
            facing = facing === 'environment' ? 'user' : 'environment';
            startCam();
        };

        const divider = node('div', '', 'vp-divider');
        divider.innerHTML = `<span>${t('or_code', 'or 6-digit code')}</span>`;

        const otpWrap = node('div', '', 'vp-otp-group');
        otpWrap.setAttribute('role', 'group');
        otpWrap.setAttribute('aria-label', t('input'));
        const cells = [];
        for (let i = 0; i < 6; i++) {
            if (i === 3) {
                const sep = document.createElement('span');
                sep.className = 'vp-otp-sep';
                sep.textContent = '–';
                sep.setAttribute('aria-hidden', 'true');
                otpWrap.append(sep);
            }
            const cell = document.createElement('input');
            cell.type = 'text';
            cell.inputMode = 'numeric';
            cell.autocomplete = i === 0 ? 'one-time-code' : 'off';
            cell.maxLength = 80;
            cell.className = 'vp-otp-cell';
            cell.setAttribute('aria-label', `${t('code', 'Code')} ${i + 1}`);
            cell.addEventListener('input', () => {
                const raw = cell.value.trim();
                if (/^valuon:u:[a-f0-9]{64}$/i.test(raw)) {
                    clearOtp();
                    resolve(raw);
                    return;
                }
                const digits = raw.replace(/\D/g, '');
                if (!digits) { cell.value = ''; return; }
                if (digits.length > 1) {
                    for (let j = 0; j < 6 && i + j < 6; j++) {
                        cells[i + j].value = digits[j] || '';
                    }
                    const nextIdx = Math.min(5, i + digits.length);
                    cells[nextIdx].focus();
                } else {
                    cell.value = digits;
                    if (i < 5) cells[i + 1].focus();
                }
                const full = cells.map(c => c.value).join('');
                if (/^\d{6}$/.test(full)) resolve(full);
            });
            cell.addEventListener('keydown', event => {
                if (event.key === 'Backspace' && !cell.value && i > 0) {
                    cells[i - 1].value = '';
                    cells[i - 1].focus();
                } else if (event.key === 'ArrowLeft' && i > 0) {
                    cells[i - 1].focus();
                } else if (event.key === 'ArrowRight' && i < 5) {
                    cells[i + 1].focus();
                } else if (event.key === 'Enter' && !event.isComposing) {
                    event.preventDefault();
                    const full = cells.map(c => c.value).join('');
                    if (full) resolve(full);
                }
            });
            cell.addEventListener('focus', () => cell.select());
            cells.push(cell);
            otpWrap.append(cell);
        }

        function clearOtp() {
            cells.forEach(c => { c.value = ''; });
        }
        function setOtpDisabled(disabled) {
            cells.forEach(c => { c.disabled = disabled; });
        }

        const feedback = node('p', message, 'vp-feedback');
        feedback.setAttribute('role', 'alert');
        const usbHint = node('small', '', 'vp-usb-hint');
        usbHint.innerHTML = `<i class="fa-solid fa-barcode" aria-hidden="true"></i><span>${t('usb_hint', 'USB QR scanner works automatically')}</span>`;
        cells[0].focus();

        activeResolveFn = resolve;

        async function resolve(raw) {
            if (!dialog.open || busy || binding) return;
            camera?.abort();
            viewfinder.hidden = true;
            cameraButton.hidden = false;
            const value = raw.trim().replace(/\s+/g, '');
            const token = /^valuon:u:([a-f0-9]{64})$/i.exec(value)?.[1]?.toLowerCase();
            if (!token && !/^\d{6}$/.test(value)) {
                feedback.textContent = t('error');
                otpWrap.classList.remove('is-shake');
                void otpWrap.offsetWidth;
                otpWrap.classList.add('is-shake');
                clearOtp();
                cells[0].focus();
                return;
            }
            busy = true;
            setOtpDisabled(true);
            cameraButton.disabled = true;
            feedback.textContent = '';
            otpWrap.classList.add('is-resolving');
            try {
                const data = await call(client, 'resolve', { ...payload, draft, ...(token ? { token } : { code: value }) });
                if (!dialog.open) return release(data.binding);
                binding = data.binding;
                activeResolveFn = null;
                haptic('light');
                renderReview(data);
            } catch (error) {
                if (error?.code === 'currency_mismatch') {
                    approved = {
                        handled: true,
                        currencyMismatch: {
                            expectedCurrency: error.expectedCurrency || null,
                            receivedCurrency: error.receivedCurrency || null,
                        },
                    };
                    dialog.close();
                    return;
                }
                feedback.textContent = error.message;
                otpWrap.classList.remove('is-shake');
                void otpWrap.offsetWidth;
                otpWrap.classList.add('is-shake');
                clearOtp();
                setOtpDisabled(false);
                cameraButton.disabled = false;
                cells[0].focus();
            } finally {
                otpWrap.classList.remove('is-resolving');
                busy = false;
            }
        }
    }

    function renderReview(data) {
        body.replaceChildren();
        const lang = document.documentElement.lang || undefined;
        const formattedDate = new Date(payload.purchase_date).toLocaleString(lang, {
            dateStyle: 'medium', timeStyle: 'short'
        });

        const buyerCard = node('div', '', 'vp-buyer-card');
        buyerCard.innerHTML = `
            <span class="vp-buyer-badge" aria-hidden="true"><i class="fa-solid fa-check"></i></span>
            <div class="vp-buyer-info">
                <strong></strong>
                <small></small>
            </div>`;
        buyerCard.querySelector('strong').textContent = data.name;
        buyerCard.querySelector('small').textContent = `${formattedDate} · ${payment}`;

        const list = node('div', '', 'vp-lines');
        for (const item of items) {
            const row = document.createElement('div');
            row.className = 'vp-line-row';
            const label = document.createElement('span');
            const amount = document.createElement('b');
            label.textContent = item.itemName + ' × ' + item.qty + (item.discount ? ' (−' + item.discount + '%)' : '');
            amount.textContent = fmtMoney(item.grossTotal);
            row.append(label, amount);
            list.append(row);
        }

        const totals = node('div', '', 'vp-totals');
        const tax = items.reduce((sum, item) => sum + item.vatAmount, 0);
        if (tax) {
            const vatRow = document.createElement('div');
            vatRow.className = 'vp-total-sub';
            vatRow.innerHTML = '<span></span><b></b>';
            vatRow.firstChild.textContent = window.t('vat_rate_label');
            vatRow.lastChild.textContent = fmtMoney(tax);
            totals.append(vatRow);
        }
        const grandRow = document.createElement('div');
        grandRow.className = 'vp-total-grand';
        grandRow.innerHTML = '<span></span><strong></strong>';
        grandRow.firstChild.textContent = t('total', 'Total');
        grandRow.lastChild.textContent = money(data);
        totals.append(grandRow);

        const reviewFeedback = node('p', '', 'vp-feedback');
        reviewFeedback.setAttribute('role', 'alert');

        const mismatch = Math.round(items.reduce((sum, item) => sum + item.grossTotal, 0) * 100) !== Math.round(data.amount * 100);
        const actions = node('div', '', 'vp-review-actions');
        let editBtn;
        if (mismatch) {
            reviewFeedback.textContent = t('changed');
        } else {
            const issueBtn = document.createElement('button');
            issueBtn.type = 'button';
            issueBtn.className = 'btn btn-primary vp-issue-btn';
            issueBtn.textContent = `${window.t('issue_receipt_submit')} — ${money(data)}`;
            issueBtn.onkeydown = event => {
                if (event.key === 'Enter' && event.repeat) event.preventDefault();
            };
            issueBtn.onclick = async () => {
                if (issuing) return;
                const passBinding = { draft, pass_binding_id: binding };
                if (typeof onIssue !== 'function') {
                    approved = passBinding;
                    dialog.close();
                    return;
                }
                issuing = true;
                issueBtn.disabled = true;
                issueBtn.setAttribute('aria-busy', 'true');
                if (editBtn) editBtn.disabled = true;
                closeBtn.disabled = true;
                reviewFeedback.textContent = '';
                try {
                    const outcome = await onIssue(passBinding);
                    if (outcome?.ok) {
                        approved = { ...passBinding, issued: true };
                        issuing = false;
                        dialog.close();
                        return;
                    }
                    if (outcome?.retryScan) {
                        issuing = false;
                        closeBtn.disabled = false;
                        binding = null;
                        scan(outcome.errorMessage || t('expired'));
                        return;
                    }
                    issuing = false;
                    closeBtn.disabled = false;
                    approved = {
                        ...passBinding,
                        handled: true,
                        ...(outcome?.currencyMismatch ? { currencyMismatch: outcome.currencyMismatch } : {}),
                    };
                    dialog.close();
                } catch {
                    issuing = false;
                    issueBtn.disabled = false;
                    issueBtn.removeAttribute('aria-busy');
                    if (editBtn) editBtn.disabled = false;
                    closeBtn.disabled = false;
                    reviewFeedback.textContent = t('error');
                }
            };
            actions.append(issueBtn);
        }
        editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'btn btn-outline';
        editBtn.textContent = t('edit');
        editBtn.onclick = () => { if (!issuing) dialog.close(); };
        actions.append(editBtn);

        countdown(clock, data, () => {
            if (issuing) return;
            binding = null;
            scan(t('expired'));
        }, 'verified');
    }

    document.addEventListener('visibilitychange', () => {
        if (document.hidden && camera) {
            camera.abort();
            if (!binding && !busy) scan();
        }
    }, { signal });
    scan();
    return result;
}
