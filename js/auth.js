import { supabase, setSessionOnly } from './supabase-client.js?v=202612301653';
import { mountGoogleGsi } from './google-gsi.js?v=202612301653';
import { checkLoginRateLimit, resetLoginRateLimit, checkPasswordResetRateLimit, clearPasswordResetEmailCooldown, setLoadingButton, resetLoadingButton, isValidEmail, logError, mountTurnstile, executeTurnstileOnDemand, clearTurnstileOnDemand, getResendCooldownLeft, setResendCooldown } from './security.js?v=202612301653';
import { populateDialCodeSelect, wirePhoneInputPair, getDefaultPhoneCountry } from './phone-utils.js?v=202612301653';
import { createSegmentedIndicator, prefersReducedMotion } from './segmented-indicator.js?v=202612301653';
import { attachModalA11y } from './modal-a11y.js?v=202612301653';
import {
    isTelegramMiniApp,
    linkTelegramInMiniApp,
    startTelegramWebLogin,
    pollTelegramWebLogin,
    renderTelegramLoginQr,
} from './telegram-miniapp.js?v=202612301653';

function tr(key, fallback, params) {
    const res = typeof window.t === 'function' ? window.t(key, params) : key;
    if (res && res !== key) return res;
    if (!params || typeof fallback !== 'string') return fallback;
    return fallback.replace(/\{([a-zA-Z0-9_]+)\}/g, (m, k) => (params[k] !== undefined ? String(params[k]) : m));
}

document.addEventListener('DOMContentLoaded', async () => {
    const sanitizeInternalRedirect = (raw) => {
        const value = String(raw || '').trim();
        if (!value || value.includes('\\') || value.startsWith('//')) return '';
        try {
            const parsed = new URL(value, window.location.origin);
            if (parsed.origin !== window.location.origin) return '';
            if (/^\/(login|register|reset-password)(\.html)?$/i.test(parsed.pathname)) return '';
            return `${parsed.pathname}${parsed.search}${parsed.hash}`;
        } catch (_) {
            return '';
        }
    };

    const getSafeRedirect = () => (
        sanitizeInternalRedirect(new URLSearchParams(window.location.search).get('redirect')) || '/dashboard'
    );

    const loginQs = new URLSearchParams(window.location.search);
    const rawRedirectParam = (loginQs.get('redirect') || '').trim();
    const prefillEmailParam = (loginQs.get('email') || '').trim();
    if (rawRedirectParam || prefillEmailParam) {
        const regLink = document.querySelector('.auth-footer a[href="/register"], .auth-footer a[href="register.html"]');
        if (regLink) {
            const rp = new URLSearchParams();
            if (rawRedirectParam) rp.set('redirect', rawRedirectParam);
            if (prefillEmailParam) rp.set('email', prefillEmailParam);
            regLink.href = `/register?${rp.toString()}`;
        }
    }

    if (prefillEmailParam) {
        const loginEmailEl = document.getElementById('email');
        if (loginEmailEl && !loginEmailEl.value) {
            loginEmailEl.value = prefillEmailParam;
        }
    }

    const { data: { session } } = await supabase.auth.getSession();

    if (session) {
        window.location.href = getSafeRedirect();
        return;
    }

    // Surface OAuth cancellation / provider errors returned in URL query or hash
    try {
        const searchParams = new URLSearchParams(window.location.search);
        const hashParams = new URLSearchParams((window.location.hash || '').replace(/^#/, ''));
        const oauthErr = searchParams.get('oauth_error') || searchParams.get('error') || hashParams.get('error');
        if (oauthErr) {
            if (window.i18n?.ready) {
                try { await window.i18n.ready; } catch (_) {}
            }
            const cancelled = oauthErr === 'access_denied';
            showToast(
                cancelled
                    ? tr('toast_google_cancelled', 'Google sign-in was cancelled')
                    : tr('toast_google_failed', 'Google sign-in failed. Please try again.'),
                cancelled ? 'warning' : 'error'
            );
            searchParams.delete('oauth_error');
            searchParams.delete('error');
            searchParams.delete('error_code');
            searchParams.delete('error_description');
            const nextQs = searchParams.toString();
            const cleanUrl = `${window.location.pathname}${nextQs ? `?${nextQs}` : ''}`;
            history.replaceState(null, '', cleanUrl);
        }
    } catch (_) {}

    let loginWidgetId = null;
    mountTurnstile({
        containerId: 'login-turnstile',
        skeletonId: 'login-turnstile-skel',
        sitekey: '0x4AAAAAADxC9yNLOh3uKLe-',
        onRender: (id) => { loginWidgetId = id; },
    });

    const currentLang = (window.getValuonLang ? window.getValuonLang() : 'en');
    const emailGroup = document.getElementById('login-email-group');
    const phoneGroup = document.getElementById('login-phone-group');
    const emailInput = document.getElementById('email');
    const phoneCountryEl = document.getElementById('login-phone-country');
    const phoneInput = document.getElementById('login-phone');
    const rememberCheckbox = document.getElementById('remember');
    const modeSwitchEl = document.querySelector('.auth-mode-switch');
    const modeIndicatorEl = document.getElementById('auth-mode-indicator');
    const modeButtons = document.querySelectorAll('[data-login-mode]');
    const modeIndicator = createSegmentedIndicator(modeSwitchEl, modeIndicatorEl, {
        itemSelector: '[data-login-mode]',
        activeClass: 'active'
    });

    let loginMode = 'email';
    let phonePair = null;

    if (phoneCountryEl && phoneInput) {
        populateDialCodeSelect(phoneCountryEl, currentLang, getDefaultPhoneCountry(null, currentLang));
        if (typeof CustomSelect !== 'undefined') CustomSelect.init(phoneGroup);
        phonePair = wirePhoneInputPair(phoneCountryEl, phoneInput);
    }

    window.addEventListener('lang-changed', (e) => {
        const nextLang = e.detail?.lang || (window.getValuonLang ? window.getValuonLang() : 'en');
        if (phoneCountryEl) {
            const prevCode = phoneCountryEl.value;
            populateDialCodeSelect(phoneCountryEl, nextLang, prevCode || getDefaultPhoneCountry(null, nextLang));
            if (typeof CustomSelect !== 'undefined') CustomSelect.refreshAll();
        }
        modeIndicator.update(true);
    });

    const contactPanelsWrap = document.querySelector('.auth-contact-panels');

    function syncContactPanelsHeight(targetPanel, instant = false) {
        if (!contactPanelsWrap || !targetPanel) return;
        const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const targetH = targetPanel.scrollHeight;
        if (!targetH) return;
        if (instant || reduced) {
            contactPanelsWrap.style.height = '';
            return;
        }
        const currentH = contactPanelsWrap.getBoundingClientRect().height;
        if (Math.abs(currentH - targetH) < 2) return;
        contactPanelsWrap.style.height = `${Math.round(currentH)}px`;
        void contactPanelsWrap.offsetHeight;
        contactPanelsWrap.style.height = `${Math.round(targetH)}px`;
        const cleanup = () => {
            contactPanelsWrap.style.height = '';
            contactPanelsWrap.removeEventListener('transitionend', cleanup);
        };
        contactPanelsWrap.addEventListener('transitionend', cleanup, { once: true });
        setTimeout(cleanup, 280);
    }

    function setLoginMode(mode, { focus = false, instant = false } = {}) {
        loginMode = mode === 'phone' ? 'phone' : 'email';
        const isPhone = loginMode === 'phone';
        modeButtons.forEach((btn) => {
            const isActive = btn.dataset.loginMode === loginMode;
            btn.classList.toggle('active', isActive);
            btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
        });
        modeIndicator.update(instant);
        contactPanelsWrap?.classList.toggle('is-phone', isPhone);
        if (emailGroup) {
            emailGroup.classList.toggle('is-active', !isPhone);
            emailGroup.setAttribute('aria-hidden', String(isPhone));
            emailGroup.inert = isPhone;
        }
        if (phoneGroup) {
            phoneGroup.classList.toggle('is-active', isPhone);
            phoneGroup.setAttribute('aria-hidden', String(!isPhone));
            phoneGroup.inert = !isPhone;
        }
        syncContactPanelsHeight(isPhone ? phoneGroup : emailGroup, instant);
        if (emailInput) emailInput.required = !isPhone;
        if (phoneInput) phoneInput.required = isPhone;
        if (isPhone) {
            phonePair?.syncTrigger();
            if (focus) phoneInput?.focus();
        } else if (focus) {
            emailInput?.focus();
        }
    }

    modeButtons.forEach((btn) => {
        btn.addEventListener('click', () => {
            if (btn.dataset.loginMode === loginMode) return;
            setLoginMode(btn.dataset.loginMode, { focus: true });
        });
    });

    // Restore remembered login (supports both new unified JSON key and legacy email key),
    // but NEVER override an explicit ?email= query param (e.g. from a staff invitation link).
    let restored = false;
    if (prefillEmailParam) {
        setLoginMode('email', { focus: false, instant: true });
        if (emailInput) emailInput.value = prefillEmailParam;
        restored = true;
    } else {
        try {
            const rawSaved = localStorage.getItem('valuon-remember-login');
            if (rawSaved) {
                const parsed = JSON.parse(rawSaved);
                if (parsed?.mode === 'phone' && parsed?.value && phonePair) {
                    setLoginMode('phone', { focus: false, instant: true });
                    phonePair.setFromE164(parsed.value);
                    if (rememberCheckbox) rememberCheckbox.checked = true;
                    restored = true;
                } else if (parsed?.mode === 'email' && parsed?.value && emailInput) {
                    setLoginMode('email', { focus: false, instant: true });
                    emailInput.value = parsed.value;
                    if (rememberCheckbox) rememberCheckbox.checked = true;
                    restored = true;
                }
            }
        } catch (_) { /* ignore malformed storage */ }
    }

    if (!restored) {
        modeIndicator.update(true);
    }

    if (!restored) {
        const savedEmail = localStorage.getItem('valuon-remember-email');
        if (savedEmail && emailInput) {
            emailInput.value = savedEmail;
            if (rememberCheckbox) rememberCheckbox.checked = true;
        }
    }

    const toggleBtn = document.querySelector('.toggle-password');
    const passwordInput = document.getElementById('password');
    if (toggleBtn && passwordInput) {
        toggleBtn.addEventListener('click', () => {
            const type = passwordInput.getAttribute('type') === 'password' ? 'text' : 'password';
            passwordInput.setAttribute('type', type);
            const icon = toggleBtn.querySelector('i, svg');
            if (icon && icon.tagName === 'I') {
                icon.className = type === 'password' ? 'fa-regular fa-eye' : 'fa-regular fa-eye-slash';
            } else if (icon) {
                const fresh = document.createElement('i');
                fresh.className = type === 'password' ? 'fa-regular fa-eye' : 'fa-regular fa-eye-slash';
                icon.replaceWith(fresh);
                if (window.ValuonIcons && typeof window.ValuonIcons.hydrate === 'function') {
                    window.ValuonIcons.hydrate(toggleBtn);
                }
            }
            toggleBtn.classList.remove('is-toggling');
            void toggleBtn.offsetWidth;
            toggleBtn.classList.add('is-toggling');
            setTimeout(() => toggleBtn.classList.remove('is-toggling'), 260);
        });
    }

    const loginForm = document.getElementById('login-form');
    if (loginForm) {
        let isLoggingIn = false;
        loginForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (isLoggingIn) return;
            const btn = loginForm.querySelector('button[type="submit"]');
            const password = document.getElementById('password').value;
            const rememberMe = document.getElementById('remember')?.checked;
            const originalText = btn.innerHTML;
            const lang = (window.getValuonLang ? window.getValuonLang() : 'en');

            let email = '';
            let normalizedPhone = '';
            let rateLimitKey = '';

            if (loginMode === 'phone') {
                const hasPhone = phonePair ? phonePair.hasInput() : Boolean(phoneInput?.value.trim());
                if (!hasPhone && !password) {
                    showToast(tr('toast_enter_phone_and_pass', 'Enter your phone number and password'), 'warning');
                    phoneInput?.focus();
                    return;
                }
                if (!hasPhone) {
                    showToast(tr('toast_enter_phone', 'Enter your phone number'), 'warning');
                    phoneInput?.focus();
                    return;
                }
                normalizedPhone = phonePair ? phonePair.getNormalized() : null;
                if (!normalizedPhone) {
                    showToast(tr('toast_invalid_phone', 'Enter a valid phone number'), 'warning');
                    phoneInput?.focus();
                    return;
                }
                if (!password) {
                    showToast(tr('toast_enter_password', 'Enter your password'), 'warning');
                    passwordInput?.focus();
                    return;
                }
                rateLimitKey = normalizedPhone;
            } else {
                email = emailInput.value.trim();
                if (!email && !password) {
                    showToast(tr('toast_enter_email_and_pass', 'Enter your email and password'), 'warning');
                    emailInput?.focus();
                    return;
                }
                if (!email) {
                    showToast(tr('toast_enter_email', 'Enter your email'), 'warning');
                    emailInput?.focus();
                    return;
                }
                if (!isValidEmail(email)) {
                    showToast(tr('toast_invalid_email', 'Enter a valid email'), 'warning');
                    emailInput?.focus();
                    return;
                }
                if (!password) {
                    showToast(tr('toast_enter_password', 'Enter your password'), 'warning');
                    passwordInput?.focus();
                    return;
                }
                rateLimitKey = email;
            }

            const captchaToken = (typeof turnstile !== 'undefined' && loginWidgetId !== null)
                ? turnstile.getResponse(loginWidgetId)
                : null;
            if (!captchaToken) {
                showToast(tr('toast_complete_captcha', 'Please complete the captcha'), 'warning');
                return;
            }

            const rateLimitCheck = checkLoginRateLimit(rateLimitKey, lang);
            if (!rateLimitCheck.allowed) {
                showToast(tr('toast_rate_limit_login', 'Too many login attempts. Try again in {time}', { time: rateLimitCheck.resetIn }));
                return;
            }

            isLoggingIn = true;
            try {
                setLoadingButton(btn);

                setSessionOnly(!rememberMe);
                const client = supabase;
                let activeSession = null;

                if (loginMode === 'phone') {
                    const { data, error } = await client.functions.invoke('phone-login', {
                        body: {
                            phone: normalizedPhone,
                            password,
                            captchaToken
                        }
                    });

                    if (error || !data?.session?.access_token || !data?.session?.refresh_token) {
                        throw error || new Error('Invalid credentials');
                    }

                    const { data: sessionData, error: sessionErr } = await client.auth.setSession({
                        access_token: data.session.access_token,
                        refresh_token: data.session.refresh_token
                    });
                    if (sessionErr) throw sessionErr;
                    activeSession = sessionData?.session || data.session;
                } else {
                    const { data, error } = await client.auth.signInWithPassword({
                        email,
                        password,
                        options: { captchaToken }
                    });

                    if (error) throw error;
                    activeSession = data.session;
                }

                if (!activeSession) {
                    throw new Error('No active session returned');
                }

                resetLoginRateLimit(rateLimitKey);

                if (loginMode === 'phone') {
                    if (rememberMe) {
                        localStorage.setItem('valuon-remember-login', JSON.stringify({ mode: 'phone', value: normalizedPhone }));
                    } else {
                        localStorage.removeItem('valuon-remember-login');
                        localStorage.removeItem('valuon-remember-email');
                    }
                } else {
                    if (rememberMe) {
                        localStorage.setItem('valuon-remember-email', email);
                        localStorage.setItem('valuon-remember-login', JSON.stringify({ mode: 'email', value: email }));
                    } else {
                        localStorage.removeItem('valuon-remember-email');
                        localStorage.removeItem('valuon-remember-login');
                    }
                }

                // If signed in inside Telegram Mini App, automatically bind telegram_chat_id for 1-click auth next time
                await linkTelegramInMiniApp(supabase).catch(() => {});

                const reduced = prefersReducedMotion();
                btn.innerHTML = `<i class="fa-solid fa-circle-check" style="font-size:1.25rem;${reduced ? '' : 'animation:checkPop 0.25s cubic-bezier(0.34,1.56,0.64,1) both;'}color:var(--success);"></i>`;
                if (!reduced) {
                    await new Promise(r => setTimeout(r, 180));
                }
                window.location.href = getSafeRedirect();
            } catch (err) {
                setSessionOnly(false);
                logError('auth:login', err);
                const errMsgLower = String(err?.message || '').toLowerCase();
                let fnErrCode = '';
                try {
                    const body = await err?.context?.json?.();
                    if (body?.error) fnErrCode = String(body.error).toLowerCase();
                } catch (_) { /* non-JSON body */ }
                const errCode = String(err?.code || fnErrCode || '').toLowerCase();
                const errStatus = Number(err?.status || err?.context?.status || 0);
                const resendBox = document.getElementById('resend-confirm-box');
                if (resendBox) resendBox.classList.add('hidden');

                let msg;
                if (!navigator.onLine || errMsgLower.includes('failed to fetch') || errMsgLower.includes('networkerror') || errMsgLower.includes('load failed')) {
                    msg = tr('toast_network_error', 'Network error. Check your internet connection and try again.');
                } else if (errStatus === 429 || errCode === 'over_request_rate_limit' || errCode === 'rate_limited' || errMsgLower.includes('too many requests') || errMsgLower.includes('rate limit')) {
                    msg = tr('toast_rate_limit_wait', 'Too many login attempts. Please wait a moment and try again.');
                } else if (errCode === 'captcha_failed' || errMsgLower.includes('captcha') || errMsgLower.includes('turnstile')) {
                    msg = tr('toast_captcha_expired', 'Security check expired. Please try signing in again.');
                } else if (loginMode === 'email' && (errCode === 'email_not_confirmed' || errMsgLower.includes('email not confirmed'))) {
                    msg = tr('toast_email_not_confirmed', 'Email is not confirmed. Check your inbox or resend the confirmation email.');
                    if (resendBox && email) {
                        const resendText = document.getElementById('resend-confirm-text');
                        const resendBtn = document.getElementById('resend-confirm-btn');
                        if (resendText) {
                            resendText.textContent = tr('resend_confirm_prompt', "Didn't receive the confirmation email for {email}?", { email });
                        }
                        if (resendBtn) {
                            resendBtn.textContent = tr('resend_confirm_btn', 'Resend confirmation email');
                            resendBtn.dataset.email = email;
                            resendBtn.disabled = false;
                        }
                        resendBox.classList.remove('hidden');
                    }
                } else {
                    msg = loginMode === 'phone'
                        ? tr('toast_invalid_phone_or_pass', 'Invalid phone number or password')
                        : tr('toast_invalid_email_or_pass', 'Invalid email or password');
                }
                showToast(msg);
                isLoggingIn = false;
                resetLoadingButton(btn, originalText);
                if (typeof turnstile !== 'undefined' && loginWidgetId !== null) turnstile.reset(loginWidgetId);
            }
        });

        const resendConfirmBtn = document.getElementById('resend-confirm-btn');
        if (resendConfirmBtn) {
            let loginResendTimer = null;
            let loginResendEmail = '';

            const renderLoginResendCooldown = () => {
                const left = getResendCooldownLeft(loginResendEmail);
                if (left <= 0) {
                    if (loginResendTimer) {
                        clearInterval(loginResendTimer);
                        loginResendTimer = null;
                    }
                    resendConfirmBtn.disabled = false;
                    resendConfirmBtn.textContent = tr('resend_confirm_btn', 'Resend confirmation email');
                    return;
                }
                resendConfirmBtn.disabled = true;
                resendConfirmBtn.textContent = tr('resend_cooldown', 'Resend in {seconds}s', { seconds: left });
            };

            const startLoginResendCooldown = (targetEmail, seconds) => {
                loginResendEmail = targetEmail;
                if (seconds > 0) setResendCooldown(targetEmail, seconds);
                renderLoginResendCooldown();
                if (loginResendTimer) clearInterval(loginResendTimer);
                if (getResendCooldownLeft(targetEmail) > 0) {
                    loginResendTimer = setInterval(renderLoginResendCooldown, 1000);
                }
            };

            window.addEventListener('lang-changed', () => {
                if (loginResendEmail && getResendCooldownLeft(loginResendEmail) > 0) {
                    renderLoginResendCooldown();
                }
            });

            resendConfirmBtn.addEventListener('click', async () => {
                const targetEmail = resendConfirmBtn.dataset.email || emailInput?.value.trim();
                if (!targetEmail) return;
                if (getResendCooldownLeft(targetEmail) > 0) {
                    startLoginResendCooldown(targetEmail, 0);
                    return;
                }
                resendConfirmBtn.disabled = true;
                const prevText = resendConfirmBtn.textContent;
                resendConfirmBtn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i>';
                try {
                    const captchaToken = await executeTurnstileOnDemand({
                        containerId: 'login-resend-turnstile',
                        sitekey: '0x4AAAAAADxC9yNLOh3uKLe-',
                    });
                    const { error: resendErr } = await supabase.auth.resend({
                        type: 'signup',
                        email: targetEmail,
                        options: { captchaToken },
                    });
                    if (resendErr) throw resendErr;
                    showToast(
                        tr('toast_resend_confirm_sent', 'Confirmation email resent!'),
                        'success'
                    );
                    startLoginResendCooldown(targetEmail, 60);
                } catch (resendErr) {
                    logError('auth:resendConfirm', resendErr);
                    const isCaptchaErr = resendErr?.message?.startsWith('turnstile_');
                    showToast(
                        isCaptchaErr
                            ? tr('toast_captcha_failed', 'Security check failed. Please try again.')
                            : tr('toast_resend_email_failed', 'Failed to resend email. Try again later.'),
                        'error'
                    );
                    resendConfirmBtn.disabled = false;
                    resendConfirmBtn.textContent = prevText;
                } finally {
                    clearTurnstileOnDemand('login-resend-turnstile');
                }
            });
        }
    }

    const forgotLink = document.querySelector('.forgot-link');
    const forgotModal = document.getElementById('forgot-modal');
    const forgotClose = forgotModal?.querySelector('.forgot-close');
    const forgotForm = document.getElementById('forgot-form');
    const forgotEmailInput = document.getElementById('forgot-email');
    const forgotPhoneHint = document.getElementById('forgot-phone-hint');
    const stepEmail = document.getElementById('forgot-step-email');
    const stepSuccess = document.getElementById('forgot-step-success');
    const forgotSuccessDescEl = document.getElementById('forgot-success-desc');
    const forgotRegisterLink = document.getElementById('forgot-register-link');
    const backToLoginBtn = forgotModal?.querySelector('.forgot-back-login');

    let forgotWidgetId = null;
    let lastForgotEmail = '';

    function renderForgotSuccessDesc() {
        if (!forgotSuccessDescEl || !lastForgotEmail) return;
        forgotSuccessDescEl.textContent = tr(
            'forgot_success_desc_email',
            "If an account with {email} is registered in Valuon, we've sent a password reset link (valid for 1 hour). Didn't receive it? Check Spam or make sure you've already created an account.",
            { email: lastForgotEmail }
        );
    }

    function updateForgotRegisterLink(email) {
        if (!forgotRegisterLink) return;
        const params = new URLSearchParams();
        if (email) params.set('email', email);
        const safeRedirect = sanitizeInternalRedirect(new URLSearchParams(window.location.search).get('redirect'));
        if (safeRedirect) params.set('redirect', safeRedirect);
        const q = params.toString();
        forgotRegisterLink.setAttribute('href', `/register${q ? `?${q}` : ''}`);
    }

    window.addEventListener('lang-changed', () => {
        if (lastForgotEmail && stepSuccess && !stepSuccess.classList.contains('hidden')) {
            renderForgotSuccessDesc();
        }
    });

    function openForgotModal() {
        if (!forgotModal) return;

        const mainEmail = loginMode === 'email'
            ? (emailInput?.value.trim() || '')
            : (localStorage.getItem('valuon-remember-email') || '');
        if (mainEmail && forgotEmailInput) {
            forgotEmailInput.value = mainEmail;
        }

        if (forgotPhoneHint) {
            forgotPhoneHint.classList.toggle('hidden', loginMode !== 'phone');
        }

        stepEmail?.classList.remove('hidden');
        stepSuccess?.classList.add('hidden');

        forgotModal.classList.add('active');
        document.documentElement.classList.add('modal-open');

        // Рендерим виджет только сейчас, когда контейнер уже видим —
        // Turnstile не умеет авто-рендериться в display:none элементах.
        if (forgotWidgetId === null && !forgotModal.dataset.turnstileMounted) {
            forgotModal.dataset.turnstileMounted = '1';
            mountTurnstile({
                containerId: 'forgot-turnstile',
                skeletonId: 'forgot-turnstile-skel',
                sitekey: '0x4AAAAAADxC9yNLOh3uKLe-',
                shouldRender: () => forgotModal.classList.contains('active'),
                onAbort: () => { delete forgotModal.dataset.turnstileMounted; },
                onRender: (id) => { forgotWidgetId = id; },
            });
        }
    }

    if (forgotModal) {
        const themeObserver = new MutationObserver(() => {
            if (forgotWidgetId === null) return;
            try {
                if (typeof turnstile !== 'undefined') turnstile.remove(forgotWidgetId);
            } catch (_) { /* ignore */ }
            forgotWidgetId = null;
            delete forgotModal.dataset.turnstileMounted;
            if (forgotModal.classList.contains('active')) {
                forgotModal.dataset.turnstileMounted = '1';
                mountTurnstile({
                    containerId: 'forgot-turnstile',
                    skeletonId: 'forgot-turnstile-skel',
                    sitekey: '0x4AAAAAADxC9yNLOh3uKLe-',
                    shouldRender: () => forgotModal.classList.contains('active'),
                    onAbort: () => { delete forgotModal.dataset.turnstileMounted; },
                    onRender: (id) => { forgotWidgetId = id; },
                });
            }
        });
        themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    }

    function closeForgotModal() {
        if (forgotModal?.classList.contains('closing')) return;
        forgotModal?.classList.add('closing');
        forgotModal?.classList.remove('active');
        document.documentElement.classList.remove('modal-open');
        const delay = prefersReducedMotion() ? 0 : 350;
        setTimeout(() => {
            forgotModal?.classList.remove('closing');
        }, delay);
    }

    if (forgotLink) {
        forgotLink.addEventListener('click', (e) => {
            e.preventDefault();
            openForgotModal();
        });
    }

    if (forgotClose) {
        forgotClose.addEventListener('click', closeForgotModal);
    }

    if (forgotModal) {
        attachModalA11y(forgotModal, { mode: 'active', onClose: closeForgotModal });
        forgotModal.addEventListener('click', (e) => {
            if (e.target === forgotModal) closeForgotModal();
        });
    }

    if (backToLoginBtn) {
        backToLoginBtn.addEventListener('click', closeForgotModal);
    }

    // Автооткрытие модалки восстановления, если пришли сюда с reset-password.html
    // после протухшей ссылки (см. кнопку "Запросить новую ссылку", ?forgot=1).
    // Выполняется ПОСЛЕ attachModalA11y, чтобы сработал MutationObserver (focus trap + Escape).
    if (new URLSearchParams(window.location.search).get('forgot') === '1') {
        const returnFocusTarget = (forgotLink && forgotLink.offsetParent !== null)
            ? forgotLink
            : ((emailInput && emailInput.offsetParent !== null)
                ? emailInput
                : document.querySelector('#login-form input:not([type="hidden"]), #login-form button[type="submit"]'));
        returnFocusTarget?.focus({ preventScroll: true });
        openForgotModal();
        // Убираем только параметр forgot, сохраняя остальные (например, redirect)
        const nextParams = new URLSearchParams(window.location.search);
        nextParams.delete('forgot');
        const nextQuery = nextParams.toString();
        window.history.replaceState(
            {},
            '',
            window.location.pathname + (nextQuery ? `?${nextQuery}` : '') + window.location.hash
        );
    }

    if (forgotForm) {
        let isForgotSubmitting = false;
        forgotForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (isForgotSubmitting) return;
            const btn = forgotForm.querySelector('button[type="submit"]');
            const email = forgotEmailInput?.value.trim();
            const originalText = btn.innerHTML;

            if (!email) {
                showToast(tr('toast_enter_email', 'Enter your email'));
                return;
            }

            if (!isValidEmail(email)) {
                showToast(tr('toast_invalid_email', 'Enter a valid email'));
                return;
            }

            const captchaToken = (typeof turnstile !== 'undefined' && forgotWidgetId !== null)
                ? turnstile.getResponse(forgotWidgetId)
                : null;
            if (!captchaToken) {
                showToast(tr('toast_complete_captcha', 'Please complete the captcha'), 'warning');
                return;
            }

            const rlLang = (window.getValuonLang ? window.getValuonLang() : 'en');
            const rateLimitCheck = checkPasswordResetRateLimit(email, rlLang);
            if (!rateLimitCheck.allowed) {
                showToast(tr('toast_rate_limit_generic', 'Too many attempts. Try again in {time}', { time: rateLimitCheck.resetIn }), 'warning');
                return;
            }

            isForgotSubmitting = true;
            try {
                setLoadingButton(btn);
                setSessionOnly(false);

                const isLocalHost = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
                const resetPath = isLocalHost ? '/reset-password.html' : '/reset-password';
                const resetUrl = new URL(`${window.location.origin}${resetPath}`);
                const safeResetRedirect = sanitizeInternalRedirect(new URLSearchParams(window.location.search).get('redirect'));
                if (safeResetRedirect) {
                    resetUrl.searchParams.set('redirect', safeResetRedirect);
                }

                const { data, error } = await supabase.functions.invoke('request-password-reset', {
                    body: {
                        email,
                        redirectTo: resetUrl.toString(),
                        captchaToken,
                    },
                });

                let fnErrorCode = data?.error || null;
                if (error) {
                    try {
                        const errBody = await error.context?.json?.();
                        if (errBody?.error) fnErrorCode = errBody.error;
                    } catch (_) { /* ignore non-JSON body */ }
                }

                if (fnErrorCode === 'rate_limited') {
                    showToast(tr('toast_rate_limit_minute', 'Too many attempts. Please try again in a minute'), 'warning');
                    return;
                }
                if (fnErrorCode === 'captcha_failed') {
                    clearPasswordResetEmailCooldown(email);
                    showToast(tr('toast_captcha_failed', 'Security check failed. Please try again.'), 'warning');
                    return;
                }
                if (error || fnErrorCode) {
                    throw error || new Error(fnErrorCode);
                }

                lastForgotEmail = email;
                renderForgotSuccessDesc();
                updateForgotRegisterLink(email);

                stepEmail?.classList.add('hidden');
                stepSuccess?.classList.remove('hidden');

            } catch (err) {
                clearPasswordResetEmailCooldown(email);
                logError('auth:forgotPassword', err);
                showToast(tr('toast_forgot_send_failed', 'Failed to send. Check email and try again.'));
            } finally {
                isForgotSubmitting = false;
                if (typeof turnstile !== 'undefined' && forgotWidgetId !== null) turnstile.reset(forgotWidgetId);
                resetLoadingButton(btn, originalText);
            }
        });
    }

    const googleOAuthBtn = document.getElementById('google-oauth-btn');
    const googleGsiSlot = document.getElementById('google-gsi-slot');
    if (googleOAuthBtn && isTelegramMiniApp()) {
        // Google OAuth rejects Telegram's embedded WebView with 403 disallowed_useragent
        googleOAuthBtn.classList.add('hidden');
        googleGsiSlot?.classList.add('hidden');
        document.querySelector('.auth-divider')?.classList.add('hidden');
    } else if (googleOAuthBtn) {
        mountGoogleGsi({
            slotEl: googleGsiSlot,
            fallbackBtn: googleOAuthBtn,
            supabase,
            getRedirectUrl: getSafeRedirect,
            setSessionOnly,
            onError: (err) => {
                logError('auth:googleGsi', err);
                showToast(tr('toast_oauth_failed', 'Could not start Google sign-in. Please try again.'));
            },
        });
        googleOAuthBtn.addEventListener('click', async () => {
            if (googleOAuthBtn.disabled) return;
            const origHtml = googleOAuthBtn.innerHTML;
            googleOAuthBtn.disabled = true;
            googleOAuthBtn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i>';
            try {
                setSessionOnly(false);
                const targetUrl = new URL(getSafeRedirect(), window.location.href);
                if (targetUrl.hash && /^#view-/i.test(targetUrl.hash)) {
                    try { sessionStorage.setItem('dashboard-view', targetUrl.hash.slice(1)); } catch (_) {}
                    targetUrl.hash = '';
                }
                const { error } = await supabase.auth.signInWithOAuth({
                    provider: 'google',
                    options: { redirectTo: targetUrl.href },
                });
                if (error) throw error;
            } catch (err) {
                logError('auth:googleOAuth', err);
                showToast(
                    tr('toast_google_failed', 'Google sign-in failed. Please try again.'),
                    'error'
                );
                googleOAuthBtn.disabled = false;
                googleOAuthBtn.innerHTML = origHtml;
            }
        });
    }

    // === Website "Continue with Telegram" via @Valuonbot deep-link + polling ===
    const tgWebBtn = document.getElementById('telegram-oauth-btn');
    const tgWebPanel = document.getElementById('tg-web-login-panel');
    const tgWebQrWrap = document.getElementById('tg-web-qr-wrap');
    const tgWebOpenLink = document.getElementById('tg-web-open-link');
    const tgWebCancelBtn = document.getElementById('tg-web-cancel-btn');
    let tgPollTimer = null;

    const stopTgWebLogin = () => {
        if (tgPollTimer) {
            clearInterval(tgPollTimer);
            tgPollTimer = null;
        }
        tgWebPanel?.classList.add('hidden');
        if (tgWebQrWrap) {
            tgWebQrWrap.classList.add('hidden');
            tgWebQrWrap.innerHTML = '';
        }
        if (tgWebBtn) tgWebBtn.disabled = false;
    };

    tgWebCancelBtn?.addEventListener('click', stopTgWebLogin);

    if (tgWebBtn && isTelegramMiniApp()) {
        tgWebBtn.classList.add('hidden');
    } else if (tgWebBtn) {
        tgWebBtn.addEventListener('click', async () => {
            if (tgWebBtn.disabled) return;
            const origHtml = tgWebBtn.innerHTML;
            tgWebBtn.disabled = true;
            tgWebBtn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i>';
            try {
                setSessionOnly(false);
                const lang = window.getValuonLang ? window.getValuonLang() : 'en';
                const started = await startTelegramWebLogin(lang);
                if (tgWebOpenLink) tgWebOpenLink.href = started.bot_url;
                tgWebPanel?.classList.remove('hidden');
                renderTelegramLoginQr(tgWebQrWrap, started.bot_url);
                tgWebBtn.innerHTML = origHtml;

                try { window.open(started.bot_url, '_blank', 'noopener,noreferrer'); } catch (_) {}

                let pollInFlight = false;
                let pollTicks = 0;
                tgPollTimer = setInterval(async () => {
                    if (pollInFlight) return;
                    if (++pollTicks > 160) {
                        stopTgWebLogin();
                        showToast(tr('tg_web_expired', 'Telegram login link expired. Please try again.'), 'warning');
                        return;
                    }
                    pollInFlight = true;
                    try {
                        const res = await pollTelegramWebLogin(started.token, started.poll_secret);
                        if (res?.status === 'approved' && res.token_hash) {
                            stopTgWebLogin();
                            const { data: otpData, error: otpErr } = await supabase.auth.verifyOtp({
                                token_hash: res.token_hash,
                                type: 'magiclink',
                            });
                            if (otpErr || !otpData?.session) {
                                showToast(tr('tg_web_failed', 'Telegram sign-in failed. Please try again.'), 'error');
                                return;
                            }
                            const target = getSafeRedirect();
                            const finalUrl = (res.bound_count > 0 && target === '/dashboard')
                                ? '/dashboard#view-receipts'
                                : target;
                            window.location.href = finalUrl;
                        } else if (res?.status === 'not_linked') {
                            stopTgWebLogin();
                            const curLang = window.getValuonLang ? window.getValuonLang() : 'en';
                            showToast(
                                curLang === 'ru'
                                    ? 'Этот Telegram ещё не привязан к аккаунту Valuon. Войдите по email и привяжите Telegram в настройках.'
                                    : 'This Telegram is not linked to a Valuon account yet. Sign in with email and link Telegram in Settings.',
                                'warning'
                            );
                        } else if (res?.status === 'cancelled') {
                            stopTgWebLogin();
                            showToast(tr('tg_web_cancelled', 'Telegram sign-in was cancelled'), 'warning');
                        } else if (res?.status === 'expired') {
                            stopTgWebLogin();
                            showToast(tr('tg_web_expired', 'Telegram login link expired. Please try again.'), 'warning');
                        }
                    } finally {
                        pollInFlight = false;
                    }
                }, 2000);
            } catch (err) {
                logError('auth:tgWebLogin', err);
                showToast(tr('tg_web_failed', 'Telegram sign-in failed. Please try again.'), 'error');
                tgWebBtn.disabled = false;
                tgWebBtn.innerHTML = origHtml;
            }
        });
    }
});