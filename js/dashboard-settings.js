import { requireAuth, invalidateProfileCache, markExplicitLogout, resolveAppRoute } from './dashboard-auth.js?v=202612121515';
import { isValidEmail, logError } from './security.js?v=202612121515';
import { refreshNotifBadge } from './dashboard-notifications.js?v=202612121515';
import {
    checkPasswordStrength,
    initPasswordStrength,
    initPasswordMatch
} from './password-strength.js?v=202612121515';
import { formatPhoneDisplay, buildBuyerReceiptOrFilter } from './phone-utils.js?v=202612121515';
import { attachModalA11y } from './modal-a11y.js?v=202612121515';
import { subscribeWebPush } from './push-helper.js?v=202612121515';
import { isNoWarranty, calculateDaysLeft } from './warranty-utils.js?v=202612121515';
import { isTelegramMiniApp, isSyntheticTelegramEmail, confirmSyntheticEmailChange } from './telegram-miniapp.js?v=202612121515';

function getSettingsLang() {
    return (window.getValuonLang ? window.getValuonLang() : 'en');
}

function getSettingsT() {
    const lang = getSettingsLang();
    return window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
}

let settingsBound = false;
let settingsProfileLoaded = false;
let reloadSettingsProfileFn = null;

async function initSettings() {
    const auth = await requireAuth();
    if (!auth) return;
    if (settingsBound) return;
    settingsBound = true;

    const { user, client } = auth;

    const userIdInput = document.getElementById('settings-user-id');
    const copyUserIdBtn = document.getElementById('copy-user-id-btn');
    const phoneDisplayInput = document.getElementById('settings-phone');
    const removePhoneBtn = document.getElementById('remove-phone-btn');
    const phoneVerifiedBadge = document.getElementById('phone-verified-badge');
    const tgVerifyRow = document.getElementById('tg-verify-row');
    const verifyPhoneTgBtn = document.getElementById('verify-phone-tg-btn');
    const tgVerifyPanel = document.getElementById('tg-verify-panel');
    const tgOpenBotLink = document.getElementById('tg-open-bot-link');
    const tgCancelBtn = document.getElementById('tg-cancel-btn');

    let currentPhoneE164 = null;
    let currentPhoneVerified = false;
    let currentTelegramLinked = false;
    let currentTelegramAlerts = true;
    let tgPollTimer = null;
    let tgReturnHandler = null;
    let tgVerifyStartedAt = null;
    let tgPrevPhone = null;
    let tgPrevVerified = false;

    if (userIdInput) userIdInput.value = user.id || '';

    if (copyUserIdBtn && user.id) {
        copyUserIdBtn.addEventListener('click', async () => {
            const t = getSettingsT();
            try {
                await navigator.clipboard.writeText(user.id);
                const iconEl = copyUserIdBtn.querySelector('i');
                const spanEl = copyUserIdBtn.querySelector('span');
                copyUserIdBtn.classList.add('is-copied');
                if (iconEl) iconEl.className = 'fa-solid fa-check';
                if (spanEl) spanEl.textContent = t.btn_copied_id || 'Скопировано';
                showToast(t.msg_user_id_copied || 'ID пользователя скопирован', 'success');
                setTimeout(() => {
                    copyUserIdBtn.classList.remove('is-copied');
                    if (iconEl) iconEl.className = 'fa-regular fa-copy';
                    const tNow = getSettingsT();
                    if (spanEl) spanEl.textContent = tNow.btn_copy_id || 'Копировать';
                }, 1800);
            } catch (err) {
                logError('settings:copyUserId', err);
            }
        });
    }

    function syncPhoneDisplayUI() {
        const t = getSettingsT();
        if (phoneDisplayInput) {
            phoneDisplayInput.value = currentPhoneE164 ? formatPhoneDisplay(currentPhoneE164) : '';
            phoneDisplayInput.placeholder = t.phone_not_set || 'Не указан';
        }
        if (removePhoneBtn) {
            removePhoneBtn.classList.toggle('hidden', !currentPhoneE164);
        }
        if (phoneVerifiedBadge) {
            phoneVerifiedBadge.classList.toggle('hidden', !(currentPhoneE164 && currentPhoneVerified));
        }
        const phoneHintEl = document.getElementById('phone-field-hint');
        if (phoneHintEl) {
            const isVerified = Boolean(currentPhoneE164 && currentPhoneVerified);
            const hintKey = isVerified ? 'phone_settings_hint' : 'phone_optional_hint';
            phoneHintEl.setAttribute('data-i18n', hintKey);
            phoneHintEl.textContent = t[hintKey] || (isVerified
                ? 'Используется для входа по номеру и автоматического получения чеков'
                : 'Необязательно. Чеки по email приходят автоматически. Привязка через Telegram нужна только для получения чеков по номеру телефона.');
        }
        if (verifyPhoneTgBtn && !tgPollTimer) {
            const btnKey = !currentPhoneE164
                ? 'btn_link_tg'
                : (currentPhoneVerified ? 'btn_change_tg' : 'btn_verify_tg');
            const fallback = !currentPhoneE164
                ? 'Привязать через Telegram'
                : (currentPhoneVerified ? 'Сменить через Telegram' : 'Подтвердить через Telegram');
            verifyPhoneTgBtn.classList.toggle('is-subtle', Boolean(currentPhoneE164 && currentPhoneVerified));
            verifyPhoneTgBtn.innerHTML = `<i class="fa-brands fa-telegram" aria-hidden="true"></i> <span data-i18n="${btnKey}">${t[btnKey] || fallback}</span>`;
        }
        const tgToggleEl = document.getElementById('toggle-telegram');
        const tgDescEl = document.getElementById('toggle-telegram-desc');
        if (tgToggleEl) {
            tgToggleEl.disabled = !currentTelegramLinked;
            tgToggleEl.checked = currentTelegramLinked && currentTelegramAlerts;
        }
        if (tgDescEl) {
            const descKey = currentTelegramLinked ? 'setting_telegram_desc' : 'setting_telegram_unlinked';
            tgDescEl.setAttribute('data-i18n', descKey);
            tgDescEl.textContent = t[descKey] || (currentTelegramLinked
                ? 'Мгновенные оповещения в @Valuonbot о новых чеках, возвратах и сроках гарантии'
                : 'Привяжите номер через Telegram выше, чтобы получать уведомления в @Valuonbot');
        }
    }

    let isCheckingTg = false;
    let tgVerifyHandled = false;
    let tgPrevUpdatedAt = null;
    let pendingTgFeedbackCleanup = null;

    function clearPendingTgFeedback() {
        if (pendingTgFeedbackCleanup) {
            pendingTgFeedbackCleanup();
            pendingTgFeedbackCleanup = null;
        }
    }

    function runWhenPageVisible(fn) {
        clearPendingTgFeedback();
        if (!document.hidden && (typeof document.hasFocus !== 'function' || document.hasFocus())) {
            fn();
            return;
        }
        let fired = false;
        const onReturn = () => {
            if (fired || document.hidden) return;
            fired = true;
            clearPendingTgFeedback();
            setTimeout(fn, 180);
        };
        pendingTgFeedbackCleanup = () => {
            document.removeEventListener('visibilitychange', onReturn);
            window.removeEventListener('focus', onReturn);
            window.removeEventListener('pageshow', onReturn);
        };
        document.addEventListener('visibilitychange', onReturn);
        window.addEventListener('focus', onReturn);
        window.addEventListener('pageshow', onReturn);
    }

    function stopTgPolling() {
        if (tgPollTimer) {
            clearInterval(tgPollTimer);
            tgPollTimer = null;
        }
        if (tgReturnHandler) {
            window.removeEventListener('focus', tgReturnHandler);
            document.removeEventListener('visibilitychange', tgReturnHandler);
            tgReturnHandler = null;
        }
        tgVerifyStartedAt = null;
        tgPrevPhone = null;
        tgPrevVerified = false;
        tgPrevUpdatedAt = null;
        if (tgVerifyPanel) {
            tgVerifyPanel.classList.add('hidden');
        }
        if (verifyPhoneTgBtn) {
            verifyPhoneTgBtn.classList.remove('hidden', 'is-waiting');
            verifyPhoneTgBtn.disabled = false;
        }
        syncPhoneDisplayUI();
    }

    async function checkTgVerificationStatus() {
        if (isCheckingTg || tgVerifyHandled) return false;
        isCheckingTg = true;
        try {
            const [{ data }, { data: tokStatus, error: tokErr }] = await Promise.all([
                client
                    .from('profiles')
                    .select('phone, phone_verified, telegram_chat_id, updated_at')
                    .eq('id', user.id)
                    .maybeSingle(),
                client.rpc('get_latest_telegram_verify_status'),
            ]);

            if (tgVerifyHandled) return true;

            const tokIsSuccess = !tokErr
                && (tokStatus?.status === 'used' || tokStatus?.status === 'verified')
                && !tokStatus?.error_code;
            const tokIsFresh = !tgVerifyStartedAt
                || !tokStatus?.used_at
                || tokStatus.used_at >= tgVerifyStartedAt;
            const isTokenVerified = tokIsSuccess && tokIsFresh;
            const isFreshVerification = Boolean(
                data?.phone
                && data?.phone_verified
                && (
                    isTokenVerified
                    || !tgPrevVerified
                    || data.phone !== tgPrevPhone
                    || (tgPrevUpdatedAt && data.updated_at && data.updated_at !== tgPrevUpdatedAt)
                )
            );

            if (isFreshVerification) {
                tgVerifyHandled = true;
                currentPhoneE164 = data.phone;
                currentPhoneVerified = true;
                currentTelegramLinked = Boolean(data.telegram_chat_id);
                stopTgPolling();
                syncPhoneDisplayUI();

                let boundCount = Number(tokStatus?.bound_count || 0) || 0;
                if (!isTokenVerified) {
                    try {
                        await new Promise((r) => setTimeout(r, 400));
                        const { data: tokRetry } = await client.rpc('get_latest_telegram_verify_status');
                        boundCount = Number(tokRetry?.bound_count || 0) || boundCount;
                    } catch (_) { /* optional */ }
                }

                const t = getSettingsT();
                const isEn = getSettingsLang() !== 'ru';
                const baseMsg = t.msg_phone_tg_verified || (isEn ? 'Phone verified via Telegram!' : 'Номер подтверждён через Telegram!');
                const finalMsg = boundCount > 0
                    ? `${baseMsg} ${isEn ? `Linked receipts: ${boundCount}` : `Привязано чеков: ${boundCount}`}`
                    : baseMsg;

                runWhenPageVisible(() => {
                    window.valuonHaptic?.([12, 30, 18]);
                    if (phoneVerifiedBadge) {
                        phoneVerifiedBadge.classList.remove('is-popping');
                        void phoneVerifiedBadge.offsetWidth;
                        phoneVerifiedBadge.classList.add('is-popping');
                        setTimeout(() => phoneVerifiedBadge.classList.remove('is-popping'), 520);
                    }
                    if (phoneDisplayInput) {
                        phoneDisplayInput.classList.remove('phone-verified-flash');
                        void phoneDisplayInput.offsetWidth;
                        phoneDisplayInput.classList.add('phone-verified-flash');
                        setTimeout(() => phoneDisplayInput.classList.remove('phone-verified-flash'), 900);
                    }
                    showToast(finalMsg, 'success');
                });

                window.dispatchEvent(new CustomEvent('phone-changed', { detail: { phone: data.phone, boundCount } }));
                window.dispatchEvent(new CustomEvent('valuon:receipts-updated', { detail: { source: 'telegram-verify', boundCount } }));
                refreshNotifBadge();
                return true;
            }

            // Check if the Telegram bot recorded a failure (e.g. phone/chat already linked) or token expired
            if (!tokErr && tokStatus && tokStatus.status === 'error') {
                tgVerifyHandled = true;
                stopTgPolling();
                const t = getSettingsT();
                const isEn = getSettingsLang() !== 'ru';
                const errMessages = {
                    phone_taken: t.msg_phone_tg_taken || (isEn
                        ? 'This phone number is already linked to another Valuon account.'
                        : 'Этот номер телефона уже привязан к другому аккаунту Valuon.'),
                    telegram_taken: t.msg_phone_tg_chat_taken || (isEn
                        ? 'This Telegram account is already linked to another Valuon account.'
                        : 'Этот Telegram-аккаунт уже привязан к другому аккаунту Valuon.'),
                    invalid_phone: t.msg_phone_tg_invalid || (isEn
                        ? 'Could not read phone number format. Please try again.'
                        : 'Не удалось распознать формат номера. Попробуйте ещё раз.'),
                    save_failed: t.msg_phone_tg_save_failed || (isEn
                        ? 'Failed to save your phone number. Please try again later.'
                        : 'Не удалось сохранить номер. Попробуйте позже.'),
                };
                const errMsg = errMessages[tokStatus.error_code] || errMessages.save_failed;
                runWhenPageVisible(() => {
                    window.valuonHaptic?.([24, 40, 24]);
                    showToast(errMsg, 'error');
                });
                return true;
            }
            if (!tokErr && tokStatus && tokStatus.status === 'expired') {
                tgVerifyHandled = true;
                stopTgPolling();
                const t = getSettingsT();
                const isEn = getSettingsLang() !== 'ru';
                const expMsg = t.msg_phone_tg_expired || (isEn
                    ? 'Verification link expired. Please try again.'
                    : 'Ссылка подтверждения истекла. Попробуйте ещё раз.');
                runWhenPageVisible(() => {
                    showToast(expMsg, 'warning');
                });
                return true;
            }

            return false;
        } finally {
            isCheckingTg = false;
        }
    }

    if (tgCancelBtn) {
        tgCancelBtn.addEventListener('click', () => {
            window.valuonHaptic?.(8);
            stopTgPolling();
        });
    }

    if (verifyPhoneTgBtn) {
        verifyPhoneTgBtn.addEventListener('click', async () => {
            const t = getSettingsT();
            const lang = getSettingsLang();
            window.valuonHaptic?.(8);
            verifyPhoneTgBtn.disabled = true;
            verifyPhoneTgBtn.innerHTML = `<i class="fa-solid fa-circle-notch fa-spin" aria-hidden="true"></i> <span>${t.btn_verify_tg_waiting || (lang !== 'ru' ? 'Creating link...' : 'Создаём ссылку...')}</span>`;
            try {
                clearPendingTgFeedback();
                tgVerifyHandled = false;
                tgVerifyStartedAt = new Date().toISOString();
                tgPrevPhone = currentPhoneE164;
                tgPrevVerified = currentPhoneVerified;
                const { data: prevProf } = await client
                    .from('profiles')
                    .select('updated_at')
                    .eq('id', user.id)
                    .maybeSingle();
                tgPrevUpdatedAt = prevProf?.updated_at || null;

                const { data, error } = await client.functions.invoke('telegram-verify-start', {
                    body: { lang }
                });
                if (error || !data?.url) throw error || new Error('no_url');

                // Show inline waiting panel with direct link (works even when iOS Safari blocks async window.open)
                if (tgOpenBotLink) tgOpenBotLink.href = data.url;
                verifyPhoneTgBtn.classList.add('hidden');
                if (tgVerifyPanel) tgVerifyPanel.classList.remove('hidden');

                window.open(data.url, '_blank', 'noopener');

                let checks = 0;
                if (tgPollTimer) clearInterval(tgPollTimer);
                tgPollTimer = setInterval(async () => {
                    checks++;
                    const done = await checkTgVerificationStatus();
                    if (done) {
                        stopTgPolling();
                    } else if (checks >= 48) {
                        stopTgPolling();
                        const isRu = getSettingsLang() === 'ru';
                        showToast(
                            isRu
                                ? 'Время ожидания истекло. Если вы уже подтвердили номер в Telegram, обновите страницу или попробуйте снова.'
                                : 'Verification timed out. If you already confirmed in Telegram, refresh the page or try again.',
                            'warning'
                        );
                    }
                }, 2500);

                tgReturnHandler = () => {
                    if (!document.hidden && tgPollTimer) {
                        checkTgVerificationStatus();
                    }
                };
                window.addEventListener('focus', tgReturnHandler);
                document.addEventListener('visibilitychange', tgReturnHandler);
            } catch (err) {
                logError('settings:tgVerifyStart', err);
                showToast(t.msg_phone_tg_error || 'Не удалось создать ссылку Telegram. Попробуйте позже.', 'error');
                stopTgPolling();
            }
        });
    }

    async function loadProfile() {
        try {
            const { data: freshAuth } = await client.auth.getUser();
            if (freshAuth?.user) user = freshAuth.user;
        } catch (_) { /* use cached session user */ }

        const emailInput = document.getElementById('settings-email');
        const emailVerifiedBadge = document.getElementById('email-verified-badge');
        const firstNameInput = document.getElementById('settings-first-name');
        const lastNameInput = document.getElementById('settings-last-name');
        const birthdateInput = document.getElementById('settings-birthdate');
        const currencySelect = document.getElementById('settings-currency');
        const toggleExpiry = document.getElementById('toggle-expiry');
        const toggleDigest = document.getElementById('toggle-digest');

        const isSyntheticTg = isSyntheticTelegramEmail(user.email);
        if (emailInput) {
            emailInput.value = isSyntheticTg ? '' : (user.email || '');
            if (isSyntheticTg) {
                const lang = getSettingsLang();
                if (user.new_email) {
                    emailInput.placeholder = lang === 'ru'
                        ? `Ожидает подтверждения: ${user.new_email}`
                        : `Pending confirmation: ${user.new_email}`;
                } else {
                    emailInput.placeholder = lang === 'ru'
                        ? 'Добавьте email для входа с браузера'
                        : 'Add email for browser sign-in';
                }
            }
        }
        if (emailVerifiedBadge) {
            const isEmailVerified = Boolean(!isSyntheticTg && user.email && (user.email_confirmed_at || user.confirmed_at));
            emailVerifiedBadge.classList.toggle('hidden', !isEmailVerified);
        }
        if (!isSyntheticTg && user.email) {
            // Once the user confirms a real email, dismiss any pending setup_email reminder
            const nowIso = new Date().toISOString();
            client
                .from('notifications')
                .update({ read_at: nowIso, dismissed_at: nowIso })
                .eq('user_id', user.id)
                .eq('type', 'setup_email')
                .is('dismissed_at', null)
                .then(() => refreshNotifBadge(client, user).catch(() => {}))
                .catch(() => {});
        }

        if (currencySelect && typeof window.renderCurrencyOptions === 'function') {
            window.renderCurrencyOptions(currencySelect, getSettingsLang());
        }

        const { data, error } = await client
            .from('profiles')
            .select('*')
            .eq('id', user.id)
            .single();

        if (error && error.code !== 'PGRST116') {
            logError('settings:loadProfile', error);
            throw error;
        }

        function extractMetaNames(meta) {
            const m = meta || {};
            let first = String(m.first_name || m.given_name || '').trim();
            let last = String(m.last_name || m.family_name || '').trim();
            if (!first && !last) {
                const full = String(m.full_name || m.name || m.display_name || '').trim();
                if (full) {
                    const parts = full.split(/\s+/);
                    first = parts[0] || '';
                    last = parts.slice(1).join(' ');
                }
            }
            return { first, last };
        }

        const metaNames = extractMetaNames(user.user_metadata);

        if (data) {
            const useMetaNames = !data.first_name && !data.last_name;
            if (firstNameInput) firstNameInput.value = useMetaNames ? (metaNames.first || '') : (data.first_name || '');
            if (lastNameInput) lastNameInput.value = useMetaNames ? (metaNames.last || '') : (data.last_name || '');
            if (birthdateInput && data.birthdate) {
                birthdateInput.value = data.birthdate;
                if (birthdateInput._cdp) birthdateInput._cdp.syncDisplay();
            }
            if (currencySelect) currencySelect.value = data.currency || 'EUR';
            if (toggleExpiry) toggleExpiry.checked = data.expiry_alerts ?? true;
            if (toggleDigest) {
                toggleDigest.checked = Boolean(data.weekly_digest);
                toggleDigest.disabled = false;
                toggleDigest.removeAttribute('aria-disabled');
            }
            currentPhoneE164 = (data.phone_verified && data.phone) ? data.phone : null;
            currentPhoneVerified = Boolean(data.phone_verified && data.phone);
            currentTelegramLinked = Boolean(data.telegram_chat_id);
            currentTelegramAlerts = data.telegram_alerts !== false;
        } else {
            const metaFirstName = metaNames.first;
            const metaLastName = metaNames.last;
            const metaBirthdate = user.user_metadata?.birthdate || null;

            const baseInsert = {
                id: user.id,
                email: user.email || null,
                first_name: metaFirstName,
                last_name: metaLastName,
                birthdate: metaBirthdate,
                currency: 'EUR',
                expiry_alerts: true,
                weekly_digest: false,
                updated_at: new Date().toISOString()
            };
            await client.from('profiles').insert(baseInsert);

            if (firstNameInput) firstNameInput.value = metaFirstName;
            if (lastNameInput) lastNameInput.value = metaLastName;
            if (currencySelect) {
                currencySelect.value = 'EUR';
                if (typeof CustomSelect !== 'undefined') CustomSelect.refreshAll();
            }
            if (birthdateInput && metaBirthdate) {
                birthdateInput.value = metaBirthdate;
                if (birthdateInput._cdp) birthdateInput._cdp.syncDisplay();
            }
            currentPhoneE164 = null;
            currentPhoneVerified = false;
        }

        syncPhoneDisplayUI();

        const needsBirthdateFallback = Boolean(birthdateInput && !birthdateInput.value);
        if (needsBirthdateFallback) {
            const { data: { user: freshUser } } = await client.auth.getUser();
            if (freshUser?.user_metadata?.birthdate) {
                birthdateInput.value = freshUser.user_metadata.birthdate;
                if (birthdateInput._cdp) birthdateInput._cdp.syncDisplay();
            }
        }
    }

    reloadSettingsProfileFn = loadProfile;
    try {
        await loadProfile();
        settingsProfileLoaded = true;
    } catch (err) {
        settingsProfileLoaded = false;
        logError('settings:loadProfile', err);
    }

    if (typeof CustomSelect !== 'undefined') CustomSelect.refreshAll();

    if (typeof window.applyDashboardLang === 'function') {
        window.applyDashboardLang(getSettingsLang());
    }

    const saveBtn = document.getElementById('save-profile-btn');
    const firstNameInput = document.getElementById('settings-first-name');
    const lastNameInput = document.getElementById('settings-last-name');
    const birthdateInput = document.getElementById('settings-birthdate');
    const currencySelect = document.getElementById('settings-currency');
    let originalFirstName = firstNameInput?.value?.trim() || '';
    let originalLastName = lastNameInput?.value?.trim() || '';
    let originalBirthdate = birthdateInput?.value?.trim() || '';
    let originalCurrency = currencySelect?.value || '';

    let isSavingProfile = false;

    function updateSaveButtonState() {
        if (!saveBtn || !firstNameInput || !lastNameInput) return;
        if (isSavingProfile) {
            saveBtn.disabled = true;
            return;
        }
        const currentFirst = firstNameInput.value.trim();
        const currentLast = lastNameInput.value.trim();
        const currentBirthdate = birthdateInput?.value?.trim() || '';
        const currentCurrency = currencySelect?.value || '';
        const hasChanges = currentFirst !== originalFirstName || currentLast !== originalLastName
            || currentBirthdate !== originalBirthdate || currentCurrency !== originalCurrency;
        const clearedRequiredName = originalFirstName.length > 0 && currentFirst.length === 0;
        saveBtn.disabled = !hasChanges || clearedRequiredName;
    }

    if (firstNameInput) firstNameInput.addEventListener('input', updateSaveButtonState);
    if (lastNameInput) lastNameInput.addEventListener('input', updateSaveButtonState);
    if (birthdateInput) {
        birthdateInput.addEventListener('input', updateSaveButtonState);
        birthdateInput.addEventListener('change', updateSaveButtonState);
    }
    if (currencySelect) currencySelect.addEventListener('change', updateSaveButtonState);

    window.addEventListener('lang-changed', (e) => {
        const nextLang = e.detail?.lang || getSettingsLang();
        if (currencySelect && typeof window.renderCurrencyOptions === 'function') {
            window.renderCurrencyOptions(currencySelect, nextLang);
        }
        syncPhoneDisplayUI();
        if (typeof CustomSelect !== 'undefined') CustomSelect.refreshAll();
        if (currentTelegramLinked) {
            const supportedTgLangs = ['en', 'ru', 'et', 'de', 'fr', 'es'];
            const normTgLang = supportedTgLangs.includes(String(nextLang).toLowerCase()) ? String(nextLang).toLowerCase() : 'en';
            client
                .from('profiles')
                .update({ telegram_lang: normTgLang, updated_at: new Date().toISOString() })
                .eq('id', user.id)
                .then(() => { })
                .catch(() => { });
        }
    });

    updateSaveButtonState();

    if (saveBtn && firstNameInput && lastNameInput) {
        saveBtn.addEventListener('click', async () => {
            if (isSavingProfile) return;
            const firstName = firstNameInput.value.trim();
            const lastName = lastNameInput.value.trim();
            const birthdate = birthdateInput?.value?.trim() || '';
            const t = getSettingsT();
            const isRu = getSettingsLang() === 'ru';

            if (!firstName) {
                showToast(t.msg_name_required || (isRu ? 'Введите имя' : 'First name is required'), 'warning');
                return;
            }

            if (birthdate) {
                const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birthdate);
                const parsed = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
                const validDate = parsed && parsed.getFullYear() === Number(m[1]) && parsed.getMonth() === Number(m[2]) - 1 && parsed.getDate() === Number(m[3]);
                const today = new Date();
                today.setHours(0, 0, 0, 0);
                if (!validDate || parsed > today) {
                    showToast(isRu ? 'Проверьте корректность даты рождения' : 'Please check the birth date', 'warning');
                    return;
                }
                let age = today.getFullYear() - parsed.getFullYear();
                const md = today.getMonth() - parsed.getMonth();
                if (md < 0 || (md === 0 && today.getDate() < parsed.getDate())) age--;
                if (age < 16) {
                    showToast(isRu ? 'Вам должно быть не менее 16 лет' : 'You must be at least 16 years old', 'warning');
                    return;
                }
                if (age > 120) {
                    showToast(isRu ? 'Проверьте корректность даты рождения' : 'Please check the birth date', 'warning');
                    return;
                }
            }

            isSavingProfile = true;
            saveBtn.disabled = true;
            const originalHTML = saveBtn.innerHTML;
            saveBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';

            const currency = currencySelect?.value || 'EUR';

            try {
                const displayName = [firstName, lastName].filter(Boolean).join(' ').trim();
                const { error: dbError } = await client
                    .from('profiles')
                    .update({
                        first_name: firstName,
                        last_name: lastName,
                        birthdate: birthdate || null,
                        currency: currency,
                        updated_at: new Date().toISOString()
                    })
                    .eq('id', user.id);

                if (dbError) throw dbError;

                const { error: authUpdateErr } = await client.auth.updateUser({
                    data: {
                        first_name: firstName,
                        last_name: lastName,
                        display_name: displayName,
                        birthdate: birthdate || null,
                    }
                });
                if (authUpdateErr) throw authUpdateErr;

                originalFirstName = firstName;
                originalLastName = lastName;
                originalBirthdate = birthdate;
                originalCurrency = currency;
                window.dispatchEvent(new CustomEvent('currency-changed', { detail: { currency } }));
                window.dispatchEvent(new CustomEvent('valuon:profile-updated', { detail: { firstName, lastName, displayName } }));

                saveBtn.innerHTML = '<i class="fa-solid fa-check"></i>';
                const tSuccess = getSettingsT();
                showToast(tSuccess.msg_save_success || 'Данные успешно сохранены', 'success');
                setTimeout(() => {
                    saveBtn.innerHTML = originalHTML;
                    isSavingProfile = false;
                    updateSaveButtonState();
                }, 1500);
            } catch (err) {
                logError('settings:save', err);
                showToast(t.msg_save_error || 'Save failed', 'error');
                saveBtn.innerHTML = originalHTML;
                isSavingProfile = false;
                updateSaveButtonState();
            }
        });
    }

    async function saveToggle(field, value, toggleEl) {
        if (toggleEl) toggleEl.disabled = true;
        try {
            const { error } = await client
                .from('profiles')
                .update({ [field]: value, updated_at: new Date().toISOString() })
                .eq('id', user.id);
            if (error) throw error;
            return true;
        } catch (err) {
            if (toggleEl) toggleEl.checked = !value;
            logError('settings:updateField', err);
            showToast(getSettingsT().msg_save_error || 'Save failed', 'error');
            return false;
        } finally {
            if (toggleEl) {
                toggleEl.disabled = (toggleEl.id === 'toggle-telegram') ? !currentTelegramLinked : false;
            }
        }
    }

    const toggleExpiry = document.getElementById('toggle-expiry');
    const toggleDigest = document.getElementById('toggle-digest');
    const togglePush = document.getElementById('toggle-push');
    const togglePushDesc = document.getElementById('toggle-push-desc');
    const pushRow = document.getElementById('setting-row-push');
    const toggleTelegram = document.getElementById('toggle-telegram');

    if (toggleTelegram) {
        toggleTelegram.addEventListener('change', async (e) => {
            const nextVal = e.target.checked;
            const ok = await saveToggle('telegram_alerts', nextVal, toggleTelegram);
            if (ok) {
                currentTelegramAlerts = nextVal;
                const t = getSettingsT();
                showToast(
                    nextVal
                        ? (t.msg_tg_alerts_enabled || 'Telegram notifications enabled')
                        : (t.msg_tg_alerts_disabled || 'Telegram notifications disabled'),
                    nextVal ? 'success' : 'info'
                );
            }
        });
    }

    if (toggleExpiry) {
        toggleExpiry.addEventListener('change', async (e) => {
            const nextVal = e.target.checked;
            const ok = await saveToggle('expiry_alerts', nextVal, toggleExpiry);
            if (ok) {
                invalidateProfileCache();
                await refreshNotifBadge();
                const t = getSettingsT();
                showToast(
                    nextVal
                        ? (t.msg_expiry_alerts_enabled || 'Warranty expiry alerts enabled')
                        : (t.msg_expiry_alerts_disabled || 'Warranty expiry alerts disabled'),
                    nextVal ? 'success' : 'info'
                );
            }
        });
    }

    if (togglePush) {
        const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent || '');
        const isStandalone = window.matchMedia?.('(display-mode: standalone)')?.matches || window.navigator.standalone === true;
        const pushSupported = ('serviceWorker' in navigator) && ('PushManager' in window) && ('Notification' in window);

        const setPushDescKey = (key, fallback) => {
            if (!togglePushDesc) return;
            togglePushDesc.setAttribute('data-i18n', key);
            const t = getSettingsT();
            togglePushDesc.textContent = t[key] || fallback;
        };

        const initPushState = async () => {
            if (isIos && !isStandalone) {
                togglePush.checked = false;
                togglePush.disabled = true;
                pushRow?.classList.add('is-disabled');
                setPushDescKey('setting_push_ios_hint', 'Add Valuon to Home Screen to enable push notifications');
                return;
            }
            if (!pushSupported) {
                togglePush.checked = false;
                togglePush.disabled = true;
                pushRow?.classList.add('is-disabled');
                setPushDescKey('setting_push_unsupported', 'This browser does not support push notifications');
                return;
            }
            if (Notification.permission === 'denied') {
                togglePush.checked = false;
                togglePush.disabled = true;
                pushRow?.classList.add('is-disabled');
                setPushDescKey('setting_push_denied', 'Notifications are blocked in browser settings');
                return;
            }
            try {
                const reg = await navigator.serviceWorker.ready;
                const sub = await reg.pushManager.getSubscription();
                togglePush.checked = Boolean(sub);
                if (sub) {
                    const lang = getSettingsLang();
                    await client
                        .from('push_subscriptions')
                        .update({ lang, updated_at: new Date().toISOString() })
                        .eq('endpoint', sub.endpoint)
                        .eq('user_id', user.id);
                }
            } catch (err) {
                logError('settings:pushInit', err);
            }
        };

        initPushState();

        window.addEventListener('valuon:push-subscribed', () => {
            togglePush.checked = true;
            togglePush.disabled = false;
            pushRow?.classList.remove('is-disabled');
        });

        togglePush.addEventListener('change', async () => {
            const wantEnable = togglePush.checked;
            const t = getSettingsT();
            // Request Notification permission synchronously inside the user gesture for iOS Safari PWA compatibility
            const permissionPromise = (wantEnable && Notification.permission !== 'granted')
                ? Notification.requestPermission()
                : null;
            togglePush.disabled = true;

            try {
                if (wantEnable) {
                    const res = await subscribeWebPush(client, user.id, getSettingsLang(), { permissionPromise });
                    if (!res?.ok) {
                        togglePush.checked = false;
                        if (res?.reason === 'denied') {
                            pushRow?.classList.add('is-disabled');
                            setPushDescKey('setting_push_denied', 'Notifications are blocked in browser settings');
                        }
                        return;
                    }
                    showToast(t.msg_push_enabled || 'Push notifications enabled', 'success');
                } else {
                    const reg = await navigator.serviceWorker.ready;
                    const sub = await reg.pushManager.getSubscription();
                    if (sub) {
                        const endpoint = sub.endpoint;
                        await sub.unsubscribe().catch(() => { });
                        await client
                            .from('push_subscriptions')
                            .delete()
                            .eq('endpoint', endpoint)
                            .eq('user_id', user.id);
                    }
                    window.dispatchEvent(new CustomEvent('valuon:pwa-prompt-changed'));
                    showToast(t.msg_push_disabled || 'Push notifications disabled', 'info');
                }
            } catch (err) {
                logError('settings:pushToggle', err);
                togglePush.checked = !wantEnable;
                showToast(t.msg_push_error || 'Failed to configure push notifications', 'error');
            } finally {
                if (Notification.permission !== 'denied' && !(isIos && !isStandalone) && pushSupported) {
                    togglePush.disabled = false;
                }
            }
        });

        window.addEventListener('lang-changed', async () => {
            if (!togglePush.checked || !pushSupported) return;
            try {
                const reg = await navigator.serviceWorker.ready;
                const sub = await reg.pushManager.getSubscription();
                if (sub) {
                    await client
                        .from('push_subscriptions')
                        .update({ lang: getSettingsLang(), updated_at: new Date().toISOString() })
                        .eq('endpoint', sub.endpoint)
                        .eq('user_id', user.id);
                }
            } catch (_) { }
        });
    }

    if (toggleDigest) {
        toggleDigest.disabled = false;
        toggleDigest.addEventListener('change', async (e) => {
            const nextVal = e.target.checked;
            const ok = await saveToggle('weekly_digest', nextVal, toggleDigest);
            if (ok) {
                const t = getSettingsT();
                showToast(
                    nextVal
                        ? (t.msg_digest_enabled || 'Weekly digest enabled')
                        : (t.msg_digest_disabled || 'Weekly digest disabled'),
                    nextVal ? 'success' : 'info'
                );
            }
        });
    }

    const changeEmailBtn = document.getElementById('change-email-btn');
    const changeEmailForm = document.getElementById('change-email-form');
    const emailDisplayRow = document.getElementById('email-display-row');
    const newEmailInput = document.getElementById('new-email-input');
    const confirmEmailChange = document.getElementById('confirm-email-change');
    const cancelEmailChange = document.getElementById('cancel-email-change');
    let emailCheckTimeout = null;

    function setExpandPanel(el, open) {
        if (!el) return;
        el.classList.toggle('is-open', open);
        el.setAttribute('aria-hidden', String(!open));
        el.inert = !open;
    }

    function restoreSaveButton(btn) {
        if (!btn) return;
        const t = getSettingsT();
        const span = document.createElement('span');
        span.setAttribute('data-i18n', 'btn_save');
        span.textContent = t.btn_save || 'Save';
        btn.replaceChildren(span);
        btn.disabled = false;
    }

    function resetEmailForm() {
        clearTimeout(emailCheckTimeout);
        setExpandPanel(changeEmailForm, false);
        changeEmailBtn?.classList.remove('hidden');
        if (newEmailInput) newEmailInput.value = '';
        restoreSaveButton(confirmEmailChange);
    }

    if (newEmailInput) {
        newEmailInput.addEventListener('input', () => {
            clearTimeout(emailCheckTimeout);
            const val = newEmailInput.value.trim();
            if (!val) return;
            emailCheckTimeout = setTimeout(() => {
                const currentEmail = user.email?.toLowerCase() || '';
                if (val.toLowerCase() === currentEmail) {
                    const t = getSettingsT();
                    showToast(t.msg_same_email || 'This is your current email', 'warning');
                }
            }, 600);
        });

        newEmailInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                confirmEmailChange?.click();
            } else if (e.key === 'Escape') {
                e.preventDefault();
                resetEmailForm();
            }
        });
    }

    if (changeEmailBtn && changeEmailForm && emailDisplayRow) {
        changeEmailBtn.addEventListener('click', () => {
            setExpandPanel(changeEmailForm, true);
            changeEmailBtn.classList.add('hidden');
            newEmailInput?.focus();
        });

        cancelEmailChange?.addEventListener('click', resetEmailForm);

        confirmEmailChange?.addEventListener('click', async () => {
            const newEmail = newEmailInput?.value.trim();
            const t = getSettingsT();

            if (!newEmail || !isValidEmail(newEmail)) {
                showToast(t.msg_valid_email || 'Enter a valid email', 'warning');
                return;
            }

            if (newEmail.toLowerCase() === user.email?.toLowerCase()) {
                showToast(t.msg_same_email || 'This is your current email', 'warning');
                return;
            }

            confirmEmailChange.disabled = true;
            const originalHTML = confirmEmailChange.innerHTML;
            confirmEmailChange.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';

            try {
                const isSyntheticBefore = isSyntheticTelegramEmail(user.email);
                const { error } = await client.auth.updateUser(
                    { email: newEmail },
                    { emailRedirectTo: `${window.location.origin}/dashboard#view-settings` },
                );
                if (error) throw error;

                if (isSyntheticBefore) {
                    // Pre-confirm the non-existent synthetic old-email half so clicking the single link
                    // in newEmail completes the email change cleanly without ever faking verification.
                    await confirmSyntheticEmailChange(client).catch(() => {});
                    const { data: freshUser } = await client.auth.getUser().catch(() => ({ data: null }));
                    if (freshUser?.user) user = freshUser.user;
                    if (emailInput) {
                        const lang = getSettingsLang();
                        emailInput.value = '';
                        emailInput.placeholder = lang === 'ru'
                            ? `Ожидает подтверждения: ${newEmail}`
                            : `Pending confirmation: ${newEmail}`;
                    }
                }

                confirmEmailChange.innerHTML = '<i class="fa-solid fa-check"></i>';
                setTimeout(() => {
                    resetEmailForm();
                    const msg = (t.msg_confirm_sent || 'Confirmation sent to {email}').replace('{email}', newEmail);
                    showToast(msg, 'success');
                }, 1000);
            } catch (err) {
                logError('settings:emailChange', err);
                const errCode = String(err.code || '').toLowerCase();
                const errMsg = (err.message || '').toLowerCase();
                let msg;
                if (
                    errCode === 'email_exists' ||
                    (errMsg.includes('already') && (errMsg.includes('registered') || errMsg.includes('exists') || errMsg.includes('in use')))
                ) {
                    const isRu = getSettingsLang() === 'ru';
                    msg = isSyntheticTelegramEmail(user.email)
                        ? (isRu
                            ? 'Этот email уже зарегистрирован в Valuon. Выйдите и войдите по email — Telegram привяжется к существующему аккаунту.'
                            : 'This email already has a Valuon account. Sign out and sign in with email to link Telegram to it.')
                        : (t.msg_email_in_use || 'This email is already in use');
                } else if (errMsg.includes('rate limit') || errMsg.includes('too many')) {
                    msg = t.msg_rate_limit || 'Too many attempts. Please wait a minute.';
                } else {
                    msg = t.msg_save_error || 'Save failed';
                }
                showToast(msg, 'error');
                confirmEmailChange.innerHTML = originalHTML;
                confirmEmailChange.disabled = false;
            }
        });
    }

    let removePhoneConfirmTimer = null;
    let isConfirmingRemovePhone = false;

    function resetRemovePhoneConfirm() {
        if (!removePhoneBtn) return;
        clearTimeout(removePhoneConfirmTimer);
        removePhoneConfirmTimer = null;
        isConfirmingRemovePhone = false;
        removePhoneBtn.classList.remove('is-confirming');
        removePhoneBtn.innerHTML = '<i class="fa-solid fa-trash-can"></i>';
        const t = getSettingsT();
        const label = t.btn_remove_phone || 'Удалить номер';
        removePhoneBtn.setAttribute('aria-label', label);
        removePhoneBtn.setAttribute('title', label);
    }

    if (removePhoneBtn) {
        document.addEventListener('click', (e) => {
            const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
            if (isConfirmingRemovePhone && !removePhoneBtn.contains(e.target) && !path.includes(removePhoneBtn)) {
                resetRemovePhoneConfirm();
            }
        });

        window.addEventListener('lang-changed', () => {
            if (isConfirmingRemovePhone) resetRemovePhoneConfirm();
        });

        removePhoneBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (!currentPhoneE164) return;
            const t = getSettingsT();
            if (isSyntheticTelegramEmail(user.email)) {
                const lang = getSettingsLang();
                showToast(
                    lang === 'ru'
                        ? 'Сначала добавьте email в настройках, чтобы не потерять доступ к аккаунту.'
                        : 'Add an email in Settings first so you don’t lose access to your account.',
                    'warning'
                );
                return;
            }

            if (!isConfirmingRemovePhone) {
                isConfirmingRemovePhone = true;
                removePhoneBtn.classList.add('is-confirming');
                const confirmText = t.btn_confirm_remove || 'Удалить?';
                removePhoneBtn.innerHTML = `<i class="fa-solid fa-trash-can"></i><span>${confirmText}</span>`;
                removePhoneBtn.setAttribute('aria-label', confirmText);
                removePhoneBtn.setAttribute('title', confirmText);
                clearTimeout(removePhoneConfirmTimer);
                removePhoneConfirmTimer = setTimeout(resetRemovePhoneConfirm, 3500);
                return;
            }

            clearTimeout(removePhoneConfirmTimer);
            removePhoneConfirmTimer = null;
            isConfirmingRemovePhone = false;
            removePhoneBtn.classList.remove('is-confirming');
            removePhoneBtn.disabled = true;
            removePhoneBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';

            try {
                const { error } = await client
                    .from('profiles')
                    .update({
                        phone: null,
                        phone_verified: false,
                        telegram_chat_id: null,
                        updated_at: new Date().toISOString()
                    })
                    .eq('id', user.id);
                if (error) throw error;

                await client.auth.updateUser({ data: { phone: null } }).catch(() => { });

                currentPhoneE164 = null;
                currentPhoneVerified = false;
                currentTelegramLinked = false;
                invalidateProfileCache();
                syncPhoneDisplayUI();
                showToast(t.msg_phone_removed || 'Номер телефона удалён. Все ваши чеки остались в аккаунте.', 'success');
                window.dispatchEvent(new CustomEvent('phone-changed', { detail: { phone: null, boundCount: 0 } }));

                // If unlinked from inside Telegram Mini App, immediately clear local WebView session
                if (isTelegramMiniApp()) {
                    markExplicitLogout();
                    await client.auth.signOut({ scope: 'local' }).catch(() => {});
                    window.location.href = resolveAppRoute('login');
                    return;
                }
            } catch (err) {
                logError('settings:phoneRemove', err);
                showToast(t.msg_save_error || 'Ошибка сохранения', 'error');
            } finally {
                resetRemovePhoneConfirm();
                removePhoneBtn.disabled = false;
            }
        });
    }

    const themeBtn = document.getElementById('settings-theme-toggle');
    const langBtn = document.getElementById('settings-lang-toggle');

    if (themeBtn) {
        updateThemeLabelSync();

        themeBtn.addEventListener('click', (e) => {
            e.preventDefault();
            const currentTheme = document.documentElement.getAttribute('data-theme') || 'light';
            const newTheme = currentTheme === 'dark' ? 'light' : 'dark';
            if (newTheme === 'dark') {
                document.documentElement.setAttribute('data-theme', 'dark');
            } else {
                document.documentElement.removeAttribute('data-theme');
            }
            localStorage.setItem('valuon-theme', newTheme);
            updateThemeLabelSync();
            window.dispatchEvent(new CustomEvent('themeChange'));
        });
    }

    if (langBtn) {
        const readCurrentLang = () => (
            window.getValuonLang
                ? window.getValuonLang()
                : (localStorage.getItem('valuon-lang') || document.documentElement.lang || 'en')
        );

        const updateLangBtn = () => {
            const lang = readCurrentLang();
            const label = document.getElementById('settings-lang-label');
            if (label) label.textContent = lang.toUpperCase();
        };

        updateLangBtn();
        if (!langBtn.dataset.i18nBound) {
            langBtn.addEventListener('click', (e) => {
                e.preventDefault();
                if (window.i18n?.openMenu) {
                    window.i18n.openMenu(langBtn);
                }
            });
        }
        window.addEventListener('lang-changed', updateLangBtn);
    }

    // --- In-App Password Change (Security Section) ---
    const changePasswordBtn = document.getElementById('change-password-btn');
    const passwordChangeWrap = document.getElementById('password-change-wrap');
    const passwordChangeForm = document.getElementById('password-change-form');
    const newPwInput = document.getElementById('settings-new-password');
    const confirmPwInput = document.getElementById('settings-confirm-password');
    const cancelPasswordBtn = document.getElementById('cancel-password-btn');
    const savePasswordBtn = document.getElementById('save-password-btn');
    const pwErrorEl = document.getElementById('settings-password-error');

    if (changePasswordBtn && passwordChangeWrap && passwordChangeForm) {
        const strengthContainer = initPasswordStrength('settings-new-password', { getLang: getSettingsLang });
        const matchCtrl = initPasswordMatch('settings-new-password', 'settings-confirm-password', { getLang: getSettingsLang });

        const setPwError = (msg) => {
            if (pwErrorEl) pwErrorEl.textContent = msg || '';
        };

        const setPasswordFormOpen = (open) => {
            passwordChangeWrap.classList.toggle('is-open', open);
            passwordChangeWrap.setAttribute('aria-hidden', String(!open));
            passwordChangeWrap.inert = !open;
            changePasswordBtn.classList.toggle('hidden', open);
            if (!open) {
                passwordChangeForm.reset();
                setPwError('');
                strengthContainer?.classList.remove('ps-visible');
                matchCtrl?.update();
                passwordChangeForm.querySelectorAll('input[type="text"]').forEach(inp => { inp.type = 'password'; });
                passwordChangeForm.querySelectorAll('.pw-eye-btn i').forEach(ic => { ic.className = 'fa-regular fa-eye'; });
            } else {
                setTimeout(() => newPwInput?.focus(), 120);
            }
        };

        changePasswordBtn.addEventListener('click', () => setPasswordFormOpen(true));
        cancelPasswordBtn?.addEventListener('click', () => setPasswordFormOpen(false));

        passwordChangeForm.querySelectorAll('[data-pw-toggle]').forEach(btn => {
            btn.addEventListener('click', () => {
                const target = document.getElementById(btn.dataset.pwToggle);
                if (!target) return;
                const show = target.type === 'password';
                target.type = show ? 'text' : 'password';
                const icon = btn.querySelector('i');
                if (icon) icon.className = show ? 'fa-regular fa-eye-slash' : 'fa-regular fa-eye';
            });
        });

        [newPwInput, confirmPwInput].forEach(inp => {
            inp?.addEventListener('input', () => setPwError(''));
        });

        let pwSubmitting = false;
        passwordChangeForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (pwSubmitting) return;
            const t = getSettingsT();
            const lang = getSettingsLang();

            const newPw = newPwInput?.value || '';
            const confPw = confirmPwInput?.value || '';

            const strength = checkPasswordStrength(newPw);
            if (!strength.isValid) {
                setPwError(t.pw_err_weak || (lang !== 'ru' ? 'New password is too weak' : 'Новый пароль слишком слабый'));
                newPwInput?.focus();
                return;
            }
            if (newPw !== confPw) {
                setPwError(t.pw_err_mismatch || (lang !== 'ru' ? 'Passwords do not match' : 'Пароли не совпадают'));
                confirmPwInput?.focus();
                return;
            }

            pwSubmitting = true;
            setPwError('');
            if (savePasswordBtn) savePasswordBtn.disabled = true;

            try {
                const { data: pwUpdData, error: updateErr } = await client.auth.updateUser({
                    password: newPw,
                    data: { tg_only: false, has_password: true },
                });
                if (updateErr) {
                    const code = updateErr.code || '';
                    const msg = String(updateErr.message || '').toLowerCase();
                    if (code === 'same_password' || msg.includes('different from the old password')) {
                        setPwError(t.pw_err_same || (lang !== 'ru' ? 'New password must be different from the current one' : 'Новый пароль должен отличаться от текущего'));
                    } else {
                        setPwError(t.pw_update_failed || (lang !== 'ru' ? 'Failed to update password' : 'Не удалось обновить пароль'));
                    }
                    return;
                }

                if (pwUpdData?.user) user = pwUpdData.user;
                else if (user.user_metadata) {
                    user.user_metadata.tg_only = false;
                    user.user_metadata.has_password = true;
                }
                setPasswordFormOpen(false);
                // Dismiss the "setup_password" reminder notification if present
                const nowIso = new Date().toISOString();
                client
                    .from('notifications')
                    .update({ read_at: nowIso, dismissed_at: nowIso })
                    .eq('user_id', user.id)
                    .eq('type', 'setup_password')
                    .is('dismissed_at', null)
                    .then(() => refreshNotifBadge(client, user).catch(() => {}))
                    .catch(() => {});
                if (typeof window.showToast === 'function') {
                    window.showToast(t.pw_updated_toast || (lang !== 'ru' ? 'Password updated successfully' : 'Пароль успешно обновлён'), 'success');
                }
            } catch (err) {
                logError('settings:changePassword', err);
                setPwError(t.pw_update_failed || (lang !== 'ru' ? 'Failed to update password' : 'Не удалось обновить пароль'));
            } finally {
                pwSubmitting = false;
                if (savePasswordBtn) savePasswordBtn.disabled = false;
            }
        });
    }

    // --- Sign Out on All Devices (scope: 'global') ---
    const signoutAllBtn = document.getElementById('signout-all-devices-btn');
    const signoutAllModal = document.getElementById('signout-all-modal');
    const closeSignoutAllBtn = document.getElementById('close-signout-all-modal');
    const cancelSignoutAllBtn = document.getElementById('cancel-signout-all-btn');
    const confirmSignoutAllBtn = document.getElementById('confirm-signout-all-btn');

    if (signoutAllBtn && signoutAllModal) {
        const closeSignoutModal = () => {
            if (!signoutAllModal.classList.contains('active')) return;
            signoutAllModal.classList.add('closing');
            signoutAllModal.classList.remove('active');
            document.documentElement.classList.toggle('modal-open', Boolean(document.querySelector('.modal-overlay.active')));
            setTimeout(() => signoutAllModal.classList.remove('closing'), 240);
        };
        const openSignoutModal = () => {
            signoutAllModal.classList.remove('closing');
            signoutAllModal.classList.add('active');
            document.documentElement.classList.add('modal-open');
            setTimeout(() => cancelSignoutAllBtn?.focus(), 40);
        };

        attachModalA11y(signoutAllModal, { onClose: closeSignoutModal });
        signoutAllBtn.addEventListener('click', openSignoutModal);
        closeSignoutAllBtn?.addEventListener('click', closeSignoutModal);
        cancelSignoutAllBtn?.addEventListener('click', closeSignoutModal);
        signoutAllModal.addEventListener('click', (e) => {
            if (e.target === signoutAllModal) closeSignoutModal();
        });

        let signingOutAll = false;
        confirmSignoutAllBtn?.addEventListener('click', async () => {
            if (signingOutAll) return;
            signingOutAll = true;
            confirmSignoutAllBtn.disabled = true;
            const t = getSettingsT();
            const lang = getSettingsLang();

            try {
                // Best-effort: remove push subscriptions so other devices stop receiving alerts
                try {
                    await client.from('push_subscriptions').delete().eq('user_id', user.id);
                } catch (_) { /* non-critical */ }
                try {
                    if ('serviceWorker' in navigator) {
                        const reg = await navigator.serviceWorker.getRegistration();
                        const sub = await reg?.pushManager?.getSubscription();
                        if (sub) await sub.unsubscribe();
                    }
                } catch (_) { /* non-critical */ }

                markExplicitLogout();
                const { error: signOutErr } = await client.auth.signOut({ scope: 'global' });
                if (signOutErr) throw signOutErr;

                invalidateProfileCache();
                try {
                    localStorage.removeItem('valuon-remember-email');
                    localStorage.removeItem('valuon-remember-login');
                    localStorage.removeItem('valuon-sidebar-profile');
                    sessionStorage.clear();
                } catch (_) { /* ignore */ }

                if (typeof window.showToast === 'function') {
                    window.showToast(t.signout_all_success || (lang !== 'ru' ? 'Signed out on all devices' : 'Вы вышли на всех устройствах'), 'success');
                }
                window.location.href = resolveAppRoute('login');
            } catch (err) {
                logError('settings:signOutAll', err);
                if (typeof window.showToast === 'function') {
                    window.showToast(t.signout_all_failed || (lang !== 'ru' ? 'Failed to sign out everywhere' : 'Не удалось завершить сессии'), 'error');
                }
                signingOutAll = false;
                confirmSignoutAllBtn.disabled = false;
            }
        });
    }

    // --- GDPR Data Export (Art. 15 & Art. 20: JSON + Excel .xlsx) ---
    const exportJsonBtn = document.getElementById('export-data-json-btn');
    const exportXlsxBtn = document.getElementById('export-data-xlsx-btn');

    function triggerBlobDownload(blob, filename) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
    }

    async function collectGdprExportData() {
        const profileRes = await client
            .from('profiles')
            .select('id, email, first_name, last_name, birthdate, currency, phone, phone_verified, expiry_alerts, weekly_digest, telegram_alerts, telegram_lang, updated_at')
            .eq('id', user.id)
            .maybeSingle();

        if (profileRes.error) {
            logError('settings:gdprExport:profile', profileRes.error);
        }

        const prof = profileRes.data || {};
        const verifiedPhone = prof.phone_verified === true && prof.phone ? String(prof.phone).trim() : null;
        const buyerOrFilter = buildBuyerReceiptOrFilter({
            userId: user.id,
            email: user.email,
            phone: verifiedPhone,
        });

        const [itemsRes, receiptsRes, verifiedRes, notifsRes, shopRes] = await Promise.all([
            client
                .from('items')
                .select('id, name, brand, type, item_kind, price, currency, purchase_date, warranty_months, warranty_end_date, store_name, serial_number, location, created_at, updated_at')
                .eq('user_id', user.id)
                .order('created_at', { ascending: false }),
            client
                .from('receipts')
                .select('id, item_id, receipt_name, store_name, purchase_date, amount, currency, file_type, attachments, created_at')
                .eq('user_id', user.id)
                .order('created_at', { ascending: false }),
            buyerOrFilter
                ? client
                    .from('business_receipts')
                    .select('id, receipt_number, shop_name, tax_id, address, country, currency, purchase_date, payment_method, status, lifecycle_status, refunded_amount, net_total, vat_amount, gross_total, created_at, receipt_items(item_name, item_kind, qty, unit_price, discount_rate, vat_rate, warranty_months, warranty_end_date, net_total, vat_amount, gross_total, refunded_qty, category)')
                    .or(buyerOrFilter)
                    .order('purchase_date', { ascending: false })
                : Promise.resolve({ data: [], error: null }),
            client
                .from('notifications')
                .select('id, type, severity, payload, read_at, dismissed_at, created_at')
                .eq('user_id', user.id)
                .order('created_at', { ascending: false })
                .limit(500),
            client
                .from('shops')
                .select('id, shop_name, tax_id, address, country, currency, contact_email, contact_phone, created_at')
                .eq('owner_id', user.id)
                .maybeSingle(),
        ]);

        if (itemsRes.error) logError('settings:gdprExport:items', itemsRes.error);
        if (receiptsRes.error) logError('settings:gdprExport:receipts', receiptsRes.error);
        if (verifiedRes.error) logError('settings:gdprExport:verifiedReceipts', verifiedRes.error);
        if (notifsRes.error) logError('settings:gdprExport:notifications', notifsRes.error);
        if (shopRes.error) logError('settings:gdprExport:shop', shopRes.error);

        let businessBlock = null;
        if (shopRes?.data?.id) {
            const [termRes, prodRes] = await Promise.all([
                client
                    .from('pos_terminals')
                    .select('id, name, serial_number, model, location, is_active, created_at')
                    .eq('shop_id', shopRes.data.id)
                    .order('created_at', { ascending: true }),
                client
                    .from('shop_products')
                    .select('id, name, item_kind, sku, price, vat_rate, warranty_months, category, is_active')
                    .eq('shop_id', shopRes.data.id)
                    .order('name', { ascending: true })
                    .limit(1000),
            ]);
            if (termRes.error) logError('settings:gdprExport:terminals', termRes.error);
            if (prodRes.error) logError('settings:gdprExport:products', prodRes.error);
            businessBlock = {
                shop: shopRes.data,
                pos_terminals: termRes?.data || [],
                catalog_products: prodRes?.data || [],
            };
        }

        const personalReceipts = (receiptsRes?.data || []).map((r) => {
            const rawAtts = Array.isArray(r.attachments) ? r.attachments : [];
            const cleanAtts = rawAtts.map((a) => ({
                name: a?.name || null,
                type: a?.type || null,
                size: a?.size ?? null,
            }));
            return {
                id: r.id,
                item_id: r.item_id,
                receipt_name: r.receipt_name,
                store_name: r.store_name,
                purchase_date: r.purchase_date,
                amount: r.amount,
                currency: r.currency,
                file_type: r.file_type,
                attachments: cleanAtts,
                attachments_count: cleanAtts.length > 0 ? cleanAtts.length : (r.file_type ? 1 : 0),
                created_at: r.created_at,
            };
        });

        return {
            exported_at: new Date().toISOString(),
            schema_version: '1.0',
            gdpr_articles: ['Art. 15 (Right of Access)', 'Art. 20 (Data Portability)'],
            account: {
                id: user.id,
                email: isSyntheticTelegramEmail(user.email) ? null : (user.email || null),
                created_at: user.created_at || null,
                providers: Array.isArray(user.app_metadata?.providers) ? user.app_metadata.providers : [],
            },
            profile: prof,
            items: itemsRes?.data || [],
            personal_receipts: personalReceipts,
            verified_receipts: verifiedRes?.data || [],
            notifications: notifsRes?.data || [],
            ...(businessBlock ? { business: businessBlock } : {}),
        };
    }

    function fmtIsoDateOnly(val) {
        if (!val) return '';
        const s = String(val);
        return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : s;
    }

    function computeWarrantyStatusLabel(item, isRu) {
        if (isNoWarranty(item)) return isRu ? 'Без гарантии' : 'No warranty';
        const endStr = fmtIsoDateOnly(item?.warranty_end_date);
        if (!endStr) return isRu ? 'Активна' : 'Active';
        const daysLeft = calculateDaysLeft(endStr);
        if (daysLeft < 0) return isRu ? 'Истекла' : 'Expired';
        if (daysLeft === 0) return isRu ? 'Истекает сегодня' : 'Expires today';
        if (daysLeft <= 30) return isRu ? 'Истекает' : 'Expiring soon';
        return isRu ? 'Активна' : 'Active';
    }

    let isExportingData = false;
    async function handleGdprExport(format, triggerBtn = null) {
        if (isExportingData) return;
        isExportingData = true;
        const t = getSettingsT();
        const lang = getSettingsLang();
        const isRu = lang === 'ru';
        const btn = triggerBtn || (format === 'xlsx' ? exportXlsxBtn : exportJsonBtn);
        const origHtml = btn ? btn.innerHTML : '';

        if (exportJsonBtn) exportJsonBtn.disabled = true;
        if (exportXlsxBtn) exportXlsxBtn.disabled = true;
        if (triggerBtn) triggerBtn.disabled = true;
        if (btn) {
            btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> <span>${t.export_data_preparing || (isRu ? 'Собираем данные…' : 'Preparing export…')}</span>`;
        }

        try {
            const payload = await collectGdprExportData();
            const dateStamp = new Date().toISOString().slice(0, 10);

            if (format === 'json') {
                const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
                triggerBlobDownload(blob, `valuon-data-export-${dateStamp}.json`);
                if (typeof window.showToast === 'function') {
                    window.showToast(t.export_data_success_json || (isRu ? 'Данные экспортированы в JSON' : 'Data exported to JSON'), 'success');
                }
            } else {
                const { buildXlsxBlob } = await import('./xlsx-export.js?v=202612121515');
                const p = payload.profile || {};
                const sheets = [
                    {
                        name: isRu ? 'Профиль' : 'Profile',
                        columns: [
                            { header: isRu ? 'Поле' : 'Field', minWidth: 24 },
                            { header: isRu ? 'Значение' : 'Value', minWidth: 34 },
                        ],
                        rows: [
                            ['User ID', payload.account.id || ''],
                            ['Email', p.email || payload.account.email || ''],
                            [isRu ? 'Имя' : 'First name', p.first_name || ''],
                            [isRu ? 'Фамилия' : 'Last name', p.last_name || ''],
                            [isRu ? 'Дата рождения' : 'Birthdate', fmtIsoDateOnly(p.birthdate)],
                            [isRu ? 'Телефон' : 'Phone', p.phone || ''],
                            [isRu ? 'Телефон подтверждён' : 'Phone verified', p.phone_verified ? (isRu ? 'Да' : 'Yes') : (isRu ? 'Нет' : 'No')],
                            [isRu ? 'Валюта' : 'Currency', p.currency || 'EUR'],
                            [isRu ? 'Напоминания о гарантии' : 'Warranty alerts', p.expiry_alerts !== false ? (isRu ? 'Вкл' : 'On') : (isRu ? 'Выкл' : 'Off')],
                            [isRu ? 'Еженедельная сводка' : 'Weekly digest', p.weekly_digest ? (isRu ? 'Вкл' : 'On') : (isRu ? 'Выкл' : 'Off')],
                            [isRu ? 'Telegram-уведомления' : 'Telegram alerts', p.telegram_alerts ? (isRu ? 'Вкл' : 'On') : (isRu ? 'Выкл' : 'Off')],
                            [isRu ? 'Дата создания аккаунта' : 'Account created', fmtIsoDateOnly(payload.account.created_at)],
                            [isRu ? 'Дата экспорта' : 'Exported at', payload.exported_at],
                        ],
                    },
                    {
                        name: isRu ? 'Мои вещи' : 'My Items',
                        columns: [
                            { header: isRu ? 'Название' : 'Name', minWidth: 24 },
                            { header: isRu ? 'Бренд' : 'Brand', minWidth: 14 },
                            { header: isRu ? 'Категория' : 'Category', minWidth: 14 },
                            { header: isRu ? 'Магазин' : 'Store', minWidth: 18 },
                            { header: isRu ? 'Дата покупки' : 'Purchase date', minWidth: 14 },
                            { header: isRu ? 'Цена' : 'Price', type: 'money', minWidth: 12 },
                            { header: isRu ? 'Валюта' : 'Currency', minWidth: 10 },
                            { header: isRu ? 'Гарантия (мес.)' : 'Warranty (mo)', type: 'int', minWidth: 14 },
                            { header: isRu ? 'Гарантия до' : 'Warranty until', minWidth: 14 },
                            { header: isRu ? 'Статус гарантии' : 'Warranty status', minWidth: 16 },
                            { header: isRu ? 'Серийный №' : 'Serial No', minWidth: 16 },
                            { header: isRu ? 'Местоположение' : 'Location', minWidth: 18 },
                        ],
                        rows: (payload.items || []).map((it) => [
                            it.name || '',
                            it.brand || '',
                            it.type || '',
                            it.store_name || '',
                            fmtIsoDateOnly(it.purchase_date),
                            Number(it.price) || 0,
                            it.currency || '',
                            Number(it.warranty_months) || 0,
                            fmtIsoDateOnly(it.warranty_end_date),
                            computeWarrantyStatusLabel(it, isRu),
                            it.serial_number || '',
                            it.location || '',
                        ]),
                    },
                    {
                        name: isRu ? 'Чеки партнёров' : 'Verified Receipts',
                        columns: [
                            { header: isRu ? '№ чека' : 'Receipt #', minWidth: 14 },
                            { header: isRu ? 'Магазин' : 'Shop', minWidth: 20 },
                            { header: isRu ? 'Дата покупки' : 'Purchase date', minWidth: 14 },
                            { header: isRu ? 'Статус' : 'Status', minWidth: 14 },
                            { header: isRu ? 'Позиции' : 'Items', minWidth: 32 },
                            { header: isRu ? 'Итого' : 'Total', type: 'money', minWidth: 12 },
                            { header: isRu ? 'Возврат' : 'Refunded', type: 'money', minWidth: 12 },
                            { header: isRu ? 'Валюта' : 'Currency', minWidth: 10 },
                            { header: isRu ? 'Оплата' : 'Payment', minWidth: 12 },
                        ],
                        rows: (payload.verified_receipts || []).map((r) => [
                            r.receipt_number ? `RCP-${r.receipt_number}` : String(r.id || '').slice(0, 8),
                            r.shop_name || '',
                            fmtIsoDateOnly(r.purchase_date),
                            r.lifecycle_status || r.status || 'active',
                            (r.receipt_items || []).map((ri) => `${ri.item_name} ×${ri.qty}`).join('; '),
                            Number(r.gross_total) || 0,
                            Number(r.refunded_amount) || 0,
                            r.currency || 'EUR',
                            r.payment_method || '',
                        ]),
                    },
                    {
                        name: isRu ? 'Личные чеки' : 'Personal Receipts',
                        columns: [
                            { header: isRu ? 'Название' : 'Title', minWidth: 24 },
                            { header: isRu ? 'Магазин' : 'Store', minWidth: 20 },
                            { header: isRu ? 'Дата' : 'Date', minWidth: 14 },
                            { header: isRu ? 'Сумма' : 'Amount', type: 'money', minWidth: 12 },
                            { header: isRu ? 'Валюта' : 'Currency', minWidth: 10 },
                            { header: isRu ? 'Файлов' : 'Files', type: 'int', minWidth: 10 },
                            { header: isRu ? 'Добавлен' : 'Created', minWidth: 14 },
                        ],
                        rows: (payload.personal_receipts || []).map((r) => [
                            r.receipt_name || '',
                            r.store_name || '',
                            fmtIsoDateOnly(r.purchase_date),
                            Number(r.amount) || 0,
                            r.currency || '',
                            Number(r.attachments_count) || 0,
                            fmtIsoDateOnly(r.created_at),
                        ]),
                    },
                    {
                        name: isRu ? 'Уведомления' : 'Notifications',
                        columns: [
                            { header: isRu ? 'Дата' : 'Date', minWidth: 14 },
                            { header: isRu ? 'Тип' : 'Type', minWidth: 24 },
                            { header: isRu ? 'Прочитано' : 'Read', minWidth: 12 },
                            { header: isRu ? 'Детали' : 'Details', minWidth: 36 },
                        ],
                        rows: (payload.notifications || []).map((n) => [
                            fmtIsoDateOnly(n.created_at),
                            n.type || '',
                            n.read_at ? (isRu ? 'Да' : 'Yes') : (isRu ? 'Нет' : 'No'),
                            n.payload ? JSON.stringify(n.payload) : '',
                        ]),
                    },
                ];

                if (payload.business?.shop) {
                    const s = payload.business.shop;
                    sheets.push({
                        name: isRu ? 'Магазин' : 'Business Shop',
                        columns: [
                            { header: isRu ? 'Поле' : 'Field', minWidth: 22 },
                            { header: isRu ? 'Значение' : 'Value', minWidth: 34 },
                        ],
                        rows: [
                            [isRu ? 'Название магазина' : 'Shop name', s.shop_name || ''],
                            ['Tax ID', s.tax_id || ''],
                            [isRu ? 'Адрес' : 'Address', s.address || ''],
                            [isRu ? 'Страна' : 'Country', s.country || ''],
                            [isRu ? 'Валюта' : 'Currency', s.currency || ''],
                            ['Contact email', s.contact_email || ''],
                            ['Contact phone', s.contact_phone || ''],
                            [isRu ? 'Терминалов' : 'POS terminals', String(payload.business.pos_terminals.length)],
                            [isRu ? 'Товаров в каталоге' : 'Catalog products', String(payload.business.catalog_products.length)],
                        ],
                    });
                }

                const blob = buildXlsxBlob(sheets);
                triggerBlobDownload(blob, `valuon-data-export-${dateStamp}.xlsx`);
                if (typeof window.showToast === 'function') {
                    window.showToast(t.export_data_success_xlsx || (isRu ? 'Данные экспортированы в Excel (.xlsx)' : 'Data exported to Excel (.xlsx)'), 'success');
                }
            }
        } catch (err) {
            logError('settings:gdprExport', err);
            if (typeof window.showToast === 'function') {
                window.showToast(t.export_data_failed || (isRu ? 'Не удалось экспортировать данные' : 'Failed to export data'), 'error');
            }
        } finally {
            isExportingData = false;
            if (exportJsonBtn) exportJsonBtn.disabled = false;
            if (exportXlsxBtn) exportXlsxBtn.disabled = false;
            if (triggerBtn) triggerBtn.disabled = false;
            if (btn) btn.innerHTML = origHtml;
        }
    }

    exportJsonBtn?.addEventListener('click', () => handleGdprExport('json'));
    exportXlsxBtn?.addEventListener('click', () => handleGdprExport('xlsx'));

    // --- Danger Zone: GDPR Art. 17 Permanent Account Deletion ---
    const openDeleteAccBtn = document.getElementById('open-delete-account-btn');
    const deleteAccModal = document.getElementById('delete-account-modal');
    const closeDeleteAccBtn = document.getElementById('close-delete-account-modal');
    const cancelDeleteAccBtn = document.getElementById('cancel-delete-account-btn');
    const deleteAccForm = document.getElementById('delete-account-form');
    const deleteAccSummary = document.getElementById('delete-account-summary');
    const deleteAccShopWarn = document.getElementById('delete-account-shop-warning');
    const deleteAccExportBtn = document.getElementById('delete-account-export-btn');
    const deleteAccPwGroup = document.getElementById('delete-account-password-group');
    const deleteAccPwInput = document.getElementById('delete-account-password');
    const deleteAccPwEye = document.getElementById('delete-account-pw-eye');
    const deleteAccEmailGroup = document.getElementById('delete-account-email-group');
    const deleteAccEmailInput = document.getElementById('delete-account-confirm-email');
    const deleteAccCheck = document.getElementById('delete-account-confirm-check');
    const deleteAccErr = document.getElementById('delete-account-error');
    const confirmDeleteAccBtn = document.getElementById('confirm-delete-account-btn');

    if (openDeleteAccBtn && deleteAccModal && deleteAccForm) {
        const identities = Array.isArray(user.identities) ? user.identities : [];
        const hasEmailIdentity = identities.some((id) => id?.provider === 'email');
        const userEmailLower = String(user.email || '').trim().toLowerCase();
        const isTgOnlyNoPassword = () => Boolean(user?.user_metadata?.tg_only === true && user?.user_metadata?.has_password !== true);
        const getActualPhoneDigits = () => String(currentPhoneE164 || user?.user_metadata?.phone || '').replace(/\D/g, '');

        const setDeleteErr = (msg) => {
            if (deleteAccErr) deleteAccErr.textContent = msg || '';
        };

        const syncDeleteSubmitBtn = () => {
            if (!confirmDeleteAccBtn) return;
            const checked = Boolean(deleteAccCheck?.checked);
            let identityOk = false;
            if (isTgOnlyNoPassword()) {
                const expectedDigits = getActualPhoneDigits();
                const enteredDigits = String(deleteAccEmailInput?.value || '').replace(/\D/g, '');
                identityOk = Boolean(expectedDigits) && enteredDigits === expectedDigits;
            } else if (hasEmailIdentity) {
                identityOk = Boolean((deleteAccPwInput?.value || '').length > 0);
            } else {
                identityOk = String(deleteAccEmailInput?.value || '').trim().toLowerCase() === userEmailLower && Boolean(userEmailLower);
            }
            confirmDeleteAccBtn.disabled = !(checked && identityOk);
        };

        const closeDeleteModal = () => {
            if (!deleteAccModal.classList.contains('active')) return;
            deleteAccModal.classList.add('closing');
            deleteAccModal.classList.remove('active');
            document.documentElement.classList.toggle('modal-open', Boolean(document.querySelector('.modal-overlay.active')));
            setTimeout(() => deleteAccModal.classList.remove('closing'), 240);
            deleteAccForm.reset();
            setDeleteErr('');
            if (deleteAccPwInput) deleteAccPwInput.type = 'password';
            const eyeIcon = deleteAccPwEye?.querySelector('i');
            if (eyeIcon) eyeIcon.className = 'fa-regular fa-eye';
            syncDeleteSubmitBtn();
        };

        const pluralRuForm = (n, one, few, many) => {
            const abs = Math.abs(Number(n) || 0) % 100;
            const last = abs % 10;
            if (abs > 10 && abs < 20) return many;
            if (last === 1) return one;
            if (last >= 2 && last <= 4) return few;
            return many;
        };

        const formatDeleteSummary = (itemsCnt, receiptsCnt, isRu) => {
            if (isRu) {
                const itemsStr = `${itemsCnt} ${pluralRuForm(itemsCnt, 'вещь', 'вещи', 'вещей')}`;
                const receiptsStr = `${receiptsCnt} ${pluralRuForm(receiptsCnt, 'личный чек', 'личных чека', 'личных чеков')}`;
                return `Будут навсегда удалены: ${itemsStr}, ${receiptsStr} и их файлы, профиль, уведомления и все активные сессии. Личные данные в чеках партнёров будут обезличены.`;
            }
            const itemsStr = `${itemsCnt} ${itemsCnt === 1 ? 'item' : 'items'}`;
            const receiptsStr = `${receiptsCnt} ${receiptsCnt === 1 ? 'personal receipt' : 'personal receipts'}`;
            return `This will permanently erase ${itemsStr}, ${receiptsStr} & uploaded files, your profile, notifications, and all active sessions. Your personal info on partner receipts will be anonymized.`;
        };

        const openDeleteModal = async () => {
            const t = getSettingsT();
            const isRu = getSettingsLang() === 'ru';
            const tgNoPw = isTgOnlyNoPassword();
            deleteAccForm.reset();
            setDeleteErr('');
            if (deleteAccPwGroup) deleteAccPwGroup.classList.toggle('hidden', tgNoPw || !hasEmailIdentity);
            if (deleteAccEmailGroup) deleteAccEmailGroup.classList.toggle('hidden', !tgNoPw && hasEmailIdentity);
            const confirmLabelEl = deleteAccEmailGroup?.querySelector('label');
            if (tgNoPw) {
                if (confirmLabelEl) {
                    confirmLabelEl.textContent = isRu
                        ? 'Введите ваш номер телефона для подтверждения'
                        : 'Enter your phone number to confirm';
                }
                if (deleteAccEmailInput) {
                    deleteAccEmailInput.type = 'tel';
                    deleteAccEmailInput.placeholder = currentPhoneE164 || user?.user_metadata?.phone || '+372...';
                }
            } else {
                if (confirmLabelEl) {
                    confirmLabelEl.textContent = t.delete_acc_email_label || (isRu ? 'Введите ваш email для подтверждения' : 'Enter your email to confirm');
                }
                if (deleteAccEmailInput) {
                    deleteAccEmailInput.type = 'email';
                    if (user.email) deleteAccEmailInput.placeholder = user.email;
                }
            }
            if (deleteAccShopWarn) {
                deleteAccShopWarn.classList.remove('is-open');
                deleteAccShopWarn.setAttribute('aria-hidden', 'true');
            }
            if (deleteAccSummary) {
                deleteAccSummary.textContent = t.delete_acc_summary_loading || (isRu ? 'Загружаем сводку аккаунта…' : 'Loading account summary…');
            }
            syncDeleteSubmitBtn();
            deleteAccModal.classList.remove('closing');
            deleteAccModal.classList.add('active');
            document.documentElement.classList.add('modal-open');

            // Fetch real counts for transparent summary
            try {
                const [itemsCntRes, receiptsCntRes, shopRes] = await Promise.all([
                    client.from('items').select('id', { count: 'exact', head: true }).eq('user_id', user.id),
                    client.from('receipts').select('id', { count: 'exact', head: true }).eq('user_id', user.id),
                    client.from('shops').select('id').eq('owner_id', user.id).maybeSingle(),
                ]);
                const itemsCnt = itemsCntRes.count || 0;
                const receiptsCnt = receiptsCntRes.count || 0;
                if (deleteAccSummary) {
                    deleteAccSummary.textContent = formatDeleteSummary(itemsCnt, receiptsCnt, isRu);
                }
                if (shopRes?.data?.id && deleteAccShopWarn) {
                    const { count: bizCount } = await client
                        .from('business_receipts')
                        .select('id', { count: 'exact', head: true })
                        .eq('shop_id', shopRes.data.id);
                    if ((bizCount || 0) > 0) {
                        requestAnimationFrame(() => {
                            deleteAccShopWarn.classList.add('is-open');
                            deleteAccShopWarn.setAttribute('aria-hidden', 'false');
                        });
                    }
                }
            } catch (err) {
                logError('settings:deleteAccSummary', err);
            }
        };

        attachModalA11y(deleteAccModal, { onClose: closeDeleteModal });
        openDeleteAccBtn.addEventListener('click', openDeleteModal);
        closeDeleteAccBtn?.addEventListener('click', closeDeleteModal);
        cancelDeleteAccBtn?.addEventListener('click', closeDeleteModal);
        deleteAccModal.addEventListener('click', (e) => {
            if (e.target === deleteAccModal) closeDeleteModal();
        });

        deleteAccExportBtn?.addEventListener('click', () => handleGdprExport('json', deleteAccExportBtn));

        deleteAccPwEye?.addEventListener('click', () => {
            if (!deleteAccPwInput) return;
            const show = deleteAccPwInput.type === 'password';
            deleteAccPwInput.type = show ? 'text' : 'password';
            const icon = deleteAccPwEye.querySelector('i');
            if (icon) icon.className = show ? 'fa-regular fa-eye-slash' : 'fa-regular fa-eye';
        });

        [deleteAccPwInput, deleteAccEmailInput].forEach((inp) => {
            inp?.addEventListener('input', () => {
                setDeleteErr('');
                syncDeleteSubmitBtn();
            });
        });
        deleteAccCheck?.addEventListener('change', () => {
            setDeleteErr('');
            syncDeleteSubmitBtn();
        });

        let isDeletingAccount = false;
        deleteAccForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (isDeletingAccount) return;
            const t = getSettingsT();
            const isRu = getSettingsLang() === 'ru';

            const payload = isTgOnlyNoPassword()
                ? { confirm_phone: String(deleteAccEmailInput?.value || '').trim() }
                : (hasEmailIdentity
                    ? { password: deleteAccPwInput?.value || '' }
                    : { confirm_email: String(deleteAccEmailInput?.value || '').trim().toLowerCase() });

            isDeletingAccount = true;
            setDeleteErr('');
            const origLabel = confirmDeleteAccBtn?.textContent || '';
            if (confirmDeleteAccBtn) {
                confirmDeleteAccBtn.disabled = true;
                confirmDeleteAccBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> <span>${t.delete_acc_deleting || (isRu ? 'Удаляем аккаунт…' : 'Deleting account…')}</span>`;
            }

            try {
                const { data: sessData } = await client.auth.getSession();
                const accessToken = sessData?.session?.access_token;
                if (!accessToken) throw new Error('unauthorized');

                const { data, error } = await client.functions.invoke('delete-account', {
                    body: payload,
                    headers: { Authorization: `Bearer ${accessToken}` },
                });

                if (error || !data?.ok) {
                    let errCode = data?.error || '';
                    if (!errCode && error?.context) {
                        try {
                            const errBody = await error.context.json();
                            errCode = errBody?.error || '';
                        } catch (_) { /* ignore */ }
                    }
                    if (errCode === 'wrong_password') {
                        setDeleteErr(t.delete_acc_err_wrong_password || (isRu ? 'Неверный текущий пароль' : 'Incorrect current password'));
                        deleteAccPwInput?.focus();
                    } else if (errCode === 'rate_limited') {
                        setDeleteErr(t.delete_acc_err_rate_limited || (isRu ? 'Слишком много попыток. Попробуйте через 15 минут.' : 'Too many attempts. Please try again in 15 minutes.'));
                    } else if (errCode === 'storage_cleanup_failed') {
                        setDeleteErr(t.delete_acc_err_storage || (isRu ? 'Не удалось удалить часть файлов чеков. Повторите попытку через минуту.' : 'Could not erase some receipt files. Please try again in a moment.'));
                    } else if (errCode === 'confirm_email_mismatch') {
                        setDeleteErr(t.delete_acc_err_email_mismatch || (isRu ? 'Введённый email не совпадает с email аккаунта' : 'Email does not match your account email'));
                        deleteAccEmailInput?.focus();
                    } else {
                        setDeleteErr(t.delete_acc_err_failed || (isRu ? 'Не удалось удалить аккаунт. Попробуйте позже.' : 'Failed to delete account. Please try again later.'));
                    }
                    isDeletingAccount = false;
                    if (confirmDeleteAccBtn) {
                        confirmDeleteAccBtn.textContent = origLabel;
                        syncDeleteSubmitBtn();
                    }
                    return;
                }

                // Best-effort local cleanup (PushManager, storage, session)
                try {
                    if ('serviceWorker' in navigator) {
                        const reg = await navigator.serviceWorker.getRegistration();
                        const sub = await reg?.pushManager?.getSubscription();
                        if (sub) await sub.unsubscribe();
                    }
                } catch (_) { /* ignore */ }

                invalidateProfileCache();
                markExplicitLogout();
                try {
                    await client.auth.signOut({ scope: 'local' });
                } catch (_) { /* ignore */ }
                try {
                    Object.keys(localStorage).forEach((k) => {
                        if (k.startsWith('valuon-') || k.startsWith('sb-')) {
                            localStorage.removeItem(k);
                        }
                    });
                    sessionStorage.clear();
                } catch (_) { /* ignore */ }

                window.location.href = `${resolveAppRoute('index')}?account_deleted=1`;
            } catch (err) {
                logError('settings:deleteAccount', err);
                setDeleteErr(t.delete_acc_err_failed || (isRu ? 'Не удалось удалить аккаунт. Попробуйте позже.' : 'Failed to delete account. Please try again later.'));
                isDeletingAccount = false;
                if (confirmDeleteAccBtn) {
                    confirmDeleteAccBtn.textContent = origLabel;
                    syncDeleteSubmitBtn();
                }
            }
        });
    }
}

let settingsInitPromise = null;

function updateThemeLabelSync() {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const icon = document.querySelector('#settings-theme-toggle i');
    if (icon) icon.className = isDark ? 'fa-solid fa-sun' : 'fa-solid fa-moon';
    const label = document.getElementById('settings-theme-label');
    if (!label) return;
    const lang = (window.getValuonLang ? window.getValuonLang() : 'en');
    const t = window.dashboardTranslations?.[lang] || window.dashboardTranslations?.en || {};
    label.textContent = isDark ? (t.setting_light_theme || 'Светлая') : (t.setting_dark_theme || 'Тёмная');
}

updateThemeLabelSync();
window.addEventListener('lang-changed', updateThemeLabelSync);
window.addEventListener('themeChange', updateThemeLabelSync);

export async function ensureSettingsLoaded() {
    requestAnimationFrame(() => {
        document.querySelectorAll('#view-settings [data-animate]').forEach(el => el.classList.add('is-visible'));
    });
    updateThemeLabelSync();
    if (settingsBound) {
        if (!settingsProfileLoaded && typeof reloadSettingsProfileFn === 'function') {
            try {
                await reloadSettingsProfileFn();
                settingsProfileLoaded = true;
            } catch (e) {
                logError('settings:reloadProfile', e);
            }
        }
        return;
    }
    if (settingsInitPromise) return settingsInitPromise;
    settingsInitPromise = initSettings()
        .catch((e) => {
            logError('settings:init', e);
        })
        .finally(() => {
            settingsInitPromise = null;
        });
    return settingsInitPromise;
}