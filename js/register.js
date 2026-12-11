import { supabase, setSessionOnly } from './supabase-client.js?v=202612111648';
import { checkSignupRateLimit, isValidEmail, logError, mountTurnstile, executeTurnstileOnDemand, clearTurnstileOnDemand, getResendCooldownLeft, setResendCooldown } from './security.js?v=202612111648';
import { initPasswordStrength, checkPasswordStrength, initPasswordMatch } from './password-strength.js?v=202612111648';
import { getAuthSession } from './dashboard-auth.js?v=202612111648';
import { prefersReducedMotion } from './segmented-indicator.js?v=202612111648';

const getLang = () => (window.getValuonLang ? window.getValuonLang() : 'en');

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

function formatSignupError(err, lang) {
    if (err?.isLocalized && err.message) return err.message;
    const isRu = lang === 'ru';
    const code = String(err?.code || '').toLowerCase();
    const msg = String(err?.message || '').toLowerCase();

    if (code === 'user_already_exists' || msg.includes('user already registered') || msg.includes('already been registered')) {
        return isRu ? 'Этот email уже зарегистрирован' : 'This email is already registered';
    }
    if (code === 'email_address_invalid' || msg.includes('unable to validate email') || msg.includes('invalid format') || msg.includes('is invalid')) {
        return isRu ? 'Введите корректный email' : 'Enter a valid email';
    }
    if (code === 'weak_password' || msg.includes('password should be') || msg.includes('known to be weak')) {
        return isRu ? 'Пароль не соответствует требованиям безопасности' : 'Password does not meet security requirements';
    }
    if (code === 'over_email_send_rate_limit' || err?.status === 429 || msg.includes('rate limit') || msg.includes('only request this after')) {
        return isRu ? 'Слишком много попыток. Попробуйте через минуту' : 'Too many attempts. Please try again in a minute';
    }
    if (msg.includes('captcha')) {
        return isRu ? 'Ошибка проверки капчи. Попробуйте ещё раз' : 'Captcha verification failed. Please try again';
    }
    if (code === 'signup_disabled' || msg.includes('signups not allowed')) {
        return isRu ? 'Регистрация временно недоступна' : 'Signups are temporarily unavailable';
    }
    if (msg.includes('failed to fetch') || msg.includes('networkerror') || msg.includes('load failed')) {
        return isRu ? 'Ошибка сети. Проверьте подключение к интернету' : 'Network error. Check your internet connection';
    }
    return isRu ? 'Ошибка регистрации. Попробуйте позже' : 'Registration error. Please try again later';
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
    const rawRedirectParam = (new URLSearchParams(window.location.search).get('redirect') || '').trim();
    if (rawRedirectParam) {
        const loginLink = document.querySelector('.auth-footer a[href="/login"], .auth-footer a[href="login.html"]');
        if (loginLink) {
            loginLink.href = `/login?redirect=${encodeURIComponent(rawRedirectParam)}`;
        }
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
            currentRegStep = step === 2 ? 2 : 1;
            const isStep2 = currentRegStep === 2;
            step1Panel?.classList.toggle('hidden', isStep2);
            step2Panel?.classList.toggle('hidden', !isStep2);
            oauthBlock?.classList.toggle('hidden', isStep2);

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
                setTimeout(() => document.getElementById('first-name')?.focus(), 80);
            } else {
                setTimeout(() => document.getElementById('email')?.focus(), 80);
            }
        }

        function validateStep1() {
            const lang = getLang();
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

            if (check(!email, lang === 'ru' ? 'Введите email' : 'Enter your email', emailEl)) { }
            else if (check(!isValidEmail(email), lang === 'ru' ? 'Введите корректный email' : 'Enter a valid email', emailEl)) { }
            else if (check(!password, lang === 'ru' ? 'Введите пароль' : 'Enter a password', passwordEl)) { }
            else if (check(!confirmPassword, lang === 'ru' ? 'Подтвердите пароль' : 'Confirm your password', confirmEl)) { }
            else if (check(password !== confirmPassword, lang === 'ru' ? 'Пароли не совпадают' : 'Passwords do not match', confirmEl)) { }
            else {
                const strength = checkPasswordStrength(password);
                if (strength.tooLong) {
                    check(true, lang === 'ru' ? 'Пароль не должен превышать 128 символов' : 'Password must be 128 characters or fewer', passwordEl);
                } else if (check(!strength.isValid, lang === 'ru' ? 'Пароль слишком слабый. Используйте минимум 8 символов, буквы и цифры.' : 'Password is too weak. Use at least 8 characters, letters and numbers.', passwordEl)) { }
            }
            if (check(!termsEl.checked, lang === 'ru' ? 'Примите условия использования' : 'Accept the terms of use', termsEl)) { }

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

                if (check(firstName.length > 100, lang === 'ru' ? 'Имя не должно превышать 100 символов' : 'First name must be 100 characters or fewer', firstNameEl)) { }
                else if (check(lastName.length > 100, lang === 'ru' ? 'Фамилия не должна превышать 100 символов' : 'Last name must be 100 characters or fewer', lastNameEl)) { }
                else if (check(Boolean(birthdate) && !birthDateObj, lang === 'ru' ? 'Проверьте корректность даты рождения' : 'Please check the birth date', birthdateEl)) { }
                else if (check(Boolean(birthdate) && birthDateObj > today, lang === 'ru' ? 'Дата рождения не может быть в будущем' : 'Birth date cannot be in the future', birthdateEl)) { }
                else if (check(Boolean(birthdate) && actualAge < 16, lang === 'ru' ? 'Вам должно быть не менее 16 лет' : 'You must be at least 16 years old', birthdateEl)) { }
                else if (check(Boolean(birthdate) && actualAge > 120, lang === 'ru' ? 'Проверьте корректность даты рождения' : 'Please check the birth date', birthdateEl)) { }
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
                    throw localizedError(lang === 'ru' ? 'Подтвердите, что вы не робот' : 'Please complete the captcha');
                }

                const rateLimitCheck = checkSignupRateLimit(email);
                if (!rateLimitCheck.allowed) {
                    throw localizedError(lang === 'ru'
                        ? 'Слишком много попыток регистрации с этого email. Попробуйте позже.'
                        : 'Too many signup attempts from this email. Try again later.');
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
                            msg: lang === 'ru' ? 'Этот email уже зарегистрирован' : 'This email is already registered',
                        },
                        captcha_failed: {
                            step: 2,
                            el: null,
                            msg: lang === 'ru' ? 'Проверка капчи не пройдена. Попробуйте снова' : 'Captcha verification failed. Please try again',
                        },
                        rate_limited: {
                            step: 2,
                            el: null,
                            msg: lang === 'ru' ? 'Слишком много попыток. Подождите немного' : 'Too many attempts. Please wait a moment',
                        },
                        weak_password: {
                            step: 1,
                            el: passwordEl,
                            msg: lang === 'ru'
                                ? 'Пароль слишком слабый. Используйте минимум 8 символов, буквы и цифры.'
                                : 'Password is too weak. Use at least 8 characters, letters and numbers.',
                        },
                        invalid_email: {
                            step: 1,
                            el: emailEl,
                            msg: lang === 'ru' ? 'Введите корректный email' : 'Enter a valid email',
                        },
                        invalid_name: {
                            step: 2,
                            el: firstNameEl,
                            msg: lang === 'ru' ? 'Имя и фамилия не должны превышать 100 символов' : 'First and last name must be 100 characters or fewer',
                        },
                        invalid_birthdate: {
                            step: 2,
                            el: birthdateEl,
                            msg: lang === 'ru' ? 'Укажите корректную дату рождения' : 'Enter a valid date of birth',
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
                        showToast(lang === 'ru' ? 'Не удалось привязать старые чеки от партнёров' : 'Failed to link old partner receipts', 'warning');
                    }

                    window.location.href = getSafeRedirect();
                } else {
                    const confirmScreen = document.getElementById('register-confirm-screen');
                    if (confirmScreen) {
                        const titleEl = document.getElementById('register-confirm-title');
                        const descEl = document.getElementById('register-confirm-desc');
                        const resendBtn = document.getElementById('register-resend-btn');
                        const otpWrap = document.getElementById('register-otp-inputs');
                        const otpDigits = Array.from(otpWrap?.querySelectorAll('.otp-digit') || []);
                        const otpErrorEl = document.getElementById('register-otp-error');
                        const otpVerifyBtn = document.getElementById('register-otp-verify-btn');

                        const updateConfirmCopy = (curLang) => {
                            const isRuNow = curLang === 'ru';
                            if (titleEl) titleEl.textContent = isRuNow ? 'Введите код из письма' : 'Enter verification code';
                            if (descEl) {
                                descEl.textContent = isRuNow
                                    ? `Мы отправили код подтверждения на ${email}`
                                    : `We sent a verification code to ${email}`;
                            }
                            if (otpVerifyBtn && !otpVerifyBtn.dataset.busy) {
                                otpVerifyBtn.textContent = isRuNow ? 'Подтвердить код' : 'Verify code';
                            }
                            if (resendBtn && !resendBtn.disabled) {
                                resendBtn.textContent = isRuNow ? 'Отправить код повторно' : 'Resend code';
                            }
                        };
                        updateConfirmCopy(lang);
                        window.addEventListener('lang-changed', () => updateConfirmCopy(getLang()));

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
                            const isRuNow = getLang() === 'ru';
                            if (otpVerifyBtn) {
                                otpVerifyBtn.dataset.busy = '1';
                                otpVerifyBtn.disabled = true;
                                otpVerifyBtn.innerHTML = `<i class="fa-solid fa-circle-notch fa-spin"></i> ${isRuNow ? 'Проверяем...' : 'Verifying...'}`;
                            }
                            otpDigits.forEach((el) => { el.disabled = true; });
                            try {
                                const { data: verifyData, error: verifyErr } = await supabase.auth.verifyOtp({
                                    email,
                                    token: code,
                                    type: 'signup',
                                });
                                if (verifyErr || !verifyData?.session) {
                                    throw verifyErr || new Error('invalid_otp');
                                }
                                otpWrap?.classList.add('is-verified');
                                try {
                                    await supabase.rpc('bind_pending_receipts');
                                } catch (bindErr) {
                                    logError('reg:otpBind', bindErr);
                                }
                                showToast(isRuNow ? 'Почта подтверждена! Добро пожаловать в Valuon' : 'Email verified! Welcome to Valuon', 'success');
                                setTimeout(() => { window.location.href = getSafeRedirect(); }, 450);
                            } catch (otpErr) {
                                logError('reg:verifyOtp', otpErr);
                                isVerifyingOtp = false;
                                if (otpVerifyBtn) {
                                    delete otpVerifyBtn.dataset.busy;
                                    otpVerifyBtn.textContent = isRuNow ? 'Подтвердить код' : 'Verify code';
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
                                setOtpError(isRuNow ? 'Неверный или просроченный код. Попробуйте ещё раз.' : 'Invalid or expired code. Please try again.');
                                otpDigits[0]?.focus();
                            }
                        }

                        const fillFromString = (raw, startIdx = 0) => {
                            const digits = String(raw || '').replace(/\D/g, '');
                            if (!digits) return;
                            let cursor = startIdx;
                            for (const ch of digits) {
                                if (cursor >= otpDigits.length) break;
                                otpDigits[cursor].value = ch;
                                cursor++;
                            }
                            setOtpError('');
                            syncOtpState();
                            const code = getOtpCode();
                            if (code.length === 8 || code.length === otpDigits.length) {
                                otpDigits[otpDigits.length - 1]?.focus();
                                submitOtpCode();
                            } else if (digits.length === 6 && code.length === 6) {
                                otpDigits[5]?.focus();
                                submitOtpCode();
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
                                setOtpError('');
                                syncOtpState();
                                if (cleaned && idx < otpDigits.length - 1) {
                                    otpDigits[idx + 1].focus();
                                } else if (getOtpCode().length === otpDigits.length) {
                                    submitOtpCode();
                                }
                            });
                            input.addEventListener('keydown', (e) => {
                                if (e.key === 'Backspace' && !input.value && idx > 0) {
                                    e.preventDefault();
                                    otpDigits[idx - 1].value = '';
                                    otpDigits[idx - 1].focus();
                                    syncOtpState();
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
                            });
                            input.addEventListener('paste', (e) => {
                                e.preventDefault();
                                const pasted = (e.clipboardData || window.clipboardData)?.getData('text') || '';
                                fillFromString(pasted, idx);
                            });
                            input.addEventListener('focus', () => input.select());
                        });

                        otpVerifyBtn?.addEventListener('click', submitOtpCode);

                        let resendCooldownTimer = null;
                        const renderResendCooldown = () => {
                            if (!resendBtn) return;
                            const left = getResendCooldownLeft(email);
                            const ruNow = getLang() === 'ru';
                            if (left <= 0) {
                                if (resendCooldownTimer) {
                                    clearInterval(resendCooldownTimer);
                                    resendCooldownTimer = null;
                                }
                                resendBtn.disabled = false;
                                resendBtn.textContent = ruNow ? 'Отправить код повторно' : 'Resend code';
                                return;
                            }
                            resendBtn.disabled = true;
                            resendBtn.textContent = ruNow ? `Повторно через ${left} с` : `Resend in ${left}s`;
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
                        });

                        if (getResendCooldownLeft(email) > 0) {
                            startResendCooldown(0);
                        }

                        if (resendBtn) {
                            resendBtn.onclick = async () => {
                                if (getResendCooldownLeft(email) > 0) {
                                    startResendCooldown(0);
                                    return;
                                }
                                const isRuNow = getLang() === 'ru';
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
                                    showToast(isRuNow ? 'Новый код отправлен на почту!' : 'New code sent to your email!', 'success');
                                    startResendCooldown(60);
                                } catch (resendErr) {
                                    logError('reg:resend', resendErr);
                                    const ruErr = getLang() === 'ru';
                                    const isCaptchaErr = resendErr?.message?.startsWith('turnstile_');
                                    showToast(
                                        isCaptchaErr
                                            ? (ruErr ? 'Не удалось пройти проверку безопасности. Попробуйте ещё раз.' : 'Security check failed. Please try again.')
                                            : (ruErr ? 'Не удалось отправить код. Попробуйте позже.' : 'Failed to resend code. Try again later.'),
                                        'error'
                                    );
                                    resendBtn.disabled = false;
                                    resendBtn.textContent = ruErr ? 'Отправить код повторно' : 'Resend code';
                                } finally {
                                    clearTurnstileOnDemand('resend-turnstile');
                                }
                            };
                        }
                        registerForm.classList.add('hidden');
                        stepperEl?.classList.add('hidden');
                        oauthBlock?.classList.add('hidden');
                        const authCard = registerForm.closest('.auth-card');
                        authCard?.querySelector('.auth-logo h1')?.classList.add('hidden');
                        authCard?.querySelector('.auth-subtitle')?.classList.add('hidden');
                        authCard?.querySelector('#google-oauth-btn')?.classList.add('hidden');
                        authCard?.querySelector('.oauth-terms-note')?.classList.add('hidden');
                        authCard?.querySelector('.auth-divider')?.classList.add('hidden');
                        confirmScreen.classList.remove('hidden');
                        confirmScreen.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
                        setTimeout(() => otpDigits[0]?.focus(), 180);
                    } else {
                        const msg = lang === 'ru'
                            ? 'Регистрация успешна! Проверьте почту для подтверждения.'
                            : 'Registration successful! Check your email to confirm.';
                        showToast(msg, 'success');
                        setTimeout(() => { window.location.href = '/login'; }, 2000);
                    }
                }
            } catch (err) {
                logError('reg:signup', err);
                showToast(formatSignupError(err, lang), 'error');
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
    if (googleOAuthBtn) {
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
                    try { sessionStorage.setItem('dashboard-view', viewHashMatch[1]); } catch (_) { /* ignore */ }
                }
                const redirectTo = new URL(safeRedirect.replace(/#.*$/, ''), window.location.origin).href;
                const { error } = await supabase.auth.signInWithOAuth({
                    provider: 'google',
                    options: { redirectTo },
                });
                if (error) throw error;
            } catch (err) {
                logError('reg:googleOAuth', err);
                const isRu = (window.getValuonLang ? window.getValuonLang() : 'en') === 'ru';
                showToast(
                    isRu ? 'Не удалось войти через Google. Попробуйте ещё раз.' : 'Google sign-in failed. Please try again.',
                    'error'
                );
                googleOAuthBtn.disabled = false;
                googleOAuthBtn.innerHTML = origHtml;
            }
        });
    }
});