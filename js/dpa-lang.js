const dpaTranslations = {
    ru: {
        dpa_back: "← На главную",
        dpa_title: "Соглашение об обработке данных (DPA)",
        meta_description: "Valuon — Соглашение об обработке данных (DPA) по ст. 28 GDPR для магазинов-партнёров, выпускающих цифровые чеки.",
        dpa_subtitle: "Стандартное соглашение об обработке персональных данных (GDPR Art. 28) для магазинов-партнёров Valuon.",
        dpa_updated: "Версия 2026-12 · Действует с 2 декабря 2026 г.",
        dpa_print_btn: "Сохранить / Печать PDF",

        dpa_toc_1: "Роли и область",
        dpa_toc_2: "Предмет обработки",
        dpa_toc_3: "Категории данных",
        dpa_toc_4: "Обязанности Processor",
        dpa_toc_5: "Безопасность (TOMs)",
        dpa_toc_6: "Субобработчики",
        dpa_toc_7: "Передача в ЕС",
        dpa_toc_8: "Утечки (72 ч)",
        dpa_toc_9: "Права и удаление",
        dpa_toc_10: "Аудит",
        dpa_toc_11: "Право и контакты",

        dpa_s1_title: "1. Область действия, роли сторон и присоединение",
        dpa_s1_p1: "Настоящее Соглашение об обработке данных («DPA») является неотъемлемой частью Условий использования Valuon между магазином-партнёром, регистрирующим точку в Valuon Business («Контролёр» или «Магазин»), и Valuon («Обработчик» / Processor) в соответствии со статьёй 28 Регламента (ЕС) 2016/679 (GDPR).",
        dpa_s1_p2: "Когда Магазин вводит email, номер телефона покупателя или состав покупки в бизнес-панели Valuon для выпуска цифрового чека, Магазин выступает Контролёром данных (Data Controller), а Valuon — Обработчиком данных (Data Processor), действующим строго по документированным инструкциям Магазина.",
        dpa_s1_p3: "Когда покупатель самостоятельно регистрирует личный аккаунт Valuon и хранит или загружает чеки в своё хранилище, Valuon выступает самостоятельным Контролёром в отношении такого потребительского аккаунта согласно Политике конфиденциальности.",
        dpa_s1_callout: "Порядок заключения DPA: Отмечая чекбокс согласия с DPA при регистрации магазина в Valuon Business, Магазин заключает настоящее соглашение в электронной форме. Valuon фиксирует дату/время акцепта и версию DPA в записи магазина в базе данных.",

        dpa_s2_title: "2. Предмет, срок, характер и цель обработки",
        dpa_s2_i1: "Предмет — Выпуск, криптографическая подпись, доставка/привязка, проверка подлинности и управление жизненным циклом (возвраты/аннулирование) цифровых чеков и гарантийных записей от имени Магазина.",
        dpa_s2_i2: "Срок — В течение всего срока действия бизнес-аккаунта Магазина в Valuon, а также в течение сроков хранения, обязательных по применимому налоговому и бухгалтерскому законодательству.",
        dpa_s2_i3: "Характер обработки — Сбор, структурированное хранение, криптографическое хеширование и подписание, автоматическая привязка к аккаунту покупателя (если он зарегистрирован), отображение, экспорт и удаление.",
        dpa_s2_i4: "Цель обработки — Выполнение поручения Магазина по предоставлению покупателям защищённых от подделки цифровых чеков и учёта гарантии.",

        dpa_s3_title: "3. Категории субъектов и персональных данных",
        dpa_s3_th1: "Категория",
        dpa_s3_th2: "Описание",
        dpa_s3_r1_c1: "Субъекты данных",
        dpa_s3_r1_c2: "Конечные покупатели (клиенты), совершающие покупки у Магазина и получающие цифровой чек.",
        dpa_s3_r2_c1: "Идентификаторы покупателя",
        dpa_s3_r2_c2: "Email и/или номер телефона покупателя, введённые Магазином для привязки чека (опционально — чек можно выпустить анонимно по QR/PDF).",
        dpa_s3_r3_c1: "Данные сделки и гарантии",
        dpa_s3_r3_c2: "Номер чека, дата и время покупки, позиции, количество, цены, НДС, способ оплаты, срок гарантии и статус возврата/аннулирования.",
        dpa_s3_r4_c1: "Особые категории (ст. 9 GDPR)",
        dpa_s3_r4_c2: "Намеренно не собираются. Магазин обязуется не вносить в поля чека медицинские, биометрические или иные чувствительные данные по ст. 9 GDPR.",

        dpa_s4_title: "4. Обязательства Обработчика (GDPR ст. 28(3))",
        dpa_s4_p1: "При обработке данных клиентов Магазина Valuon принимает на себя следующие обязательства:",
        dpa_s4_i1: "Документированные инструкции — Обрабатывать персональные данные исключительно по документированным инструкциям Магазина (выраженным через интерфейс Valuon Business, API и настоящие условия), если иное не требуется правом ЕС или государства-члена. Valuon незамедлительно уведомит Магазин, если сочтёт инструкцию нарушающей GDPR.",
        dpa_s4_i2: "Конфиденциальность — Обеспечивать, чтобы все сотрудники и подрядчики, имеющие доступ к персональным данным, были связаны строгими обязательствами о конфиденциальности.",
        dpa_s4_i3: "Запрет вторичного коммерческого использования — Никогда не продавать, не передавать в аренду, не использовать для рекламного профилирования или сторонних маркетинговых рассылок данные клиентов Магазина.",
        dpa_s4_i4: "Содействие в соблюдении GDPR — Оказывать Магазину разумное содействие с учётом характера обработки в выполнении обязанностей по ст. 32–36 GDPR (безопасность, уведомления об инцидентах, DPIA и консультации с надзорным органом).",

        dpa_s5_title: "5. Технические и организационные меры безопасности (TOMs — ст. 32)",
        dpa_s5_p1: "Valuon применяет современные технические и организационные меры защиты, соразмерные рискам:",
        dpa_s5_i1: "Хранение данных в ЕС — Основная база данных PostgreSQL и хранилище чеков размещены в Европейском союзе (Франкфурт, Германия — AWS eu-central-1 через Supabase).",
        dpa_s5_i2: "Шифрование при передаче и хранении — Все соединения защищены TLS 1.2+/HTTPS; диски баз данных и резервные копии шифруются в покое (AES-256).",
        dpa_s5_i3: "Строгая изоляция арендаторов — Политики Row Level Security (RLS) на уровне СУБД гарантируют, что каждый Магазин видит только свои точки, кассы и чеки.",
        dpa_s5_i4: "Серверная изоляция ключей — Приватные ключи подписи Ed25519 генерируются и хранятся исключительно на сервере и никогда не передаются в браузер.",
        dpa_s5_i5: "Неизменяемый аудит — Выпущенные чеки подписываются криптографически, а события жизненного цикла (возвраты/аннулирования) фиксируются в неизменяемом журнале (append-only).",
        dpa_s5_i6: "Защита доступа и от злоупотреблений — Хеширование паролей, защита от ботов Cloudflare Turnstile на формах входа и регистрации, глобальный отзыв сессий.",

        dpa_s6_title: "6. Авторизованные субобработчики (Sub-processors)",
        dpa_s6_p1: "Магазин предоставляет общее письменное разрешение на привлечение указанных ниже субобработчиков. Valuon возлагает на каждого субобработчика обязательства по защите данных, эквивалентные настоящему DPA, и несёт ответственность за их действия согласно ст. 28(4) GDPR.",
        dpa_s6_th1: "Субобработчик",
        dpa_s6_th2: "Роль / вид обработки",
        dpa_s6_th3: "Локация / гарантии",
        dpa_s6_r1_c2: "Управляемая БД PostgreSQL, аутентификация, Edge Functions, хранение файлов",
        dpa_s6_r1_c3: "Франкфурт, Германия (ЕС — eu-central-1)",
        dpa_s6_r2_c2: "Хостинг веб-приложения и CDN-доставка (персональные данные чеков не хранятся)",
        dpa_s6_r2_c3: "ЕС / Global Edge (EU SCCs и DPF)",
        dpa_s6_r3_c2: "Защита от ботов (Turnstile) на формах входа и регистрации",
        dpa_s6_r3_c3: "ЕС / Global Edge (EU SCCs и DPF)",
        dpa_s6_r4_c2: "Опциональная привязка телефона и мгновенные уведомления по выбору покупателя (@Valuonbot)",
        dpa_s6_r4_c3: "Только если покупатель сам подключил",
        dpa_s6_p2: "Valuon обновляет эту страницу и заранее (как правило, минимум за 14 дней) уведомляет о добавлении или замене ключевого субобработчика, обрабатывающего персональные данные клиентов, предоставляя Магазину возможность заявить обоснованное возражение.",

        dpa_s7_title: "7. Трансграничная передача данных",
        dpa_s7_p1: "Основные персональные данные, чеки и загруженные файлы хранятся в пределах Европейской экономической зоны (Франкфурт, Германия). Если вспомогательный инфраструктурный субобработчик обрабатывает технические метаданные маршрутизации или аутентификации за пределами ЕЭЗ, такая передача регулируется главой V GDPR на основании Стандартных договорных положений Еврокомиссии (SCCs) и/или EU–US Data Privacy Framework (DPF).",

        dpa_s8_title: "8. Уведомление об инцидентах безопасности (Data Breach)",
        dpa_s8_p1: "Valuon обязуется уведомить Магазин без неоправданной задержки — и в любом случае в течение 72 часов — с момента обнаружения нарушения безопасности персональных данных, затрагивающего данные клиентов Магазина. Уведомление будет содержать характер инцидента, категории и примерное число затронутых записей, вероятные последствия и принятые или планируемые меры по устранению.",

        dpa_s9_title: "9. Права субъектов данных, возврат и удаление",
        dpa_s9_p1: "Valuon предоставляет встроенные инструменты самообслуживания для экспорта данных по ст. 15/20 GDPR (JSON и Excel) и удаления аккаунта по ст. 17 GDPR, а также оперативно помогает Магазину отвечать на запросы субъектов (доступ, исправление, удаление, ограничение или переносимость) по выпущенным чекам.",
        dpa_s9_p2: "При прекращении работы аккаунта Магазина или по его письменной инструкции Valuon удаляет либо обезличивает контактные идентификаторы покупателей (email/телефон) в непривязанных чеках в течение 30 дней, предварительно предоставляя Магазину возможность выгрузить реестр. Обезличенные коммерческие записи могут храниться только в объёме, требуемом применимым налоговым или бухгалтерским законодательством.",

        dpa_s10_title: "10. Аудит и подтверждение соответствия",
        dpa_s10_p1: "Valuon предоставляет Магазину всю разумно необходимую информацию для подтверждения соблюдения ст. 28 GDPR, включая ссылки на сертификации безопасности субобработчиков (например, отчёты SOC 2 Type II и ISO 27001 AWS/Supabase при наличии) и письменные ответы на разумные опросники по безопасности. Если по закону требуется очный аудит, он может проводиться не чаще одного раза в год с предварительным письменным уведомлением за 30 дней в рабочее время за счёт Магазина и при условии соблюдения конфиденциальности.",

        dpa_s11_title: "11. Применимое право и контакты по защите данных",
        dpa_s11_p1: "Настоящее DPA регулируется правом, применимым к Условиям использования Valuon, и толкуется в соответствии с GDPR (Регламент (ЕС) 2016/679). В случае противоречия между настоящим DPA и Условиями использования в части обработки персональных данных приоритет имеет настоящее DPA.",
        dpa_s11_p2: "По вопросам DPA, подписания индивидуального приложения для enterprise-клиентов, возражений по субобработчикам или запросов по защите данных пишите на:",
        dpa_location: "Таллин, Эстония (ЕС)",

        footer_nav_home: "Главная",
        footer_nav_about: "О нас",
        footer_nav_roadmap: "Дорожная карта",
        footer_nav_verify: "Проверка чека",
        footer_nav_privacy: "Конфиденциальность",
        footer_nav_terms: "Условия",
        footer_copyright: "© 2026 Valuon. Все права защищены."
    },
    en: {
        dpa_back: "← Back to Home",
        dpa_title: "Data Processing Agreement (DPA)",
        meta_description: "Valuon Data Processing Agreement (DPA) under GDPR Article 28 for EU and global partner merchants issuing digital receipts.",
        dpa_subtitle: "Standard GDPR Article 28 Data Processing Agreement for partner merchants issuing digital receipts through Valuon.",
        dpa_updated: "Version 2026-12 · Effective: December 2, 2026",
        dpa_print_btn: "Save / Print PDF",

        dpa_toc_1: "Scope & Roles",
        dpa_toc_2: "Processing Details",
        dpa_toc_3: "Data Categories",
        dpa_toc_4: "Processor Duties",
        dpa_toc_5: "Security (TOMs)",
        dpa_toc_6: "Sub-processors",
        dpa_toc_7: "EU Transfers",
        dpa_toc_8: "Breach Notice",
        dpa_toc_9: "Rights & Deletion",
        dpa_toc_10: "Audits",
        dpa_toc_11: "Governing Law & Contact",

        dpa_s1_title: "1. Scope, Roles, and Incorporation",
        dpa_s1_p1: "This Data Processing Agreement (\"DPA\") forms an integral part of the Valuon Terms of Service between the partner merchant registering a store in Valuon Business (\"Controller\" or \"Merchant\") and Valuon (\"Processor\"), in accordance with Article 28 of Regulation (EU) 2016/679 (General Data Protection Regulation — \"GDPR\").",
        dpa_s1_p2: "When a Merchant enters a customer's email address, phone number, or purchase details into the Valuon Business Panel to issue a digital receipt, the Merchant acts as the Data Controller and Valuon acts as the Data Processor processing that personal data strictly on the Merchant's documented instructions.",
        dpa_s1_p3: "Once a buyer independently registers a personal Valuon account and claims or uploads receipts into their own vault, Valuon acts as an independent Data Controller for that consumer account under our Privacy Policy.",
        dpa_s1_callout: "How this DPA is executed: By checking the DPA acceptance box when registering a shop in Valuon Business, the Merchant electronically executes this DPA. Valuon records the acceptance timestamp and DPA version in the shop's database record.",

        dpa_s2_title: "2. Subject Matter, Duration, Nature, and Purpose",
        dpa_s2_i1: "Subject matter — Issuance, cryptographic signing, delivery/binding, verification, and lifecycle management (refunds/voids) of digital purchase receipts and warranty records on behalf of the Merchant.",
        dpa_s2_i2: "Duration — For the duration of the Merchant's active business account on Valuon, plus any statutory retention period required by applicable tax or accounting law.",
        dpa_s2_i3: "Nature of processing — Collection, structured storage, cryptographic hashing/signing, automatic matching to a buyer's Valuon account (if registered), display, export, and deletion.",
        dpa_s2_i4: "Purpose of processing — Fulfilling the Merchant's request to provide tamper-proof digital receipts and warranty tracking to their customers.",

        dpa_s3_title: "3. Categories of Data Subjects and Personal Data",
        dpa_s3_th1: "Category",
        dpa_s3_th2: "Description",
        dpa_s3_r1_c1: "Data subjects",
        dpa_s3_r1_c2: "End customers (buyers) who make purchases from the Merchant and request or receive a digital receipt.",
        dpa_s3_r2_c1: "Customer identifiers",
        dpa_s3_r2_c2: "Customer email address and/or phone number entered by the Merchant to bind the receipt (optional — receipts can also be issued anonymously via QR/PDF).",
        dpa_s3_r3_c1: "Transaction & warranty data",
        dpa_s3_r3_c2: "Receipt number, purchase date/time, purchased items, quantities, prices, VAT breakdown, payment method, warranty period, and refund/void status.",
        dpa_s3_r4_c1: "Special categories (Art. 9)",
        dpa_s3_r4_c2: "None intentionally collected. Merchants must not enter sensitive health, biometric, or other GDPR Article 9 data into receipt fields.",

        dpa_s4_title: "4. Processor Obligations (GDPR Art. 28(3))",
        dpa_s4_p1: "Valuon commits to the following binding obligations when processing Merchant Customer Data:",
        dpa_s4_i1: "Documented instructions — Process personal data solely on documented instructions from the Merchant (as expressed through the Valuon Business Panel, API, and these terms), unless required by Union or Member State law. Valuon will immediately inform the Merchant if an instruction appears to infringe the GDPR.",
        dpa_s4_i2: "Confidentiality — Ensure that all personnel and contractors authorized to process personal data are bound by strict contractual or statutory confidentiality obligations.",
        dpa_s4_i3: "No secondary commercial use — Never sell, rent, profile for advertising, or use Merchant Customer Data for marketing campaigns unrelated to delivering the receipt service.",
        dpa_s4_i4: "Assistance with GDPR compliance — Assist the Merchant, taking into account the nature of processing, in fulfilling obligations under GDPR Articles 32–36 (security, breach notifications, DPIAs, and prior consultations).",

        dpa_s5_title: "5. Technical and Organizational Measures (TOMs — Art. 32)",
        dpa_s5_p1: "Valuon maintains industry-standard technical and organizational safeguards appropriate to the risk:",
        dpa_s5_i1: "EU data residency — Primary PostgreSQL database and receipt storage hosted in the European Union (Frankfurt, Germany — AWS eu-central-1 via Supabase).",
        dpa_s5_i2: "Encryption in transit and at rest — All client-server and service-to-service connections enforce TLS 1.2+/HTTPS; database volumes and backups are encrypted at rest (AES-256).",
        dpa_s5_i3: "Strict tenant isolation — Database-level Row Level Security (RLS) policies enforce that each Merchant can only access its own shops, terminals, and receipts.",
        dpa_s5_i4: "Server-side key isolation — Merchant Ed25519 private signing keys are generated and stored exclusively on the server and are never exposed to the browser.",
        dpa_s5_i5: "Tamper-evident auditability — Issued receipts are cryptographically signed, and lifecycle events (refunds/voids) are recorded in an append-only event log.",
        dpa_s5_i6: "Access & abuse protection — Password hashing, Cloudflare Turnstile bot protection on authentication endpoints, and global session revocation.",

        dpa_s6_title: "6. Authorized Sub-processors",
        dpa_s6_p1: "The Merchant grants general written authorization for Valuon to engage the sub-processors listed below. Valuon imposes data protection obligations equivalent to this DPA on each sub-processor and remains liable for their performance under GDPR Art. 28(4).",
        dpa_s6_th1: "Sub-processor",
        dpa_s6_th2: "Role / Processing Activity",
        dpa_s6_th3: "Location / Safeguards",
        dpa_s6_r1_c2: "Managed PostgreSQL database, authentication, Edge Functions, file storage",
        dpa_s6_r1_c3: "Frankfurt, Germany (EU — eu-central-1)",
        dpa_s6_r2_c2: "Web application hosting and global edge delivery (no receipt PII stored)",
        dpa_s6_r2_c3: "EU / Global Edge (EU SCCs & DPF)",
        dpa_s6_r3_c2: "Bot protection (Turnstile) on sign-in and registration forms",
        dpa_s6_r3_c3: "EU / Global Edge (EU SCCs & DPF)",
        dpa_s6_r4_c2: "Optional buyer-initiated phone verification and instant alerts (@Valuonbot)",
        dpa_s6_r4_c3: "Used only if buyer opts in",
        dpa_s6_p2: "Valuon will update this page and provide reasonable advance notice (at least 14 days where practicable) before adding or replacing a core sub-processor that processes customer personal data, giving the Merchant the opportunity to object on reasonable data protection grounds.",

        dpa_s7_title: "7. International Data Transfers",
        dpa_s7_p1: "Core personal data, receipts, and uploaded attachments are stored within the European Economic Area (Frankfurt, Germany). Where an auxiliary infrastructure sub-processor processes technical routing or authentication metadata outside the EEA, such transfer is governed by Chapter V of the GDPR via the European Commission's Standard Contractual Clauses (SCCs) and/or the EU–US Data Privacy Framework (DPF).",

        dpa_s8_title: "8. Personal Data Breach Notification",
        dpa_s8_p1: "Valuon will notify the Merchant without undue delay — and in any event within 72 hours — after becoming aware of a Personal Data Breach affecting Merchant Customer Data. The notification will include the nature of the breach, categories and approximate number of affected records, likely consequences, and the measures taken or proposed to mitigate its effects.",

        dpa_s9_title: "9. Data Subject Rights, Return, and Deletion",
        dpa_s9_p1: "Valuon provides built-in self-service tools for GDPR Art. 15/20 data export (JSON & Excel) and Art. 17 account erasure, and will promptly assist the Merchant in responding to any data subject request (access, rectification, erasure, restriction, or portability) relating to issued receipts.",
        dpa_s9_p2: "Upon termination of the Merchant's account or upon written instruction, Valuon will delete or anonymize customer personal identifiers (email/phone) from pending receipts within 30 days, while allowing the Merchant to export its ledger beforehand. Anonymized commercial transaction records may be retained only to the extent required by applicable EU/national accounting or tax law.",

        dpa_s10_title: "10. Audits and Compliance Demonstration",
        dpa_s10_p1: "Valuon will make available to the Merchant all information reasonably necessary to demonstrate compliance with GDPR Article 28, including sub-processor security certifications (such as AWS/Supabase SOC 2 Type II and ISO 27001 reports where available) and written responses to reasonable compliance questionnaires. If an on-site audit is legally required, it may be conducted once per year with 30 days' prior written notice during normal business hours at the Merchant's expense and subject to confidentiality.",

        dpa_s11_title: "11. Governing Law and Data Protection Contact",
        dpa_s11_p1: "This DPA is governed by the laws applicable to the Valuon Terms of Service and interpreted in accordance with the GDPR (Regulation (EU) 2016/679). In the event of any conflict between this DPA and the Terms of Service regarding the processing of personal data, this DPA shall prevail.",
        dpa_s11_p2: "For DPA inquiries, signed enterprise addenda, sub-processor objections, or data protection requests, contact:",
        dpa_location: "Tallinn, Estonia (EU)",

        footer_nav_home: "Home",
        footer_nav_about: "About",
        footer_nav_roadmap: "Roadmap",
        footer_nav_verify: "Verify Receipt",
        footer_nav_privacy: "Privacy",
        footer_nav_terms: "Terms",
        footer_copyright: "© 2026 Valuon. All rights reserved."
    }
};

let currentLang = (window.getValuonLang ? window.getValuonLang() : 'en');

function applyDpaTranslations(lang, { persist = false } = {}) {
    const t = dpaTranslations[lang] || dpaTranslations.en;
    currentLang = lang;

    document.title = 'Valuon — ' + t.dpa_title;
    const desc = document.querySelector('meta[name="description"]');
    if (desc) desc.content = t.meta_description;

    document.querySelectorAll('[data-i18n]').forEach(el => {
        const key = el.getAttribute('data-i18n');
        if (!t[key]) return;
        const val = String(t[key]);
        if (/^dpa_s[245]_i\d+$/.test(key) && val.includes(' — ')) {
            const idx = val.indexOf(' — ');
            el.textContent = '';
            const strong = document.createElement('strong');
            strong.textContent = val.slice(0, idx);
            el.appendChild(strong);
            el.appendChild(document.createTextNode(val.slice(idx)));
        } else {
            el.textContent = val;
        }
    });

    const langBtn = document.getElementById('lang-toggle');
    if (langBtn) {
        const span = langBtn.querySelector('span');
        if (span) span.textContent = lang.toUpperCase();
    }
    document.documentElement.lang = lang;
    if (persist) {
        try { localStorage.setItem('valuon-lang', lang); } catch (_) { /* ignore */ }
    }
}

document.addEventListener('DOMContentLoaded', () => {
    applyDpaTranslations(currentLang);
    const langBtn = document.getElementById('lang-toggle');
    if (langBtn) {
        langBtn.addEventListener('click', () => {
            const nextLang = currentLang === 'ru' ? 'en' : 'ru';
            applyDpaTranslations(nextLang, { persist: true });
            window.dispatchEvent(new CustomEvent('lang-changed', { detail: { lang: nextLang } }));
        });
    }
});

window.addEventListener('storage', (e) => {
    if (e.key === 'valuon-lang') {
        const nextLang = e.newValue === 'en' || e.newValue === 'ru'
            ? e.newValue
            : (window.getValuonLang ? window.getValuonLang() : 'en');
        applyDpaTranslations(nextLang);
        window.dispatchEvent(new CustomEvent('lang-changed', { detail: { lang: nextLang } }));
    }
});
