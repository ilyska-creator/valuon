import { escapeHtml, logError, copyTextToClipboard } from './security.js?v=202701020458';
import { attachModalA11y } from './modal-a11y.js?v=202701020458';
import { haptic, morphCopyButton, bindDelegatedHoldToConfirm } from './ui-effects.js?v=202701020458';

export function createPanel({
    panelState, syncBodyModalLock, client, bizLang,
}) {
    // === Shop API Keys & Integrations Modal ===
    const shopApiModal = document.getElementById('shop-api-modal');
    const shopApiKeysList = document.getElementById('shop-api-keys-list');
    const shopApiKeysCount = document.getElementById('shop-api-keys-count');
    const createApiKeyForm = document.getElementById('create-api-key-form');
    const newApiKeyNameInput = document.getElementById('new-api-key-name');
    const createApiKeyBtn = document.getElementById('create-api-key-btn');
    const newApiKeyBanner = document.getElementById('shop-api-new-key-banner');
    const newApiKeyValueEl = document.getElementById('shop-api-new-key-value');
    let lastCreatedRawApiKey = '';
    let lastCreatedKeyId = null;
    let shopApiKeysCache = [];
    let shopApiCreating = false;

    const getApiT = () => {
        const lang = window.getValuonLang ? window.getValuonLang() : 'en';
        return { lang, t: window.businessTranslations?.[lang] || window.businessTranslations?.en || {} };
    };

    const renderApiKeysList = () => {
        if (!shopApiKeysList) return;
        const { lang, t } = getApiT();
        const activeCount = shopApiKeysCache.filter((k) => !k.revoked_at).length;
        if (shopApiKeysCount) shopApiKeysCount.textContent = `${activeCount} / 10`;

        if (!shopApiKeysCache.length) {
            shopApiKeysList.innerHTML = `
                <div class="shop-api-empty">
                    <span class="shop-api-empty-icon"><i class="fa-solid fa-key" aria-hidden="true"></i></span>
                    <span class="shop-api-empty-text">${escapeHtml(
                        t.shop_api_empty || (lang !== 'ru' ? 'No API keys yet. Create your first key above to connect your store or automation.' : 'API-ключей пока нет. Создайте первый ключ выше, чтобы подключить магазин или автоматизацию.')
                    )}</span>
                    <button type="button" class="btn btn-primary btn-sm shop-api-empty-create-btn" data-action="create-key">
                        <i class="fa-solid fa-plus" aria-hidden="true"></i>
                        <span>${escapeHtml(t.shop_api_create_btn || (lang !== 'ru' ? 'Create key' : 'Создать ключ'))}</span>
                    </button>
                </div>`;
            return;
        }

        const loc = typeof window.getValuonLocale === 'function' ? window.getValuonLocale() : (lang === 'ru' ? 'ru-RU' : 'en-GB');
        const rel = (() => {
            try {
                return new Intl.RelativeTimeFormat(loc, { numeric: 'auto', style: 'short' });
            } catch (_) {
                return null;
            }
        })();
        const lastUsedText = (iso) => {
            if (!iso) return t.shop_api_never_used || (lang !== 'ru' ? 'Never used' : 'Ещё не использовался');
            const d = new Date(iso);
            if (Number.isNaN(d.getTime())) return t.shop_api_never_used || (lang !== 'ru' ? 'Never used' : 'Ещё не использовался');
            const fmtAgo = t.shop_api_last_used_ago || (lang !== 'ru' ? 'Last used {t}' : 'Последний вызов {t}');
            if (rel) {
                const diffSec = Math.round((d.getTime() - Date.now()) / 1000);
                const abs = Math.abs(diffSec);
                let unit = 'minute';
                let val = Math.round(diffSec / 60);
                if (abs < 60) { unit = 'second'; val = diffSec; }
                else if (abs < 3600) { unit = 'minute'; val = Math.round(diffSec / 60); }
                else if (abs < 86400) { unit = 'hour'; val = Math.round(diffSec / 3600); }
                else if (abs < 30 * 86400) { unit = 'day'; val = Math.round(diffSec / 86400); }
                else if (abs < 365 * 86400) { unit = 'month'; val = Math.round(diffSec / (30 * 86400)); }
                else { unit = 'year'; val = Math.round(diffSec / (365 * 86400)); }
                const rendered = rel.format(val, unit);
                return fmtAgo.replace('{t}', rendered);
            }
            return fmtAgo.replace('{t}', d.toLocaleDateString(loc, { year: 'numeric', month: 'short', day: 'numeric' }));
        };

        shopApiKeysList.innerHTML = shopApiKeysCache.map((k) => {
            const isRevoked = Boolean(k.revoked_at);
            const isNew = !isRevoked && k.id === lastCreatedKeyId && Boolean(lastCreatedRawApiKey);
            const statusText = isRevoked
                ? (t.shop_api_status_revoked || (lang !== 'ru' ? 'Revoked' : 'Отозван'))
                : (t.shop_api_status_active || (lang !== 'ru' ? 'Active' : 'Активен'));
            const masked = `vl_live_${'•'.repeat(16)}${String(k.key_prefix || '').slice(-4)}`;
            const revokeLabel = t.shop_api_revoke_btn || (lang !== 'ru' ? 'Revoke' : 'Отозвать');
            const copyLabel = t.copy_btn || (lang !== 'ru' ? 'Copy' : 'Копировать');
            return `
                <div class="shop-api-key-card${isRevoked ? ' is-revoked' : ''}${isNew ? ' is-new' : ''}" data-key-id="${escapeHtml(k.id)}">
                    <div class="shop-api-key-title">
                        <span class="shop-api-key-name">${escapeHtml(k.name)}</span>
                        ${isRevoked ? `<span class="shop-api-status-pill is-revoked">${escapeHtml(statusText)}</span>` : ''}
                    </div>
                    <div class="shop-api-key-field">
                        <code class="shop-api-key-prefix">${escapeHtml(masked)}</code>
                        ${isNew ? `<button type="button" class="shop-api-copy-key-btn" data-action="copy-key" title="${escapeHtml(copyLabel)}" aria-label="${escapeHtml(copyLabel)}"><i class="fa-regular fa-copy"></i></button>` : ''}
                    </div>
                    <div class="shop-api-key-meta">
                        <span>${escapeHtml(lastUsedText(k.last_used_at))}</span>
                        ${isRevoked ? '' : `<button type="button" class="btn btn-outline btn-sm btn-revoke-api-key btn-hold-confirm" data-key-id="${escapeHtml(k.id)}" title="${escapeHtml(t.hold_to_confirm_hint || (lang !== 'ru' ? 'Hold 1.2s' : 'Удерживайте 1.2с'))}">${escapeHtml(revokeLabel)}</button>`}
                    </div>
                </div>
            `;
        }).join('');
    };

    const renderApiKeysSkeleton = () => `
        <div class="shop-api-key-card shop-api-key-skel" aria-hidden="true">
            <div class="shop-api-key-title">
                <span class="api-skel-block" style="width:124px;height:14px;"></span>
                <span class="api-skel-block" style="width:54px;height:18px;border-radius:999px;"></span>
            </div>
            <div class="shop-api-key-field">
                <span class="api-skel-block" style="width:100%;height:34px;border-radius:9px;"></span>
            </div>
            <div class="shop-api-key-meta">
                <span class="api-skel-block" style="width:176px;height:11px;"></span>
            </div>
        </div>
        <div class="shop-api-key-card shop-api-key-skel" aria-hidden="true">
            <div class="shop-api-key-title">
                <span class="api-skel-block" style="width:96px;height:14px;"></span>
                <span class="api-skel-block" style="width:54px;height:18px;border-radius:999px;"></span>
            </div>
            <div class="shop-api-key-field">
                <span class="api-skel-block" style="width:100%;height:34px;border-radius:9px;"></span>
            </div>
            <div class="shop-api-key-meta">
                <span class="api-skel-block" style="width:148px;height:11px;"></span>
            </div>
        </div>
    `;

    const loadShopApiKeys = async () => {
        if (!panelState.currentShop?.id || !shopApiKeysList) return;
        const { lang } = getApiT();
        shopApiKeysList.innerHTML = renderApiKeysSkeleton();
        try {
            const { data, error } = await client
                .from('shop_api_keys')
                .select('id, shop_id, name, key_prefix, scopes, last_used_at, revoked_at, created_at')
                .eq('shop_id', panelState.currentShop.id)
                .order('created_at', { ascending: false });
            if (error) throw error;
            shopApiKeysCache = Array.isArray(data) ? data : [];
            renderApiKeysList();
        } catch (err) {
            logError('biz:loadApiKeys', err);
            shopApiKeysList.innerHTML = `<div class="shop-api-empty">${escapeHtml(window.t('ui_failed_to_load_api_keys'))}</div>`;
        }
    };

    const closeShopApiModal = () => {
        if (!shopApiModal || shopApiModal.classList.contains('is-hidden') || shopApiModal.classList.contains('closing')) return;
        shopApiModal.classList.add('closing');
        setTimeout(() => {
            shopApiModal.classList.remove('closing');
            shopApiModal.classList.add('is-hidden');
            shopApiModal.setAttribute('aria-hidden', 'true');
            syncBodyModalLock();
            lastCreatedRawApiKey = '';
            lastCreatedKeyId = null;
            currentEcomIntegration = null;
            ecomIntegrationCache = {};
            ecomEventsCache = {};
            if (newApiKeyBanner) newApiKeyBanner.classList.add('is-hidden');
            if (newApiKeyValueEl) newApiKeyValueEl.textContent = '';
            if (ecomSecretInput) ecomSecretInput.value = '';
        }, 240);
    };

    const openShopApiModal = () => {
        if (!shopApiModal || !panelState.currentShop?.id) return;
        lastCreatedRawApiKey = '';
        lastCreatedKeyId = null;
        if (newApiKeyBanner) newApiKeyBanner.classList.add('is-hidden');
        if (newApiKeyValueEl) newApiKeyValueEl.textContent = '';
        if (newApiKeyNameInput) newApiKeyNameInput.value = '';
        shopApiModal.classList.remove('is-hidden');
        shopApiModal.setAttribute('aria-hidden', 'false');
        document.documentElement.classList.add('modal-open');
        switchShopApiTab('rest', { instant: true });
        loadShopApiKeys();
    };

    // === Shopify & WooCommerce Inbound Webhooks UI ===
    const shopApiTabs = shopApiModal ? Array.from(shopApiModal.querySelectorAll('[data-api-tab]')) : [];
    const shopApiRestPanel = document.getElementById('shop-api-tab-rest');
    const shopApiEcomPanel = document.getElementById('shop-api-tab-ecom');
    const ecomActiveToggle = document.getElementById('ecom-active-toggle');
    const ecomActiveLabel = document.getElementById('ecom-active-label');
    const ecomWebhookUrlEl = document.getElementById('ecom-webhook-url');
    const ecomSecretInput = document.getElementById('ecom-signing-secret');
    const ecomSecretLabel = document.getElementById('ecom-secret-label');
    const ecomWarrantyInput = document.getElementById('ecom-default-warranty');
    const ecomWarrantyLabel = document.getElementById('ecom-warranty-label');
    const ecomStepsList = document.getElementById('ecom-steps-list');
    const ecomEventsHeading = document.getElementById('ecom-events-heading');
    const ecomEventsList = document.getElementById('ecom-events-list');
    const ecomSettingsForm = document.getElementById('ecom-settings-form');
    const saveEcomBtn = document.getElementById('save-ecom-btn');
    const saveEcomBtnLabel = document.getElementById('save-ecom-btn-label');

    let activeApiTab = 'rest';
    let currentEcomIntegration = null;
    let ecomLoadSeq = 0;
    let ecomEventsSeq = 0;
    let ecomIntegrationCache = {};
    let ecomEventsCache = {};
    const copyEcomUrlBtn = document.getElementById('copy-ecom-url-btn');
    const regenEcomUrlBtn = document.getElementById('regen-ecom-url-btn');

    function renderEcomEventsSkeleton() {
        return `
            <div class="ecom-event-row ecom-event-skel" aria-hidden="true">
                <div class="ecom-event-main">
                    <span class="api-skel-block" style="width:92px;height:13px;"></span>
                    <span class="api-skel-block" style="width:64px;height:12px;"></span>
                    <span class="api-skel-block" style="width:74px;height:11px;"></span>
                </div>
                <span class="api-skel-block" style="width:62px;height:20px;border-radius:999px;"></span>
            </div>
            <div class="ecom-event-row ecom-event-skel" aria-hidden="true">
                <div class="ecom-event-main">
                    <span class="api-skel-block" style="width:78px;height:13px;"></span>
                    <span class="api-skel-block" style="width:56px;height:12px;"></span>
                    <span class="api-skel-block" style="width:70px;height:11px;"></span>
                </div>
                <span class="api-skel-block" style="width:54px;height:20px;border-radius:999px;"></span>
            </div>
        `;
    }

    function setEcomLoadingState(isLoading) {
        shopApiEcomPanel?.classList.toggle('is-ecom-loading', isLoading);
        if (ecomActiveToggle) ecomActiveToggle.disabled = isLoading;
        if (ecomSecretInput) ecomSecretInput.disabled = isLoading;
        if (ecomWarrantyInput) ecomWarrantyInput.disabled = isLoading;
        if (saveEcomBtn) saveEcomBtn.disabled = isLoading;
        if (copyEcomUrlBtn) copyEcomUrlBtn.disabled = isLoading;
        if (regenEcomUrlBtn) regenEcomUrlBtn.disabled = isLoading;
    }

    function generateWebhookTokenHex() {
        const bytes = new Uint8Array(16);
        crypto.getRandomValues(bytes);
        return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
    }

    function buildEcomWebhookUrl(provider, token) {
        return `https://valuon.online/api/v1/webhooks/${provider}/${token}`;
    }

    function renderEcomSteps(provider) {
        if (!ecomStepsList) return;
        const isRu = bizLang() === 'ru';
        if (ecomActiveLabel) ecomActiveLabel.textContent = window.t('ui_webhook_enabled');
        if (ecomWarrantyLabel) ecomWarrantyLabel.textContent = window.t('ui_warranty_mo');
        if (saveEcomBtnLabel) saveEcomBtnLabel.textContent = window.t('save_webhook_btn');
        if (ecomEventsHeading) ecomEventsHeading.textContent = window.t('ui_recent_events');

        if (provider === 'shopify') {
            if (ecomSecretLabel) ecomSecretLabel.textContent = window.t('ui_shopify_signing_secret');
            if (ecomSecretInput) ecomSecretInput.placeholder = window.t('ui_paste_secret_from_notifications_webhooks');
            ecomStepsList.innerHTML = isRu
                ? `<li>Откройте <b>Shopify Admin → Settings → Notifications → Webhooks</b>.</li>
                   <li>Создайте вебхуки формата <b>JSON</b> на URL выше для событий: <code>Order payment</code>, <code>Refund create</code>, <code>Order cancellation</code>.</li>
                   <li>Скопируйте <b>Signing secret</b> внизу страницы Shopify, вставьте выше и нажмите «Сохранить».</li>`
                : `<li>Open <b>Shopify Admin → Settings → Notifications → Webhooks</b>.</li>
                   <li>Create <b>JSON</b> webhooks pointing to the URL above for: <code>Order payment</code>, <code>Refund create</code>, <code>Order cancellation</code>.</li>
                   <li>Copy the <b>Signing secret</b> shown at the bottom of Shopify's page, paste it above, and click Save.</li>`;
        } else {
            if (ecomSecretLabel) ecomSecretLabel.textContent = window.t('ui_woocommerce_webhook_secret');
            if (ecomSecretInput) ecomSecretInput.placeholder = window.t('ui_enter_any_secret_and_paste_the');
            ecomStepsList.innerHTML = isRu
                ? `<li>Откройте <b>WooCommerce → Settings → Advanced → Webhooks → Add webhook</b>.</li>
                   <li>Выберите Status: <b>Active</b>, Topic: <b>Order updated</b>, Delivery URL — URL выше.</li>
                   <li>Задайте одинаковый <b>Secret</b> в WooCommerce и в поле выше, затем нажмите «Сохранить».</li>`
                : `<li>Open <b>WooCommerce → Settings → Advanced → Webhooks → Add webhook</b>.</li>
                   <li>Set Status: <b>Active</b>, Topic: <b>Order updated</b>, Delivery URL to the URL above.</li>
                   <li>Use the same <b>Secret</b> in WooCommerce and the field above, then click Save.</li>`;
        }
    }

    function renderEcomEventsHtml(data) {
        const isRu = bizLang() === 'ru';
        if (!data || data.length === 0) {
            return `<div class="ecom-events-empty">${window.t('ui_no_events_yet_place_a_test')}</div>`;
        }
        return data.map((ev) => {
            const badgeClass = ev.status === 'processed'
                ? 'is-ok'
                : (ev.status === 'error' ? 'is-err' : 'is-muted');
            const statusText = ev.status === 'processed'
                ? (ev.receipt_number ? `#RCP-${ev.receipt_number}` : 'OK')
                : (ev.status === 'duplicate' ? (window.t('ui_duplicate'))
                    : (ev.status === 'ignored' ? (window.t('ui_ignored')) : (window.t('ui_error'))));
            const dt = ev.created_at ? new Date(ev.created_at).toLocaleString(isRu ? 'ru-RU' : 'en-GB', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
            const errHtml = ev.error_message ? `<div class="ecom-event-err">${escapeHtml(ev.error_message)}</div>` : '';
            return `<div class="ecom-event-row">
                <div class="ecom-event-main">
                    <span class="ecom-event-topic">${escapeHtml(ev.topic)}</span>
                    ${ev.external_order_id ? `<code class="ecom-event-order">${escapeHtml(ev.external_order_id)}</code>` : ''}
                    <span class="ecom-event-time">${escapeHtml(dt)}</span>
                </div>
                <span class="ecom-event-badge ${badgeClass}">${escapeHtml(statusText)}</span>
                ${errHtml}
            </div>`;
        }).join('');
    }

    async function loadEcomEvents(provider, { silent = false } = {}) {
        if (!ecomEventsList || !panelState.currentShop?.id) return;
        const seq = ++ecomEventsSeq;
        const isRu = bizLang() === 'ru';
        const cached = ecomEventsCache[provider];
        if (!silent) {
            ecomEventsList.innerHTML = cached ? renderEcomEventsHtml(cached) : renderEcomEventsSkeleton();
        }
        try {
            const { data, error } = await client
                .from('ecom_webhook_events')
                .select('topic, external_order_id, status, receipt_number, error_message, created_at')
                .eq('shop_id', panelState.currentShop.id)
                .eq('provider', provider)
                .order('created_at', { ascending: false })
                .limit(8);
            if (seq !== ecomEventsSeq) return;
            if (error) throw error;
            const rows = Array.isArray(data) ? data : [];
            const prevSig = cached ? JSON.stringify(cached) : null;
            const nextSig = JSON.stringify(rows);
            ecomEventsCache[provider] = rows;
            if (!silent || prevSig !== nextSig) {
                ecomEventsList.innerHTML = renderEcomEventsHtml(rows);
            }
        } catch (err) {
            if (seq !== ecomEventsSeq) return;
            logError('biz:loadEcomEvents', err);
            if (!cached) {
                ecomEventsList.innerHTML = `<div class="ecom-events-empty">${window.t('ui_failed_to_load_events')}</div>`;
            }
        }
    }

    const ECOM_INTEGRATION_COLUMNS = 'id, shop_id, provider, webhook_token, signing_secret, default_warranty_months, is_active, last_event_at, last_error, updated_at';

    function applyEcomIntegrationToUI(provider, data) {
        currentEcomIntegration = data;
        if (ecomWebhookUrlEl) ecomWebhookUrlEl.textContent = buildEcomWebhookUrl(provider, data.webhook_token);
        if (ecomSecretInput) ecomSecretInput.value = data.signing_secret || '';
        if (ecomWarrantyInput) ecomWarrantyInput.value = String(data.default_warranty_months ?? 24);
        if (ecomActiveToggle) ecomActiveToggle.checked = data.is_active !== false;
    }

    async function loadEcomIntegration(provider) {
        if (!panelState.currentShop?.id) return;
        const seq = ++ecomLoadSeq;
        renderEcomSteps(provider);

        const cachedIntegration = ecomIntegrationCache[provider];
        if (cachedIntegration) {
            setEcomLoadingState(false);
            applyEcomIntegrationToUI(provider, cachedIntegration);
            if (ecomEventsCache[provider] && ecomEventsList) {
                ecomEventsList.innerHTML = renderEcomEventsHtml(ecomEventsCache[provider]);
                loadEcomEvents(provider, { silent: true });
            } else {
                loadEcomEvents(provider);
            }
            return;
        }

        currentEcomIntegration = null;
        setEcomLoadingState(true);
        if (ecomWebhookUrlEl) ecomWebhookUrlEl.innerHTML = '<span class="api-skel-block api-skel-url" aria-hidden="true"></span>';
        if (ecomSecretInput) ecomSecretInput.value = '';
        const eventsPromise = loadEcomEvents(provider);
        try {
            let { data, error } = await client
                .from('shop_integrations')
                .select(ECOM_INTEGRATION_COLUMNS)
                .eq('shop_id', panelState.currentShop.id)
                .eq('provider', provider)
                .maybeSingle();
            if (seq !== ecomLoadSeq) return;
            if (error) throw error;

            // Do not create an active DB row on tab click; keep a local draft until the merchant clicks Save.
            if (!data) {
                data = {
                    id: null,
                    shop_id: panelState.currentShop.id,
                    provider,
                    webhook_token: generateWebhookTokenHex(),
                    signing_secret: '',
                    default_warranty_months: 24,
                    is_active: true,
                    _unsaved: true,
                };
            }
            ecomIntegrationCache[provider] = data;
            applyEcomIntegrationToUI(provider, data);
            setEcomLoadingState(false);
            await eventsPromise;
        } catch (err) {
            if (seq !== ecomLoadSeq) return;
            setEcomLoadingState(false);
            if (ecomWebhookUrlEl) ecomWebhookUrlEl.textContent = '—';
            logError('biz:loadEcomIntegration', err);
            const isRu = bizLang() === 'ru';
            window.showToast(window.t('toast_failed_to_load_integration'), 'error');
        }
    }

    const shopApiTabIndicator = document.getElementById('shop-api-tab-indicator');

    function updateShopApiTabIndicator(activeBtn, instant = false) {
        if (!shopApiTabIndicator || !activeBtn) return;
        const w = activeBtn.offsetWidth;
        const h = activeBtn.offsetHeight;
        if (!w || !h) return;
        const x = activeBtn.offsetLeft - 4;
        const y = activeBtn.offsetTop - 4;
        if (instant) {
            shopApiTabIndicator.style.transition = 'none';
        }
        shopApiTabIndicator.style.width = `${w}px`;
        shopApiTabIndicator.style.height = `${h}px`;
        shopApiTabIndicator.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        if (instant) {
            void shopApiTabIndicator.offsetWidth;
            shopApiTabIndicator.style.transition = '';
        }
    }

    function switchShopApiTab(tab, opts = {}) {
        const tabOrder = ['rest', 'shopify', 'woocommerce'];
        const prevIdx = tabOrder.indexOf(activeApiTab);
        const tabIdx = Math.max(0, tabOrder.indexOf(tab));
        activeApiTab = tab;

        let activeBtn = null;
        shopApiTabs.forEach((btn) => {
            const isActive = btn.dataset.apiTab === tab;
            btn.classList.toggle('active', isActive);
            btn.setAttribute('aria-selected', String(isActive));
            if (isActive) activeBtn = btn;
        });

        requestAnimationFrame(() => updateShopApiTabIndicator(activeBtn, Boolean(opts.instant)));

        const isRest = tab === 'rest';
        const isEcom = !isRest;
        shopApiRestPanel?.classList.toggle('is-hidden', !isRest);
        shopApiEcomPanel?.classList.toggle('is-hidden', !isEcom);
        document.getElementById('ecom-wp-plugin-banner')?.classList.toggle('is-hidden', tab !== 'woocommerce');
        const activePanel = isRest ? shopApiRestPanel : shopApiEcomPanel;
        if (activePanel) {
            activePanel.classList.remove('is-entering', 'is-entering-right', 'is-entering-left');
            void activePanel.offsetWidth;
            const enterClass = opts.instant || prevIdx === -1 || prevIdx === tabIdx
                ? 'is-entering'
                : (tabIdx > prevIdx ? 'is-entering-right' : 'is-entering-left');
            activePanel.classList.add(enterClass);
        }
        if (isEcom) {
            loadEcomIntegration(tab);
        }
    }

    window.addEventListener('resize', () => {
        if (!shopApiModal || shopApiModal.classList.contains('is-hidden')) return;
        const activeBtn = shopApiTabs.find((btn) => btn.dataset.apiTab === activeApiTab);
        updateShopApiTabIndicator(activeBtn, true);
    });

    shopApiTabs.forEach((btn) => {
        btn.addEventListener('click', () => {
            const tab = btn.dataset.apiTab;
            if (tab && tab !== activeApiTab) {
                haptic('light');
                switchShopApiTab(tab);
            }
        });
    });

    document.getElementById('copy-ecom-url-btn')?.addEventListener('click', async (e) => {
        const urlText = ecomWebhookUrlEl?.textContent || '';
        if (!urlText || !urlText.startsWith('http')) return;
        const btn = e.currentTarget;
        try {
            await copyTextToClipboard(urlText);
            morphCopyButton(btn);
            haptic('light');
        } catch (_) {}
    });

    document.getElementById('regen-ecom-url-btn')?.addEventListener('click', async () => {
        if (!currentEcomIntegration) return;
        const newToken = generateWebhookTokenHex();
        if (currentEcomIntegration._unsaved || !currentEcomIntegration.id) {
            currentEcomIntegration = { ...currentEcomIntegration, webhook_token: newToken };
            if (currentEcomIntegration.provider) ecomIntegrationCache[currentEcomIntegration.provider] = currentEcomIntegration;
            if (ecomWebhookUrlEl) ecomWebhookUrlEl.textContent = buildEcomWebhookUrl(currentEcomIntegration.provider, newToken);
            window.showToast(window.t('toast_webhook_url_regenerated'), 'success');
            return;
        }
        const lang = bizLang();
        const confirmMsgs = {
            ru: 'Сбросить Webhook URL? Старая ссылка перестанет принимать события мгновенно, пока вы не обновите её в настройках магазина. Продолжить?',
            et: 'Kas lähtestada Webhook URL? Vana link lõpetab sündmuste vastuvõtmise kohe, kuni uuendad selle poe seadetes. Jätkata?',
            de: 'Webhook-URL wirklich neu generieren? Die alte URL empfängt sofort keine Ereignisse mehr, bis Sie sie im Shop aktualisieren. Fortfahren?',
            fr: 'Régénérer l’URL du webhook ? L’ancienne URL cessera immédiatement de recevoir les événements tant qu’elle n’est pas mise à jour. Continuer ?',
            es: '¿Regenerar la URL del webhook? La URL anterior dejará de recibir eventos inmediatamente hasta que la actualices en tu tienda. ¿Continuar?',
            en: 'Regenerate Webhook URL? The old URL will immediately stop receiving events until you update it in your store settings. Continue?',
        };
        const ok = typeof window.valuonConfirm === 'function'
            ? await window.valuonConfirm({
                title: lang === 'ru' ? 'Сбросить Webhook URL?' : 'Regenerate Webhook URL?',
                message: confirmMsgs[lang] || confirmMsgs.en,
                confirmLabel: lang === 'ru' ? 'Сбросить' : 'Regenerate',
                danger: true,
            })
            : window.confirm(confirmMsgs[lang] || confirmMsgs.en);
        if (!ok) return;
        try {
            const { data, error } = await client
                .from('shop_integrations')
                .update({ webhook_token: newToken, updated_at: new Date().toISOString() })
                .eq('id', currentEcomIntegration.id)
                .select(ECOM_INTEGRATION_COLUMNS)
                .single();
            if (error) throw error;
            currentEcomIntegration = data;
            if (data?.provider) ecomIntegrationCache[data.provider] = data;
            if (ecomWebhookUrlEl) ecomWebhookUrlEl.textContent = buildEcomWebhookUrl(data.provider, data.webhook_token);
            window.showToast(window.t('toast_webhook_url_regenerated'), 'success');
        } catch (err) {
            logError('biz:regenEcomUrl', err);
            window.showToast(window.t('toast_failed_to_regenerate_url'), 'error');
        }
    });

    document.getElementById('refresh-ecom-events-btn')?.addEventListener('click', () => {
        if (activeApiTab === 'shopify' || activeApiTab === 'woocommerce') {
            delete ecomEventsCache[activeApiTab];
            loadEcomEvents(activeApiTab);
        }
    });

    let ecomToggleSyncing = false;
    ecomActiveToggle?.addEventListener('change', async () => {
        if (!currentEcomIntegration || !panelState.currentShop?.id) return;
        const nextActive = Boolean(ecomActiveToggle.checked);
        const prevActive = !nextActive;
        if (ecomToggleSyncing) {
            ecomActiveToggle.checked = prevActive;
            return;
        }
        const { lang, t } = getApiT();
        const secretVal = String(ecomSecretInput?.value || currentEcomIntegration.signing_secret || '').trim();
        if (nextActive && !secretVal) {
            ecomActiveToggle.checked = false;
            window.showToast(
                t.ecom_err_secret_required || (lang === 'ru'
                    ? 'Укажите Signing Secret или отключите вебхук'
                    : 'Enter a Signing Secret or disable the webhook'),
                'warning'
            );
            requestAnimationFrame(() => {
                try { ecomSecretInput?.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (_) {}
                ecomSecretInput?.focus();
            });
            return;
        }
        const rawWarranty = String(ecomWarrantyInput?.value ?? '').trim();
        const parsedWarranty = rawWarranty === '' ? (currentEcomIntegration.default_warranty_months ?? 24) : Number(rawWarranty);
        const warrantyVal = Number.isFinite(parsedWarranty)
            ? Math.max(0, Math.min(120, Math.trunc(parsedWarranty)))
            : 24;

        ecomToggleSyncing = true;
        ecomActiveToggle.disabled = true;
        if (saveEcomBtn) saveEcomBtn.disabled = true;
        try {
            let data, error;
            if (currentEcomIntegration._unsaved || !currentEcomIntegration.id) {
                ({ data, error } = await client
                    .from('shop_integrations')
                    .insert({
                        shop_id: panelState.currentShop.id,
                        provider: currentEcomIntegration.provider,
                        webhook_token: currentEcomIntegration.webhook_token || generateWebhookTokenHex(),
                        signing_secret: secretVal,
                        default_warranty_months: warrantyVal,
                        is_active: nextActive,
                    })
                    .select(ECOM_INTEGRATION_COLUMNS)
                    .single());
            } else {
                ({ data, error } = await client
                    .from('shop_integrations')
                    .update({
                        signing_secret: secretVal,
                        is_active: nextActive,
                        updated_at: new Date().toISOString(),
                    })
                    .eq('id', currentEcomIntegration.id)
                    .select(ECOM_INTEGRATION_COLUMNS)
                    .single());
            }
            if (error) throw error;
            currentEcomIntegration = data;
            if (data?.provider) ecomIntegrationCache[data.provider] = data;
            haptic('success');
            window.showToast(
                nextActive
                    ? (t.toast_webhook_enabled || (lang === 'ru' ? 'Вебхук включён' : 'Webhook enabled'))
                    : (t.toast_webhook_disabled || (lang === 'ru' ? 'Вебхук отключён' : 'Webhook disabled')),
                'success'
            );
        } catch (err) {
            logError('biz:toggleEcomIntegration', err);
            ecomActiveToggle.checked = prevActive;
            window.showToast(window.t('toast_failed_to_save_settings'), 'error');
        } finally {
            ecomToggleSyncing = false;
            ecomActiveToggle.disabled = false;
            if (saveEcomBtn) saveEcomBtn.disabled = false;
        }
    });

    ecomSettingsForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!currentEcomIntegration || !panelState.currentShop?.id) return;
        const { lang, t } = getApiT();
        const secretVal = String(ecomSecretInput?.value || '').trim();
        const rawWarranty = String(ecomWarrantyInput?.value ?? '').trim();
        const parsedWarranty = rawWarranty === '' ? 24 : Number(rawWarranty);
        const isActiveVal = Boolean(ecomActiveToggle?.checked);
        if (isActiveVal && !secretVal) {
            window.showToast(
                t.ecom_err_secret_required || (lang === 'ru'
                    ? 'Укажите Signing Secret или отключите вебхук'
                    : 'Enter a Signing Secret or disable the webhook'),
                'warning'
            );
            requestAnimationFrame(() => {
                try { ecomSecretInput?.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (_) {}
                ecomSecretInput?.focus();
            });
            return;
        }
        if (!Number.isFinite(parsedWarranty) || parsedWarranty < 0 || parsedWarranty > 120) {
            window.showToast(
                t.ecom_err_warranty_range || (lang === 'ru'
                    ? 'Укажите гарантию по умолчанию от 0 до 120 месяцев'
                    : 'Enter a default warranty between 0 and 120 months'),
                'warning'
            );
            requestAnimationFrame(() => {
                try { ecomWarrantyInput?.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (_) {}
                ecomWarrantyInput?.focus();
            });
            return;
        }
        const warrantyVal = Math.max(0, Math.min(120, Math.trunc(parsedWarranty)));
        if (saveEcomBtn) saveEcomBtn.disabled = true;
        try {
            let data, error;
            if (currentEcomIntegration._unsaved || !currentEcomIntegration.id) {
                ({ data, error } = await client
                    .from('shop_integrations')
                    .insert({
                        shop_id: panelState.currentShop.id,
                        provider: currentEcomIntegration.provider,
                        webhook_token: currentEcomIntegration.webhook_token || generateWebhookTokenHex(),
                        signing_secret: secretVal,
                        default_warranty_months: warrantyVal,
                        is_active: isActiveVal,
                    })
                    .select(ECOM_INTEGRATION_COLUMNS)
                    .single());
            } else {
                ({ data, error } = await client
                    .from('shop_integrations')
                    .update({
                        signing_secret: secretVal,
                        default_warranty_months: warrantyVal,
                        is_active: isActiveVal,
                        updated_at: new Date().toISOString(),
                    })
                    .eq('id', currentEcomIntegration.id)
                    .select(ECOM_INTEGRATION_COLUMNS)
                    .single());
            }
            if (error) throw error;
            currentEcomIntegration = data;
            if (data?.provider) ecomIntegrationCache[data.provider] = data;
            haptic('success');
            window.showToast(window.t('toast_webhook_settings_saved'), 'success');
        } catch (err) {
            logError('biz:saveEcomIntegration', err);
            window.showToast(window.t('toast_failed_to_save_settings'), 'error');
        } finally {
            if (saveEcomBtn) saveEcomBtn.disabled = false;
        }
    });

    if (shopApiModal) {
        attachModalA11y(shopApiModal, { mode: 'hidden', onClose: closeShopApiModal });
        shopApiModal.querySelector('.modal-backdrop')?.addEventListener('click', closeShopApiModal);
    }

    document.getElementById('close-shop-api-modal')?.addEventListener('click', closeShopApiModal);

    document.getElementById('copy-new-api-key-btn')?.addEventListener('click', async (e) => {
        if (!lastCreatedRawApiKey) return;
        const btn = e.currentTarget;
        try {
            await copyTextToClipboard(lastCreatedRawApiKey);
            morphCopyButton(btn);
            haptic('light');
        } catch (_) {}
    });

    createApiKeyForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (shopApiCreating || !panelState.currentShop?.id) return;
        const { lang, t } = getApiT();
        const name = (newApiKeyNameInput?.value || '').trim();
        if (!name) {
            window.showToast(t.shop_api_name_required || (lang !== 'ru' ? 'Enter a key name' : 'Введите название ключа'), 'warning');
            newApiKeyNameInput?.focus();
            return;
        }
        shopApiCreating = true;
        if (createApiKeyBtn) createApiKeyBtn.disabled = true;
        try {
            const { data, error } = await client.rpc('create_shop_api_key', {
                p_shop_id: panelState.currentShop.id,
                p_name: name,
            });
            if (error) throw error;
            if (data?.api_key) {
                lastCreatedRawApiKey = String(data.api_key);
                lastCreatedKeyId = data?.id || null;
                if (newApiKeyValueEl) newApiKeyValueEl.textContent = lastCreatedRawApiKey;
                if (newApiKeyBanner) newApiKeyBanner.classList.remove('is-hidden');
            }
            if (newApiKeyNameInput) newApiKeyNameInput.value = '';
            haptic('success');
            window.showToast(t.shop_api_created || (lang !== 'ru' ? 'API key created' : 'API-ключ создан'), 'success');
            await loadShopApiKeys();
        } catch (err) {
            logError('biz:createApiKey', err);
            const msg = String(err?.message || '');
            if (msg.includes('API_KEY_LIMIT_REACHED')) {
                window.showToast(t.shop_api_limit_reached || (lang !== 'ru' ? 'Maximum 10 active API keys reached' : 'Достигнут лимит: максимум 10 активных ключей'), 'warning');
            } else {
                window.showToast(window.t('toast_failed_to_create_api_key'), 'error');
            }
        } finally {
            shopApiCreating = false;
            if (createApiKeyBtn) createApiKeyBtn.disabled = false;
        }
    });

    if (shopApiKeysList) {
        bindDelegatedHoldToConfirm(shopApiKeysList, '.btn-revoke-api-key', {
            duration: 1200,
            getHintText: () => {
                const { lang, t } = getApiT();
                return t.hold_to_confirm_hint || (lang !== 'ru' ? 'Hold 1.2s' : 'Удерживайте 1.2с');
            },
            onConfirm: async (btn) => {
                if (!btn || btn.disabled) return;
                const keyId = btn.dataset.keyId;
                if (!keyId) return;
                const { lang, t } = getApiT();
                btn.disabled = true;
                btn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i>';
                try {
                    const { error } = await client.rpc('revoke_shop_api_key', { p_key_id: keyId });
                    if (error) throw error;
                    haptic('light');
                    window.showToast(t.shop_api_revoked || (lang !== 'ru' ? 'API key revoked' : 'API-ключ отозван'), 'success');
                    await loadShopApiKeys();
                } catch (err) {
                    logError('biz:revokeApiKey', err);
                    window.showToast(window.t('toast_failed_to_revoke_key'), 'error');
                    btn.disabled = false;
                    btn.textContent = t.shop_api_revoke_btn || (lang !== 'ru' ? 'Revoke' : 'Отозвать');
                }
            },
        });

        shopApiKeysList.addEventListener('click', async (e) => {
            const createBtn = e.target.closest('[data-action="create-key"]');
            if (createBtn) {
                haptic('light');
                if (newApiKeyNameInput) {
                    newApiKeyNameInput.focus();
                    try { newApiKeyNameInput.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (_) {}
                }
                return;
            }
            const copyBtn = e.target.closest('[data-action="copy-key"]');
            if (copyBtn && lastCreatedRawApiKey) {
                try {
                    await copyTextToClipboard(lastCreatedRawApiKey);
                    morphCopyButton(copyBtn);
                    haptic('light');
                } catch (_) {}
            }
        });
    }

    return { open: openShopApiModal };
}
