import { supabase, setSessionOnly } from './supabase-client.js?v=202612251943';
import { mountGoogleGsi } from './google-gsi.js?v=202612251943';
import { checkSignupRateLimit, isValidEmail, logError, mountTurnstile, executeTurnstileOnDemand, clearTurnstileOnDemand, getResendCooldownLeft, setResendCooldown } from './security.js?v=202612251943';
import { initPasswordStrength, checkPasswordStrength, initPasswordMatch } from './password-strength.js?v=202612251943';
import { getAuthSession } from './dashboard-auth.js?v=202612251943';
import { prefersReducedMotion } from './segmented-indicator.js?v=202612251943';
import { haptic } from './ui-effects.js?v=202612251943';
import {
    linkTelegramInMiniApp,
} from './telegram-miniapp.js?v=202612251943';

const getLang = () => (window.getValuonLang ? window.getValuonLang() : 'en');

function tr(key, fallback, params) {
    const res = typeof window.t === 'function' ? window.t(key, params) : key;
    if (res && res !== key) return res;
    if (!params || typeof fallback !== 'string') return fallback;
    return fallback.replace(/\{([a-zA-Z0-9_]+)\}/g, (m, k) => (params[k] !== undefined ? String(params[k]) : m));
}

function getSafeRedirect() {
    const raw = (new URLSearchParams(window.location.search).get('redirect') || '').trim();
    if (!raw || raw.includes('\\') || raw.startsWith('//')) return '/dashboard';
    try {
        const parsed = new URL(raw, window.location.origin);
        if (parsed.origin !== window.location.origin) return '/dashboard';
        if (/^\/(login|register)(\.html)?$/i.test(parsed.pathname)) return '/dashboard';
        return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch (_) {
        return '/dashboard';
    }
}

function parseLocalIsoDate(iso) {
    if (typeof iso !== 'string') return null;
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(year, month - 1, day);
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
        return null;
    }
    return date;
}

function localizedError(message) {
    const err = new Error(message);
    err.isLocalized = true;
    return err;
}

function formatSignupError(err) {
    if (err?.isLocalized && err.message) return err.message;
    const code = String(err?.code || '').toLowerCase();
    const msg = String(err?.message || '').toLowerCase();

    if (code === 'user_already_exists' || msg.includes('user already registered') || msg.includes('already been registered')) {
        return tr('toast_email_already_registered', 'This email is already registered');
    }
    if (code === 'email_address_invalid' || msg.includes('unable to validate email') || msg.includes('invalid format') || msg.includes('is invalid')) {
        return tr('toast_invalid_email', 'Enter a valid email');
    }
    if (code === 'weak_password' || msg.includes('password should be') || msg.includes('known to be weak')) {
        return tr('toast_password_requirements', 'Password does not meet security requirements');
    }
    if (code === 'over_email_send_rate_limit' || err?.status === 429 || msg.includes('rate limit') || msg.includes('only request this after')) {
        return tr('toast_rate_limit_minute', 'Too many attempts. Please try again in a minute');
    }
    if (msg.includes('captcha')) {
        return tr('toast_captcha_failed', 'Security check failed. Please try again.');
    }
    if (code === 'signup_disabled' || msg.includes('signups not allowed')) {
        return tr('toast_signup_disabled', 'Signups are temporarily unavailable');
    }
    if (msg.includes('failed to fetch') || msg.includes('networkerror') || msg.includes('load failed')) {
        return tr('toast_network_error', 'Network error. Check your internet connection and try again.');
    }
    return tr('toast_register_error', 'Registration error. Please try again later');
}

const currencyInitEl = document.getElementById('currency');
if (currencyInitEl && typeof window.renderCurrencyOptions === 'function') {
    window.renderCurrencyOptions(currencyInitEl, getLang());
    if (!currencyInitEl.value) currencyInitEl.value = 'EUR';
}

window.addEventListener('lang-changed', (e) => {
    const nextLang = e.detail?.lang || getLang();
    const curEl = document.getElementById('currency');
    if (curEl && typeof window.renderCurrencyOptions === 'function') {
        window.renderCurrencyOptions(curEl, nextLang);
    }
    if (typeof CustomSelect !== 'undefined') CustomSelect.refreshAll();
    if (typeof CustomDatePicker !== 'undefined') CustomDatePicker.refreshAll();
});

let registerWidgetId = null;

document.addEventListener('DOMContentLoaded', async () => {
    const searchParams = new URLSearchParams(window.location.search);
    const rawRedirectParam = (searchParams.get('redirect') || '').trim();
    if (rawRedirectParam) {
        const loginLink = document.querySelector('.auth-footer a[href="/login"], .auth-footer a[href="login.html"]');
        if (loginLink) {
            loginLink.href = `/login?redirect=${encodeURIComponent(rawRedirectParam)}`;
        }
    }
    const prefillEmail = (searchParams.get('email') || '').trim();
    if (prefillEmail && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(prefillEmail)) {
        const emailInput = document.getElementById('email');
        if (emailInput && !emailInput.value) emailInput.value = prefillEmail;
    }

    let { session } = await getAuthSession();
    if (session) {
        window.location.href = getSafeRedirect();
        return;
    }

    let turnstileMounted = false;
    const ensureRegisterTurnstileMounted = () => {
        if (turnstileMounted) return;
        turnstileMounted = true;
        mountTurnstile({
            containerId: 'register-turnstile',
            skeletonId: 'register-turnstile-skel',
            sitekey: '0x4AAAAAADxC9yNLOh3uKLe-',
            onRender: (id) => { registerWidgetId = id; },
        });
    };

    initPasswordStrength('password', { getLang });
    initPasswordMatch('password', 'confirm-password', { getLang });

    const setupPasswordToggle = (btnClass, inputId) => {
        const toggleBtn = document.querySelector(btnClass);
        const passwordInput = document.getElementById(inputId);
        if (toggleBtn && passwordInput) {
            toggleBtn.addEventListener('click', () => {
                const type = passwordInput.getAttribute('type') === 'password' ? 'text' : 'password';
                passwordInput.setAttribute('type', type);
                const icon = toggleBtn.querySelector('i');
                icon.className = type === 'password' ? 'fa-regular fa-eye' : 'fa-regular fa-eye-slash';
                icon.classList.add('anim-pop');
                setTimeout(() => icon.classList.remove('anim-pop'), 300);
            });
        }
    };

    setupPasswordToggle('.toggle-password', 'password');
    setupPasswordToggle('.toggle-password-confirm', 'confirm-password');

    function scrollToField(el) {
        if (!el) return;
        const reduced = prefersReducedMotion();
        const wrap = el.closest('.input-group') || el.closest('.form-options') || el.parentNode;
        const target = wrap || el;
        target.scrollIntoView({
            behavior: reduced ? 'auto' : 'smooth',
            block: 'center',
        });
        if (wrap && !reduced) {
            wrap.classList.remove('shake');
            void wrap.offsetWidth;
            wrap.classList.add('shake');
            setTimeout(function () { wrap.classList.remove('shake'); }, 400);
        }
        haptic('warning');
        const focusTarget = (el._cdpInput instanceof HTMLElement && el._cdpInput)
            || (el.tagName === 'SELECT' && wrap?.querySelector('.custom-select-trigger'))
            || (el.tabIndex === -1 && wrap?.querySelector('.custom-datepicker-input, .custom-select-trigger'))
            || el;
        focusTarget.focus({ preventScroll: true });
    }

    const registerForm = document.getElementById('register-form');
    if (registerForm) {
        let isRegisterSubmitting = false;
        let currentRegStep = 1;
        const step1Panel = document.getElementById('reg-step-1');
        const step2Panel = document.getElementById('reg-step-2');
        const oauthBlock = document.getElementById('reg-oauth-block');
        const stepperEl = document.getElementById('register-stepper');
        const step1Ind = stepperEl?.querySelector('[data-step-indicator="1"]');
        const step2Ind = stepperEl?.querySelector('[data-step-indicator="2"]');
        const nextBtn = document.getElementById('reg-next-btn');
        const backBtn = document.getElementById('reg-back-btn');
        const skipBtn = document.getElementById('reg-skip-btn');

        function goToRegStep(step) {
            const targetStep = step === 2 ? 2 : 1;
            const prevStep = currentRegStep;
            const changed = targetStep !== prevStep;
            currentRegStep = targetStep;
            const isStep2 = currentRegStep === 2;
            const reduced = prefersReducedMotion();

            step1Panel?.classList.remove('reg-step-enter-next', 'reg-step-enter-prev');
            step2Panel?.classList.remove('reg-step-enter-next', 'reg-step-enter-prev');

            step1Panel?.classList.toggle('hidden', isStep2);
            step2Panel?.classList.toggle('hidden', !isStep2);

            if (oauthBlock) {
                oauthBlock.classList.toggle('is-collapsed', isStep2);
                oauthBlock.setAttribute('aria-hidden', String(isStep2));
                oauthBlock.inert = isStep2;
            }

            if (changed && !reduced) {
                const incoming = isStep2 ? step2Panel : step1Panel;
                if (incoming) {
                    void incoming.offsetWidth;
                    incoming.classList.add(isStep2 ? 'reg-step-enter-next' : 'reg-step-enter-prev');
                }
            }
            if (changed) haptic('light');

            stepperEl?.classList.toggle('is-step-2', isStep2);
            if (step1Ind) {
                step1Ind.classList.toggle('is-active', !isStep2);
                step1Ind.classList.toggle('is-done', isStep2);
                if (!isStep2) step1Ind.setAttribute('aria-current', 'step');
                else step1Ind.removeAttribute('aria-current');
            }
            if (step2Ind) {
                step2Ind.classList.toggle('is-active', isStep2);
                if (isStep2) step2Ind.setAttribute('aria-current', 'step');
                else step2Ind.removeAttribute('aria-current');
            }

            if (isStep2) {
                ensureRegisterTurnstileMounted();
                if (typeof CustomSelect !== 'undefined') CustomSelect.refreshAll();
                if (typeof CustomDatePicker !== 'undefined') CustomDatePicker.refreshAll();
                setTimeout(() => document.getElementById('first-name')?.focus(), reduced ? 0 : 120);
            } else {
                setTimeout(() => document.getElementById('email')?.focus(), reduced ? 0 : 120);
            }
        }

        function validateStep1() {
            let firstErr = null;
            const check = (cond, msg, el) => {
                if (cond) {
                    if (!firstErr) { firstErr = msg; scrollToField(el); }
                    return true;
                }
                return false;
            };
            const emailEl = document.getElementById('email');
            const passwordEl = document.getElementById('password');
            const confirmEl = document.getElementById('confirm-password');
            const termsEl = document.getElementById('terms');

            const email = emailEl.value.trim().toLowerCase();
            const password = passwordEl.value;
            const confirmPassword = confirmEl.value;

            if (check(!email, tr('toast_enter_email', 'Enter your email'), emailEl)) { }
            else if (check(!isValidEmail(email), tr('toast_invalid_email', 'Enter a valid email'), emailEl)) { }
            else if (check(!password, tr('toast_enter_password', 'Enter your password'), passwordEl)) { }
            else if (check(!confirmPassword, tr('toast_confirm_password', 'Confirm your password'), confirmEl)) { }
            else if (check(password !== confirmPassword, tr('msg_pass_mismatch', 'Passwords do not match'), confirmEl)) { }
            else {
                const strength = checkPasswordStrength(password);
                if (strength.tooLong) {
                    check(true, tr('toast_password_too_long', 'Password must be 128 characters or fewer'), passwordEl);
                } else if (check(!strength.isValid, tr('toast_password_weak_rules', 'Password is too weak. Use at least 8 characters, letters and numbers.'), passwordEl)) { }
            }
            if (check(!termsEl.checked, tr('toast_accept_terms', 'Accept the terms of use'), termsEl)) { }

            if (firstErr) {
                showToast(firstErr, 'warning');
                return false;
            }
            return true;
        }

        nextBtn?.addEventListener('click', () => {
            if (validateStep1()) goToRegStep(2);
        });
        backBtn?.addEventListener('click', () => {
            if (!isRegisterSubmitting) goToRegStep(1);
        });
        step1Panel?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && e.target.tagName !== 'A') {
                e.preventDefault();
                if (validateStep1()) goToRegStep(2);
            }
        });

        async function submitRegistration({ skipProfile = false } = {}) {
            if (isRegisterSubmitting) return;
            if (currentRegStep === 1) {
                if (validateStep1()) goToRegStep(2);
                return;
            }
            if (!validateStep1()) {
                goToRegStep(1);
                return;
            }

            var lang = getLang();
            var firstErr = null;
            function check(cond, msg, el) {
                if (cond) {
                    if (!firstErr) { firstErr = msg; scrollToField(el); }
                    return true;
                }
                return false;
            }

            var emailEl = document.getElementById('email');
            var passwordEl = document.getElementById('password');
            var firstNameEl = document.getElementById('first-name');
            var lastNameEl = document.getElementById('last-name');
            var birthdateEl = document.getElementById('birthdate');
            var currencyEl = document.getElementById('currency');

            var email = emailEl.value.trim().toLowerCase();
            var password = passwordEl.value;
            var firstName = skipProfile ? '' : (firstNameEl?.value.trim() || '');
            var lastName = skipProfile ? '' : (lastNameEl?.value.trim() || '');
            var birthdate = skipProfile ? '' : (birthdateEl?.value || '');
            var currency = currencyEl?.value || 'EUR';

            if (!skipProfile) {
                const today = new Date();
                today.setHours(0, 0, 0, 0);
                const birthDateObj = birthdate ? parseLocalIsoDate(birthdate) : null;
                let actualAge = null;
                if (birthDateObj) {
                    const age = today.getFullYear() - birthDateObj.getFullYear();
                    const monthDiff = today.getMonth() - birthDateObj.getMonth();
                    const dayDiff = today.getDate() - birthDateObj.getDate();
                    actualAge = age - (monthDiff < 0 || (monthDiff === 0 && dayDiff < 0) ? 1 : 0);
                }

                if (check(firstName.length > 100, tr('toast_first_name_too_long', 'First name must be 100 characters or fewer'), firstNameEl)) { }
                else if (check(lastName.length > 100, tr('toast_last_name_too_long', 'Last name must be 100 characters or fewer'), lastNameEl)) { }
                else if (check(Boolean(birthdate) && !birthDateObj, tr('toast_invalid_birthdate', 'Please check the birth date'), birthdateEl)) { }
                else if (check(Boolean(birthdate) && birthDateObj > today, tr('toast_birthdate_future', 'Birth date cannot be in the future'), birthdateEl)) { }
                else if (check(Boolean(birthdate) && actualAge < 16, tr('toast_age_minimum', 'You must be at least 16 years old'), birthdateEl)) { }
                else if (check(Boolean(birthdate) && actualAge > 120, tr('toast_invalid_birthdate', 'Please check the birth date'), birthdateEl)) { }
            }

            if (firstErr) {
                showToast(firstErr, 'warning');
                return;
            }

            var btn = skipProfile ? skipBtn : document.getElementById('reg-submit-btn');
            var otherBtn = skipProfile ? document.getElementById('reg-submit-btn') : skipBtn;
            var originalText = btn ? btn.innerHTML : '';

            isRegisterSubmitting = true;
            try {
                if (btn) {
                    btn.disabled = true;
                    btn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i>';
                }
                if (otherBtn) otherBtn.disabled = true;
                if (backBtn) backBtn.disabled = true;

                const captchaToken = (typeof turnstile !== 'undefined' && registerWidgetId !== null)
                    ? turnstile.getResponse(registerWidgetId)
                    : null;
                if (!captchaToken) {
                    throw localizedError(tr('toast_complete_captcha', 'Please complete the captcha'));
                }

                const rateLimitCheck = checkSignupRateLimit(email);
                if (!rateLimitCheck.allowed) {
                    throw localizedError(tr('toast_signup_rate_limit', 'Too many signup attempts from this email. Try again later.'));
                }

                setSessionOnly(false);
                const { data, error } = await supabase.functions.invoke('register-user', {
                    body: {
                        email,
                        password,
                        firstName,
                        lastName,
                        birthdate: birthdate || null,
                        currency,
                        captchaToken
                    }
                });

                let fnErrorCode = data?.error || null;
                if (error) {
                    try {
                        const errBody = await error.context?.json?.();
                        if (errBody?.error) fnErrorCode = errBody.error;
                    } catch (_) { /* ignore non-JSON error body */ }
                }

                if (fnErrorCode) {
                    const errorMap = {
                        email_taken: {
                            step: 1,
                            el: emailEl,
                            msg: tr('toast_email_already_registered', 'This email is already registered'),
                        },
                        captcha_failed: {
                            step: 2,
                            el: null,
                            msg: tr('toast_captcha_failed', 'Security check failed. Please try again.'),
                        },
                        rate_limited: {
                            step: 2,
                            el: null,
                            msg: tr('toast_rate_limit_wait', 'Too many login attempts. Please wait a moment and try again.'),
                        },
                        weak_password: {
                            step: 1,
                            el: passwordEl,
                            msg: tr('toast_password_weak_rules', 'Password is too weak. Use at least 8 characters, letters and numbers.'),
                        },
                        invalid_email: {
                            step: 1,
                            el: emailEl,
                            msg: tr('toast_invalid_email', 'Enter a valid email'),
                        },
                        invalid_name: {
                            step: 2,
                            el: firstNameEl,
                            msg: tr('toast_name_too_long', 'First and last name must be 100 characters or fewer'),
                        },
                        invalid_birthdate: {
                            step: 2,
                            el: birthdateEl,
                            msg: tr('toast_invalid_birthdate', 'Please check the birth date'),
                        },
                    };
                    const mapped = errorMap[fnErrorCode];
                    if (mapped) {
                        if (mapped.step === 1) goToRegStep(1);
                        if (mapped.el) scrollToField(mapped.el);
                        throw localizedError(mapped.msg);
                    }
                    throw error || new Error(fnErrorCode);
                }

                if (error) throw error;

                if (data?.session?.access_token && data?.session?.refresh_token) {
                    const { error: sessionErr } = await supabase.auth.setSession({
                        access_token: data.session.access_token,
                        refresh_token: data.session.refresh_token
                    });
                    if (sessionErr) throw sessionErr;

                    const { error: lazyBindError } = await supabase.rpc('bind_pending_receipts');
                    if (lazyBindError) {
                        logError('reg:lazyBind', lazyBindError);
                        showToast(tr('toast_bind_receipts_failed', 'Failed to link old partner receipts'), 'warning');
                    }

                    await linkTelegramInMiniApp(supabase).catch(() => {});

                    haptic('success');
                    const authCardSuccess = registerForm.closest('.auth-card');
                    const reduced = prefersReducedMotion();
                    if (btn) {
                        btn.innerHTML = `<i class="fa-solid fa-circle-check" style="font-size:1.25rem;${reduced ? '' : 'animation:checkPop 0.25s cubic-bezier(0.34,1.56,0.64,1) both;'}color:var(--success);"></i>`;
                    }
                    if (!reduced) {
                        await new Promise((r) => setTimeout(r, 180));
                        authCardSuccess?.classList.add('auth-card--leaving');
                        await new Promise((r) => setTimeout(r, 180));
                    }
                    window.location.href = getSafeRedirect();
                } else {
                    const confirmScreen = document.getElementById('register-confirm-screen');
                    if (confirmScreen) {
                        if (confirmScreen._otpAbort) {
                            try { confirmScreen._otpAbort.abort(); } catch (_) {}
                        }
                        const otpAbort = new AbortController();
                        confirmScreen._otpAbort = otpAbort;
                        const sigOpt = { signal: otpAbort.signal };

                        const confirmIcon = document.getElementById('register-confirm-icon');
                        const titleEl = document.getElementById('register-confirm-title');
                        const descEl = document.getElementById('register-confirm-desc');
                        const resendBtn = document.getElementById('register-resend-btn');
                        const changeEmailBtn = document.getElementById('register-change-email-btn');
                        const otpWrap = document.getElementById('register-otp-inputs');
                        const otpDigits = Array.from(otpWrap?.querySelectorAll('.otp-digit') || []);
                        const otpErrorEl = document.getElementById('register-otp-error');
                        const otpVerifyBtn = document.getElementById('register-otp-verify-btn');

                        otpDigits.forEach((el) => {
                            el.disabled = false;
                            el.value = '';
                            el.classList.remove('is-filled', 'is-error');
                        });
                        otpWrap?.classList.remove('is-verified');
                        confirmIcon?.classList.remove('is-verified');
                        if (otpVerifyBtn) {
                            delete otpVerifyBtn.dataset.busy;
                            otpVerifyBtn.disabled = true;
                            otpVerifyBtn.textContent = tr('reg_confirm_verify_btn', 'Verify code');
                        }

                        const updateConfirmCopy = () => {
                            if (titleEl) titleEl.textContent = tr('reg_confirm_title', 'Enter verification code');
                            if (descEl) {
                                descEl.textContent = tr('reg_confirm_desc', 'We sent a verification code to {email}', { email });
                            }
                            if (otpVerifyBtn && !otpVerifyBtn.dataset.busy) {
                                otpVerifyBtn.textContent = tr('reg_confirm_verify_btn', 'Verify code');
                            }
                            if (resendBtn && !resendBtn.disabled) {
                                resendBtn.textContent = tr('reg_confirm_resend', 'Resend code');
                            }
                        };
                        updateConfirmCopy();
                        window.addEventListener('lang-changed', () => updateConfirmCopy(), sigOpt);

                        let isVerifyingOtp = false;
                        const getOtpCode = () => otpDigits.map((el) => el.value.replace(/\D/g, '')).join('');
                        const isCodeValid = (c) => c.length === 8 || c.length === 6 || c.length === otpDigits.length;
                        const syncOtpState = () => {
                            const code = getOtpCode();
                            otpDigits.forEach((el) => el.classList.toggle('is-filled', el.value.length === 1));
                            if (otpVerifyBtn) otpVerifyBtn.disabled = !isCodeValid(code) || isVerifyingOtp;
                        };
                        const setOtpError = (msg) => {
                            if (!otpErrorEl) return;
                            otpErrorEl.textContent = msg || '';
                            otpErrorEl.classList.toggle('hidden', !msg);
                        };

                        async function submitOtpCode() {
                            const code = getOtpCode();
                            if (!isCodeValid(code) || isVerifyingOtp) return;
                            isVerifyingOtp = true;
                            setOtpError('');
                            if (otpVerifyBtn) {
                                otpVerifyBtn.dataset.busy = '1';
                                otpVerifyBtn.disabled = true;
                                otpVerifyBtn.innerHTML = `<i class="fa-solid fa-circle-notch fa-spin"></i> ${tr('reg_confirm_verifying', 'Verifying...')}`;
                            }
                            otpDigits.forEach((el) => { el.disabled = true; });
                            otpWrap?.classList.add('is-verifying');
                            try {
                                const { data: verifyData, error: verifyErr } = await supabase.auth.verifyOtp({
                                    email,
                                    token: code,
                                    type: 'signup',
                                });
                                if (verifyErr || !verifyData?.session) {
                                    throw verifyErr || new Error('invalid_otp');
                                }
                                otpWrap?.classList.remove('is-verifying');
                                otpWrap?.classList.add('is-verified');
                                confirmIcon?.classList.add('is-verified');
                                haptic('success');
                                try {
                                    await supabase.rpc('bind_pending_receipts');
                                } catch (bindErr) {
                                    logError('reg:otpBind', bindErr);
                                }
                                await linkTelegramInMiniApp(supabase).catch(() => {});
                                showToast(tr('toast_email_verified', 'Email verified! Welcome to Valuon'), 'success');
                                const reducedMotion = prefersReducedMotion();
                                const cardEl = registerForm.closest('.auth-card');
                                if (reducedMotion) {
                                    setTimeout(() => { window.location.href = getSafeRedirect(); }, 250);
                                } else {
                                    setTimeout(() => { cardEl?.classList.add('auth-card--leaving'); }, 580);
                                    setTimeout(() => { window.location.href = getSafeRedirect(); }, 820);
                                }
                            } catch (otpErr) {
                                logError('reg:verifyOtp', otpErr);
                                otpWrap?.classList.remove('is-verifying');
                                haptic('error');
                                isVerifyingOtp = false;
                                if (otpVerifyBtn) {
                                    delete otpVerifyBtn.dataset.busy;
                                    otpVerifyBtn.textContent = tr('reg_confirm_verify_btn', 'Verify code');
                                }
                                otpDigits.forEach((el) => {
                                    el.disabled = false;
                                    el.value = '';
                                    el.classList.remove('is-filled');
                                });
                                syncOtpState();
                                otpWrap?.classList.remove('is-error');
                                void otpWrap?.offsetWidth;
                                otpWrap?.classList.add('is-error');
                                setTimeout(() => otpWrap?.classList.remove('is-error'), 450);
                                setOtpError(tr('reg_otp_invalid', 'Invalid or expired code. Please try again.'));
                                otpDigits[0]?.focus();
                            }
                        }

                        const fillFromString = (raw, startIdx = 0) => {
                            const digits = String(raw || '').replace(/\D/g, '');
                            if (!digits) return;
                            const reduced = prefersReducedMotion();
                            let cursor = startIdx;
                            let step = 0;
                            for (const ch of digits) {
                                if (cursor >= otpDigits.length) break;
                                const cell = otpDigits[cursor];
                                cell.value = ch;
                                if (!reduced) {
                                    const delay = step * 28;
                                    setTimeout(() => {
                                        cell.classList.remove('is-popping');
                                        void cell.offsetWidth;
                                        cell.classList.add('is-popping');
                                    }, delay);
                                }
                                cursor++;
                                step++;
                            }
                            if (!reduced && step > 0) haptic('selection');
                            setOtpError('');
                            syncOtpState();
                            const code = getOtpCode();
                            const submitDelay = !reduced && step > 1 ? Math.min(260, step * 28 + 40) : 0;
                            if (code.length === 8 || code.length === otpDigits.length) {
                                otpDigits[otpDigits.length - 1]?.focus();
                                if (submitDelay) setTimeout(submitOtpCode, submitDelay);
                                else submitOtpCode();
                            } else if (digits.length === 6 && code.length === 6) {
                                otpDigits[5]?.focus();
                                if (submitDelay) setTimeout(submitOtpCode, submitDelay);
                                else submitOtpCode();
                            } else if (cursor < otpDigits.length) {
                                otpDigits[cursor]?.focus();
                            }
                        };

                        otpDigits.forEach((input, idx) => {
                            input.addEventListener('input', (e) => {
                                const cleaned = input.value.replace(/\D/g, '');
                                if (cleaned.length > 1) {
                                    input.value = '';
                                    fillFromString(cleaned, idx);
                                    return;
                                }
                                input.value = cleaned;
                                if (cleaned && !prefersReducedMotion()) {
                                    input.classList.remove('is-popping');
                                    void input.offsetWidth;
                                    input.classList.add('is-popping');
                                    haptic('selection');
                                }
                                setOtpError('');
                                syncOtpState();
                                if (cleaned && idx < otpDigits.length - 1) {
                                    otpDigits[idx + 1].focus();
                                } else if (getOtpCode().length === otpDigits.length) {
                                    submitOtpCode();
                                }
                            }, sigOpt);
                            input.addEventListener('keydown', (e) => {
                                if (e.key === 'Backspace' && !input.value && idx > 0) {
                                    e.preventDefault();
                                    const prev = otpDigits[idx - 1];
                                    prev.value = '';
                                    if (!prefersReducedMotion()) {
                                        prev.classList.remove('is-clearing');
                                        void prev.offsetWidth;
                                        prev.classList.add('is-clearing');
                                    }
                                    prev.focus();
                                    syncOtpState();
                                } else if (e.key === 'Backspace' && input.value && !prefersReducedMotion()) {
                                    input.classList.remove('is-clearing');
                                    void input.offsetWidth;
                                    input.classList.add('is-clearing');
                                } else if (e.key === 'ArrowLeft' && idx > 0) {
                                    e.preventDefault();
                                    otpDigits[idx - 1].focus();
                                } else if (e.key === 'ArrowRight' && idx < otpDigits.length - 1) {
                                    e.preventDefault();
                                    otpDigits[idx + 1].focus();
                                } else if (e.key === 'Enter' && isCodeValid(getOtpCode())) {
                                    e.preventDefault();
                                    submitOtpCode();
                                }
                            }, sigOpt);
                            input.addEventListener('paste', (e) => {
                                e.preventDefault();
                                const pasted = (e.clipboardData || window.clipboardData)?.getData('text') || '';
                                fillFromString(pasted, idx);
                            }, sigOpt);
                            input.addEventListener('focus', () => input.select(), sigOpt);
                        });

                        otpVerifyBtn?.addEventListener('click', submitOtpCode, sigOpt);

                        let resendCooldownTimer = null;
                        const renderResendCooldown = () => {
                            if (!resendBtn) return;
                            const left = getResendCooldownLeft(email);
                            if (left <= 0) {
                                if (resendCooldownTimer) {
                                    clearInterval(resendCooldownTimer);
                                    resendCooldownTimer = null;
                                }
                                resendBtn.disabled = false;
                                resendBtn.textContent = tr('reg_confirm_resend', 'Resend code');
                                return;
                            }
                            resendBtn.disabled = true;
                            resendBtn.textContent = tr('resend_cooldown', 'Resend in {seconds}s', { seconds: left });
                        };
                        const startResendCooldown = (seconds) => {
                            if (seconds > 0) setResendCooldown(email, seconds);
                            renderResendCooldown();
                            if (resendCooldownTimer) clearInterval(resendCooldownTimer);
                            if (getResendCooldownLeft(email) > 0) {
                                resendCooldownTimer = setInterval(renderResendCooldown, 1000);
                            }
                        };

                        window.addEventListener('lang-changed', () => {
                            if (getResendCooldownLeft(email) > 0) renderResendCooldown();
                        }, sigOpt);

                        if (getResendCooldownLeft(email) > 0) {
                            startResendCooldown(0);
                        }

                        if (resendBtn) {
                            resendBtn.onclick = async () => {
                                if (getResendCooldownLeft(email) > 0) {
                                    startResendCooldown(0);
                                    return;
                                }
                                resendBtn.disabled = true;
                                resendBtn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i>';
                                try {
                                    const resendCaptcha = await executeTurnstileOnDemand({
                                        containerId: 'resend-turnstile',
                                        sitekey: '0x4AAAAAADxC9yNLOh3uKLe-',
                                    });
                                    const { error: resendErr } = await supabase.auth.resend({
                                        type: 'signup',
                                        email,
                                        options: { captchaToken: resendCaptcha },
                                    });
                                    if (resendErr) throw resendErr;
                                    showToast(tr('toast_otp_resent', 'New code sent to your email!'), 'success');
                                    startResendCooldown(60);
                                } catch (resendErr) {
                                    logError('reg:resend', resendErr);
                                    const isCaptchaErr = resendErr?.message?.startsWith('turnstile_');
                                    showToast(
                                        isCaptchaErr
                                            ? tr('toast_captcha_failed', 'Security check failed. Please try again.')
                                            : tr('toast_otp_resend_failed', 'Failed to resend code. Try again later.'),
                                        'error'
                                    );
                                    resendBtn.disabled = false;
                                    resendBtn.textContent = tr('reg_confirm_resend', 'Resend code');
                                } finally {
                                    clearTurnstileOnDemand('resend-turnstile');
                                }
                            };
                        }
                        if (changeEmailBtn) {
                            changeEmailBtn.onclick = () => {
                                if (resendCooldownTimer) {
                                    clearInterval(resendCooldownTimer);
                                    resendCooldownTimer = null;
                                }
                                clearTurnstileOnDemand('resend-turnstile');
                                otpAbort.abort();
                                if (otpErrorEl) {
                                    otpErrorEl.textContent = '';
                                    otpErrorEl.classList.add('hidden');
                                }
                                confirmScreen.classList.add('hidden');
                                confirmScreen.classList.remove('is-entering');
                                registerForm.classList.remove('hidden');
                                stepperEl?.classList.remove('hidden');
                                oauthBlock?.classList.remove('hidden');
                                const authCardBack = registerForm.closest('.auth-card');
                                authCardBack?.querySelector('.auth-logo h1')?.classList.remove('hidden');
                                authCardBack?.querySelector('.auth-subtitle')?.classList.remove('hidden');
                                if (!Boolean(typeof window !== 'undefined' && window.Telegram?.WebApp?.initData)) {
                                    const gsiEl = authCardBack?.querySelector('#google-gsi-slot');
                                    const oauthEl = authCardBack?.querySelector('#google-oauth-btn');
                                    if (gsiEl && gsiEl.childElementCount > 0) {
                                        gsiEl.classList.remove('hidden');
                                    } else {
                                        oauthEl?.classList.remove('hidden');
                                    }
                                    authCardBack?.querySelector('.auth-divider')?.classList.remove('hidden');
                                }
                                authCardBack?.querySelector('.oauth-terms-note')?.classList.remove('hidden');
                                isRegisterSubmitting = false;
                                if (btn) {
                                    btn.innerHTML = originalText;
                                    btn.disabled = false;
                                }
                                if (otherBtn) otherBtn.disabled = false;
                                if (backBtn) backBtn.disabled = false;
                                if (typeof turnstile !== 'undefined' && registerWidgetId !== null) {
                                    try { turnstile.reset(registerWidgetId); } catch (_) {}
                                }
                                if (typeof goToRegStep === 'function') goToRegStep(1);
                                const emailEl = document.getElementById('email');
                                if (emailEl) {
                                    emailEl.focus();
                                    emailEl.select();
                                }
                            };
                        }
                        registerForm.classList.add('hidden');
                        stepperEl?.classList.add('hidden');
                        oauthBlock?.classList.add('hidden');
                        const authCard = registerForm.closest('.auth-card');
                        authCard?.querySelector('.auth-logo h1')?.classList.add('hidden');
                        authCard?.querySelector('.auth-subtitle')?.classList.add('hidden');
                        authCard?.querySelector('#google-gsi-slot')?.classList.add('hidden');
                        authCard?.querySelector('#google-oauth-btn')?.classList.add('hidden');
                        authCard?.querySelector('.oauth-terms-note')?.classList.add('hidden');
                        authCard?.querySelector('.auth-divider')?.classList.add('hidden');
                        confirmScreen.classList.remove('hidden', 'is-entering');
                        if (!prefersReducedMotion()) {
                            void confirmScreen.offsetWidth;
                            confirmScreen.classList.add('is-entering');
                        }
                        haptic('light');
                        confirmScreen.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
                        setTimeout(() => otpDigits[0]?.focus(), prefersReducedMotion() ? 40 : 220);
                    } else {
                        const msg = tr('toast_register_success_check_email', 'Registration successful! Check your email to confirm.');
                        showToast(msg, 'success');
                        setTimeout(() => { window.location.href = '/login'; }, 2000);
                    }
                }
            } catch (err) {
                logError('reg:signup', err);
                haptic('error');
                showToast(formatSignupError(err), 'error');
                isRegisterSubmitting = false;
                if (btn) {
                    btn.innerHTML = originalText;
                    btn.disabled = false;
                }
                if (otherBtn) otherBtn.disabled = false;
                if (backBtn) backBtn.disabled = false;
                if (typeof turnstile !== 'undefined' && registerWidgetId !== null) turnstile.reset(registerWidgetId);
            }
        }

        registerForm.addEventListener('submit', (e) => {
            e.preventDefault();
            submitRegistration({ skipProfile: false });
        });
        skipBtn?.addEventListener('click', () => {
            submitRegistration({ skipProfile: true });
        });
    }

    const googleOAuthBtn = document.getElementById('google-oauth-btn');
    const googleGsiSlot = document.getElementById('google-gsi-slot');
    const inTelegramMiniApp = Boolean(typeof window !== 'undefined' && window.Telegram?.WebApp?.initData);
    if (googleOAuthBtn && inTelegramMiniApp) {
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
                logError('reg:googleGsi', err);
                showToast(tr('toast_oauth_failed', 'Could not start Google sign-in. Please try again.'), 'error');
            },
        });
        googleOAuthBtn.addEventListener('click', async () => {
            if (googleOAuthBtn.disabled) return;
            const origHtml = googleOAuthBtn.innerHTML;
            googleOAuthBtn.disabled = true;
            googleOAuthBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';
            try {
                setSessionOnly(false);
                const safeRedirect = getSafeRedirect();
                const viewHashMatch = safeRedirect.match(/#view-([a-z0-9_-]+)$/i);
                if (viewHashMatch) {
                    try { sessionStorage.setItem('dashboard-view', `view-${viewHashMatch[1]}`); } catch (_) { /* ignore */ }
                }
                const redirectTo = new URL(safeRedirect.replace(/#.*$/, ''), window.location.origin).href;
                const { error } = await supabase.auth.signInWithOAuth({
                    provider: 'google',
                    options: { redirectTo },
                });
                if (error) throw error;
            } catch (err) {
                logError('reg:googleOAuth', err);
                showToast(
                    tr('toast_google_failed', 'Google sign-in failed. Please try again.'),
                    'error'
                );
                googleOAuthBtn.disabled = false;
                googleOAuthBtn.innerHTML = origHtml;
            }
        });
    }
});