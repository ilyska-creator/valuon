// Переводы для index.html вынесены в отдельный обычный (не module) скрипт.
//
// Раньше это всё жило внутри js/script.js — а он объявлен как
// type="module" и в первой же строке импортирует Supabase SDK с CDN
// (cdn.jsdelivr.net). Модуль не выполняет НИ ОДНОЙ строки кода, пока не
// разрешится этот импорт — то есть применение переводов ждало сетевого
// запроса к стороннему CDN, и пользователь на мгновение видел русский
// текст, зашитый в HTML, прежде чем он подменялся на английский (если
// выбран английский язык).
//
// Здесь скрипт обычный, подключён без defer/module, расположен в конце
// body — то есть выполняется сразу, как только браузер до него доходит,
// и не ждёт ни Supabase, ни DOMContentLoaded.

const translations = {
    ru: {
        page_title: "Valuon — Цифровые чеки и учёт гарантий",
        meta_description: "Храните цифровые чеки в облаке, отслеживайте сроки гарантии автоматически и проверяйте защищённые QR-чеки за секунду. Бесплатно для покупателей.",
        nav_features: "Возможности", nav_business: "Для бизнеса", nav_how: "Как это работает", nav_mission: "Миссия", nav_login: "Вход", nav_dashboard: "В кабинет", nav_verify: "Проверить чек",
        hero_title: 'Цифровые чеки <br>с защитой от подделки и отслеживанием гарантии',
        hero_desc: "Каждый чек подписан криптографически и проверяется за секунду. Подделать — невозможно, потерять — тоже.",

        hero_btn_start: "Начать бесплатно",
        hero_btn_dashboard: "Перейти в кабинет",
        hero_btn_login: "Войти в аккаунт",
        hero_btn_verify: "Проверить чек",
        scen_eyebrow: "Где Valuon экономит ваши деньги",
        scen_title: "Создан для ситуаций, где бумага подводит",
        scen_desc: "Термобумага выцветает, а PDF из почты подделывается за 30 секунд. Valuon решает обе проблемы.",
        scen_1_tag: "Гарантия",
        scen_1_title: "Выцветший чек перед сдачей по гарантии",
        scen_1_pain: "Ноутбук или наушники сломались за 2 месяца до конца гарантии — а бумажный чек выцвел или потерялся.",
        scen_1_solution: "Valuon хранит все чеки, серийные номера и PDF в одном поиске и напоминает за 30 дней до окончания гарантии.",
        scen_2_tag: "Перепродажа",
        scen_2_title: "Фейковые чеки на б/у технику",
        scen_2_pain: "Покупаете б/у iPhone или видеокарту с рук? Обычный PDF-чек легко отредактировать или нарисовать в фотошопе.",
        scen_2_solution: "Отсканируйте QR-код Valuon в браузере, чтобы проверить цифровую подпись магазина и живой статус возврата — без приложения и регистрации.",
        scen_3_tag: "Магазинам",
        scen_3_title: "Возвратный фрод со старыми чеками",
        scen_3_pain: "Покупатели сохраняют скриншот или распечатку чека после возврата и пытаются повторно сдать товар или получить гарантию.",
        scen_3_solution: "При возврате или аннулировании чека в Valuon Business его статус на странице QR-проверки обновляется мгновенно.",
        cmp_eyebrow: "Сравнение",
        cmp_title: "Бумажный чек vs PDF на почту vs Valuon",
        cmp_desc: "Почему криптографически подтверждённый цифровой чек лучше термобумаги и обычных PDF.",
        cmp_col_feature: "Возможность",
        cmp_col_paper: "Бумажный чек",
        cmp_col_pdf: "PDF на почту",
        cmp_r1: "Не выцветает и не теряется",
        cmp_r2: "Защищённая цифровая подпись",
        cmp_r3: "Живой статус возврата и аннулирования",
        cmp_r4: "Автоматический отсчёт гарантии и напоминания",
        cmp_r5: "Проверка в браузере без приложения",
        faq_eyebrow: "Частые вопросы",
        faq_title: "Ответы на главные вопросы",
        faq_1_q: "Заменяет ли Valuon сертифицированную налоговую кассу?",
        faq_1_a: "Нет. Цифровая подпись Valuon подтверждает, что чек выпущен конкретным магазином, не изменялся и показывает актуальный статус возврата/аннулирования. В странах, где закон требует сертифицированную фискальную кассу, Valuon дополняет, а не заменяет официальный фискальный документ.",
        faq_2_q: "Нужно ли покупателю устанавливать приложение для проверки чека?",
        faq_2_a: "Нет — для проверки чека не нужны ни приложение, ни аккаунт. Достаточно отсканировать QR-код или открыть ссылку в браузере на телефоне или ПК. Бесплатный аккаунт открывает автосинхронизацию чеков и напоминания о гарантии за 30 дней.",
        faq_3_q: "Как Valuon помогает при покупке или продаже б/у техники?",
        faq_3_a: "В отличие от обычного PDF, который легко подделать, чек Valuon содержит проверяемую подпись магазина и живой статус. Покупатель б/у техники может отсканировать QR-код и убедиться в дате покупки, составе и том, что чек не был возвращён или аннулирован.",
        faq_4_q: "Где хранятся данные и соответствует ли Valuon требованиям GDPR?",
        faq_4_a1: "Основная база данных и файлы чеков размещены в Европейском союзе (Франкфурт, Германия). Пользователи могут выгрузить все свои данные (JSON/Excel) или удалить аккаунт в любой момент в Настройках, а магазины-партнёры получают встроенное",
        faq_4_dpa_link: "Соглашение об обработке данных (DPA, ст. 28 GDPR)",
        faq_5_q: "Сколько стоит Valuon?",
        faq_5_a: "Для покупателей Valuon полностью бесплатен. Для магазинов и независимого ритейла ранний доступ сейчас также бесплатен — без привязки банковской карты.",
        demo_qr_verified: "Чек подлинный",
        demo_processing: "Проверяем подпись...",
        demo_signature_verified: "Цифровая подпись подтверждена",
        demo_store: "TechStore Tallinn",
        demo_item1: "MacBook Air M2",
        demo_item2: "Magic Cover",
        demo_item3: "AppleCare+",
        demo_total_label: "Итого:",
        demo_loader_scan: "Сканируем QR…",
        demo_loader_check: "Проверяем подпись…",
        demo_loader_result: "Формируем результат…",

        float_receipt: "Чек сохранен", float_instant: "За секунду",
        feat_eyebrow: "Для покупателей",
        feat_title: "Всё, что нужно <br>для ваших покупок и чеков",
        feat_desc: "Работает уже сегодня с чеками из любых магазинов — и автоматически проверяет подлинность у магазинов-партнёров Valuon.",
        feat_1_title: "Личный сейф покупок и чеков",
        feat_1_desc: "Храните фото и PDF чеков из любых магазинов вместе с серийными номерами и ценами с быстрым поиском. Никаких выцветших бумажек.",
        feat_2_title: "Подтверждённые чеки от партнёров",
        feat_2_desc: "Когда магазин использует Valuon, чек автоматически появляется в вашем кабинете по email или номеру телефона — с защищённой цифровой подписью, которую невозможно изменить.",
        feat_3_title: "Умный контроль гарантии",
        feat_3_desc: "Автоматический расчёт остатка дней, предупреждение в кабинете за 30 дней до окончания и экспорт напоминания в календарь в один клик.",
        biz_eyebrow: "Для бизнеса",
        biz_title: "Valuon для магазинов и продавцов",
        biz_desc: "Выписывайте защищённые цифровые чеки за секунды — для магазинов техники, шоурумов, мастерских и независимого ритейла.",
        biz_1_title: "Выписка чека за 15 секунд",
        biz_1_desc: "Позиции, НДС, скидки и гарантия по каждому товару. Отправка клиенту на email, телефон, в WhatsApp, Telegram или PDF с QR — без сложной интеграции кассы.",
        biz_2_title: "Подлинный чек, которому доверяют",
        biz_2_desc: "Надёжная цифровая подпись и мгновенная проверка по QR. Покупатель уверен в подлинности покупки, а ваш магазин выделяется прозрачностью и сервисом.",
        biz_3_title: "Умные возвраты и аннулирование",
        biz_3_desc: "Полный или частичный возврат по позициям и аннулирование в один клик. Статус чека мгновенно обновляется в реестре и по QR-ссылке — старый чек после возврата не выдать за действующий.",
        biz_4_title: "Аналитика, кассы и экспорт",
        biz_4_desc: "Выручка, средний чек, графики по периодам, несколько касс и полная выгрузка отчётов в Excel и CSV.",
        biz_btn: "Открыть магазин",
        biz_subtext: "Бесплатно на этапе раннего доступа · Без привязки карты",
        ver_eyebrow: "Верификация",
        ver_title: "Проверка чеков Valuon за секунду",
        ver_desc: "Не нужно устанавливать приложения. Откройте камеру в браузере, чтобы проверить подлинность чека, выпущенного в Valuon, и его актуальный статус.",
        ver_1_title: "Сканируйте QR-код Valuon",
        ver_1_desc: "Наведите камеру на QR-код с цифрового чека Valuon. Работает прямо в браузере на телефоне и ПК.",
        ver_2_title: "Подпись и живой статус",
        ver_2_desc: "Защищённая цифровая подпись (Ed25519) подтверждает подлинность чека и сразу показывает, активен он, возвращён или аннулирован.",
        ver_3_title: "Без регистрации",
        ver_3_desc: "Аккаунт не нужен. Проверка открыта для покупателей, магазинов и всех, кому нужно убедиться в подлинности чека.",
        ver_btn: "Проверить чек",
        ver_scope_note: "Проверка работает для цифровых чеков с QR-кодом Valuon — не для обычных бумажных чеков из неподключённых магазинов.",
        proc_title: "Путь чека — от кассы до вашего кабинета",
        proc_1_title: "Чек выпускается",
        proc_1_desc: "Магазин оформляет цифровой чек на ваш email или номер телефона — с защищённой цифровой подписью, подделать его или незаметно изменить данные невозможно.",
        proc_2_title: "Чек появляется в кабинете", proc_2_desc: "Если вы зарегистрированы в Valuon с этим email или телефоном, чек сам попадает в личный кабинет — без сканирования QR и лишних действий.",
        proc_3_title: "Гарантия отслеживается сама", proc_3_desc: "Срок гарантии считается автоматически, а чек хранится в профиле — ничего не нужно запоминать или считать вручную.",
        vision_title: "Куда Valuon движется дальше",
        vision_desc: "Единая платформа, где каждый чек подписан цифровой подписью, а гарантия отслеживается автоматически. Сейчас — работающий MVP. Дальше — международные рынки, интеграция с кассами и доверие между покупателем и магазином.",
        vision_btn: "Читать Roadmap", footer_tagline: "Цифровые чеки, которым можно доверять.",
        footer_prod: "Продукт", footer_biz: "Для бизнеса", footer_roadmap: "Дорожная карта",
        footer_comp: "Компания", footer_about: "О нас", footer_privacy: "Политика конфиденциальности", footer_terms: "Условия пользования", footer_dpa: "DPA (GDPR)", footer_social: "Соцсети", footer_contact: "Контакты", footer_location: "Таллин, Эстония (ЕС)",
        footer_copyright: "© 2026 Valuon. Все права защищены."
    },
    en: {
        page_title: "Valuon — Digital Receipts & Warranty Tracking",
        meta_description: "Store digital receipts in the cloud, track warranties automatically, and verify tamper-proof QR receipts in seconds. Free for buyers, built for stores.",
        nav_features: "Features", nav_business: "For Business", nav_how: "How it works", nav_mission: "Mission", nav_login: "Login", nav_dashboard: "Dashboard", nav_verify: "Verify Receipt",
        hero_title: 'Tamper-proof <br>digital receipts',
        hero_desc: "Every receipt is cryptographically signed and verifiable in seconds. Impossible to forge, impossible to lose.",

        hero_btn_start: "Get Started Free",
        hero_btn_dashboard: "Go to Dashboard",
        hero_btn_login: "Sign In",
        hero_btn_verify: "Verify Receipt",
        scen_eyebrow: "Where Valuon saves you money",
        scen_title: "Built for real situations where paper fails",
        scen_desc: "Thermal paper fades and email PDFs can be forged in 30 seconds. Valuon solves both.",
        scen_1_tag: "Warranty",
        scen_1_title: "Faded receipt before a warranty claim",
        scen_1_pain: "A laptop or headphone fails 2 months before the 2-year EU warranty ends — and the paper receipt is unreadable or lost.",
        scen_1_solution: "Valuon stores every receipt, serial number, and PDF in one searchable vault with automatic 30-day expiry alerts.",
        scen_2_tag: "Resale",
        scen_2_title: "Fake receipts on used electronics",
        scen_2_pain: "Buying a used iPhone or GPU on eBay or Kleinanzeigen? A PDF receipt is trivial to fake or edit in Photoshop.",
        scen_2_solution: "Scan the Valuon QR in any browser to verify the store's digital signature and live refund status — no app or account needed.",
        scen_3_tag: "Retail",
        scen_3_title: "Return fraud with old receipts",
        scen_3_pain: "Customers screenshot or print a receipt after a refund and try to claim a warranty or second return later.",
        scen_3_solution: "When a shop refunds or voids a receipt in Valuon Business, its live QR verification status updates immediately.",
        cmp_eyebrow: "Comparison",
        cmp_title: "Paper Receipt vs Email PDF vs Valuon",
        cmp_desc: "Why a cryptographically verified digital receipt beats thermal paper and static PDFs.",
        cmp_col_feature: "Feature",
        cmp_col_paper: "Paper Receipt",
        cmp_col_pdf: "Email PDF",
        cmp_r1: "Never fades or gets lost",
        cmp_r2: "Tamper-proof digital signature",
        cmp_r3: "Live refund & void status check",
        cmp_r4: "Automatic warranty countdown & alerts",
        cmp_r5: "Browser verification without an app",
        faq_eyebrow: "FAQ",
        faq_title: "Common questions",
        faq_1_q: "Does Valuon replace a certified fiscal cash register?",
        faq_1_a: "No. Valuon's digital signature proves that a receipt was issued by the merchant and has not been altered, and shows its live refund or void status. In countries that legally require a certified fiscal cash register, Valuon complements — rather than replaces — the official fiscal receipt.",
        faq_2_q: "Does the buyer need to install an app to verify a receipt?",
        faq_2_a: "No app and no account are required to verify a Valuon receipt. Anyone can scan the QR code or open the verification link directly in their mobile or desktop browser. Creating a free account unlocks automatic receipt sync and 30-day warranty expiry alerts.",
        faq_3_q: "How does Valuon help when buying or selling used electronics?",
        faq_3_a: "Unlike a static PDF that can be edited in seconds, a Valuon receipt carries a verifiable store signature and live status. A secondhand buyer can scan the QR code to confirm the purchase date, items, and that the receipt was never refunded or voided.",
        faq_4_q: "Where is data stored and is Valuon GDPR-compliant?",
        faq_4_a1: "Core database and receipt files are hosted in the European Union (Frankfurt, Germany). Users can export all their data (JSON/Excel) or delete their account at any time in Settings, and partner shops receive a built-in",
        faq_4_dpa_link: "GDPR Art. 28 Data Processing Agreement (DPA)",
        faq_5_q: "How much does Valuon cost?",
        faq_5_a: "Valuon is completely free for buyers. For partner shops and independent retailers, early access is currently free with no credit card required.",
        demo_qr_verified: "Verified Authentic",
        demo_processing: "Verifying signature...",
        demo_signature_verified: "Tamper-proof signature verified",
        demo_store: "TechStore Tallinn",
        demo_item1: "MacBook Air M2",
        demo_item2: "Magic Cover",
        demo_item3: "AppleCare+",
        demo_total_label: "Total:",
        demo_loader_scan: "Scanning QR…",
        demo_loader_check: "Checking signature…",
        demo_loader_result: "Generating result…",
        float_receipt: "Receipt saved", float_instant: "Instant sync",
        feat_eyebrow: "For Buyers",
        feat_title: "Everything you need <br>for your purchases and receipts",
        feat_desc: "Works right away for receipts from any store — and unlocks automatic verification at Valuon partner stores.",
        feat_1_title: "All Your Receipts, Organized",
        feat_1_desc: "Store receipt photos and PDFs from any store alongside serial numbers and prices with instant search. No more faded paper.",
        feat_2_title: "Verified Partner Receipts",
        feat_2_desc: "When a store uses Valuon, your receipt automatically appears in your Valuon account (matched by your email or phone) with a tamper-proof digital signature that cannot be altered.",
        feat_3_title: "Smart Warranty Tracking",
        feat_3_desc: "Automatic countdown of remaining warranty days, alerts in your dashboard 30 days before expiry, and one-click export to your calendar.",
        biz_eyebrow: "For Business",
        biz_title: "Valuon for Retail & Merchants",
        biz_desc: "Issue verified digital receipts in seconds — built for electronics stores, showrooms, repair shops, and independent retail.",
        biz_1_title: "Issue in 15 Seconds",
        biz_1_desc: "Line items, VAT, discounts, and per-item warranty. Send via email, phone, WhatsApp, Telegram, or PDF with QR — no complex POS integration needed.",
        biz_2_title: "Verified Receipts That Build Trust",
        biz_2_desc: "Bank-grade digital signatures and instant QR verification. Customers know their purchase is genuine, and your store stands out with transparent service.",
        biz_3_title: "Smart Refunds & Voiding",
        biz_3_desc: "Full or partial per-item refunds and one-click voiding. Receipt status updates live in the registry and on the QR page, so a refunded receipt cannot be reused.",
        biz_4_title: "Analytics, Registers & Export",
        biz_4_desc: "Revenue, average ticket, period charts, multiple POS registers, and full Excel/CSV export.",
        biz_btn: "Start Issuing Receipts",
        biz_subtext: "Free during Early Access · No credit card required",
        ver_eyebrow: "Verification",
        ver_title: "Verify Valuon Receipts in Seconds",
        ver_desc: "No app required. Open your browser camera to verify any receipt issued through Valuon and check its live status.",
        ver_1_title: "Scan the Valuon QR",
        ver_1_desc: "Point your camera at the QR code on a Valuon receipt. Works right in the browser on phone and desktop.",
        ver_2_title: "Signature & Live Status",
        ver_2_desc: "A bank-grade digital signature (Ed25519) confirms the receipt is authentic and shows in real time whether it is active, refunded, or voided.",
        ver_3_title: "No Registration Needed",
        ver_3_desc: "No account required. Verification is open to buyers, stores, and anyone checking a receipt.",
        ver_btn: "Verify Receipt",
        ver_scope_note: "Works for digital receipts issued with a Valuon QR code — not legacy paper receipts from unconnected stores.",
        proc_title: "The life of a receipt — from checkout to your account",
        proc_1_title: "Receipt is issued",
        proc_1_desc: "The store issues a digital receipt to your email or phone number — protected by a tamper-proof signature, so it can't be forged or quietly altered.",
        proc_2_title: "It lands in your account", proc_2_desc: "If you're registered with Valuon under that email or phone, the receipt appears in your account automatically — no QR scanning, no extra steps.",
        proc_3_title: "Warranty tracks itself", proc_3_desc: "The warranty period is calculated automatically and the receipt stays in your profile — nothing to remember or track by hand.",
        vision_title: "Where Valuon is headed next",
        vision_desc: "One standard for tamper-proof digital receipts and automatic warranty tracking — with POS integrations, ownership transfers, and global rollout on the roadmap.",
        vision_btn: "Read Roadmap", footer_tagline: "Digital receipts you can trust.",
        footer_prod: "Product", footer_biz: "For Business", footer_roadmap: "Roadmap",
        footer_comp: "Company", footer_about: "About Us", footer_privacy: "Privacy Policy", footer_terms: "Terms of Use", footer_dpa: "DPA (GDPR)", footer_social: "Socials", footer_contact: "Contact", footer_location: "Tallinn, Estonia (EU)",
        footer_copyright: "© 2026 Valuon. All rights reserved."
    }
};

let currentLang = (window.getValuonLang ? window.getValuonLang() : 'en');
let qrDemoLoader = null;

function getDict(lang) {
    return translations[lang] || translations.ru;
}

function getDemoLoaderPhrases() {
    const t = getDict(currentLang);
    return [t.demo_loader_scan, t.demo_loader_check, t.demo_loader_result];
}

function applyTranslations() {
    const t = getDict(currentLang);
    document.documentElement.lang = currentLang === 'en' ? 'en' : 'ru';
    document.title = t.page_title;
    const descEl = document.querySelector('meta[name="description"]');
    if (descEl && t.meta_description) descEl.content = t.meta_description;
    const htmlKeys = ['hero_title', 'feat_title'];

    document.querySelectorAll('[data-i18n]').forEach(el => {
        const key = el.getAttribute('data-i18n');
        if (t[key]) {
            if (htmlKeys.includes(key)) {
                el.innerHTML = t[key];
            } else {
                el.textContent = t[key];
            }
        }
    });

    document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
        const key = el.getAttribute('data-i18n-placeholder');
        if (t[key]) el.placeholder = t[key];
    });

    const langToggle = document.getElementById('lang-toggle');
    if (langToggle) {
        langToggle.textContent = currentLang.toUpperCase();
        langToggle.title = currentLang === 'ru'
            ? 'Текущий язык: Русский (нажмите для EN)'
            : 'Current language: English (click for RU)';
    }

    if (qrDemoLoader) qrDemoLoader.setPhrases(getDemoLoaderPhrases());
}

const qrDemoEl = document.getElementById('qr-demo-loader');
if (qrDemoEl && typeof RotatingTextLoader !== 'undefined') {
    qrDemoLoader = new RotatingTextLoader(qrDemoEl, getDemoLoaderPhrases(), { autoRotate: false });
}

function hasLocalAuthSession() {
    try {
        const tokenRe = /^sb-[a-z0-9-]+-auth-token$/i;
        for (const storage of [sessionStorage, localStorage]) {
            for (let i = 0; i < storage.length; i++) {
                const k = storage.key(i);
                if (!k || !tokenRe.test(k)) continue;
                const raw = storage.getItem(k);
                if (!raw) continue;
                const parsed = JSON.parse(raw);
                if (parsed && parsed.access_token) return true;
            }
        }
        return false;
    } catch (_) {
        return false;
    }
}

function setHomeAuthUI(isLoggedIn) {
    const navCta = document.querySelector('.nav-list .controls a.btn');
    if (navCta) {
        navCta.href = isLoggedIn ? '/dashboard' : '/login';
        navCta.setAttribute('data-i18n', isLoggedIn ? 'nav_dashboard' : 'nav_login');
    }

    const heroPrimary = document.querySelector('.hero-actions a.btn-primary');
    if (heroPrimary) {
        heroPrimary.href = isLoggedIn ? '/dashboard' : '/register';
        const labelEl = heroPrimary.querySelector('[data-i18n]') || heroPrimary;
        labelEl.setAttribute('data-i18n', isLoggedIn ? 'hero_btn_dashboard' : 'hero_btn_start');
    }

    document.querySelectorAll('.hero-actions a[href="/login"], .hero-actions a[href="login.html"]').forEach(link => {
        link.hidden = isLoggedIn;
        link.style.display = isLoggedIn ? 'none' : '';
    });

    applyTranslations();
}

window.applyIndexTranslations = applyTranslations;
window.setHomeAuthUI = setHomeAuthUI;
if (hasLocalAuthSession()) {
    setHomeAuthUI(true);
} else {
    applyTranslations();
}

const langToggle = document.getElementById('lang-toggle');
if (langToggle) {
    langToggle.addEventListener('click', () => {
        currentLang = currentLang === 'ru' ? 'en' : 'ru';
        localStorage.setItem('valuon-lang', currentLang);
        applyTranslations();
    });
}

window.addEventListener('storage', (e) => {
    if (e.key === 'valuon-lang') {
        currentLang = e.newValue === 'en' ? 'en' : 'ru';
        applyTranslations();
    }
});

// Smooth anchor scroll & navbar scroll state (independent of Supabase CDN)
(function initLandingNav() {
    const navbar = document.querySelector('.navbar');

    document.querySelectorAll('a[href^="#"]').forEach(anchor => {
        anchor.addEventListener('click', function (e) {
            e.preventDefault();

            const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            const targetId = this.getAttribute('href');
            if (targetId === '#') {
                window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
                return;
            }

            const target = document.querySelector(targetId);
            if (target) {
                window.scrollTo({ top: target.offsetTop - 80, behavior: reduced ? 'auto' : 'smooth' });
            }
        });
    });

    if (navbar) {
        const updateNavbarScrollState = () => {
            navbar.classList.toggle('scrolled', window.scrollY > 12);
        };
        updateNavbarScrollState();
        window.addEventListener('scroll', updateNavbarScrollState, { passive: true });
    }

    // One-time confirmation banner after GDPR account deletion redirect
    try {
        const params = new URLSearchParams(window.location.search);
        if (params.get('account_deleted') === '1') {
            params.delete('account_deleted');
            const qs = params.toString();
            history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`);
            const isRu = (window.getValuonLang ? window.getValuonLang() : document.documentElement.lang) === 'ru';
            const banner = document.createElement('div');
            banner.setAttribute('role', 'status');
            banner.style.cssText = 'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:9999;background:var(--card-bg,#0f172a);color:var(--text-main,#fff);border:1px solid var(--border,rgba(255,255,255,0.14));padding:12px 18px;border-radius:14px;box-shadow:0 12px 32px rgba(0,0,0,0.22);font-size:0.9rem;font-weight:600;display:flex;align-items:center;gap:10px;max-width:92vw;';
            banner.innerHTML = `<i class="fa-solid fa-circle-check" style="color:#10b981;"></i><span>${isRu ? 'Ваш аккаунт и личные данные удалены' : 'Your account and personal data have been deleted'}</span>`;
            document.body.appendChild(banner);
            setTimeout(() => banner.remove(), 5500);
        }
    } catch (_) { /* ignore */ }
    // Smooth FAQ accordion toggle
    document.querySelectorAll('.faq-trigger').forEach(btn => {
        btn.addEventListener('click', () => {
            const item = btn.closest('.faq-item');
            if (!item) return;
            const willOpen = !item.classList.contains('is-open');
            item.classList.toggle('is-open', willOpen);
            btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
        });
    });
})();
