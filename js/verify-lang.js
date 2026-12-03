const verifyTranslations = {
    ru: {
        page_title: 'Проверка цифрового чека по QR или PDF — Valuon',
        meta_description: 'Проверьте подлинность цифрового чека Valuon за секунду по QR-коду или загрузив фото и PDF. Криптографическая проверка подписи Ed25519 без регистрации.',
        title: 'Верификация чека',
        subtitle: 'Проверьте подлинность чека по QR-коду или загрузите фото/PDF',
        tab_scan: 'Сканировать',
        tab_upload: 'Фото / PDF',
        tab_code: 'Код / ссылка',
        code_title: 'Вставьте ссылку проверки или код подписи',
        code_placeholder: 'https://valuon.online/verify#sig=...',
        code_hint: 'Поддерживается ссылка проверки Valuon или код цифровой подписи Ed25519.',
        code_paste: 'Вставить',
        code_empty_err: 'Вставьте ссылку проверки или код подписи',
        scan_hint: 'Наведите камеру на QR-код',
        scan_btn_open: 'Открыть камеру',
        scan_btn_stop: 'Остановить',
        upload_title: 'Загрузите фото или PDF чека',
        upload_hint: 'JPG, PNG, PDF до 10 МБ',
        upload_btn: 'Проверить',
        retry_btn: 'Проверить другой чек',
        footer_text: 'Все данные проверяются по защищённому реестру.',
        footer_brand: 'Valuon — гарантия подлинности',
        verify_privacy_link: 'Политика конфиденциальности',
        verify_terms_link: 'Условия пользования',
        detail_receipt_number: 'Номер чека',
        detail_items: 'Состав чека',
        items_warranty_suffix: 'мес. гарантии',
        detail_date: 'Дата покупки',
        detail_register: 'Номер КСО',
        detail_amount: 'Сумма',
        detail_store: 'Продавец',
        detail_status: 'Привязка чека',
        scanning: 'QR найден, проверяем...',
        checking_sig: 'Проверяем подпись...',
        forming_result: 'Формируем результат...',
        decoding: 'Декодируем QR...',
        qr_not_found_text: 'QR-код не найден',
        verifying: 'Проверяем...',
        file_too_big: 'Файл слишком большой. Максимум 10 МБ.',
        result_success_title: 'Чек верифицирован',
        result_success_desc: 'Подпись чека действительна. Данные не были изменены.',
        result_success_badge: 'Подлинный',
        result_not_found_title: 'Чек не найден',
        result_not_found_desc: 'Чек с указанными данными не обнаружен в реестре. Возможно, он был выдан в другой системе.',
        result_not_found_badge: 'Не найден',
        result_invalid_title: 'Подпись недействительна',
        result_invalid_desc: 'Криптографическая подпись чека не прошла проверку. Данные были изменены после подписания.',
        result_invalid_badge: 'Недействителен',
        result_no_qr_title: 'QR-код не найден',
        result_error_title: 'Ошибка проверки',
        result_error_badge: 'Ошибка',
        result_no_qr_desc: 'На изображении не удалось обнаружить QR-код. Попробуйте другое фото.',
        result_error_desc: 'Произошла ошибка при проверке чека.',
        seller_verified: 'Привязан к аккаунту покупателя',
        seller_pending: 'Не привязан к аккаунту покупателя',
        rpc_error: 'Ошибка доступа к реестру',
        crypto_error: 'Ваш браузер не поддерживает криптографию Ed25519.',
        internal_error: 'Внутренняя ошибка при проверке',
        shop_not_found: 'Магазин не найден',
        rate_limited: 'Слишком много попыток проверки. Подождите минуту и попробуйте снова.',
        file_type_not_supported: 'Неподдерживаемый тип файла. Загрузите изображение или PDF.',
        scan_error: 'Ошибка при обработке изображения',
        file_error: 'Ошибка при обработке файла',
        copy_btn: 'Копировать результат',
        crypto_summary: 'Криптографическая проверка (Ed25519)',
        crypto_algo: 'Алгоритм',
        crypto_version: 'Формат подписи',
        crypto_version_v2: 'v2 · Расширенная',
        crypto_version_v1: 'v1 · Базовая',
        crypto_scope: 'Защищено',
        crypto_scope_v2: 'Номер чека, позиции, скидки, НДС, валюта, оплата, КСО, дата, ИНН',
        crypto_scope_v1: 'Позиции, суммы, НДС, дата, ИНН',
        crypto_sig: 'Подпись (sig)',
        crypto_verified_at: 'Проверено',
        crypto_sig_copied: 'Подпись скопирована',
        copied: 'Скопировано',
        result_not_valuon_title: 'Это не QR-код Valuon',
        result_not_valuon_desc: 'Отсканированный код не содержит цифровую подпись Valuon. Убедитесь, что вы сканируете QR-код с чека Valuon.',
        result_not_valuon_badge: 'Не чек Valuon',
        cta_open_dashboard: 'Открыть в личном кабинете',
        cta_login_track: 'Создать аккаунт и отслеживать гарантию',
        cta_login_hint: 'Используйте email или телефон с чека — он появится в кабинете автоматически.',
        drop_hint: 'Отпустите файл для загрузки',
        preview_img_alt: 'Превью чека',
        preview_remove: 'Удалить превью',
        detail_lifecycle_status: 'Статус чека',
        detail_refunded: 'Возвращено',
        detail_reason: 'Причина',
        result_voided_title: 'Чек аннулирован',
        result_voided_desc: 'Криптографическая подпись подлинная, но продавец аннулировал этот чек как ошибочный. Гарантия по нему недействительна.',
        result_voided_badge: 'Аннулирован',
        result_refunded_title: 'Оформлен полный возврат',
        result_refunded_desc: 'Чек подлинный, но все товары по нему возвращены продавцу. Гарантия по этому чеку недействительна.',
        result_refunded_badge: 'Возврат',
        result_partial_title: 'Подлинный · Частичный возврат',
        result_partial_desc: 'Криптографическая подпись действительна. Часть позиций по этому чеку была возвращена продавцу.',
        result_partial_badge: 'Частичный возврат',
        lifecycle_status_voided: 'Аннулирован',
        lifecycle_status_refunded: 'Полный возврат',
        lifecycle_status_partially_refunded: 'Частичный возврат',
        item_status_voided: 'Аннулировано',
        item_status_returned: 'Возвращено',
        item_status_partial: '−{n} возвр.',
        item_warranty_void: 'гарантия недействительна',
        back: 'Назад',
    },
    en: {
        page_title: 'Verify Digital Receipt by QR or PDF — Valuon',
        meta_description: 'Verify the authenticity of any Valuon digital receipt in seconds by scanning a QR code or uploading a photo or PDF. Powered by Ed25519 cryptography.',
        title: 'Receipt Verification',
        subtitle: 'Verify a receipt by scanning its QR code or uploading a photo/PDF',
        tab_scan: 'Scan',
        tab_upload: 'Photo / PDF',
        tab_code: 'Code / Link',
        code_title: 'Paste verification link or signature code',
        code_placeholder: 'https://valuon.online/verify#sig=...',
        code_hint: 'Supports a Valuon verification URL or a raw Ed25519 signature code.',
        code_paste: 'Paste',
        code_empty_err: 'Paste a verification link or signature code first',
        scan_hint: 'Point camera at the QR code',
        scan_btn_open: 'Open Camera',
        scan_btn_stop: 'Stop',
        upload_title: 'Upload a receipt photo or PDF',
        upload_hint: 'JPG, PNG, PDF up to 10 MB',
        upload_btn: 'Verify',
        retry_btn: 'Check another receipt',
        footer_text: 'All data is verified against a secure registry.',
        footer_brand: 'Valuon — guaranteed authenticity',
        verify_privacy_link: 'Privacy Policy',
        verify_terms_link: 'Terms of Use',
        detail_receipt_number: 'Receipt #',
        detail_items: 'Items',
        items_warranty_suffix: 'mo. warranty',
        detail_date: 'Purchase Date',
        detail_register: 'Register S/N',
        detail_amount: 'Amount',
        detail_store: 'Seller',
        detail_status: 'Receipt Claim Status',
        scanning: 'QR found, verifying...',
        checking_sig: 'Checking signature...',
        forming_result: 'Generating result...',
        decoding: 'Decoding QR...',
        qr_not_found_text: 'QR code not found',
        verifying: 'Verifying...',
        file_too_big: 'File too large. Maximum 10 MB.',
        result_success_title: 'Receipt Verified',
        result_success_desc: 'Receipt signature is valid. Data has not been altered.',
        result_success_badge: 'Authentic',
        result_not_found_title: 'Receipt Not Found',
        result_not_found_desc: 'No receipt with the given data was found in the registry. It may have been issued in a different system.',
        result_not_found_badge: 'Not Found',
        result_invalid_title: 'Invalid Signature',
        result_invalid_desc: 'Cryptographic signature verification failed. Data has been altered since signing.',
        result_invalid_badge: 'Invalid',
        result_no_qr_title: 'QR Code Not Found',
        result_error_title: 'Verification Error',
        result_error_badge: 'Error',
        result_no_qr_desc: 'No QR code found in the image. Try another photo.',
        result_error_desc: 'An error occurred during receipt verification.',
        seller_verified: 'Linked to buyer account',
        seller_pending: 'Not yet claimed by buyer',
        rpc_error: 'Registry access error',
        crypto_error: 'Your browser does not support Ed25519 cryptography.',
        internal_error: 'Internal verification error',
        shop_not_found: 'Shop not found',
        rate_limited: 'Too many verification attempts. Please wait a minute and try again.',
        file_type_not_supported: 'Unsupported file type. Please upload an image or PDF.',
        scan_error: 'Error processing image',
        file_error: 'Error processing file',
        copy_btn: 'Copy result',
        crypto_summary: 'Cryptographic Proof (Ed25519)',
        crypto_algo: 'Algorithm',
        crypto_version: 'Signature format',
        crypto_version_v2: 'v2 · Hardened',
        crypto_version_v1: 'v1 · Legacy',
        crypto_scope: 'Protected data',
        crypto_scope_v2: 'Receipt #, items, discounts, VAT, currency, payment, register, date, Tax ID',
        crypto_scope_v1: 'Items, totals, VAT, date, Tax ID',
        crypto_sig: 'Signature (sig)',
        crypto_verified_at: 'Verified at',
        crypto_sig_copied: 'Signature copied',
        copied: 'Copied',
        result_not_valuon_title: 'Not a Valuon QR Code',
        result_not_valuon_desc: 'This code does not contain a Valuon digital signature. Make sure you are scanning the QR code from a Valuon receipt.',
        result_not_valuon_badge: 'Not Valuon',
        cta_open_dashboard: 'View in Dashboard',
        cta_login_track: 'Create free account to track warranty',
        cta_login_hint: 'Use the email or phone from your receipt — it will appear in your dashboard automatically.',
        drop_hint: 'Drop file to upload',
        preview_img_alt: 'Receipt preview',
        preview_remove: 'Remove preview',
        detail_lifecycle_status: 'Receipt Status',
        detail_refunded: 'Refunded',
        detail_reason: 'Reason',
        result_voided_title: 'Receipt Voided',
        result_voided_desc: 'Cryptographic signature is authentic, but the seller voided this receipt as erroneous. Warranty is no longer valid.',
        result_voided_badge: 'Voided',
        result_refunded_title: 'Fully Refunded',
        result_refunded_desc: 'The receipt is authentic, but all items have been returned to the seller. Warranty is no longer valid.',
        result_refunded_badge: 'Refunded',
        result_partial_title: 'Authentic · Partially Refunded',
        result_partial_desc: 'Cryptographic signature is valid. Some items on this receipt have been returned to the seller.',
        result_partial_badge: 'Partially Refunded',
        lifecycle_status_voided: 'Voided',
        lifecycle_status_refunded: 'Full refund',
        lifecycle_status_partially_refunded: 'Partial refund',
        item_status_voided: 'Voided',
        item_status_returned: 'Returned',
        item_status_partial: '−{n} returned',
        item_warranty_void: 'warranty void',
        back: 'Back',
    }
};

let verifyLang = (window.getValuonLang ? window.getValuonLang() : 'en');

function t(key) {
    return verifyTranslations[verifyLang]?.[key] ?? verifyTranslations.ru[key] ?? key;
}

function getVerifyLocale() {
    return verifyLang === 'ru' ? 'ru-RU' : 'en-US';
}

function applyStaticTranslations() {
    document.documentElement.lang = verifyLang === 'en' ? 'en' : 'ru';
    document.title = t('page_title');
    const desc = document.querySelector('meta[name="description"]');
    if (desc) desc.content = t('meta_description');
    document.querySelectorAll('[data-i18n]').forEach(el => {
        const key = el.getAttribute('data-i18n');
        if (verifyTranslations.ru[key]) {
            el.textContent = t(key);
        }
    });
    document.querySelectorAll('[data-i18n-alt]').forEach(el => {
        const key = el.getAttribute('data-i18n-alt');
        if (verifyTranslations.ru[key]) el.setAttribute('alt', t(key));
    });
    document.querySelectorAll('[data-i18n-title]').forEach(el => {
        const key = el.getAttribute('data-i18n-title');
        if (verifyTranslations.ru[key]) el.setAttribute('title', t(key));
    });
    document.querySelectorAll('[data-i18n-aria-label]').forEach(el => {
        const key = el.getAttribute('data-i18n-aria-label');
        if (verifyTranslations.ru[key]) el.setAttribute('aria-label', t(key));
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
        const key = el.getAttribute('data-i18n-placeholder');
        if (verifyTranslations.ru[key]) el.setAttribute('placeholder', t(key));
    });
}

function updateLangToggle() {
    const toggle = document.getElementById('lang-toggle');
    if (toggle) {
        toggle.textContent = verifyLang === 'ru' ? 'RU' : 'EN';
        toggle.title = verifyLang === 'ru'
            ? 'Текущий язык: Русский (нажмите для EN)'
            : 'Current language: English (click for RU)';
    }
}

function applyVerifyTranslations() {
    applyStaticTranslations();
    updateLangToggle();
}

function initVerifyLang() {
    applyVerifyTranslations();
    const toggle = document.getElementById('lang-toggle');
    if (toggle) {
        toggle.addEventListener('click', () => {
            const newLang = verifyLang === 'ru' ? 'en' : 'ru';
            verifyLang = newLang;
            try { localStorage.setItem('valuon-lang', newLang); } catch (_) { /* ignore */ }
            document.documentElement.lang = newLang === 'en' ? 'en' : 'ru';
            applyVerifyTranslations();
            window.dispatchEvent(new CustomEvent('verify-lang-changed'));
        });
    }

    window.addEventListener('storage', (e) => {
        if (e.key === 'valuon-lang') {
            const nextLang = e.newValue === 'en' || e.newValue === 'ru'
                ? e.newValue
                : (window.getValuonLang ? window.getValuonLang() : 'en');
            if (nextLang !== verifyLang) {
                verifyLang = nextLang;
                document.documentElement.lang = verifyLang;
                applyVerifyTranslations();
                window.dispatchEvent(new CustomEvent('verify-lang-changed'));
            }
        }
    });
}

window.t = t;
window.getVerifyLocale = getVerifyLocale;
window.applyVerifyTranslations = applyVerifyTranslations;
window.initVerifyLang = initVerifyLang;

initVerifyLang();