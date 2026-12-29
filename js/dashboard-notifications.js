import { requireAuth, getCurrentProfile } from './dashboard-auth.js?v=202612291008';
import { escapeHtml, logError } from './security.js?v=202612291008';
import { calculateDaysLeft, parseLocalDate } from './warranty-utils.js?v=202612291008';
import { collapseAndRemove, haptic, pulseHighlight, ringNotificationBell } from './ui-effects.js?v=202612291008';
import { createSegmentedIndicator } from './segmented-indicator.js?v=202612291008';

function getNotifLang() {
    return (window.getValuonLang ? window.getValuonLang() : 'en');
}

function getNotifT() {
    const lang = getNotifLang();
    return window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
}

function formatDate(dateStr) {
    if (!dateStr) return '';
    const lang = getNotifLang();
    const locale = (window.getValuonLocale ? window.getValuonLocale(lang) : (lang === 'ru' ? 'ru-RU' : 'en-US'));
    const date = parseLocalDate(dateStr);
    if (!date) return '';
    return date.toLocaleDateString(locale, { day: 'numeric', month: 'numeric', year: 'numeric' });
}

function formatAmount(rawVal, currency) {
    const num = parseFloat(rawVal) || 0;
    const cur = currency || 'EUR';
    const lang = getNotifLang();
    if (typeof window.formatCurrency === 'function') {
        return escapeHtml(window.formatCurrency(num, cur, lang));
    }
    return escapeHtml(`${num.toFixed(2)} ${cur}`);
}

let _prevNotifBadgeCount = null;
let _notifPulseTimer = null;

function updateNotifBadge(count, dbUnreadCount = count) {
    const safeCount = Math.max(0, Number(count) || 0);
    const safeDbUnread = Math.max(0, Number(dbUnreadCount) || 0);
    const shouldPulse = safeCount > 0 && (_prevNotifBadgeCount === null || safeCount > _prevNotifBadgeCount);
    _prevNotifBadgeCount = safeCount;
    const label = safeCount > 99 ? '99+' : String(safeCount);
    document.querySelectorAll('[data-notif-badge]').forEach(el => {
        if (safeCount > 0) {
            el.textContent = label;
            el.classList.remove('hidden');
            if (shouldPulse && el.classList.contains('nav-badge-pill')) {
                el.classList.remove('is-pulsing');
                void el.offsetWidth;
                el.classList.add('is-pulsing');
            }
        } else {
            el.textContent = '';
            el.classList.add('hidden');
            el.classList.remove('is-pulsing');
        }
    });
    if (shouldPulse) {
        if (_notifPulseTimer) clearTimeout(_notifPulseTimer);
        _notifPulseTimer = setTimeout(() => {
            document.querySelectorAll('.nav-badge-pill.is-pulsing').forEach(el => el.classList.remove('is-pulsing'));
            _notifPulseTimer = null;
        }, 2300);
    }
    const baseTitle = document.title.replace(/^\(\d+\+?\)\s*/, '');
    document.title = safeCount > 0 ? `(${label}) ${baseTitle}` : baseTitle;
    const markAllBtn = document.getElementById('notif-mark-all-read-btn');
    if (markAllBtn) {
        markAllBtn.classList.toggle('hidden', safeDbUnread === 0);
    }
    const chipCount = document.getElementById('notif-unread-chip-count');
    if (chipCount) {
        chipCount.textContent = label;
        chipCount.classList.toggle('hidden', safeCount === 0);
    }
}

function formatDbNotification(row, t) {
    const p = row.payload || {};
    const type = row.type;
    const isUnread = !row.read_at;

    if (type === 'weekly_digest') {
        const active = Number(p.active_warranties) || 0;
        const expiring = Number(p.expiring_30d) || 0;
        const receipts = Number(p.new_receipts_7d) || 0;
        return {
            id: row.id,
            isUnread,
            cardClass: 'weekly-digest',
            icon: 'fa-chart-pie',
            title: t.notif_digest_title || 'Еженедельная сводка',
            text: (t.notif_digest_text || 'Активных гарантий: {active}, Истекают за 30 дн.: {expiring}, Новых чеков: {receipts}')
                .replace('{active}', String(active))
                .replace('{expiring}', String(expiring))
                .replace('{receipts}', String(receipts)),
            date: formatDate(row.created_at),
            quickAction: null,
        };
    }

    if (type === 'phone_linked' || type === 'phone_unlinked') {
        const phoneStr = escapeHtml(p.phone || '');
        if (type === 'phone_linked') {
            return {
                id: row.id,
                isUnread,
                cardClass: 'receipt-issued',
                icon: 'fa-phone-volume',
                title: t.notif_phone_linked_title || 'Номер телефона привязан',
                text: (t.notif_phone_linked_text || 'Номер {phone} подтверждён через Telegram. Чеки по этому номеру будут приходить автоматически.')
                    .replace('{phone}', () => phoneStr || '—'),
                date: formatDate(row.created_at),
                quickAction: null,
            };
        }
        return {
            id: row.id,
            isUnread,
            cardClass: 'lifecycle-voided',
            icon: 'fa-phone-slash',
            title: t.notif_phone_unlinked_title || 'Номер телефона удалён',
            text: (t.notif_phone_unlinked_text || 'Номер {phone} отвязан от вашего аккаунта.')
                .replace('{phone}', () => phoneStr || '—'),
            date: formatDate(row.created_at),
            quickAction: null,
        };
    }

    if (type === 'receipt_issued' || type === 'receipt_claimed' || type === 'receipt_voided' || type === 'receipt_refunded' || type === 'receipt_partially_refunded') {
        const receiptNum = escapeHtml(
            p.receipt_number
                ? `#RCP-${p.receipt_number}`
                : `#${String(p.receipt_id || row.entity_id || '').slice(0, 8).toUpperCase()}`
        );
        const shopName = escapeHtml(p.shop_name || '—');
        const reasonPart = p.reason
            ? ` ${escapeHtml(t.lifecycle_reason_prefix || 'Причина:')} ${escapeHtml(p.reason)}`
            : '';
        const currency = p.currency || 'EUR';

        if (type === 'receipt_claimed') {
            const amountStr = formatAmount(p.gross_total, currency);
            const buyerEmail = p.customer_email ? escapeHtml(p.customer_email) : '';
            const tpl = buyerEmail
                ? (t.notif_receipt_claimed_text_buyer || 'Покупатель ({buyer}) привязал чек на {amount} по QR-коду.')
                : (t.notif_receipt_claimed_text || 'Покупатель привязал чек на {amount} по QR-коду.');
            return {
                id: row.id,
                isUnread,
                cardClass: 'receipt-issued',
                icon: 'fa-circle-check',
                title: (t.notif_receipt_claimed_title || 'Чек {num} привязан').replace('{num}', () => receiptNum),
                text: tpl
                    .replace('{buyer}', () => buyerEmail)
                    .replace('{shop}', () => shopName)
                    .replace('{amount}', () => amountStr),
                date: formatDate(p.claimed_at || row.created_at)
            };
        }

        if (type === 'receipt_issued') {
            const amountStr = formatAmount(p.gross_total, currency);
            return {
                id: row.id,
                isUnread,
                cardClass: 'receipt-issued',
                icon: 'fa-receipt',
                title: (t.notif_receipt_issued_title || 'Новый чек {num}').replace('{num}', () => receiptNum),
                text: (t.notif_receipt_issued_text || 'Магазин «{shop}» выписал чек на сумму {amount}.')
                    .replace('{shop}', () => shopName)
                    .replace('{amount}', () => amountStr),
                date: formatDate(p.purchase_date || row.created_at)
            };
        }

        if (type === 'receipt_voided') {
            return {
                id: row.id,
                isUnread,
                cardClass: 'lifecycle-voided',
                icon: 'fa-ban',
                title: (t.notif_receipt_voided_title || 'Чек {num} аннулирован').replace('{num}', () => receiptNum),
                text: (t.notif_receipt_voided_text || 'Магазин «{shop}» аннулировал чек.{reason}')
                    .replace('{shop}', () => shopName)
                    .replace('{reason}', () => reasonPart),
                date: formatDate(p.status_changed_at || row.created_at)
            };
        }

        if (type === 'receipt_partially_refunded') {
            const amountStr = formatAmount(p.amount_delta ?? p.refunded_amount, currency);
            return {
                id: row.id,
                isUnread,
                cardClass: 'lifecycle-partial',
                icon: 'fa-rotate-left',
                title: (t.notif_receipt_partial_title || 'Частичный возврат по чеку {num}').replace('{num}', () => receiptNum),
                text: (t.notif_receipt_partial_text || 'Магазин «{shop}» вернул часть позиций ({amount}).{reason}')
                    .replace('{shop}', () => shopName)
                    .replace('{amount}', () => amountStr)
                    .replace('{reason}', () => reasonPart),
                date: formatDate(p.status_changed_at || row.created_at)
            };
        }

        const amountStr = formatAmount(p.gross_total ?? p.refunded_amount, currency);
        return {
            id: row.id,
            isUnread,
            cardClass: 'lifecycle-refunded',
            icon: 'fa-rotate-left',
            title: (t.notif_receipt_refunded_title || 'Возврат по чеку {num}').replace('{num}', () => receiptNum),
            text: (t.notif_receipt_refunded_text || 'Магазин «{shop}» оформил полный возврат ({amount}).{reason}')
                .replace('{shop}', () => shopName)
                .replace('{amount}', () => amountStr)
                .replace('{reason}', () => reasonPart),
            date: formatDate(p.status_changed_at || row.created_at)
        };
    }

    if (type === 'shop_invite') {
        const lang = getNotifLang();
        const shopName = escapeHtml(p.shop_name || (lang === 'ru' ? 'Магазин' : 'Shop'));
        const roleKey = String(p.role || 'cashier').toLowerCase();
        const roleLabel = roleKey === 'manager'
            ? (t.role_manager || (lang === 'ru' ? 'Менеджер' : 'Manager'))
            : (t.role_cashier || (lang === 'ru' ? 'Кассир' : 'Cashier'));
        return {
            id: row.id,
            isUnread,
            cardClass: 'info',
            icon: 'fa-user-plus',
            title: (t.notif_shop_invite_title || (lang === 'ru' ? 'Приглашение в команду «{shop}»' : 'Team invitation from "{shop}"'))
                .replace('{shop}', () => shopName),
            text: (t.notif_shop_invite_text || (lang === 'ru' ? 'Вас пригласили на роль «{role}». Откройте бизнес-панель, чтобы принять приглашение.' : 'You were invited as {role}. Open Business Panel to accept.'))
                .replace('{role}', () => escapeHtml(roleLabel)),
            date: formatDate(row.created_at)
        };
    }

    // Warranty notifications (compute live daysLeft from warranty_end_date)
    const baseName = p.item_name || t.item_name_unknown || 'Товар';
    const activeQty = Number(p.active_qty || 1);
    const displayName = p.is_partner && activeQty > 1 ? `${baseName} ×${activeQty}` : baseName;
    const shopMeta = p.is_partner && p.shop_name ? escapeHtml(p.shop_name) : '';
    const datePart = p.warranty_end_date ? formatDate(p.warranty_end_date) : formatDate(p.purchase_date || row.created_at);
    const metaDate = shopMeta && datePart ? `${shopMeta}, ${datePart}` : (shopMeta || datePart);

    const daysLeft = p.warranty_end_date ? calculateDaysLeft(p.warranty_end_date) : (type === 'warranty_expired' ? -1 : 0);

    if (daysLeft < 0 || type === 'warranty_expired') {
        const absDays = Math.max(1, Math.abs(daysLeft));
        return {
            id: row.id,
            isUnread,
            cardClass: 'expired',
            icon: 'fa-circle-xmark',
            title: (t.notif_expired_title || 'Warranty for "{name}" has expired').replace('{name}', () => escapeHtml(displayName)),
            text: (t.notif_expired_text || 'Expired {count} days ago.').replace('{count}', String(absDays)),
            date: metaDate
        };
    }

    const isToday = daysLeft === 0;
    return {
        id: row.id,
        isUnread,
        cardClass: 'warning',
        icon: 'fa-triangle-exclamation',
        title: (isToday
            ? (t.notif_expires_today_title || 'Warranty for "{name}" expires today')
            : (t.notif_expiring_title || 'Warranty for "{name}" is expiring')
        ).replace('{name}', () => escapeHtml(displayName)),
        text: isToday
            ? (t.notif_expires_today_text || 'Last day of warranty. Check device condition.')
            : (t.notif_expiring_text || '{count} days left. Check device condition.').replace('{count}', String(daysLeft)),
        date: metaDate
    };
}

async function getExpiryAlertsEnabled(userId, client) {
    const data = await getCurrentProfile(client, userId);
    return data?.expiry_alerts ?? true;
}

function getActivePwaPromptMode() {
    const pwa = window.ValuonPWA;
    if (!pwa) return null;
    if (typeof pwa.shouldShowInstallPrompt === 'function' && pwa.shouldShowInstallPrompt(cachedUser)) {
        return 'install';
    }
    if (typeof pwa.shouldShowPushPhase2Prompt === 'function' && pwa.shouldShowPushPhase2Prompt(cachedUser)) {
        return 'push';
    }
    return null;
}

function buildPwaPromptCardHtml(mode, t) {
    if (!mode) return '';
    const isRu = getNotifLang() === 'ru';

    if (mode === 'push') {
        const title = escapeHtml(t.notif_pwa_push_title || (isRu ? 'Valuon установлен! Включите уведомления' : 'Valuon is installed! Enable alerts'));
        const desc = escapeHtml(t.notif_pwa_push_desc || (isRu
            ? 'Включите пуш-уведомления в 1 тап, чтобы не пропускать сроки гарантий и новые чеки. Настроить можно и позже в Настройках → Уведомления.'
            : 'Turn on push alerts in 1 tap so you never miss warranty deadlines or new receipts. You can also change this anytime in Settings → Notifications.'));
        const enableLbl = escapeHtml(t.notif_pwa_push_btn || (isRu ? 'Включить пуши' : 'Enable push'));
        const laterLbl = escapeHtml(t.notif_pwa_later || (isRu ? 'Позже' : 'Later'));
        return `
            <div class="notification-card pwa-prompt is-unread" data-pwa-prompt-card="push">
                <div class="notif-icon"><i class="fa-solid fa-bell" aria-hidden="true"></i></div>
                <div class="notif-content">
                    <h4>${title}</h4>
                    <p>${desc}</p>
                    <div class="notif-pwa-actions">
                        <button type="button" class="notif-quick-btn" data-notif-pwa-enable-push>
                            <i class="fa-solid fa-bell" aria-hidden="true"></i>
                            <span>${enableLbl}</span>
                        </button>
                        <div class="notif-pwa-secondary">
                            <button type="button" class="notif-pwa-link-btn" data-notif-pwa-dismiss-push>${laterLbl}</button>
                        </div>
                    </div>
                </div>
            </div>`;
    }

    const title = escapeHtml(t.notif_pwa_install_title || (isRu ? 'Установите Valuon на экран «Домой»' : 'Install Valuon to your Home Screen'));
    const desc = escapeHtml(t.notif_pwa_install_desc || (isRu
        ? 'Получайте пуш-напоминания о гарантиях и новых чеках без App Store (также работает Telegram). Установить можно и позже в Настройках → Приложение.'
        : 'Get instant push reminders for warranties & receipts — no App Store needed (Telegram is also optional). You can install anytime later in Settings → App.'));
    const installLbl = escapeHtml(t.notif_pwa_install_btn || (isRu ? 'Установить на экран' : 'Install app'));
    const laterLbl = escapeHtml(t.notif_pwa_later || (isRu ? 'Позже' : 'Later'));
    const neverLbl = escapeHtml(t.notif_pwa_never || (isRu ? 'Больше не напоминать' : 'Don’t remind again'));

    return `
        <div class="notification-card pwa-prompt is-unread" data-pwa-prompt-card="install">
            <div class="notif-icon"><i class="fa-solid fa-mobile-screen-button" aria-hidden="true"></i></div>
            <div class="notif-content">
                <h4>${title}</h4>
                <p>${desc}</p>
                <div class="notif-pwa-actions">
                    <button type="button" class="notif-quick-btn" data-notif-pwa-install>
                        <i class="fa-solid fa-download" aria-hidden="true"></i>
                        <span>${installLbl}</span>
                    </button>
                    <div class="notif-pwa-secondary">
                        <button type="button" class="notif-pwa-link-btn" data-notif-pwa-snooze>${laterLbl}</button>
                        <button type="button" class="notif-pwa-link-btn" data-notif-pwa-forever>${neverLbl}</button>
                    </div>
                </div>
            </div>
        </div>`;
}

async function computeActiveAlertsCount(userId, client) {
    const expiryAlertsEnabled = await getExpiryAlertsEnabled(userId, client);
    let query = client
        .from('notifications')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId)
        .is('read_at', null)
        .is('dismissed_at', null);

    if (!expiryAlertsEnabled) {
        query = query.not('type', 'like', 'warranty_%');
    }

    const { count, error } = await query;
    const pwaBonus = getActivePwaPromptMode() ? 1 : 0;
    if (error) {
        logError('notif:unreadCount', error);
        return { total: pwaBonus, dbUnread: 0 };
    }
    const dbUnread = count || 0;
    return { total: dbUnread + pwaBonus, dbUnread };
}

let cachedNotifications = [];
let cachedExpiryAlertsEnabled = true;
let cachedTotalDbUnread = null;
const NOTIF_PAGE_SIZE = 50;
let notifCursor = null;
let currentNotifFilter = 'all';

function matchesNotifFilter(row) {
    if (currentNotifFilter === 'unread') return !row.read_at;
    if (currentNotifFilter === 'receipts') return row.type?.startsWith('receipt_');
    if (currentNotifFilter === 'warranties') return row.type?.startsWith('warranty_');
    return true;
}

const NOTIF_BUCKET_LABELS = {
    today: { en: 'Today', ru: 'Сегодня', et: 'Täna', de: 'Heute', fr: 'Aujourd’hui', es: 'Hoy' },
    week: { en: 'This week', ru: 'На этой неделе', et: 'Sel nädalal', de: 'Diese Woche', fr: 'Cette semaine', es: 'Esta semana' },
    earlier: { en: 'Earlier', ru: 'Ранее', et: 'Varem', de: 'Früher', fr: 'Plus tôt', es: 'Antes' },
};

function getNotifTimeBucket(row) {
    const raw = row?.created_at || row?.payload?.status_changed_at || row?.payload?.purchase_date;
    if (!raw) return 'earlier';
    const dt = new Date(raw);
    if (Number.isNaN(dt.getTime())) return 'earlier';
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const ts = dt.getTime();
    if (ts >= startOfToday) return 'today';
    const weekAgo = startOfToday - 6 * 24 * 60 * 60 * 1000;
    if (ts >= weekAgo) return 'week';
    return 'earlier';
}

function formatNotifShortTime(row, lang) {
    const raw = row?.created_at;
    if (!raw) return '';
    const dt = new Date(raw);
    if (Number.isNaN(dt.getTime())) return '';
    const diffMs = Date.now() - dt.getTime();
    const diffMin = Math.floor(diffMs / 60000);
    const isRu = lang === 'ru';
    if (diffMin < 1) return window.t('ui_now');
    if (diffMin < 60) return isRu ? `${diffMin}м` : `${diffMin}m`;
    const diffH = Math.floor(diffMin / 60);
    if (diffH < 24) return isRu ? `${diffH}ч` : `${diffH}h`;
    const diffD = Math.floor(diffH / 24);
    if (diffD < 7) return isRu ? `${diffD}д` : `${diffD}d`;
    const locale = window.getValuonLocale ? window.getValuonLocale(lang) : (isRu ? 'ru-RU' : 'en-US');
    return dt.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
}

function renderNotificationsList(container) {
    const lang = getNotifLang();
    const t = getNotifT();
    const dismissTitle = escapeHtml(t.notif_dismiss_title || 'Dismiss');
    const pwaMode = getActivePwaPromptMode();
    const showPwaCard = Boolean(pwaMode) && (currentNotifFilter === 'all' || currentNotifFilter === 'unread');
    const pwaBannerHtml = showPwaCard ? buildPwaPromptCardHtml(pwaMode, t) : '';
    const loadedUnreadCount = cachedNotifications.filter(n => !n.read_at).length;
    const dbUnreadCount = cachedTotalDbUnread !== null ? Math.max(loadedUnreadCount, cachedTotalDbUnread) : loadedUnreadCount;
    const unreadCount = dbUnreadCount + (pwaMode ? 1 : 0);
    updateNotifBadge(unreadCount, dbUnreadCount);

    container.classList.add('ios-notif-center');
    const visibleRows = cachedNotifications.filter(matchesNotifFilter);

    if (visibleRows.length === 0) {
        if (pwaBannerHtml) {
            container.innerHTML = pwaBannerHtml;
            appendMoreNotifications(container, t);
            return;
        }
        if (cachedNotifications.length > 0 && currentNotifFilter !== 'all') {
            container.innerHTML = `
                <div class="notification-card info ios-notif-empty">
                    <div class="notif-icon"><i class="fa-solid fa-filter"></i></div>
                    <div class="notif-content">
                        <h4>${escapeHtml(t.notif_filter_empty || 'No notifications in this category.')}</h4>
                    </div>
                </div>`;
        } else if (!cachedExpiryAlertsEnabled) {
            container.innerHTML = `
                <div class="notification-card info ios-notif-empty">
                    <div class="notif-icon"><i class="fa-solid fa-bell-slash"></i></div>
                    <div class="notif-content">
                        <h4>${escapeHtml(t.notif_disabled_title || 'Notifications disabled')}</h4>
                        <p>${escapeHtml(t.notif_disabled_desc || 'Enable warranty reminders in Settings to see alerts here.')}</p>
                    </div>
                </div>`;
        } else {
            container.innerHTML = `
                <div class="notification-card info ios-notif-empty">
                    <div class="notif-icon"><i class="fa-solid fa-check-circle"></i></div>
                    <div class="notif-content">
                        <h4>${escapeHtml(t.notif_none_title || t.notif_all_good_title || 'All good!')}</h4>
                        <p>${escapeHtml(t.notif_none_desc || '')}</p>
                    </div>
                </div>`;
        }
        appendMoreNotifications(container, t);
        return;
    }

    const cards = visibleRows.map(row => formatDbNotification(row, t));
    const disabledBanner = !cachedExpiryAlertsEnabled && (currentNotifFilter === 'all' || currentNotifFilter === 'warranties')
        ? `
            <div class="notification-card info ios-notif-empty">
                <div class="notif-icon"><i class="fa-solid fa-bell-slash"></i></div>
                <div class="notif-content">
                    <h4>${escapeHtml(t.notif_disabled_title || 'Notifications disabled')}</h4>
                    <p>${escapeHtml(t.notif_disabled_desc || 'Enable warranty reminders in Settings to see alerts here.')}</p>
                </div>
            </div>`
        : '';

    const calLabel = escapeHtml(t.notif_action_calendar || 'Add to calendar');
    const openRecLabel = escapeHtml(t.notif_action_open_receipt || 'Open receipt');
    const warrantyPushLabel = escapeHtml(t.notif_warranty_push_btn || (lang === 'ru' ? 'Получать пуш-уведомления' : 'Enable push alerts'));
    const markReadTitle = escapeHtml(t.notif_mark_read || (lang === 'ru' ? 'Отметить прочитанным' : 'Mark as read'));
    let warrantyPushChipShown = false;

    const buckets = new Map([['today', []], ['week', []], ['earlier', []]]);

    cards.forEach((n, idx) => {
        const row = visibleRows[idx];
        const eType = row?.entity_type || '';
        const eId = row?.entity_id || '';
        const nType = row?.type || '';
        const rId = row?.payload?.receipt_id || (eType === 'business_receipt' ? eId : '');
        const isWarrantyActive = nType.startsWith('warranty_expiring_')
            && Boolean(row?.payload?.warranty_end_date)
            && calculateDaysLeft(row.payload.warranty_end_date) >= 0;
        const isReceiptNotif = nType.startsWith('receipt_') && nType !== 'receipt_claimed' && rId;

        let actionsHtml = '';
        if (isWarrantyActive) {
            let pushChip = '';
            if (pwaMode && !warrantyPushChipShown) {
                warrantyPushChipShown = true;
                pushChip = `
                    <button type="button" class="notif-quick-btn" data-notif-warranty-push>
                        <i class="fa-solid fa-bell" aria-hidden="true"></i>
                        <span>${warrantyPushLabel}</span>
                    </button>`;
            }
            actionsHtml = `
                <div class="notif-card-actions">
                    <button type="button" class="notif-quick-btn" data-notif-calendar="${escapeHtml(n.id)}">
                        <i class="fa-regular fa-calendar-plus" aria-hidden="true"></i>
                        <span>${calLabel}</span>
                    </button>
                    ${pushChip}
                </div>`;
        }

        const shortTime = formatNotifShortTime(row, lang) || n.date || '';
        const rowHtml = `
        <div class="notification-card ios-notif-row ${n.cardClass} ${n.isUnread ? 'is-unread' : 'is-read'}" role="button" tabindex="0" data-notif-id="${escapeHtml(n.id)}" data-notif-type="${escapeHtml(nType)}" data-entity-type="${escapeHtml(eType)}" data-entity-id="${escapeHtml(eId)}" data-receipt-id="${escapeHtml(rId)}">
            <span class="ios-notif-unread-dot" aria-hidden="true"></span>
            <div class="notif-icon"><i class="fa-solid ${n.icon}"></i></div>
            <div class="notif-content">
                <h4>${n.title}</h4>
                <p>${n.text}</p>
                ${actionsHtml}
            </div>
            <div class="ios-notif-right">
                ${shortTime ? `<span class="ios-notif-time" title="${escapeHtml(n.date || '')}">${escapeHtml(shortTime)}</span>` : ''}
                <div class="notif-side-controls">
                    ${n.isUnread ? `<button type="button" class="notif-read-btn" data-notif-mark-read="${escapeHtml(n.id)}" title="${markReadTitle}" aria-label="${markReadTitle}">
                        <i class="fa-solid fa-check" aria-hidden="true"></i>
                    </button>` : ''}
                    <button type="button" class="notif-dismiss-btn" data-notif-dismiss="${escapeHtml(n.id)}" title="${dismissTitle}" aria-label="${dismissTitle}">
                        <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                    </button>
                </div>
            </div>
            <i class="fa-solid fa-chevron-right ios-notif-chevron" aria-hidden="true"></i>
        </div>`;

        const bucketKey = getNotifTimeBucket(row);
        buckets.get(bucketKey).push(rowHtml);
    });

    const groupsHtml = Array.from(buckets.entries())
        .filter(([, list]) => list.length > 0)
        .map(([key, list]) => {
            const labelMap = NOTIF_BUCKET_LABELS[key] || NOTIF_BUCKET_LABELS.earlier;
            const heading = labelMap[lang] || labelMap.en;
            return `
                <div class="ios-notif-group" data-notif-bucket="${key}">
                    <div class="ios-notif-group-head">
                        <span class="ios-notif-group-title">${escapeHtml(heading)}</span>
                        <span class="ios-notif-group-count">${list.length}</span>
                    </div>
                    <div class="ios-notif-list">
                        ${list.join('')}
                    </div>
                </div>`;
        }).join('');

    container.innerHTML = pwaBannerHtml + disabledBanner + groupsHtml;
    appendMoreNotifications(container, t);
}

function appendMoreNotifications(container, t) {
    if (!notifCursor) return;
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'btn btn-outline';
    more.textContent = t.btn_load_more || window.t('btn_load_more');
    more.addEventListener('click', async () => {
        more.disabled = true;
        try {
            await loadNotifications(cachedUserId, cachedClient, notifCursor);
        } finally {
            more.disabled = false;
        }
    });
    container.appendChild(more);
}

let notifActionsBound = false;

function bindNotificationActions(container) {
    if (notifActionsBound) return;
    notifActionsBound = true;

    const dismissNotification = async (id, cardEl) => {
        if (!id || !cachedClient) return;
        haptic(8);
        const nowIso = new Date().toISOString();
        const removedItem = cachedNotifications.find(n => n.id === id) || null;
        const wasUnread = Boolean(removedItem && !removedItem.read_at);
        cachedNotifications = cachedNotifications.filter(n => n.id !== id);
        if (wasUnread && cachedTotalDbUnread !== null) {
            cachedTotalDbUnread = Math.max(0, cachedTotalDbUnread - 1);
        }
        const loadedUnread = cachedNotifications.filter(n => !n.read_at).length;
        const dbUnread = cachedTotalDbUnread !== null ? Math.max(loadedUnread, cachedTotalDbUnread) : loadedUnread;
        const pwaBonus = getActivePwaPromptMode() ? 1 : 0;
        updateNotifBadge(dbUnread + pwaBonus, dbUnread);

        collapseAndRemove(cardEl, () => {
            renderNotificationsList(container);
        });

        const { error } = await cachedClient
            .from('notifications')
            .update({ dismissed_at: nowIso, read_at: nowIso })
            .eq('id', id);
        if (error) {
            logError('notif:dismiss', error);
            if (removedItem && matchesNotifFilter(removedItem) && !cachedNotifications.some(n => n.id === id)) {
                cachedNotifications = [removedItem, ...cachedNotifications].sort((a, b) => {
                    const cmp = String(b.created_at || '').localeCompare(String(a.created_at || ''));
                    return cmp !== 0 ? cmp : String(b.id || '').localeCompare(String(a.id || ''));
                });
            }
            if (wasUnread && cachedTotalDbUnread !== null) cachedTotalDbUnread++;
            const nextLoadedUnread = cachedNotifications.filter(n => !n.read_at).length;
            const nextDbUnread = cachedTotalDbUnread !== null ? Math.max(nextLoadedUnread, cachedTotalDbUnread) : nextLoadedUnread;
            updateNotifBadge(nextDbUnread + (getActivePwaPromptMode() ? 1 : 0), nextDbUnread);
            renderNotificationsList(container);
        } else {
            broadcastNotifSync();
        }
    };

    const markOneRead = (id, cardEl = null) => {
        if (!id || !cachedClient) return;
        const target = cachedNotifications.find(n => n.id === id);
        if (!target || target.read_at) return;
        const nowIso = new Date().toISOString();
        target.read_at = nowIso;
        if (cachedTotalDbUnread !== null) {
            cachedTotalDbUnread = Math.max(0, cachedTotalDbUnread - 1);
        }
        const loadedUnread = cachedNotifications.filter(n => !n.read_at).length;
        const dbUnread = cachedTotalDbUnread !== null ? Math.max(loadedUnread, cachedTotalDbUnread) : loadedUnread;
        const pwaBonus = getActivePwaPromptMode() ? 1 : 0;
        updateNotifBadge(dbUnread + pwaBonus, dbUnread);

        const card = cardEl || container.querySelector(`.notification-card[data-notif-id="${CSS.escape(String(id))}"]`);
        if (card) {
            if (currentNotifFilter === 'unread') {
                card.classList.add('is-marking-read');
                setTimeout(() => {
                    collapseAndRemove(card, () => {
                        renderNotificationsList(container);
                    });
                }, 130);
            } else {
                card.classList.remove('is-unread');
                card.classList.add('is-read', 'is-just-read');
                const readBtn = card.querySelector('.notif-read-btn');
                const dot = card.querySelector('.ios-notif-unread-dot');
                if (readBtn) readBtn.disabled = true;
                setTimeout(() => {
                    readBtn?.remove();
                    dot?.remove();
                    card.classList.remove('is-just-read');
                }, 300);
            }
        } else {
            renderNotificationsList(container);
        }

        cachedClient
            .from('notifications')
            .update({ read_at: nowIso })
            .eq('id', id)
            .then(({ error }) => {
                if (error && target.read_at === nowIso) {
                    logError('notif:markRead', error);
                    target.read_at = null;
                    cachedTotalDbUnread = (cachedTotalDbUnread || 0) + 1;
                    renderNotificationsList(container);
                }
            });
    };

    const filterBar = document.getElementById('notif-filter-bar');
    const filterIndicator = document.getElementById('notif-filter-indicator');
    const notifFilterIndicator = (filterBar && filterIndicator)
        ? createSegmentedIndicator(filterBar, filterIndicator, {
            itemSelector: '.notif-filter-chip',
            activeClass: 'active'
        })
        : null;

    if (notifFilterIndicator) {
        const notifView = document.getElementById('view-notifications');
        if (notifView) {
            new MutationObserver(() => {
                if (notifView.classList.contains('active')) {
                    requestAnimationFrame(() => notifFilterIndicator.update(true));
                }
            }).observe(notifView, { attributes: true, attributeFilter: ['class'] });
        }
        window.addEventListener('lang-changed', () => {
            requestAnimationFrame(() => notifFilterIndicator.update(true));
        });
        requestAnimationFrame(() => notifFilterIndicator.update(true));
    }

    filterBar?.addEventListener('click', (e) => {
        const chip = e.target.closest('[data-notif-filter]');
        if (!chip) return;
        const nextFilter = chip.getAttribute('data-notif-filter') || 'all';
        if (nextFilter === currentNotifFilter && !notifLoadFailed) return;
        notifCursor = null;
        currentNotifFilter = nextFilter;
        haptic(8);
        filterBar.querySelectorAll('[data-notif-filter]').forEach((el) => {
            const active = el === chip;
            el.classList.toggle('active', active);
            el.setAttribute('aria-selected', String(active));
        });
        notifFilterIndicator?.update(false);
        cachedNotifications = [];
        loadNotifications(cachedUserId, cachedClient);
        container.classList.remove('is-tab-switching');
        void container.offsetWidth;
        container.classList.add('is-tab-switching');
        clearTimeout(container._tabSwitchTimer);
        container._tabSwitchTimer = setTimeout(() => {
            container.classList.remove('is-tab-switching');
        }, 220);
    });

    // Mobile swipe-left to dismiss
    let swipeCard = null;
    let swipeStartX = 0;
    let swipeStartY = 0;
    let swipeStartTime = 0;
    let swipeLocked = false;
    let swipeDx = 0;

    container.addEventListener('touchstart', (e) => {
        if (e.touches.length !== 1) return;
        if (e.target.closest('button, a')) return;
        const card = e.target.closest('.notification-card[data-notif-id]');
        if (!card) return;
        swipeCard = card;
        swipeStartX = e.touches[0].clientX;
        swipeStartY = e.touches[0].clientY;
        swipeStartTime = performance.now();
        swipeLocked = false;
        swipeDx = 0;
    }, { passive: true });

    container.addEventListener('touchmove', (e) => {
        if (!swipeCard || e.touches.length !== 1) return;
        const dx = e.touches[0].clientX - swipeStartX;
        const dy = e.touches[0].clientY - swipeStartY;
        if (!swipeLocked) {
            if (Math.abs(dy) > Math.abs(dx) || dx > -10) {
                if (Math.abs(dy) > 10) swipeCard = null;
                return;
            }
            swipeLocked = true;
            swipeCard.classList.add('is-swiping');
        }
        if (dx < 0) {
            swipeDx = dx;
            const opacity = Math.max(0.25, 1 + dx / 240);
            swipeCard.style.transform = `translateX(${dx}px)`;
            swipeCard.style.opacity = String(opacity);
        } else {
            swipeDx = 0;
            swipeCard.style.transform = '';
            swipeCard.style.opacity = '';
        }
    }, { passive: true });

    const cancelSwipe = () => {
        if (!swipeCard) return;
        const card = swipeCard;
        swipeCard = null;
        swipeLocked = false;
        swipeDx = 0;
        card.classList.remove('is-swiping');
        card.style.transform = '';
        card.style.opacity = '';
    };

    const finishSwipe = () => {
        if (!swipeCard) return;
        const card = swipeCard;
        const dx = swipeDx;
        const elapsed = Math.max(1, performance.now() - swipeStartTime);
        const fastSwipe = dx < -45 && (Math.abs(dx) / elapsed) > 0.35;
        swipeCard = null;
        swipeLocked = false;
        swipeDx = 0;
        card.classList.remove('is-swiping');

        if (dx < -90 || fastSwipe) {
            const id = card.getAttribute('data-notif-id');
            haptic(10);
            dismissNotification(id, card);
        } else {
            card.style.transform = '';
            card.style.opacity = '';
        }
    };

    container.addEventListener('touchend', finishSwipe, { passive: true });
    container.addEventListener('touchcancel', cancelSwipe, { passive: true });

    container.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        const card = e.target.closest('.notification-card[data-notif-id]');
        if (!card || e.target.closest('button, a')) return;
        e.preventDefault();
        card.click();
    });

    container.addEventListener('click', async (e) => {
        if (!cachedClient) return;

        const markReadBtn = e.target.closest('[data-notif-mark-read]');
        if (markReadBtn) {
            e.stopPropagation();
            const id = markReadBtn.getAttribute('data-notif-mark-read');
            const cardEl = markReadBtn.closest('.notification-card');
            haptic(8);
            markOneRead(id, cardEl);
            return;
        }

        const calBtn = e.target.closest('[data-notif-calendar]');
        if (calBtn) {
            e.stopPropagation();
            const id = calBtn.getAttribute('data-notif-calendar');
            const row = cachedNotifications.find(n => n.id === id);
            if (!row?.payload?.warranty_end_date) return;
            haptic(10);
            markOneRead(id);
            try {
                const { downloadICS } = await import('./calendar-export.js?v=202612291008');
                downloadICS({
                    name: row.payload.item_name || 'Item',
                    warranty_end_date: row.payload.warranty_end_date,
                    purchase_date: row.payload.purchase_date,
                    store_name: row.payload.shop_name || '',
                });
            } catch (err) {
                logError('notif:calendar', err);
            }
            return;
        }

        const navigateToReceipt = (receiptId) => {
            if (!receiptId) return;
            haptic(8);
            const receiptsNav = document.querySelector('[data-view="receipts"]');
            if (receiptsNav) {
                receiptsNav.click();
                const loadMod = typeof window.__valuonLoadReceipts === 'function'
                    ? window.__valuonLoadReceipts()
                    : import('./receipts.js?v=202612291008');
                loadMod
                    .then((m) => m.highlightReceiptCard(receiptId))
                    .catch((err) => logError('notif:openReceipt', err));
            } else {
                window.location.href = `dashboard.html?highlight=${encodeURIComponent(receiptId)}#view-receipts`;
            }
        };

        const navigateToItem = (itemId, { onSuccess } = {}) => {
            if (!itemId) return;
            haptic(8);
            const itemsNav = document.querySelector('[data-view="items"]');
            if (itemsNav) {
                itemsNav.click();
                if (typeof window.__valuonHighlightItem === 'function') {
                    window.__valuonHighlightItem(itemId)
                        .then((found) => {
                            if (found) onSuccess?.();
                        })
                        .catch((err) => logError('notif:openItem', err));
                } else {
                    const mineTab = document.querySelector('[data-items-tab="mine"]');
                    if (mineTab) mineTab.click();
                    setTimeout(() => {
                        const escaped = CSS.escape(String(itemId));
                        const itemCard = document.querySelector(`#items-grid-mine .mine-item-card[data-item-id="${escaped}"], #items-grid-verified .mine-item-card[data-item-id="${escaped}"]`)
                            || document.querySelector(`#items-grid-mine [data-id="${escaped}"]`)?.closest('.mine-item-card');
                        if (itemCard) {
                            pulseHighlight(itemCard);
                            onSuccess?.();
                        }
                    }, 120);
                }
            } else {
                onSuccess?.();
                window.location.href = `dashboard.html?highlight_item=${encodeURIComponent(itemId)}`;
            }
        };

        const pwaInstallBtn = e.target.closest('[data-notif-pwa-install]');
        if (pwaInstallBtn) {
            e.stopPropagation();
            haptic(8);
            window.ValuonPWA?.openInstallModal?.();
            return;
        }
        const pwaSnoozeBtn = e.target.closest('[data-notif-pwa-snooze]');
        if (pwaSnoozeBtn) {
            e.stopPropagation();
            window.ValuonPWA?.snoozeInstallPrompt?.(cachedUser, cachedClient);
            return;
        }
        const pwaForeverBtn = e.target.closest('[data-notif-pwa-forever]');
        if (pwaForeverBtn) {
            e.stopPropagation();
            window.ValuonPWA?.dismissInstallPromptForever?.(cachedUser, cachedClient);
            return;
        }
        const triggerDirectPushSubscribe = (btnEl) => {
            const lang = getNotifLang();
            const isRu = lang === 'ru';
            const t = getNotifT();
            // Must request Notification permission synchronously inside user gesture (critical for iOS Safari PWA!)
            const permPromise = (typeof Notification !== 'undefined' && typeof Notification.requestPermission === 'function')
                ? Notification.requestPermission()
                : Promise.resolve('denied');
            if (btnEl) btnEl.disabled = true;
            import('./push-helper.js?v=202612291008')
                .then(({ subscribeWebPush }) => subscribeWebPush(cachedClient, cachedUserId, lang, { permissionPromise: permPromise }))
                .then((res) => {
                    if (res?.ok) {
                        if (typeof window.showToast === 'function') {
                            window.showToast(t.msg_push_enabled || (isRu ? 'Пуш-уведомления включены' : 'Push notifications enabled'), 'success');
                        }
                    } else if (res?.reason === 'denied' && typeof window.showToast === 'function') {
                        window.showToast(t.setting_push_denied || (isRu ? 'Уведомления заблокированы в настройках браузера' : 'Notifications are blocked in browser settings'), 'warning');
                    }
                })
                .catch((err) => {
                    logError('notif:directPush', err);
                    if (typeof window.showToast === 'function') {
                        window.showToast(window.t('ui_failed_to_enable_push_notifications'), 'error');
                    }
                })
                .finally(() => {
                    if (btnEl) btnEl.disabled = false;
                });
        };

        const warrantyPushBtn = e.target.closest('[data-notif-warranty-push]');
        if (warrantyPushBtn) {
            e.stopPropagation();
            haptic(10);
            const canDirectPush = typeof Notification !== 'undefined' && 'PushManager' in window && 'serviceWorker' in navigator;
            const isIosNonStandalone = /iP(hone|ad|od)/i.test(navigator.userAgent || '') && !window.ValuonPWA?.isStandalone?.();
            if (canDirectPush && !isIosNonStandalone) {
                triggerDirectPushSubscribe(warrantyPushBtn);
            } else {
                window.ValuonPWA?.openInstallModal?.();
            }
            return;
        }

        const pwaEnablePushBtn = e.target.closest('[data-notif-pwa-enable-push]');
        if (pwaEnablePushBtn) {
            e.stopPropagation();
            haptic(10);
            triggerDirectPushSubscribe(pwaEnablePushBtn);
            return;
        }
        const pwaDismissPushBtn = e.target.closest('[data-notif-pwa-dismiss-push]');
        if (pwaDismissPushBtn) {
            e.stopPropagation();
            window.ValuonPWA?.dismissPushPhase2Prompt?.(cachedUser);
            return;
        }

        const openRecBtn = e.target.closest('[data-notif-open-receipt]');
        if (openRecBtn) {
            e.stopPropagation();
            const receiptId = openRecBtn.getAttribute('data-notif-open-receipt');
            const notifId = openRecBtn.getAttribute('data-notif-id-ref');
            if (notifId) markOneRead(notifId);
            navigateToReceipt(receiptId);
            return;
        }

        const dismissBtn = e.target.closest('[data-notif-dismiss]');
        if (dismissBtn) {
            e.stopPropagation();
            const id = dismissBtn.getAttribute('data-notif-dismiss');
            const cardEl = dismissBtn.closest('.notification-card');
            dismissNotification(id, cardEl);
            return;
        }

        const card = e.target.closest('.notification-card[data-notif-id]');
        if (card) {
            const id = card.getAttribute('data-notif-id');
            const notifType = card.getAttribute('data-notif-type') || '';
            const entityType = card.getAttribute('data-entity-type') || '';
            const entityId = card.getAttribute('data-entity-id') || '';
            const receiptId = card.getAttribute('data-receipt-id') || '';

            const isItemNav = (entityType === 'item' || (entityType === 'receipt_item' && notifType.startsWith('warranty_'))) && entityId;
            if (isItemNav) {
                navigateToItem(entityId, { onSuccess: () => { if (id) markOneRead(id, card); } });
                return;
            }

            if (id) markOneRead(id);

            if (notifType === 'receipt_claimed' || notifType === 'shop_invite') {
                window.location.href = '/business';
                return;
            }

            if ((entityType === 'business_receipt' || entityType === 'receipt_item') && receiptId) {
                navigateToReceipt(receiptId);
                return;
            }

            if ((entityType === 'item' || entityType === 'receipt_item') && entityId) {
                navigateToItem(entityId);
            }
        }
    });

    const markAllBtn = document.getElementById('notif-mark-all-read-btn');
    markAllBtn?.addEventListener('click', async () => {
        if (!cachedClient || markAllBtn.disabled) return;
        const unreadIds = cachedNotifications.filter(n => !n.read_at).map(n => n.id);
        if (!unreadIds.length && !(cachedTotalDbUnread && cachedUserId)) return;
        ++loadNotificationsSeq;

        markAllBtn.disabled = true;
        const nowIso = new Date().toISOString();
        const maxLoadedCreated = cachedNotifications.reduce(
            (m, n) => (n.created_at && n.created_at > m ? n.created_at : m),
            ''
        );
        const cutoffIso = maxLoadedCreated && maxLoadedCreated > nowIso ? maxLoadedCreated : nowIso;
        const previousCount = cachedTotalDbUnread;
        const prevReadMap = new Map(cachedNotifications.map(n => [n.id, n.read_at]));
        cachedNotifications.forEach(n => { if (!n.read_at) n.read_at = nowIso; });
        cachedTotalDbUnread = 0;
        renderNotificationsList(container);

        try {
            let updateQuery = cachedClient
                .from('notifications')
                .update({ read_at: nowIso })
                .is('read_at', null)
                .is('dismissed_at', null)
                .lte('created_at', cutoffIso);
            if (!cachedExpiryAlertsEnabled) updateQuery = updateQuery.not('type', 'like', 'warranty_%');
            if (cachedUserId) {
                updateQuery = updateQuery.eq('user_id', cachedUserId);
            } else {
                updateQuery = updateQuery.in('id', unreadIds);
            }
            const { error } = await updateQuery;
            if (error) throw error;
            broadcastNotifSync();
            if (cachedUserId) {
                const counts = await computeActiveAlertsCount(cachedUserId, cachedClient);
                cachedTotalDbUnread = counts.dbUnread;
                updateNotifBadge(counts.total, counts.dbUnread);
            }
            if (currentNotifFilter === 'unread') {
                ++loadNotificationsSeq;
                notifCursor = null;
                cachedNotifications = cachedNotifications.filter(n => !n.read_at);
                renderNotificationsList(container);
            }
            const t = getNotifT();
            if (typeof window.showToast === 'function') {
                window.showToast(t.notif_all_read || 'All notifications read', 'success');
            }
        } catch (err) {
            logError('notif:markAllRead', err);
            window.showToast?.(window.t('msg_save_error'), 'error');
            cachedNotifications.forEach(n => { if (prevReadMap.has(n.id)) n.read_at = prevReadMap.get(n.id); });
            cachedTotalDbUnread = previousCount;
            renderNotificationsList(container);
        } finally {
            markAllBtn.disabled = false;
        }
    });
}

export async function refreshNotifBadge() {
    try {
        const auth = await requireAuth();
        if (!auth) return;
        cachedUserId = auth.user.id;
        cachedUser = auth.user;
        cachedClient = auth.client;
        if (notifInitialized) {
            await loadNotifications(auth.user.id, auth.client);
            currentNotifLang = getNotifLang();
        } else {
            const counts = await computeActiveAlertsCount(auth.user.id, auth.client);
            updateNotifBadge(counts.total, counts.dbUnread);
        }
    } catch (e) {
        logError('notif:badgeRefresh', e);
    }
}

let loadNotificationsSeq = 0;
let notifLoadFailed = false;
const NOTIF_SYNC_STORAGE_KEY = 'valuon-notif-sync';

function broadcastNotifSync() {
    try {
        localStorage.setItem(NOTIF_SYNC_STORAGE_KEY, `${Date.now()}:${Math.random().toString(36).slice(2, 6)}`);
    } catch (_) { /* ignore storage restrictions */ }
}

async function loadNotifications(userId, client, cursor = null, { silent = false } = {}) {
    const container = document.getElementById('notifications-container');
    if (!container) return;

    bindNotificationActions(container);
    const seq = ++loadNotificationsSeq;

    const filter = currentNotifFilter;
    if (!cursor && !silent) {
        notifCursor = null;
        container.innerHTML = `<div class="loading-state"><i class="fa-solid fa-circle-notch fa-spin"></i> ${escapeHtml(getNotifT().notif_checking)}</div>`;
    } else if (!cursor) {
        notifCursor = null;
    }
    const expiryAlertsEnabled = cursor ? cachedExpiryAlertsEnabled : await getExpiryAlertsEnabled(userId, client);
    if (seq !== loadNotificationsSeq) return;

    const base = (fields, options) => {
        let q = client.from('notifications').select(fields, options)
            .eq('user_id', userId).is('dismissed_at', null);
        if (!expiryAlertsEnabled) q = q.not('type', 'like', 'warranty_%');
        return q;
    };
    let query = base('id, type, severity, entity_type, entity_id, payload, read_at, created_at')
        .order('created_at', { ascending: false }).order('id', { ascending: false })
        .limit(NOTIF_PAGE_SIZE + 1);
    if (filter === 'unread') query = query.is('read_at', null);
    if (filter === 'receipts') query = query.like('type', 'receipt_%');
    if (filter === 'warranties') query = query.like('type', 'warranty_%');
    if (cursor) {
        const { created_at: date, id } = cursor;
        query = query.or(`created_at.lt.${date},and(created_at.eq.${date},id.lt.${id})`);
    }
    const [page, unread] = await Promise.all([
        query, base('id', { count: 'exact', head: true }).is('read_at', null),
    ]);
    if (seq !== loadNotificationsSeq) return;
    if (page.error || unread.error) {
        logError('notif:load', page.error || unread.error);
        const message = window.t('ui_data_load_error');
        if (cursor) {
            window.showToast?.(message, 'error');
        } else {
            notifLoadFailed = true;
            if (!silent) {
                const retryLabel = window.t('ui_retry') || (getNotifLang() !== 'ru' ? 'Try again' : 'Повторить');
                container.innerHTML = `<div class="empty-state error" style="display:flex;flex-direction:column;align-items:center;gap:0.75rem;">
                    <p style="margin:0;">${escapeHtml(message)}</p>
                    <button type="button" class="btn btn-outline btn-sm btn-retry-notifs">
                        <i class="fa-solid fa-rotate-right" aria-hidden="true"></i>
                        <span>${escapeHtml(retryLabel)}</span>
                    </button>
                </div>`;
                const retryBtn = container.querySelector('.btn-retry-notifs');
                retryBtn?.addEventListener('click', () => {
                    retryBtn.disabled = true;
                    loadNotifications(userId, client);
                }, { once: true });
            }
        }
        return false;
    }
    notifLoadFailed = false;
    const records = page.data.slice(0, NOTIF_PAGE_SIZE);
    notifCursor = page.data.length > NOTIF_PAGE_SIZE ? records[records.length - 1] : null;
    cachedExpiryAlertsEnabled = expiryAlertsEnabled;
    const known = new Set(cursor ? cachedNotifications.map(n => n.id) : []);
    cachedNotifications = cursor ? cachedNotifications.concat(records.filter(n => !known.has(n.id))) : records;
    cachedTotalDbUnread = unread.count;
    renderNotificationsList(container);
    return true;
}

let notifInitialized = false;
let notifLoadPromise = null;
let currentNotifLang = getNotifLang();

let cachedUserId = null;
let cachedUser = null;
let cachedClient = null;

async function ensureNotifLoaded() {
    if (notifInitialized && cachedUserId && cachedClient) {
        if (notifLoadFailed) {
            await loadNotifications(cachedUserId, cachedClient);
        } else {
            await loadNotifications(cachedUserId, cachedClient, null, { silent: true });
        }
        return;
    }
    if (notifLoadPromise) return notifLoadPromise;
    notifLoadPromise = (async () => {
        try {
            const auth = await requireAuth();
            if (!auth) return;
            cachedUserId = auth.user.id;
            cachedUser = auth.user;
            cachedClient = auth.client;
            const loaded = await loadNotifications(auth.user.id, auth.client);
            if (loaded) {
                currentNotifLang = getNotifLang();
                notifInitialized = true;
            }
        } catch (e) {
            logError('notif:load', e);
        } finally {
            notifLoadPromise = null;
        }
    })();
    return notifLoadPromise;
}

window.addEventListener('storage', (e) => {
    if (e.key !== NOTIF_SYNC_STORAGE_KEY || !cachedUserId || !cachedClient) return;
    if (notifInitialized) {
        loadNotifications(cachedUserId, cachedClient, null, { silent: true }).catch(() => {});
    } else {
        computeActiveAlertsCount(cachedUserId, cachedClient)
            .then((counts) => updateNotifBadge(counts.total, counts.dbUnread))
            .catch(() => {});
    }
});

document.querySelectorAll('[data-view="notifications"]').forEach(el => {
    el.addEventListener('click', ensureNotifLoaded);
});

window.addEventListener('dashboard-view-changed', (e) => {
    if (e.detail?.viewId === 'view-notifications') {
        ensureNotifLoaded();
    }
});

const hasNotifContainer = Boolean(document.getElementById('notifications-container'));
const startsOnNotifView = hasNotifContainer && (
    window.location.hash === '#view-notifications'
    || window.__targetView === 'view-notifications'
    || sessionStorage.getItem('dashboard-view') === 'view-notifications'
);

let realtimeNotifChannel = null;

function subscribeRealtimeNotifications(userId, client) {
    if (realtimeNotifChannel || !userId || !client?.channel) return;
    realtimeNotifChannel = client
        .channel(`notif-live-${userId}`)
        .on(
            'postgres_changes',
            {
                event: 'INSERT',
                schema: 'public',
                table: 'notifications',
                filter: `user_id=eq.${userId}`,
            },
            async (payload) => {
                const row = payload?.new;
                if (!row || row.dismissed_at) return;
                if (row.type?.startsWith('warranty_') && !cachedExpiryAlertsEnabled) return;

                haptic(12);
                ringNotificationBell();

                const isReceiptLifecycleEvent = row.type === 'receipt_refunded'
                    || row.type === 'receipt_partially_refunded'
                    || row.type === 'receipt_voided';

                if (notifInitialized) {
                    if (isReceiptLifecycleEvent) {
                        // A refund/void trigger may also dismiss warranty reminders in DB; reload actual state.
                        await loadNotifications(userId, client);
                    } else if (!cachedNotifications.some(n => n.id === row.id)) {
                        if (matchesNotifFilter(row)) cachedNotifications = [row, ...cachedNotifications];
                        if (!row.read_at && cachedTotalDbUnread !== null) {
                            cachedTotalDbUnread += 1;
                        }
                        const container = document.getElementById('notifications-container');
                        if (container) renderNotificationsList(container);
                    }
                } else {
                    const counts = await computeActiveAlertsCount(userId, client);
                    updateNotifBadge(counts.total, counts.dbUnread);
                }

                // Live-sync verified items, warranty stats, and receipts on issue/refund/void
                if (typeof row.type === 'string' && row.type.startsWith('receipt_')) {
                    window.dispatchEvent(new CustomEvent('valuon:receipts-updated', { detail: row }));
                }
            }
        )
        .on(
            'postgres_changes',
            {
                event: 'UPDATE',
                schema: 'public',
                table: 'notifications',
                filter: `user_id=eq.${userId}`,
            },
            async (payload) => {
                const row = payload?.new;
                if (!row) return;
                if (notifInitialized) {
                    if (row.dismissed_at) {
                        cachedNotifications = cachedNotifications.filter(n => n.id !== row.id);
                    } else {
                        const idx = cachedNotifications.findIndex(n => n.id === row.id);
                        if (idx >= 0) {
                            if (matchesNotifFilter(row)) cachedNotifications[idx] = { ...cachedNotifications[idx], ...row };
                            else cachedNotifications.splice(idx, 1);
                        }
                    }
                    const counts = await computeActiveAlertsCount(userId, client);
                    cachedTotalDbUnread = counts.dbUnread;
                    updateNotifBadge(counts.total, counts.dbUnread);
                    const container = document.getElementById('notifications-container');
                    if (container) renderNotificationsList(container);
                } else {
                    const counts = await computeActiveAlertsCount(userId, client);
                    updateNotifBadge(counts.total, counts.dbUnread);
                }
            }
        )
        .subscribe();

    window.addEventListener('beforeunload', () => {
        if (realtimeNotifChannel && client?.removeChannel) {
            client.removeChannel(realtimeNotifChannel);
            realtimeNotifChannel = null;
        }
    });
}

if (startsOnNotifView) {
    ensureNotifLoaded().then(() => {
        if (cachedUserId && cachedClient) subscribeRealtimeNotifications(cachedUserId, cachedClient);
    });
}

window.addEventListener('lang-changed', () => {
    const newLang = getNotifLang();
    if (notifInitialized && newLang !== currentNotifLang) {
        currentNotifLang = newLang;
        const container = document.getElementById('notifications-container');
        if (container) renderNotificationsList(container);
    }
    if (cachedPendingShopInvites.length > 0) renderDashboardShopInvites();
});

window.addEventListener('phone-changed', async () => {
    if (notifInitialized && cachedUserId && cachedClient) {
        try {
            await loadNotifications(cachedUserId, cachedClient);
        } catch (e) {
            logError('notif:reloadPhone', e);
        }
    } else {
        refreshNotifBadge();
    }
});

window.addEventListener('valuon:pwa-prompt-changed', () => {
    if (notifInitialized) {
        const container = document.getElementById('notifications-container');
        if (container) renderNotificationsList(container);
    } else if (cachedUserId && cachedClient) {
        computeActiveAlertsCount(cachedUserId, cachedClient)
            .then((counts) => updateNotifBadge(counts.total, counts.dbUnread))
            .catch(() => {});
    }
});

let cachedPendingShopInvites = [];

function renderDashboardShopInvites() {
    const banner = document.getElementById('dash-pending-invites-banner');
    const bizLinks = document.querySelectorAll('a[href="business.html"], a[href="/business.html"], a[href="/business"]');
    if (!banner) return;

    if (!Array.isArray(cachedPendingShopInvites) || cachedPendingShopInvites.length === 0) {
        banner.classList.add('is-hidden');
        banner.innerHTML = '';
        bizLinks.forEach((a) => a.classList.remove('has-pending-invite'));
        return;
    }

    const lang = getNotifLang();
    const isRu = lang === 'ru';
    const tr = (key, fallback) => {
        if (typeof window.t === 'function') {
            const val = window.t(key);
            if (val && val !== key) return val;
        }
        return fallback;
    };
    const roleLabels = {
        owner: tr('role_owner', isRu ? 'Владелец' : 'Owner'),
        manager: tr('role_manager', isRu ? 'Менеджер' : 'Manager'),
        cashier: tr('role_cashier', isRu ? 'Кассир' : 'Cashier'),
    };

    banner.innerHTML = cachedPendingShopInvites.map((inv) => {
        const shopName = escapeHtml(inv.shop_name || (isRu ? 'Магазин' : 'Shop'));
        const roleTxt = escapeHtml(roleLabels[inv.role] || inv.role || '');
        const title = tr('dash_invite_banner_title', isRu ? 'Вас пригласили в команду «{shop}»' : 'You\'ve been invited to join "{shop}"')
            .replace('{shop}', () => shopName);
        const sub = tr('dash_invite_banner_sub', isRu ? 'Роль: {role} · Нажмите «Принять», чтобы открыть рабочую панель' : 'Role: {role} · Accept to open the business dashboard')
            .replace('{role}', () => roleTxt);
        const btnTxt = tr('dash_invite_accept_btn', isRu ? 'Принять и открыть' : 'Accept & Open');
        return `
            <div class="dash-invite-card">
                <div class="dash-invite-info">
                    <span class="dash-invite-icon"><i class="fa-solid fa-user-plus" aria-hidden="true"></i></span>
                    <div>
                        <div class="dash-invite-title">${title}</div>
                        <div class="dash-invite-sub">${sub}</div>
                    </div>
                </div>
                <button type="button" class="btn btn-primary dash-invite-accept-btn" data-invite-id="${escapeHtml(inv.id)}">
                    ${escapeHtml(btnTxt)}
                </button>
            </div>`;
    }).join('');

    banner.classList.remove('is-hidden');
    bizLinks.forEach((a) => a.classList.add('has-pending-invite'));

    banner.querySelectorAll('.dash-invite-accept-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
            if (!cachedClient) return;
            const inviteId = btn.dataset.inviteId;
            if (!inviteId) return;
            btn.disabled = true;
            try {
                const { error } = await cachedClient.rpc('accept_shop_invite_by_id', { p_invite_id: inviteId });
                if (error) {
                    const msg = String(error.message || '');
                    const errTxt = msg.includes('EMAIL_NOT_CONFIRMED')
                        ? tr('dash_invite_err_email_unconfirmed', isRu ? 'Сначала подтвердите email аккаунта' : 'Please confirm your email first')
                        : msg.includes('MEMBER_SUSPENDED')
                            ? tr('dash_invite_err_suspended', isRu ? 'Доступ к этому магазину приостановлен' : 'Access to this shop is suspended')
                            : (msg.includes('INVITE_EXPIRED') || msg.includes('INVITE_REVOKED') || msg.includes('INVITE_NOT_FOUND'))
                                ? tr('dash_invite_err_expired', isRu ? 'Приглашение устарело или отозвано. Попросите владельца отправить новое.' : 'This invitation has expired or been revoked. Ask the shop owner for a new one.')
                                : tr('dash_invite_err_generic', isRu ? 'Не удалось принять приглашение' : 'Could not accept invitation');
                    window.showToast?.(errTxt, 'error');
                    if (msg.includes('INVITE_EXPIRED') || msg.includes('INVITE_REVOKED') || msg.includes('INVITE_NOT_FOUND')) {
                        cachedPendingShopInvites = cachedPendingShopInvites.filter((x) => String(x.id) !== String(inviteId));
                        renderDashboardShopInvites();
                    } else {
                        btn.disabled = false;
                    }
                    return;
                }
                haptic('success');
                window.showToast?.(tr('dash_invite_accepted', isRu ? 'Приглашение принято!' : 'Invitation accepted!'), 'success');
                window.location.href = '/business.html';
            } catch (err) {
                logError('dash:acceptShopInvite', err);
                btn.disabled = false;
            }
        });
    });
}

async function loadDashboardShopInvites(sbClient) {
    if (!sbClient || navigator.onLine === false) return;
    try {
        const { data, error } = await sbClient.rpc('get_my_business_context');
        if (error || !data) return;
        cachedPendingShopInvites = Array.isArray(data.pending_invites) ? data.pending_invites : [];
        renderDashboardShopInvites();
    } catch (_) { /* ignore non-critical invite check */ }
}

if (!startsOnNotifView) {
    (async function initNotifBadge() {
        try {
            const auth = await requireAuth();
            if (!auth) return;
            cachedUserId = auth.user.id;
            cachedUser = auth.user;
            cachedClient = auth.client;
            cachedExpiryAlertsEnabled = await getExpiryAlertsEnabled(auth.user.id, auth.client);
            const counts = await computeActiveAlertsCount(auth.user.id, auth.client);
            updateNotifBadge(counts.total, counts.dbUnread);
            subscribeRealtimeNotifications(auth.user.id, auth.client);
            void loadDashboardShopInvites(auth.client);
        } catch (e) {
            logError('notif:badgeInit', e);
        }
    })();
} else {
    requireAuth().then((auth) => {
        if (!auth) return;
        cachedUserId = auth.user.id;
        cachedUser = auth.user;
        cachedClient = auth.client;
        void loadDashboardShopInvites(auth.client);
    }).catch(() => {});
}
