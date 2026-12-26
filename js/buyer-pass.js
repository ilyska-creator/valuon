import { attachModalA11y } from './modal-a11y.js?v=202612270130';

const t = key => window.t('vp_' + key);
const money = data => new Intl.NumberFormat(document.documentElement.lang || 'en', {
    style: 'currency', currency: data.currency
}).format(data.amount);

async function call(client, action, params = {}) {
    const { data, error } = await client.functions.invoke('issue-receipt', {
        body: { ...params, pass_action: action }
    });
    if (error || !data) throw new Error(t(error?.context?.status === 429 ? 'limit' : 'error'));
    return data;
}

function sheet() {
    const dialog = document.createElement('dialog');
    dialog.className = 'vp-sheet';
    dialog.setAttribute('aria-label', 'Valuon Pass');
    dialog.innerHTML = '<header><b><i class="fa-solid fa-qrcode"></i> Valuon Pass</b><button type="button">×</button></header><section aria-live="polite"></section>';
    const close = dialog.querySelector('button');
    close.setAttribute('aria-label', t('close'));
    close.onclick = () => dialog.close();
    const body = dialog.querySelector('section');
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
    return controls(dialog, body, signal);
}

function wallet() {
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
                <div class="buyer-pass-amount"></div>
                <div class="buyer-pass-meta-row"><p class="buyer-pass-meta"></p></div>
            </div>
            <div class="buyer-pass-perf" aria-hidden="true">
                <span class="buyer-pass-notch is-left"></span><span class="buyer-pass-notch is-right"></span>
            </div>
            <div class="buyer-qr-body" aria-live="polite"></div>
        </div>`;
    const controller = new AbortController();
    const body = overlay.querySelector('.buyer-qr-body');
    const amount = overlay.querySelector('.buyer-pass-amount');
    const meta = overlay.querySelector('.buyer-pass-meta');
    const clock = overlay.querySelector('.vp-clock');
    function reset(value = '', label = '') {
        overlay.removeAttribute('aria-busy');
        body.replaceChildren();
        clock.replaceChildren();
        amount.textContent = value;
        meta.textContent = label;
        meta.parentElement.hidden = !label;
    }
    function close() {
        if (controller.signal.aborted) return;
        controller.abort();
        overlay.classList.remove('active');
        if (!document.querySelector('.modal-overlay.active, .pass-sheet-drawer.is-open')) document.documentElement.classList.remove('modal-open');
        setTimeout(() => overlay.remove(), 280);
    }
    const dismiss = overlay.querySelector('.buyer-pass-close');
    dismiss.setAttribute('aria-label', t('close'));
    dismiss.onclick = close;
    overlay.onclick = event => { if (event.target === overlay) close(); };
    window.addEventListener('pagehide', close, { signal: controller.signal });
    document.body.append(overlay);
    attachModalA11y(overlay, { onClose: close });
    document.documentElement.classList.add('modal-open');
    overlay.getBoundingClientRect();
    overlay.classList.add('active');
    const dialog = { close, get open() { return !controller.signal.aborted; } };
    return { ...controls(dialog, body, controller.signal), reset, clock, overlay };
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

function countdown(parent, data, expired) {
    const end = performance.now() + Date.parse(data.expires) - Date.parse(data.now);
    const timer = document.createElement('div');
    timer.className = parent.matches('.vp-clock') ? 'buyer-pass-pill is-verified' : 'vp-time';
    timer.setAttribute('aria-live', 'off');
    timer.innerHTML = '<progress max="300"></progress><b></b>';
    if (parent.matches('.vp-clock')) timer.firstChild.replaceWith(Object.assign(document.createElement('span'), { className: 'buyer-pass-dot' }));
    parent.append(timer);
    function tick() {
        if (!timer.isConnected) return;
        const seconds = Math.min(300, Math.ceil((end - performance.now()) / 1000));
        if (seconds <= 0) return expired();
        timer.firstChild.value = seconds;
        timer.lastChild.textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
        timer.classList.toggle('vp-short', seconds <= 30);
        setTimeout(tick, 500);
    }
    tick();
}

export async function showBuyerPass(client) {
    const { dialog, body, node, button, signal, reset, clock, overlay } = wallet();
    let pass, state, timeout, busy = false;
    let owner;

    const { data: listener } = client.auth.onAuthStateChange((event, session) => {
        if (event === 'SIGNED_OUT' || (owner && owner !== session?.user?.id)) dialog.close();
        owner = session?.user?.id;
    });
    signal.addEventListener('abort', () => {
        listener.subscription.unsubscribe();
        clearTimeout(timeout);
        if (pass && state === 'active') call(client, 'revoke', { id: pass.id }).catch(() => {});
        pass = null;
    });
    async function update(action = 'status', replace = false) {
        if (busy || !dialog.open || state === 'consumed') return;
        if (action === 'status' && (!pass || document.hidden)) return;
        if (action === 'create') {
            reset('••• •••', t('code'));
            overlay.setAttribute('aria-busy', 'true');
            const placeholder = node('div', '', 'buyer-qr-box is-loading vp-placeholder');
            placeholder.setAttribute('aria-hidden', 'true');
            node('p', t('hint'), 'buyer-qr-hint');
            const tools = node('div', '', 'buyer-qr-tools');
            const loading = node('button', t('refresh'), 'btn btn-primary');
            loading.disabled = true;
            loading.prepend(Object.assign(document.createElement('i'), { className: 'fa-solid fa-rotate-right' }));
            tools.append(loading);
        }
        clearTimeout(timeout);
        busy = true;
        try {
            const data = await call(client, action, action === 'create' ? { replace } : { id: pass.id });
            if (!dialog.open) {
                if (action === 'create' && !data.existing) call(client, 'revoke', {id:data.id}).catch(() => {});
                return;
            }
            if (data.state === 'active' && (data.existing || (!data.code && state !== 'active'))) {
                reset();
                node('p', t('existing'));
                button(t('refresh'), () => update('create', true));
                return;
            }
            if (action === 'create') pass = { id: data.id };
            if (data.existing) {
                state = '';
                timeout = setTimeout(() => update(), 0);
                return;
            }
            if (data.state !== state || action === 'create') {
                reset();
                state = data.state;
                if (state === 'active') {
                    reset(data.code.slice(0, 3) + ' ' + data.code.slice(3), t('code'));
                    const amount = overlay.querySelector('.buyer-pass-amount');
                    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
                        amount.animate([{ opacity: 0, transform: 'translateY(5px)' }, { opacity: 1, transform: 'none' }],
                            { duration: 240, easing: 'ease-out' });
                    }
                    const box = node('button', '', 'buyer-qr-box is-loading');
                    box.type = 'button';
                    box.setAttribute('aria-pressed', 'false');
                    box.onclick = () => box.setAttribute('aria-pressed', String(box.classList.toggle('vp-zoom')));
                    const image = new Image();
                    image.className = 'buyer-qr-img';
                    image.alt = 'Valuon Pass QR';
                    box.append(image);
                    const badge = document.querySelector('#buyer-qr-box .qr-expand-badge');
                    if (badge) box.append(badge.cloneNode(true));
                    node('p', t('hint'), 'buyer-qr-hint');
                    const tools = node('div', '', 'buyer-qr-tools');
                    const refresh = button(t('refresh'), () => update('create', true));
                    refresh.prepend(Object.assign(document.createElement('i'), { className: 'fa-solid fa-rotate-right' }));
                    tools.append(refresh);
                    countdown(clock, data, () => {
                        reset();
                        node('p', '…');
                        update();
                    });
                    import('./receipt-generator.js?v=202612270130').then(async qr => {
                        await qr.ensureQrLibLoaded();
                        if (!image.isConnected) return;
                        image.src = qr.generateQRDataURL('valuon:u:' + data.token, 480);
                        await image.decode();
                        if (!image.isConnected) return;
                        box.classList.remove('is-loading');
                        image.classList.add('is-ready');
                    }).catch(() => box.remove());
                } else if (state === 'bound') {
                    reset(money(data), data.shop);
                    node('p', t('waiting'));
                    countdown(clock, data, () => update());
                    button(t('cancel'), () => update('revoke'), true);
                } else if (state === 'consumed') {
                    reset(money(data), data.shop);
                    node('div', '✓', 'vp-check');
                    node('h2', t('received'));
                    const open = button(t('open'), async () => {
                        if (open.disabled) return;
                        open.disabled = true;
                        open.setAttribute('aria-busy', 'true');
                        body.querySelector('[role="alert"]')?.remove();
                        try {
                            const receipts = await (window.__valuonLoadReceipts?.() ?? import('./receipts.js?v=202612270130'));
                            if (!await receipts.openPassReceipt(data.receipt, signal)) throw new Error('Receipt unavailable');
                            dialog.close();
                        } catch {
                            if (signal.aborted) return;
                            node('p', window.t('receipt_open_error'), 'buyer-qr-hint').setAttribute('role', 'alert');
                            open.disabled = false;
                            open.removeAttribute('aria-busy');
                            open.focus();
                        }
                    });
                    window.dispatchEvent(new CustomEvent('valuon:receipts-updated', {detail:{type:'receipt_issued'}}));
                    return;
                } else if (state === 'expired' && !document.hidden) {
                    timeout = setTimeout(() => update('create'), 0);
                    return;
                } else {
                    node('p', t('cancelled'));
                    button(t('refresh'), () => update('create'));
                    return;
                }
            }
            timeout = setTimeout(() => update(), state === 'bound' ? 1600 : 3000);
        } catch {
            if (!dialog.open) return;
            state = '';
            reset();
            node('p', t('error'));
            button(t('retry'), () => update(pass ? 'status' : 'create'));
            if (pass) timeout = setTimeout(() => update(), 5000);
        } finally {
            busy = false;
        }
    }
    window.addEventListener('valuon:receipts-updated', () => update(), {signal});
    document.addEventListener('visibilitychange', () => {
        if (document.hidden && state === 'active') overlay.style.visibility = 'hidden';
        if (!document.hidden) update().then(() => { overlay.style.visibility = ''; });
    }, {signal});
    await update('create');
}

async function openCamera(video, onScan, signal) {
    const stream = await navigator.mediaDevices.getUserMedia({video:{facingMode:'environment'}});
    const stop = () => stream.getTracks().forEach(track => track.stop());
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, {once:true});
    video.srcObject = stream;
    video.hidden = false;
    await video.play();
    const native = window.BarcodeDetector && (await BarcodeDetector.getSupportedFormats()).includes('qr_code');
    const detector = native ? new BarcodeDetector({formats:['qr_code']}) : null;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', {willReadFrequently:true});
    if (!native && !window.jsQR) {
        await new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.min.js';
            script.onload = resolve;
            script.onerror = reject;
            document.head.append(script);
        });
    }
    while (!signal.aborted) {
        let value;
        if (detector) value = (await detector.detect(video))[0]?.rawValue;
        else {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            context.drawImage(video, 0, 0);
            value = window.jsQR(context.getImageData(0,0,canvas.width,canvas.height).data,canvas.width,canvas.height)?.data;
        }
        if (value && !signal.aborted) return onScan(value);
        await new Promise(resolve => setTimeout(resolve, 180));
    }
}

export function reviewPass(client, payload, items, fmtMoney, payment) {
    const { dialog, body, node, button, signal } = sheet();
    const draft = crypto.randomUUID();
    let binding, camera, approved, busy = false;
    let actor;
    const { data: listener } = client.auth.onAuthStateChange((event, session) => {
        if (event === 'SIGNED_OUT' || (actor && actor !== session?.user?.id)) dialog.close();
        actor = session?.user?.id;
    });
    signal.addEventListener('abort', () => listener.subscription.unsubscribe());
    const result = new Promise(resolve => signal.addEventListener('abort', () => {
        camera?.abort();
        resolve(approved);
    }));
    const release = id => call(client, 'release', {shop_id:payload.shop_id,draft,binding:id}).catch(() => {});
    signal.addEventListener('abort', () => {
        if (!approved && binding) release(binding);
    });
    function scan(message = '') {
        body.replaceChildren();
        node('p', t('prompt'));
        const video = node('video', '');
        video.playsInline = true;
        video.muted = true;
        video.hidden = true;
        const cameraButton = button(t('camera'), async () => {
            camera?.abort();
            const attempt = new AbortController();
            camera = attempt;
            cameraButton.disabled = true;
            try {
                await openCamera(video, resolve, attempt.signal);
            } catch {
                if (attempt.signal.aborted) return;
                attempt.abort();
                video.hidden = true;
                cameraButton.disabled = false;
                feedback.textContent = t('camera_error');
            }
        });
        const input = node('input', '');
        input.autocomplete = 'off';
        input.maxLength = 80;
        input.placeholder = t('input');
        input.setAttribute('aria-label', t('input'));
        input.onkeydown = event => {
            if (event.key === 'Enter' && !event.isComposing) {
                event.preventDefault();
                event.stopPropagation();
                resolve(input.value);
            }
        };
        const submit = button(t('link'), () => resolve(input.value), true);
        const feedback = node('p', message);
        input.focus();
        async function resolve(raw) {
            if (!dialog.open || busy || binding) return;
            camera?.abort();
            video.hidden = true;
            const value = raw.trim().replace(/ /g, '');
            const token = /^valuon:u:([a-f0-9]{64})$/.exec(value)?.[1];
            if (!token && !/^\d{6}$/.test(value)) {
                feedback.textContent = t('error');
                cameraButton.disabled = false;
                return;
            }
            busy = true;
            submit.disabled = true;
            input.value = '';
            try {
                const data = await call(client, 'resolve', {...payload,draft,...(token ? {token} : {code:value})});
                if (!dialog.open) return release(data.binding);
                binding = data.binding;
                body.replaceChildren();
                node('small', t('review'));
                node('h2', '✓ ' + data.name);
                node('small', new Date(payload.purchase_date).toLocaleString(document.documentElement.lang) + ' · ' + payment);
                const list = node('div', '', 'vp-lines');
                for (const item of items) {
                    const row = document.createElement('p');
                    const label = document.createElement('span');
                    const amount = document.createElement('b');
                    label.textContent = item.itemName + ' × ' + item.qty + (item.discount ? ' (−' + item.discount + '%)' : '');
                    amount.textContent = fmtMoney(item.grossTotal);
                    row.append(label, amount);
                    list.append(row);
                }
                const tax = items.reduce((sum, item) => sum + item.vatAmount, 0);
                if (tax) node('small', window.t('vat_rate_label') + ' · ' + fmtMoney(tax));
                node('strong', money(data));
                const mismatch = Math.round(items.reduce((sum, item) => sum + item.grossTotal, 0)*100) !== Math.round(data.amount*100);
                if (mismatch) node('p', t('changed'));
                else {
                    const issue = button(window.t('issue_receipt_submit'), () => {
                        approved = {draft, pass_binding_id:binding};
                        dialog.close();
                    });
                    issue.onkeydown = event => {
                        if (event.key === 'Enter' && event.repeat) event.preventDefault();
                    };
                }
                button(t('edit'), () => dialog.close(), true);
                countdown(body, data, () => {
                    binding = null;
                    scan(t('expired'));
                });
            } catch (error) {
                feedback.textContent = error.message;
                cameraButton.disabled = false;
                submit.disabled = false;
            } finally {
                busy = false;
            }
        }
    }
    document.addEventListener('visibilitychange', () => {
        if (document.hidden && camera) {
            camera.abort();
            if (!binding && !busy) scan();
        }
    }, {signal});
    scan();
    return result;
}
