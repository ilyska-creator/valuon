const translations = {
    ru: {
        page_title: "Valuon — Вход",
        page_title_reg: "Valuon — Регистрация",
        page_title_reset: "Valuon — Сброс пароля",
        meta_description: "Valuon — Войдите в аккаунт для управления покупками, гарантиями и цифровыми чеками.",
        meta_description_reg: "Valuon — Регистрация. Создайте аккаунт и начните управлять гарантиями на покупки бесплатно.",
        meta_description_reset: "Valuon — Сброс пароля. Восстановите доступ к вашему аккаунту.",
        back_home: "← На главную",
        back_to_login: "← Ко входу",

        auth_title: "С возвращением!",
        auth_subtitle: "Введите данные для входа в аккаунт",
        mode_email: "Email",
        mode_phone: "Телефон",
        label_email: "Email",
        label_phone: "Номер телефона",
        label_optional: "(необязательно)",
        phone_country_search: "Поиск страны или кода...",
        phone_register_hint: "Для входа по номеру и автоматического получения чеков от партнёров",
        label_password: "Пароль",
        btn_login: "Войти",
        btn_google_continue: "Продолжить через Google",
        google_terms_note: "Продолжая через Google, вы принимаете <a href='/terms' target='_blank' rel='noopener noreferrer'>Условия пользования</a> и <a href='/privacy' target='_blank' rel='noopener noreferrer'>Политику конфиденциальности</a>.",
        auth_or: "или",
        login_remember: "Запомнить меня",
        login_forgot: "Забыли пароль?",
        footer_text: "Нет аккаунта?",
        footer_link: "Зарегистрироваться",

        reg_title: "Создать аккаунт",
        reg_subtitle: "Все чеки и гарантии в одном аккаунте",
        reg_confirm_title: "Введите код из письма",
        reg_confirm_resend: "Отправить код повторно",
        label_confirm_password: "Повторите пароль",
        btn_register: "Зарегистрироваться",
        footer_have_account: "Уже есть аккаунт?",
        footer_link_login: "Войти",
        login_privacy_link: "Политика конфиденциальности",
        login_terms_link: "Условия пользования",
        reg_terms: "Я согласен с <a href='/terms' target='_blank' rel='noopener noreferrer' style='color:var(--primary)'>условиями пользования</a> и <a href='/privacy' target='_blank' rel='noopener noreferrer' style='color:var(--primary)'>политикой конфиденциальности</a>",

        forgot_title: "Восстановление пароля",
        forgot_desc: "Введите email, привязанный к аккаунту. Мы отправим ссылку для сброса пароля.",
        forgot_phone_hint: "Восстановление пароля доступно только по email, привязанному к вашему аккаунту.",
        btn_send_link: "Отправить ссылку",
        forgot_success_title: "Письмо отправлено!",
        forgot_success_desc: "Проверьте почту и перейдите по ссылке в письме для сброса пароля. Ссылка действительна 1 час.",
        btn_back_to_login: "Вернуться ко входу",

        reset_title: "Новый пароль",
        reset_subtitle: "Придумайте надёжный пароль для вашего аккаунта",
        label_new_password: "Новый пароль",
        btn_reset_password: "Сменить пароль",
        reset_success_title: "Пароль изменён!",
        reset_success_desc: "Теперь вы можете войти с новым паролем.",
        btn_go_login: "Перейти ко входу",
        reset_error_title: "Ссылка недействительна",
        reset_error_desc: "Срок действия ссылки истёк или она уже была использована. Запросите новую ссылку.",
        btn_request_new: "Запросить новую",

        msg_pass_mismatch: "Пароли не совпадают",
        msg_weak_pass: "Пароль должен быть не менее 6 символов",
        birthdate_warning: "Нельзя изменить после регистрации",
        label_birthdate: "Дата рождения",
        label_first_name: "Имя",
        label_last_name: "Фамилия",
        ph_first_name: "Иван",
        ph_last_name: "Иванов",

        currency_label: "Валюта",
        currency_placeholder: "Выберите валюту",
        currency_search_placeholder: "Поиск валюты...",
        currency_search_empty: "Ничего не найдено",
        currency_hint: "Валюта по умолчанию для ваших вещей и чеков — можно сменить позже в настройках",

        turnstile_checking: "Проверка...",
        turnstile_error: "Не удалось загрузить проверку. Отключите блокировщик или повторите",
        turnstile_retry: "Повторить",

    },
    en: {
        page_title: "Valuon — Sign In",
        page_title_reg: "Valuon — Sign Up",
        page_title_reset: "Valuon — Reset Password",
        meta_description: "Valuon — Sign in to manage your purchases, warranties and digital receipts.",
        meta_description_reg: "Valuon — Sign Up. Create an account and start managing your purchase warranties for free.",
        meta_description_reset: "Valuon — Reset Password. Recover access to your account.",
        back_home: "← Back to Home",
        back_to_login: "← Back to Login",

        auth_title: "Welcome back!",
        auth_subtitle: "Enter your credentials to access your account",
        mode_email: "Email",
        mode_phone: "Phone",
        label_email: "Email",
        label_phone: "Phone Number",
        label_optional: "(optional)",
        phone_country_search: "Search country or code...",
        phone_register_hint: "Sign in with your phone and automatically receive partner receipts",
        label_password: "Password",
        btn_login: "Sign In",
        btn_google_continue: "Continue with Google",
        google_terms_note: "By continuing with Google, you agree to our <a href='/terms' target='_blank' rel='noopener noreferrer'>Terms of Use</a> and <a href='/privacy' target='_blank' rel='noopener noreferrer'>Privacy Policy</a>.",
        auth_or: "or",
        login_remember: "Remember me",
        login_forgot: "Forgot password?",
        footer_text: "Don't have an account?",
        footer_link: "Sign Up",

        reg_title: "Create Account",
        reg_subtitle: "All receipts and warranties in one account",
        reg_confirm_title: "Enter verification code",
        reg_confirm_resend: "Resend code",
        label_confirm_password: "Confirm Password",
        btn_register: "Sign Up",
        footer_have_account: "Already have an account?",
        footer_link_login: "Sign In",
        login_privacy_link: "Privacy Policy",
        login_terms_link: "Terms of Use",
        reg_terms: "I agree to the <a href='/terms' target='_blank' rel='noopener noreferrer' style='color:var(--primary)'>Terms of Use</a> and <a href='/privacy' target='_blank' rel='noopener noreferrer' style='color:var(--primary)'>Privacy Policy</a>",

        forgot_title: "Reset Password",
        forgot_desc: "Enter the email linked to your account. We'll send a password reset link.",
        forgot_phone_hint: "Password recovery is available only via the email linked to your account.",
        btn_send_link: "Send Link",
        forgot_success_title: "Email Sent!",
        forgot_success_desc: "Check your inbox and click the link to reset your password. The link is valid for 1 hour.",
        btn_back_to_login: "Back to Login",

        reset_title: "New Password",
        reset_subtitle: "Create a strong password for your account",
        label_new_password: "New Password",
        btn_reset_password: "Change Password",
        reset_success_title: "Password Changed!",
        reset_success_desc: "You can now sign in with your new password.",
        btn_go_login: "Go to Login",
        reset_error_title: "Invalid Link",
        reset_error_desc: "This link has expired or was already used. Request a new one.",
        btn_request_new: "Request New",

        msg_pass_mismatch: "Passwords do not match",
        msg_weak_pass: "Password must be at least 6 characters",
        birthdate_warning: "Cannot be changed after registration",
        label_birthdate: "Date of Birth",
        label_first_name: "First Name",
        label_last_name: "Last Name",
        ph_first_name: "James",
        ph_last_name: "Smith",

        currency_label: "Currency",
        currency_placeholder: "Select a currency",
        currency_search_placeholder: "Search currency...",
        currency_search_empty: "Nothing found",
        currency_hint: "Default currency for your items and receipts — can be changed later in settings",

        turnstile_checking: "Verifying...",
        turnstile_error: "Verification failed to load. Disable ad blocker or retry",
        turnstile_retry: "Retry",
    }
};

window.authTranslations = translations;

// Раньше весь блок ниже выполнялся только по событию DOMContentLoaded.
// Скрипт и так подключён обычным (не module, не defer) тегом в самом
// конце body — то есть к моменту его выполнения вся разметка уже
// распарсена и доступна. А DOMContentLoaded на этой странице ещё и
// откладывается до тех пор, пока не выполнится auth.js/register.js
// (type="module", тянут Supabase SDK с CDN) — то есть перевод текста
// применялся только после сетевого запроса к CDN, и пользователь на
// мгновение видел русский текст из HTML, который потом подменялся на
// английский. Убрали ожидание DOMContentLoaded — текст переводится сразу.
(() => {
    function getAuthLang() {
        const raw = (window.getValuonLang ? window.getValuonLang() : 'en');
        return translations[raw] ? raw : 'ru';
    }

    function applyAuthTranslations(langOverride) {
        const currentLang = langOverride && translations[langOverride] ? langOverride : getAuthLang();
        document.documentElement.lang = currentLang === 'en' ? 'en' : 'ru';
        const path = window.location.pathname;

        let titleKey = 'page_title';
        if (path.includes('register')) titleKey = 'page_title_reg';
        if (path.includes('reset-password')) titleKey = 'page_title_reset';

        document.title = translations[currentLang][titleKey];
        let descKey = 'meta_description';
        if (path.includes('register')) descKey = 'meta_description_reg';
        if (path.includes('reset-password')) descKey = 'meta_description_reset';
        const desc = document.querySelector('meta[name="description"]');
        if (desc) desc.content = translations[currentLang][descKey];
        const htmlKeys = ['reg_terms', 'google_terms_note'];

        document.querySelectorAll('[data-i18n]').forEach(el => {
            const key = el.getAttribute('data-i18n');
            if (translations[currentLang][key]) {
                if (htmlKeys.includes(key)) {
                    el.innerHTML = translations[currentLang][key];
                } else {
                    el.textContent = translations[currentLang][key];
                }
            }
        });

        document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
            const key = el.getAttribute('data-i18n-placeholder');
            if (translations[currentLang][key]) {
                el.placeholder = translations[currentLang][key];
            }
        });

        const langToggle = document.getElementById('lang-toggle');
        if (langToggle) {
            langToggle.textContent = currentLang.toUpperCase();
            langToggle.title = currentLang === 'ru'
                ? 'Текущий язык: Русский (нажмите для EN)'
                : 'Current language: English (click for RU)';
        }

        try {
            window.dispatchEvent(new CustomEvent('lang-changed', { detail: { lang: currentLang } }));
        } catch (_) { }
    }

    window.applyAuthTranslations = applyAuthTranslations;
    applyAuthTranslations();

    const langToggle = document.getElementById('lang-toggle');
    if (langToggle) {
        langToggle.addEventListener('click', () => {
            const nextLang = getAuthLang() === 'ru' ? 'en' : 'ru';
            try { localStorage.setItem('valuon-lang', nextLang); } catch (_) { /* ignore */ }
            applyAuthTranslations(nextLang);
        });
    }

    window.addEventListener('storage', (e) => {
        if (e.key === 'valuon-lang') {
            const nextLang = e.newValue === 'en' || e.newValue === 'ru'
                ? e.newValue
                : (window.getValuonLang ? window.getValuonLang() : 'en');
            applyAuthTranslations(nextLang);
        }
    });

    document.querySelectorAll('input[required], select[required], textarea[required]').forEach(el => {
        const form = el.closest('form');
        if (!form || form.id === 'register-form' || form.id === 'login-form' || form.id === 'reset-form') return;
        const container = el.closest('.input-group') || el.parentNode;

        const error = document.createElement('div');
        error.className = 'field-error';
        const dot = document.createElement('span');
        dot.className = 'error-dot';
        error.appendChild(dot);
        error.appendChild(document.createTextNode(''));
        container.appendChild(error);

        form.addEventListener('submit', (e) => {
            const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
            const msg = lang === 'en' ? 'Please fill out this field' : 'Заполните это поле';
            el.setCustomValidity('');
            if (el.validity.valueMissing) {
                error.lastChild.textContent = msg;
                error.classList.add('visible');
                container.classList.remove('shake');
                void container.offsetWidth;
                container.classList.add('shake');
                setTimeout(() => container.classList.remove('shake'), 400);
                e.preventDefault();
            }
        }, true);

        el.addEventListener('input', () => {
            error.classList.remove('visible');
            container.classList.remove('shake');
            el.setCustomValidity('');
        });

        el.addEventListener('blur', () => {
            if (el.value) {
                error.classList.remove('visible');
            }
        });
    });
})();